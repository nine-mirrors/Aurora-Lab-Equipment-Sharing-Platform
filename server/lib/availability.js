/**
 * 借用可用性统一规则：
 * - 日期冲突只看借用区间内已占用的记录，未来预约不会影响“当前库存”。
 * - 当前可借库存 = 总库存 - 今天仍在借用中的记录（approved / returning）。
 */
export const RESERVED_STATUS = ['approved', 'returning']
export const DAY_MS = 86400000
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function pad(num) {
  return String(num).padStart(2, '0')
}

export function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function toDate(value) {
  return new Date(`${value}T00:00:00`)
}

export function addDaysKey(key, days) {
  const date = toDate(key)
  date.setDate(date.getDate() + days)
  return dateKey(date)
}

/** 指定日期上已占用库存的记录数；excludeId 用于续借时排除自身 */
export function reservedCount(db, deviceId, dayKey, excludeId = null, statuses = RESERVED_STATUS) {
  return db.bookings.filter(
    item =>
      item.id !== excludeId &&
      item.device_id === deviceId &&
      statuses.includes(item.status) &&
      item.borrow_start <= dayKey &&
      item.borrow_end >= dayKey
  ).length
}

/** 返回区间内第一个约满的日期；全部可借时返回 null */
export function checkAvailability(db, device, start, end, excludeId = null) {
  const total = Number(device.total_qty) || 0
  const cursor = toDate(start)
  const last = toDate(end)

  while (cursor <= last) {
    const key = dateKey(cursor)
    if (reservedCount(db, device.id, key, excludeId) >= total) return key
    cursor.setDate(cursor.getDate() + 1)
  }

  return null
}

/** 今天仍在借用中的数量（未来预约不计入） */
export function currentBorrowedQty(db, deviceId, today = dateKey()) {
  return reservedCount(db, deviceId, today)
}

/** 当前可借库存（实时口径，不把未来预约提前扣掉） */
export function deviceAvailableQty(db, device, today = dateKey()) {
  const total = Number(device.total_qty) || 0
  return Math.max(0, total - currentBorrowedQty(db, device.id, today))
}

/** 将实时可借库存写回设备档案，保持列表 / 统计 / 旧数据口径一致 */
export function syncDeviceAvailableQty(db, device, today = dateKey()) {
  const available = deviceAvailableQty(db, device, today)
  if (Number(device.available_qty) === available) return false
  device.available_qty = available
  return true
}
