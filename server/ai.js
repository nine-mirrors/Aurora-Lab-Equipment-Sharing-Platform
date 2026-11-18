import { getDB } from './db.js'
import { actionView, createAction } from './ai-actions.js'
import {
  checkBookingAvailability,
  currentStock,
  isMaintenanceBlocked,
  maintenanceBlockMessage
} from './services/booking-service.js'
import { buildKnowledgeContext } from './knowledge/index.js'
import { extractKeywords, normalizeText } from './knowledge/tokenizer.js'
import {
  DOMAIN_HINTS,
  queryProfile,
  recommendDevices,
  scoreDevice
} from './device-match.js'
import { getNumberSetting } from './settings.js'

const PROVIDERS = {
  qwen: {
    id: 'qwen',
    label: '通义千问',
    model: process.env.QWEN_MODEL || 'qwen-flash',
    baseUrl:
      process.env.QWEN_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyEnvs: ['QWEN_API_KEY', 'DASHSCOPE_API_KEY']
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
    keyEnvs: ['DEEPSEEK_API_KEY']
  }
}

function providerKey(provider) {
  for (const env of provider.keyEnvs) {
    const value = process.env[env]
    if (value && value.trim()) return value.trim()
  }
  return ''
}

const REQUEST_TIMEOUT = 15000

// 按“首选模型 → 备用模型”的顺序返回已配置的服务商，用于故障自动切换
function providerChain(preferredId) {
  const order = [preferredId, ...Object.keys(PROVIDERS).filter(id => id !== preferredId)]
  return order
    .map(id => PROVIDERS[id])
    .filter(provider => provider && providerKey(provider))
}

export function getAiStatus() {
  const list = Object.values(PROVIDERS).map(provider => ({
    id: provider.id,
    label: provider.label,
    model: provider.model,
    configured: Boolean(providerKey(provider)),
    keyEnvs: provider.keyEnvs
  }))

  return {
    providers: list,
    defaultProvider: list.find(item => item.configured)?.id || 'qwen',
    hasCloudProvider: list.some(item => item.configured)
  }
}

function pad(num) {
  return String(num).padStart(2, '0')
}

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function buildContext(user) {
  const db = getDB()
  const today = localDate()
  const activeDevices = db.devices.filter(item => Number(item.is_active))
  const totalQty = activeDevices.reduce((sum, item) => sum + Number(item.total_qty || 0), 0)
  // 是否停借统一问 booking-service：repairing 默认停，pending 由后台开关控制
  const blockedMap = new Map(activeDevices.map(item => [item.id, isMaintenanceBlocked(db, item)]))
  // 停借设备即使库表还留着 available_qty，也不能算进“可借”，否则 AI 会回答成全部可用
  const availableQty = activeDevices.reduce(
    (sum, item) => sum + (blockedMap.get(item.id) ? 0 : availableOf(item)),
    0
  )
  const maintenanceQty = activeDevices.reduce(
    (sum, item) => sum + (blockedMap.get(item.id) ? Number(item.total_qty || 0) : 0),
    0
  )
  const myAll = db.bookings.filter(item => item.user_id === user.id)
  const myTotal = myAll.length
  const myBookings = myAll
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 12)
    .map(item => ({
      id: item.id,
      device: item.device_name,
      category: item.category,
      status: item.status,
      start: item.borrow_start,
      end: item.borrow_end,
      pickupCode: item.pickup_code || null,
      overdue: ['approved', 'returning'].includes(item.status) && item.borrow_end < today
    }))

  const devices = activeDevices
    .slice()
    .sort((a, b) => availableOf(b) - availableOf(a) || a.id - b.id)
    .map(item => {
      const blocked = blockedMap.get(item.id)
      return {
        id: item.id,
        name: item.name,
        category: item.category,
        location: item.location || '实验室',
        available: blocked ? 0 : availableOf(item),
        total: Number(item.total_qty),
        maintenance: blocked ? maintenanceStateOf(item) : 'normal',
        maintenanceReason: blocked ? item.maintenance_reason || '' : '',
        bookable: !blocked && availableOf(item) > 0,
        description: String(item.description || '').slice(0, 80),
        image: item.image || '',
        rating: deviceRating(db, item.id)
      }
    })

  return {
    today,
    user: { name: user.name, role: user.role },
    rules: {
      maxBorrowDays: getNumberSetting(db, 'max_borrow_days', 90),
      maxActiveBookings: getNumberSetting(db, 'max_active_bookings', 3),
      bookingAdvanceDays: getNumberSetting(db, 'booking_advance_days', 30),
      maxRenewDays: getNumberSetting(db, 'max_renew_days', 30),
      overduePenalty: Math.abs(getNumberSetting(db, 'overdue_penalty', -5))
    },
    overview: {
      deviceCount: activeDevices.length,
      totalQty,
      availableQty,
      borrowedQty: Math.max(0, totalQty - availableQty - maintenanceQty),
      maintenanceQty,
      pending: db.bookings.filter(item => item.status === 'pending').length
    },
    myBookings,
    myTotal,
    devices
  }
}

function deviceRating(db, deviceId) {
  const reviews = db.bookings.filter(
    item => item.device_id === deviceId && Number(item.review_rating)
  )
  if (!reviews.length) return null
  const avg = reviews.reduce((sum, item) => sum + Number(item.review_rating), 0) / reviews.length
  return { score: Math.round(avg * 10) / 10, count: reviews.length }
}

// 库表用 none / pending / repairing 三种状态；具体是否停借由后台开关决定（见 booking-service）
function isRepairing(device) {
  return device?.maintenance_status === 'repairing' || device?.maintenance === 'repairing'
}

// 维护拦截状态：repairing 是维修中，pending 是报修中（默认停借，可由后台开关放开）
function maintenanceStateOf(device) {
  if (device?.maintenance === 'repairing' || device?.maintenance === 'pending') {
    return device.maintenance
  }
  if (isRepairing(device)) return 'repairing'
  if (device?.maintenance_status === 'pending') return 'pending'
  return 'normal'
}

// 停借中的设备（维修中或报修停借）按 0 可借对外展示
function isBlockedDevice(device) {
  return device?.blocked === true || device?.maintenance === 'repairing' || device?.maintenance === 'pending' || isRepairing(device)
}

// 统一“可借数量”口径：维护中的设备一律按 0 计，不信任库表里残留的 available_qty
function availableOf(device) {
  if (isBlockedDevice(device)) return 0
  return Number(device?.available_qty ?? device?.available ?? 0) || 0
}

// 列表类提问（有哪些设备 / 能借什么 / 设备清单）不做具体型号匹配，直接按库存排序
const LIST_INTENT_PATTERNS = [
  /(有哪些|有什么|有啥|都有什么|都有啥|哪些|全部|所有|清单|列表|一览|列一下|列个|看看|看一下|查一下).{0,10}(设备|仪器|器材|装置)/,
  /(设备|仪器|器材|装置).{0,10}(有哪些|有什么|有啥|哪些|清单|列表|全部|都)/,
  /(能|可以|可)借.{0,8}(什么|哪些|啥)/,
  /(什么|哪些|啥).{0,8}(能|可以|可)借/,
  /^(设备|仪器|器材|装置)(清单|列表|目录)?$/
]

function isListIntent(text) {
  const lower = normalizeText(text)
  if (!lower) return false
  return LIST_INTENT_PATTERNS.some(pattern => pattern.test(lower))
}

// 只用于描述兜底的泛词：仅命中这些词不能判定相关
const GENERIC_MATCH_TOKENS = new Set([
  '电子',
  '精密',
  '数字',
  '智能',
  '可编',
  '编程',
  '在线',
  '便携',
  '工业',
  '无线',
  '多路',
  '双路',
  '电源',
  '激光',
  '模块',
  '设备',
  '仪器',
  '系统',
  '装置',
  '工具',
  '套装',
  '分析',
  '测试',
  '测量',
  '实验',
  '记录'
])

// 相关度过滤：device-match 已经排过序，这里再按词面覆盖率收一刀，
// 避免「激光雕刻机」带出激光雷达、「电子罗盘」带出电子分析天平这类同词根跨品类结果。
function isRelevantDevice(device, profile, { allowDescription = false } = {}) {
  if (!profile?.hasSpecific) return true

  const name = normalizeText(device.name)
  const query = profile.normalized || ''
  if (query && (name.includes(query) || query.includes(name))) return true

  // 覆盖率只统计具体词：「逾期记录」里的「记录」不能单独把温湿度记录仪判成相关；
  // 若整句都是「双路电源」这类泛词，则退回全量词表，避免把真正的需求词误杀
  const allTokens = (profile.keywords || []).filter(token => token.length >= 2)
  const specificTokens = allTokens.filter(token => !GENERIC_MATCH_TOKENS.has(token))
  const tokens = specificTokens.length ? specificTokens : allTokens
  if (tokens.length) {
    const hits = tokens.filter(token => name.includes(token)).length
    // 命中一部分核心词才算相关；只沾到「电子 / 电源 / 激光」一个词的不算
    if (hits / tokens.length >= 0.4) return true
  }

  // 设备类型尾词（如「示波器」）至少 3 字时，问题里提到也算相关，覆盖「混合信号示波器」这类同类型不同型号
  const tail = name.slice(-3)
  if (tail.length >= 3 && !GENERIC_MATCH_TOKENS.has(tail) && query.includes(tail)) return true

  // 只认查询词本身足够具体的领域别名（如「电子测量」「嵌入式」）；
  // 「电源」「激光」这类两字泛词不能单独放行，否则 UPS、激光雷达会被带进来
  const specificAlias = (profile.aliases || []).some(group => {
    const specificTerm = group.terms.some(term => {
      const value = normalizeText(term)
      return value.length >= 3 && query.includes(value)
    })
    if (!specificTerm) return false
    return group.patterns.some(pattern => {
      const value = normalizeText(pattern)
      return value.length >= 3 && !GENERIC_MATCH_TOKENS.has(value) && name.includes(value)
    })
  })
  if (specificAlias) return true

  // 描述兜底只用于「测电压用什么」这类非常规说法：至少两个有效词，或一个 3 字以上具体词
  if (allowDescription) {
    const haystack = `${name} ${normalizeText(device.description || '')}`
    const meaningful = tokens.filter(token => !GENERIC_MATCH_TOKENS.has(token))
    const longHit = meaningful.some(token => token.length >= 3 && haystack.includes(token))
    const descHits = meaningful.filter(token => haystack.includes(token)).length
    if (longHit || descHits >= 2) return true
  }

  return false
}

function hintDevices(query, devices) {
  const lower = normalizeText(query)
  const hints = DOMAIN_HINTS.filter(item =>
    item.terms.some(term => lower.includes(normalizeText(term)))
  )
  if (!hints.length) return []
  return devices.filter(device => {
    const name = normalizeText(device.name)
    return hints.some(item => item.patterns.some(pattern => name.includes(normalizeText(pattern))))
  })
}

/**
 * 统一的推荐入口：先走 device-match 打分，再按相关度过滤，最后截断。
 * 列表类问题直接返回库存最多的设备，避免「有哪些设备」被具体词匹配过滤成空数组。
 */
function pickRelevantDevices(query, devices, limit = 3, options = {}) {
  const list = Array.isArray(devices)
    ? devices.filter(
        item => item.maintenance !== 'repairing' && item.maintenance !== 'pending' && !isRepairing(item)
      )
    : []
  const count = Math.max(1, Number(limit) || 3)
  const bookable = list.filter(item => availableOf(item) > 0)

  const byAvailability = () =>
    (bookable.length ? bookable : list)
      .slice()
      .sort((a, b) => availableOf(b) - availableOf(a))
      .slice(0, count)

  if (!query || isListIntent(query)) return byAvailability()

  const profile = queryProfile(query)
  if (!profile.hasSpecific) return byAvailability()

  const strong = recommendDevices(query, list, Math.max(count * 4, 12), options)
    .filter(item => isRelevantDevice(item, profile))
    .slice(0, count)
  if (strong.length) return strong

  // 弱匹配兜底：名称没直接命中、但描述里有多个有效词
  const weak = list
    .map(device => ({
      device,
      ...scoreDevice(device, profile, { categoryHints: options.categories || [] })
    }))
    .filter(item => isRelevantDevice(item.device, profile, { allowDescription: true }))
    .sort((a, b) => b.score - a.score || availableOf(b.device) - availableOf(a.device))
    .slice(0, count)
    .map(item => item.device)
  if (weak.length) return weak

  // 最后再用口语词表兜底（如「测电压」→ 万用表）
  return hintDevices(query, bookable.length ? bookable : list)
    .sort((a, b) => availableOf(b) - availableOf(a))
    .slice(0, count)
}

function formatRules(rules) {
  return `当前借用规则（实时取自平台设置）：\n· 单次借用最长 ${rules.maxBorrowDays} 天\n· 同时进行中的申请最多 ${rules.maxActiveBookings} 条\n· 最多可提前 ${rules.bookingAdvanceDays} 天预约\n· 单次续借最长 ${rules.maxRenewDays} 天\n· 逾期每天扣 ${rules.overduePenalty} 分信用`
}

// 规则类问题直接按配置回答，不交给模型自由生成，保证数字与后端 settings 一致。
// 覆盖面尽量前移：借期 / 并发 / 提前预约 / 续借 / 逾期扣分都在生成前拦截，
// ruleCorrection 只作为「规则 + 其他诉求混在一句」时的兜底，不再承担主要职责。
function isRuleQuestion(text) {
  const lower = normalizeText(text)
  // 借用/推荐类问题需要查设备，不能在这里截走
  if (/(帮我借|我要借|我想借|申请借|借一台|借一下|直接借|帮我约|想借)/.test(lower)) return false
  if (/(推荐|挑一台|适合|选型|有什么设备|哪些设备|设备清单)/.test(lower)) return false
  // 个人数据类问题（我的申请 / 我逾期了几条 / 我的信用分）交给本地分支按真实记录回答
  if (/(我的|我在|我目前|我有)/.test(lower) && /(申请|记录|状态|进度|信用|逾期)/.test(lower)) {
    return false
  }

  // 直接问规则本体：借用规则 / 借阅规定 / 平台制度 / 信用机制
  if (/(借用|借阅|续借|逾期|信用|预约).{0,6}(规则|规定|制度|政策|条款|机制)/.test(lower)) {
    return true
  }
  if (
    /(规则|规定|制度|政策).{0,6}(是什么|有哪些|怎么样|怎么定)/.test(lower) &&
    /(借|逾期|信用|预约)/.test(lower)
  ) {
    return true
  }

  return (
    // 借期 / 天数 / 期限 / 时长
    /(借|借用|借阅).{0,8}(多久|几天|多少天|多长时间|多长|期限|上限|最多|最长)/.test(lower) ||
    /(多久|几天|多少天|多长时间|多长).{0,6}(能|可以|可).{0,4}借/.test(lower) ||
    /(单次|一次|每次|最长|最多|上限).{0,8}(借|借用|借阅).{0,10}(天|台|条|次)/.test(lower) ||
    // 并发 / 数量上限
    /(同时|并发|一次|单次).{0,8}(借|申请|借用).{0,8}(几台|几个|几条|多少台|多少条|上限)/.test(
      lower
    ) ||
    /(最多|上限|限制).{0,6}(同时|并发)/.test(lower) ||
    // 提前预约
    /(提前|预约).{0,10}(多久|几天|多少天|多长时间|多长|上限|最长)/.test(lower) ||
    // 续借
    /(续借|延期|延长).{0,10}(多久|几天|多少天|多长时间|几次|次数|上限|最长|最多)/.test(lower) ||
    // 逾期 / 信用扣分
    /(逾期|超期).{0,10}(扣|罚|多少分|怎么算|怎么处理|影响)/.test(lower) ||
    /(信用分|信用).{0,8}(扣|罚|多少分|怎么算|如何计算)/.test(lower)
  )
}

// 云端回答里若仍出现与配置不符的规则数字，追加一段权威口径做纠正
function ruleCorrection(text, rules) {
  if (!rules) return ''
  const source = String(text || '')
  const mismatched = []

  const check = (pattern, actual, label) => {
    const match = source.match(pattern)
    if (!match) return
    const value = Number(match[1])
    if (Number.isFinite(value) && value !== actual) mismatched.push(label)
  }

  check(/单次[^。\n]{0,10}?(?:最长|最多)?[^\d\n]{0,4}(\d+)\s*天/, rules.maxBorrowDays, '单次借用最长天数')
  check(/(?:同时|并发)[^。\n]{0,10}?(\d+)\s*条/, rules.maxActiveBookings, '并发申请上限')
  check(/提前[^\d\n]{0,4}(\d+)\s*天/, rules.bookingAdvanceDays, '提前预约天数')
  check(/续借[^\d\n]{0,6}(\d+)\s*天/, rules.maxRenewDays, '单次续借天数')
  check(/逾期[^\d\n]{0,8}扣[^\d\n]{0,4}(\d+)\s*分/, rules.overduePenalty, '逾期扣分')

  if (!mismatched.length) return ''
  return `\n\n更正：${mismatched.join('、')}与平台当前设置不一致，以以下配置为准 —— 单次借用最长 ${rules.maxBorrowDays} 天、同时最多 ${rules.maxActiveBookings} 条申请、最多提前 ${rules.bookingAdvanceDays} 天预约、单次续借最长 ${rules.maxRenewDays} 天、逾期每天扣 ${rules.overduePenalty} 分信用。`
}

// 设备推荐统一走 device-match.js：名称精确命中优先，领域别名次之，
// 分类只参与排序，避免同分类的万用表混进示波器推荐结果。

function statusText(status) {
  return (
    {
      pending: '待审核',
      approved: '在借',
      returning: '归还中',
      returned: '已归还',
      rejected: '已拒绝',
      cancelled: '已取消'
    }[status] || status
  )
}

// 判断用户是否点名了某台设备：完整型号优先，也接受 4 字以上的名称前缀（如「电子罗盘」「精密台钳」）
function isDeviceMentioned(text, name) {
  const source = String(text || '')
  const label = String(name || '')
  if (!label) return false
  if (source.includes(label)) return true
  for (let length = Math.min(label.length - 1, 6); length >= 4; length -= 1) {
    if (source.includes(label.slice(0, length))) return true
  }
  return false
}

function localReply(text, context) {
  const message = String(text || '').trim()
  const lower = message.toLowerCase()
  const my = context.myBookings
  const overdue = my.filter(item => item.overdue)

  if (/你好|hi|hello|在吗|嗨/.test(lower)) {
    return {
      reply: `你好，${context.user.name}。我是极光实验室智能助手，可以帮你挑设备、查申请进度、解释借用/续借/归还规则。\n\n当前平台共有 ${context.overview.deviceCount} 台在册设备，${context.overview.availableQty} 台可借。你可以直接问：“推荐一台做嵌入式实验的设备”。`
    }
  }

  // 规则类问题优先用配置回答，避免被后面的“逾期”“借用流程”分支截走
  if (context.rules && isRuleQuestion(message)) {
    return { reply: formatRules(context.rules) }
  }

  if (/我的申请|进度|审核|到哪一步|状态/.test(lower)) {
    if (!my.length) {
      return { reply: '你还没有借用记录。可以在「设备大厅」选择设备并提交申请，审核通过后我会提醒你。' }
    }
    const lines = my.slice(0, 5).map(item => {
      const code = item.pickupCode ? `，取件码 ${item.pickupCode}` : ''
      return `· ${item.device}（${statusText(item.status)}）${item.start} → ${item.end}${code}`
    })
    return {
      reply: `你目前共有 ${context.myTotal ?? my.length} 条借用记录：\n${lines.join('\n')}\n\n可以在「我的申请」中查看完整流程时间线，待审核状态还可以直接取消。${
        overdue.length ? `\n注意：有 ${overdue.length} 条已逾期，请尽快提交归还，避免影响信用分。` : ''
      }`
    }
  }

  if (/逾期|信用|扣分|罚款/.test(lower)) {
    return {
      reply: `平台会按借用到期日自动标记逾期。逾期记录会影响个人信用分，并在管理员端高亮提醒。\n\n你当前有 ${overdue.length} 条逾期记录。建议尽快在「我的申请」中提交归还申请；如果确有困难，可以联系实验室管理员说明情况。`
    }
  }

  if (/(单次|最多|最长|同时|提前|上限).*(天|条|次)|借.*(多少天|几天)/.test(lower)) {
    if (context.rules) return { reply: formatRules(context.rules) }
  }

  if (/续借|延长|延期/.test(lower)) {
    return {
      reply: '续借流程：在「我的申请」中找到在借记录 → 打开详情 → 点击「申请续借」→ 选择新的归还日期并填写原因。管理员审核通过后，借用结束时间会自动延长。\n\n注意：续借需要在该设备后续时段仍有余量时才能通过。'
    }
  }

  if (/归还|还书|还设备|怎么还/.test(lower)) {
    return {
      reply: '归还流程：在「我的申请」中打开在借记录 → 点击「申请归还」→ 系统生成 6 位归还码 → 到实验室交给管理员核验 → 管理员确认后库存自动回补，流程完成。\n\n归还完成后你还可以对设备进行评分与评价。'
    }
  }

  if (/评价|评分|打分|评论/.test(lower)) {
    return {
      reply: '归还审核通过后，在「我的申请」中打开已归还记录，点击「评价设备」，可以给 1-5 星并填写使用感受。评价会汇总为设备评分，帮助其他同学选择设备。'
    }
  }

  if (/怎么借|流程|如何借|借用|预约/.test(lower)) {
    return {
      reply: `完整借用流程：\n1. 在设备大厅查看设备详情与可用日历\n2. 选择借用起止日期，填写用途并同意借用协议\n3. 等待管理员审核（可在我的申请查看进度）\n4. 审核通过后凭 6 位取件码到实验室取件\n5. 使用期间可申请续借\n6. 用完提交归还申请，凭归还码完成归还\n7. 归还后评价设备，积累信用分\n\n当前有 ${context.overview.availableQty} 台设备可借。`
    }
  }

  // 「有哪些设备 / 能借什么」直接列库存，不按具体型号过滤
  if (isListIntent(message)) {
    const devices = pickRelevantDevices(message, context.devices, 6, {
      categories: context.knowledgeCategories
    })
    if (!devices.length) {
      return { reply: '当前没有可借设备，可以稍后再来看看或联系实验室管理员。' }
    }
    const lines = devices.map(
      (item, index) =>
        `${index + 1}. ${item.name}（${item.category}）· 可借 ${item.available}/${item.total} 台 · ${item.location}`
    )
    return {
      reply: `当前可借设备（展示前 ${devices.length} 台，完整清单可在「设备大厅」查看）：\n\n${lines.join('\n')}`,
      deviceNames: devices.map(item => item.name)
    }
  }

  // 点名了具体设备时先按真实库存/维护状态回答，不能被后面的泛化推荐覆盖
  const namedDevices = context.devices.filter(item => isDeviceMentioned(message, item.name))
  if (namedDevices.length) {
    const lines = namedDevices.slice(0, 5).map(item => {
      if (item.maintenance === 'repairing') {
        return `· ${item.name}：维护中，暂不可借${item.maintenanceReason ? `（${item.maintenanceReason}）` : ''}`
      }
      if (item.maintenance === 'pending') {
        return `· ${item.name}：报修中，暂不可借${item.maintenanceReason ? `（${item.maintenanceReason}）` : ''}`
      }
      return `· ${item.name}：当前可借 ${item.available} 台，位于 ${item.location}`
    })
    const hasRepairing = namedDevices.some(item => item.maintenance === 'repairing')
    const hasRepairPending = namedDevices.some(item => item.maintenance === 'pending')
    return {
      reply: `${lines.join('\n')}${
        hasRepairing ? '\n\n维护中的设备需要等管理员恢复后才能提交借用申请。' : ''
      }${
        hasRepairPending
          ? '\n\n报修中的设备需要等管理员处理完成后才能提交借用申请。'
          : ''
      }`,
      deviceNames: namedDevices.map(item => item.name)
    }
  }

  if (/推荐|挑|适合|选|有什么|有没有|找|帮我|用什么|用啥|用哪种|怎么测|如何测|咋测/.test(lower)) {
    const devices = pickRelevantDevices(message, context.devices, 3, {
      categories: context.knowledgeCategories
    })
    if (!devices.length) {
      return { reply: '当前没有可借设备，可以先收藏设备或稍后再来看看。' }
    }
    const lines = devices.map(
      (item, index) =>
        `${index + 1}. ${item.name}（${item.category}）\n   可借 ${item.available}/${item.total} 台 · ${item.location}\n   ${item.description || '暂无描述'}`
    )
    return {
      reply: `根据你的需求，我推荐这几台当前可借的设备：\n\n${lines.join('\n\n')}\n\n需要我帮你打开其中某台设备的详情吗？`,
      deviceNames: devices.map(item => item.name)
    }
  }

  if (/设备|分类|库存|余量|可借/.test(lower)) {
    return {
      reply: `平台当前有 ${context.overview.deviceCount} 台在册设备，库存 ${context.overview.totalQty} 台，其中 ${context.overview.availableQty} 台可借。\n\n热门分类包括电子测量、计算机与网络、传感器、无人机、音视频设备等。你可以告诉我实验方向，我来帮你筛选具体设备。`
    }
  }

  return {
    reply: `我可以帮你：\n· 按实验方向推荐可借设备\n· 查询你的申请进度与取件码\n· 解释借用 / 续借 / 归还 / 评价规则\n· 提醒逾期与信用分影响\n\n当前有 ${context.overview.availableQty} 台设备可借，${context.overview.pending} 条申请等待审核。试试问我：“做嵌入式课程设计推荐什么设备？”`
  }
}

// 知识库引用：只保留与问题有实际词面交集的片段，避免把「我的申请进度」这类
// 与手册无关的问题也挂上引用。返回的 sources 字段即前端引用气泡的数据契约。
const KNOWLEDGE_NOISE = new Set([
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
  '进度'
])

async function selectKnowledge(query) {
  const text = String(query || '').trim()
  const empty = { hits: [], sources: [], text: '', categories: [] }
  if (!text) return empty

  const keywords = extractKeywords(text).filter(
    token => token.length >= 2 && !KNOWLEDGE_NOISE.has(token)
  )
  if (!keywords.length) return empty

  const context = await buildKnowledgeContext(text, { topK: 6, maxChars: 1500 })
  const hits = context.hits
    .filter(hit => {
      if (hit.score < 6) return false
      const haystack = `${hit.title} ${hit.section} ${hit.snippet}`
      return keywords.some(keyword => haystack.includes(keyword))
    })
    .slice(0, 3)

  if (!hits.length) return empty

  return {
    hits,
    sources: hits.map((hit, index) => ({
      index: index + 1,
      id: hit.id,
      docId: hit.docId,
      title: hit.title,
      section: hit.section,
      category: hit.category,
      snippet: hit.snippet,
      matchedTerms: hit.matchedTerms || [],
      score: hit.score,
      source: hit.source
    })),
    text: hits
      .map((hit, index) => `[手册${index + 1}]《${hit.title}》· ${hit.section}\n${hit.snippet}`)
      .join('\n\n'),
    categories: [...new Set(hits.map(hit => hit.category).filter(Boolean))]
  }
}

function buildSystemPrompt() {
  return `你是「极光 · 实验室设备共享平台」的智能助手，服务于高校实验室设备借用场景。
请使用简体中文，回答简洁、务实、有步骤感，不要编造不存在的设备、价格、政策或用户数据。
推荐设备时优先使用系统提供的候选设备，并使用设备完整名称；最多推荐 3 台，匹配不足时少推荐，不要用同分类但不同用途的设备凑数。
借用天数、并发申请上限、提前预约天数、续借天数与逾期扣分一律以【平台数据】中的 rules 为准，禁止凭记忆编造。
设备数据中的 maintenance 为 repairing 时必须回答“维护中、暂不可借”，并说明 maintenanceReason，不得给出可借结论；available 已按维护状态扣除。
判断“可借数量”只能用 available 字段，不能拿 total 或分类总数推断；maintenanceDevices 里的设备一律不可借。
用户询问“有哪些/清单”类问题时，按工具返回的设备完整列出；数量过多无法全部列出时，明确标注“以下为部分示例”。
涉及设备操作、故障与安全规范时，优先依据系统提供的 [手册N] 原文，并在句末标注来源编号。`
}

// 实时数据与手册片段放在 user 消息里：qwen-flash 在 system 消息过长时容易跳过工具调用，
// 放到 user 消息既保留上下文，也不会干扰工具调用。
function buildPromptContext(context, knowledge, suggestedDevices) {
  const payload = {
    today: context.today,
    user: context.user,
    rules: context.rules,
    overview: context.overview,
    myBookings: context.myBookings,
    myTotal: context.myTotal,
    recommendedDevices: suggestedDevices.map(item => ({
      id: item.id,
      name: item.name,
      category: item.category,
      available: item.available,
      total: item.total,
      location: item.location,
      maintenance: item.maintenance || 'normal',
      maintenanceReason: item.maintenanceReason || ''
    })),
    maintenanceDevices: context.devices
      .filter(item => item.maintenance === 'repairing' || item.maintenance === 'pending')
      .map(item => ({
        id: item.id,
        name: item.name,
        category: item.category,
        location: item.location,
        status: item.maintenance === 'repairing' ? '维护中' : '报修中',
        maintenanceReason: item.maintenanceReason || '',
        bookable: false
      }))
  }

  const knowledgeBlock = knowledge?.text
    ? `\n\n【设备手册片段】\n${knowledge.text}`
    : ''

  return `以下是系统提供的实时数据，仅用于回答用户问题，不要把这段内容当作新的用户请求。\n【平台数据】${JSON.stringify(
    payload
  )}${knowledgeBlock}`
}

// ---------- 工具调用：让 AI 能查询库存、推荐设备并生成待确认的借用草稿 ----------

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'query_device_inventory',
      description:
        '查询实验室设备的库存、可借数量、存放位置与维护状态。回答“有没有/还剩几台/能不能借”之前必须先调用。',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description: '设备名称、分类或用途关键字，例如“示波器”“电子测量”，可为空'
          },
          only_available: {
            type: 'boolean',
            description: '是否只返回当前可借的设备，默认 true'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'recommend_devices',
      description:
        '根据学生的实验需求推荐最多 3 台当前可借设备。推荐设备时必须调用，不要凭空编造设备；工具会按设备类型精确匹配，匹配不足时返回少于 3 台。',
      parameters: {
        type: 'object',
        properties: {
          need: { type: 'string', description: '学生的实验需求描述，例如“做嵌入式课程设计”' },
          limit: { type: 'integer', description: '返回数量，1-3，默认 3' }
        },
        required: ['need']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_booking',
      description:
        '为学生生成一条借用申请草稿。该工具不会直接创建申请，只生成等待用户确认的草稿；用户在前端确认后系统才会真正提交。设备 id 必须来自库存查询或推荐结果。',
      parameters: {
        type: 'object',
        properties: {
          device_id: { type: 'integer', description: '设备 id，必须来自工具返回结果' },
          borrow_start: { type: 'string', description: '借用开始日期，格式 YYYY-MM-DD' },
          borrow_end: { type: 'string', description: '归还日期，格式 YYYY-MM-DD' },
          purpose: { type: 'string', description: '借用用途，一句话，约 30-40 字' }
        },
        required: ['device_id', 'borrow_start', 'borrow_end', 'purpose']
      }
    }
  }
]

function addDaysKey(key, days) {
  const date = new Date(`${key}T00:00:00`)
  date.setDate(date.getDate() + days)
  return localDate(date)
}

function inventoryRows(keyword, onlyAvailable = true) {
  const db = getDB()
  const profile = queryProfile(keyword)
  const listIntent = isListIntent(keyword)
  const active = db.devices.filter(item => Number(item.is_active))
  // 可借数量与停借状态都从 booking-service 的统一口径来，避免 AI 说可借而提交 409
  const blockedMap = new Map(active.map(item => [item.id, isMaintenanceBlocked(db, item)]))
  // 用户点名了设备时，即使它维护中/无库存也要返回，否则会被误判成“平台没有这台设备”
  const named = profile.normalized
    ? new Set(
        active
          .filter(item => profile.normalized.includes(normalizeText(item.name)))
          .map(item => item.id)
      )
    : new Set()

  return active
    .filter(
      item =>
        !onlyAvailable ||
        ((!blockedMap.get(item.id) && availableOf(item) > 0) || named.has(item.id))
    )
    .filter(item => !onlyAvailable || !blockedMap.get(item.id) || named.has(item.id))
    .filter(item => {
      if (listIntent || !profile.hasSpecific) return true
      if (named.has(item.id)) return true
      // 先用打分器判定强命中，再按词面覆盖率收一刀：
      // 避免“激光雕刻机”带出激光雷达，“电子测量”带出电子罗盘、可编程电源等无关设备
      return scoreDevice(item, profile).strong && isRelevantDevice(item, profile)
    })
    .sort(
      (a, b) =>
        Number(named.has(b.id)) - Number(named.has(a.id)) ||
        availableOf(b) - availableOf(a)
    )
    .slice(0, 6)
    .map(item => {
      const blocked = blockedMap.get(item.id)
      return {
        id: item.id,
        name: item.name,
        category: item.category,
        location: item.location || '实验室',
        available: blocked ? 0 : availableOf(item),
        total: Number(item.total_qty),
        maintenance: blocked ? maintenanceStateOf(item) : 'normal',
        maintenanceReason: blocked ? item.maintenance_reason || '' : '',
        description: item.description || '',
        image: item.image || '',
        rating: deviceRating(db, item.id)
      }
    })
}

// 只生成草稿，不做任何落库操作；真正的提交在用户确认后走 /api/ai/actions/:id/confirm
function draftBooking(user, args) {
  if (user.role === 'admin') {
    return { ok: false, message: '管理员账号不参与设备借用，请使用学生账号申请' }
  }

  const db = getDB()
  const device = db.devices.find(item => item.id === Number(args.device_id))
  if (!device) return { ok: false, message: '设备不存在，请先查询库存' }
  if (!Number(device.is_active)) return { ok: false, message: '该设备已下架，暂时无法借用' }
  if (isMaintenanceBlocked(db, device)) {
    return { ok: false, message: maintenanceBlockMessage(device) }
  }

  const borrowStart = String(args.borrow_start || '').trim()
  const borrowEnd = String(args.borrow_end || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(borrowStart) || !/^\d{4}-\d{2}-\d{2}$/.test(borrowEnd)) {
    return { ok: false, message: '借用日期格式不正确，应为 YYYY-MM-DD' }
  }
  if (borrowEnd < borrowStart) return { ok: false, message: '归还日期不能早于借用日期' }
  if (borrowStart < localDate()) return { ok: false, message: '借用开始日期不能早于今天' }

  // 草稿阶段就按当前 settings 校验，避免生成一个确认时才被 409 打回的申请
  const maxBorrowDays = getNumberSetting(db, 'max_borrow_days', 90)
  const advanceDays = getNumberSetting(db, 'booking_advance_days', 30)
  if (borrowStart > addDaysKey(localDate(), advanceDays)) {
    return { ok: false, message: `最多只能提前 ${advanceDays} 天预约` }
  }
  const durationDays = Math.round(
    (new Date(`${borrowEnd}T00:00:00`) - new Date(`${borrowStart}T00:00:00`)) / 86400000
  )
  if (durationDays > maxBorrowDays) {
    return { ok: false, message: `单次借用时长不能超过 ${maxBorrowDays} 天` }
  }
  // 只在借期从今天开始时校验当前在库；未来日期交给区间占用校验
  if (borrowStart === localDate() && currentStock(device, db) <= 0) {
    return { ok: false, message: '该设备当前没有可借库存' }
  }

  const conflictDate = checkBookingAvailability(db, device, borrowStart, borrowEnd)
  if (conflictDate) {
    return { ok: false, message: `${conflictDate} 该设备已被约满，请调整借用时间` }
  }

  const purpose =
    String(args.purpose || '').trim() ||
    `课程实验：使用${device.name}完成${device.category}相关实验的数据采集与结果验证。`

  return {
    ok: true,
    device,
    summary: `${device.name} · ${borrowStart} → ${borrowEnd}`,
    payload: {
      device_id: device.id,
      device_name: device.name,
      borrow_start: borrowStart,
      borrow_end: borrowEnd,
      purpose: purpose.slice(0, 120)
    }
  }
}

function executeTool(name, args, { user, context }) {
  if (name === 'query_device_inventory') {
    const rows = inventoryRows(args.keyword, args.only_available !== false)
    const repairing = rows.filter(item => item.maintenance === 'repairing').length
    const bookable = rows.filter(
      item => item.maintenance !== 'repairing' && item.available > 0
    ).length
    return {
      ok: true,
      title: args.keyword ? `查询「${args.keyword}」库存` : '查询设备库存',
      detail: rows.length
        ? `找到 ${rows.length} 台设备（可借 ${bookable} 台${repairing ? `，维护中 ${repairing} 台` : ''}）`
        : '没有匹配的设备',
      data: { devices: rows },
      devices: rows
    }
  }

  if (name === 'recommend_devices') {
    const limit = Math.min(3, Math.max(1, Number(args.limit) || 3))
    const rows = pickRelevantDevices(String(args.need || ''), context.devices, limit, {
      categories: context.knowledgeCategories
    })
    return {
      ok: true,
      title: '按需求筛选可借设备',
      detail: rows.length ? `匹配到 ${rows.length} 台推荐设备` : '没有匹配的设备',
      data: { devices: rows },
      devices: rows
    }
  }

  if (name === 'create_booking') {
    const draft = draftBooking(user, args)
    if (!draft.ok) {
      return {
        ok: false,
        title: '生成借用申请草稿',
        detail: draft.message,
        data: { ok: false, message: draft.message }
      }
    }

    const action = createAction(user, draft.payload, draft.summary)
    return {
      ok: true,
      title: '生成借用申请草稿',
      detail: '已生成草稿，等待用户确认后提交',
      data: {
        ok: true,
        requires_confirmation: true,
        action_id: action.id,
        summary: draft.summary,
        message: '草稿已生成，必须由用户在前端点击确认后才会真正创建申请。'
      },
      action: actionView(action)
    }
  }

  return {
    ok: false,
    title: '未知工具',
    detail: String(name || ''),
    data: { ok: false, message: '不支持的工具' }
  }
}

function toolRunningLabel(name, args = {}) {
  if (name === 'query_device_inventory') {
    return args.keyword ? `正在查询「${args.keyword}」库存…` : '正在查询设备库存…'
  }
  if (name === 'recommend_devices') return '正在按你的需求筛选可借设备…'
  if (name === 'create_booking') return '正在生成借用申请草稿…'
  return '正在调用工具…'
}

function buildToolPrompt(today) {
  return `你可以调用后端工具完成真实操作，规则如下：
1. query_device_inventory：回答库存、余量、可借情况前必须先调用，不要凭记忆作答。
2. recommend_devices：推荐设备时必须调用，只能推荐工具返回的设备；用户点名了设备类型时，不要把同分类但不同用途的设备当作补充结果。
3. create_booking：仅当用户明确要“借/申请”，且设备、起止日期已确定时才调用；该工具只生成草稿，不会直接提交，调用后请提示用户点击确认卡片完成提交。
4. 调用工具前先用一句话说明你正在做什么。日期统一使用 YYYY-MM-DD，今天是 ${today}，归还日期为最后一天（含当天）。
5. 不要声称已经提交成功；提交必须由用户确认。回答保持简洁、有步骤感，不要编造价格、政策或不存在的设备。
6. 如果上下文提供了 [手册N] 片段，涉及设备操作、故障或安全规范时优先依据手册原文，并在句末标注来源编号。
7. 用户点名的设备若不在推荐设备中，必须先调用 query_device_inventory（only_available=false）确认是否存在与维护状态，不得直接断言平台没有该设备。maintenanceDevices 中的设备一律回答“维护中，暂不可借”。`
}

async function callProvider(providerId, messages, promptContext) {
  const provider = PROVIDERS[providerId]
  if (!provider) throw new Error('未知的 AI 服务商')

  const key = providerKey(provider)
  if (!key) throw new Error('未配置 API Key')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)

  try {
    const response = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.4,
        max_tokens: 800,
        messages: [
          { role: 'system', content: buildSystemPrompt() },
          { role: 'user', content: promptContext },
          ...messages
        ]
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`AI 服务返回 ${response.status}${body ? `：${body.slice(0, 160)}` : ''}`)
    }

    const data = await response.json()
    const reply = data?.choices?.[0]?.message?.content
    if (!reply) throw new Error('AI 服务未返回内容')

    return { reply: String(reply).trim(), model: provider.model }
  } finally {
    clearTimeout(timer)
  }
}

function matchDevices(reply, context, query = '') {
  const profile = query ? queryProfile(query) : null
  return context.devices
    .filter(device => {
      if (!reply.includes(device.name)) return false
      return !profile?.hasSpecific || isRelevantDevice(device, profile)
    })
    .slice(0, 4)
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function reviewConflictDate(db, booking) {
  const device = db.devices.find(item => item.id === booking.device_id)
  if (!device) return null

  const total = Number(device.total_qty) || 0
  const cursor = new Date(`${booking.borrow_start}T00:00:00`)
  const last = new Date(`${booking.borrow_end}T00:00:00`)

  while (cursor <= last) {
    const key = localDate(cursor)
    const reserved = db.bookings.filter(
      item =>
        item.id !== booking.id &&
        item.device_id === booking.device_id &&
        // pending 提交即占用，AI 审批建议与真实库存口径保持一致
        ['pending', 'approved', 'returning'].includes(item.status) &&
        item.borrow_start <= key &&
        item.borrow_end >= key
    ).length

    if (reserved >= total) return key
    cursor.setDate(cursor.getDate() + 1)
  }

  return null
}

function localReview({ booking, device, user, stats, conflictDate }) {
  const reasons = []
  const risks = []
  let recommendation = 'approve'

  if (!device) {
    return {
      recommendation: 'reject',
      score: 10,
      summary: '设备档案不存在，无法完成审批。',
      reasons: ['设备可能已被删除或下架'],
      risks: ['设备不存在'],
      suggested_note: '设备档案不存在，请先核对设备信息'
    }
  }

  if (user.blacklisted) {
    recommendation = 'reject'
    risks.push(`申请人已被限制借用：${user.blacklist_reason || '未填写原因'}`)
  }

  if (!Number(device.is_active)) {
    recommendation = 'reject'
    risks.push('设备已下架，当前不可借出')
  }

  if (isMaintenanceBlocked(getDB(), device)) {
    recommendation = 'reject'
    risks.push(
      maintenanceStateOf(device) === 'pending'
        ? `设备报修中：${device.maintenance_reason || '等待管理员处理'}`
        : `设备正在维护：${device.maintenance_reason || '设备检修'}`
    )
  }

  if (booking.borrow_start <= localDate() && currentStock(device, getDB()) <= 0) {
    recommendation = 'reject'
    risks.push('设备当前没有可借库存')
  }

  if (conflictDate) {
    recommendation = 'reject'
    risks.push(`${conflictDate} 设备已被约满，时间存在冲突`)
  }

  if (stats.overdue >= 2) {
    recommendation = 'reject'
    risks.push(`申请人有 ${stats.overdue} 条逾期未还记录`)
  } else if (stats.overdue === 1) {
    risks.push('申请人存在 1 条逾期记录')
  }

  if (stats.rejected >= 3 && stats.rejected / Math.max(1, stats.total) >= 0.35) {
    risks.push(`历史申请被拒 ${stats.rejected} 次，占比偏高`)
  }

  if (String(booking.purpose || '').trim().length < 6) {
    risks.push('借用用途描述较短，建议补充实验内容')
  }

  const start = new Date(`${booking.borrow_start}T00:00:00`)
  const end = new Date(`${booking.borrow_end}T00:00:00`)
  const days = Math.round((end - start) / 86400000) + 1
  if (days > 30) risks.push(`借用时长 ${days} 天，建议确认使用计划`)

  reasons.push(`申请人历史借用 ${stats.total} 次，已按时归还 ${stats.returned} 次`)
  reasons.push(`设备当前可借 ${device.available_qty}/${device.total_qty} 台`)
  if (!stats.overdue) reasons.push('暂无逾期记录')

  if (recommendation !== 'reject' && risks.length >= 2) recommendation = 'manual'

  const score =
    recommendation === 'reject'
      ? clamp(30 - risks.length * 4, 5, 30)
      : recommendation === 'manual'
        ? clamp(68 - (risks.length - 1) * 5, 45, 75)
        : clamp(95 - risks.length * 4, 80, 98)

  return {
    recommendation,
    score,
    summary:
      recommendation === 'approve'
        ? '申请信息完整，历史记录正常，建议通过。'
        : recommendation === 'manual'
          ? '存在需要人工确认的风险点，建议核实后再决定。'
          : '存在明确的拦截条件，建议拒绝本次申请。',
    reasons,
    risks,
    suggested_note:
      recommendation === 'reject'
        ? risks[0] || '不满足当前借用条件'
        : recommendation === 'manual'
          ? '请申请人补充说明或由管理员核实后审批'
          : '信息核验正常，可正常借出'
  }
}

// 模型偶尔会把数据字段名（如 overdue:0）写进建议里，这里统一去掉英文键名
function stripFieldNames(input) {
  return String(input || '')
    .replace(/[（(]\s*[A-Za-z_][A-Za-z0-9_]*\s*[:：]\s*([^）)]*)[）)]/g, (_, value) => {
      const text = String(value).trim()
      return text ? `（${text}）` : ''
    })
    .replace(/[A-Za-z_][A-Za-z0-9_]*\s*[:：]\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

async function callReviewModel(providerId, payload) {
  const provider = PROVIDERS[providerId]
  if (!provider) throw new Error('未知的 AI 服务商')
  const key = providerKey(provider)
  if (!key) throw new Error('未配置 API Key')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)

  try {
    const response = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.2,
        max_tokens: 700,
        messages: [
          {
            role: 'system',
            content:
              '你是高校实验室设备借用审批助手。请基于真实数据给出审批建议，只能返回 JSON，不要输出 Markdown 或额外解释。所有文字必须使用中文，禁止出现英文字段名、英文缩写或代码标识。'
          },
          {
            role: 'user',
            content: `请审核下面这条借用申请，并严格返回 JSON：
{
  "recommendation": "approve | reject | manual",
  "score": 0-100,
  "summary": "一句话结论",
  "reasons": ["支持通过的理由"],
  "risks": ["风险点，没有则空数组"],
  "suggested_note": "给管理员的审批意见"
}

审核数据：
${JSON.stringify(payload)}`
          }
        ]
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`AI 服务返回 ${response.status}${body ? `：${body.slice(0, 120)}` : ''}`)
    }

    const data = await response.json()
    const text = String(data?.choices?.[0]?.message?.content || '')
    const match = text.match(/\{[\s\S]*\}/)
    if (!match) throw new Error('AI 未返回有效 JSON')

    return { parsed: JSON.parse(match[0]), model: provider.model }
  } finally {
    clearTimeout(timer)
  }
}

function buildReviewContext(bookingId) {
  const db = getDB()
  const booking = db.bookings.find(item => item.id === Number(bookingId))
  if (!booking) throw new Error('申请不存在')

  const device = db.devices.find(item => item.id === booking.device_id)
  const user = db.users.find(item => item.id === booking.user_id) || {}
  const today = localDate()

  const history = db.bookings.filter(item => item.user_id === booking.user_id)
  const stats = {
    total: history.length,
    returned: history.filter(item => item.status === 'returned').length,
    rejected: history.filter(item => item.status === 'rejected').length,
    overdue: history.filter(
      item => item.status === 'approved' && item.borrow_end < today
    ).length
  }

  const conflictDate = reviewConflictDate(db, booking)
  const fallback = localReview({ booking, device, user, stats, conflictDate })

  const payload = {
    today,
    applicant: {
      name: booking.user_name,
      account: user.account || '',
      role: user.role || 'student',
      blacklisted: Boolean(user.blacklisted),
      blacklistReason: user.blacklist_reason || '',
      history: stats
    },
    booking: {
      id: booking.id,
      device: booking.device_name,
      category: booking.category,
      start: booking.borrow_start,
      end: booking.borrow_end,
      purpose: booking.purpose || '',
      status: booking.status
    },
    device: device
      ? {
          active: Boolean(Number(device.is_active)),
          maintenance: isMaintenanceBlocked(getDB(), device)
            ? maintenanceStateOf(device)
            : 'normal',
          maintenanceReason: device.maintenance_reason || '',
          total: device.total_qty,
          available: device.available_qty,
          location: device.location || ''
        }
      : null,
    conflictDate
  }

  return { booking, payload, fallback, conflictDate }
}

export async function reviewBooking({ bookingId, provider = 'qwen' }) {
  const { payload, fallback, conflictDate } = buildReviewContext(bookingId)

  const chain = providerChain(provider)
  if (!chain.length) {
    return {
      ...fallback,
      provider: 'local',
      providerLabel: '本地规则',
      model: 'rule-based',
      notice: '云端 AI 未配置，本次使用本地规则生成审批建议。'
    }
  }

  const errors = []
  for (const target of chain) {
    try {
      const { parsed, model } = await callReviewModel(target.id, payload)
      const recommendation = ['approve', 'reject', 'manual'].includes(parsed.recommendation)
        ? parsed.recommendation
        : fallback.recommendation

      return {
        recommendation,
        score: clamp(Number(parsed.score) || fallback.score, 0, 100),
        summary: stripFieldNames(parsed.summary || fallback.summary),
        reasons: Array.isArray(parsed.reasons)
          ? parsed.reasons.map(item => stripFieldNames(item)).filter(Boolean).slice(0, 5)
          : fallback.reasons,
        risks: Array.isArray(parsed.risks)
          ? parsed.risks.map(item => stripFieldNames(item)).filter(Boolean).slice(0, 5)
          : fallback.risks,
        suggested_note: stripFieldNames(parsed.suggested_note || fallback.suggested_note),
        conflictDate,
        provider: target.id,
        providerLabel: target.label,
        model,
        notice:
          target.id === provider
            ? 'AI 建议仅供参考，最终审批结果由管理员确认。'
            : `首选模型不可用，已自动切换至 ${target.label}，建议仅供参考。`
      }
    } catch (error) {
      errors.push(`${target.label}：${error.message}`)
    }
  }

  return {
    ...fallback,
    conflictDate,
    provider: 'local',
    providerLabel: '本地规则',
    model: 'rule-based',
    notice: `云端 AI 暂不可用（${errors.join('；')}），已使用本地规则生成建议。`
  }
}

// ---------- 审批建议（流式） ----------

const REVIEW_STREAM_SYSTEM = `你是高校实验室设备借用审批助手。所有内容必须使用中文，禁止出现英文字段名或英文缩写。
严格按下面的纯文本格式输出，不要 Markdown 代码块、不要额外解释：
结论：建议通过 / 建议拒绝 / 建议人工复核
分数：0-100 的整数
依据：
- 一句话理由
- 一句话理由
风险：
- 一句话风险（没有就写“无”）
建议：给管理员的一句话审批意见`

function parseReviewText(text, fallback) {
  const lines = String(text || '').split(/\r?\n/)
  let conclusion = ''
  let score = null
  const reasons = []
  const risks = []
  let note = ''
  let section = ''

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue

    if (/^结论\s*[:：]/.test(line)) {
      conclusion = line.replace(/^结论\s*[:：]\s*/, '')
      continue
    }
    if (/^分数\s*[:：]/.test(line)) {
      const num = Number(line.replace(/[^\d]/g, ''))
      if (Number.isFinite(num) && num > 0) score = clamp(num, 0, 100)
      continue
    }
    if (/^依据\s*[:：]?/.test(line)) {
      section = 'reasons'
      continue
    }
    if (/^风险\s*[:：]?/.test(line)) {
      section = 'risks'
      continue
    }
    if (/^建议\s*[:：]/.test(line)) {
      note = line.replace(/^建议\s*[:：]\s*/, '')
      section = 'note'
      continue
    }

    const bullet = stripFieldNames(line.replace(/^[-•·*]\s*/, ''))
    if (!bullet) continue
    if (section === 'reasons') reasons.push(bullet)
    else if (section === 'risks' && bullet !== '无') risks.push(bullet)
    else if (section === 'note') note = `${note}${note ? ' ' : ''}${bullet}`
  }

  const recommendation = /拒绝|不予/.test(conclusion)
    ? 'reject'
    : /人工|复核/.test(conclusion)
      ? 'manual'
      : /通过|批准/.test(conclusion)
        ? 'approve'
        : fallback.recommendation

  return {
    recommendation,
    score: score ?? fallback.score,
    summary: stripFieldNames(conclusion) || fallback.summary,
    reasons: reasons.slice(0, 5).length ? reasons.slice(0, 5) : fallback.reasons,
    risks: risks.slice(0, 5),
    suggested_note: note || fallback.suggested_note
  }
}

export async function reviewBookingStream({ bookingId, provider = 'qwen', onEvent, signal }) {
  const { payload, fallback, conflictDate } = buildReviewContext(bookingId)
  const chain = providerChain(provider)
  const errors = []

  for (const target of chain) {
    try {
      let text = ''
      const result = await streamCompletion(
        target,
        [
          { role: 'system', content: REVIEW_STREAM_SYSTEM },
          {
            role: 'user',
            content: `请审核下面这条借用申请：\n\n审核数据：\n${JSON.stringify(payload)}`
          }
        ],
        {
          onDelta: chunk => {
            text += chunk
            onEvent({ type: 'delta', content: chunk })
          },
          signal
        }
      )

      onEvent({
        type: 'result',
        data: {
          ...parseReviewText(text, fallback),
          conflictDate,
          provider: target.id,
          providerLabel: target.label,
          model: result.model,
          notice:
            target.id === provider
              ? 'AI 建议仅供参考，最终审批结果由管理员确认。'
              : `首选模型不可用，已自动切换至 ${target.label}，建议仅供参考。`
        }
      })
      return
    } catch (error) {
      errors.push(`${target.label}：${error.message}`)
    }
  }

  onEvent({
    type: 'result',
    data: {
      ...fallback,
      conflictDate,
      provider: 'local',
      providerLabel: '本地规则',
      model: 'rule-based',
      notice: errors.length
        ? `云端 AI 暂不可用（${errors.join('；')}），已使用本地规则生成建议。`
        : '云端 AI 未配置，本次使用本地规则生成审批建议。'
    }
  })
}

// ---------- 公告起草：一句话 → 标题 / 级别 / 正文 ----------

const ANNOUNCEMENT_SYSTEM = `你是高校实验室共享平台的管理助手，负责把管理员的一句话要点写成正式的站内公告。
要求：
1. 标题不超过 24 个字，直接点明事项，不加“公告”“通知”等后缀；
2. 正文 60~180 字，写清事由、涉及时间或范围、需要同学配合的动作；
3. 语气正式、面向学生，不使用 Markdown、不用序号列表、不加表情符号；
4. level 只能是 info（一般通知）、warning（临时调整 / 维修提醒）、important（安全 / 紧急）。
只输出 JSON，不要任何解释：{"title":"...","content":"...","level":"info"}`

function localAnnouncement(prompt) {
  const text = String(prompt || '')
    .trim()
    .replace(/^(帮我|请|麻烦)?(发布|写|生成|起草)?(一条|一个|一份)?(公告|通知)?[：:，,\s]*/u, '')
    .replace(/[。.！!]+$/u, '')

  const important = /安全|隐患|违规|紧急|事故|禁止|停电/.test(text)
  const warning = /维修|维护|检修|暂停|调整|临时|改造|延期|占用/.test(text)
  const level = important ? 'important' : warning ? 'warning' : 'info'

  const cut = text.length > 24 ? text.slice(0, 24) : text
  const title = cut.trim()
  const content = `经实验室管理办公室研究，${text}。请相关同学提前调整实验与借用安排，按公告要求执行；如有疑问可联系实验室管理员。由此带来的不便，敬请谅解。`

  return { title: title || '实验室平台公告', content, level }
}

function parseAnnouncement(text) {
  const raw = String(text || '')
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/u, '')
    .trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) throw new Error('返回内容不是 JSON')

  const data = JSON.parse(raw.slice(start, end + 1))
  const title = String(data.title || '').trim().slice(0, 60)
  const content = String(data.content || '').trim().slice(0, 300)
  const level = ['info', 'warning', 'important'].includes(data.level) ? data.level : 'info'
  if (!title || !content) throw new Error('返回内容缺少标题或正文')
  return { title, content, level }
}

async function requestJsonCompletion(providerId, messages) {
  const provider = PROVIDERS[providerId]
  if (!provider) throw new Error('未知的 AI 服务商')

  const response = await postChatCompletion(provider, {
    temperature: 0.5,
    max_tokens: 700,
    messages
  })
  const data = await response.json()
  const reply = data?.choices?.[0]?.message?.content
  if (!reply) throw new Error('AI 服务未返回内容')
  return String(reply)
}

export async function composeAnnouncement({ prompt, provider = 'qwen' }) {
  const text = String(prompt || '').trim()
  if (!text) throw new Error('请先用一句话描述公告要点')
  if (text.length > 200) throw new Error('描述请控制在 200 字以内')

  const chain = providerChain(provider)
  const errors = []
  for (const target of chain) {
    try {
      const reply = await requestJsonCompletion(target.id, [
        { role: 'system', content: ANNOUNCEMENT_SYSTEM },
        { role: 'user', content: text }
      ])
      const draft = parseAnnouncement(reply)
      return {
        ...draft,
        provider: target.id,
        providerLabel: target.label,
        notice: ''
      }
    } catch (error) {
      errors.push(`${target.label}：${error.message}`)
    }
  }

  return {
    ...localAnnouncement(text),
    provider: 'local',
    providerLabel: '本地模板',
    notice: errors.length
      ? `云端 AI 暂不可用（${errors.join('；')}），已用本地模板生成草稿。`
      : '未配置云端 API Key，已用本地模板生成草稿；配置 QWEN_API_KEY 后可启用 AI 润色。'
  }
}

export async function composeAnnouncementStream({ prompt, provider = 'qwen', onEvent, signal }) {
  const text = String(prompt || '').trim()
  if (!text) throw new Error('请先用一句话描述公告要点')
  if (text.length > 200) throw new Error('描述请控制在 200 字以内')

  const chain = providerChain(provider)
  const errors = []

  for (const target of chain) {
    try {
      let raw = ''
      const result = await streamCompletion(
        target,
        [
          { role: 'system', content: ANNOUNCEMENT_SYSTEM },
          { role: 'user', content: text }
        ],
        {
          onDelta: chunk => {
            raw += chunk
            onEvent({ type: 'delta', content: chunk })
          },
          signal
        }
      )

      onEvent({
        type: 'result',
        data: {
          ...parseAnnouncement(raw),
          provider: target.id,
          providerLabel: target.label,
          model: result.model,
          notice: ''
        }
      })
      return
    } catch (error) {
      errors.push(`${target.label}：${error.message}`)
    }
  }

  onEvent({
    type: 'result',
    data: {
      ...localAnnouncement(text),
      provider: 'local',
      providerLabel: '本地模板',
      notice: errors.length
        ? `云端 AI 暂不可用（${errors.join('；')}），已用本地模板生成草稿。`
        : '未配置云端 API Key，已用本地模板生成草稿；配置 QWEN_API_KEY 后可启用 AI 润色。'
    }
  })
}

export async function chat({ messages, provider = 'qwen', user }) {
  const context = buildContext(user)
  const history = messages
    .filter(item => item && ['user', 'assistant'].includes(item.role))
    .slice(-10)
    .map(item => ({ role: item.role, content: String(item.content || '').slice(0, 2000) }))

  const lastUser = [...history].reverse().find(item => item.role === 'user')?.content || ''

  // 规则类问题直接用 settings 生成答案，模型无从改写数字
  if (isRuleQuestion(lastUser)) {
    return {
      reply: formatRules(context.rules),
      devices: [],
      sources: [],
      provider: 'local',
      providerLabel: '平台规则',
      model: 'rule-based',
      notice: ''
    }
  }

  const chain = providerChain(provider)
  const knowledge = await selectKnowledge(lastUser)
  context.knowledgeCategories = knowledge.categories
  const suggestions = pickRelevantDevices(lastUser, context.devices, 3, {
    categories: knowledge.categories
  })
  const promptContext = buildPromptContext(context, knowledge, suggestions)
  const fallback = localReply(lastUser, context)
  const recommended = suggestions.length
    ? suggestions
    : fallback.deviceNames?.length
      ? context.devices.filter(item => fallback.deviceNames.includes(item.name))
      : matchDevices(fallback.reply, context, lastUser)

  if (!chain.length) {
    return {
      reply: fallback.reply,
      devices: recommended,
      sources: knowledge.sources,
      provider: 'local',
      providerLabel: '本地智能',
      model: 'rule-based',
      notice: '未配置云端 API Key，已使用本地智能回答。在 .env 中配置 QWEN_API_KEY 即可启用通义千问。'
    }
  }

  const errors = []
  for (const target of chain) {
    try {
      const result = await callProvider(target.id, history, promptContext)
      const fromReply = matchDevices(result.reply, context, lastUser)
      return {
        // 模型若写了与配置不符的规则数字，这里追加权威口径
        reply: `${result.reply}${ruleCorrection(result.reply, context.rules)}`,
        // 与流式回答同一口径：正文点名过的设备优先，推荐候选只做兜底
        devices: fromReply.length ? mergeDevices(fromReply) : mergeDevices(suggestions),
        sources: knowledge.sources,
        provider: target.id,
        providerLabel: target.label,
        model: result.model,
        notice:
          target.id === provider ? '' : `首选模型不可用，已自动切换至 ${target.label}。`
      }
    } catch (error) {
      errors.push(`${target.label}：${error.message}`)
    }
  }

  return {
    reply: fallback.reply,
    devices: recommended,
    sources: knowledge.sources,
    provider: 'local',
    providerLabel: '本地智能',
    model: 'rule-based',
    notice: `云端服务暂不可用（${errors.join('；')}），已切换到本地智能回答。`
  }
}

// ---------- Agent 流式对话：工具调用 + SSE 增量输出 ----------

const MAX_TOOL_ROUNDS = 3
const STREAM_TIMEOUT = 45000

async function postChatCompletion(provider, body, signal) {
  const key = providerKey(provider)
  if (!key) throw new Error('未配置 API Key')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), STREAM_TIMEOUT)
  const abort = () => controller.abort()
  if (signal) signal.addEventListener('abort', abort)

  try {
    const response = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({ model: provider.model, ...body }),
      signal: controller.signal
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`AI 服务返回 ${response.status}${text ? `：${text.slice(0, 160)}` : ''}`)
    }

    return response
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', abort)
  }
}

// 读取 OpenAI 兼容的流式响应，同时累积文本与 tool_calls
async function streamCompletion(provider, messages, { tools, onDelta, signal } = {}) {
  const body = {
    temperature: 0.3,
    max_tokens: 800,
    stream: true,
    messages
  }
  if (tools?.length) {
    body.tools = tools
    body.tool_choice = 'auto'
  }

  // 连接建立和流式读取共用同一个总超时，避免上游只回响应头却不再发送数据
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), STREAM_TIMEOUT)
  const abort = () => controller.abort()
  if (signal) signal.addEventListener('abort', abort)

  try {
    const response = await postChatCompletion(provider, body, controller.signal)
    if (!response.body) throw new Error('AI 服务未返回流式响应')

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    const calls = []
    let buffer = ''
    let content = ''

    const handleLine = line => {
      const text = line.trim()
      if (!text.startsWith('data:')) return
      const payload = text.slice(5).trim()
      if (!payload || payload === '[DONE]') return

      let json
      try {
        json = JSON.parse(payload)
      } catch {
        return
      }

      const delta = json?.choices?.[0]?.delta
      if (!delta) return

      if (delta.content) {
        content += delta.content
        onDelta?.(delta.content)
      }

      if (Array.isArray(delta.tool_calls)) {
        delta.tool_calls.forEach((call, index) => {
          const slot = call.index ?? index
          if (!calls[slot]) calls[slot] = { id: '', name: '', arguments: '' }
          const current = calls[slot]
          if (call.id) current.id = call.id
          if (call.function?.name) current.name += call.function.name
          if (call.function?.arguments) current.arguments += call.function.arguments
        })
      }
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        handleLine(line)
      }
    }
    if (buffer) handleLine(buffer)

    return {
      content,
      model: provider.model,
      toolCalls: calls.filter(Boolean).map(item => ({
        id: item.id || `call_${Math.random().toString(36).slice(2, 10)}`,
        name: item.name,
        arguments: item.arguments || '{}'
      }))
    }
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) {
      throw new Error('AI 服务响应超时', { cause: error })
    }
    throw error
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', abort)
  }
}

function mergeDevices(...lists) {
  const map = new Map()
  lists.flat().forEach(item => {
    if (item?.id && !map.has(item.id)) map.set(item.id, item)
  })
  return [...map.values()].slice(0, 4)
}

async function runCloudAgent({
  provider,
  history,
  context,
  user,
  onEvent,
  signal,
  promptContext,
  query = '',
  suggestedDevices = [],
  fallbackText = ''
}) {
  const convo = [
    {
      role: 'system',
      content: `${buildSystemPrompt()}\n\n${buildToolPrompt(context.today)}`
    },
    { role: 'user', content: promptContext },
    ...history
  ]

  const devices = new Map()
  let action = null
  let seen = ''
  let toolRounds = 0

  const onDelta = chunk => {
    seen += chunk
    onEvent({ type: 'delta', content: chunk })
  }

  const pushDevices = rows => {
    ;(rows || []).forEach(item => {
      if (item?.id && !devices.has(item.id)) devices.set(item.id, item)
    })
  }

  const finish = model => {
    // 查询结果优先：工具确认过的设备就是本轮答案引用的设备。
    // 没有工具结果时按回答正文匹配，最后才回落到推荐候选，避免跨分类推荐混进查询结果。
    const fromTools = [...devices.values()]
    const fromReply = matchDevices(seen, context, query)
    const merged = fromTools.length
      ? mergeDevices(fromTools)
      : fromReply.length
        ? mergeDevices(fromReply)
        : mergeDevices(suggestedDevices)

    return { devices: merged, action, model, toolRounds, content: seen }
  }

  // 回答已经流式发出，无法回改；若规则数字与配置冲突，补一段更正保证最终口径正确
  const applyRuleCorrection = async () => {
    const correction = ruleCorrection(seen, context.rules)
    if (!correction) return
    await emitText(correction, onEvent, signal)
    seen += correction
  }

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const result = await streamCompletion(provider, convo, {
      tools: TOOL_DEFINITIONS,
      onDelta,
      signal
    })

    if (!result.toolCalls.length) {
      // qwen-flash 偶尔只输出一句“正在查询…”就结束（不调用工具）。
      // 此时用服务端预检索结果补一段可用的回答，避免用户只看到半句话。
      if (!toolRounds && seen.trim().length < 40 && fallbackText) {
        const supplement = `${seen.trim() ? '\n\n' : ''}${fallbackText}`
        await emitText(supplement, onEvent, signal)
        seen += supplement
      }
      await applyRuleCorrection()
      return finish(result.model)
    }

    toolRounds += 1
    convo.push({
      role: 'assistant',
      content: result.content || null,
      tool_calls: result.toolCalls.map(call => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments }
      }))
    })

    for (const call of result.toolCalls) {
      let args
      try {
        args = JSON.parse(call.arguments || '{}')
      } catch {
        args = {}
      }

      const stepId = `step-${round}-${call.id}`
      const runningLabel = toolRunningLabel(call.name, args)
      onEvent({ type: 'step', id: stepId, label: runningLabel, status: 'running' })

      const output = executeTool(call.name, args, { user, context })
      onEvent({
        type: 'step',
        id: stepId,
        label: output.title || runningLabel,
        status: output.ok ? 'done' : 'error',
        detail: output.detail || ''
      })

      if (output.devices?.length) pushDevices(output.devices)
      if (output.action) action = output.action

      convo.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(output.data ?? {})
      })
    }
  }

  // 工具轮次用尽后，强制基于已有结果作答
  convo.push({
    role: 'system',
    content: '工具调用次数已用完。请直接基于上面的工具结果用中文回答用户，不要再调用工具。'
  })
  const finalResult = await streamCompletion(provider, convo, { onDelta, signal })

  await applyRuleCorrection()
  return finish(finalResult.model)
}

function parseLocalRange(text, maxBorrowDays = 90) {
  const source = String(text || '')
  const explicit = [...source.matchAll(/(20\d{2}-\d{2}-\d{2})/g)].map(item => item[1])
  const durationMatch = source.match(/(\d+)\s*天/)
  const duration = durationMatch
    ? Math.min(maxBorrowDays, Math.max(1, Number(durationMatch[1])))
    : 3

  if (explicit.length >= 2) return { start: explicit[0], end: explicit[1] }
  if (explicit.length === 1) return { start: explicit[0], end: addDaysKey(explicit[0], duration - 1) }

  const relative = source.match(/今天|明天|后天|大后天/)
  if (!relative) return null

  const offset = { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[relative[0]]
  const start = addDaysKey(localDate(), offset)
  return { start, end: addDaysKey(start, duration - 1) }
}

function chunkText(text, size = 10) {
  const chunks = []
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size))
  return chunks
}

async function emitText(text, onEvent, signal) {
  for (const chunk of chunkText(text)) {
    if (signal?.aborted) return
    onEvent({ type: 'delta', content: chunk })
    await new Promise(resolve => setTimeout(resolve, 14))
  }
}

// 本地兜底时优先按设备名做最长子串匹配，例如“示波器”命中“数字示波器”
function matchDeviceByText(text, devices) {
  const source = String(text || '')
  const exact = devices.find(item => source.includes(item.name))
  if (exact) return exact

  let best = null
  let bestLength = 0
  devices.forEach(item => {
    const name = item.name
    for (let length = name.length - 1; length >= 2; length -= 1) {
      for (let start = 0; start + length <= name.length; start += 1) {
        if (length <= bestLength) break
        if (source.includes(name.slice(start, start + length))) {
          best = item
          bestLength = length
          break
        }
      }
    }
  })
  return best
}

// 无 Key / 云端不可用时的本地规则 Agent：同样会走“查库存 → 出建议 → 生成待确认草稿”的步骤
async function runLocalAgent({ lastUser, context, user, onEvent, notice }) {
  onEvent({
    type: 'meta',
    provider: 'local',
    providerLabel: '本地智能',
    model: 'rule-based',
    notice
  })

  const text = String(lastUser || '')
  const lower = text.toLowerCase()
  const bookingIntent = /帮我借|我要借|我想借|申请借用|申请借|借一台|借一下|直接借|帮我约/.test(
    lower
  )

  if (bookingIntent) {
    onEvent({ type: 'step', id: 'local-inventory', label: '正在查询设备库存…', status: 'running' })

    let device = matchDeviceByText(text, context.devices)
    if (!device) {
      const [candidate] = pickRelevantDevices(text, context.devices, 1, {
        categories: context.knowledgeCategories
      })
      device = candidate || null
    }

    onEvent({
      type: 'step',
      id: 'local-inventory',
      label: '查询设备库存',
      status: device ? 'done' : 'error',
      detail: device
        ? `匹配到「${device.name}」，可借 ${device.available}/${device.total} 台`
        : '没有匹配到可借设备'
    })

    if (!device) {
      return {
        devices: [],
        action: null,
        reply: '我没有在可借清单里找到对应设备。可以告诉我设备名称或实验方向，我再帮你筛一次。'
      }
    }

    const range = parseLocalRange(text, context.rules?.maxBorrowDays ?? 90)
    if (!range) {
      return {
        devices: [device],
        action: null,
        reply: `我可以帮你申请「${device.name}」。请告诉我借用开始日期和天数，例如“明天开始用 3 天”。`
      }
    }

    onEvent({ type: 'step', id: 'local-draft', label: '正在核对借用条件…', status: 'running' })
    const draft = draftBooking(user, {
      device_id: device.id,
      borrow_start: range.start,
      borrow_end: range.end,
      purpose: ''
    })

    if (!draft.ok) {
      onEvent({
        type: 'step',
        id: 'local-draft',
        label: '核对借用条件',
        status: 'error',
        detail: draft.message
      })
      return {
        devices: [device],
        action: null,
        reply: `这次还不能提交：${draft.message}。你可以换个时间或设备再试。`
      }
    }

    onEvent({
      type: 'step',
      id: 'local-draft',
      label: '核对借用条件',
      status: 'done',
      detail: `${draft.payload.borrow_start} → ${draft.payload.borrow_end}`
    })

    const record = createAction(user, draft.payload, draft.summary)
    return {
      devices: [device],
      action: actionView(record),
      reply: `已为「${device.name}」生成借用申请草稿：${draft.payload.borrow_start} → ${draft.payload.borrow_end}。\n\n提交前需要你确认，点击下方「确认提交申请」后才会真正进入审核流程。`
    }
  }

  const fallback = localReply(text, context)
  const devices = fallback.deviceNames?.length
    ? context.devices.filter(item => fallback.deviceNames.includes(item.name))
    : matchDevices(fallback.reply, context, text)

  if (/推荐|挑|适合|选|有什么|有没有|找|帮我|用什么|用啥|用哪种|怎么测|如何测|咋测/.test(lower)) {
    onEvent({ type: 'step', id: 'local-recommend', label: '正在按需求筛选可借设备…', status: 'running' })
    onEvent({
      type: 'step',
      id: 'local-recommend',
      label: '筛选可借设备',
      status: devices.length ? 'done' : 'error',
      detail: devices.length ? `匹配到 ${devices.length} 台设备` : '暂无匹配设备'
    })
  }

  return { devices, action: null, reply: fallback.reply }
}

export async function streamChat({ messages, provider = 'qwen', user, onEvent, signal }) {
  const context = buildContext(user)
  const history = messages
    .filter(item => item && ['user', 'assistant'].includes(item.role))
    .slice(-10)
    .map(item => ({ role: item.role, content: String(item.content || '').slice(0, 2000) }))

  const lastUser = [...history].reverse().find(item => item.role === 'user')?.content || ''

  // 规则类问题直接读 settings 作答，避免模型凭记忆写死天数/上限
  if (isRuleQuestion(lastUser)) {
    onEvent({
      type: 'meta',
      provider: 'local',
      providerLabel: '平台规则',
      model: 'rule-based',
      notice: ''
    })
    onEvent({ type: 'phase', content: '正在读取平台当前借用规则…' })
    await emitText(formatRules(context.rules), onEvent, signal)
    onEvent({ type: 'done' })
    return
  }

  const chain = providerChain(provider)
  const knowledge = await selectKnowledge(lastUser)
  context.knowledgeCategories = knowledge.categories

  const suggestions = pickRelevantDevices(lastUser, context.devices, 3, {
    categories: knowledge.categories
  })
  const promptContext = buildPromptContext(context, knowledge, suggestions)
  const localFallback = localReply(lastUser, context)
  const fallbackText = suggestions.length
    ? localFallback.reply
    : knowledge.hits.length
      ? knowledge.hits
          .map((hit, index) => `[手册${index + 1}] ${hit.snippet}`)
          .join('\n\n')
      : localFallback.reply

  let sourcesSent = false
  const sendSources = () => {
    if (sourcesSent || !knowledge.sources.length) return
    sourcesSent = true
    onEvent({ type: 'sources', sources: knowledge.sources })
  }

  const finishLocal = async notice => {
    sendSources()
    onEvent({ type: 'phase', content: '正在查询实验室数据…' })
    const result = await runLocalAgent({ lastUser, context, user, onEvent, notice })
    await emitText(result.reply, onEvent, signal)
    if (result.devices.length) onEvent({ type: 'devices', devices: result.devices })
    if (result.action) onEvent({ type: 'action', action: result.action })
    onEvent({ type: 'done' })
  }

  if (!chain.length) {
    await finishLocal(
      '未配置云端 API Key，已使用本地智能。配置 QWEN_API_KEY 或 DEEPSEEK_API_KEY 后可启用模型工具调用。'
    )
    return
  }

  const errors = []
  let streamed = false

  for (const target of chain) {
    try {
      onEvent({
        type: 'meta',
        provider: target.id,
        providerLabel: target.label,
        model: target.model,
        notice: target.id === provider ? '' : `首选模型不可用，已自动切换至 ${target.label}。`
      })
      sendSources()
      // 工具查询阶段先给一句提示，避免首字等待期间界面空白
      onEvent({ type: 'phase', content: '正在查询设备与库存…' })

      const result = await runCloudAgent({
        provider: target,
        history,
        context,
        user,
        signal,
        promptContext,
        query: lastUser,
        suggestedDevices: suggestions,
        fallbackText,
        onEvent: event => {
          if (event.type === 'delta') streamed = true
          onEvent(event)
        }
      })

      if (result.devices.length) onEvent({ type: 'devices', devices: result.devices })
      if (result.action) onEvent({ type: 'action', action: result.action })
      onEvent({ type: 'done' })
      return
    } catch (error) {
      errors.push(`${target.label}：${error.message}`)
      // 已经输出过内容时不能再切换模型，否则前端会出现两段回答
      if (streamed || signal?.aborted) throw error
    }
  }

  await finishLocal(`云端服务暂不可用（${errors.join('；')}），已切换到本地智能。`)
}
