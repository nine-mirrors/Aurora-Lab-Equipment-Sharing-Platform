import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildKnowledgeContext,
  getKnowledgeStatus,
  listDocuments,
  searchKnowledge
} from '../../server/knowledge/index.js'

test('知识库覆盖项目真实设备分类并完成小节切片', () => {
  const status = getKnowledgeStatus()

  assert.equal(status.documents, 14, '应按 14 个设备分类各建一篇文档')
  assert.ok(status.chunks >= 100, `切片数量过少：${status.chunks}`)
  assert.ok(status.categories.includes('化学分析'))
  assert.ok(status.categories.includes('无人机'))
  assert.equal(status.retrieval.mode, 'bm25', '未开启向量时默认走 BM25')
})

test('文档元信息包含真实设备名', () => {
  const chemistry = listDocuments().find(doc => doc.category === '化学分析')
  assert.ok(chemistry)
  assert.ok(chemistry.devices.includes('高速离心机'))
})

test('问「离心机盖子打不开怎么办」命中对应故障小节并返回出处', async () => {
  const result = await searchKnowledge('离心机盖子打不开怎么办')

  assert.ok(result.hits.length > 0, '应至少命中一条')

  const top = result.hits[0]
  assert.equal(top.title, '化学分析设备操作与故障处理手册')
  assert.ok(top.section.includes('常见故障处理'), `命中小节不正确：${top.section}`)
  assert.ok(top.section.includes('高速离心机'), `命中小节不正确：${top.section}`)
  assert.ok(top.snippet.includes('盖子'), `片段未包含原文：${top.snippet}`)
  assert.ok(top.source.includes('08-chemical-analysis.md'), `出处不正确：${top.source}`)
  assert.equal(result.mode, 'bm25')
  assert.ok(top.score > 0)
})

test('AI 上下文接口返回可直接拼接的出处文本', async () => {
  const context = await buildKnowledgeContext('离心机盖子打不开怎么办')

  assert.ok(context.hits.length > 0)
  assert.ok(context.text.includes('高速离心机'))
  assert.ok(context.text.includes('化学分析设备操作与故障处理手册'))
  assert.ok(context.hits[0].section.includes('常见故障处理'))
  assert.ok(context.hits[0].source.includes('.md#'))
})

test('口语化提问可召回对应分类', async () => {
  const cases = [
    { query: '示波器没有波形怎么办', category: '电子测量' },
    { query: 'PCR 热盖报错怎么处理', category: '生物实验' },
    { query: '无人机飞行需要报备吗', category: '无人机' },
    { query: '3D 打印机堵头怎么解决', category: '增材制造' },
    { query: '激光雕刻机安全吗', category: '机械加工' },
    { query: '电子天平称量不准', category: '化学分析' }
  ]

  for (const item of cases) {
    const result = await searchKnowledge(item.query, { topK: 3 })
    assert.ok(result.hits.length > 0, `未命中：${item.query}`)
    assert.ok(
      result.hits.some(hit => hit.category === item.category),
      `${item.query} 未召回 ${item.category}，实际：${result.hits.map(hit => hit.category).join('/')}`
    )
  }
})

test('支持按分类过滤并限制返回数量', async () => {
  const result = await searchKnowledge('设备维护', { category: '光学仪器', topK: 3 })

  assert.ok(result.hits.length <= 3)
  assert.ok(result.hits.every(hit => hit.category === '光学仪器'))
})

test('空问题返回空结果而不是报错', async () => {
  const result = await searchKnowledge('   ')

  assert.equal(result.hits.length, 0)
  assert.equal(result.total, 0)
})
