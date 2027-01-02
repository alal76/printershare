<!-- Beta test version v1.3.0 -->
<template>
  <header class="h-14 border-b border-gray-100 bg-white flex items-center justify-between gap-2 px-4 lg:px-8 flex-shrink-0">
    <h1 class="text-base font-semibold text-gray-900 truncate min-w-0">
      {{ title ?? currentTitle }}
    </h1>

    <div class="flex items-center gap-2 flex-shrink-0">
      <!-- Printer / scanner switched off or disconnected (from printershare-doctor) -->
      <span
        v-for="d in offlineDevices"
        :key="d.key"
        class="hidden sm:inline text-xs text-yellow-700 bg-yellow-50 border border-yellow-200 rounded px-2 py-0.5"
        :title="d.message"
      >{{ d.label }}</span>
      <!-- Service status dots -->
      <div
        v-for="(svc, key) in topServices"
        :key="key"
        :title="svc.message ? `${String(key)}: ${svc.message}` : String(key)"
        class="w-2 h-2 rounded-full"
        :class="dotClass(svc.status)"
      ></div>
      <!-- Settings link (phones; tablets/desktop have it in the rail/sidebar) -->
      <RouterLink
        to="/settings"
        class="md:hidden p-1.5 text-gray-500 hover:text-gray-900"
        aria-label="Settings"
      >
        <SettingsIcon class="w-5 h-5" />
      </RouterLink>
      <button
        v-if="auth.authEnabled"
        type="button"
        class="p-1.5 text-gray-500 hover:text-gray-900"
        title="Sign out"
        @click="onLogout"
      >
        <LogOutIcon class="w-5 h-5" />
      </button>
    </div>
  </header>
</template>

<script setup lang="ts">
/**
 * Top header bar: page title (prop `title`, else derived from the route),
 * banners for printer/scanner reported offline by printershare-doctor,
 * status dots for the first five services, a mobile Settings link and a
 * Logout button (only when auth is enabled).
 *
 * Reads health from the system store (no fetching of its own); logout calls
 * `auth.logout()` (→ `POST /api/v1/auth/logout`) then goes to `/login`.
 */
import { computed }     from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { SettingsIcon, LogOutIcon } from 'lucide-vue-next'
import { useSystemStore } from '@/stores/system'
import { useAuthStore } from '@/stores/auth'

defineProps<{ title?: string }>()

const route  = useRoute()
const router = useRouter()
const system = useSystemStore()
const auth = useAuthStore()

const routeTitles: Record<string, string> = {
  '/dashboard': 'Dashboard',
  '/devices':   'Devices',
  '/scan':      'Scan',
  '/print':     'Print',
  '/sharing':   'Sharing',
  '/docs':      'Documents',
  '/sites':     'Sites',
  '/setup':     'Drivers & setup',
  '/help':      'Remote use & help',
  '/settings':  'Settings',
}
const currentTitle = computed(() => routeTitles[route.path] ?? 'PrinterShare')

const topServices = computed(() => {
  const svcs = system.health?.services ?? {}
  return Object.fromEntries(Object.entries(svcs).slice(0, 5))
})

const offlineDevices = computed(() => {
  const svcs = system.health?.services ?? {}
  const labels: Record<string, string> = { printer: 'Printer off / disconnected', scanner: 'Scanner unavailable' }
  return (['printer', 'scanner'] as const)
    .filter(k => svcs[k]?.status === 'offline')
    .map(k => ({ key: k, label: labels[k], message: svcs[k]?.message ?? '' }))
})

function dotClass(status: string) {
  return {
    'bg-green-500':  status === 'ok',
    'bg-red-500':    status === 'error',
    'bg-yellow-400': status === 'offline',
    'bg-gray-300':   !status || status === 'unknown',
  }
}

async function onLogout() {
  await auth.logout()
  await router.push('/login')
}
</script>
