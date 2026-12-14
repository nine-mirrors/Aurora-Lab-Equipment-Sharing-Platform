import request from '@/utils/request'

// 获取分类列表（学生/管理员都可看）
export const getEnabledCategoryList = () => {
  return request({
    url: '/api/categories',
    method: 'get'
  })
}
