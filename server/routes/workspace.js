import { Router } from 'express'
import { getDB, saveDB, nextId } from '../db.js'
import { requireAuth } from '../auth.js'
import { getNumberSetting } from '../settings.js'
import {
  dismissDueNotifications,
  listUserNotifications
} from '../services/due-reminder-service.js'

const router = Router()

const ok = (res, data = null, message = '操作成功') =>
  res.json({ code: 200, message, data })
const fail = (res, message, code = 400) =>
  res.json({ code, message, data: null })

const ANNOUNCEMENT_TYPE = { important: 'notice', warning: 'warn', info: 'info' }

/**
 * 把启用中的平台公告同步到当前用户的站内通知：
 * - 用 announcement_id 去重，公告更新时同步标题与正文；
 * - 公告停用或删除后移除对应通知，避免留下无效入口；
 * - 通知时间沿用公告发布时间，保持与公告列表一致的先后顺序；
 * - 用户执行「清空全部」后，不再补回清空之前发布的公告，之后新发布的公告仍会同步。
 */
export function syncAnnouncementNotifications(db, userId) {
  if (!Array.isArray(db.notifications)) db.notifications = []

  const user = (db.users || []).find(item => item.id === userId)
  const clearedAt = new Date(user?.announcement_notifications_cleared_at || 0).getTime()

  const active = (db.announcements || []).filter(item => Number(item.is_active))
  const activeIds = new Set(active.map(item => item.id))

  const before = db.notifications.length
  db.notifications = db.notifications.filter(
    item =>
      !(
        item.user_id === userId &&
        item.announcement_id &&
        !activeIds.has(item.announcement_id)
      )
  )
  let changed = before !== db.notifications.length

  active.forEach(announcement => {
    const content =
      String(announcement.content || '').trim() || '该公告暂无正文内容，点击查看详情。'
    const link = `/announcements/${announcement.id}`
    const existing = db.notifications.find(
      item => item.user_id === userId && item.announcement_id === announcement.id
    )

    if (existing) {
      // 用户主动清空过的公告保持隐藏，不因下次加载重新出现
      if (existing.dismissed_at) return
      if (
        existing.title !== announcement.title ||
        existing.content !== content ||
        existing.link !== link
      ) {
        existing.title = announcement.title
        existing.content = content
        existing.link = link
        changed = true
      }
      return
    }

    // 清空全部之后，只补同步发布时间晚于清空时间的公告
    const publishedAt = new Date(announcement.published_at).getTime()
    if (clearedAt && (!Number.isFinite(publishedAt) || publishedAt <= clearedAt)) return

    db.notifications.push({
      id: nextId('notifications'),
      user_id: userId,
      type: ANNOUNCEMENT_TYPE[announcement.level] || 'info',
      title: announcement.title || '平台公告',
      content,
      link,
      announcement_id: announcement.id,
      read: false,
      created_at: announcement.published_at || new Date().toISOString(),
      read_at: null
    })
    changed = true
  })

  return changed
}

// 公开借用规则（登录用户可读，用于前端日期选择器前置限制）
router.get('/settings/public', requireAuth(), (req, res) => {
  const db = getDB()
  ok(res, {
    max_borrow_days: getNumberSetting(db, 'max_borrow_days', 90),
    max_renew_days: getNumberSetting(db, 'max_renew_days', 30),
    booking_advance_days: getNumberSetting(db, 'booking_advance_days', 30),
    max_active_bookings: getNumberSetting(db, 'max_active_bookings', 3)
  })
})

// 当前用户站内通知：纯读接口，公告与到期提醒由启动/定时任务统一同步
router.get('/notifications', requireAuth(), (req, res) => {
  const db = getDB()

  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 30))

  const list = listUserNotifications(db, req.user.id)

  ok(res, {
    list: list.slice((page - 1) * pageSize, page * pageSize),
    total: list.length,
    unread: list.filter(item => !item.read).length
  })
})

router.patch('/notifications/read-all', requireAuth(), (req, res) => {
  const db = getDB()
  const now = new Date().toISOString()
  let count = 0

  ;(db.notifications || []).forEach(item => {
    if (item.user_id !== req.user.id || item.read) return
    // 已忽略的到期提醒、已清空的公告不再参与未读统计
    if (item.dismissed_at) return
    item.read = true
    item.read_at = now
    count += 1
  })

  saveDB()
  ok(res, { count }, '已全部标记为已读')
})

// 忽略到期提醒：气泡与通知中心共用，同一账号在其他设备登录后同样生效
router.post('/notifications/due/dismiss', requireAuth(), (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : []
  if (!ids.length) return fail(res, '缺少需要忽略的提醒')

  const db = getDB()
  const count = dismissDueNotifications(db, req.user.id, ids)
  if (count) saveDB()

  ok(res, { count }, '已忽略到期提醒')
})

router.delete('/notifications', requireAuth(), (req, res) => {
  const db = getDB()
  const now = new Date().toISOString()
  let removed = 0
  let dismissed = 0

  db.notifications = (db.notifications || []).filter(item => {
    if (item.user_id !== req.user.id) return true
    // 到期提醒与公告保留记录做软忽略：前者用于去重，后者避免清空后又被同步回来
    if (item.source === 'due' || item.announcement_id) {
      if (!item.dismissed_at) {
        item.dismissed_at = now
        item.read = true
        item.read_at = item.read_at || now
        dismissed += 1
      }
      return true
    }
    removed += 1
    return false
  })

  // 记录清空时间：之后同步公告时不再补回清空前的公告
  const user = (db.users || []).find(item => item.id === req.user.id)
  if (user) user.announcement_notifications_cleared_at = new Date().toISOString()

  saveDB()
  ok(res, { count: removed + dismissed }, '已清空全部通知')
})

router.patch('/notifications/:id/read', requireAuth(), (req, res) => {
  const db = getDB()
  const notification = (db.notifications || []).find(
    item => item.id === Number(req.params.id) && item.user_id === req.user.id
  )
  if (!notification) return fail(res, '通知不存在', 404)

  notification.read = true
  notification.read_at = new Date().toISOString()
  saveDB()
  ok(res, notification, '已标记为已读')
})

// 平台公告
router.get('/announcements', requireAuth(), (req, res) => {
  const list = (getDB().announcements || [])
    .filter(item => Number(item.is_active))
    .sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
  ok(res, { list, total: list.length })
})

// 当前用户信用流水
router.get('/me/credit-logs', requireAuth(), (req, res) => {
  const db = getDB()
  const list = (db.credit_logs || [])
    .filter(item => item.user_id === req.user.id)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 50)

  ok(res, {
    score: req.user.credit_score ?? 100,
    list
  })
})

// 管理员审计日志
router.get('/admin/audit-logs', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 20))
  const keyword = String(req.query.keyword || '').trim().toLowerCase()
  const action = String(req.query.action || '').trim()

  let list = [...(db.audit_logs || [])]

  if (action && action !== 'all') {
    list = list.filter(item => item.action === action)
  }

  if (keyword) {
    list = list.filter(
      item =>
        String(item.actor_name || '').toLowerCase().includes(keyword) ||
        String(item.target_name || '').toLowerCase().includes(keyword) ||
        String(item.detail || '').toLowerCase().includes(keyword)
    )
  }

  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))

  ok(res, {
    list: list.slice((page - 1) * pageSize, page * pageSize),
    total: list.length
  })
})

// 数据库表规模（管理端展示，便于确认数据厚度）
router.get('/admin/database', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const tables = [
    ['users', '用户'],
    ['departments', '院系'],
    ['labs', '实验室场地'],
    ['categories', '设备分类'],
    ['devices', '设备档案'],
    ['bookings', '借用申请'],
    ['maintenance', '维护工单'],
    ['notifications', '站内通知'],
    ['announcements', '平台公告'],
    ['favorites', '收藏关系'],
    ['credit_logs', '信用流水'],
    ['login_logs', '登录日志'],
    ['audit_logs', '审计日志'],
    ['settings', '系统设置'],
    ['push_subscriptions', '推送订阅（浏览器授权后生成）']
  ].map(([key, label]) => ({
    key,
    label,
    count: Array.isArray(db[key]) ? db[key].length : 0
  }))
  tables.sort((a, b) => b.count - a.count)

  ok(res, {
    schemaVersion: db.meta?.schemaVersion || 0,
    tables,
    total: tables.reduce((sum, item) => sum + item.count, 0)
  })
})

export default router
