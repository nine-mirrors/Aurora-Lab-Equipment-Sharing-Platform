import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-rules-auto-reject-'))
process.env.LAB_DB_FILE = path.join(tmpDir, 'db.json')

const { initDB } = await import('../../server/seed.js')
initDB()
const { getDB } = await import('../../server/db.js')
const {
  createBooking,
  currentStock,
  rejectPendingBookingsForMaintenance,
  MAINTENANCE_REJECT_REASON
} = await import('../../server/services/booking-service.js')

const db = getDB()
const pad = num => String(num).padStart(2, '0')
const dateKey = date =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const offsetKey = days => {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return dateKey(date)
}

let deviceId = 9400
function addDevice() {
  deviceId += 1
  const device = {
    id: deviceId,
    name: `自动驳回设备${deviceId}`,
    category: '电子测量',
    total_qty: 5,
    available_qty: 5,
    is_active: 1,
    maintenance_status: 'none',
    maintenance_reason: ''
  }
  db.devices.push(device)
  return device
}

let userId = 94000
function nextUser() {
  userId += 1
  return { id: userId, name: `自动驳回学生${userId}`, role: 'student' }
}

function submit(device, user) {
  return createBooking(db, user, {
    device_id: device.id,
    borrow_start: offsetKey(0),
    borrow_end: offsetKey(1),
    purpose: '自动驳回测试',
    agreement: true
  })
}

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

test('设备报修：自动驳回待审核申请并释放库存，已通过的不动', () => {
  const device = addDevice()
  const userA = nextUser()
  const userB = nextUser()
  const userC = nextUser()

  const a = submit(device, userA)
  const b = submit(device, userB)
  const c = submit(device, userC)
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(c.ok, true)
  // 模拟其中一条已审核通过
  c.booking.status = 'approved'
  assert.equal(currentStock(device, db, dateKey(new Date())), 2)

  const notificationCount = db.notifications.length
  const rejected = rejectPendingBookingsForMaintenance(db, device)

  assert.equal(rejected.length, 2)
  assert.deepEqual(
    rejected.map(item => item.id).sort((x, y) => x - y),
    [a.booking.id, b.booking.id].sort((x, y) => x - y)
  )
  rejected.forEach(item => {
    assert.equal(item.status, 'rejected')
    assert.equal(item.reason, MAINTENANCE_REJECT_REASON)
    assert.ok(item.rejected_at)
  })
  // 已通过的那条保持原状
  assert.equal(c.booking.status, 'approved')
  assert.equal(c.booking.reason, '')

  // 库存释放：只剩已通过的一条占用（5 - 1 = 4）
  assert.equal(currentStock(device, db, dateKey(new Date())), 4)

  // 每位申请人都收到一条可跳转的通知
  const notices = db.notifications.slice(notificationCount)
  assert.equal(notices.length, 2)
  rejected.forEach(item => {
    const notice = notices.find(n => n.user_id === item.user_id)
    assert.ok(notice, `申请人 ${item.user_id} 应收到通知`)
    assert.equal(notice.type, 'warn')
    assert.match(notice.content, /设备维修中/)
    assert.equal(notice.link, `/applyRecord?booking=${item.id}`)
  })
})

test('重复触发幂等：不重复驳回、不重复发通知', () => {
  const device = addDevice()
  const user = nextUser()
  const created = submit(device, user)
  rejectPendingBookingsForMaintenance(db, device)

  const notificationCount = db.notifications.length
  const again = rejectPendingBookingsForMaintenance(db, device)
  assert.equal(again.length, 0)
  assert.equal(db.notifications.length, notificationCount)
  assert.equal(created.booking.status, 'rejected')
  assert.equal(created.booking.reason, MAINTENANCE_REJECT_REASON)
})

test('驳回释放并发名额：达到上限后可以重新提交', () => {
  const user = nextUser()
  const [d1, d2, d3, d4] = [addDevice(), addDevice(), addDevice(), addDevice()]
  assert.equal(submit(d1, user).ok, true)
  assert.equal(submit(d2, user).ok, true)
  assert.equal(submit(d3, user).ok, true)

  const blocked = submit(d4, user)
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /上限/)

  rejectPendingBookingsForMaintenance(db, d1)
  const allowed = submit(d4, user)
  assert.equal(allowed.ok, true)
})
