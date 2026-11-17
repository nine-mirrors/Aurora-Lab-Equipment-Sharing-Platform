// 平台判断：仅用于快捷键提示等纯展示场景
const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent

export const isMac = /Macintosh|Mac OS X/i.test(ua)

// 搜索面板快捷键：Mac 显示 ⌘K，其它平台显示 Ctrl K
export const searchShortcut = isMac ? '⌘K' : 'Ctrl K'
