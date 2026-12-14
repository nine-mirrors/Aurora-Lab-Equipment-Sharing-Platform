import { getDB, nextId } from './db.js'
import { pushToUser } from './push.js'
import { sendNotificationEmail } from './mailer.js'
import { getBoolSetting } from './settings.js'
import { logBusiness } from './logger.js'

function createRecord(userId, { type = 'info', title, content, link = '' }) {
  const db = getDB()
  if (!Array.isArray(db.notifications)) db.notifications = []

  const record = {
    id: nextId('notifications'),
    user_id: Number(userId),
    type,
    title,
    content,
    link,
    read: false,
    created_at: new Date().toISOString(),
    read_at: null
  }

  db.notifications.push(record)
  pushToUser(userId, record).catch(() => {})
  return record
}

// 邮件开关默认关闭；开启后同一批通知只合并成一封邮件，避免逐条轰炸
function sendMergedEmail(userIds, { title, content, link = '' }) {
  const db = getDB()
  if (!getBoolSetting(db, 'notification_email', false)) return

  const recipients = [
    ...new Set(
      (db.users || [])
        .filter(item => userIds.includes(item.id) && item.email)
        .map(item => item.email)
    )
  ]
  if (!recipients.length) return

  sendNotificationEmail({
    to: recipients,
    title,
    content,
    link
  }).catch(() => {})
}

// 新增站内通知（不落盘，调用方统一 saveDB）
export function notify(userId, { type = 'info', title, content, link = '' }, options = {}) {
  const record = createRecord(userId, { type, title, content, link })
  if (options.email !== false) {
    sendMergedEmail([Number(userId)], { title, content, link })
  }
  return record
}

// 面向多个接收人的同一条通知：站内逐人生成，邮件合并为一封
export function notifyMany(userIds, { type = 'info', title, content, link = '' }, options = {}) {
  const ids = [...new Set((userIds || []).map(Number).filter(Boolean))]
  const records = ids.map(id => createRecord(id, { type, title, content, link }))
  if (options.email !== false) {
    sendMergedEmail(ids, { title, content, link })
  }
  return records
}

// 写入管理员操作审计日志（不落盘，调用方统一 saveDB）
export function audit(req, { action, targetType, targetId, targetName, detail = '' }) {
  const db = getDB()
  if (!Array.isArray(db.audit_logs)) db.audit_logs = []

  const actor = req?.user || {}
  const record = {
    id: nextId('audit_logs'),
    actor_id: actor.id || null,
    actor_name: actor.name || '系统',
    actor_role: actor.role || 'system',
    action,
    target_type: targetType || '',
    target_id: targetId ?? null,
    target_name: targetName || '',
    detail,
    ip: String(req?.headers?.['x-forwarded-for'] || req?.ip || '').split(',')[0] || '',
    created_at: new Date().toISOString()
  }

  db.audit_logs.push(record)
  logBusiness('admin.action', {
    actor: record.actor_name,
    role: record.actor_role,
    action: record.action,
    targetType: record.target_type,
    targetId: record.target_id,
    targetName: record.target_name
  })
  return record
}
