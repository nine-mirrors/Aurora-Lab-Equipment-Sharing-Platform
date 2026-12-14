/**
 * 系统设置读取工具。
 * 设置存储于 db.settings（key / value / label），未配置或非法时回落到默认值。
 */

export function getSetting(db, key, fallback = '') {
  const row = (db.settings || []).find(item => item.key === key)
  return row === undefined ? fallback : row.value
}

export function getNumberSetting(db, key, fallback) {
  const raw = getSetting(db, key, undefined)
  if (raw === undefined || String(raw).trim() === '') return fallback

  const value = Number(raw)
  // 0 是合法配置值，只有非数字才回落到默认值，避免管理员填写 0 被静默忽略
  return Number.isFinite(value) ? value : fallback
}

export function getBoolSetting(db, key, fallback = true) {
  const value = String(getSetting(db, key, fallback ? '1' : '0')).trim().toLowerCase()
  return value === '1' || value === 'true'
}
