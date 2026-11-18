<!-- 我的申请：状态筛选、借用时间线与归还流程 -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { formatDate } from '@/utils/date'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import { cancelBooking, confirmPickup, getMyBookings, returnBooking } from '@/api/student/bookings'
import { useNotificationStore } from '@/stores/Notification'
import PageHeader from '@/components/common/PageHeader.vue'
import StatusPill from '@/components/common/StatusPill.vue'
import AppSkeleton from '@/components/common/AppSkeleton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import ApplyDetailDrawer from './components/ApplyDetailDrawer.vue'
import BookingExtendDialog from './components/BookingExtendDialog.vue'
import BookingReviewDialog from './components/BookingReviewDialog.vue'

const router = useRouter()
const route = useRoute()
const notificationStore = useNotificationStore()

const loading = ref(true)
const records = ref([])
const keyword = ref('')
const activeTab = ref('all')
const page = ref(1)
const pageSize = 8

const detailVisible = ref(false)
const currentRecord = ref(null)
const returning = ref(false)
const pickupLoadingId = ref(null)

const extendVisible = ref(false)
const extendRecord = ref(null)

const reviewVisible = ref(false)
const reviewRecord = ref(null)

const tabs = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待审核' },
  { key: 'approved', label: '在借' },
  { key: 'returning', label: '归还中' },
  { key: 'returned', label: '已归还' },
  { key: 'rejected', label: '已拒绝' },
  { key: 'cancelled', label: '已取消' }
]

const today = (() => {
  const now = new Date()
  const pad = num => String(num).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
})()

const filtered = computed(() => {
  const kw = keyword.value.trim()

  return records.value.filter(item => {
    const matchTab = activeTab.value === 'all' || item.status === activeTab.value
    const matchKeyword =
      !kw ||
      (item.device_name || '').includes(kw) ||
      (item.category || '').includes(kw)
    return matchTab && matchKeyword
  })
})

const counts = computed(() => {
  const result = { all: records.value.length }
  tabs.forEach(tab => {
    if (tab.key !== 'all') {
      result[tab.key] = records.value.filter(item => item.status === tab.key).length
    }
  })
  return result
})

const summary = computed(() => [
  {
    key: 'all',
    label: '全部申请',
    value: counts.value.all || 0,
    tone: 'primary',
    hint: '累计提交记录'
  },
  {
    key: 'pending',
    label: '待审核',
    value: counts.value.pending || 0,
    tone: 'amber',
    hint: '等待管理员处理'
  },
  {
    key: 'approved',
    label: '在借设备',
    value: counts.value.approved || 0,
    tone: 'green',
    hint: '使用中，请按时归还'
  },
  {
    key: 'returned',
    label: '已完成',
    value: counts.value.returned || 0,
    tone: 'cyan',
    hint: '已归还并确认'
  }
])

const paged = computed(() => {
  const start = (page.value - 1) * pageSize
  return filtered.value.slice(start, start + pageSize)
})

function switchTab(key) {
  activeTab.value = key
  page.value = 1
}

function handleSearch() {
  page.value = 1
}

function openDetail(row) {
  currentRecord.value = row
  detailVisible.value = true
}

function canCancel(row) {
  return row.status === 'pending'
}

function canReview(row) {
  return row.status === 'returned' && !Number(row.review_rating)
}

function isReviewed(row) {
  return Number(row.review_rating) > 0
}

function displayStatus(row) {
  return ['approved', 'returning'].includes(row.status) && row.borrow_end < today
    ? 'overdue'
    : row.status
}

function canReturn(row) {
  return (
    row?.status === 'approved' &&
    Boolean(row.picked_up_at) &&
    row.borrow_start <= today
  )
}

async function handleCancel(row) {
  try {
    await ElMessageBox.confirm(
      `确定取消「${row.device_name}」的借用申请吗？取消后需要重新提交。`,
      '取消申请',
      { confirmButtonText: '确认取消', cancelButtonText: '再想想', type: 'warning' }
    )
  } catch {
    return
  }

  try {
    const res = await cancelBooking(row.id)
    if (res.code !== 200) {
      ElMessage.error(res.message || '取消失败')
      return
    }
    ElMessage.success('申请已取消')
    detailVisible.value = false
    await loadRecords()
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '取消失败')
  }
}

async function handlePickup(row) {
  try {
    await ElMessageBox.confirm(
      `请确认已领取「${row.device_name}」（取件码 ${row.pickup_code || '—'} 仅作记录）。`,
      '确认取件',
      { confirmButtonText: '已取件', cancelButtonText: '取消', type: 'info' }
    )
  } catch {
    return
  }

  pickupLoadingId.value = row.id
  try {
    const res = await confirmPickup(row.id, row.pickup_code)
    if (res.code !== 200) {
      ElMessage.error(res.message || '取件确认失败')
      return
    }
    ElMessage.success('取件成功，开始计算借用周期')
    await loadRecords()
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '取件确认失败')
  } finally {
    pickupLoadingId.value = null
  }
}

function openExtend(row) {
  extendRecord.value = row
  extendVisible.value = true
}

function openReview(row) {
  reviewRecord.value = row
  reviewVisible.value = true
}

function handleDialogSuccess() {
  return loadRecords()
}

async function loadRecords() {
  loading.value = true
  try {
    const res = await getMyBookings({ page: 1, pageSize: 1000 })
    records.value = res.data?.list || []

    if (currentRecord.value) {
      const next = records.value.find(item => item.id === currentRecord.value.id)
      if (next) currentRecord.value = next
    }
  } catch {
    ElMessage.error('申请记录加载失败，请稍后重试')
    records.value = []
  } finally {
    loading.value = false
  }
}

async function handleReturn(row) {
  if (returning.value) return
  try {
    await ElMessageBox.confirm(
      `提交后「${row.device_name}」将进入归还确认流程，请确认设备与配件已完整放回。`,
      '确认归还',
      { confirmButtonText: '提交归还', cancelButtonText: '再检查一下', type: 'warning' }
    )
  } catch {
    return
  }

  returning.value = true
  try {
    const res = await returnBooking(row.id)
    if (res.code !== 200) {
      ElMessage.error(res.message || '归还申请提交失败')
      return
    }

    ElMessage.success('归还申请已提交，等待管理员确认')
    notificationStore.push({
      type: 'warn',
      title: '归还申请已提交',
      content: `「${row.device_name}」的归还申请已提交，等待管理员确认后完成闭环。`
    })
    detailVisible.value = false
    await loadRecords()
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '归还申请提交失败')
  } finally {
    returning.value = false
  }
}

// 到期提醒跳转带 booking 参数时，直接打开对应申请详情（归还入口在抽屉里）
async function openBookingFromQuery() {
  const targetId = Number(route.query.booking)
  if (!targetId) return
  if (loading.value) await loadRecords()
  const target = records.value.find(item => item.id === targetId)
  if (!target) return
  // 同一条申请已打开时不重复触发，避免叠加多个抽屉
  if (detailVisible.value && currentRecord.value?.id === target.id) return
  currentRecord.value = target
  detailVisible.value = true
}

// AI 悬浮球提交归还后通知本页刷新，避免页面已打开时列表还停在旧状态
function handleBookingsChanged() {
  loadRecords()
}

onMounted(async () => {
  window.addEventListener('aurora:bookings-changed', handleBookingsChanged)
  await loadRecords()
  await openBookingFromQuery()
})

onBeforeUnmount(() => {
  window.removeEventListener('aurora:bookings-changed', handleBookingsChanged)
})

// 已停留在本页时（路由 query 变化不会重挂组件），从通知中心或 AI 悬浮球再次跳转也要切换详情
watch(
  () => route.query.booking,
  value => {
    if (!value) return
    openBookingFromQuery()
  }
)

// 关闭抽屉后清掉 booking 参数，避免刷新页面又自动弹出
watch(detailVisible, visible => {
  if (visible || !route.query.booking) return
  const query = { ...route.query }
  delete query.booking
  router.replace({ query })
})
</script>

<template>
  <div class="page-shell">
    <PageHeader
      eyebrow="MY APPLICATIONS"
      title="我的申请"
      description="查看借用进度、审核结果并提交归还申请"
    >
      <template #actions>
        <el-button type="primary" @click="router.push('/devices')">
          去借新设备
        </el-button>
      </template>
    </PageHeader>

    <section class="summary-grid stagger">
      <button
        v-for="item in summary"
        :key="item.key"
        type="button"
        class="summary-card card"
        :class="[`tone-${item.tone}`, { active: activeTab === item.key }]"
        @click="switchTab(item.key)"
      >
        <span class="summary-label">{{ item.label }}</span>
        <strong>{{ item.value }}</strong>
        <span class="summary-hint">{{ item.hint }}</span>
        <i class="summary-bar"></i>
      </button>
    </section>

    <div class="card card-pad fit-card">
      <div class="toolbar">
        <div class="tabs">
          <button
            v-for="tab in tabs"
            :key="tab.key"
            type="button"
            class="tab-chip"
            :class="{ active: activeTab === tab.key }"
            @click="switchTab(tab.key)"
          >
            {{ tab.label }}
            <span class="tab-count">{{ counts[tab.key] || 0 }}</span>
          </button>
        </div>

        <el-input
          v-model="keyword"
          class="search-input"
          placeholder="搜索设备或分类"
          clearable
          :prefix-icon="Search"
          @input="handleSearch"
        />
      </div>

      <AppSkeleton v-if="loading" type="table" :rows="6" />

      <template v-else-if="paged.length">
        <el-table :data="paged" class="record-table" @row-click="openDetail">
          <el-table-column label="设备" min-width="180">
            <template #default="{ row }">
              <div class="device-cell">
                <span class="device-initial">{{ (row.category || '设').slice(0, 1) }}</span>
                <div>
                  <strong>{{ row.device_name }}</strong>
                  <span>{{ row.category }}</span>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="借用时间" min-width="210">
            <template #default="{ row }">
              <span class="time-text">{{ row.borrow_start }} → {{ row.borrow_end }}</span>
            </template>
          </el-table-column>

          <el-table-column label="申请时间" width="120">
            <template #default="{ row }">
              <span class="muted">{{ formatDate(row.created_at) }}</span>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="120">
            <template #default="{ row }">
              <StatusPill :status="displayStatus(row)" size="sm" />
            </template>
          </el-table-column>

          <el-table-column label="操作" width="130" align="right">
            <template #default="{ row }">
              <div class="row-actions">
                <el-button
                  v-if="canCancel(row)"
                  size="small"
                  type="danger"
                  plain
                  @click.stop="handleCancel(row)"
                >
                  取消
                </el-button>
                <el-button
                  v-else-if="canReturn(row)"
                  size="small"
                  type="primary"
                  plain
                  @click.stop="handleReturn(row)"
                >
                  归还
                </el-button>
                <el-button
                  v-else-if="canReview(row)"
                  size="small"
                  type="primary"
                  plain
                  @click.stop="openReview(row)"
                >
                  评价
                </el-button>
                <span v-else-if="isReviewed(row)" class="muted small">已评价</span>
                <span v-else class="muted small">—</span>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <ul class="apply-cards">
          <li v-for="row in paged" :key="row.id" class="apply-card" @click="openDetail(row)">
            <div class="apply-card-top">
              <div class="device-cell">
                <span class="device-initial">{{ (row.category || '设').slice(0, 1) }}</span>
                <div>
                  <strong>{{ row.device_name }}</strong>
                  <span>{{ row.category }}</span>
                </div>
              </div>
              <StatusPill :status="displayStatus(row)" size="sm" />
            </div>

            <div class="apply-card-meta">
              <span>借用 {{ row.borrow_start }} → {{ row.borrow_end }}</span>
              <span>申请 {{ formatDate(row.created_at) }}</span>
            </div>

            <div class="row-actions">
              <el-button
                v-if="canCancel(row)"
                size="small"
                type="danger"
                plain
                @click.stop="handleCancel(row)"
              >
                取消
              </el-button>
              <el-button
                v-else-if="canReturn(row)"
                size="small"
                type="primary"
                plain
                @click.stop="handleReturn(row)"
              >
                归还
              </el-button>
              <el-button
                v-else-if="canReview(row)"
                size="small"
                type="primary"
                plain
                @click.stop="openReview(row)"
              >
                评价
              </el-button>
              <span v-else-if="isReviewed(row)" class="muted small">已评价</span>
              <span v-else class="muted small">—</span>
            </div>
          </li>
        </ul>

        <el-pagination
          v-if="filtered.length > pageSize"
          v-model:current-page="page"
          background
          layout="prev, pager, next"
          :page-size="pageSize"
          :total="filtered.length"
        />
      </template>

      <EmptyState
        v-else
        :title="records.length ? '没有符合条件的申请' : '还没有借用记录'"
        :description="records.length ? '换个筛选条件，或去设备大厅申请一台设备' : '去设备大厅挑选一台设备，开启第一次实验'"
        action-text="去设备大厅"
        @action="router.push('/devices')"
      />
    </div>

    <ApplyDetailDrawer
      v-model="detailVisible"
      :record="currentRecord"
      :returning="returning"
      :pickup-loading-id="pickupLoadingId"
      @cancel="handleCancel"
      @pickup="handlePickup"
      @extend="openExtend"
      @return="handleReturn"
      @review="openReview"
    />

    <BookingExtendDialog
      v-model="extendVisible"
      :record="extendRecord"
      @success="handleDialogSuccess"
    />

    <BookingReviewDialog
      v-model="reviewVisible"
      :record="reviewRecord"
      @success="handleDialogSuccess"
    />
  </div>
</template>

<style scoped src="./applyRecord.css"></style>
