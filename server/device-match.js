// 设备检索：把用户口语化的实验需求映射到真实设备。
// 旧实现只看「分类命中 + 库存」，同分类的万用表会混进示波器推荐；
// 这里改为「设备名精确词命中优先，其次领域别名，最后才用分类做排序」，并覆盖全部在册设备。

import { extractKeywords, normalizeText } from './knowledge/tokenizer.js'

// 提问套话：不参与设备匹配，避免「实验」「设备」把无关仪器拉进结果
const QUERY_NOISE = new Set([
  '设备',
  '仪器',
  '实验',
  '推荐',
  '适合',
  '使用',
  '怎么',
  '什么',
  '如何',
  '可以',
  '需要',
  '帮我',
  '我想',
  '有没有',
  '哪些',
  '哪个',
  '一台',
  '一个',
  '平台',
  '实验室',
  '同学',
  '课程',
  '设计',
  '项目',
  '相关',
  '进行',
  '完成',
  '准备',
  '借用',
  '申请',
  '归还',
  '续借',
  '逾期',
  '信用',
  '流程',
  '规则',
  '影响',
  '查询',
  '看到',
  '进度',
  '推荐设备',
  '什么设备'
])

// 领域别名：用户说需求词时，映射到设备名里真实出现的词。
// patterns 同时匹配设备名称与描述，covered 用于避免「示波器」把同分类设备全部带出。
const ALIAS_GROUPS = [
  { terms: ['示波器', '波形'], patterns: ['示波器'] },
  { terms: ['万用表', '电压表', '电流表'], patterns: ['万用表'] },
  { terms: ['信号发生器', '函数发生器', '波形发生器'], patterns: ['信号发生器', '函数发生器'] },
  { terms: ['频谱', '频谱仪'], patterns: ['频谱分析仪'] },
  { terms: ['矢网', '网络分析仪'], patterns: ['矢量网络分析仪'] },
  { terms: ['逻辑分析仪', '总线分析'], patterns: ['逻辑分析仪'] },
  { terms: ['lcr', '电桥', '阻抗'], patterns: ['LCR', '电桥'] },
  { terms: ['电子负载'], patterns: ['电子负载'] },
  { terms: ['电源', '稳压', 'ups', '不间断'], patterns: ['电源', 'UPS'] },
  { terms: ['电池'], patterns: ['电池'] },
  { terms: ['显微镜'], patterns: ['显微镜'] },
  { terms: ['光谱'], patterns: ['光谱仪'] },
  { terms: ['激光'], patterns: ['激光'] },
  { terms: ['3d打印', '打印机', '增材'], patterns: ['3D 打印机', '打印机'] },
  { terms: ['扫描仪', '逆向'], patterns: ['扫描仪'] },
  { terms: ['数控', '铣床', '机加工'], patterns: ['数控铣床', '铣床'] },
  { terms: ['电钻', '钻孔'], patterns: ['电钻'] },
  { terms: ['雕刻'], patterns: ['雕刻机'] },
  { terms: ['扭矩', '扭力'], patterns: ['扭矩'] },
  { terms: ['离心机'], patterns: ['离心机'] },
  { terms: ['天平', '称量'], patterns: ['天平'] },
  { terms: ['ph计', 'ph'], patterns: ['pH 计'] },
  { terms: ['搅拌'], patterns: ['搅拌器'] },
  { terms: ['马弗炉', '高温炉'], patterns: ['马弗炉'] },
  { terms: ['分光光度', '分光'], patterns: ['分光光度计'] },
  { terms: ['pcr', '扩增'], patterns: ['PCR'] },
  { terms: ['培养箱'], patterns: ['培养箱'] },
  { terms: ['移液'], patterns: ['移液器'] },
  { terms: ['安全柜'], patterns: ['生物安全柜'] },
  { terms: ['摇床'], patterns: ['摇床'] },
  { terms: ['凝胶'], patterns: ['凝胶成像'] },
  { terms: ['纯水'], patterns: ['超纯水'] },
  { terms: ['相机', '摄像', '拍摄', '单反'], patterns: ['相机', '摄像机'] },
  { terms: ['麦克风', '录音'], patterns: ['麦克风', '录音笔'] },
  { terms: ['补光', '灯光'], patterns: ['补光灯'] },
  { terms: ['三脚架'], patterns: ['三脚架'] },
  { terms: ['无人机', '航拍', '飞行'], patterns: ['无人机'] },
  {
    terms: ['嵌入式', '单片机', '开发板', '树莓派', '物联网', 'stm32', 'esp32', 'jetson', 'fpga'],
    patterns: ['开发板', '开发套件', '实验箱', '树莓派', 'Jetson', 'FPGA', 'STM32', 'ESP32']
  },
  {
    terms: ['传感器', '温湿度', 'imu', '姿态', '压力'],
    patterns: ['传感器', 'IMU', '温湿度', '压力变送器', '罗盘']
  },
  { terms: ['激光雷达', 'lidar', 'slam', '建图'], patterns: ['激光雷达'] },
  { terms: ['工业相机', '机器视觉', '视觉'], patterns: ['工业相机'] },
  { terms: ['can', '总线'], patterns: ['CAN'] },
  { terms: ['交换机', '网络'], patterns: ['交换机', '网络'] },
  { terms: ['服务器'], patterns: ['服务器'] },
  { terms: ['无线ap', 'wifi', 'wi-fi', '漫游'], patterns: ['无线 AP', 'Wi-Fi'] },
  { terms: ['软件无线电', 'sdr', 'usrp', 'gnuradio'], patterns: ['软件无线电', 'USRP'] },
  { terms: ['蓝牙', 'ble'], patterns: ['蓝牙'] },
  { terms: ['lora'], patterns: ['LoRa'] },
  { terms: ['5g'], patterns: ['5G'] },
  { terms: ['天线'], patterns: ['天线'] },
  { terms: ['光通信', '光纤通信'], patterns: ['光通信'] },
  { terms: ['环境', '空气质量', 'pm2.5', 'tvoc'], patterns: ['空气质量'] },
  { terms: ['水质', '溶解氧', '电导率', '浊度'], patterns: ['水质'] },
  { terms: ['噪声', '噪音'], patterns: ['噪声计'] },
  { terms: ['辐射', '放射性'], patterns: ['辐射'] },
  { terms: ['试验机', '拉伸', '压缩', '弯曲'], patterns: ['试验机'] },
  { terms: ['硬度'], patterns: ['硬度计'] },
  { terms: ['热重', 'tga'], patterns: ['热重'] },
  { terms: ['金相'], patterns: ['金相'] },
  { terms: ['射频'], patterns: ['射频信号发生器', '频谱分析仪', '矢量网络分析仪', '软件无线电'] },
  { terms: ['光学'], patterns: ['显微镜', '光谱仪', '激光器', '光电探测器'] },
  { terms: ['电子测量'], patterns: ['示波器', '万用表', '信号发生器', '频谱分析仪', '网络分析仪'] },
  { terms: ['化学分析', '化学'], patterns: ['pH 计', '天平', '离心机', '搅拌器', '马弗炉', '分光光度计'] },
  {
    terms: ['生物实验', '生物'],
    patterns: ['PCR', '培养箱', '移液器', '生物安全柜', '凝胶成像', '摇床', '超纯水']
  },
  { terms: ['音视频', '视频'], patterns: ['相机', '摄像机', '麦克风', '录音笔', '补光灯'] },
  { terms: ['材料测试', '材料'], patterns: ['试验机', '硬度计', '显微镜', '热重'] },
  { terms: ['环境监测'], patterns: ['空气质量', '水质', '噪声计', '辐射剂量仪'] }
]

// 非常规口语兜底：只在强匹配和描述匹配都为空时启用。
// 这是设备别名词表的唯一来源，server/ai.js 直接引用，避免两份词表各自漂移。
export const DOMAIN_HINTS = [
  { terms: ['电压', '电流', '电阻', '通断', '测电'], patterns: ['万用表'] },
  {
    terms: ['焊接', '焊板', '焊台', '烙铁', '热风'],
    // 平台没有焊台/热风枪，体视显微镜的描述里明确写了适合焊接观察，作为可行替代
    patterns: ['焊台', '热风枪', '电烙铁', '体视显微镜']
  },
  { terms: ['波形', '纹波', '时序'], patterns: ['示波器'] },
  {
    terms: ['单片机', '嵌入式', 'stm32', 'esp32', '树莓派'],
    patterns: ['开发板', '开发套件', '实验箱']
  },
  { terms: ['温度', '温湿度', '测温'], patterns: ['温湿度记录仪', '恒温培养箱'] },
  {
    // 「双路电源」「可调电源」不会被名称整串包含，补一条口语到型号的映射
    terms: ['双路', '双路电源', '双路输出', '可调电源', '稳压电源'],
    patterns: ['双路直流稳压电源', '可编程直流电源']
  }
]

// 配件类设备：用户没有点名配件时降低权重，避免「推荐嵌入式」出现打印耗材
const ACCESSORY_TERMS = [
  '耗材',
  '树脂',
  '电池',
  '枪头',
  '三脚架',
  '补光灯',
  '工具套装',
  '台钳',
  '钻头',
  '快装板'
]

export function queryProfile(query) {
  const normalized = normalizeText(query).trim()
  const keywords = [
    ...new Set(
      extractKeywords(query).filter(token => token.length >= 2 && !QUERY_NOISE.has(token))
    )
  ]

  const aliases = ALIAS_GROUPS.filter(group =>
    group.terms.some(term => normalized.includes(normalizeText(term)))
  )

  return {
    normalized,
    keywords,
    aliases,
    hasSpecific: keywords.length > 0 || aliases.length > 0,
    wantsAccessory: ACCESSORY_TERMS.some(term => normalized.includes(term))
  }
}

function isAccessory(device) {
  const haystack = normalizeText(`${device.name} ${device.description || ''}`)
  return ACCESSORY_TERMS.some(term => haystack.includes(normalizeText(term)))
}

// 兼容库表原始字段（available_qty）与 AI 上下文精简字段（available）
function availableQty(device) {
  return Number(device.available_qty ?? device.available ?? 0)
}

export function scoreDevice(device, profile, { categoryHints = [] } = {}) {
  const name = normalizeText(device.name)
  const description = normalizeText(device.description || '')
  const category = normalizeText(device.category || '')

  let score = 0
  let nameHits = 0
  let descHits = 0
  let aliasHits = 0

  if (profile.normalized && profile.normalized.includes(name)) score += 24

  profile.keywords.forEach(token => {
    if (name.includes(token)) {
      score += 6 + Math.min(8, token.length * 1.5)
      nameHits += 1
    } else if (description.includes(token)) {
      score += 2.5
      descHits += 1
    } else if (category.includes(token)) {
      score += 3
    }
  })

  profile.aliases.forEach(group => {
    const inName = group.patterns.some(pattern => name.includes(normalizeText(pattern)))
    if (inName) {
      score += 14
      aliasHits += 1
      return
    }
    if (group.patterns.some(pattern => description.includes(normalizeText(pattern)))) {
      score += 5
      aliasHits += 1
    }
  })

  if (categoryHints.includes(device.category)) score += 4
  score += Math.min(1.5, availableQty(device) / 8)

  if (isAccessory(device) && !profile.wantsAccessory) score -= 8

  return {
    score,
    // 命中领域别名时以别名模式为准，避免「信号发生器」把「混合信号示波器」里的「信号」也算作命中
    strong: profile.aliases.length ? aliasHits > 0 : nameHits > 0,
    nameHits,
    descHits,
    aliasHits
  }
}

/**
 * 按自然语言需求推荐可借设备。
 * @param {string} query 用户问题
 * @param {object[]} devices 候选设备（应包含全量在册设备）
 * @param {number} limit 最多返回数量
 * @param {{ categories?: string[], onlyAvailable?: boolean }} options
 */
export function recommendDevices(query, devices, limit = 3, options = {}) {
  const profile = queryProfile(query)
  const categoryHints = options.categories || []
  const onlyAvailable = options.onlyAvailable !== false
  const pool = devices.filter(item =>
    onlyAvailable ? availableQty(item) > 0 && Number(item.is_active) !== 0 : true
  )

  if (!profile.hasSpecific && !categoryHints.length) {
    return pool
      .slice()
      .sort((a, b) => availableQty(b) - availableQty(a))
      .slice(0, limit)
  }

  const ranked = pool
    .map(device => ({ device, ...scoreDevice(device, profile, { categoryHints }) }))
    .filter(item => item.strong)
    .sort((a, b) => b.score - a.score || availableQty(b.device) - availableQty(a.device))

  return ranked.slice(0, Math.max(1, limit)).map(item => item.device)
}
