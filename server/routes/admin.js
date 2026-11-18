import { Router } from 'express'
import { getDB, saveDB } from '../db.js'
import { requireAuth, publicUser, bumpTokenVersion, maskName } from '../auth.js'
import { notify, audit } from '../notify.js'
import { rewardOnTimeReturn, settleOverdueCredit } from '../credit.js'
import {
  checkBookingAvailability,
  currentStock,
  dateKey,
  isMaintenanceBlocked,
  rejectPendingBookingsForMaintenance,
  syncDeviceStock
} from '../services/booking-service.js'

const router = Router()

const ok = (res, data = null, message = '操作成功') =>
  res.json({ code: 200, message, data })
const fail = (res, message, code = 400) =>
  res.json({ code, message, data: null })

const LIST_FILTERS = {
  pending: item => item.status === 'pending',
  unreturned: item => item.status === 'approved',
  returning: item => item.status === 'returning',
  returned: item => item.status === 'returned',
  rejected: item => item.status === 'rejected',
  cancelled: item => item.status === 'cancelled',
  'extension-pending': item =>
    item.status === 'approved' && item.extension_status === 'pending',
  'return-rejected': item => item.status === 'approved' && Boolean(item.return_reject_reason)
}

function generateCode() {
  return String(Math.floor(100000 + Math.random() * 900000))
}

function extensionConflictDate(db, booking, newEnd) {
  const device = db.devices.find(item => item.id === booking.device_id)
  if (!device) return null
  const total = Number(device.total_qty) || 0
  const cursor = new Date(`${booking.borrow_start}T00:00:00`)
  const last = new Date(`${newEnd}T00:00:00`)

  while (cursor <= last) {
    const pad = num => String(num).padStart(2, '0')
    const key = `${cursor.getFullYear()}-${pad(cursor.getMonth() + 1)}-${pad(cursor.getDate())}`
    const reserved = db.bookings.filter(
      item =>
        item.id !== booking.id &&
        item.device_id === booking.device_id &&
        // pending 提交即占用，续借审核也必须把待审批申请计入冲突
        ['pending', 'approved', 'returning'].includes(item.status) &&
        item.borrow_start <= key &&
        item.borrow_end >= key
    ).length

    if (reserved >= total) return key
    cursor.setDate(cursor.getDate() + 1)
  }

  return null
}

router.get('/admin/bookings/:type', requireAuth(['admin']), (req, res) => {
  const filter = LIST_FILTERS[req.params.type]
  if (!filter) return fail(res, '未知的列表类型', 404)

  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(2000, Math.max(1, Number(req.query.pageSize) || 10))
  const keyword = String(req.query.keyword || '').trim()

  let list = getDB().bookings.filter(filter)

  if (keyword) {
    list = list.filter(
      item =>
        item.device_name.includes(keyword) ||
        item.user_name.includes(keyword) ||
        (item.category || '').includes(keyword)
    )
  }

  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))

  ok(res, {
    list: list.slice((page - 1) * pageSize, page * pageSize),
    total: list.length
  })
})

router.patch('/admin/bookings/:id/audit', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const booking = db.bookings.find(item => item.id === Number(req.params.id))
  if (!booking) return fail(res, '申请不存在', 404)
  if (booking.status !== 'pending') return fail(res, '该申请已被处理，请刷新列表')

  const { action, reason } = req.body || {}

  if (action === 'approve') {
    const today = dateKey()
    if (booking.borrow_end < today) {
      return fail(res, '该申请借期已结束，无法通过，请驳回后让学生重新提交', 409)
    }
    if (booking.borrow_start < today) {
      return fail(res, '该申请借用开始日期已过，无法通过，请驳回后让学生重新选择日期', 409)
    }
    const device = db.devices.find(item => item.id === booking.device_id)
    if (!device) return fail(res, '设备已被删除，无法通过申请')
    if (!Number(device.is_active)) {
      return fail(res, '该设备已下架，请先重新上架后再审批')
    }
    if (isMaintenanceBlocked(db, device)) {
      const reason = device.maintenance_reason ? `（${device.maintenance_reason}）` : ''
      const prefix =
        device.maintenance_status === 'pending' ? '该设备报修中' : '该设备正在维护'
      return fail(res, `${prefix}，暂时不能通过新的借用申请${reason}`, 409)
    }
    const conflictDate = checkBookingAvailability(
      db,
      device,
      booking.borrow_start,
      booking.borrow_end,
      booking.id
    )
    if (conflictDate) {
      return fail(res, `${conflictDate} 该设备当日可借量不足，无法通过申请`, 409)
    }
    // pending 提交时已占用库存，审批通过不重复扣减；校验时排除本申请自身
    if (booking.borrow_start <= dateKey() && currentStock(device, db, dateKey(), booking.id) <= 0) {
      return fail(res, '该设备当前没有可借库存，暂时无法通过申请', 409)
    }

    booking.status = 'approved'
    booking.approved_at = new Date().toISOString()
    booking.reason = ''
    booking.pickup_code = booking.pickup_code || generateCode()
    notify(booking.user_id, {
      type: 'success',
      title: '借用申请已通过',
      content: `「${booking.device_name}」已通过审核，取件码 ${booking.pickup_code}，请按时取件。`,
      link: '/applyRecord'
    })
    audit(req, {
      action: 'booking.approve',
      targetType: 'booking',
      targetId: booking.id,
      targetName: `#${booking.id} ${booking.device_name}`,
      detail: `通过 ${booking.user_name} 的借用申请`
    })
    syncDeviceStock(db)
    saveDB()

    return ok(res, booking, '申请已通过，取件码已生成')
  }

  if (action === 'reject') {
    booking.status = 'rejected'
    booking.reason = reason || '审核未通过'
    booking.rejected_at = new Date().toISOString()
    // 驳回后释放提交时占用的库存
    syncDeviceStock(db)
    notify(booking.user_id, {
      type: 'warn',
      title: '借用申请未通过',
      content: `「${booking.device_name}」未通过审核：${booking.reason}。`,
      link: '/applyRecord'
    })
    audit(req, {
      action: 'booking.reject',
      targetType: 'booking',
      targetId: booking.id,
      targetName: `#${booking.id} ${booking.device_name}`,
      detail: `拒绝：${booking.reason}`
    })
    saveDB()

    return ok(res, booking, '申请已拒绝')
  }

  fail(res, '未知的审核动作')
})

router.patch('/admin/bookings/:id/return-audit', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const booking = db.bookings.find(item => item.id === Number(req.params.id))
  if (!booking) return fail(res, '申请不存在', 404)
  if (booking.status !== 'returning') return fail(res, '该记录不在归还审核状态')

  const { action, reason, code } = req.body || {}

  if (action === 'approve') {
    const expected = String(booking.return_code || '').trim()
    const provided = String(code || '').trim()
    if (!expected) {
      return fail(res, '该申请缺少归还码，请让学生重新提交归还后再核验', 409)
    }
    if (!provided) return fail(res, '请输入学生归还码后再通过核验')
    if (provided !== expected) return fail(res, '归还码不正确，请核对后重试')

    // 先结算逾期扣分，再登记归还，避免归还后漏扣
    settleOverdueCredit(db)

    booking.status = 'returned'
    booking.returned_at = new Date().toISOString()
    booking.return_reject_reason = ''
    // 归还通过后不再保留上一轮归还驳回原因
    booking.reason = ''

    const reward = rewardOnTimeReturn(db, booking)

    // 归还后按借期占用情况重算在库数量，不再手工 ±1
    syncDeviceStock(db)

    notify(booking.user_id, {
      type: 'success',
      title: '设备归还完成',
      content: `「${booking.device_name}」已通过归还核验，欢迎对设备进行评价。${reward ? '按期归还，信用分 +1。' : ''}`,
      link: '/applyRecord'
    })
    audit(req, {
      action: 'return.approve',
      targetType: 'booking',
      targetId: booking.id,
      targetName: `#${booking.id} ${booking.device_name}`,
      detail: '归还核验通过，库存已回补'
    })

    saveDB()
    return ok(res, booking, '归还审核通过')
  }

  if (action === 'reject') {
    booking.status = 'approved'
    booking.return_reject_reason = reason || '归还审核未通过'
    notify(booking.user_id, {
      type: 'warn',
      title: '归还审核未通过',
      content: `「${booking.device_name}」归还核验未通过：${booking.return_reject_reason}。`,
      link: '/applyRecord'
    })
    audit(req, {
      action: 'return.reject',
      targetType: 'booking',
      targetId: booking.id,
      targetName: `#${booking.id} ${booking.device_name}`,
      detail: booking.return_reject_reason
    })
    saveDB()

    return ok(res, booking, '已拒绝归还申请')
  }

  fail(res, '未知的审核动作')
})

router.patch('/admin/bookings/:id/extension', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const booking = db.bookings.find(item => item.id === Number(req.params.id))
  if (!booking) return fail(res, '申请不存在', 404)
  if (booking.status !== 'approved' || booking.extension_status !== 'pending') {
    return fail(res, '该续借申请已被处理，请刷新列表')
  }

  const { action, reason } = req.body || {}

  if (action === 'approve') {
    const newEnd = booking.requested_end
    if (!newEnd) return fail(res, '续借目标日期缺失')

    const conflict = extensionConflictDate(db, booking, newEnd)
    if (conflict) {
      return fail(res, `${conflict} 该设备后续时段已被预约，无法通过续借`)
    }

    booking.borrow_end = newEnd
    booking.extension_status = 'approved'
    booking.extension_reviewed_at = new Date().toISOString()
    booking.extension_reject_reason = ''
    notify(booking.user_id, {
      type: 'success',
      title: '续借申请已通过',
      content: `「${booking.device_name}」归还日期已延长至 ${newEnd}。`,
      link: '/applyRecord'
    })
    audit(req, {
      action: 'extension.approve',
      targetType: 'booking',
      targetId: booking.id,
      targetName: `#${booking.id} ${booking.device_name}`,
      detail: `续借至 ${newEnd}`
    })
    saveDB()

    return ok(res, booking, '续借申请已通过')
  }

  if (action === 'reject') {
    booking.extension_status = 'rejected'
    booking.extension_reject_reason = reason || '续借申请未通过'
    booking.extension_reviewed_at = new Date().toISOString()
    notify(booking.user_id, {
      type: 'warn',
      title: '续借申请未通过',
      content: `「${booking.device_name}」续借未通过：${booking.extension_reject_reason}。`,
      link: '/applyRecord'
    })
    audit(req, {
      action: 'extension.reject',
      targetType: 'booking',
      targetId: booking.id,
      targetName: `#${booking.id} ${booking.device_name}`,
      detail: booking.extension_reject_reason
    })
    saveDB()

    return ok(res, booking, '已拒绝续借申请')
  }

  fail(res, '未知的续借审核动作')
})

router.get('/admin/users/stats', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  // 与用户列表保持一致：已注销账号仍保留在列表与统计中，便于对照归档记录
  const users = db.users
  const total = users.length
  const bound = users.filter(item => item.email).length

  ok(res, {
    total,
    deleted: users.filter(item => item.deleted_at).length,
    students: users.filter(item => item.role === 'student').length,
    admins: users.filter(item => item.role === 'admin').length,
    blacklisted: users.filter(item => item.blacklisted).length,
    health: total ? Math.round((bound / total) * 100) : 0
  })
})

// 设备使用率热力图：近 N 周内每天的设备占用比例（按周一对齐）
router.get('/admin/usage-heatmap', requireAuth(['admin']), (req, res) => {
  const weeks = Math.min(26, Math.max(4, Number(req.query.weeks) || 12))
  const db = getDB()
  const devices = db.devices || []
  const totalDevices = devices.reduce((sum, item) => sum + (Number(item.total_qty) || 0), 0)
  const activeBookings = (db.bookings || []).filter(
    item =>
      ['approved', 'returning', 'returned'].includes(item.status) &&
      item.borrow_start &&
      item.borrow_end
  )

  const pad = num => String(num).padStart(2, '0')
  const keyOf = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const start = new Date(today)
  start.setDate(start.getDate() - (weeks * 7 - 1))
  // 对齐到周一，保证热力图每列都是一整周
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7))

  const cells = []
  let max = 0
  let borrowedSum = 0
  let rateMax = 0
  let rateSum = 0
  let counted = 0

  for (let cursor = new Date(start); cursor <= today; cursor.setDate(cursor.getDate() + 1)) {
    const key = keyOf(cursor)
    const borrowed = new Set(
      activeBookings
        .filter(item => item.borrow_start <= key && item.borrow_end >= key)
        .map(item => item.device_id)
    ).size
    const rate = totalDevices ? Math.round((borrowed / totalDevices) * 100) : 0

    max = Math.max(max, borrowed)
    rateMax = Math.max(rateMax, rate)
    borrowedSum += borrowed
    rateSum += rate
    counted += 1
    cells.push({ date: key, weekday: (cursor.getDay() + 6) % 7, rate, borrowed })
  }

  ok(res, {
    weeks,
    start: keyOf(start),
    end: keyOf(today),
    totalDevices,
    max,
    avg: counted ? Math.round((borrowedSum / counted) * 10) / 10 : 0,
    rateMax,
    rateAvg: counted ? Math.round(rateSum / counted) : 0,
    cells
  })
})

router.get('/admin/users', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const keyword = String(req.query.keyword || '').trim().toLowerCase()
  const role = String(req.query.role || '')
  const blacklisted = String(req.query.blacklisted || '')
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(2000, Math.max(1, Number(req.query.pageSize) || 10))

  let list = db.users

  if (role === 'student' || role === 'admin') {
    list = list.filter(user => user.role === role)
  }

  if (blacklisted === '1') {
    list = list.filter(user => Boolean(user.blacklisted))
  }

  if (keyword) {
    list = list.filter(
      user =>
        user.account.toLowerCase().includes(keyword) ||
        user.name.toLowerCase().includes(keyword) ||
        (user.email || '').toLowerCase().includes(keyword)
    )
  }

  const sorted = [...list].sort((a, b) => b.id - a.id)

  ok(res, {
    list: sorted.slice((page - 1) * pageSize, page * pageSize).map(publicUser),
    total: sorted.length
  })
})

router.patch('/admin/users/:id/blacklist', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const target = db.users.find(item => item.id === Number(req.params.id))
  if (!target) return fail(res, '用户不存在', 404)
  if (target.role === 'admin') return fail(res, '管理员账号不能被加入黑名单')
  if (target.deleted_at) return fail(res, '该用户已注销，无法调整黑名单')

  const { action, reason } = req.body || {}

  if (action === 'add') {
    target.blacklisted = true
    target.blacklist_reason = String(reason || '').trim() || '违反实验室设备借用规定'
    target.blacklisted_at = new Date().toISOString()
    notify(target.id, {
      type: 'warn',
      title: '账号借用权限已受限',
      content: `你的账号已被限制借用：${target.blacklist_reason}。`,
      link: '/student/profile'
    })
    audit(req, {
      action: 'user.blacklist.add',
      targetType: 'user',
      targetId: target.id,
      targetName: `${target.name}（${target.account}）`,
      detail: target.blacklist_reason
    })
    saveDB()
    return ok(res, publicUser(target), '已加入黑名单')
  }

  if (action === 'remove') {
    target.blacklisted = false
    target.blacklist_reason = ''
    target.blacklisted_at = null
    notify(target.id, {
      type: 'success',
      title: '借用权限已恢复',
      content: '你的账号已解除限制，可以正常提交借用申请。',
      link: '/devices'
    })
    audit(req, {
      action: 'user.blacklist.remove',
      targetType: 'user',
      targetId: target.id,
      targetName: `${target.name}（${target.account}）`,
      detail: '解除借用限制'
    })
    saveDB()
    return ok(res, publicUser(target), '已解除黑名单')
  }

  fail(res, '未知的操作')
})

router.delete('/admin/users/:id', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const target = db.users.find(item => item.id === Number(req.params.id))
  if (!target) return fail(res, '用户不存在', 404)
  if (target.role === 'admin') return fail(res, '管理员账号不能注销')
  if (target.deleted_at) return fail(res, '该用户已注销')

  const active = db.bookings.some(
    item =>
      item.user_id === target.id &&
      ['pending', 'approved', 'returning'].includes(item.status)
  )
  if (active) return fail(res, '该用户还有未完成的申请，无法注销')

  // 软删除：保留用户及其申请/归档记录，仅标记注销并脱敏展示名
  target.deleted_at = new Date().toISOString()
  target.deleted_by = req.user.id
  bumpTokenVersion(target)
  const masked = maskName(target.name)
  target.name = masked
  // 历史申请、评价使用 user_name 快照，需要同步脱敏
  db.bookings.forEach(item => {
    if (item.user_id === target.id) item.user_name = maskName(item.user_name || masked)
  })
  db.audit_logs.forEach(item => {
    if (item.actor_id === target.id) item.actor_name = maskName(item.actor_name || '')
  })
  // 只清理个人侧临时数据，借用与信用记录按归档保留
  db.notifications = (db.notifications || []).filter(item => item.user_id !== target.id)
  db.favorites = (db.favorites || []).filter(item => item.user_id !== target.id)
  db.push_subscriptions = (db.push_subscriptions || []).filter(item => item.user_id !== target.id)
  saveDB()

  ok(res, publicUser(target), '用户已注销，历史申请与归档记录已保留')
})

router.get('/admin/maintenance', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const status = String(req.query.status || '')
  const keyword = String(req.query.keyword || '').trim().toLowerCase()

  let list = [...db.maintenance]

  if (status && status !== 'all') {
    list = list.filter(item => item.status === status)
  }

  if (keyword) {
    list = list.filter(
      item =>
        item.device_name.toLowerCase().includes(keyword) ||
        item.user_name.toLowerCase().includes(keyword) ||
        item.reason.toLowerCase().includes(keyword)
    )
  }

  list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))

  const today = new Date().toISOString().slice(0, 10)
  const stats = {
    pending: db.maintenance.filter(item => item.status === 'pending').length,
    processing: db.maintenance.filter(item => item.status === 'processing').length,
    doneToday: db.maintenance.filter(
      item => item.status === 'done' && String(item.finished_at || '').slice(0, 10) === today
    ).length,
    repairing: db.devices.filter(item => item.maintenance_status === 'repairing').length,
    // 报修中且已按开关停借的设备数，便于管理员知道当前有多少设备因报修被冻结
    pendingBlocked: db.devices.filter(
      item => item.maintenance_status === 'pending' && isMaintenanceBlocked(db, item)
    ).length
  }

  ok(res, {
    list,
    stats,
    repairingDevices: db.devices
      .filter(item => item.maintenance_status === 'repairing')
      .map(item => ({
        id: item.id,
        name: item.name,
        category: item.category,
        location: item.location,
        maintenance_reason: item.maintenance_reason,
        maintenance_started_at: item.maintenance_started_at
      })),
    pendingBlockedDevices: db.devices
      .filter(item => item.maintenance_status === 'pending' && isMaintenanceBlocked(db, item))
      .map(item => ({
        id: item.id,
        name: item.name,
        category: item.category,
        location: item.location,
        maintenance_reason: item.maintenance_reason
      }))
  })
})

router.patch('/admin/maintenance/:id', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const record = db.maintenance.find(item => item.id === Number(req.params.id))
  if (!record) return fail(res, '维护记录不存在', 404)

  const device = db.devices.find(item => item.id === record.device_id)
  const { action, note } = req.body || {}
  const now = new Date().toISOString()

  if (action === 'start') {
    if (record.status !== 'pending') return fail(res, '该报修已被处理，请刷新列表')
    record.status = 'processing'
    record.started_at = now
    record.handled_at = now
    record.handler_name = req.user.name
    record.note = String(note || '').trim() || '已开始检修'

    if (device) {
      device.maintenance_status = 'repairing'
      device.maintenance_reason = record.reason
      device.maintenance_started_at = now
      device.updated_at = now
      // 升级为维修中：自动驳回该设备待审核申请，重复触发幂等
      rejectPendingBookingsForMaintenance(db, device)
    }

    notify(record.user_id, {
      type: 'notice',
      title: '报修已开始处理',
      content: `「${record.device_name}」已开始维修，设备借用暂时停止。`,
      link: '/devices'
    })
    audit(req, {
      action: 'maintenance.start',
      targetType: 'maintenance',
      targetId: record.id,
      targetName: record.device_name,
      detail: record.reason
    })

    saveDB()
    return ok(res, record, '已开始维修，设备借用已暂停')
  }

  if (action === 'finish') {
    if (!['pending', 'processing'].includes(record.status)) {
      return fail(res, '该报修已结束，请刷新列表')
    }
    record.status = 'done'
    record.finished_at = now
    record.handled_at = now
    record.handler_name = req.user.name
    record.note = String(note || '').trim() || '维修完成，设备恢复正常'

    if (device) {
      device.maintenance_status = 'none'
      device.maintenance_reason = ''
      device.maintenance_started_at = null
      device.updated_at = now

      db.maintenance.forEach(item => {
        if (item.device_id === device.id && ['pending', 'processing'].includes(item.status)) {
          item.status = 'done'
          item.finished_at = now
          item.handled_at = now
          item.handler_name = req.user.name
          item.note = item.note || '随本次维护一并处理'
        }
      })
    }

    notify(record.user_id, {
      type: 'success',
      title: '设备维修完成',
      content: `「${record.device_name}」已完成维修并恢复可借，感谢你的报修。`,
      link: '/devices'
    })
    audit(req, {
      action: 'maintenance.finish',
      targetType: 'maintenance',
      targetId: record.id,
      targetName: record.device_name,
      detail: record.note
    })

    saveDB()
    return ok(res, record, '维护已完成，设备恢复可借')
  }

  if (action === 'reject') {
    if (record.status !== 'pending') return fail(res, '该报修已被处理，请刷新列表')
    record.status = 'rejected'
    record.handled_at = now
    record.handler_name = req.user.name
    record.note = String(note || '').trim() || '经核查无需维修'

    if (device && device.maintenance_status === 'pending') {
      const hasActive = db.maintenance.some(
        item =>
          item.device_id === device.id &&
          item.id !== record.id &&
          ['pending', 'processing'].includes(item.status)
      )
      if (!hasActive) {
        device.maintenance_status = 'none'
        device.maintenance_reason = ''
        device.updated_at = now
      }
    }

    notify(record.user_id, {
      type: 'info',
      title: '报修已处理',
      content: `「${record.device_name}」的报修已核查：${record.note}。`,
      link: '/devices'
    })
    audit(req, {
      action: 'maintenance.reject',
      targetType: 'maintenance',
      targetId: record.id,
      targetName: record.device_name,
      detail: record.note
    })

    saveDB()
    return ok(res, record, '已驳回该报修')
  }

  fail(res, '未知的维护操作')
})

export default router
