import request from '@/utils/request'

// 提交借用申请
export const applyBooking = (data) => {
  return request({
    url: '/api/bookings',
    method: 'post',
    data
  })
}
