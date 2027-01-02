<!-- Beta test version v1.3.0 -->
<template>
  <div class="min-h-screen bg-gradient-to-br from-primary-50 to-blue-100 flex items-center justify-center p-4">
    <div class="bg-white rounded-3xl shadow-xl w-full max-w-md p-6">
      <div class="flex items-center gap-3 mb-5">
        <div class="w-9 h-9 rounded-xl bg-primary-600 flex items-center justify-center">
          <LockIcon class="w-4 h-4 text-white" />
        </div>
        <div>
          <h1 class="text-lg font-semibold text-gray-900">
            Sign in to PrinterShare
          </h1>
          <p class="text-xs text-gray-500">
            Session authentication required
          </p>
        </div>
      </div>

      <form
        class="space-y-4"
        @submit.prevent="onSubmit"
      >
        <div>
          <label
            for="username"
            class="block text-xs font-medium text-gray-700 mb-1"
          >Username</label>
          <input
            id="username"
            v-model="username"
            type="text"
            autocomplete="username"
            class="w-full rounded-xl border-gray-200 text-sm"
            required
          />
        </div>

        <div>
          <label
            for="password"
            class="block text-xs font-medium text-gray-700 mb-1"
          >Password</label>
          <input
            id="password"
            v-model="password"
            type="password"
            autocomplete="current-password"
            class="w-full rounded-xl border-gray-200 text-sm"
            required
          />
        </div>

        <p
          v-if="error"
          class="text-xs text-red-600"
        >
          {{ error }}
        </p>

        <Button
          type="submit"
          class="w-full"
          :loading="loading"
        >
          Sign In
        </Button>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * Login page (route `/login`). Shown by the router guard when portal
 * authentication is enabled and there is no valid session.
 *
 * On mount it refreshes the auth state and, if auth is disabled or the user
 * is already logged in, redirects straight to `?next=` (default `/dashboard`).
 * On submit it calls `auth.login()` (→ `POST /api/v1/auth/login`, see
 * `stores/auth.ts`) and redirects to `?next=` on success; server errors
 * (bad credentials, rate limiting) are shown inline.
 *
 * Note: `?next=` always stays on this origin (no open redirect): SPA routes
 * go through `router.replace`; the server-side pages behind the nginx login
 * gate (`/scanner/…` scanservjs, `/escl/…`) are opened with a same-origin
 * `location.assign`, at most once per 10 s so a failing gate can't loop.
 */
import { ref, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { LockIcon } from 'lucide-vue-next'
import Button from '@/components/ui/Button.vue'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const router = useRouter()
const route = useRoute()

/** Server-side (non-SPA) pages nginx sends to /login?next=… */
const SERVER_PATH_RE = /^\/(scanner|escl)\/[^\\]*$/

/**
 * Go to `?next=` (default /dashboard) after login.
 * @param fresh true right after a successful login (always follow server paths)
 */
async function goNext(fresh: boolean): Promise<void> {
  const next = typeof route.query.next === 'string' ? route.query.next : '/dashboard'
  if (SERVER_PATH_RE.test(next) && !next.startsWith('//')) {
    const last = Number(sessionStorage.getItem('ps-login-next-at') || 0)
    if (fresh || Date.now() - last > 10_000) {
      sessionStorage.setItem('ps-login-next-at', String(Date.now()))
      window.location.assign(next)
      return
    }
    await router.replace('/dashboard')
    return
  }
  await router.replace(next)
}

const username = ref('admin')
const password = ref('')
const loading = ref(false)
const error = ref('')

onMounted(async () => {
  await auth.refresh()
  if (!auth.authEnabled || auth.authenticated) await goNext(false)
})

async function onSubmit() {
  loading.value = true
  error.value = ''
  try {
    await auth.login(username.value.trim(), password.value)
    await goNext(true)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}
</script>
