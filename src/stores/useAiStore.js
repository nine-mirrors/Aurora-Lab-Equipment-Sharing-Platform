import { defineStore } from 'pinia'
import {
  cancelAiAction,
  confirmAiAction,
  getAiStatus,
  streamAiMessage
} from '@/api/ai'

let seed = 0
function nextId() {
  seed += 1
  return `ai-${Date.now()}-${seed}`
}

function welcomeMessage() {
  return {
    id: nextId(),
    role: 'assistant',
    content:
      '你好，我是极光 AI 助手。可以帮你按实验方向挑设备、查申请进度、解释借用 / 续借 / 归还规则，也能直接帮你发起借用申请（提交前会请你确认）。\n\n试试问我：“帮我借一台示波器，明天开始用 3 天”。',
    devices: [],
    providerLabel: '极光 AI',
    time: Date.now()
  }
}

export const useAiStore = defineStore('ai', {
  state: () => ({
    open: false,
    messages: [welcomeMessage()],
    pending: false,
    actionPending: false,
    streamTick: 0,
    provider: 'qwen',
    status: null,
    statusLoading: false
  }),

  getters: {
    currentProvider: state =>
      state.status?.providers?.find(item => item.id === state.provider) || null,
    configuredCount: state =>
      state.status?.providers?.filter(item => item.configured).length || 0
  },

  actions: {
    async loadStatus(force = false) {
      if (this.status && !force) return this.status
      if (this.statusLoading) return this.status

      this.statusLoading = true
      try {
        const res = await getAiStatus()
        this.status = res.data
        if (!this.status?.providers?.some(item => item.id === this.provider && item.configured)) {
          this.provider = this.status?.providers?.find(item => item.configured)?.id || this.provider
        }
      } catch {
        this.status = null
      } finally {
        this.statusLoading = false
      }
      return this.status
    },

    openDrawer() {
      this.open = true
      this.loadStatus()
    },

    closeDrawer() {
      this.open = false
    },

    toggleDrawer() {
      if (this.open) this.closeDrawer()
      else this.openDrawer()
    },

    setProvider(provider) {
      this.provider = provider
    },

    reset() {
      this.messages = [welcomeMessage()]
      this.pending = false
    },

    trimMessages() {
      if (this.messages.length > 40) {
        this.messages = this.messages.slice(-40)
      }
    },

    async openWith(prompt) {
      this.open = true
      await this.loadStatus()
      if (prompt) await this.send(prompt)
    },

    async send(text) {
      const content = String(text || '').trim()
      if (!content || this.pending) return

      this.messages.push({
        id: nextId(),
        role: 'user',
        content,
        devices: [],
        time: Date.now()
      })

      await this.request()
    },

    async regenerate() {
      if (this.pending) return
      const index = [...this.messages]
        .map((item, i) => ({ item, i }))
        .reverse()
        .find(entry => entry.item.role === 'user' && !entry.item.error)?.i

      if (index === undefined || index < 0) return

      this.messages = this.messages.slice(0, index + 1)
      await this.request()
    },

    applyEvent(target, event) {
      if (!target || !event?.type) return

      if (event.type === 'meta') {
        target.providerLabel = event.providerLabel || target.providerLabel
        target.model = event.model || ''
        if (event.notice) target.notice = event.notice
      } else if (event.type === 'step') {
        const steps = target.steps || (target.steps = [])
        const index = steps.findIndex(item => item.id === event.id)
        const next = {
          id: event.id,
          label: event.label || '',
          status: event.status || 'running',
          detail: event.detail || ''
        }
        if (index >= 0) steps.splice(index, 1, { ...steps[index], ...next })
        else steps.push(next)
      } else if (event.type === 'phase') {
        target.phase = event.content || ''
      } else if (event.type === 'delta') {
        if (target.phase) target.phase = ''
        target.content += event.content || ''
      } else if (event.type === 'devices') {
        target.devices = event.devices || []
      } else if (event.type === 'sources') {
        target.sources = (event.sources || []).map((item, index) => ({
          ...item,
          index: item.index || index + 1
        }))
      } else if (event.type === 'action') {
        target.action = event.action ? { ...event.action } : null
      } else if (event.type === 'notice') {
        target.notice = event.notice || ''
      } else if (event.type === 'error') {
        target.error = true
        target.content = target.content || event.message || 'AI 服务暂时不可用'
      }

      this.streamTick += 1
    },

    async confirmAction(message) {
      const action = message?.action
      if (!action || action.status !== 'pending' || this.actionPending) return

      this.actionPending = true
      try {
        const res = await confirmAiAction(action.id)
        if (res.code !== 200) throw new Error(res.message || '提交失败')

        action.status = 'confirmed'
        action.booking = res.data?.booking || null
      } catch (error) {
        action.status = 'failed'
        action.error =
          error?.response?.data?.message || error?.message || '提交失败，请稍后重试'
      } finally {
        this.actionPending = false
        this.streamTick += 1
      }
    },

    async cancelAction(message) {
      const action = message?.action
      if (!action || action.status !== 'pending' || this.actionPending) return

      this.actionPending = true
      try {
        await cancelAiAction(action.id)
      } catch {
        // 取消失败也按本地取消处理，服务端草稿会自动过期
      } finally {
        action.status = 'cancelled'
        this.actionPending = false
        this.streamTick += 1
      }
    },

    async request() {
      this.pending = true

      const history = this.messages
        .filter(
          item =>
            (item.role === 'user' || item.role === 'assistant') &&
            !item.error &&
            String(item.content || '').trim()
        )
        .slice(-10)
        .map(item => ({ role: item.role, content: item.content }))

      this.messages.push({
        id: nextId(),
        role: 'assistant',
        content: '',
        phase: '',
        devices: [],
        sources: [],
        steps: [],
        action: null,
        providerLabel: '极光 AI',
        model: '',
        notice: '',
        streaming: true,
        time: Date.now()
      })
      const target = this.messages[this.messages.length - 1]

      try {
        await streamAiMessage({
          messages: history,
          provider: this.provider,
          onEvent: event => this.applyEvent(target, event)
        })

        if (!target.content.trim() && !target.action) {
          target.content = '我暂时没有想好怎么回答，请换个说法试试。'
        }
      } catch (error) {
        target.error = true
        target.content =
          target.content.trim() ||
          (error?.name === 'AbortError'
            ? '请求已取消'
            : error?.message || 'AI 助手连接失败，请检查后端服务或稍后再试。')
      } finally {
        target.streaming = false
        this.streamTick += 1
        this.pending = false
        this.trimMessages()
      }
    }
  },

  persist: {
    pick: ['provider', 'messages'],
    // 刷新页面后流式状态与待确认草稿都无法继续，统一标记为过期
    afterRestore: ctx => {
      ctx.store.messages = ctx.store.messages.map(message => {
        if (message.streaming) message.streaming = false
        if (message.action?.status === 'pending') message.action.status = 'expired'
        return message
      })
    }
  }
})
