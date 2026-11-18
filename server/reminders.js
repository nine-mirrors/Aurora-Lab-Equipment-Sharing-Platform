import { getDB, saveDB } from './db.js'
import { notify } from './notify.js'
import { syncAllDueReminders } from './services/due-reminder-service.js'
import { syncDeviceStock } from './services/booking-service.js'

const DAY_MS = 86400000
// 待审核申请超过该天数仍未处理，视为超时并自动释放占用的库存
const PENDING_TIMEOUT_DAYS = 30

function pad(num) {
  return String(num).padStart(2, '0')
}

function dateKey(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * DAY_MS)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 到期提醒统一入口：生成逻辑全部收敛到 due-reminder-service，
 * 这里只保留旧调用名兼容测试与历史调用方，返回本次新建的提醒数。
 */
export function sendDueReminders(db = getDB()) {
  return syncAllDueReminders(db).created
}

/**
 * 超时未审核的申请自动取消并释放库存。
 * 释放条件：创建超过 PENDING_TIMEOUT_DAYS，或借期已结束（再通过只会立刻变成逾期记录）。
 */
export function releaseExpiredPending(db = getDB()) {
  const cutoff = Date.now() - PENDING_TIMEOUT_DAYS * DAY_MS
  const today = dateKey()
  let released = 0

  ;(db.bookings || []).forEach(booking => {
    if (booking.status !== 'pending') return
    const createdAt = new Date(booking.created_at || 0).getTime()
    const timedOut = Number.isFinite(createdAt) && createdAt <= cutoff
    const periodEnded = Boolean(booking.borrow_end) && booking.borrow_end < today
    if (!timedOut && !periodEnded) return

    booking.status = 'cancelled'
    booking.cancelled_at = new Date().toISOString()
    booking.reason = periodEnded
      ? '借期已结束仍未审核，系统自动取消'
      : `超过 ${PENDING_TIMEOUT_DAYS} 天未审核，系统自动释放`
    notify(booking.user_id, {
      type: 'warn',
      title: '申请已自动取消',
      content: periodEnded
        ? `「${booking.device_name}」的申请因借期已结束仍未审核，已自动取消，如需借用请重新提交。`
        : `「${booking.device_name}」的申请因超时未审核已自动取消，如需借用请重新提交。`,
      link: '/applyRecord'
    })
    released += 1
  })

  if (released) {
    syncDeviceStock(db)
    saveDB()
  }
  return released
}
