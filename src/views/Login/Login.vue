<!-- 登录页：极光动态品牌区 + 分步入场 + 登录成功过场 -->
<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { DataLine, Key, Lock, Message, User } from '@element-plus/icons-vue'
import { login, loginByCode, sendLoginEmailCode } from '@/api/user'
import { getPublicStats } from '@/api/stats'
import { useUserStore } from '@/stores/useUserStore'
import BrandMark from '@/components/common/BrandMark.vue'
import ThemeToggle from '@/components/common/ThemeToggle.vue'
import ParticleField from '@/components/common/ParticleField.vue'

const REMEMBER_KEY = 'lab_remember_account'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()

const formRef = ref(null)
const codeFormRef = ref(null)
const loading = ref(false)
const remember = ref(true)
const success = ref(false)
const successName = ref('')

// 登录方式：密码登录 / 邮箱验证码登录
const mode = ref('password')
// 验证码重发冷却秒数，与后端 RESEND_INTERVAL 保持一致
const RESEND_SECONDS = 60
const sending = ref(false)
const countdown = ref(0)
let codeTimer = null

const parallax = reactive({ x: 0, y: 0 })

const form = reactive({
  account: '',
  password: ''
})

const codeForm = reactive({
  email: '',
  code: ''
})

const rules = {
  account: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }]
}

const codeRules = {
  email: [
    { required: true, message: '请输入邮箱', trigger: 'blur' },
    { type: 'email', message: '邮箱格式不正确', trigger: 'blur' }
  ],
  code: [
    { required: true, message: '请输入邮箱验证码', trigger: 'blur' },
    { pattern: /^\d{6}$/, message: '请输入 6 位数字验证码', trigger: 'blur' }
  ]
}

const demoAccounts = [
  { label: '学生演示', account: 'student', password: '123456', desc: '预约设备与查看申请', icon: 'User' },
  { label: '管理员演示', account: 'admin', password: '123456', desc: '审核申请与设备管理', icon: 'Setting' }
]

const features = [
  { title: '库存实时可见', text: '设备余量、分类与状态一屏掌握' },
  { title: '借用归还闭环', text: '申请、审批、归还全流程线上留痕' },
  { title: '数据驱动调度', text: '借用趋势与利用率看板辅助决策' }
]

const stats = ref([
  { value: '—', label: '台在册设备' },
  { value: '—', label: '类实验仪器' },
  { value: '—', label: '条借用记录' }
])

const brandStyle = computed(() => ({
  transform: `translate3d(${parallax.x}px, ${parallax.y}px, 0)`
}))

const inverseStyle = computed(() => ({
  transform: `translate3d(${-parallax.x * 0.6}px, ${-parallax.y * 0.6}px, 0)`
}))

let redirectTimer = null

function onMouseMove(event) {
  const cx = window.innerWidth / 2
  const cy = window.innerHeight / 2
  parallax.x = ((event.clientX - cx) / cx) * 14
  parallax.y = ((event.clientY - cy) / cy) * 12
}

function onMouseLeave() {
  parallax.x = 0
  parallax.y = 0
}

function fillDemo(item) {
  form.account = item.account
  form.password = item.password
  // 演示账号的邮箱同账号名，验证码登录模式下可直接使用
  codeForm.email = `${item.account}@lab.edu.cn`
  ElMessage.success(`已填入${item.label}账号`)
}

function switchMode(next) {
  if (mode.value === next) return
  mode.value = next
}

// 密码登录与验证码登录共用的成功处理：写入登录态、播放过场、按角色回跳
function completeLogin(user) {
  successName.value = user.name || user.account
  success.value = true

  const fallback = user.role === 'admin' ? '/admin/dashboard' : '/homePage'
  const target = typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/')
    ? route.query.redirect
    : fallback

  redirectTimer = setTimeout(() => {
    router.replace(target)
  }, 980)
}

async function handleLogin() {
  if (loading.value) return

  try {
    await formRef.value.validate()
  } catch {
    return
  }

  loading.value = true
  try {
    const res = await login(form)

    if (res.code !== 200) {
      ElMessage.error(res.message || '登录失败，请检查账号密码')
      return
    }

    userStore.setUser({
      token: res.data.token,
      role: res.data.user.role,
      userInfo: res.data.user
    })

    if (remember.value) {
      localStorage.setItem(REMEMBER_KEY, form.account)
    } else {
      localStorage.removeItem(REMEMBER_KEY)
    }

    completeLogin(res.data.user)
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '登录失败，请稍后重试')
  } finally {
    loading.value = false
  }
}

function clearCountdown() {
  if (codeTimer) {
    clearInterval(codeTimer)
    codeTimer = null
  }
  countdown.value = 0
}

function startCountdown() {
  clearCountdown()
  countdown.value = RESEND_SECONDS
  codeTimer = setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) clearCountdown()
  }, 1000)
}

async function handleSendCode() {
  if (sending.value || countdown.value > 0) return
  if (!codeForm.email.trim()) {
    ElMessage.warning('请输入邮箱')
    return
  }

  try {
    await codeFormRef.value.validateField('email')
  } catch {
    return
  }

  sending.value = true
  try {
    const res = await sendLoginEmailCode(codeForm.email.trim())
    if (res.code !== 200) {
      ElMessage.error(res.message || '验证码发送失败')
      return
    }

    const devCode = res.data?.devCode
    ElMessage.success(
      devCode
        ? `本次验证码：${devCode}（仅本机演示环境返回）`
        : res.message || '如果该邮箱已注册，验证码将发送至邮箱，请查收'
    )
    startCountdown()
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '验证码发送失败，请稍后重试')
  } finally {
    sending.value = false
  }
}

async function handleCodeLogin() {
  if (loading.value) return

  try {
    await codeFormRef.value.validate()
  } catch {
    return
  }

  loading.value = true
  try {
    const res = await loginByCode({
      email: codeForm.email.trim(),
      code: codeForm.code.trim()
    })

    if (res.code !== 200) {
      ElMessage.error(res.message || '登录失败，请检查邮箱验证码')
      return
    }

    userStore.setUser({
      token: res.data.token,
      role: res.data.user.role,
      userInfo: res.data.user
    })

    completeLogin(res.data.user)
  } catch (error) {
    ElMessage.error(error?.response?.data?.message || '登录失败，请稍后重试')
  } finally {
    loading.value = false
  }
}

function handleSubmit() {
  return mode.value === 'password' ? handleLogin() : handleCodeLogin()
}

async function loadStats() {
  try {
    const res = await getPublicStats()
    if (res.code !== 200 || !res.data) return
    stats.value = [
      { value: String(res.data.deviceCount ?? '—'), label: '台在册设备' },
      { value: String(res.data.categoryCount ?? '—'), label: '类实验仪器' },
      { value: String(res.data.bookingCount ?? '—'), label: '条借用记录' }
    ]
  } catch {
    // 统计失败不阻塞登录页展示
  }
}

onMounted(() => {
  const saved = localStorage.getItem(REMEMBER_KEY)
  if (saved) form.account = saved
  loadStats()
})

onBeforeUnmount(() => {
  clearTimeout(redirectTimer)
  clearCountdown()
})
</script>

<template>
  <div
    class="login-page"
    @mousemove="onMouseMove"
    @mouseleave="onMouseLeave"
  >
    <!-- 左侧品牌区 -->
    <section class="visual">
      <div class="visual-aurora" :style="brandStyle">
        <span class="blob blob-a"></span>
        <span class="blob blob-b"></span>
        <span class="blob blob-c"></span>
      </div>
      <div class="visual-grid"></div>
      <div class="visual-noise"></div>
      <ParticleField :density="54" class="visual-particles" />

      <div class="visual-content">
        <div class="visual-brand">
          <BrandMark :size="36" :mono="true" />
          <span>极光 · 实验室设备共享平台</span>
          <span class="version-tag">v2.1</span>
        </div>

        <h1 class="visual-title">
          <span class="line"><i>让每一台实验设备</i></span>
          <span class="line"><i>都被看见、<em>用起来</em></i></span>
        </h1>

        <p class="visual-desc">
          面向高校实验室的设备共享平台，把设备档案、借用审批与使用数据放在同一个工作台里。
        </p>

        <ul class="feature-list">
          <li v-for="(item, index) in features" :key="item.title" :style="{ animationDelay: `${0.42 + index * 0.1}s` }">
            <span class="feature-icon">
              <el-icon><DataLine /></el-icon>
            </span>
            <div>
              <strong>{{ item.title }}</strong>
              <small>{{ item.text }}</small>
            </div>
          </li>
        </ul>

        <div class="visual-stats">
          <div v-for="item in stats" :key="item.label">
            <b>{{ item.value }}</b>
            <span>{{ item.label }}</span>
          </div>
        </div>
      </div>

      <div class="float-card card-a" :style="inverseStyle">
        <span class="float-dot"></span>
        <div>
          <strong>设备可借余量</strong>
          <small>电子测量 · 光学仪器 · 3D 打印</small>
        </div>
        <b>489</b>
      </div>

      <div class="float-card card-b" :style="inverseStyle">
        <span class="float-ring"></span>
        <div>
          <strong>待审核申请</strong>
          <small>审核通过后生成 6 位取件码</small>
        </div>
        <b>11</b>
      </div>

      <div class="visual-footer">
        <span class="signal"><i></i>校园网统一身份认证</span>
        <span class="dot-sep"></span>
        <span>数据传输全程加密</span>
      </div>
    </section>

    <!-- 右侧表单区 -->
    <section class="form-side">
      <div class="form-topbar">
        <span class="service-state">
          <i></i>
          系统运行正常
        </span>
        <ThemeToggle />
      </div>

      <div class="form-wrap">
        <div class="form-head">
          <span class="eyebrow">WELCOME BACK</span>
          <h2>欢迎回来</h2>
          <p>登录后即可预约设备、查看借用进度</p>
        </div>

        <div class="login-tabs" :class="`is-${mode}`" role="tablist" aria-label="登录方式">
          <span class="login-tabs__thumb" aria-hidden="true"></span>
          <button
            id="tab-password"
            type="button"
            role="tab"
            class="login-tab"
            :class="{ active: mode === 'password' }"
            :aria-selected="mode === 'password'"
            aria-controls="pane-password"
            @click="switchMode('password')"
          >
            密码登录
          </button>
          <button
            id="tab-code"
            type="button"
            role="tab"
            class="login-tab"
            :class="{ active: mode === 'code' }"
            :aria-selected="mode === 'code'"
            aria-controls="pane-code"
            @click="switchMode('code')"
          >
            验证码登录
          </button>
        </div>

        <el-form
          v-if="mode === 'password'"
          id="pane-password"
          ref="formRef"
          :model="form"
          :rules="rules"
          label-position="top"
          class="login-form"
          role="tabpanel"
          aria-labelledby="tab-password"
          @submit.prevent="handleLogin"
        >
          <el-form-item label="账号" prop="account">
            <el-input
              v-model="form.account"
              size="large"
              placeholder="请输入学号或管理员账号"
              :prefix-icon="User"
              autocomplete="username"
              @keyup.enter="handleLogin"
            />
          </el-form-item>

          <el-form-item label="密码" prop="password">
            <el-input
              v-model="form.password"
              type="password"
              size="large"
              show-password
              placeholder="请输入登录密码"
              :prefix-icon="Lock"
              autocomplete="current-password"
              @keyup.enter="handleLogin"
            />
          </el-form-item>

          <div class="form-options">
            <el-checkbox v-model="remember">记住账号</el-checkbox>
            <router-link to="/forgetPassword" class="forgot">忘记密码？</router-link>
          </div>
        </el-form>

        <el-form
          v-else
          id="pane-code"
          ref="codeFormRef"
          :model="codeForm"
          :rules="codeRules"
          label-position="top"
          class="login-form"
          role="tabpanel"
          aria-labelledby="tab-code"
          @submit.prevent="handleCodeLogin"
        >
          <el-form-item label="邮箱" prop="email">
            <el-input
              v-model="codeForm.email"
              size="large"
              placeholder="请输入账号绑定的邮箱"
              :prefix-icon="Message"
              autocomplete="email"
              @keyup.enter="handleCodeLogin"
            />
          </el-form-item>

          <el-form-item label="邮箱验证码" prop="code">
            <div class="code-row">
              <el-input
                v-model="codeForm.code"
                size="large"
                maxlength="6"
                inputmode="numeric"
                placeholder="6 位数字验证码"
                :prefix-icon="Key"
                autocomplete="one-time-code"
                @keyup.enter="handleCodeLogin"
              />
              <button
                type="button"
                class="code-btn"
                :disabled="sending || countdown > 0"
                @click="handleSendCode"
              >
                {{ countdown > 0 ? `${countdown}s 后重发` : sending ? '发送中…' : '获取验证码' }}
              </button>
            </div>
          </el-form-item>

          <p class="code-hint">验证码 10 分钟内有效；未注册的邮箱不会收到邮件。</p>
        </el-form>

        <button type="button" class="login-btn" :class="{ loading }" :disabled="loading" @click="handleSubmit">
          <span v-if="!loading" class="btn-text">
            登 录
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none">
              <path d="M4 10h11M11 5l5 5-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <span v-else class="btn-loading">
            <i class="btn-spinner"></i>
            正在验证身份…
          </span>
          <i class="btn-shine"></i>
        </button>

        <div class="demo-box">
          <div class="demo-title">
            <span>演示账号 · 点击直接填入</span>
            <span class="demo-line"></span>
          </div>
          <div class="demo-list">
            <button
              v-for="item in demoAccounts"
              :key="item.account"
              type="button"
              class="demo-item"
              @click="fillDemo(item)"
            >
              <span class="demo-icon">
                <el-icon><component :is="item.icon" /></el-icon>
              </span>
              <span class="demo-copy">
                <strong>{{ item.label }}</strong>
                <span>{{ item.account }} / {{ item.password }}</span>
                <small>{{ item.desc }}</small>
              </span>
              <el-icon class="demo-arrow"><ArrowRight /></el-icon>
            </button>
          </div>
        </div>

        <p class="register-link">
          还没有账号？
          <router-link to="/register">立即注册</router-link>
        </p>
      </div>

      <div class="form-footer">
        <span>© {{ new Date().getFullYear() }} AURORA LAB</span>
        <span class="foot-links">
          <a href="#help">帮助</a>
          <a href="#privacy">隐私</a>
          <a href="#status">状态</a>
        </span>
      </div>
    </section>

    <!-- 登录成功过场 -->
    <Transition name="success">
      <div v-if="success" class="success-overlay">
        <span class="success-ripple r1"></span>
        <span class="success-ripple r2"></span>
        <span class="success-ripple r3"></span>
        <div class="success-card">
          <span class="success-check">
            <svg viewBox="0 0 52 52" fill="none">
              <circle cx="26" cy="26" r="24" stroke="currentColor" stroke-width="2" opacity="0.25" />
              <path d="M15 27l7.5 7.5L38 19" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" class="tick" />
            </svg>
          </span>
          <strong>欢迎回来，{{ successName }}</strong>
          <small>正在为你加载工作台…</small>
          <span class="success-loader"><i></i></span>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped src="./Login.css"></style>
