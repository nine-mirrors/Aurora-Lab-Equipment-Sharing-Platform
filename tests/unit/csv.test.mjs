import test from 'node:test'
import assert from 'node:assert/strict'
import { csvFilename } from '../../src/utils/csv.js'

test('csvFilename 在上午 08:00 前仍取本地当天日期', () => {
  // 本地时间 2026-11-18 07:30：北京时间对应 UTC 2026-11-17 23:30，
  // 旧的 toISOString().slice(0, 10) 会得到 11-17，文件名差一天。
  const earlyMorning = new Date(2026, 10, 18, 7, 30)
  if (earlyMorning.getTimezoneOffset() < 0) {
    // 东时区才有跨天差异；UTC 或西时区下 UTC 日期不会落后
    assert.equal(earlyMorning.toISOString().slice(0, 10), '2026-11-17')
  }
  assert.equal(csvFilename('用户清单', earlyMorning), '用户清单_2026-11-18.csv')
})

test('csvFilename 覆盖零点与跨月跨年边界', () => {
  assert.equal(csvFilename('审计日志', new Date(2026, 0, 1, 0, 5)), '审计日志_2026-01-01.csv')
  assert.equal(csvFilename('维护工单', new Date(2025, 11, 31, 23, 59)), '维护工单_2025-12-31.csv')
  assert.equal(csvFilename('申请记录_pending', new Date(2026, 5, 1, 0, 0)), '申请记录_pending_2026-06-01.csv')
})

test('csvFilename 默认使用当前本地日期', () => {
  assert.equal(csvFilename('系统设置'), csvFilename('系统设置', new Date()))
})
