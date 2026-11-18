// 借用到期提醒共享状态：提醒本身与忽略状态都由服务端持久化，
// 悬浮球气泡与通知中心共用同一份数据，任一入口点「我知道了」都会同步消失。
// 旧版本把忽略/已读存在本机 localStorage，这里在首次加载时做一次性迁移。
import { ref } from 'vue'
import { getDueReminders } from '@/api/ai'
import {
  dismissDueNotifications as dismissDueApi,
  markNotificationRead
} from '@/api/workspace'
import { useNotificationStore } from '@/stores/Notification'

const LEGACY_IGNORE_PREFIX = 'aurora.aiDueIgnored.'
const LEGACY_READ_PREFIX = 'aurora.aiDueRead.'

const items = ref([])
const threshold = ref(3)

export const dueItems = items
export const dueThreshold = threshold

export function dueUserKey(userInfo) {
  const info = userInfo || {}
  if (info.id !== undefined && info.id !== null && info.id !== '') return `id-${info.id}`
  if (info.account) return `account-${info.account}`
  return ''
}

// 同一设备的同一天到期只提醒一次；设备或日期变化会生成新 key
export function dueItemKey(item) {
  const deviceId = item?.device_id ?? item?.deviceId
  const dueDate = item?.due_date ?? item?.dueDate
  return `${deviceId}-${dueDate}`
}

function readLegacyMap(prefix, uid) {
  try {
    const raw = localStorage.getItem(`${prefix}${uid}`)
    if (!raw) return {}
    const data = JSON.parse(raw)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function clearLegacyState(uid) {
  try {
    localStorage.removeItem(`${LEGACY_IGNORE_PREFIX}${uid}`)
    localStorage.removeItem(`${LEGACY_READ_PREFIX}${uid}`)
  } catch {
    // 本地存储不可用时忽略即可，服务端状态已经写入
  }
}

function readLegacyCache(uid) {
  const ignored = readLegacyMap(LEGACY_IGNORE_PREFIX, uid)
  const read = readLegacyMap(LEGACY_READ_PREFIX, uid)
  return {
    ignored,
    read,
    empty: !Object.keys(ignored).length && !Object.keys(read).length
  }
}

// 一次性迁移：命中的忽略项写入服务端 dismissed_at，命中的已读项标记已读；
// 全部成功后再删除旧 key，失败则保留，下次登录重试。
async function migrateLegacyState(userInfo, fetched) {
  const uid = dueUserKey(userInfo)
  if (!uid) return fetched

  const legacy = readLegacyCache(uid)
  if (legacy.empty) return fetched

  const dismissIds = []
  const readIds = []
  fetched.forEach(item => {
    const id = Number(item.notification_id)
    if (!Number.isInteger(id)) return
    if (legacy.ignored[dueItemKey(item)]) dismissIds.push(id)
    if (legacy.read[`due-${uid}-${item.device_id}-${item.due_date}`]) readIds.push(id)
  })

  const uniqueDismiss = [...new Set(dismissIds)]
  const uniqueRead = [...new Set(readIds)]

  try {
    if (uniqueDismiss.length) await dismissDueApi(uniqueDismiss)
    if (uniqueRead.length) {
      await Promise.all(uniqueRead.map(id => markNotificationRead(id)))
    }
  } catch {
    // 迁移失败保留旧记录，下次登录再试
    return fetched
  }

  clearLegacyState(uid)

  const store = useNotificationStore()
  if (uniqueDismiss.length) store.removeMany(uniqueDismiss)
  if (uniqueRead.length) {
    const readSet = new Set(uniqueRead)
    store.list.forEach(item => {
      if (readSet.has(item.id)) item.read = true
    })
  }

  const dismissedSet = new Set(uniqueDismiss)
  return fetched.filter(item => !dismissedSet.has(Number(item.notification_id)))
}

export async function loadDueReminders(userInfo, token) {
  items.value = []

  const uid = dueUserKey(userInfo)
  if (!uid || !token) return

  try {
    const res = await getDueReminders()
    if (res.code !== 200) return
    threshold.value = Number(res.data?.thresholdDays) || 3
    const fetched = res.data?.items || []
    items.value = await migrateLegacyState(userInfo, fetched)
  } catch {
    // 提醒失败不打断主流程，也不弹错误
  }
}

// 两个入口共用：服务端写入忽略记录 + 同步移除气泡条目和通知中心条目
export async function dismissDueByNotificationIds(ids = []) {
  const unique = [
    ...new Set(
      ids
        .map(value => Number(value))
        .filter(value => Number.isInteger(value) && value > 0)
    )
  ]
  if (!unique.length) return false

  try {
    await dismissDueApi(unique)
  } catch {
    // 服务端失败时保持原状，用户可再次点击
    return false
  }

  const set = new Set(unique)
  items.value = items.value.filter(item => !set.has(Number(item.notification_id)))
  useNotificationStore().removeMany(unique)
  return true
}

export function dismissDueItem(item) {
  if (!item) return Promise.resolve(false)
  return dismissDueByNotificationIds([item.notification_id ?? item.id])
}

export function dismissAllDueItems() {
  return dismissDueByNotificationIds(items.value.map(item => item.notification_id))
}
