import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-rules-maintenance-'))
process.env.LAB_DB_FILE = path.join(tmpDir, 'db.json')

const { initDB } = await import('../../server/seed.js')
initDB()
const { getDB } = await import('../../server/db.js')
const { createBooking, isMaintenanceBlocked } = await import(
  '../../server/services/booking-service.js'
)
const { canApply, actionText } = await import('../../src/utils/device-presenter.js')

const db = getDB()
const pad = num => String(num).padStart(2, '0')
const dateKey = date =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const offsetKey = days => {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return dateKey(date)
}

let deviceId = 9300
function addDevice(status, totalQty = 5) {
  deviceId += 1
  const device = {
    id: deviceId,
    name: `维护规则设备${deviceId}`,
    category: '电子测量',
    total_qty: totalQty,
    available_qty: totalQty,
    is_active: 1,
    maintenance_status: status,
    maintenance_reason: status === 'none' ? '' : '测试原因'
  }
  db.devices.push(device)
  return device
}

let userId = 90000
function nextUser() {
  userId += 1
  return { id: userId, name: `维护规则学生${userId}`, role: 'student' }
}

function setPendingSwitch(value) {
  const row = db.settings.find(item => item.key === 'maintenance_pending_block_booking')
  assert.ok(row, '设置项 maintenance_pending_block_booking 应存在')
  row.value = value
}

function submit(device, user) {
  return createBooking(db, user, {
    device_id: device.id,
    borrow_start: offsetKey(0),
    borrow_end: offsetKey(1),
    purpose: '维护规则测试',
    agreement: true
  })
}

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

test('开关默认开启：pending 设备直接停借', () => {
  assert.equal(
    db.settings.find(item => item.key === 'maintenance_pending_block_booking').value,
    '1'
  )
  const device = addDevice('pending')
  assert.equal(isMaintenanceBlocked(db, device), true)

  const result = submit(device, nextUser())
  assert.equal(result.ok, false)
  assert.equal(result.code, 409)
  assert.match(result.message, /报修中/)
})

test('手动关闭开关：pending 设备恢复可借', () => {
  setPendingSwitch('0')
  try {
    const device = addDevice('pending')
    assert.equal(isMaintenanceBlocked(db, device), false)
    assert.equal(submit(device, nextUser()).ok, true)
  } finally {
    setPendingSwitch('1')
  }
})

test('repairing 始终拦借用，与报修开关无关', () => {
  setPendingSwitch('0')
  try {
    const device = addDevice('repairing')
    assert.equal(isMaintenanceBlocked(db, device), true)

    const result = submit(device, nextUser())
    assert.equal(result.ok, false)
    assert.equal(result.code, 409)
    assert.match(result.message, /正在维护/)
  } finally {
    setPendingSwitch('1')
  }
})

test('none 状态不受两个开关影响', () => {
  const device = addDevice('none')
  assert.equal(isMaintenanceBlocked(db, device), false)
  assert.equal(submit(device, nextUser()).ok, true)
})

test('前端按钮按 booking_blocked 判定，文案统一为报修中', () => {
  const pending = { maintenance_status: 'pending', available_qty: 3, booking_blocked: true }
  assert.equal(canApply(pending), false)
  assert.equal(actionText(pending), '报修中')

  // 管理员手动关闭开关时后端不会停借，按钮回退为可申请
  const allowed = { maintenance_status: 'pending', available_qty: 3, booking_blocked: false }
  assert.equal(canApply(allowed), true)
  assert.equal(actionText(allowed), '申请借用')

  const repairing = { maintenance_status: 'repairing', available_qty: 3, booking_blocked: true }
  assert.equal(canApply(repairing), false)
  assert.equal(actionText(repairing), '维护中')
})
