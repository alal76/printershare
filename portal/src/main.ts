// Beta test version v1.3.0
/**
 * Portal SPA entry point.
 *
 * Creates the Vue 3 application, installs Pinia (state stores under
 * `src/stores/`) and the Vue Router (`src/router/`), pulls in the global
 * Tailwind stylesheet and mounts the root `App.vue` on `#app` in
 * `index.html`. All data is fetched by stores/views from the Express
 * backend under `/api/v1/*` (served by `portal/server/`).
 */
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { router } from './router'
import App from './App.vue'
import './style.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
