/**
 * v-hover-tip：自绘浮层提示，替代浏览器原生 title。
 * 用法：v-hover-tip="'退出登录'" 或 v-hover-tip="{ text: '通知中心', placement: 'bottom' }"；
 * 结构化卡片：v-hover-tip="{ variant: 'heatmap', eyebrow, title, rows: [{ label, value }] }"。
 * placement 支持 right（默认，跟随元素右侧）、left、top、bottom。
 */
const DELAY = 360
const GAP = 10
const VIEWPORT_PAD = 8

const tips = new WeakMap()

let tipEl = null
let showTimer = null
let activeEl = null
let listening = false

function ensureTip() {
  if (tipEl && document.body.contains(tipEl)) return tipEl

  tipEl = document.createElement('div')
  tipEl.className = 'app-hover-tip'
  tipEl.setAttribute('role', 'tooltip')
  document.body.appendChild(tipEl)
  return tipEl
}

function hideTip() {
  clearTimeout(showTimer)
  showTimer = null
  activeEl = null
  if (tipEl) tipEl.classList.remove('is-visible')
}

function bindGlobal() {
  if (listening) return
  listening = true
  // 页面或侧栏滚动、窗口缩放后提示位置会失效，直接收起
  window.addEventListener('scroll', hideTip, true)
  window.addEventListener('resize', hideTip)
}

function resolveConfig(value) {
  if (typeof value === 'string') return { text: value, placement: 'right' }
  return {
    text: value?.text || '',
    eyebrow: value?.eyebrow || '',
    title: value?.title || '',
    rows: Array.isArray(value?.rows) ? value.rows : [],
    variant: value?.variant || '',
    placement: value?.placement || 'right'
  }
}

function renderTip(tip, config) {
  if (config.variant) tip.dataset.variant = config.variant
  else delete tip.dataset.variant

  tip.replaceChildren()

  if (!config.title && !config.rows.length && !config.eyebrow) {
    tip.textContent = config.text
    return
  }

  if (config.eyebrow) {
    const eyebrow = document.createElement('div')
    eyebrow.className = 'app-hover-tip__eyebrow'
    eyebrow.textContent = config.eyebrow
    tip.appendChild(eyebrow)
  }

  if (config.title) {
    const title = document.createElement('div')
    title.className = 'app-hover-tip__title'
    title.textContent = config.title
    tip.appendChild(title)
  }

  if (config.text) {
    const body = document.createElement('div')
    body.className = 'app-hover-tip__body'
    body.textContent = config.text
    tip.appendChild(body)
  }

  if (config.rows.length) {
    const rows = document.createElement('div')
    rows.className = 'app-hover-tip__rows'
    config.rows.forEach((row) => {
      const item = document.createElement('div')
      item.className = 'app-hover-tip__row'

      const label = document.createElement('span')
      label.className = 'app-hover-tip__label'
      label.textContent = row?.label || ''

      const value = document.createElement('span')
      value.className = 'app-hover-tip__value'
      value.textContent = row?.value || ''

      item.append(label, value)
      rows.appendChild(item)
    })
    tip.appendChild(rows)
  }
}

function placeTip(el, value) {
  const config = resolveConfig(value)
  if (!config.text && !config.title && !config.rows.length) {
    hideTip()
    return
  }

  const tip = ensureTip()
  tip.classList.remove('is-visible')
  tip.style.visibility = 'hidden'
  renderTip(tip, config)

  const rect = el.getBoundingClientRect()
  const width = tip.offsetWidth
  const height = tip.offsetHeight
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight
  const { placement } = config

  let left = rect.right + GAP
  let top = rect.top + (rect.height - height) / 2
  let side = 'right'

  if (placement === 'left') {
    left = rect.left - width - GAP
    side = 'left'
  } else if (placement === 'top') {
    left = rect.left + (rect.width - width) / 2
    top = rect.top - height - GAP
    side = 'top'
    if (top < VIEWPORT_PAD) {
      top = rect.bottom + GAP
      side = 'bottom'
    }
  } else if (placement === 'bottom') {
    left = rect.left + (rect.width - width) / 2
    top = rect.bottom + GAP
    side = 'bottom'
    if (top + height > viewportH - VIEWPORT_PAD) {
      top = rect.top - height - GAP
      side = 'top'
    }
  } else if (left + width > viewportW - VIEWPORT_PAD) {
    // 默认右侧，空间不足时翻到左侧
    left = rect.left - width - GAP
    side = 'left'
  }

  left = Math.min(Math.max(VIEWPORT_PAD, left), viewportW - width - VIEWPORT_PAD)
  top = Math.min(Math.max(VIEWPORT_PAD, top), viewportH - height - VIEWPORT_PAD)

  tip.dataset.side = side
  tip.style.left = `${Math.round(left)}px`
  tip.style.top = `${Math.round(top)}px`
  tip.style.visibility = ''
  requestAnimationFrame(() => {
    if (activeEl === el) tip.classList.add('is-visible')
  })
}

export default {
  mounted(el, binding) {
    bindGlobal()
    tips.set(el, binding.value)

    const onEnter = () => {
      activeEl = el
      clearTimeout(showTimer)
      showTimer = setTimeout(() => {
        if (activeEl === el) placeTip(el, tips.get(el))
      }, DELAY)
    }
    const onLeave = () => {
      if (activeEl === el) hideTip()
    }
    const onFocus = () => {
      activeEl = el
      clearTimeout(showTimer)
      placeTip(el, tips.get(el))
    }
    const onBlur = () => {
      if (activeEl === el) hideTip()
    }
    const onClick = () => hideTip()

    el.addEventListener('mouseenter', onEnter)
    el.addEventListener('mouseleave', onLeave)
    el.addEventListener('focusin', onFocus)
    el.addEventListener('focusout', onBlur)
    el.addEventListener('click', onClick)

    el.__hoverTipHandlers = { onEnter, onLeave, onFocus, onBlur, onClick }
  },

  updated(el, binding) {
    tips.set(el, binding.value)
  },

  unmounted(el) {
    const handlers = el.__hoverTipHandlers
    if (handlers) {
      el.removeEventListener('mouseenter', handlers.onEnter)
      el.removeEventListener('mouseleave', handlers.onLeave)
      el.removeEventListener('focusin', handlers.onFocus)
      el.removeEventListener('focusout', handlers.onBlur)
      el.removeEventListener('click', handlers.onClick)
    }
    tips.delete(el)
    delete el.__hoverTipHandlers
    if (activeEl === el) hideTip()
  }
}
