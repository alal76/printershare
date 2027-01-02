// Beta test version v1.3.0
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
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
    // Vite 8 bundles with Rolldown: the object form of rollupOptions.output.manualChunks
    // is gone; named code-splitting groups do the same job.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor', test: /node_modules[\\/](vue|@vue|vue-router|pinia)[\\/]/ },
            { name: 'icons',  test: /node_modules[\\/]lucide-vue-next[\\/]/ },
          ],
        },
      },
    },
  },
})
