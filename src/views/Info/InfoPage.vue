<!-- 页脚信息页：关于平台 / 使用帮助 / 借用规则 / 隐私政策 -->
<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import EmptyState from '@/components/common/EmptyState.vue'
import { getPublicSettings } from '@/api/settings'

const route = useRoute()
const router = useRouter()

const settings = ref({
  max_borrow_days: 90,
  max_renew_days: 30,
  booking_advance_days: 30,
  max_active_bookings: 3
})

const PAGE_META = {
  about: {
    eyebrow: 'ABOUT',
    title: '关于平台',
    summary: '极光 · 实验室设备共享平台，让实验室设备被更高效、更安全地使用。'
  },
  help: {
    eyebrow: 'GUIDE',
    title: '使用帮助',
    summary: '从检索设备到归还评价，几步完成一次规范的设备借用。'
  },
  rules: {
    eyebrow: 'RULES',
    title: '借用规则',
    summary: '以下规则与平台实际校验保持一致，具体数值以实验室管理员的最新设置为准。'
  },
  privacy: {
    eyebrow: 'PRIVACY',
    title: '隐私政策',
    summary: '我们只收集完成设备借用所必需的信息，并尽力保护你的账号与数据安全。'
  }
}

const pageKey = computed(() => route.meta?.infoKey || '')
const meta = computed(() => PAGE_META[pageKey.value] || null)

const rulesSettings = computed(() => [
  `单次借用最长 ${settings.value.max_borrow_days} 天`,
  `单次续借最长 ${settings.value.max_renew_days} 天`,
  `最多可提前 ${settings.value.booking_advance_days} 天预约`,
  `同时进行中的申请最多 ${settings.value.max_active_bookings} 条`
])

const sections = computed(() => {
  if (pageKey.value === 'about') {
    return [
      {
        heading: '平台定位',
        paragraphs: [
          '平台面向高校实验室场景，把设备档案、库存、借用申请、审批、归还核验、维护工单与数据统计集中在同一套系统中，减少线下登记与反复沟通。'
        ]
      },
      {
        heading: '核心能力',
        items: [
          '设备大厅：按分类、关键词与可借状态检索设备，查看库存与借用日历。',
          '借用流程：在线提交申请，管理员审批后生成取件码，归还时由管理员核验。',
          '维护与报修：发现设备异常可提交报修，维修期间设备自动停止外借。',
          '数据看板：展示设备利用率、借用趋势与个人借用记录。'
        ]
      },
      {
        heading: '联系我们',
        paragraphs: [
          '平台由实验室管理中心负责运营。使用中遇到账号、审批或设备问题，请联系所在实验室管理员；紧急情况请直接前往实验室值班台。'
        ]
      }
    ]
  }

  if (pageKey.value === 'help') {
    return [
      {
        heading: '借用流程',
        items: [
          '登录后进入「设备大厅」，用关键词或分类找到需要的设备。',
          '打开设备详情，确认可借库存与借用日期后提交申请，并填写实验用途。',
          '等待管理员审核，可在「我的申请」查看进度；通过后会显示取件码。',
          '借期开始后到实验室取件，并在申请中确认取件。',
          '使用完毕后在申请中提交归还，凭归还码交由管理员核验。',
          '归还完成后可评价设备，按时归还与评价有助于积累信用分。'
        ]
      },
      {
        heading: '常见问题',
        items: [
          '申请一直待审核：管理员会按提交顺序处理，借期开始前仍未审核可联系管理员。',
          '忘记取件码：取件码用于核对记录，可在「我的申请」详情中随时查看。',
          '设备故障：先在申请中提交归还，再通过设备详情的报修入口反馈问题。',
          '需要延长借期：在借用中提交续借申请，等待管理员审核通过后生效。'
        ]
      }
    ]
  }

  if (pageKey.value === 'rules') {
    return [
      {
        heading: '借用额度',
        items: rulesSettings.value
      },
      {
        heading: '取件与归还',
        items: [
          '借期开始后才能确认取件，提前取件会被系统拒绝。',
          '取件码用于取件记录与核对，不作为系统强制校验条件。',
          '归还前需先确认取件，并在借用期内提交归还申请。',
          '归还码用于管理员核验设备状态，核验通过后本次借用结束。'
        ]
      },
      {
        heading: '逾期与信用',
        items: [
          '超过归还日期未归还即视为逾期，系统会发送站内提醒并扣减信用分。',
          '逾期次数或信用分达到管理员设置的阈值时，账号会被限制新的借用申请。',
          '按时归还并完成评价可以恢复和积累信用分。'
        ]
      }
    ]
  }

  if (pageKey.value === 'privacy') {
    return [
      {
        heading: '收集的信息',
        items: [
          '账号信息：姓名、学号 / 工号、院系、联系方式，用于身份识别与审批联系。',
          '借用信息：设备、借用时间、用途、归还与评价记录，用于流程管理与信用计算。',
          '登录与操作日志：用于账号安全审计和异常行为排查。'
        ]
      },
      {
        heading: '信息的使用',
        paragraphs: [
          '上述信息仅用于设备借用审批、逾期提醒、信用管理、设备维护与平台运行统计，不会用于与平台服务无关的商业用途。'
        ]
      },
      {
        heading: '信息的保护与保留',
        paragraphs: [
          '平台按最小必要原则保存数据，并对管理端操作进行审计。借用与信用记录会按实验室管理要求保留，超过保留期限后由管理员统一清理。'
        ]
      },
      {
        heading: '你的权利',
        paragraphs: [
          '你可以在个人中心查看和修改资料，也可以联系实验室管理员查询、更正或申请删除相关记录。账号注销与数据删除需经管理员审核。'
        ]
      }
    ]
  }

  return []
})


async function loadSettings() {
  try {
    const res = await getPublicSettings()
    if (res.code === 200 && res.data) {
      settings.value = { ...settings.value, ...res.data }
    }
  } catch {
    // 接口不可用时使用默认值，保证规则页可读
  }
}

onMounted(loadSettings)
</script>

<template>
  <div class="page-shell">
    <section v-if="meta" class="info-head">
      <span class="info-eyebrow">{{ meta.eyebrow }}</span>
      <h1>{{ meta.title }}</h1>
      <p>{{ meta.summary }}</p>
    </section>

    <div v-if="sections.length" class="info-sections">
      <section v-for="section in sections" :key="section.heading" class="card card-pad info-card">
        <h2>{{ section.heading }}</h2>
        <ul v-if="section.items" class="info-list">
          <li v-for="(item, index) in section.items" :key="index">{{ item }}</li>
        </ul>
        <p v-for="(text, index) in section.paragraphs || []" :key="`p-${index}`" class="info-text">
          {{ text }}
        </p>
      </section>
    </div>

    <div v-else class="card card-pad info-card">
      <EmptyState
        title="该页面内容正在整理中"
        description="我们还没有为这个页面准备内容，你可以先返回工作台继续使用平台。"
        action-text="返回工作台"
        @action="router.push('/homePage')"
      />
    </div>
  </div>
</template>

<style scoped>
.info-head {
  max-width: 780px;
  margin-bottom: 22px;
}

.info-eyebrow {
  display: inline-block;
  margin-bottom: 8px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.16em;
  color: var(--primary);
}

.info-head h1 {
  margin: 0 0 8px;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text-1);
}

.info-head p {
  margin: 0;
  font-size: 13px;
  line-height: 1.75;
  color: var(--text-2);
}

.info-sections {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 880px;
}

.info-card h2 {
  margin: 0 0 10px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}

.info-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 13px;
  line-height: 1.75;
  color: var(--text-2);
}

.info-list li::marker {
  color: var(--primary);
}

.info-text {
  margin: 0 0 10px;
  font-size: 13px;
  line-height: 1.85;
  color: var(--text-2);
}

.info-text:last-child {
  margin-bottom: 0;
}

@media (max-width: 820px) {
  .info-head h1 {
    font-size: 22px;
  }
}
</style>
