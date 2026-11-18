import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  test: {
    environment: 'jsdom',
    include: ['tests/component/**/*.spec.js'],
    setupFiles: ['tests/component/setup.js'],
    reporters: 'default',
    fileParallelism: false,
    maxWorkers: 1,
    isolate: false
  }
})
