// 设备分类示意图：AI 生成的统一风格插图，仅作分类示意，不冒充实拍
export const CATEGORY_IMAGES = {
  电子测量: '/images/devices/em.jpg',
  电源与电气: '/images/devices/pw.jpg',
  计算机与网络: '/images/devices/cn.jpg',
  嵌入式与传感: '/images/devices/es.jpg',
  光学仪器: '/images/devices/op.jpg',
  机械加工: '/images/devices/mc.jpg',
  增材制造: '/images/devices/am.jpg',
  化学分析: '/images/devices/ch.jpg',
  生物实验: '/images/devices/bio.jpg',
  音视频设备: '/images/devices/av.jpg',
  无人机: '/images/devices/uav.jpg',
  通信设备: '/images/devices/com.jpg',
  环境监测: '/images/devices/env.jpg',
  材料测试: '/images/devices/mat.jpg'
}

export function categoryImage(category) {
  return CATEGORY_IMAGES[String(category || '').trim()] || ''
}

// 老库升级：仅为空图片字段补齐分类示意图，已有自定义图片不覆盖
export function backfillDeviceImages(db) {
  let changed = false
  for (const device of db.devices || []) {
    if (device.image) continue
    const image = categoryImage(device.category)
    if (!image) continue
    device.image = image
    changed = true
  }
  return changed
}
