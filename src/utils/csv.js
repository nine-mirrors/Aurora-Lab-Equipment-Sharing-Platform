import { formatDateKey } from './date.js'

/**
 * 生成带本地日期（YYYY-MM-DD）的 CSV 文件名。
 * 不能用 toISOString()：它取的是 UTC 日期，北京时区 00:00-08:00 之间会比本地日期早一天。
 * @param {string} prefix 文件名前缀，如「用户清单」或「申请记录_pending」
 * @param {Date} [date] 用于生成日期的时间，默认当前时间（便于测试固定时钟）
 */
export function csvFilename(prefix, date = new Date()) {
  return `${prefix}_${formatDateKey(date)}.csv`
}

/**
 * 将二维数组导出为 CSV 并触发浏览器下载。
 * @param {string} filename 下载文件名
 * @param {Array<string>} header 表头
 * @param {Array<Array<unknown>>} rows 数据行
 */
export function downloadCsv(filename, header, rows) {
  const csv = [header, ...rows]
    .map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n')

  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
