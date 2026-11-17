import { computed, ref, watch } from 'vue'

// 本地记住“已关闭”的提示：按用户 + 提示类型区分，指纹变化后自动重新出现
const STORAGE_PREFIX = 'lab:dismissed-notice:'

export function useDismissibleNotice(noticeKey, fingerprint) {
  const dismissed = ref(false)
  const storageKey = computed(() =>
    noticeKey.value ? `${STORAGE_PREFIX}${noticeKey.value}` : ''
  )

  const sync = () => {
    if (!storageKey.value) {
      dismissed.value = false
      return
    }
    let saved
    try {
      saved = localStorage.getItem(storageKey.value) || ''
    } catch {
      saved = ''
    }
    // 只有指纹一致才算已关闭；信用分或逾期情况变化后指纹不同，会重新提示
    dismissed.value = Boolean(saved) && saved === fingerprint.value
  }

  watch([storageKey, fingerprint], sync, { immediate: true })

  const dismiss = () => {
    if (!storageKey.value) return
    try {
      localStorage.setItem(storageKey.value, fingerprint.value)
    } catch {
      // 本地存储不可用时只在当前会话内收起
    }
    dismissed.value = true
  }

  return { dismissed, dismiss }
}
