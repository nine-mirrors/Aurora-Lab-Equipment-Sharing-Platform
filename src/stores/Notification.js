import { defineStore } from 'pinia'
import {
  clearNotifications,
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead
} from '@/api/workspace'

export const useNotificationStore = defineStore('notification', {
  state: () => ({
    list: []
  }),

  getters: {
    unreadCount: state => state.list.filter(item => !item.read).length
  },

  actions: {
    async loadServer() {
      try {
        const res = await getNotifications({ page: 1, pageSize: 50 })
        if (res.code !== 200 || !Array.isArray(res.data?.list)) return

        this.list = res.data.list.map(item => ({
          id: item.id,
          type: item.type || 'info',
          title: item.title,
          content: item.content,
          link: item.link || '',
          time: new Date(item.created_at).getTime(),
          read: Boolean(item.read)
        }))
      } catch {
        // 后端不可用时保留本地通知
      }
    },

    push(payload) {
      this.list.unshift({
        id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: 'info',
        read: false,
        time: Date.now(),
        ...payload
      })
      if (this.list.length > 40) this.list.length = 40
    },

    markAllRead() {
      this.list.forEach(item => {
        item.read = true
      })
      markAllNotificationsRead().catch(() => {})
    },

    markRead(id) {
      const target = this.list.find(item => item.id === id)
      if (target) target.read = true
      if (typeof id === 'number') {
        markNotificationRead(id).catch(() => {})
      }
    },

    remove(id) {
      this.list = this.list.filter(item => item.id !== id)
    },

    clear() {
      this.list = []
      clearNotifications().catch(() => {})
    }
  },

  persist: true
})
