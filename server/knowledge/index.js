// 设备手册知识库：负责 Markdown 文档装载、按 H2/H3 小节切片、检索与出处回填。
// 对外只暴露 searchKnowledge / buildKnowledgeContext / getKnowledgeStatus，
// 后端任意模块（AI 问答、审批建议、帮助中心）都可以直接 import 复用。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createIndex, matchChunks } from './bm25.js'
import { extractKeywords, findAliasTerms } from './tokenizer.js'
import {
  cosineSimilarity,
  embedQuery,
  getChunkVectors,
  getEmbeddingState
} from './embedding.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DOC_DIR = path.join(__dirname, 'docs')
const SNIPPET_LENGTH = 190

let snapshot = null

function parseFrontmatter(raw) {
  const normalized = String(raw).replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return { meta: {}, body: normalized }

  const end = normalized.indexOf('\n---', 4)
  if (end < 0) return { meta: {}, body: normalized }

  const header = normalized.slice(4, end)
  const body = normalized.slice(end + 4).replace(/^\n+/, '')
  const meta = {}

  header.split('\n').forEach(line => {
    const index = line.indexOf(':')
    if (index < 0) return

    const key = line.slice(0, index).trim()
    const value = line.slice(index + 1).trim()
    if (!key) return

    if (value.startsWith('[') && value.endsWith(']')) {
      meta[key] = value
        .slice(1, -1)
        .split(',')
        .map(item => item.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean)
    } else {
      meta[key] = value.replace(/^["']|["']$/g, '')
    }
  })

  return { meta, body }
}

// 以 H2 为章、H3 为小节切片，一个 H3 对应一个可引用片段
function chunkDocument(fileName, raw) {
  const { meta, body } = parseFrontmatter(raw)
  const docId = meta.id || path.basename(fileName, '.md')
  const title = meta.title || docId
  const category = meta.category || ''
  const code = meta.code || ''

  const chunks = []
  let chapter = ''
  let section = ''
  let buffer = []

  const flush = () => {
    const text = buffer.join('\n').trim()
    buffer = []
    if (!text || !chapter) return

    const label = section ? `${chapter} · ${section}` : chapter
    chunks.push({
      id: `${docId}#${chunks.length + 1}`,
      docId,
      code,
      title,
      category,
      docDevices: Array.isArray(meta.devices) ? meta.devices : [],
      chapter,
      section,
      label,
      headingText: section ? `${chapter} ${section}` : chapter,
      text,
      source: `server/knowledge/docs/${fileName}#${label}`
    })
  }

  body.split('\n').forEach(line => {
    if (line.startsWith('### ')) {
      flush()
      section = line.slice(4).trim()
      return
    }
    if (line.startsWith('## ')) {
      flush()
      chapter = line.slice(3).trim()
      section = ''
      return
    }
    if (line.startsWith('# ')) return
    buffer.push(line)
  })

  flush()

  return {
    doc: {
      id: docId,
      title,
      category,
      code,
      devices: Array.isArray(meta.devices) ? meta.devices : [],
      updated: meta.updated || '',
      file: fileName,
      chunkCount: chunks.length
    },
    chunks
  }
}

function loadSnapshot() {
  if (snapshot) return snapshot

  const files = fs.existsSync(DOC_DIR)
    ? fs.readdirSync(DOC_DIR).filter(file => file.endsWith('.md')).sort()
    : []

  const documents = []
  const chunks = []

  files.forEach(file => {
    const raw = fs.readFileSync(path.join(DOC_DIR, file), 'utf-8')
    const parsed = chunkDocument(file, raw)
    documents.push(parsed.doc)
    chunks.push(...parsed.chunks)
  })

  snapshot = {
    documents,
    chunks,
    index: createIndex(chunks),
    builtAt: new Date().toISOString()
  }

  return snapshot
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function cleanLine(line) {
  return line
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/^[-*]\s*/, '')
    .trim()
}

// 从命中的片段里抽出最相关的一到两句原文，而不是让前端看到整节内容
function buildSnippet(text, keywords) {
  const lines = text
    .split(/\n+/)
    .map(cleanLine)
    .filter(Boolean)

  const scored = lines
    .map((line, index) => {
      let hits = 0
      keywords.forEach(keyword => {
        if (keyword.length >= 2 && line.includes(keyword)) hits += keyword.length
      })
      return { line, index, hits }
    })
    .filter(item => item.hits > 0)
    .sort((a, b) => b.hits - a.hits)

  const picked = scored
    .slice(0, 2)
    .sort((a, b) => a.index - b.index)
    .map(item => item.line)

  let snippet = picked.length ? picked.join(' ') : lines.slice(0, 2).join(' ')
  if (snippet.length > SNIPPET_LENGTH) snippet = `${snippet.slice(0, SNIPPET_LENGTH)}…`
  return snippet
}

function buildFilter(options) {
  const category = String(options.category || '').trim().toLowerCase()
  if (!category) return null

  return chunk => {
    const fields = [chunk.category, chunk.code, chunk.docId, chunk.title]
    return fields.some(field => {
      const value = String(field || '').toLowerCase()
      return value === category || (value.length > 0 && value.includes(category))
    })
  }
}

export function listDocuments() {
  const { documents, chunks } = loadSnapshot()
  return documents.map(doc => ({
    ...doc,
    chunkCount: chunks.filter(chunk => chunk.docId === doc.id).length
  }))
}

// 原文预览：返回手册正文与所有小节，前端可定位到命中的小节
export function getDocument(id) {
  const { documents, chunks } = loadSnapshot()
  const doc = documents.find(item => item.id === id)
  if (!doc) return null

  const raw = fs.readFileSync(path.join(DOC_DIR, doc.file), 'utf-8')
  const { body } = parseFrontmatter(raw)

  return {
    ...doc,
    content: body.trim(),
    sections: chunks
      .filter(chunk => chunk.docId === doc.id)
      .map(chunk => ({
        id: chunk.id,
        label: chunk.label,
        chapter: chunk.chapter,
        section: chunk.section,
        text: chunk.text
      }))
  }
}

export function getKnowledgeStatus() {
  const { documents, chunks, builtAt } = loadSnapshot()
  const embedding = getEmbeddingState()

  return {
    documents: documents.length,
    chunks: chunks.length,
    categories: [...new Set(documents.map(doc => doc.category).filter(Boolean))],
    builtAt,
    retrieval: {
      mode: embedding.available ? 'hybrid' : 'bm25',
      tokenizer: 'cjk-bigram+synonym',
      embedding: {
        enabled: embedding.enabled,
        available: embedding.available,
        model: embedding.model,
        note: embedding.enabled ? '' : '设置 KNOWLEDGE_EMBEDDING=1 可启用向量混合检索'
      }
    }
  }
}

/**
 * 知识库检索。
 * @param {string} query 用户问题
 * @param {{ topK?: number, category?: string, minScore?: number }} options
 * @returns {Promise<{ query: string, mode: string, tookMs: number, total: number, hits: object[] }>}
 */
export async function searchKnowledge(query, options = {}) {
  const text = String(query || '').trim()
  const topK = clamp(Number(options.topK) || 5, 1, 20)
  const minScore = Number(options.minScore) || 0

  if (!text) {
    return { query: '', mode: 'bm25', tookMs: 0, total: 0, hits: [] }
  }

  const startedAt = process.hrtime.bigint()
  const { chunks, index } = loadSnapshot()
  const filter = buildFilter(options)
  const keywords = extractKeywords(text)

  // BM25 先扩大候选集，供向量通道重排
  const candidates = matchChunks(index, text, {
    topK: Math.max(topK * 4, 20),
    filter
  })

  let mode = 'bm25'
  let ranked = candidates.map(item => ({ ...item, semantic: 0 }))

  const embedding = getEmbeddingState()
  if (embedding.available) {
    const vectors = await getChunkVectors(chunks)
    const queryVector = vectors ? await embedQuery(text) : null

    if (vectors && queryVector) {
      mode = 'hybrid'
      const maxBm25 = ranked.reduce((max, item) => Math.max(max, item.score), 0) || 1
      const merged = new Map(candidates.map(item => [item.chunk.id, item]))

      chunks.forEach(chunk => {
        if (filter && !filter(chunk)) return

        const vector = vectors.get(chunk.id)
        if (!vector) return

        const similarity = cosineSimilarity(queryVector, vector)
        if (similarity <= 0.15) return

        const existing = merged.get(chunk.id)
        const lexical = existing ? existing.score / maxBm25 : 0
        merged.set(chunk.id, {
          chunk,
          score: lexical * 0.65 + similarity * 0.35,
          coverage: existing ? existing.coverage : 0,
          semantic: similarity
        })
      })

      ranked = [...merged.values()]
    }
  }

  ranked.sort((a, b) => b.score - a.score)

  const aliasTerms = findAliasTerms(text)
  const hits = ranked
    .filter(item => item.score >= minScore)
    .slice(0, topK)
    .map(item => {
      const { chunk } = item
      const aliases = aliasTerms.filter(
        term => chunk.text.includes(term) || chunk.label.includes(term)
      )
      const matchedTerms = aliases.length ? aliases.slice(0, 6) : keywords.slice(0, 4)

      return {
        id: chunk.id,
        docId: chunk.docId,
        score: Math.round(item.score * 1000) / 1000,
        title: chunk.title,
        section: chunk.label,
        category: chunk.category,
        snippet: buildSnippet(chunk.text, keywords),
        matchedTerms,
        source: chunk.source
      }
    })

  const tookMs =
    Math.round((Number(process.hrtime.bigint() - startedAt) / 1e6) * 10) / 10

  return {
    query: text,
    mode,
    tookMs,
    total: ranked.length,
    hits
  }
}

/**
 * 供 AI 问答直接拼 prompt 的精简上下文：只保留标题、小节、原文片段与出处。
 * 返回的 text 可直接追加到 system prompt，hits 可用于前端展示引用来源。
 */
export async function buildKnowledgeContext(query, options = {}) {
  const maxChars = clamp(Number(options.maxChars) || 1200, 200, 6000)
  const result = await searchKnowledge(query, { ...options, topK: options.topK || 4 })

  const picked = []
  let used = 0

  for (const hit of result.hits) {
    const line = `[手册${picked.length + 1}] ${hit.title} · ${hit.section}\n${hit.snippet}`
    if (picked.length && used + line.length > maxChars) continue
    picked.push({ ...hit, line })
    used += line.length
    if (used >= maxChars) break
  }

  return {
    query: result.query,
    mode: result.mode,
    hits: picked.map((item, index) => ({
      index: index + 1,
      id: item.id,
      docId: item.docId,
      title: item.title,
      section: item.section,
      category: item.category,
      snippet: item.snippet,
      matchedTerms: item.matchedTerms,
      score: item.score,
      source: item.source
    })),
    text: picked.map(item => item.line).join('\n\n')
  }
}

// 文档变更后重新装载（供开发期或管理员维护使用）
export function reloadKnowledge() {
  snapshot = null
  return loadSnapshot()
}
