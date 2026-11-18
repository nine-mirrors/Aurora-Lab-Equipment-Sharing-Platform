<script setup>
import { computed, ref, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import AppHeader from '@/components/layout/AppHeader.vue'
import BrandMark from '@/components/common/BrandMark.vue'
import ParticleField from '@/components/common/ParticleField.vue'
import { useUserStore } from '@/stores/useUserStore'
import { getOverview } from '@/api/stats'
import { useDismissibleNotice } from '@/composables/useDismissibleNotice'

const route = useRoute()
const userStore = useUserStore()

// 学生端统一使用整页滚动，卡片高度随内容撑开
const FIT_ROUTES = new Set()
const isFitView = computed(() => FIT_ROUTES.has(route.path))

const isBlacklisted = computed(() => Boolean(userStore.userInfo?.blacklisted))
const blacklistReason = computed(
  () => userStore.userInfo?.blacklist_reason || '请联系实验室管理员了解详情'
)

// 信用受限提示：按用户记住关闭状态，信用分 / 逾期数变化后重新提示
const overdueCount = ref(0)
const noticeKey = computed(() =>
  userStore.userInfo?.id ? `credit-restriction:${userStore.userInfo.id}` : ''
)
const noticeFingerprint = computed(() => {
  const user = userStore.userInfo || {}
  return [
    user.blacklisted ? 1 : 0,
    user.credit_score ?? '',
    overdueCount.value,
    user.blacklisted_at || ''
  ].join('|')
})
const { dismissed: restrictionDismissed, dismiss: dismissRestriction } =
  useDismissibleNotice(noticeKey, noticeFingerprint)

watch(
  isBlacklisted,
  async value => {
    if (!value) {
      overdueCount.value = 0
      return
    }
    try {
      const res = await getOverview()
      overdueCount.value = Number(res?.data?.mine?.overdue) || 0
    } catch {
      overdueCount.value = 0
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="student-layout" :class="{ 'fit-view': isFitView }">
    <div class="layout-aurora" aria-hidden="true">
      <span class="glow glow-a"></span>
      <span class="glow glow-b"></span>
      <span class="grid-mask"></span>
      <ParticleField :density="30" class="layout-particles" />
    </div>

    <AppHeader />

    <main id="main-content" class="layout-main" tabindex="-1">
      <div v-if="isBlacklisted && !restrictionDismissed" class="blacklist-banner">
        <span class="banner-icon"><el-icon><WarningFilled /></el-icon></span>
        <div class="banner-copy">
          <strong>账号借用权限已受限</strong>
          <span>{{ blacklistReason }}。你仍可查看设备与历史记录，但无法提交新的借用或续借申请。</span>
        </div>
        <div class="banner-actions">
          <router-link to="/student/profile" class="banner-link">查看详情</router-link>
          <button type="button" class="banner-dismiss" @click="dismissRestriction">我知道了</button>
          <button
            type="button"
            class="banner-close"
            aria-label="关闭信用受限提示"
            @click="dismissRestriction"
          >
            <el-icon><Close /></el-icon>
          </button>
        </div>
      </div>

      <div class="route-stage">
        <RouterView v-slot="{ Component }">
          <Transition name="route-view">
            <component :is="Component" :key="route.path" />
          </Transition>
        </RouterView>
      </div>
    </main>

    <footer class="app-footer">
      <div class="footer-inner">
        <div class="footer-brand">
          <BrandMark :size="28" :glow="false" />
          <span>极光 · 实验室设备共享平台</span>
        </div>
        <div class="footer-links">
          <router-link to="/about">关于平台</router-link>
          <router-link to="/help">使用帮助</router-link>
          <router-link to="/rules">借用规则</router-link>
          <router-link to="/privacy">隐私政策</router-link>
        </div>
        <div class="footer-meta">
          <span class="status-dot">平台运行正常</span>
          <span class="copyright">© {{ new Date().getFullYear() }} AURORA LAB</span>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.student-layout {
  position: relative;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  isolation: isolate;
}

.layout-aurora {
  position: fixed;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}

.glow {
  position: absolute;
  border-radius: 999px;
  filter: blur(120px);
  opacity: 0.34;
  animation: drift 22s var(--ease-in-out) infinite;
}

.glow-a {
  width: 520px;
  height: 520px;
  left: -140px;
  top: 8%;
  background: radial-gradient(circle, rgba(14, 124, 102, 0.5), transparent 68%);
}

.glow-b {
  width: 460px;
  height: 460px;
  right: -120px;
  top: 46%;
  background: radial-gradient(circle, rgba(159, 191, 58, 0.4), transparent 68%);
  animation-delay: -8s;
}

:root.dark .glow {
  opacity: 0.24;
}

.grid-mask {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(color-mix(in srgb, var(--border) 46%, transparent) 1px, transparent 1px),
    linear-gradient(90deg, color-mix(in srgb, var(--border) 46%, transparent) 1px, transparent 1px);
  background-size: 64px 64px;
  mask-image: radial-gradient(ellipse 90% 60% at 50% 0%, #000 0%, transparent 76%);
  opacity: 0.5;
}

.layout-main {
  flex: 1;
  /* 不再强制 main 撑满整屏，避免叠加页脚后总高度超出视口产生整页滚动 */
}

/* 整屏模式：内容区固定为视口高度，页面级不出现滚动条 */
.student-layout.fit-view {
  height: 100vh;
  min-height: 0;
  overflow: hidden;
}

.student-layout.fit-view .layout-main {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.student-layout.fit-view .route-stage {
  flex: 1 1 0;
  min-height: 0;
}

.student-layout.fit-view .blacklist-banner {
  flex: none;
}

.student-layout.fit-view .app-footer {
  flex: none;
}

@media (max-width: 820px) {
  /* 小屏内容无法压缩，恢复自然滚动 */
  .student-layout.fit-view {
    height: auto;
    min-height: 100vh;
    overflow: visible;
  }

  .student-layout.fit-view .route-stage {
    flex: 0 1 auto;
  }
}

.blacklist-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  margin-bottom: 18px;
  border-radius: var(--radius-md);
  border: 1px solid color-mix(in srgb, var(--red) 24%, transparent);
  background:
    radial-gradient(300px 100px at 0% 0%, color-mix(in srgb, var(--red) 10%, transparent), transparent 70%),
    var(--red-soft);
  box-shadow: var(--shadow-xs);
  animation: fade-up 0.4s var(--ease-out) both;
}

.banner-icon {
  width: 34px;
  height: 34px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  color: var(--red);
  background: color-mix(in srgb, var(--red) 12%, transparent);
  font-size: 16px;
}

.banner-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.banner-copy strong {
  font-size: 12.5px;
  color: var(--red);
}

.banner-copy span {
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-2);
}

.banner-link {
  flex: none;
  font-size: 11.5px;
  color: var(--red);
  text-decoration: none;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--red) 22%, transparent);
  background: color-mix(in srgb, var(--red) 6%, transparent);
}

.banner-link:hover {
  background: color-mix(in srgb, var(--red) 12%, transparent);
}

.banner-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

.banner-dismiss,
.banner-close {
  flex: none;
  color: var(--text-2);
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  transition: color 0.16s ease, background 0.16s ease, border-color 0.16s ease;
}

.banner-dismiss {
  padding: 5px 9px;
  border-radius: 8px;
  font-size: 11.5px;
}

.banner-dismiss:hover,
.banner-close:hover {
  color: var(--red);
  border-color: color-mix(in srgb, var(--red) 20%, transparent);
  background: color-mix(in srgb, var(--red) 8%, transparent);
}

.banner-close {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  font-size: 13px;
}

.app-footer {
  border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  background: color-mix(in srgb, var(--bg-elevated) 54%, transparent);
  backdrop-filter: blur(12px);
}

.footer-inner {
  max-width: 1480px;
  margin: 0 auto;
  padding: 20px 34px 24px;
  display: flex;
  align-items: center;
  gap: 24px;
  flex-wrap: wrap;
}

.footer-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-2);
  font-weight: 500;
}

.footer-links {
  display: flex;
  gap: 18px;
  font-size: 12px;
}

.footer-links a {
  color: var(--text-3);
}

.footer-links a:hover {
  color: var(--primary);
}

.footer-meta {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 18px;
  font-size: 11.5px;
  color: var(--text-3);
}

.copyright {
  font-family: var(--font-mono);
  letter-spacing: 0.08em;
  font-size: 10.5px;
}

@media (max-width: 900px) {
  .footer-inner {
    padding: 18px 16px 22px;
    gap: 14px;
  }

  .footer-links {
    order: 3;
    width: 100%;
    flex-wrap: wrap;
    gap: 4px 16px;
  }

  .footer-links a {
    min-height: 40px;
    display: inline-flex;
    align-items: center;
  }

  .footer-meta {
    margin-left: auto;
  }

  .copyright {
    display: none;
  }

  .banner-link {
    min-height: 40px;
    display: inline-flex;
    align-items: center;
  }

  .blacklist-banner {
    flex-wrap: wrap;
  }

  .banner-actions {
    margin-left: auto;
  }

  .banner-dismiss,
  .banner-close {
    min-height: 40px;
    min-width: 40px;
  }
}
</style>
