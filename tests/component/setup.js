import { config } from '@vue/test-utils'

// 组件测试不加载 Element Plus 全量插件，这里补齐图标相关组件，
// 避免挂载时出现 Failed to resolve component 警告；不影响被测组件实现。
const ElIconStub = {
  name: 'ElIcon',
  template: '<i class="el-icon-stub"><slot /></i>'
}

const WarningFilledStub = {
  name: 'WarningFilled',
  template: '<span class="warning-filled-stub" />'
}

config.global.components = {
  ...config.global.components,
  ElIcon: ElIconStub,
  WarningFilled: WarningFilledStub
}
