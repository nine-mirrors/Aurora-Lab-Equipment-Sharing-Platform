<!-- 管理端基础数据：平台公告 -->
<script setup>
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { MagicStick, Plus } from '@element-plus/icons-vue'
import {
  createAnnouncement,
  deleteAnnouncement,
  getAnnouncementList,
  updateAnnouncement
} from '@/api/Admin/base'
import { streamAnnouncement } from '@/api/ai'
import AppSkeleton from '@/components/common/AppSkeleton.vue'
import EmptyState from '@/components/common/EmptyState.vue'

const loading = ref(true)
const loadError = ref(false)
const list = ref([])
const dialogVisible = ref(false)
const saving = ref(false)
const editingId = ref(null)
const aiPrompt = ref('')
const aiLoading = ref(false)

const form = reactive({
  title: '',
  content: '',
  level: 'info',
  is_active: true
})

const levelMap = {
  info: { text: '通知', tone: 'info' },
  warning: { text: '提醒', tone: 'warning' },
  important: { text: '重要', tone: 'danger' }
}

function formatTime(input) {
  if (!input) return '-'
  return new Date(input).toLocaleString('zh-CN', { hour12: false })
}

async function load() {
  loading.value = true
  loadError.value = false
  try {
    const res = await getAnnouncementList()
    if (res.code !== 200) throw new Error(res.message || '加载失败')
    list.value = res.data?.list || []
  } catch {
    loadError.value = true
    list.value = []
  } finally {
    loading.value = false
  }
}

function openCreate() {
  editingId.value = null
  aiPrompt.value = ''
  Object.assign(form, { title: '', content: '', level: 'info', is_active: true })
  dialogVisible.value = true
}

// 流式 JSON 还没闭合时，用正则先把已写出的字段读出来，边生成边回填
function pickJsonString(text, key) {
  const match = text.match(new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`))
  if (!match) return ''
  return match[1]
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
}

function applyPartial(raw) {
  const title = pickJsonString(raw, 'title')
  const content = pickJsonString(raw, 'content')
  const level = (raw.match(/"level"\s*:\s*"([a-z]*)/) || [])[1] || ''

  if (title) form.title = title.slice(0, 60)
  if (content) form.content = content.slice(0, 300)
  if (['info', 'warning', 'important'].includes(level)) form.level = level
}

async function generateByAi() {
  const prompt = aiPrompt.value.trim()
  if (!prompt) {
    ElMessage.warning('先用一句话描述公告要点')
    return
  }
  if (aiLoading.value) return

  aiLoading.value = true
  let raw = ''
  let finished = false

  try {
    await streamAnnouncement({
      prompt,
      onEvent: event => {
        if (event.type === 'delta') {
          raw += event.content || ''
          applyPartial(raw)
          return
        }

        if (event.type === 'result' && event.data) {
          finished = true
          const data = event.data
          if (data.title) form.title = data.title
          if (data.content) form.content = data.content
          if (data.level) form.level = data.level

          if (data.notice) ElMessage.warning(data.notice)
          else ElMessage.success('已生成公告草稿，可继续修改')
          return
        }

        if (event.type === 'error') {
          throw new Error(event.message || '生成失败')
        }
      }
    })

    if (!finished) ElMessage.warning('生成中断，请重试')
  } catch (error) {
    ElMessage.error(error?.message || '生成失败，请稍后再试')
  } finally {
    aiLoading.value = false
  }
}

function openEdit(row) {
  editingId.value = row.id
  Object.assign(form, {
    title: row.title,
    content: row.content,
    level: row.level || 'info',
    is_active: Boolean(Number(row.is_active))
  })
  dialogVisible.value = true
}

async function save() {
  if (!form.title.trim()) {
    ElMessage.warning('请填写公告标题')
    return
  }
  if (!form.content.trim()) {
    ElMessage.warning('请填写公告内容')
    return
  }

  saving.value = true
  try {
    const payload = {
      title: form.title.trim(),
      content: form.content.trim(),
      level: form.level,
      is_active: form.is_active ? 1 : 0
    }
    const res = editingId.value
      ? await updateAnnouncement(editingId.value, payload)
      : await createAnnouncement(payload)

    if (res.code !== 200) {
      ElMessage.error(res.message || '保存失败')
      return
    }
    ElMessage.success(editingId.value ? '公告已更新' : '公告已发布')
    dialogVisible.value = false
    await load()
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '保存失败')
  } finally {
    saving.value = false
  }
}

async function toggleActive(row) {
  const next = Number(row.is_active) ? 0 : 1
  try {
    const res = await updateAnnouncement(row.id, { is_active: next })
    if (res.code !== 200) {
      ElMessage.error(res.message || '状态更新失败')
      return
    }
    row.is_active = next
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '状态更新失败')
  }
}

async function remove(row) {
  try {
    await ElMessageBox.confirm(`确定删除公告「${row.title}」吗？`, '删除公告', {
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
  } catch {
    return
  }

  try {
    const res = await deleteAnnouncement(row.id)
    if (res.code !== 200) {
      ElMessage.error(res.message || '删除失败')
      return
    }
    ElMessage.success('公告已删除')
    await load()
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '删除失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="manager">
    <div class="manager-head">
      <div>
        <h3>平台公告<span>共 {{ list.length }} 条</span></h3>
        <p>公告会显示在学生端数据看板，停用后不再对外展示。</p>
      </div>
      <el-button type="primary" @click="openCreate">
        <el-icon><Plus /></el-icon>
        发布公告
      </el-button>
    </div>

    <AppSkeleton v-if="loading" type="table" :rows="5" />

    <EmptyState
      v-else-if="loadError"
      tone="error"
      title="公告加载失败"
      description="网络或服务暂不可用，请重试"
      action-text="重新加载"
      @action="load"
    />

    <el-table v-else-if="list.length" :data="list">
      <el-table-column prop="title" label="标题" min-width="160" />
      <el-table-column label="级别" width="76">
        <template #default="{ row }">
          <el-tag :type="levelMap[row.level]?.tone || 'info'" size="small" effect="plain">
            {{ levelMap[row.level]?.text || '通知' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="内容" min-width="220">
        <template #default="{ row }">
          <span v-hover-tip="row.content ? { variant: 'card', eyebrow: '公告内容', text: row.content, placement: 'top' } : ''">{{ row.content }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="76">
        <template #default="{ row }">
          <el-switch
            :model-value="Boolean(Number(row.is_active))"
            @change="toggleActive(row)"
          />
        </template>
      </el-table-column>
      <el-table-column label="发布时间" width="176">
        <template #default="{ row }">{{ formatTime(row.published_at) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="132" align="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain @click="openEdit(row)">编辑</el-button>
          <el-button size="small" type="danger" plain @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <EmptyState v-else title="还没有公告" description="点击右上角发布第一条平台公告" />

    <el-dialog
      v-model="dialogVisible"
      :title="editingId ? '编辑公告' : '发布公告'"
      width="560px"
    >
      <div class="ai-draft">
        <span class="ai-draft-icon"><el-icon><MagicStick /></el-icon></span>
        <el-input
          v-model="aiPrompt"
          class="ai-draft-input"
          maxlength="200"
          clearable
          placeholder="一句话描述要点，例如：下周三下午停电检修，暂停设备借用"
          @keyup.enter="generateByAi"
        />
        <el-button type="primary" plain :loading="aiLoading" @click="generateByAi">
          AI 生成
        </el-button>
      </div>
      <p class="ai-tip">AI 会据此起草标题、级别与正文，填入后可继续手动修改。</p>

      <el-form label-position="top">
        <el-form-item label="公告标题" required>
          <el-input v-model="form.title" maxlength="60" show-word-limit placeholder="例如：实验室安全检查通知" />
        </el-form-item>
        <el-form-item label="公告级别">
          <el-select v-model="form.level" style="width: 100%">
            <el-option label="通知" value="info" />
            <el-option label="提醒" value="warning" />
            <el-option label="重要" value="important" />
          </el-select>
        </el-form-item>
        <el-form-item label="公告内容" required>
          <el-input
            v-model="form.content"
            type="textarea"
            :rows="4"
            maxlength="300"
            show-word-limit
            placeholder="填写公告正文"
          />
        </el-form-item>
        <el-form-item label="展示状态">
          <el-switch v-model="form.is_active" active-text="对外展示" inactive-text="暂不展示" />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.manager-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.manager-head h3 {
  margin: 0;
  font-size: 16px;
  color: var(--text-1);
}

.manager-head h3 span {
  margin-left: 8px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-3);
}

.manager-head p {
  margin: 5px 0 0;
  font-size: 12px;
  color: var(--text-3);
}

:deep(.el-table__row) {
  cursor: default;
}

.ai-draft {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px dashed color-mix(in srgb, var(--primary) 28%, var(--border));
  background: color-mix(in srgb, var(--primary) 5%, transparent);
}

.ai-draft-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 8px;
  color: var(--primary);
  background: var(--primary-soft);
  font-size: 14px;
}

.ai-draft-input {
  flex: 1;
  min-width: 0;
}

.ai-tip {
  margin: 6px 0 16px;
  font-size: 11.5px;
  color: var(--text-3);
}
</style>
