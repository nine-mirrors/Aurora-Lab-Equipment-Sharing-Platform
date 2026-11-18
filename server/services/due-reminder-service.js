import { getBoolSetting, getNumberSetting } from '../settings.js'
import { notify } from '../notify.js'
import { dateKey } from './booking-service.js'

const DAY_MS = 86400000
// 口径与 booking-service 一致：approved/returning 才代表设备在用户手里，returning 是已提交归还待核验
const DUE_REMINDER_STATUS = ['approved', 'returning']
const LEGACY_DUE_TITLE = '设备即将到期'

function addDaysKey(key, days) {
  const date = new Date(`${key}T00:00:00`)
  date.setDate(date.getDate() + days)
  return dateKey(date)
}

// 阈值唯一读取点：settings.due_reminder_days → 环境变量 → 默认 3 天
export function dueReminderThreshold(db) {
  const envDays = Number(process.env.AI_DUE_REMINDER_DAYS)
  const fallback = Number.isFinite(envDays) && envDays > 0 ? envDays : 3
  return Math.min(365, Math.max(1, getNumberSetting(db, 'due_reminder_days', fallback)))
}

// 自动到期提醒总开关唯一读取点
export function isDueReminderEnabled(db) {
  return getBoolSetting(db, 'auto_overdue_reminder', true)
}

function dueTitle(item) {
  return item.overdue ? '设备已逾期' : LEGACY_DUE_TITLE
}

function dueContent(item) {
  const marker = `申请 #${item.booking_id}`
  if (item.overdue) {
    return `「${item.device_name}」已逾期 ${Math.abs(
      Number(item.days_left) || 0
    )} 天（${marker}），请尽快归还。`
  }
  const dueText = Number(item.days_left) === 0 ? '今天到期' : `剩 ${item.days_left} 天`
  return `「${item.device_name}」将于 ${item.due_date} 到期（${marker}，${dueText}）${
    item.status === 'returning' ? '，已提交归还待核验' : ''
  }。`
}

function buildDueItems(db, userId, today, threshold) {
  const limitDate = addDaysKey(today, threshold)
  return (db.bookings || [])
    .filter(item => item.user_id === userId)
    .filter(item => DUE_REMINDER_STATUS.includes(item.status))
    .filter(item => item.borrow_end && item.borrow_end <= limitDate)
    .sort((a, b) => String(a.borrow_end).localeCompare(String(b.borrow_end)) || a.id - b.id)
    .map(item => {
      const daysLeft = Math.round(
        (new Date(`${item.borrow_end}T00:00:00`) - new Date(`${today}T00:00:00`)) / DAY_MS
      )
      return {
        booking_id: item.id,
        device_id: item.device_id,
        device_name: item.device_name,
        due_date: item.borrow_end,
        days_left: daysLeft,
        overdue: daysLeft < 0,
        status: item.status,
        link: `/applyRecord?booking=${item.id}`,
        due_key: `${item.id}-${item.borrow_end}`
      }
    })
}

function dueRecordMap(db, userId) {
  return new Map(
    (db.notifications || [])
      .filter(item => item.user_id === userId && item.source === 'due')
      .map(item => [item.due_key, item])
  )
}

/** 只读视图：当前到期申请与已持久化提醒按 due_key 关联，不产生任何写入 */
export function getDueReminderView(db, userId) {
  const today = dateKey()
  const threshold = dueReminderThreshold(db)
  if (!isDueReminderEnabled(db)) return { today, threshold, items: [] }

  const records = dueRecordMap(db, userId)
  const items = buildDueItems(db, userId, today, threshold)
    .map(item => {
      const record = records.get(item.due_key)
      if (!record || record.dismissed_at) return null
      return {
        ...item,
        notification_id: record.id,
        read: Boolean(record.read)
      }
    })
    .filter(Boolean)

  return { today, threshold, items }
}

/**
 * 单一到期提醒生成逻辑：同步当前用户的到期申请为持久化站内通知。
 * - 只由启动任务 / 定时任务调用，GET 接口不再触发写入；
 * - 同一申请 + 同一到期日只保留一条记录，重复调用不会重复提醒；
 * - 归还、取消、续借改期后旧记录被清理，忽略状态随之失效；
 * - dismissed_at 非空的记录保留在库中用于去重，但不再返回给前端。
 */
export function syncDueNotifications(db, userId) {
  if (!Array.isArray(db.notifications)) db.notifications = []

  const today = dateKey()
  const threshold = dueReminderThreshold(db)
  const items = buildDueItems(db, userId, today, threshold)
  const activeKeys = new Set(items.map(item => item.due_key))
  const created = []
  let changed = false

  const before = db.notifications.length
  db.notifications = db.notifications.filter(item => {
    if (item.user_id !== userId || item.source !== 'due') return true
    return activeKeys.has(item.due_key)
  })
  if (db.notifications.length !== before) changed = true

  // 关闭自动提醒后不再生成新提醒；已有记录保留，重新开启后可继续使用
  if (!isDueReminderEnabled(db)) {
    return { today, threshold, items: [], created, changed }
  }

  items.forEach(item => {
    let record = db.notifications.find(
      entry =>
        entry.user_id === userId &&
        entry.source === 'due' &&
        entry.due_key === item.due_key
    )

    if (!record) {
      record = notify(userId, {
        type: 'due',
        title: dueTitle(item),
        content: dueContent(item),
        link: item.link
      })
      record.source = 'due'
      record.booking_id = item.booking_id
      record.device_id = item.device_id
      record.device_name = item.device_name
      record.due_date = item.due_date
      record.due_key = item.due_key
      record.dismissed_at = null
      created.push(record)
      changed = true
      return
    }

    const patch = {
      title: dueTitle(item),
      content: dueContent(item),
      link: item.link,
      booking_id: item.booking_id,
      device_id: item.device_id,
      device_name: item.device_name,
      due_date: item.due_date,
      due_key: item.due_key
    }
    Object.entries(patch).forEach(([key, value]) => {
      if (record[key] !== value) {
        record[key] = value
        changed = true
      }
    })
    if (record.dismissed_at === undefined) {
      record.dismissed_at = null
      changed = true
    }
  })

  const records = dueRecordMap(db, userId)
  const visible = items
    .map(item => {
      const record = records.get(item.due_key)
      if (!record || record.dismissed_at) return null
      return {
        ...item,
        notification_id: record.id,
        read: Boolean(record.read)
      }
    })
    .filter(Boolean)

  return { today, threshold, items: visible, created, changed }
}

/**
 * 定时任务入口：扫描所有可能有到期申请的用户。
 * 只在这一处批量生成提醒，返回新建数量与是否有数据变更。
 */
export function syncAllDueReminders(db) {
  if (!isDueReminderEnabled(db)) return { created: 0, changed: false }

  const userIds = new Set()
  ;(db.users || []).forEach(user => userIds.add(user.id))
  ;(db.bookings || []).forEach(booking => {
    if (DUE_REMINDER_STATUS.includes(booking.status)) userIds.add(booking.user_id)
  })
  ;(db.notifications || []).forEach(item => {
    if (item.source === 'due') userIds.add(item.user_id)
  })

  let created = 0
  let changed = false
  userIds.forEach(userId => {
    const result = syncDueNotifications(db, userId)
    created += result.created.length
    if (result.changed) changed = true
  })

  return { created, changed }
}

/** 「我知道了」：写入服务端忽略时间，两处入口与多设备共用同一状态 */
export function dismissDueNotifications(db, userId, ids = []) {
  const set = new Set(
    ids.map(value => Number(value)).filter(value => Number.isInteger(value) && value > 0)
  )
  if (!set.size) return 0

  const now = new Date().toISOString()
  let count = 0
  ;(db.notifications || []).forEach(item => {
    if (item.user_id !== userId || item.source !== 'due') return
    if (!set.has(item.id) || item.dismissed_at) return
    item.dismissed_at = now
    item.read = true
    item.read_at = item.read_at || now
    count += 1
  })
  return count
}

/** 通知中心可见列表：被忽略的到期提醒与已清空的公告不再参与展示与未读统计 */
export function listUserNotifications(db, userId) {
  const dueEnabled = isDueReminderEnabled(db)
  return (db.notifications || [])
    .filter(item => item.user_id === userId)
    .filter(item => !item.dismissed_at)
    .filter(item => dueEnabled || item.source !== 'due')
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
}

/**
 * 升级清理：旧调度器生成的「设备即将到期」通知没有 source/booking_id，
 * 由新的统一逻辑重新生成，避免同一条到期出现两条提醒。
 * 仅启动时执行一次，不参与日常去重。
 */
export function cleanupLegacyDueReminders(db) {
  if (!Array.isArray(db.notifications)) return 0
  const before = db.notifications.length
  db.notifications = db.notifications.filter(
    item => !(item.title === LEGACY_DUE_TITLE && !item.source)
  )
  return before - db.notifications.length
}
