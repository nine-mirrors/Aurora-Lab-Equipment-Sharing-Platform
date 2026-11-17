/**
 * 系统设置读取工具。
 * 设置存储于 db.settings（key / value / label），未配置或非法时回落到默认值。
 */

export function getSetting(db, key, fallback = '') {
  const row = (db.settings || []).find(item => item.key === key)
  return row === undefined ? fallback : row.value
}

export function getNumberSetting(db, key, fallback) {
  const raw = String(getSetting(db, key, fallback) ?? '').trim()
  if (!raw) return fallback
  const value = Number(raw)
  // 0 是合法配置值（如“仅当天可预约”“逾期不扣分”），不能当作未配置回落默认值
  return Number.isFinite(value) ? value : fallback
}

export function getBoolSetting(db, key, fallback = true) {
  const value = String(getSetting(db, key, fallback ? '1' : '0')).trim().toLowerCase()
  return value === '1' || value === 'true'
}
