<!-- 极光 AI 助手：悬浮球 + 抽屉式对话 -->
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useAiStore } from '@/stores/useAiStore'
import { useUserStore } from '@/stores/useUserStore'
import DeviceThumb from '@/components/common/DeviceThumb.vue'
import { getKnowledgeDocument } from '@/api/ai'
import { returnBooking } from '@/api/student/bookings'
import { useNotificationStore } from '@/stores/Notification'
import {
  dueItemKey,
  dueItems,
  dueThreshold,
  dismissAllDueItems,
  loadDueReminders as fetchDueReminders
} from './dueReminders'
import {
  ArrowRight,
  Close,
  CopyDocument,
  Document,
  Promotion,
  Refresh,
  RefreshRight,
  Setting,
  Warning
} from '@element-plus/icons-vue'

const ai = useAiStore()
const userStore = useUserStore()
const notifications = useNotificationStore()
const router = useRouter()

const draft = ref('')
const bodyRef = ref(null)
const showConfig = ref(false)
const expandedSources = ref({})
const sourceDialog = ref(false)
const sourceDoc = ref(null)
const sourceTarget = ref(null)
const sourceLoading = ref(false)
const showFullDoc = ref(false)

// ---------- 借用到期提醒（只挂在悬浮球上，收起时只留角标） ----------
const dueBubbleOpen = ref(false)
const dueSubmitting = ref(false)

function dueUserInfo() {
  return userStore.userInfo || {}
}

async function loadDueReminders() {
  dueBubbleOpen.value = false
  await fetchDueReminders(dueUserInfo(), userStore.token)
}

// 与通知中心共用同一份服务端状态：任一入口忽略，两处同时消失
async function dismissDue() {
  await dismissAllDueItems()
  dueBubbleOpen.value = false
}

// 「已归还」直接复用归还接口提交申请，不再跳转让用户二次操作；
// 已处于归还中（returning）的设备跳过，避免重复提交被后端判为状态非法。
async function submitDueReturn() {
  if (dueSubmitting.value) return

  const target = dueItems.value.find(item => item.booking_id && item.status === 'approved')
  if (!target) {
    ElMessage.info('这些设备都已提交归还申请，等待管理员核验')
    return
  }

  dueSubmitting.value = true
  try {
    await returnBooking(target.booking_id)
  } catch (error) {
    // 失败时不改动提醒状态，明确告诉用户是哪台设备、失败原因是什么
    ElMessage.error(
      `${target.device_name || '该设备'}归还申请提交失败：${
        error?.response?.data?.message || error?.message || '请稍后重试'
      }`
    )
    return
  } finally {
    dueSubmitting.value = false
  }

  ElMessage.success(`「${target.device_name}」归还申请已提交，等待管理员核验`)
  // 提醒列表与通知中心都从服务端重新拉取，避免本地伪造成“已归还”
  await loadDueReminders()
  await notifications.loadServer()
  // 若「我的申请」正开着，通知它立即重新拉取列表
  window.dispatchEvent(new CustomEvent('aurora:bookings-changed'))
}

const dueBubbleVisible = computed(
  () => dueBubbleOpen.value && dueItems.value.length > 0 && !ai.open
)

const dueBubbleStyle = computed(() => {
  if (!orbPos.value) return {}
  const width = Math.min(360, window.innerWidth - 24)
  const gap = 16
  const left = clamp(
    orbPos.value.x + ORB_SIZE / 2 - width / 2,
    12,
    Math.max(12, window.innerWidth - width - 12)
  )
  const above = orbPos.value.y > 260
  return {
    left: `${left}px`,
    top: above ? `${orbPos.value.y - gap}px` : `${orbPos.value.y + ORB_SIZE + gap}px`,
    width: `${width}px`,
    transform: above ? 'translateY(-100%)' : 'none'
  }
})

const quickPrompts = [
  '帮我借一台示波器，明天开始用 3 天',
  '推荐做嵌入式实验的设备',
  '我的申请到哪一步了？',
  '怎么续借设备？',
  '逾期会影响信用分吗？'
]

const lastAssistantId = computed(() => {
  const list = [...ai.messages].reverse()
  return list.find(item => item.role === 'assistant' && !item.error)?.id || ''
})

const streamingMessage = computed(() =>
  ai.messages.some(item => item.role === 'assistant' && item.streaming)
)

function actionStatusText(action) {
  return (
    {
      pending: '待确认',
      confirmed: '已提交',
      cancelled: '已取消',
      failed: '提交失败',
      expired: '已过期'
    }[action?.status] || action?.status || ''
  )
}

async function confirmAction(message) {
  await ai.confirmAction(message)
  await nextTick()
  scrollToBottom()
  if (message.action?.status === 'confirmed') {
    ElMessage.success('借用申请已提交，等待管理员审核')
  } else if (message.action?.status === 'failed') {
    ElMessage.error(message.action.error || '提交失败，请稍后重试')
  }
}

async function cancelAction(message) {
  await ai.cancelAction(message)
  await nextTick()
  scrollToBottom()
}

async function copyMessage(message) {
  const text = String(message.content || '')
  if (!text) return

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    } else {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      document.body.removeChild(area)
    }
    ElMessage.success('已复制到剪贴板')
  } catch {
    ElMessage.error('复制失败，请手动选择文本')
  }
}

async function regenerate() {
  if (ai.pending) return
  await ai.regenerate()
  await nextTick()
  scrollToBottom()
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 原文预览里高亮检索命中的词，先转义再匹配，避免手册内容里的尖括号被当成标签
function highlightTerms(text, terms) {
  const normalized = String(text || '')
    .split('\n')
    .map(line => line.replace(/^-\s+/, '· ').replace(/\*\*(.+?)\*\*/g, '$1'))
    .join('\n')
  const escaped = escapeHtml(normalized)
  const keywords = (terms || [])
    .filter(term => term && String(term).length >= 2)
    .slice(0, 6)
    .map(term => escapeRegExp(escapeHtml(term)))

  if (!keywords.length) return escaped
  return escaped.replace(new RegExp(`(${keywords.join('|')})`, 'g'), '<mark>$1</mark>')
}

function toggleSources(id, event) {
  const next = !expandedSources.value[id]
  expandedSources.value = {
    ...expandedSources.value,
    [id]: next
  }
  if (next) {
    nextTick(() => {
      event?.currentTarget
        ?.closest('.ai-sources')
        ?.scrollIntoView({ block: 'nearest', behavior: 'auto' })
    })
  }
}

const visibleSections = computed(() => {
  const sections = sourceDoc.value?.sections || []
  if (!sections.length) return []
  if (showFullDoc.value) return sections
  const target = sections.find(section => section.label === sourceTarget.value?.section)
  return target ? [target] : sections.slice(0, 1)
})

async function openSource(source) {
  sourceTarget.value = source
  showFullDoc.value = false
  sourceDialog.value = true

  if (sourceDoc.value?.id === source.docId) return

  sourceDoc.value = null
  sourceLoading.value = true
  try {
    const res = await getKnowledgeDocument(source.docId)
    sourceDoc.value = res.data || null
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '手册原文加载失败，请稍后重试')
    sourceDialog.value = false
  } finally {
    sourceLoading.value = false
  }
}

function formatMessage(content) {
  let html = escapeHtml(content)
    .replace(/```([\s\S]*?)```/g, (_, code) => `<pre>${code.trim()}</pre>`)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/^&gt;\s?(.*)$/gm, '<span class="quote">$1</span>')
    .replace(/^###\s+(.*)$/gm, '<span class="h3">$1</span>')
    .replace(/^##\s+(.*)$/gm, '<span class="h2">$1</span>')
  html = html.replace(/\n/g, '<br>')
  return html
}

const providers = computed(() => ai.status?.providers || [])

const statusText = computed(() => {
  if (ai.statusLoading) return '正在检测模型…'
  if (ai.configuredCount > 0 && ai.currentProvider) {
    return `${ai.currentProvider.label} · ${ai.currentProvider.model}`
  }
  return '本地智能模式'
})

function scrollToBottom() {
  const el = bodyRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
}

async function submit(text = draft.value) {
  const content = String(text || '').trim()
  if (!content || ai.pending) return
  draft.value = ''
  await ai.send(content)
  await nextTick()
  scrollToBottom()
}

function onKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submit()
  }
}

function openDevice(name) {
  ai.closeDrawer()
  router.push({ path: '/devices', query: { keyword: name } })
}

function time(value) {
  if (!value) return ''
  return new Date(value).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  })
}

watch(
  () => [ai.messages.length, ai.pending],
  async () => {
    await nextTick()
    scrollToBottom()
  }
)

watch(
  () => ai.streamTick,
  async () => {
    await nextTick()
    scrollToBottom()
  }
)

watch(
  () => ai.open,
  async open => {
    document.body.style.overflow = open ? 'hidden' : ''
    if (open) {
      dueBubbleOpen.value = false
      await ai.loadStatus()
      await nextTick()
      scrollToBottom()
    }
  }
)

// 登录用户变化时重新拉取到期提醒；忽略状态由服务端按账号隔离，换账号不会串
watch(
  () => [userStore.token, userStore.userInfo?.id, userStore.userInfo?.account],
  () => loadDueReminders()
)

// ---------- 悬浮球拖动与吸附 ----------
const ORB_SIZE = 60
const ORB_GAP = 12
const ORB_POS_KEY = 'aurora.aiOrbPosition'

const orbPos = ref(null)
const orbDragging = ref(false)
let dragState = null
let suppressClick = false

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function orbBounds() {
  return {
    minX: ORB_GAP,
    maxX: Math.max(ORB_GAP, window.innerWidth - ORB_SIZE - ORB_GAP),
    minY: ORB_GAP,
    maxY: Math.max(ORB_GAP, window.innerHeight - ORB_SIZE - ORB_GAP)
  }
}

function moveOrb(x, y) {
  const bounds = orbBounds()
  orbPos.value = { x: clamp(x, bounds.minX, bounds.maxX), y: clamp(y, bounds.minY, bounds.maxY) }
}

function saveOrbPos() {
  if (!orbPos.value) return
  localStorage.setItem(
    ORB_POS_KEY,
    JSON.stringify({
      rx: orbPos.value.x / window.innerWidth,
      ry: orbPos.value.y / window.innerHeight
    })
  )
}

function restoreOrbPos() {
  const saved = localStorage.getItem(ORB_POS_KEY)
  if (saved) {
    try {
      const data = JSON.parse(saved)
      if (Number.isFinite(data.rx) && Number.isFinite(data.ry)) {
        moveOrb(data.rx * window.innerWidth, data.ry * window.innerHeight)
        return
      }
    } catch {
      // 存储损坏时回落到默认位置
    }
  }
  moveOrb(window.innerWidth - ORB_SIZE - 28, window.innerHeight - ORB_SIZE - 30)
}

// 松手后吸附：左右边缘 + 上下四分之一区域吸附到同侧角落
function snapOrb() {
  if (!orbPos.value) return
  const bounds = orbBounds()
  const centerY = orbPos.value.y + ORB_SIZE / 2
  const onLeft = orbPos.value.x <= (bounds.minX + bounds.maxX) / 2
  let y = clamp(orbPos.value.y, bounds.minY, bounds.maxY)

  if (centerY < window.innerHeight * 0.25) y = bounds.minY
  else if (centerY > window.innerHeight * 0.75) y = bounds.maxY

  orbPos.value = { x: onLeft ? bounds.minX : bounds.maxX, y }
  saveOrbPos()
}

function handleOrbPointerDown(event) {
  if (event.button !== undefined && event.button !== 0) return
  if (!orbPos.value) return
  dragState = {
    id: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    originX: orbPos.value.x,
    originY: orbPos.value.y,
    moved: false
  }
  event.currentTarget.setPointerCapture?.(event.pointerId)
}

function handleOrbPointerMove(event) {
  if (!dragState || event.pointerId !== dragState.id) return
  const dx = event.clientX - dragState.startX
  const dy = event.clientY - dragState.startY

  if (!dragState.moved && Math.hypot(dx, dy) > 4) {
    dragState.moved = true
    orbDragging.value = true
  }
  if (!dragState.moved) return

  moveOrb(dragState.originX + dx, dragState.originY + dy)
  if (event.cancelable) event.preventDefault()
}

function handleOrbPointerUp(event) {
  if (!dragState || event.pointerId !== dragState.id) return
  const moved = dragState.moved
  dragState = null
  orbDragging.value = false
  if (!moved) return

  // 拖动结束不应触发“打开面板”
  suppressClick = true
  snapOrb()
}

function handleOrbClick() {
  if (suppressClick) {
    suppressClick = false
    return
  }
  // 有到期提醒时先展开气泡，再点一次才进入对话
  if (dueItems.value.length && !dueBubbleOpen.value) {
    dueBubbleOpen.value = true
    return
  }
  dueBubbleOpen.value = false
  ai.openDrawer()
}

// 点气泡和悬浮球以外的地方只收起气泡，不记为“我知道了”
function handleDocumentPointerDown(event) {
  if (!dueBubbleOpen.value) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.closest('.ai-due-bubble') || target.closest('.ai-orb')) return
  dueBubbleOpen.value = false
}

function handleOrbResize() {
  if (orbPos.value) moveOrb(orbPos.value.x, orbPos.value.y)
}

onMounted(() => {
  restoreOrbPos()
  loadDueReminders()
  window.addEventListener('resize', handleOrbResize)
  document.addEventListener('pointerdown', handleDocumentPointerDown)
})

onBeforeUnmount(() => {
  document.body.style.overflow = ''
  window.removeEventListener('resize', handleOrbResize)
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
})
</script>

<template>
  <button
    type="button"
    class="ai-orb"
    :class="{ hidden: ai.open, dragging: orbDragging }"
    :style="orbPos ? { left: `${orbPos.x}px`, top: `${orbPos.y}px`, right: 'auto', bottom: 'auto' } : undefined"
    aria-label="打开极光 AI 助手"
    aria-haspopup="dialog"
    data-cursor="hover"
    data-cursor-label="AI 助手"
    @pointerdown="handleOrbPointerDown"
    @pointermove="handleOrbPointerMove"
    @pointerup="handleOrbPointerUp"
    @pointercancel="handleOrbPointerUp"
    @click="handleOrbClick"
  >
    <span class="orb-halo"></span>
    <span class="orb-ring"></span>
    <span class="orb-core">
      <svg viewBox="0 0 24 24" fill="none">
        <path
          d="M12 3.2l1.9 5.1 5.1 1.9-5.1 1.9L12 17.2l-1.9-5.1L5 10.2l5.1-1.9L12 3.2Z"
          fill="currentColor"
        />
        <path d="M18.6 15.4l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9.9-2.2Z" fill="currentColor" opacity="0.75" />
      </svg>
    </span>
    <span class="orb-tip">AI 助手</span>
    <span
      v-if="dueItems.length"
      class="orb-due-badge"
      :aria-label="`${dueItems.length} 台设备即将到期`"
    >
      {{ dueItems.length > 9 ? '9+' : dueItems.length }}
    </span>
    <i class="orb-dot"></i>
  </button>

  <Transition name="due-pop">
    <div
      v-if="dueBubbleVisible"
      class="ai-due-bubble"
      :style="dueBubbleStyle"
      role="dialog"
      aria-label="借用到期提醒"
    >
      <header class="ai-due-head">
        <span class="ai-due-icon">
          <el-icon><Warning /></el-icon>
        </span>
        <div class="ai-due-copy">
          <strong>借用即将到期</strong>
          <small>共 {{ dueItems.length }} 台设备在 {{ dueThreshold }} 天内到期</small>
        </div>
      </header>

      <ul class="ai-due-list">
        <li v-for="item in dueItems" :key="dueItemKey(item)" class="ai-due-item">
          <strong>{{ item.device_name }}</strong>
          <span class="ai-due-date">
            {{ item.due_date }} 到期
            <em v-if="item.overdue">· 已逾期 {{ Math.abs(item.days_left) }} 天</em>
            <em v-else-if="item.days_left === 0">· 今天到期</em>
            <em v-else>· 剩 {{ item.days_left }} 天</em>
          </span>
          <small v-if="item.status === 'returning'" class="ai-due-pending">已提交归还，待核验</small>
        </li>
      </ul>

      <footer class="ai-due-actions">
        <button type="button" class="ghost" @click="dismissDue">我知道了</button>
        <button type="button" class="primary" :disabled="dueSubmitting" @click="submitDueReturn">
          {{ dueSubmitting ? '提交中…' : '已归还' }}
        </button>
      </footer>
    </div>
  </Transition>

  <Teleport to="body">
    <Transition name="ai-panel">
      <div v-if="ai.open" class="ai-root">
        <div class="ai-backdrop" @click="ai.closeDrawer()"></div>

        <aside class="ai-panel">
          <header class="ai-head">
            <div class="ai-brand">
              <span class="ai-avatar">
                <svg viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 3.2l1.9 5.1 5.1 1.9-5.1 1.9L12 17.2l-1.9-5.1L5 10.2l5.1-1.9L12 3.2Z"
                    fill="currentColor"
                  />
                </svg>
              </span>
              <div class="ai-brand-copy">
                <h3>极光 AI 助手</h3>
                <p>
                  <i class="online-dot"></i>
                  {{ statusText }}
                </p>
              </div>
            </div>

            <div class="ai-head-actions">
              <button
                type="button"
                v-hover-tip="{ text: '新对话', placement: 'bottom' }"
                aria-label="新对话"
                @click="ai.reset()"
              >
                <el-icon><Refresh /></el-icon>
              </button>
              <button
                type="button"
                v-hover-tip="{ text: 'AI 设置', placement: 'bottom' }"
                aria-label="AI 设置"
                :class="{ active: showConfig }"
                @click="showConfig = !showConfig"
              >
                <el-icon><Setting /></el-icon>
              </button>
              <button
                type="button"
                v-hover-tip="{ text: '关闭', placement: 'bottom' }"
                aria-label="关闭"
                @click="ai.closeDrawer()"
              >
                <el-icon><Close /></el-icon>
              </button>
            </div>
          </header>

          <Transition name="config">
            <section v-if="showConfig" class="ai-config">
              <div class="config-head">
                <strong>模型服务</strong>
                <span>{{ ai.configuredCount }} / {{ providers.length }} 已配置</span>
              </div>

              <button
                v-for="provider in providers"
                :key="provider.id"
                type="button"
                class="provider-item"
                :class="{ active: ai.provider === provider.id, disabled: !provider.configured }"
                @click="provider.configured && ai.setProvider(provider.id)"
              >
                <span class="provider-name">
                  <strong>{{ provider.label }}</strong>
                  <small>{{ provider.model }}</small>
                </span>
                <span class="provider-state" :class="{ on: provider.configured }">
                  {{ provider.configured ? '已配置' : '未配置' }}
                </span>
              </button>

              <p class="config-tip">
                在项目根目录创建 <code>.env</code>，填入 <code>QWEN_API_KEY</code> 或
                <code>DEEPSEEK_API_KEY</code> 后重启后端即可启用云端模型。未配置时自动使用本地智能。
              </p>
            </section>
          </Transition>

          <div ref="bodyRef" class="ai-body">
            <div v-for="message in ai.messages" :key="message.id" class="msg" :class="message.role">
              <span v-if="message.role === 'assistant'" class="msg-avatar">
                <svg viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 3.2l1.9 5.1 5.1 1.9-5.1 1.9L12 17.2l-1.9-5.1L5 10.2l5.1-1.9L12 3.2Z"
                    fill="currentColor"
                  />
                </svg>
              </span>

              <div class="bubble-wrap">
                <div v-if="message.steps?.length" class="ai-steps">
                  <div
                    v-for="step in message.steps"
                    :key="step.id"
                    class="ai-step"
                    :class="step.status"
                  >
                    <span class="step-icon">
                      <span v-if="step.status === 'running'" class="step-spinner"></span>
                      <svg v-else-if="step.status === 'done'" viewBox="0 0 12 12" fill="none">
                        <path d="M2.5 6.2l2.2 2.2L9.5 3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                      <svg v-else viewBox="0 0 12 12" fill="none">
                        <path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                      </svg>
                    </span>
                    <span class="step-body">
                      <span class="step-label">{{ step.label }}</span>
                      <small v-if="step.detail" class="step-detail">{{ step.detail }}</small>
                    </span>
                  </div>
                </div>

                <div
                  class="bubble"
                  :class="{ error: message.error, streaming: message.streaming && ai.pending }"
                  v-html="formatMessage(message.content || message.phase)"
                ></div>

                <div v-if="message.sources?.length" class="ai-sources">
                  <button
                    type="button"
                    class="sources-head"
                    :aria-expanded="Boolean(expandedSources[message.id])"
                    @click="toggleSources(message.id, $event)"
                  >
                    <el-icon class="sources-icon"><Document /></el-icon>
                    <span class="sources-title">参考资料 · {{ message.sources.length }} 篇手册</span>
                    <span class="sources-hint">{{ expandedSources[message.id] ? '收起' : '展开' }}</span>
                    <svg class="sources-chevron" :class="{ open: expandedSources[message.id] }" viewBox="0 0 12 12" fill="none">
                      <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </button>

                  <Transition name="source-fold">
                    <div v-if="expandedSources[message.id]" class="sources-list">
                      <button
                        v-for="source in message.sources"
                        :key="source.id || source.docId + source.section"
                        type="button"
                        class="source-row"
                        @click="openSource(source)"
                      >
                        <span class="source-badge">[{{ source.index }}]</span>
                        <span class="source-main">
                          <strong>{{ source.title }}</strong>
                          <small>{{ source.section }}</small>
                          <p>{{ source.snippet }}</p>
                          <span v-if="source.matchedTerms?.length" class="source-terms">
                            命中：{{ source.matchedTerms.slice(0, 4).join(' / ') }}
                          </span>
                        </span>
                        <span class="source-open">查看原文</span>
                      </button>
                    </div>
                  </Transition>
                </div>

                <div v-if="message.devices?.length" class="device-list">
                  <button
                    v-for="device in message.devices"
                    :key="device.id"
                    type="button"
                    class="device-card"
                    @click="openDevice(device.name)"
                  >
                    <span class="device-initial">
                      <DeviceThumb :category="device.category" :image="device.image" />
                    </span>
                    <span class="device-copy">
                      <strong>{{ device.name }}</strong>
                      <small>
                        {{ device.category }}
                        <em v-if="device.image" class="ai-flag" v-hover-tip="{ text: 'AI 生成示意图，非实拍', placement: 'top' }">AI 图</em>
                        · 可借 {{ device.available }}/{{ device.total }}
                      </small>
                    </span>
                    <span v-if="device.rating" class="device-rating">
                      <svg viewBox="0 0 12 12" width="10" height="10">
                        <path d="M6 1l1.5 3.1 3.4.5-2.5 2.4.6 3.4L6 8.7 3 10.4l.6-3.4L1.1 4.6l3.4-.5L6 1Z" fill="currentColor" />
                      </svg>
                      {{ device.rating.score }}
                    </span>
                    <el-icon class="device-arrow"><ArrowRight /></el-icon>
                  </button>
                </div>

                <div v-if="message.action" class="ai-action" :class="message.action.status">
                  <div class="ai-action-head">
                    <span class="ai-action-title">借用申请草稿</span>
                    <span class="ai-action-badge">{{ actionStatusText(message.action) }}</span>
                  </div>
                  <div class="ai-action-body">
                    <div>
                      <span>设备</span>
                      <strong>{{ message.action.device_name }}</strong>
                    </div>
                    <div>
                      <span>时间</span>
                      <strong>{{ message.action.borrow_start }} → {{ message.action.borrow_end }}</strong>
                    </div>
                    <div>
                      <span>用途</span>
                      <strong>{{ message.action.purpose }}</strong>
                    </div>
                  </div>
                  <div v-if="message.action.status === 'pending'" class="ai-action-foot">
                    <button type="button" class="ghost" :disabled="ai.actionPending" @click="cancelAction(message)">
                      暂不提交
                    </button>
                    <button type="button" class="primary" :disabled="ai.actionPending" @click="confirmAction(message)">
                      {{ ai.actionPending ? '提交中…' : '确认提交申请' }}
                    </button>
                  </div>
                  <p v-else-if="message.action.status === 'confirmed'" class="ai-action-done">
                    已提交，申请编号 #{{ message.action.booking?.id }}，等待管理员审核。
                  </p>
                  <p v-else-if="message.action.status === 'failed'" class="ai-action-done is-error">
                    {{ message.action.error || '提交失败，请重新发起。' }}
                  </p>
                  <p v-else-if="message.action.status === 'expired'" class="ai-action-done is-muted">
                    该草稿已过期，请重新告诉我要借的设备与时间。
                  </p>
                </div>

                <div v-if="message.notice" class="msg-notice">{{ message.notice }}</div>

                <span class="msg-meta">
                  {{ message.providerLabel }}
                  · {{ time(message.time) }}
                </span>

                <div v-if="message.role === 'assistant' && !message.error" class="msg-actions">
                  <button type="button" @click="copyMessage(message)">
                    <el-icon><CopyDocument /></el-icon>
                    复制
                  </button>
                  <button
                    v-if="message.id === lastAssistantId"
                    type="button"
                    :disabled="ai.pending"
                    @click="regenerate"
                  >
                    <el-icon><RefreshRight /></el-icon>
                    重新生成
                  </button>
                </div>
              </div>
            </div>

            <div v-if="ai.pending && !streamingMessage" class="msg assistant">
              <span class="msg-avatar typing-avatar">
                <svg viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 3.2l1.9 5.1 5.1 1.9-5.1 1.9L12 17.2l-1.9-5.1L5 10.2l5.1-1.9L12 3.2Z"
                    fill="currentColor"
                  />
                </svg>
              </span>
              <div class="typing"><i></i><i></i><i></i></div>
            </div>
          </div>

          <div class="ai-quick">
            <button
              v-for="prompt in quickPrompts"
              :key="prompt"
              type="button"
              :disabled="ai.pending"
              @click="submit(prompt)"
            >
              {{ prompt }}
            </button>
          </div>

          <footer class="ai-input">
            <textarea
              v-model="draft"
              rows="1"
              maxlength="500"
              placeholder="问我设备推荐、申请进度、借用规则…"
              @keydown="onKeydown"
            ></textarea>
            <button
              type="button"
              class="send-btn"
              :disabled="!draft.trim() || ai.pending"
              @click="submit()"
            >
              <el-icon><Promotion /></el-icon>
            </button>
          </footer>
          <p class="ai-footnote">
            AI 可查询库存并生成借用申请草稿，提交前需你确认 · Enter 发送 / Shift + Enter 换行
          </p>
        </aside>
      </div>
    </Transition>
  </Teleport>

  <el-dialog
    v-model="sourceDialog"
    class="ai-source-dialog"
    :title="sourceDoc?.title || '手册原文'"
    width="min(640px, 92vw)"
    append-to-body
    align-center
  >
    <div v-if="sourceLoading" class="source-loading">
      <span class="step-spinner"></span>
      正在加载手册原文…
    </div>

    <div v-else-if="sourceDoc" class="source-doc">
      <div class="source-doc-meta">
        <span>{{ sourceDoc.category }}</span>
        <span>{{ sourceDoc.sections?.length || 0 }} 个小节</span>
        <span v-if="sourceDoc.updated">更新于 {{ sourceDoc.updated }}</span>
        <span class="source-doc-file">{{ sourceDoc.file }}</span>
      </div>

      <div class="source-doc-body">
        <section
          v-for="section in visibleSections"
          :key="section.id"
          class="source-section"
          :class="{ target: section.label === sourceTarget?.section }"
        >
          <div class="source-section-head">
            <span v-if="section.label === sourceTarget?.section" class="source-target-tag">命中位置</span>
            <h4>{{ section.label }}</h4>
          </div>
          <div
            class="source-text"
            v-html="highlightTerms(section.text, sourceTarget?.matchedTerms)"
          ></div>
        </section>
      </div>

      <div class="source-doc-foot">
        <span>{{ showFullDoc ? '正在查看完整手册' : '默认定位到命中片段' }}</span>
        <button type="button" class="source-full-btn" @click="showFullDoc = !showFullDoc">
          {{ showFullDoc ? '只看命中片段' : '查看完整手册' }}
        </button>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped src="./AiCopilot.css"></style>
