// 设备手册知识库检索接口：与 AI 问答解耦，可被任意后端模块或前端直接调用。
import { Router } from 'express'

import { requireAuth } from '../auth.js'
import {
  getDocument,
  getKnowledgeStatus,
  listDocuments,
  searchKnowledge
} from '../knowledge/index.js'

const router = Router()

const ok = (res, data = null, message = '操作成功') =>
  res.json({ code: 200, message, data })
const fail = (res, message, code = 400) =>
  res.json({ code, message, data: null })

function readOptions(source) {
  return {
    topK: Number(source.topK) || 5,
    category: String(source.category || '').trim(),
    minScore: Number(source.minScore) || 0
  }
}

function normalizeQuery(value) {
  return String(value || '').trim()
}

router.get('/ai/knowledge/status', requireAuth(), (req, res) => {
  ok(res, getKnowledgeStatus())
})

router.get('/ai/knowledge/documents', requireAuth(), (req, res) => {
  ok(res, { total: listDocuments().length, documents: listDocuments() })
})

router.get('/ai/knowledge/documents/:id', requireAuth(), (req, res) => {
  const doc = getDocument(String(req.params.id || ''))
  if (!doc) return fail(res, '手册不存在', 404)
  ok(res, doc)
})

router.get('/ai/knowledge/search', requireAuth(), async (req, res, next) => {
  try {
    const query = normalizeQuery(req.query.q || req.query.query)

    if (!query) return fail(res, '缺少检索问题')
    if (query.length > 200) return fail(res, '检索问题不能超过 200 个字符')

    const data = await searchKnowledge(query, readOptions(req.query))
    ok(res, data, `命中 ${data.hits.length} 条`)
  } catch (error) {
    next(error)
  }
})

router.post('/ai/knowledge/search', requireAuth(), async (req, res, next) => {
  try {
    const body = req.body || {}
    const query = normalizeQuery(body.query || body.q)

    if (!query) return fail(res, '缺少检索问题')
    if (query.length > 200) return fail(res, '检索问题不能超过 200 个字符')

    const data = await searchKnowledge(query, readOptions(body))
    ok(res, data, `命中 ${data.hits.length} 条`)
  } catch (error) {
    next(error)
  }
})

export default router
