import { Router } from 'express'
import { getDB, saveDB, nextId } from '../db.js'
import { requireAuth } from '../auth.js'
import { categoryImage } from '../device-images.js'
import { notify, audit } from '../notify.js'
import {
  currentStock,
  dateKey,
  isMaintenanceBlocked,
  peakReserved,
  rejectPendingBookingsForMaintenance,
  syncDeviceStock
} from '../services/booking-service.js'

const router = Router()

const ok = (res, data = null, message = '操作成功') =>
  res.json({ code: 200, message, data })
const fail = (res, message, code = 400) =>
  res.json({ code, message, data: null })

function toInt(value) {
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function ratingOf(db, deviceId) {
  const list = db.bookings.filter(
    item => item.device_id === deviceId && Number(item.review_rating)
  )
  if (!list.length) return { rating: null, reviewCount: 0 }

  const avg = list.reduce((sum, item) => sum + Number(item.review_rating), 0) / list.length
  return {
    rating: Math.round(avg * 10) / 10,
    reviewCount: list.length
  }
}

function decorate(db, device) {
  return {
    ...device,
    available_qty: currentStock(device, db),
    // 维护状态是否真正拦借用（repairing / pending + 后台开关），前端按钮与列表都读这个字段
    booking_blocked: isMaintenanceBlocked(db, device),
    ...ratingOf(db, device.id)
  }
}

router.get('/devices', requireAuth(), (req, res) => {
  const db = getDB()
  // 借期跨天/过期未还时，先按日期口径把“当前在库”校准，再参与筛选与排序
  if (syncDeviceStock(db)) saveDB()
  const { name, category, is_active, available, sort } = req.query
  const page = Math.max(1, toInt(req.query.page) || 1)
  const pageSize = Math.min(2000, Math.max(1, toInt(req.query.pageSize) || 10))

  let list = [...db.devices]

  if (name) {
    const keyword = String(name).trim().toLowerCase()
    list = list.filter(
      item =>
        item.name.toLowerCase().includes(keyword) ||
        (item.description || '').toLowerCase().includes(keyword)
    )
  }

  if (category) {
    list = list.filter(item => item.category === category)
  }

  if (is_active !== undefined && is_active !== '') {
    const active = String(is_active) === '1' || String(is_active) === 'true'
    list = list.filter(item => Boolean(Number(item.is_active)) === active)
  }

  if (String(available) === '1') {
    list = list.filter(
      item => Number(item.available_qty) > 0 && !isMaintenanceBlocked(db, item)
    )
  }

  // 排序必须发生在分页前，否则只会对当前页排序
  if (sort === 'stock') {
    list.sort((a, b) => Number(b.available_qty) - Number(a.available_qty) || b.id - a.id)
  } else if (sort === 'name') {
    list.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN') || b.id - a.id)
  } else if (sort === 'category') {
    list.sort(
      (a, b) =>
        String(a.category).localeCompare(String(b.category), 'zh-CN') || b.id - a.id
    )
  } else {
    list.sort((a, b) => b.id - a.id)
  }

  const total = list.length
  const start = (page - 1) * pageSize

  ok(res, {
    list: list.slice(start, start + pageSize).map(item => decorate(db, item)),
    total
  })
})

router.get('/devices/:id/availability', requireAuth(), (req, res) => {
  const db = getDB()
  const device = db.devices.find(item => item.id === Number(req.params.id))
  if (!device) return fail(res, '设备不存在', 404)

  const month = String(req.query.month || '').slice(0, 7)
  const monthRe = /^\d{4}-(0[1-9]|1[0-2])$/
  const target = monthRe.test(month) ? month : dateKey().slice(0, 7)
  const [year, monthIndex] = target.split('-').map(Number)
  const daysInMonth = new Date(year, monthIndex, 0).getDate()
  const total = Number(device.total_qty) || 0
  const pad = num => String(num).padStart(2, '0')

  const days = []
  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = `${year}-${pad(monthIndex)}-${pad(day)}`
    const activeList = db.bookings.filter(
      item =>
        item.device_id === device.id &&
        ['approved', 'returning'].includes(item.status) &&
        item.borrow_start <= key &&
        item.borrow_end >= key
    )
    const pending = db.bookings.filter(
      item =>
        item.device_id === device.id &&
        item.status === 'pending' &&
        item.borrow_start <= key &&
        item.borrow_end >= key
    ).length

    days.push({
      date: key,
      reserved: activeList.length,
      pending,
      // 停借设备整月都不可约；否则 pending 提交即占用，日历剩余量必须一并扣除
      remaining: isMaintenanceBlocked(db, device)
        ? 0
        : Math.max(0, total - activeList.length - pending)
    })
  }

  ok(res, {
    month: target,
    device: decorate(db, device),
    days
  })
})

router.get('/devices/:id/reviews', requireAuth(), (req, res) => {
  const db = getDB()
  const device = db.devices.find(item => item.id === Number(req.params.id))
  if (!device) return fail(res, '设备不存在', 404)

  const list = db.bookings
    .filter(item => item.device_id === device.id && Number(item.review_rating))
    .sort((a, b) => new Date(b.reviewed_at || b.returned_at) - new Date(a.reviewed_at || a.returned_at))
    .slice(0, 30)
    .map(item => ({
      id: item.id,
      user_name: item.user_name,
      rating: Number(item.review_rating),
      comment: item.review_comment || '',
      reviewed_at: item.reviewed_at || item.returned_at,
      purpose: item.purpose || ''
    }))

  ok(res, {
    summary: ratingOf(db, device.id),
    list
  })
})

router.get('/devices/:id', requireAuth(), (req, res) => {
  const db = getDB()
  const device = db.devices.find(item => item.id === Number(req.params.id))
  if (!device) return fail(res, '设备不存在', 404)
  ok(res, decorate(db, device))
})

router.post('/devices/:id/report', requireAuth(), (req, res) => {
  const db = getDB()
  const device = db.devices.find(item => item.id === Number(req.params.id))
  if (!device) return fail(res, '设备不存在', 404)

  const { reason, detail } = req.body || {}
  if (!reason) return fail(res, '请选择故障类型')

  if (device.maintenance_status === 'repairing') {
    return fail(res, '该设备已在维修中，管理员正在处理', 409)
  }

  const duplicated = db.maintenance.some(
    item =>
      item.device_id === device.id &&
      item.user_id === req.user.id &&
      ['pending', 'processing'].includes(item.status)
  )
  if (duplicated) return fail(res, '你已提交过该设备的报修，请等待管理员处理', 409)

  const record = {
    id: nextId('maintenance'),
    device_id: device.id,
    device_name: device.name,
    category: device.category,
    user_id: req.user.id,
    user_name: req.user.name,
    reason: String(reason).trim(),
    detail: String(detail || '').trim(),
    status: 'pending',
    note: '',
    handler_name: '',
    created_at: new Date().toISOString(),
    started_at: null,
    finished_at: null,
    handled_at: null
  }

  db.maintenance.push(record)

  if (device.maintenance_status === 'none') {
    device.maintenance_status = 'pending'
    device.maintenance_reason = record.reason
    device.updated_at = new Date().toISOString()
  }

  // 设备进入报修状态：自动驳回该设备上仍待审核的申请（重复报修时幂等）
  rejectPendingBookingsForMaintenance(db, device)

  notify(req.user.id, {
    type: 'notice',
    title: '设备报修已提交',
    content: `「${device.name}」的报修已提交，管理员会尽快处理。`,
    link: '/devices'
  })
  db.users
    .filter(item => item.role === 'admin')
    .forEach(admin => {
      notify(admin.id, {
        type: 'warn',
        title: '新的设备报修',
        content: `${req.user.name} 报修「${device.name}」：${record.reason}。`,
        link: '/admin/maintenance'
      })
    })

  saveDB()
  ok(res, record, '报修已提交，管理员会尽快处理')
})

router.patch('/admin/devices/:id/maintenance', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const device = db.devices.find(item => item.id === Number(req.params.id))
  if (!device) return fail(res, '设备不存在', 404)

  const { action, reason } = req.body || {}
  const now = new Date().toISOString()

  if (action === 'start') {
    if (device.maintenance_status === 'repairing') return fail(res, '该设备已在维护中')
    device.maintenance_status = 'repairing'
    device.maintenance_reason = String(reason || '').trim() || '设备检修'
    device.maintenance_started_at = now
    device.updated_at = now
    // 升级为维修中时同样兜底自动驳回待审核申请（学生已提交报修但未触发到的情况）
    rejectPendingBookingsForMaintenance(db, device)
    audit(req, {
      action: 'device.maintenance.start',
      targetType: 'device',
      targetId: device.id,
      targetName: device.name,
      detail: device.maintenance_reason
    })
    saveDB()
    return ok(res, device, '已标记为维护中，新的借用申请将被暂停')
  }

  if (action === 'finish') {
    if (device.maintenance_status !== 'repairing') return fail(res, '该设备当前不在维护中')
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
        item.note = item.note || '维护完成，问题已处理'
      }
    })

    audit(req, {
      action: 'device.maintenance.finish',
      targetType: 'device',
      targetId: device.id,
      targetName: device.name,
      detail: '维护完成，恢复可借'
    })

    saveDB()
    return ok(res, device, '维护已完成，设备恢复可借')
  }

  fail(res, '未知的维护操作')
})

router.post('/admin/devices', requireAuth(['admin']), (req, res) => {
  const { name, category, description, total_qty, location, is_active, image } = req.body || {}
  const deviceName = String(name || '').trim()
  const deviceCategory = String(category || '').trim()

  if (!deviceName || !deviceCategory) return fail(res, '设备名称和分类不能为空')

  const total = Math.max(0, toInt(total_qty) ?? 1)
  const db = getDB()

  const device = {
    id: nextId('devices'),
    name: deviceName,
    category: deviceCategory,
    description: description || '',
    location: location || '',
    image: image || categoryImage(deviceCategory),
    total_qty: total,
    available_qty: total,
    is_active: is_active === undefined ? 1 : Number(is_active) ? 1 : 0,
    maintenance_status: 'none',
    maintenance_reason: '',
    maintenance_started_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  }

  db.devices.push(device)

  if (!db.categories.some(item => item.name === device.category)) {
    db.categories.push({
      id: nextId('categories'),
      name: device.category,
      code: `C${Date.now().toString().slice(-5)}`,
      description: `${device.category}分类`,
      sort_order: db.categories.length + 1,
      is_active: true,
      created_at: new Date().toISOString()
    })
  }

  audit(req, {
    action: 'device.create',
    targetType: 'device',
    targetId: device.id,
    targetName: device.name,
    detail: `上架 ${device.total_qty} 台`
  })
  saveDB()
  ok(res, device, '设备上架成功')
})

router.put('/admin/devices/:id', requireAuth(['admin']), (req, res) => {
  const db = getDB()
  const device = db.devices.find(item => item.id === Number(req.params.id))
  if (!device) return fail(res, '设备不存在', 404)

  const { name, category, description, total_qty, location, is_active, image } = req.body || {}
  // 总台数不能低于任意借期内的占用峰值，未来预约也要计入校验
  const borrowed = peakReserved(db, device.id)

  if (name !== undefined) {
    const value = String(name).trim()
    if (!value) return fail(res, '设备名称不能为空')
    device.name = value
  }
  if (category !== undefined) {
    const value = String(category).trim()
    if (!value) return fail(res, '设备分类不能为空')
    device.category = value
    // 与新增设备保持一致：改到新分类时补建分类，避免设备脱离分类列表
    if (!db.categories.some(item => item.name === value)) {
      db.categories.push({
        id: nextId('categories'),
        name: value,
        code: `C${Date.now().toString().slice(-5)}`,
        description: `${value}分类`,
        sort_order: db.categories.length + 1,
        is_active: true,
        created_at: new Date().toISOString()
      })
    }
  }
  if (description !== undefined) device.description = description
  if (location !== undefined) device.location = location
  if (image !== undefined) device.image = image
  if (is_active !== undefined) device.is_active = Number(is_active) ? 1 : 0

  if (total_qty !== undefined) {
    const total = Math.max(0, toInt(total_qty) ?? device.total_qty)
    if (total < borrowed) {
      return fail(res, `该设备在借期内最多占用 ${borrowed} 台，总数不能小于占用数量`)
    }
    device.total_qty = total
    device.available_qty = currentStock(device, db, dateKey())
  }

  device.updated_at = new Date().toISOString()
  audit(req, {
    action: 'device.update',
    targetType: 'device',
    targetId: device.id,
    targetName: device.name,
    detail: '更新设备档案'
  })
  saveDB()

  ok(res, device, '设备信息已更新')
})

router.delete('/admin/devices/:id', requireAuth(['admin']), (req, res) => {
  const device = getDB().devices.find(item => item.id === Number(req.params.id))
  if (!device) return fail(res, '设备不存在', 404)

  device.is_active = 0
  device.updated_at = new Date().toISOString()
  audit(req, {
    action: 'device.offline',
    targetType: 'device',
    targetId: device.id,
    targetName: device.name,
    detail: '设备下架'
  })
  saveDB()

  ok(res, device, '设备已下架')
})

export default router
