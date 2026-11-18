import { Router } from 'express'
import { requireAuth } from '../auth.js'
import { chat, composeAnnouncement, composeAnnouncementStream, getAiStatus, reviewBooking, reviewBookingStream, streamChat } from '../ai.js'
import { getDB, saveDB } from '../db.js'
import { getBoolSetting } from '../settings.js'
import { actionView, getAction, markAction } from '../ai-actions.js'
import { createBooking, syncDeviceStock } from '../services/booking-service.js'
import { getDueReminderView } from '../services/due-reminder-service.js'
import { logBusiness } from '../logger.js'
import { notify } from '../notify.js'

const router = Router()

const ok = (res, data = null, message = '操作成功') =>
  res.json({ code: 200, message, data })
const fail = (res, message, code = 400) =>
  res.json({ code, message, data: null })

router.get('/ai/status', requireAuth(), (req, res) => {
  ok(res, getAiStatus())
})

// 借用到期提醒：借期剩余 N 天内（含已逾期）且尚未归还的申请。
// 纯读接口：提醒由启动/定时任务持久化，这里只读取当前用户可见的提醒。
router.get('/ai/reminders', requireAuth(), (req, res) => {
  const db = getDB()
  const view = getDueReminderView(db, req.user.id)

  ok(res, {
    today: view.today,
    thresholdDays: view.threshold,
    items: view.items
  })
})

router.post('/ai/chat', requireAuth(), async (req, res, next) => {
  try {
    const { messages, provider } = req.body || {}

    if (!Array.isArray(messages) || !messages.length) {
      return fail(res, '消息内容不能为空')
    }

    const latest = messages[messages.length - 1]
    if (!latest || String(latest.content || '').trim().length === 0) {
      return fail(res, '请输入问题内容')
    }

    const data = await chat({
      messages,
      provider: provider === 'deepseek' ? 'deepseek' : 'qwen',
      user: req.user
    })

    ok(res, data)
  } catch (error) {
    next(error)
  }
})

// 流式 Agent：SSE 推送 meta / step / delta / action / devices / done 事件
router.post('/ai/chat/stream', requireAuth(), async (req, res) => {
  const { messages, provider } = req.body || {}

  if (!Array.isArray(messages) || !messages.length) {
    return fail(res, '消息内容不能为空')
  }

  const latest = messages[messages.length - 1]
  if (!latest || String(latest.content || '').trim().length === 0) {
    return fail(res, '请输入问题内容')
  }

  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  if (typeof res.flushHeaders === 'function') res.flushHeaders()

  let closed = false
  const controller = new AbortController()

  const send = event => {
    if (closed) return
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    } catch {
      closed = true
    }
  }

  // 用 res 的 close 判断连接是否断开：req 的 close 在 body 读完后就会触发
  res.on('close', () => {
    closed = true
    controller.abort()
  })

  res.write(': connected\n\n')

  try {
    await streamChat({
      messages,
      provider: provider === 'deepseek' ? 'deepseek' : 'qwen',
      user: req.user,
      onEvent: send,
      signal: controller.signal
    })
  } catch (error) {
    send({
      type: 'error',
      message: error?.name === 'AbortError' ? '请求已取消' : error.message || 'AI 服务暂时不可用'
    })
  } finally {
    if (!closed) {
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }
})

// 有副作用的动作必须由用户确认，AI 只能生成草稿
router.post('/ai/actions/:id/confirm', requireAuth(), (req, res) => {
  const action = getAction(req.params.id, req.user.id)
  if (!action) return fail(res, '操作不存在、已过期或无权确认，请重新发起', 404)
  if (action.status !== 'pending') return fail(res, '该操作已处理，请勿重复提交', 409)

  const db = getDB()
  const result = createBooking(db, req.user, { ...action.payload, agreement: true })
  if (!result.ok) {
    markAction(action.id, 'failed')
    logBusiness('ai.booking.failed', {
      actionId: action.id,
      userId: req.user.id,
      reason: result.message
    })
    return fail(res, result.message, result.code || 400)
  }

  const { booking } = result
  const updated = markAction(action.id, 'confirmed')

  logBusiness('booking.create', {
    source: 'ai',
    actionId: action.id,
    bookingId: booking.id,
    userId: req.user.id,
    deviceId: booking.device_id,
    borrowStart: booking.borrow_start,
    borrowEnd: booking.borrow_end
  })
  notify(req.user.id, {
    type: 'info',
    title: '借用申请已提交',
    content: `「${booking.device_name}」的申请已提交，等待管理员审核。`,
    link: '/applyRecord'
  })
  syncDeviceStock(db)
  saveDB()

  ok(res, { booking, action: actionView(updated) }, '借用申请已提交，等待管理员审核')
})

router.post('/ai/actions/:id/cancel', requireAuth(), (req, res) => {
  const action = getAction(req.params.id, req.user.id)
  if (!action) return fail(res, '操作不存在、已过期或无权取消', 404)
  if (action.status !== 'pending') return fail(res, '该操作已处理', 409)

  markAction(action.id, 'cancelled')
  ok(res, { action_id: action.id, status: 'cancelled' }, '已取消该操作')
})

router.post('/ai/review', requireAuth(['admin']), async (req, res) => {
  try {
    if (!getBoolSetting(getDB(), 'ai_review_enabled', true)) {
      return fail(res, '管理员已关闭 AI 审批建议', 403)
    }

    const { booking_id, provider } = req.body || {}
    if (!booking_id) return fail(res, '缺少申请编号')

    const data = await reviewBooking({
      bookingId: booking_id,
      provider: provider === 'deepseek' ? 'deepseek' : 'qwen'
    })

    ok(res, data)
  } catch (error) {
    fail(res, error.message || '审批建议生成失败')
  }
})

// AI 起草公告：一句话要点 → 标题 / 级别 / 正文
router.post('/ai/announcement', requireAuth(['admin']), async (req, res) => {
  try {
    const { prompt, provider } = req.body || {}
    const data = await composeAnnouncement({
      prompt,
      provider: provider === 'deepseek' ? 'deepseek' : 'qwen'
    })
    ok(res, data, '公告草稿已生成')
  } catch (error) {
    fail(res, error.message || '公告生成失败')
  }
})

// 事件流通用头部：SSE 分块推送，告诉代理不要缓冲
function openEventStream(res) {
  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  if (typeof res.flushHeaders === 'function') res.flushHeaders()
  res.write(': connected\n\n')
}

// 流式起草公告：逐字输出 JSON，前端可边收边回填表单
router.post('/ai/announcement/stream', requireAuth(['admin']), async (req, res) => {
  const { prompt, provider } = req.body || {}
  openEventStream(res)

  let closed = false
  const controller = new AbortController()
  const send = event => {
    if (closed) return
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    } catch {
      closed = true
    }
  }

  res.on('close', () => {
    closed = true
    controller.abort()
  })

  try {
    await composeAnnouncementStream({
      prompt,
      provider: provider === 'deepseek' ? 'deepseek' : 'qwen',
      onEvent: send,
      signal: controller.signal
    })
  } catch (error) {
    send({ type: 'error', message: error.message || '公告生成失败' })
  } finally {
    if (!closed) {
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }
})

// 流式审批建议：文本逐段返回，结束后再给出结构化结果
router.post('/ai/review/stream', requireAuth(['admin']), async (req, res) => {
  const { booking_id, provider } = req.body || {}
  if (!booking_id) return fail(res, '缺少申请编号')
  if (!getBoolSetting(getDB(), 'ai_review_enabled', true)) {
    return fail(res, '管理员已关闭 AI 审批建议', 403)
  }

  openEventStream(res)

  let closed = false
  const controller = new AbortController()
  const send = event => {
    if (closed) return
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    } catch {
      closed = true
    }
  }

  res.on('close', () => {
    closed = true
    controller.abort()
  })

  try {
    await reviewBookingStream({
      bookingId: booking_id,
      provider: provider === 'deepseek' ? 'deepseek' : 'qwen',
      onEvent: send,
      signal: controller.signal
    })
  } catch (error) {
    send({ type: 'error', message: error.message || '审批建议生成失败' })
  } finally {
    if (!closed) {
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }
})

export default router
