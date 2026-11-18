<!-- 公告详情：展示标题、发布时间与完整正文 -->
<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppSkeleton from '@/components/common/AppSkeleton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import { getAnnouncements } from '@/api/workspace'
import { ArrowLeft, Bell } from '@element-plus/icons-vue'

const route = useRoute()
const router = useRouter()

const loading = ref(true)
const loadError = ref('')
const announcements = ref([])

const LEVEL_TAG = { important: '重要', warning: '提醒', info: '公告' }

const current = computed(
  () => announcements.value.find(item => String(item.id) === String(route.params.id)) || null
)

const paragraphs = computed(() =>
  String(current.value?.content || '')
    .split(/\r?\n/)
    .map(item => item.trim())
    .filter(Boolean)
)

const publishedText = computed(() => {
  const date = new Date(current.value?.published_at)
  if (Number.isNaN(date.getTime())) return '发布时间未知'
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
})

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const res = await getAnnouncements()
    if (res.code !== 200) throw new Error(res.message || '公告加载失败')
    announcements.value = res.data?.list || []
  } catch {
    announcements.value = []
    loadError.value = '公告加载失败，请检查网络后重试'
  } finally {
    loading.value = false
  }
}

watch(
  () => route.params.id,
  () => {
    if (!loading.value) window.scrollTo({ top: 0 })
  }
)

onMounted(load)
</script>

<template>
  <div class="page-shell">
    <button class="back-link" type="button" @click="router.push('/homePage')">
      <el-icon><ArrowLeft /></el-icon>
      返回工作台
    </button>

    <div v-if="loading" class="card card-pad detail-card">
      <AppSkeleton type="text" :rows="6" />
    </div>

    <div v-else-if="loadError" class="card card-pad detail-card">
      <EmptyState
        tone="error"
        title="公告加载失败"
        :description="loadError"
        action-text="重新加载"
        @action="load"
      />
    </div>

    <article v-else-if="current" class="card card-pad detail-card">
      <header class="detail-head">
        <div class="detail-tags">
          <span class="notice-tag">{{ LEVEL_TAG[current.level] || '公告' }}</span>
          <span class="detail-author">{{ current.author || '实验室管理中心' }}</span>
        </div>
        <h1>{{ current.title || '未命名公告' }}</h1>
        <p class="detail-meta">
          <el-icon><Bell /></el-icon>
          发布于 {{ publishedText }}
        </p>
      </header>

      <div v-if="paragraphs.length" class="detail-body">
        <p v-for="(text, index) in paragraphs" :key="index">{{ text }}</p>
      </div>
      <div v-else class="detail-empty">
        该公告暂无正文内容，如有疑问请联系实验室管理中心。
      </div>
    </article>

    <div v-else class="card card-pad detail-card">
      <EmptyState
        tone="error"
        title="公告不存在或已下线"
        description="该公告可能已被删除或暂停展示，请返回工作台查看最新公告。"
        action-text="返回工作台"
        @action="router.push('/homePage')"
      />
    </div>
  </div>
</template>

<style scoped>
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  transition: color var(--dur-fast) ease, border-color var(--dur-fast) ease;
}

.back-link:hover {
  color: var(--primary);
  border-color: color-mix(in srgb, var(--primary) 30%, transparent);
}

.detail-card {
  max-width: 880px;
  margin: 0 auto;
}

.detail-head {
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border-soft);
}

.detail-tags {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.notice-tag {
  padding: 0 8px;
  border-radius: 999px;
  font-size: 10.5px;
  line-height: 20px;
  color: var(--violet);
  background: var(--violet-soft);
}

.detail-author {
  font-size: 12px;
  color: var(--text-3);
}

.detail-head h1 {
  margin: 0 0 10px;
  font-size: 24px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--text-1);
  letter-spacing: -0.01em;
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}

.detail-body {
  padding-top: 20px;
  font-size: 14px;
  line-height: 1.9;
  color: var(--text-2);
}

.detail-body p {
  margin: 0 0 14px;
  white-space: pre-wrap;
  word-break: break-word;
}

.detail-body p:last-child {
  margin-bottom: 0;
}

.detail-empty {
  margin-top: 20px;
  padding: 18px 16px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border);
  background: var(--bg-subtle);
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-3);
}

@media (max-width: 820px) {
  .detail-head h1 {
    font-size: 20px;
  }
}
</style>
