import { nextId } from '../db.js'
import { notify } from '../notify.js'
import { getBoolSetting, getNumberSetting } from '../settings.js'

// 提交即占用：pending 也计入库存占用，驳回/取消/超时后释放
const RESERVED_STATUS = ['pending', 'approved', 'returning']
const DAY_MS = 86400000
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function pad(num) {
  return String(num).padStart(2, '0')
}

export function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function toDate(value) {
  return new Date(`${value}T00:00:00`)
}

function addDaysKey(key, days) {
  const date = toDate(key)
  date.setDate(date.getDate() + days)
  return dateKey(date)
}

/**
 * 某条申请是否占用 key 这一天的库存。
 * - pending：只有借期覆盖当天才算占用；借期结束仍未审核的一律视为失效
 * - approved/returning：借期覆盖当天，或已取件但过了归还日仍未归还（逾期未还，实物仍在外）
 */
export function occupiesOn(item, key) {
  if (!RESERVED_STATUS.includes(item.status)) return false
  if (item.borrow_start <= key && key <= item.borrow_end) return true
  return (
    ['approved', 'returning'].includes(item.status) &&
    Boolean(item.picked_up_at) &&
    item.borrow_end < key
  )
}

/** 借期已结束但仍待审核：既不占库存，也不应继续占用学生的并发名额 */
export function isExpiredPending(booking, today = dateKey()) {
  return booking.status === 'pending' && Boolean(booking.borrow_end) && booking.borrow_end < today
}

/**
 * 当前是否有维护类状态在拦截借用（唯一判定口径）。
 * - repairing：受 maintenance_block_booking 控制，默认开启
 * - pending（学生已报修、管理员未受理）：受 maintenance_pending_block_booking 控制，默认开启（报修即停借）
 * 创建申请、管理员审核、AI 草稿预检、列表可借过滤都调用这里，避免各处判定不一致。
 */
export function isMaintenanceBlocked(db, device) {
  if (!device) return false
  const status = device.maintenance_status || device.maintenance
  if (status === 'repairing') return getBoolSetting(db, 'maintenance_block_booking', true)
  if (status === 'pending') {
    return getBoolSetting(db, 'maintenance_pending_block_booking', true)
  }
  return false
}

/** 维护拦截时给用户看的提示文案，保证创建申请与 AI 草稿的措辞一致 */
export function maintenanceBlockMessage(device) {
  const reason = device?.maintenance_reason ? `：${device.maintenance_reason}` : '，请稍后再试'
  const status = device?.maintenance_status || device?.maintenance
  if (status === 'pending') return `该设备报修中，暂时不能借用${reason}`
  return `该设备正在维护：${device?.maintenance_reason || '请稍后再试'}`
}

// 设备进入报修/维修状态时，自动驳回该设备待审核申请的统一驳回理由
export const MAINTENANCE_REJECT_REASON = '设备维修中'

/**
 * 设备进入报修/维修状态时，自动驳回该设备上仍待审核的申请。
 * - 只处理 status === 'pending'；已通过、归还中、已驳回的一律不动
 * - 驳回理由写入现有 reason 字段，学生端申请详情可直接看到
 * - 幂等：重复调用时已没有 pending，不会重复驳回或重复发通知
 * - 驳回后同步库存；并发名额按「已驳回不占用」口径自动释放
 */
export function rejectPendingBookingsForMaintenance(db, device) {
  if (!db || !device) return []
  const now = new Date().toISOString()
  const rejected = []
  ;(db.bookings || []).forEach(booking => {
    if (Number(booking.device_id) !== Number(device.id) || booking.status !== 'pending') return
    booking.status = 'rejected'
    booking.reason = MAINTENANCE_REJECT_REASON
    booking.rejected_at = now
    notify(booking.user_id, {
      type: 'warn',
      title: '借用申请未通过',
      content: `「${booking.device_name || device.name}」设备维修中，你的借用申请已被自动驳回。`,
      link: `/applyRecord?booking=${booking.id}`
    })
    rejected.push(booking)
  })
  if (rejected.length) syncDeviceStock(db)
  return rejected
}

/** 今天被占用的数量：pending 提交即占用，approved/returning 继续占用，归还审核通过后释放 */
export function countCurrentOut(db, deviceId, today = dateKey()) {
  return db.bookings.filter(
    item => item.device_id === deviceId && occupiesOn(item, today)
  ).length
}

/** 任意一天的最大占用数，用于校验设备总台数不能被调到低于预约峰值 */
export function peakReserved(db, deviceId) {
  const counts = new Map()
  for (const item of db.bookings) {
    if (item.device_id !== deviceId || !RESERVED_STATUS.includes(item.status)) continue
    if (!DATE_RE.test(item.borrow_start || '') || !DATE_RE.test(item.borrow_end || '')) continue
    const cursor = toDate(item.borrow_start)
    const last = toDate(item.borrow_end)
    while (cursor <= last) {
      const key = dateKey(cursor)
      counts.set(key, (counts.get(key) || 0) + 1)
      cursor.setDate(cursor.getDate() + 1)
    }
  }
  return counts.size ? Math.max(...counts.values()) : 0
}

/** 今天在库数量（available_qty 的唯一语义，未来/过期预约不占用今天的库存，逾期未还继续占用） */
export function currentStock(device, db, today = dateKey(), excludeId = null) {
  const total = Number(device.total_qty) || 0
  const occupied = db.bookings.filter(
    item => item.id !== excludeId && item.device_id === device.id && occupiesOn(item, today)
  ).length
  return Math.max(0, total - occupied)
}

/**
 * 重算设备在库数量（available_qty）。
 * 新语义下 pending 提交即占用，因此借期覆盖今天的 pending/approved/returning 都从在库数量中扣除。
 * @returns {boolean} 是否有字段发生变化
 */
export function syncDeviceStock(db, today = dateKey()) {
  let changed = false
  for (const device of db.devices) {
    const next = currentStock(device, db, today)
    if (Number(device.available_qty) !== next) {
      device.available_qty = next
      changed = true
    }
  }
  return changed
}

export function checkBookingAvailability(db, device, start, end, excludeId = null) {
  const total = Number(device.total_qty) || 0
  const cursor = toDate(start)
  const last = toDate(end)

  while (cursor <= last) {
    const key = dateKey(cursor)
    const reserved = db.bookings.filter(
      item => item.id !== excludeId && item.device_id === device.id && occupiesOn(item, key)
    ).length

    if (reserved >= total) return key
    cursor.setDate(cursor.getDate() + 1)
  }

  return null
}

/**
 * 创建借用申请的业务规则（Controller 只负责取参、通知与持久化）。
 * @returns {{ ok: true, booking: object } | { ok: false, message: string, code?: number }}
 */
export function createBooking(db, user, payload) {
  const { device_id, borrow_start, borrow_end, purpose, agreement } = payload || {}

  if (user.role === 'admin') {
    return { ok: false, code: 403, message: '管理员账号不参与设备借用，请使用学生账号申请' }
  }

  if (user.blacklisted) {
    return {
      ok: false,
      code: 403,
      message: `账号已被限制借用：${user.blacklist_reason || '请联系实验室管理员解除限制'}`
    }
  }

  const device = db.devices.find(item => item.id === Number(device_id))
  if (!device) return { ok: false, code: 404, message: '设备不存在' }
  if (!Number(device.is_active)) return { ok: false, message: '该设备已下架，无法申请' }

  if (isMaintenanceBlocked(db, device)) {
    return {
      ok: false,
      code: 409,
      message: maintenanceBlockMessage(device)
    }
  }

  if (!borrow_start || !borrow_end) return { ok: false, message: '请选择借用起止日期' }
  if (!DATE_RE.test(borrow_start) || !DATE_RE.test(borrow_end)) {
    return { ok: false, message: '日期格式不正确，应为 YYYY-MM-DD' }
  }

  const today = dateKey()
  const maxBorrowDays = getNumberSetting(db, 'max_borrow_days', 90)
  const maxActiveBookings = getNumberSetting(db, 'max_active_bookings', 3)
  const advanceDays = getNumberSetting(db, 'booking_advance_days', 30)

  if (borrow_start < today) return { ok: false, message: '借用开始日期不能早于今天' }
  // 提交即占用：仅当借期从今天开始时才要求“现在有货”；未来日期只看区间占用
  if (borrow_start === today && currentStock(device, db, today) <= 0) {
    return {
      ok: false,
      code: 409,
      message: '该设备最后一台已被占用，暂时无法提交申请，请选择其他设备或稍后再试'
    }
  }
  if (borrow_start > addDaysKey(today, advanceDays)) {
    return { ok: false, message: `最多只能提前 ${advanceDays} 天预约` }
  }
  if (borrow_end < borrow_start) return { ok: false, message: '归还日期不能早于借用日期' }
  if (agreement === false) return { ok: false, message: '请先阅读并同意实验室设备借用协议' }

  const duration = toDate(borrow_end) - toDate(borrow_start)
  if (duration > maxBorrowDays * DAY_MS) {
    return { ok: false, message: `单次借用时长不能超过 ${maxBorrowDays} 天` }
  }

  const activeCount = db.bookings.filter(
    item =>
      item.user_id === user.id &&
      RESERVED_STATUS.includes(item.status) &&
      !isExpiredPending(item, today)
  ).length
  if (activeCount >= maxActiveBookings) {
    return {
      ok: false,
      code: 409,
      message: `同时进行中的申请已达上限（${maxActiveBookings} 条），请先完成或取消现有申请`
    }
  }

  const duplicated = db.bookings.some(
    item =>
      item.user_id === user.id &&
      item.device_id === device.id &&
      RESERVED_STATUS.includes(item.status) &&
      !isExpiredPending(item, today)
  )
  if (duplicated) {
    return { ok: false, code: 409, message: '该设备你已有进行中的申请，请勿重复提交' }
  }

  const conflictDate = checkBookingAvailability(db, device, borrow_start, borrow_end)
  if (conflictDate) {
    return {
      ok: false,
      code: 409,
      message: `${conflictDate} 该设备已被约满，请调整借用时间或选择其他设备`
    }
  }

  const booking = {
    id: nextId('bookings'),
    device_id: device.id,
    device_name: device.name,
    category: device.category,
    user_id: user.id,
    user_name: user.name,
    borrow_start,
    borrow_end,
    purpose: purpose || '',
    status: 'pending',
    reason: '',
    return_reject_reason: '',
    pickup_code: null,
    return_code: null,
    picked_up_at: null,
    extension_status: '',
    requested_end: null,
    extension_reason: '',
    review_rating: null,
    review_comment: '',
    reviewed_at: null,
    // 逾期已结算天数从 0 开始，避免重启时被迁移逻辑误判为历史已扣分记录
    overdue_charged_days: 0,
    created_at: new Date().toISOString(),
    approved_at: null,
    returned_at: null
  }

  db.bookings.push(booking)
  return { ok: true, booking }
}

/** 续借申请的业务规则 */
export function extendBooking(db, booking, newEnd) {
  if (booking.extension_status === 'pending') {
    return { ok: false, message: '已有一条续借申请正在审核' }
  }
  if (booking.borrow_end < dateKey()) {
    return { ok: false, message: '设备已逾期，请先归还后再重新借出' }
  }
  if (!newEnd || !DATE_RE.test(newEnd)) {
    return { ok: false, message: '请选择新的归还日期' }
  }
  if (newEnd <= booking.borrow_end) {
    return { ok: false, message: '新的归还日期必须晚于当前归还日期' }
  }

  const maxRenewDays = getNumberSetting(db, 'max_renew_days', 30)
  const maxBorrowDays = getNumberSetting(db, 'max_borrow_days', 90)
  const renewDuration = toDate(newEnd) - toDate(booking.borrow_end)
  if (renewDuration > maxRenewDays * DAY_MS) {
    return { ok: false, message: `单次续借不能超过 ${maxRenewDays} 天` }
  }

  const duration = toDate(newEnd) - toDate(booking.borrow_start)
  if (duration > maxBorrowDays * DAY_MS) {
    return { ok: false, message: `单次借用总时长不能超过 ${maxBorrowDays} 天` }
  }

  const device = db.devices.find(item => item.id === booking.device_id)
  if (!device) return { ok: false, message: '设备不存在' }

  const conflictDate = checkBookingAvailability(db, device, booking.borrow_start, newEnd, booking.id)
  if (conflictDate) {
    return {
      ok: false,
      code: 409,
      message: `${conflictDate} 该设备后续时段已被约满，暂无法续借`
    }
  }

  return { ok: true, device }
}
