import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-due-persist-'))
process.env.LAB_DB_FILE = path.join(tmpDir, 'db.json')
process.env.LOG_DISABLED = '1'
process.env.MAIL_DISABLED = '1'

const { initDB } = await import('../../server/seed.js')
initDB()
const { migrateDB } = await import('../../server/migrate.js')
migrateDB()
const { getDB } = await import('../../server/db.js')
const {
  cleanupLegacyDueReminders,
  dismissDueNotifications,
  getDueReminderView,
  listUserNotifications,
  syncAllDueReminders,
  syncDueNotifications
} = await import('../../server/services/due-reminder-service.js')
const { sendDueReminders } = await import('../../server/reminders.js')
const { syncAnnouncementNotifications } = await import('../../server/routes/workspace.js')

const pad = num => String(num).padStart(2, '0')
const dateKey = offsetDays => {
  const date = new Date(Date.now() + offsetDays * 86400000)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function addUser(id) {
  const db = getDB()
  db.users.push({
    id,
    name: `到期测试用户${id}`,
    account: `due-test-${id}`,
    role: 'student',
    credit_score: 100,
    blacklisted: false
  })
  return db.users[db.users.length - 1]
}

function addBooking(userId, id, { status = 'approved', endOffset = 2 } = {}) {
  const db = getDB()
  db.bookings.push({
    id,
    user_id: userId,
    user_name: `到期测试用户${userId}`,
    device_id: 1,
    device_name: '到期测试设备',
    category: '测试',
    borrow_start: dateKey(-5),
    borrow_end: dateKey(endOffset),
    status,
    extension_status: '',
    created_at: new Date().toISOString()
  })
  return db.bookings[db.bookings.length - 1]
}

function dueRecords(userId) {
  return getDB().notifications.filter(
    item => item.user_id === userId && item.source === 'due'
  )
}

function setAutoReminder(value) {
  const db = getDB()
  const row = (db.settings || []).find(item => item.key === 'auto_overdue_reminder')
  if (row) row.value = value
  else {
    db.settings = db.settings || []
    db.settings.push({ key: 'auto_overdue_reminder', value, label: '自动到期提醒' })
  }
}

test('0 台到期设备不产生提醒', () => {
  addUser(9010)
  const result = syncDueNotifications(getDB(), 9010)

  assert.equal(result.created.length, 0)
  assert.equal(result.items.length, 0)
  assert.equal(getDueReminderView(getDB(), 9010).items.length, 0)
  assert.equal(listUserNotifications(getDB(), 9010).length, 0)
  assert.equal(dueRecords(9010).length, 0)
})

test('1 台设备生成一条持久化提醒，ID 走统一 nextId，重复同步不重复创建', () => {
  addUser(9001)
  addBooking(9001, 90001)
  const db = getDB()

  const first = syncDueNotifications(db, 9001)
  assert.equal(first.changed, true)
  assert.equal(first.created.length, 1)
  assert.equal(first.items.length, 1)
  assert.equal(first.threshold, 3)

  const records = dueRecords(9001)
  assert.equal(records.length, 1)
  assert.equal(records[0].title, '设备即将到期')
  assert.equal(records[0].type, 'due')
  assert.equal(records[0].read, false)
  assert.equal(records[0].dismissed_at, null)
  assert.equal(records[0].due_key, `${90001}-${dateKey(2)}`)
  assert.ok(records[0].content.includes('申请 #90001'))
  assert.equal(records[0].id, db.seq.notifications)
  assert.equal(first.items[0].notification_id, records[0].id)

  const second = syncDueNotifications(db, 9001)
  assert.equal(second.changed, false)
  assert.equal(second.created.length, 0)
  assert.equal(second.items.length, 1)
  assert.equal(second.items[0].notification_id, records[0].id)
  assert.equal(dueRecords(9001).length, 1)
})

test('多台到期设备按数量生成，视图与通知列表一致', () => {
  addUser(9011)
  addBooking(9011, 90111)
  addBooking(9011, 90112, { endOffset: 1 })

  const result = syncDueNotifications(getDB(), 9011)
  assert.equal(result.created.length, 2)
  assert.equal(result.items.length, 2)
  assert.equal(getDueReminderView(getDB(), 9011).items.length, 2)
  assert.equal(
    listUserNotifications(getDB(), 9011).filter(item => item.source === 'due').length,
    2
  )
})

test('「我知道了」写入服务端忽略状态，列表与未读同步排除且不会复活', () => {
  const id = dueRecords(9001)[0].id

  assert.equal(dismissDueNotifications(getDB(), 9001, [id]), 1)
  assert.equal(dismissDueNotifications(getDB(), 9001, [id]), 0)

  assert.equal(syncDueNotifications(getDB(), 9001).items.length, 0)
  assert.equal(getDueReminderView(getDB(), 9001).items.length, 0)
  assert.equal(listUserNotifications(getDB(), 9001).length, 0)
  assert.equal(dueRecords(9001).length, 1)
  assert.ok(dueRecords(9001)[0].dismissed_at)
})

test('到期日变更后旧忽略记录失效并生成新的未读提醒', () => {
  addUser(9002)
  const booking = addBooking(9002, 90002)
  const before = syncDueNotifications(getDB(), 9002)
  const oldId = before.items[0].notification_id
  assert.equal(dismissDueNotifications(getDB(), 9002, [oldId]), 1)

  booking.borrow_end = dateKey(1)
  const after = syncDueNotifications(getDB(), 9002)

  assert.equal(after.items.length, 1)
  assert.notEqual(after.items[0].notification_id, oldId)
  assert.equal(after.items[0].read, false)
  assert.equal(dueRecords(9002).length, 1)
  assert.equal(dueRecords(9002)[0].id, after.items[0].notification_id)
  assert.equal(getDB().notifications.some(item => item.id === oldId), false)
})

test('设备归还后到期提醒记录被清理', () => {
  addUser(9003)
  const booking = addBooking(9003, 90003)
  assert.equal(syncDueNotifications(getDB(), 9003).items.length, 1)

  booking.status = 'returned'
  const snapshot = syncDueNotifications(getDB(), 9003)

  assert.equal(snapshot.items.length, 0)
  assert.equal(getDueReminderView(getDB(), 9003).items.length, 0)
  assert.equal(dueRecords(9003).length, 0)
})

test('关闭 auto_overdue_reminder 后气泡与通知中心都不再产生到期提醒', () => {
  setAutoReminder('0')
  try {
    addUser(9006)
    addBooking(9006, 90006)
    const result = syncDueNotifications(getDB(), 9006)

    assert.equal(result.created.length, 0)
    assert.equal(result.items.length, 0)
    assert.equal(getDueReminderView(getDB(), 9006).items.length, 0)
    assert.equal(dueRecords(9006).length, 0)
    assert.equal(syncAllDueReminders(getDB()).created, 0)

    // 已有到期提醒在开关关闭时也应从通知中心隐藏
    assert.equal(listUserNotifications(getDB(), 9001).length, 0)
  } finally {
    setAutoReminder('1')
  }
})

test('旧调度通知启动时清理，统一逻辑只生成一条', () => {
  addUser(9004)
  const booking = addBooking(9004, 90004, { endOffset: 1 })
  const db = getDB()

  db.notifications.push({
    id: 999001,
    user_id: 9004,
    type: 'warn',
    title: '设备即将到期',
    content: `「到期测试设备」将于 ${booking.borrow_end} 到期（申请 #90004），请按时归还或提交续借。`,
    link: '/applyRecord',
    read: true,
    created_at: new Date().toISOString(),
    read_at: new Date().toISOString()
  })

  assert.equal(cleanupLegacyDueReminders(db), 1)
  assert.equal(
    db.notifications.filter(item => item.title === '设备即将到期' && !item.source).length,
    0
  )

  const snapshot = syncDueNotifications(db, 9004)
  assert.equal(snapshot.items.length, 1)
  assert.equal(dueRecords(9004).length, 1)
  assert.notEqual(dueRecords(9004)[0].id, 999001)

  // 先让全量同步跑一轮，再确认重复调用不会补发
  syncAllDueReminders(db)
  assert.equal(sendDueReminders(db), 0)
  assert.equal(dueRecords(9004).length, 1)
})

test('清空通知后旧公告不再同步回来，新公告仍会进入通知中心', () => {
  const userId = 9005
  const user = addUser(userId)
  const db = getDB()

  assert.equal(syncAnnouncementNotifications(db, userId), true)
  const first = listUserNotifications(db, userId).filter(item => item.announcement_id)
  assert.ok(first.length > 0, '首次同步应生成公告通知')

  const clearedAt = new Date().toISOString()
  user.announcement_notifications_cleared_at = clearedAt
  first.forEach(item => {
    item.dismissed_at = clearedAt
    item.read = true
  })

  assert.equal(syncAnnouncementNotifications(db, userId), false)
  assert.equal(
    listUserNotifications(db, userId).filter(item => item.announcement_id).length,
    0,
    '清空后的旧公告不应重新出现'
  )

  db.announcements.push({
    id: 999901,
    title: '清空后新发布的公告',
    level: 'info',
    content: '用于验证新公告仍会同步。',
    is_active: 1,
    published_at: new Date(Date.now() + 60000).toISOString()
  })

  assert.equal(syncAnnouncementNotifications(db, userId), true)
  const visible = listUserNotifications(db, userId).filter(item => item.announcement_id)
  assert.equal(visible.length, 1)
  assert.equal(visible[0].title, '清空后新发布的公告')
  assert.equal(visible[0].dismissed_at, undefined)
})
