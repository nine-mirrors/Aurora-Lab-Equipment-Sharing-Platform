import request from '@/utils/request'

export const getAiStatus = () => {
  return request({
    url: '/api/ai/status',
    method: 'get'
  })
}

// 借用到期提醒：返回当前用户剩余 N 天内（含已逾期）未归还的申请
export const getDueReminders = () => {
  return request({
    url: '/api/ai/reminders',
    method: 'get'
  })
}

export const sendAiMessage = (data) => {
  return request({
    url: '/api/ai/chat',
    method: 'post',
    data,
    timeout: 45000
  })
}

function authHeaders() {
  const token = localStorage.getItem('token')
  return token && token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}
}

function handleBlock(block, onEvent) {
  for (const line of block.split('\n')) {
    const text = line.trim()
    if (!text.startsWith('data:')) continue
    const payload = text.slice(5).trim()
    if (!payload) continue
    if (payload === '[DONE]') return true
    try {
      onEvent(JSON.parse(payload))
    } catch {
      // 忽略无法解析的心跳行
    }
  }
  return false
}

// 流式对话：axios 无法增量读取响应体，这里用原生 fetch 解析 SSE
export const streamAiMessage = async ({ messages, provider, signal, onEvent }) => {
  const response = await fetch('/api/ai/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ messages, provider }),
    signal
  })

  if (!response.ok) {
    let message = 'AI 服务暂时不可用'
    try {
      const body = await response.json()
      if (body?.message) message = body.message
    } catch {
      // 保留默认提示
    }
    throw new Error(message)
  }

  if (!response.body) throw new Error('当前浏览器不支持流式响应')

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let finished = false

  while (!finished) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let index
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      if (handleBlock(block, onEvent)) finished = true
    }
  }

  if (!finished && buffer.trim()) handleBlock(buffer, onEvent)
}

// 通用 SSE 读取：把 data: 事件逐条回调，遇到 [DONE] 结束
async function readEventStream(response, onEvent) {
  if (!response.body) throw new Error('当前浏览器不支持流式响应')

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let finished = false

  while (!finished) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let index
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      if (handleBlock(block, onEvent)) finished = true
    }
  }

  if (!finished && buffer.trim()) handleBlock(buffer, onEvent)
}

async function postEventStream(url, body, { signal, onEvent } = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
    signal
  })

  if (!response.ok) {
    let message = 'AI 服务暂时不可用'
    try {
      const data = await response.json()
      if (data?.message) message = data.message
    } catch {
      // 保留默认提示
    }
    throw new Error(message)
  }

  await readEventStream(response, onEvent)
}

// AI 生成的动作用户确认后才执行
export const confirmAiAction = (id) => {
  return request({
    url: `/api/ai/actions/${encodeURIComponent(id)}/confirm`,
    method: 'post'
  })
}

export const cancelAiAction = (id) => {
  return request({
    url: `/api/ai/actions/${encodeURIComponent(id)}/cancel`,
    method: 'post'
  })
}

// 管理员审批建议（仅建议，不自动通过）
export const getReviewSuggestion = (bookingId, provider = 'qwen') => {
  return request({
    url: '/api/ai/review',
    method: 'post',
    data: { booking_id: bookingId, provider },
    timeout: 45000
  })
}

// AI 起草公告：一句话要点 → 标题 / 级别 / 正文
export const generateAnnouncement = (prompt, provider = 'qwen') => {
  return request({
    url: '/api/ai/announcement',
    method: 'post',
    data: { prompt, provider },
    timeout: 45000
  })
}

// 流式起草公告：delta 逐字返回，最后给出 result 结构化结果
export const streamAnnouncement = ({ prompt, provider = 'qwen', signal, onEvent }) => {
  return postEventStream('/api/ai/announcement/stream', { prompt, provider }, { signal, onEvent })
}

// 流式审批建议：delta 为纯文本，最后给出 result
export const streamReviewSuggestion = ({ bookingId, provider = 'qwen', signal, onEvent }) => {
  return postEventStream(
    '/api/ai/review/stream',
    { booking_id: bookingId, provider },
    { signal, onEvent }
  )
}

// AI 引用来源预览：按手册 id 读取原文与全部小节
export const getKnowledgeDocument = id => {
  return request({
    url: `/api/ai/knowledge/documents/${encodeURIComponent(id)}`,
    method: 'get'
  })
}
