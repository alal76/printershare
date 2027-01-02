// Beta test version v1.3.0
import { defineConfig } from 'vitest/config'
import vue  from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

/**
 * Vitest configuration for the **client** project (Vue components + stores).
 * Runs in jsdom so browser APIs are available.
 */
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    name:        'client',
    environment: 'jsdom',
    globals:     true,
    setupFiles:  ['tests/setup/client.ts'],
    include:     [
      'tests/unit/stores/**/*.{test,spec}.ts',
      'tests/unit/components/**/*.{test,spec}.ts',
    ],
    exclude: ['tests/e2e/**', 'node_modules/**'],
  },
})
