/**
 * 设备展示相关的纯函数，供设备卡片、详情抽屉与设备大厅共用。
 */

export function stockPercent(device) {
  const totalQty = Number(device?.total_qty) || 1
  return Math.round((Number(device?.available_qty) / totalQty) * 100)
}

export function isRepairing(device) {
  return device?.maintenance_status === 'repairing'
}

// 后端已按后台开关算好「是否停借」；老接口没有该字段时回退到只看维修中
export function isBookingBlocked(device) {
  if (device?.booking_blocked === true) return true
  return isRepairing(device)
}

export function devicePillStatus(device) {
  if (device?.maintenance_status === 'repairing') return 'maintenance'
  if (device?.maintenance_status === 'pending') return 'repair-pending'
  return Number(device?.available_qty) ? 'available' : 'empty'
}

export function canApply(device, { blacklisted = false, activeStatus = null } = {}) {
  if (blacklisted) return false
  if (isBookingBlocked(device)) return false
  // 今日在库为 0 仍可预约未来日期，具体可用性由借用弹窗按日期校验
  return !activeStatus
}

export function actionText(device, { blacklisted = false, activeStatus = null } = {}) {
  if (blacklisted) return '账号受限'
  if (isRepairing(device)) return '维护中'
  if (device?.booking_blocked) return '报修中'
  if (activeStatus?.status === 'pending') return '审核中'
  if (activeStatus?.status === 'approved') return '使用中'
  if (activeStatus?.status === 'returning') return '归还中'
  return '申请借用'
}
