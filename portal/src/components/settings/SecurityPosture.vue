<!-- Beta test version v1.3.0 -->
<!--
  SecurityPosture — the "current security posture" card on the Settings page.
  Reads GET /api/v1/security (read-only) and shows the pass/fail checks plus
  which guest capabilities are switched on. "Run security setup" opens
  /settings/security, which hosts the same StepSecurity component as the
  first-run wizard.
-->
<template>
  <Card data-testid="security-posture">
    <div class="flex items-center gap-3 mb-4">
      <div class="w-8 h-8 rounded-xl bg-red-50 flex items-center justify-center flex-shrink-0">
        <ShieldCheckIcon class="w-4 h-4 text-red-600" />
      </div>
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2">
          <h2 class="text-sm font-semibold text-gray-900">
            Security
          </h2>
          <StatusBadge
            v-if="data"
            :status="allOk ? 'ok' : 'warning'"
            :label="allOk ? 'Default-deny' : 'Needs attention'"
          />
        </div>
        <p class="text-xs text-gray-500 mt-0.5">
          Who can print, scan and open the shares.
        </p>
      </div>
    </div>

    <p
      v-if="error"
      class="text-xs text-red-600"
    >
      {{ error }}
    </p>
    <div
      v-else-if="data"
      class="space-y-3 text-xs"
    >
      <ul class="space-y-1">
        <li
          v-for="c in data.checks"
          :key="c.id"
          :class="c.ok ? 'text-gray-700' : 'text-amber-700 font-medium'"
        >
          {{ c.ok ? '✓' : '!' }} {{ c.label }}
        </li>
      </ul>
      <p class="text-gray-600">
        Allowed networks:
        <code>{{ data.settings.allowedNetworks.length ? data.settings.allowedNetworks.join(', ') : 'not set' }}</code>
      </p>
      <p class="text-gray-600">
        Guest access on:
        <span
          v-if="guestOn.length"
          class="text-amber-700"
        >{{ guestOn.join(', ') }}</span>
        <span v-else>none</span>
      </p>
      <p
        v-if="data.configuredAt"
        class="text-gray-400"
      >
        Last applied {{ new Date(data.configuredAt).toLocaleString() }}
      </p>
    </div>

    <div class="mt-4">
      <Button
        size="sm"
        data-testid="rerun-security"
        @click="router.push('/settings/security')"
      >
        Run security setup
      </Button>
    </div>
  </Card>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ShieldCheckIcon } from 'lucide-vue-next'
import Card from '@/components/ui/Card.vue'
import Button from '@/components/ui/Button.vue'
import StatusBadge from '@/components/ui/StatusBadge.vue'

interface Posture {
  configuredAt?: string
  settings: {
    allowedNetworks: string[]
    guestPrinting: boolean
    guestScanning: boolean
    sambaGuest: boolean
    nfsEnabled: boolean
    nfsReadOnly: boolean
    publicSetup: boolean
  }
  checks: Array<{ id: string; ok: boolean; label: string }>
}

const router = useRouter()
const data = ref<Posture | null>(null)
const error = ref('')

const allOk = computed(() => Boolean(data.value?.checks.every(c => c.ok)))
const guestOn = computed(() => {
  const s = data.value?.settings
  if (!s) return []
  return [
    s.guestPrinting && 'printing',
    s.guestScanning && 'scanning',
    s.sambaGuest && 'Samba',
    s.nfsEnabled && `NFS (${s.nfsReadOnly ? 'read-only' : 'read-write'})`,
    s.publicSetup && 'Drivers & setup page',
  ].filter((x): x is string => Boolean(x))
})

onMounted(async () => {
  try {
    const r = await fetch('/api/v1/security')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    data.value = await r.json() as Posture
  } catch (err) {
    error.value = `Could not load the security posture: ${err instanceof Error ? err.message : String(err)}`
  }
})
</script>
