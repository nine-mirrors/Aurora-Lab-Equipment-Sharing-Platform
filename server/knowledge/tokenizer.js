// 轻量中文检索分词：不引入第三方分词库，英文/数字按单词切分，中文按二元组切分，
// 再叠加设备手册领域的同义扩展，解决「盖子打不开」与「开盖 / 电子锁」这类口语化提问的召回问题。

const FULLWIDTH_REGEX = /[\uff01-\uff5e]/g
const TOKEN_REGEX = /[a-z0-9]+(?:[._-][a-z0-9]+)*|[\u3400-\u9fff]+/g

// 提问套话：只在查询侧剥离，避免影响文档正文的词频
const QUESTION_PATTERN =
  /(怎么办|怎么样|怎么回事|为什么|怎么弄|怎么|如何|请问|麻烦|帮我|帮忙|能不能|可不可以|可以吗|是否|一下|谢谢)/g

// 高频提问二元组，保留会稀释 BM25 权重
const QUESTION_BIGRAMS = new Set([
  '怎么',
  '么办',
  '什么',
  '为什',
  '如何',
  '请问',
  '一下',
  '可以',
  '需要',
  '应该',
  '这个',
  '那个',
  '我们',
  '你们',
  '能否',
  '是否',
  '怎样'
])

// 单字停用词：中文二元组里出现时保留（如「目的」「电压」），仅过滤独立成词的噪声
const SINGLE_STOPWORDS = new Set([
  '的',
  '了',
  '是',
  '在',
  '和',
  '与',
  '及',
  '或',
  '把',
  '被',
  '我',
  '你',
  '他',
  '它',
  '这',
  '那',
  '吗',
  '呢',
  '啊',
  '呀',
  '吧',
  '么',
  '就',
  '都',
  '也',
  '很',
  '还'
])

// 同义扩展词表：terms 命中任意一项时，把 expand 中的领域词以较低权重补进检索词
const SYNONYM_GROUPS = [
  {
    terms: ['离心机', '离心'],
    expand: ['转子', '配平', '离心管', '盖子', '开盖', '转速', '不平衡']
  },
  {
    terms: ['盖子', '顶盖', '门盖', '上盖'],
    expand: ['开盖', '电子锁', '锁定', '卡住']
  },
  {
    terms: ['打不开', '开不了', '卡住', '卡死', '锁死'],
    expand: ['开盖', '解锁', '电子锁', '锁定', '故障']
  },
  {
    terms: ['示波器', '波形'],
    expand: ['探头', '通道', '触发', '带宽', '校准', '垂直档位']
  },
  {
    terms: ['万用表', '电压', '电流', '电阻'],
    expand: ['量程', '表笔', '测量', '开尔文']
  },
  {
    terms: ['天平', '称量'],
    expand: ['校准', '砝码', '防风罩', '水平', '精度']
  },
  {
    terms: ['pcr', '扩增仪', '扩增'],
    expand: ['热盖', '程序', '孔板', '引物', '温度', '循环']
  },
  {
    terms: ['生物安全柜', '安全柜'],
    expand: ['气流', '紫外', '培训', '洁净', '风机']
  },
  {
    terms: ['移液器', '移液枪'],
    expand: ['量程', '枪头', '校准', '吸头']
  },
  {
    terms: ['无人机', '飞行', '航拍'],
    expand: ['报备', '空域', '桨叶', '电池', '遥控器', '返航']
  },
  {
    terms: ['3d打印', '3d 打印', '打印机', '增材'],
    expand: ['喷头', '堵头', '调平', '耗材', '热床', '挤出']
  },
  {
    terms: ['激光雕刻', '雕刻机'],
    expand: ['激光', '护目镜', '排烟', '陪同', '对焦']
  },
  {
    terms: ['激光器', '激光'],
    expand: ['护目镜', '光路', '功率', '安全', '反射']
  },
  {
    terms: ['马弗炉', '高温炉'],
    expand: ['高温', '坩埚', '降温', '烫伤', '炉门']
  },
  {
    terms: ['频谱仪', '频谱分析', '频谱'],
    expand: ['射频', '底噪', '校准', '衰减器', '端口']
  },
  {
    terms: ['矢网', '网络分析仪'],
    expand: ['校准', 'solt', '射频', '端口', '力矩']
  },
  {
    terms: ['逻辑分析仪', '总线'],
    expand: ['通道', '采样', '解码', 'i2c', 'spi', '阈值']
  },
  {
    terms: ['铣床', '数控'],
    expand: ['刀具', '主轴', '夹具', '切削', '急停']
  },
  {
    terms: ['相机', '摄像机', '拍摄', '单反'],
    expand: ['镜头', '电池', '存储卡', '三脚架', '对焦']
  },
  {
    terms: ['麦克风', '录音'],
    expand: ['无线', '电池', '底噪', '接收器', '防风']
  },
  {
    terms: ['显微镜', '物镜'],
    expand: ['物镜', '载物台', '光强', '调焦', '镜头']
  },
  {
    terms: ['试验机', '拉伸', '压缩'],
    expand: ['夹具', '载荷', '传感器', '试样', '断裂']
  },
  {
    terms: ['硬度计', '硬度'],
    expand: ['压头', '试块', '载荷', '读数']
  },
  {
    terms: ['热重', 'tga'],
    expand: ['坩埚', '升温', '天平', '氮气']
  },
  {
    terms: ['空气质量', '环境监测', '水质'],
    expand: ['校准', '传感器', '采样', '量程']
  },
  {
    terms: ['辐射', '放射性'],
    expand: ['剂量', '防护', '距离', '屏蔽', '报警']
  },
  {
    terms: ['ups', '不间断电源'],
    expand: ['电池', '旁路', '过载', '切换', '告警']
  },
  {
    terms: ['电源', '稳压电源', '直流电源'],
    expand: ['限流', '输出', '纹波', '接地', '过压']
  },
  {
    terms: ['交换机', '无线ap', '网络'],
    expand: ['端口', 'vlan', '吞吐', '链路', '配置']
  },
  {
    terms: ['服务器', '机架'],
    expand: ['上架', '散热', '机房', '电源', '网络']
  },
  {
    terms: ['树莓派', 'jetson', 'fpga', 'stm32', 'esp32', '开发板'],
    expand: ['烧录', '镜像', '串口', '供电', 'gpio']
  },
  {
    terms: ['激光雷达', 'lidar', 'slam'],
    expand: ['扫描', '点云', '建图', '转速', '标定']
  },
  {
    terms: ['工业相机', '视觉'],
    expand: ['曝光', '增益', '镜头', '触发', '网口']
  },
  {
    terms: ['can', '总线分析'],
    expand: ['报文', '终端电阻', '波特率', '抓包', '回放']
  },
  {
    terms: ['软件无线电', 'usrp', 'sdr'],
    expand: ['天线', '采样', '增益', '频段', 'gnuradio']
  },
  {
    terms: ['lora', '网关'],
    expand: ['频段', '节点', '覆盖', '天线', '配置']
  },
  {
    terms: ['扭矩', '扭力'],
    expand: ['峰值', '单位', '校准', '夹具']
  },
  {
    terms: ['移液', '吸头'],
    expand: ['量程', '枪头', '校准']
  }
]

export function normalizeText(text) {
  return String(text ?? '')
    .replace(FULLWIDTH_REGEX, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .toLowerCase()
}

// 查询侧归一化：剥离提问套话，让「离心机盖子打不开怎么办」退化为「离心机盖子打不开」
export function normalizeQuery(text) {
  return normalizeText(text).replace(QUESTION_PATTERN, ' ')
}

export function segment(text) {
  const tokens = []
  const source = normalizeText(text)
  TOKEN_REGEX.lastIndex = 0

  let match = TOKEN_REGEX.exec(source)
  while (match) {
    const piece = match[0]

    if (/^[a-z0-9]/.test(piece)) {
      if (piece.length >= 2 || /\d/.test(piece)) tokens.push(piece)
    } else if (piece.length === 1) {
      if (!SINGLE_STOPWORDS.has(piece)) tokens.push(piece)
    } else {
      for (let i = 0; i < piece.length - 1; i += 1) {
        const bigram = piece.slice(i, i + 2)
        if (!QUESTION_BIGRAMS.has(bigram)) tokens.push(bigram)
      }
      // 完整短语（如「离心机」「示波器」）本身也是高价值检索词
      if (piece.length >= 2 && piece.length <= 4) tokens.push(piece)
    }

    match = TOKEN_REGEX.exec(source)
  }

  return tokens
}

/**
 * 把文本转换成「词 -> 权重」映射：正文原词权重为 weight，
 * 同义扩展词按 weight * 0.45 计入，保证原词优先。
 */
export function buildTokenWeights(text, { weight = 1 } = {}) {
  const weights = new Map()

  const add = (term, value) => {
    if (!term) return
    const current = weights.get(term) || 0
    if (value > current) weights.set(term, value)
  }

  segment(text).forEach(token => add(token, weight))

  const normalized = normalizeText(text)
  SYNONYM_GROUPS.forEach(group => {
    if (!group.terms.some(term => normalized.includes(term))) return
    group.expand.forEach(term => {
      segment(term).forEach(token => add(token, weight * 0.45))
    })
  })

  return weights
}

// 查询中的原始关键词（不含扩展词），用于抽取原文片段
export function extractKeywords(text) {
  const keywords = new Set()
  segment(normalizeQuery(text)).forEach(token => {
    if (token.length >= 2) keywords.add(token)
  })
  return [...keywords]
}

// 查询中命中的领域别名，用于前端展示「命中了哪些词」
export function findAliasTerms(text) {
  const normalized = normalizeText(text)
  const found = new Set()
  SYNONYM_GROUPS.forEach(group => {
    group.terms.forEach(term => {
      if (term.length >= 2 && normalized.includes(term)) found.add(term)
    })
  })
  return [...found]
}
