<!-- 设备缩略图：有上传图时显示图片，否则按分类显示可辨识的线性示意图 -->
<script setup>
import { computed } from 'vue'

const props = defineProps({
  category: { type: String, default: '' },
  image: { type: String, default: '' }
})

const ICONS = {
  em: [
    'M3 5h18v11H3z',
    'M6 11h2l1.4-3 2.2 6 1.4-3H18',
    'M9 20h6',
    'M12 16v4'
  ],
  pw: ['M13 2 5 13h5l-1 9 8-11h-5l1-9Z'],
  cn: [
    'M3 4h18v11H3z',
    'M9 20h6',
    'M12 15v5',
    'M7.5 9.5h2.2l1.3 2 1.3-2h2.2'
  ],
  es: [
    'M7 7h10v10H7z',
    'M10 3v4M14 3v4M10 17v4M14 17v4',
    'M3 10h4M3 14h4M17 10h4M17 14h4',
    'M10.5 10.5h3v3h-3z'
  ],
  op: [
    'M6 20h12',
    'M9 20a5 5 0 0 0 6.2-7.8',
    'M11 3h3.5v6H11z',
    'M12.8 9v3.2',
    'M7 16h5.5'
  ],
  mc: [
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
    'M12 2v3M12 19v3M2 12h3M19 12h3',
    'M4.9 4.9 7 7M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1'
  ],
  am: [
    'm12 3 8 4-8 4-8-4 8-4Z',
    'm4 12 8 4 8-4',
    'm4 17 8 4 8-4'
  ],
  ch: [
    'M9 3h6',
    'M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3',
    'M7.4 15h9.2'
  ],
  bio: [
    'M7 3c0 4 10 4 10 8s-10 4-10 8',
    'M17 3c0 4-10 4-10 8s10 4 10 8',
    'M8 7h8M8 15h8'
  ],
  av: [
    'M3 7h13v10H3z',
    'm16 11 5-3v8l-5-3',
    'M8 9.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z'
  ],
  uav: [
    'M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
    'M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
    'm7.4 7.4 8.2 8.2M16.6 7.4l-8.2 8.2',
    'M10.4 10.4h3.2v3.2h-3.2z'
  ],
  com: [
    'M12 21V9',
    'M8.6 5.6a4.8 4.8 0 0 1 6.8 0',
    'M6 3a9 9 0 0 1 12 0',
    'M9 21h6',
    'M12 7.8a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Z'
  ],
  env: [
    'M20 4C10 4 4 9 4 16c0 2 1 4 1 4 6 0 15-4 15-16Z',
    'M5 19c3-6 7-9 11-11'
  ],
  mat: [
    'M12 2v10',
    'm8 9 4 4 4-4',
    'M4 17h16M4 21h16'
  ],
  default: [
    'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z',
    'm4 7.5 8 4.5 8-4.5M12 12v9'
  ]
}

const KEYWORDS = [
  ['em', ['电子测量', '示波', '万用表', '信号源', '频谱']],
  ['pw', ['电源', '电气', '电池', 'ups']],
  ['cn', ['计算机', '网络', '服务器', '交换机']],
  ['es', ['嵌入式', '传感', '开发板', 'mcu']],
  ['op', ['光学', '显微', '激光', '光谱']],
  ['mc', ['机械', '加工', '铣', '扭矩']],
  ['am', ['增材', '3d 打印', '三维打印', '扫描']],
  ['ch', ['化学', 'ph', '离心', '天平']],
  ['bio', ['生物', 'pcr', '培养', '移液']],
  ['av', ['音视频', '相机', '摄像', '麦克风', '录音']],
  ['uav', ['无人机', '航拍', '测绘']],
  ['com', ['通信', '射频', '无线', 'lora', '蓝牙', '5g']],
  ['env', ['环境', '空气', '水质', '噪声', '辐射']],
  ['mat', ['材料', '硬度', '金相', '热分析']]
]

const iconKey = computed(() => {
  const name = String(props.category || '').toLowerCase()
  if (!name) return 'default'
  const hit = KEYWORDS.find(([, words]) => words.some(word => name.includes(word)))
  return hit ? hit[0] : 'default'
})

const paths = computed(() => ICONS[iconKey.value] || ICONS.default)
</script>

<template>
  <img
    v-if="image"
    :src="image"
    :alt="`${category || '设备'}分类示意图（AI 生成，非实拍）`"
    v-hover-tip="{ text: `${category || '设备'}分类示意图（AI 生成，非实拍）`, placement: 'top' }"
    class="thumb-img"
    loading="lazy"
    decoding="async"
  />
  <svg
    v-else
    class="thumb-svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-for="(d, index) in paths" :key="index" :d="d" />
  </svg>
</template>

<style scoped>
.thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.thumb-svg {
  width: 62%;
  height: 62%;
  display: block;
}
</style>
