<script setup>
import { computed, ref } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import AdminSidebar from '@/components/layout/AdminSidebar.vue'
import ThemeToggle from '@/components/common/ThemeToggle.vue'
import ParticleField from '@/components/common/ParticleField.vue'
import { searchShortcut } from '@/utils/platform.js'
import { useUiStore } from '@/stores/Ui'
import { useNotificationStore } from '@/stores/Notification'
import { useAiStore } from '@/stores/useAiStore'
import { Bell, MagicStick, Menu, Search } from '@element-plus/icons-vue'

const route = useRoute()
const ui = useUiStore()
const notificationStore = useNotificationStore()
const ai = useAiStore()

const mobileOpen = ref(false)

// 仅基础数据与系统数据保留整屏布局；设备 / 申请 / 维护 / 用户页恢复整页滚动，
// 表格随行数撑开，分页跟在列表下方，避免卡片内部再出现第二条滚动条
const FIT_ROUTES = new Set([
  '/admin/baseData',
  '/admin/systemData'
])
const isFitView = computed(() => FIT_ROUTES.has(route.path))

const title = computed(() => route.meta?.title || '管理后台')
const subtitle = computed(() => route.meta?.subtitle || '实验室设备共享与智能调度平台')
const today = new Date().toLocaleDateString('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'long'
})
</script>

<template>
  <div class="admin-layout" :class="{ 'fit-view': isFitView }">
    <div class="admin-aurora" aria-hidden="true">
      <span class="admin-glow g1"></span>
      <span class="admin-glow g2"></span>
      <ParticleField :density="24" />
    </div>

    <AdminSidebar :mobile-open="mobileOpen" @close="mobileOpen = false" />

    <div class="admin-main">
      <header class="admin-topbar">
        <button class="mobile-menu" type="button" aria-label="打开导航菜单" @click="mobileOpen = true">
          <el-icon><Menu /></el-icon>
        </button>

        <div class="title-box">
          <nav class="crumbs">
            <span>管理后台</span>
            <i>/</i>
            <strong>{{ title }}</strong>
          </nav>
          <div class="title-row">
            <h2>{{ title }}</h2>
            <span>{{ subtitle }}</span>
          </div>
        </div>

        <div class="topbar-right">
          <button class="topbar-search" type="button" @click="ui.openPalette()">
            <el-icon><Search /></el-icon>
            <span>搜索</span>
            <span class="kbd">{{ searchShortcut }}</span>
          </button>

          <button
            class="icon-btn ai-entry"
            type="button"
            v-hover-tip="{ text: '极光 AI 助手', placement: 'bottom' }"
            aria-label="打开极光 AI 助手"
            aria-haspopup="dialog"
            @click="ai.openDrawer()"
          >
            <el-icon><MagicStick /></el-icon>
          </button>

          <ThemeToggle />

          <button
            class="icon-btn"
            type="button"
            v-hover-tip="{ text: '通知中心', placement: 'bottom' }"
            aria-label="通知中心"
            @click="ui.openNotifications()"
          >
            <el-icon><Bell /></el-icon>
            <i v-if="notificationStore.unreadCount" class="badge">
              {{ notificationStore.unreadCount > 9 ? '9+' : notificationStore.unreadCount }}
            </i>
          </button>

          <span class="today">{{ today }}</span>
          <span class="status-dot">服务正常</span>
        </div>
      </header>

      <main id="main-content" class="admin-content" tabindex="-1">
        <div class="route-stage">
          <RouterView v-slot="{ Component }">
            <Transition name="route-view">
              <component :is="Component" :key="route.path" />
            </Transition>
          </RouterView>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.admin-layout {
  position: relative;
  display: flex;
  min-height: 100vh;
  isolation: isolate;
}

/* 整屏模式：除数据总览外的管理页撑满视口，页面级不出现滚动条 */
.admin-layout.fit-view {
  height: 100vh;
  min-height: 0;
  overflow: hidden;
}

.admin-aurora {
  position: fixed;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}

.admin-glow {
  position: absolute;
  border-radius: 999px;
  filter: blur(130px);
  opacity: 0.28;
  animation: drift 24s var(--ease-in-out) infinite;
}

.admin-glow.g1 {
  width: 520px;
  height: 520px;
  right: 2%;
  top: -12%;
  background: radial-gradient(circle, rgba(14, 124, 102, 0.5), transparent 68%);
}

.admin-glow.g2 {
  width: 460px;
  height: 460px;
  left: 18%;
  bottom: -18%;
  background: radial-gradient(circle, rgba(159, 191, 58, 0.38), transparent 68%);
  animation-delay: -10s;
}

:root.dark .admin-glow {
  opacity: 0.2;
}

.admin-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.admin-topbar {
  position: sticky;
  top: 0;
  z-index: 25;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 13px 30px;
  background: color-mix(in srgb, var(--bg-canvas) 74%, transparent);
  backdrop-filter: blur(20px) saturate(160%);
  -webkit-backdrop-filter: blur(20px) saturate(160%);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
}

.title-box {
  min-width: 0;
}

.crumbs {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: var(--text-3);
  margin-bottom: 1px;
  letter-spacing: 0.02em;
}

.crumbs i {
  font-style: normal;
  opacity: 0.5;
}

.crumbs strong {
  color: var(--primary);
  font-weight: 600;
}

.title-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.title-row h2 {
  margin: 0;
  font-size: 16.5px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text-1);
  white-space: nowrap;
}

.title-row span {
  font-size: 11.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.topbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}

.topbar-search {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 9px 0 11px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-3);
  font-size: 12px;
  cursor: pointer;
  transition: color var(--dur-fast) ease, background-color var(--dur-fast) ease,
    border-color var(--dur-fast) ease, transform var(--dur-press) ease;
}

.topbar-search:hover {
  color: var(--primary);
  border-color: color-mix(in srgb, var(--primary) 30%, var(--border));
}

.topbar-search:active {
  transform: scale(0.98);
}

.icon-btn {
  position: relative;
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  cursor: pointer;
  transition: color var(--dur-fast) ease, background-color var(--dur-fast) ease,
    border-color var(--dur-fast) ease, transform var(--dur-quick) var(--ease-out);
}

@media (hover: hover) and (pointer: fine) {
  .icon-btn:hover {
    color: var(--primary);
    border-color: color-mix(in srgb, var(--primary) 30%, var(--border));
    transform: translateY(-1px);
  }
}

.icon-btn:active {
  transform: scale(0.94);
}

.badge {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: linear-gradient(135deg, #ef9a86, #c95445);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  font-style: normal;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px solid var(--bg-canvas);
}

.today {
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.mobile-menu {
  display: none;
  width: 34px;
  height: 34px;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  cursor: pointer;
  flex: none;
}

/* 小屏悬浮球隐藏后，AI 入口收进顶栏 */
.ai-entry {
  display: none;
}

.admin-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.admin-layout.fit-view .admin-content {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.admin-layout.fit-view .route-stage {
  flex: 1 1 0;
  min-height: 0;
}

@media (max-width: 1100px) {
  .admin-topbar {
    padding: 12px 20px;
  }

  .today {
    display: none;
  }
}

@media (max-width: 820px) {
  /* 小屏内容无法压缩，恢复自然高度并允许页面滚动 */
  .admin-layout.fit-view {
    height: auto;
    min-height: 100vh;
    overflow: visible;
  }

  .admin-layout.fit-view .admin-content {
    overflow: visible;
  }

  .admin-layout.fit-view .route-stage {
    flex: 0 1 auto;
  }

  .admin-topbar {
    padding: 10px 16px;
    gap: 10px;
  }

  .mobile-menu {
    display: inline-flex;
    width: 40px;
    height: 40px;
  }

  .title-row span,
  .topbar-search span,
  .status-dot {
    display: none;
  }

  .topbar-search {
    width: 40px;
    height: 40px;
    padding: 0;
    justify-content: center;
  }

  .title-row h2 {
    font-size: 15px;
  }
}

@media (max-width: 700px) {
  /* 小屏隐藏面包屑，避免「管理后台 / 页面名」折行把顶栏撑高 */
  .crumbs {
    display: none;
  }

  .title-box {
    overflow: hidden;
  }

  .title-row h2 {
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }

  .ai-entry {
    display: inline-flex;
  }
}
</style>
