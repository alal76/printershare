// Beta test version v1.3.0
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      // scanservjs lives under /scanner/ (nginx strips the prefix); /scan is
      // the portal's own SPA route and must not be proxied.
      '/scanner': { target: 'http://localhost:8080', rewrite: (p: string) => p.replace(/^\/scanner/, '') },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['vue', 'vue-router', 'pinia'],
          icons: ['lucide-vue-next'],
        },
      },
    },
  },
})
