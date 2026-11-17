// 可选向量通道：调用通义千问 text-embedding（DashScope 兼容模式）为知识片段生成向量，
// 用于 BM25 结果与语义结果的混合排序。未开启或调用失败时自动退回纯 BM25，
// 保证离线环境下检索始终可用。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CACHE_FILE = path.join(__dirname, '..', 'data', 'knowledge', 'embeddings.json')

const MODEL = process.env.KNOWLEDGE_EMBEDDING_MODEL || 'text-embedding-v3'
const BATCH_SIZE = 10
const REQUEST_TIMEOUT = 20000
const BUILD_TIMEOUT = 90000

let cache = null
let vectors = null
let pending = null

function baseUrl() {
  const value = process.env.QWEN_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  return value.replace(/\/+$/, '')
}

function apiKey() {
  return String(process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY || '').trim()
}

/**
 * 向量通道默认关闭，只有显式设置 KNOWLEDGE_EMBEDDING=1 且存在 API Key 时才启用。
 * 这样本地演示与单元测试始终走可离线复现的 BM25。
 */
export function getEmbeddingState() {
  const enabled = process.env.KNOWLEDGE_EMBEDDING === '1'
  return {
    enabled,
    available: enabled && Boolean(apiKey()),
    model: MODEL
  }
}

function contentHash(chunks) {
  const hash = crypto.createHash('sha1')
  chunks.forEach(chunk => {
    hash.update(chunk.id)
    hash.update(chunk.text)
  })
  return hash.digest('hex')
}

function readCache() {
  if (cache !== null) return cache
  try {
    cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'))
  } catch {
    cache = {}
  }
  return cache
}

function persistCache(data) {
  cache = data
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true })
    fs.writeFileSync(CACHE_FILE, JSON.stringify(data), 'utf-8')
  } catch (error) {
    console.warn('[knowledge] 向量缓存写入失败：', error.message)
  }
}

async function requestEmbeddings(texts) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)

  try {
    const response = await fetch(`${baseUrl()}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey()}`
      },
      body: JSON.stringify({ model: MODEL, input: texts, encoding_format: 'float' }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`embedding 接口返回 ${response.status}${body ? `：${body.slice(0, 120)}` : ''}`)
    }

    const data = await response.json()
    const list = Array.isArray(data?.data) ? data.data : []
    return list
      .slice()
      .sort((a, b) => Number(a.index) - Number(b.index))
      .map(item => item.embedding)
  } finally {
    clearTimeout(timer)
  }
}

async function buildVectors(chunks) {
  const hash = contentHash(chunks)
  const cached = readCache()

  if (
    cached.hash === hash &&
    cached.model === MODEL &&
    cached.vectors &&
    Object.keys(cached.vectors).length === chunks.length
  ) {
    vectors = new Map(
      Object.entries(cached.vectors).map(([id, vector]) => [id, Float32Array.from(vector)])
    )
    return vectors
  }

  const startedAt = Date.now()
  const map = new Map()

  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    if (Date.now() - startedAt > BUILD_TIMEOUT) throw new Error('向量构建超时')
    const batch = chunks.slice(i, i + BATCH_SIZE)
    const payloads = batch.map(chunk => `${chunk.title} ${chunk.label}\n${chunk.text}`)
    const result = await requestEmbeddings(payloads)
    batch.forEach((chunk, index) => {
      const vector = result[index]
      if (Array.isArray(vector) && vector.length) map.set(chunk.id, Float32Array.from(vector))
    })
  }

  persistCache({
    hash,
    model: MODEL,
    dim: map.size ? map.values().next().value.length : 0,
    built_at: new Date().toISOString(),
    vectors: Object.fromEntries([...map].map(([id, vector]) => [id, [...vector]]))
  })

  vectors = map
  return map
}

export async function getChunkVectors(chunks) {
  if (!getEmbeddingState().available) return null
  if (vectors) return vectors
  if (pending) return pending

  pending = buildVectors(chunks)
    .catch(error => {
      console.warn('[knowledge] 向量构建失败，已回退 BM25：', error.message)
      return null
    })
    .finally(() => {
      pending = null
    })

  return pending
}

export async function embedQuery(text) {
  if (!getEmbeddingState().available) return null

  try {
    const [vector] = await requestEmbeddings([String(text)])
    return Array.isArray(vector) && vector.length ? Float32Array.from(vector) : null
  } catch (error) {
    console.warn('[knowledge] 查询向量生成失败，已回退 BM25：', error.message)
    return null
  }
}

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0

  let dot = 0
  let normA = 0
  let normB = 0

  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }

  if (!normA || !normB) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}
