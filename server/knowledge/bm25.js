// 纯本地 BM25 检索：离线可运行，不依赖向量库或外部服务。
import { buildTokenWeights, normalizeQuery, segment } from './tokenizer.js'

const K1 = 1.5
const B = 0.75

/**
 * 为切片建立倒排统计。标题与小节名单独加权，保证「常见故障处理 · 高速离心机」
 * 这类小节在提问时优先命中。
 */
export function createIndex(chunks) {
  const docs = chunks.map(chunk => {
    const terms = buildTokenWeights(chunk.text, { weight: 1 })
    const headingWeights = buildTokenWeights(chunk.headingText || chunk.label, { weight: 2.2 })

    headingWeights.forEach((weight, term) => {
      terms.set(term, (terms.get(term) || 0) + weight)
    })

    // 文档标题、分类与设备清单只做轻量词袋，让「嵌入式」这类分类词能命中整篇手册，
    // 不参与同义扩展，避免把「示波器」的探头词扩散到同类别的每个小节。
    const contextText = [chunk.docTitle || chunk.title, chunk.category, ...(chunk.docDevices || [])]
      .filter(Boolean)
      .join(' ')
    segment(contextText).forEach(term => {
      terms.set(term, (terms.get(term) || 0) + 1.2)
    })

    let length = 0
    terms.forEach(weight => {
      length += weight
    })

    return { terms, length }
  })

  const df = new Map()
  docs.forEach(doc => {
    doc.terms.forEach((_weight, term) => {
      df.set(term, (df.get(term) || 0) + 1)
    })
  })

  const idf = new Map()
  df.forEach((count, term) => {
    idf.set(term, Math.log(1 + (docs.length - count + 0.5) / (count + 0.5)))
  })

  const totalLength = docs.reduce((sum, doc) => sum + doc.length, 0)

  return {
    chunks,
    docs,
    idf,
    avgLength: docs.length ? totalLength / docs.length : 1
  }
}

/**
 * @param {object} index createIndex 的返回结果
 * @param {string} query 用户问题
 * @param {{ topK?: number, filter?: (chunk: object) => boolean }} options
 * @returns {{ chunk: object, score: number, coverage: number }[]}
 */
export function matchChunks(index, query, { topK = 5, filter = null } = {}) {
  const queryWeights = buildTokenWeights(normalizeQuery(query), { weight: 1 })
  if (!queryWeights.size) return []

  let totalQueryWeight = 0
  queryWeights.forEach(weight => {
    totalQueryWeight += weight
  })

  const results = []

  index.chunks.forEach((chunk, position) => {
    if (filter && !filter(chunk)) return

    const doc = index.docs[position]
    let score = 0
    let covered = 0

    queryWeights.forEach((queryWeight, term) => {
      const tf = doc.terms.get(term)
      if (!tf) return

      covered += queryWeight
      const idf = index.idf.get(term) || 0
      const normalizer = tf + K1 * (1 - B + B * (doc.length / index.avgLength))
      score += queryWeight * idf * ((tf * (K1 + 1)) / normalizer)
    })

    if (score <= 0) return

    results.push({
      chunk,
      score,
      coverage: totalQueryWeight ? covered / totalQueryWeight : 0
    })
  })

  results.sort((a, b) => b.score - a.score || b.coverage - a.coverage)
  return results.slice(0, topK)
}
