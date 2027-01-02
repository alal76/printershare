<!--
  SitesView — route `/sites` ("Sites"). Satellite sites: small boxes at other
  houses/offices on the same tailnet that re-announce this site's printers
  and scanner on their LAN and relay the traffic here (docs/satellite.md).

  - "Add satellite" creates a one-time pairing token (15 min) and shows the
    two lines to put into the satellite's environment;
  - each satellite card shows online state, last contact, version, what it
    announces, its relays, and the printers it shares back, each with a
    one-click "Add as queue" (CUPS queue here → the satellite's relay);
  - "Remove" revokes the satellite's credentials.

  API: GET /api/v1/satellites (polled every 15 s), POST /pairing-tokens,
  DELETE /:id, POST /:id/printers/:printerId/queue.
-->
<template>
  <AppShell title="Sites">
    <div class="max-w-3xl mx-auto space-y-6">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <p class="text-sm text-gray-500 min-w-0 flex-1">
          A satellite is a small always-on Linux box (a Raspberry Pi is enough) at another location on your
          tailnet. It makes this site's printers and scanner appear on its local network and can share its own
          printers back. Setup and security details: <span class="font-mono">docs/satellite.md</span>.
        </p>
        <Button
          data-testid="add-satellite"
          :loading="creating"
          @click="createToken"
        >
          Add satellite
        </Button>
      </div>

      <p
        v-if="loadError"
        class="text-sm text-red-600"
      >
        {{ loadError }}
      </p>

      <p
        v-if="data && !data.mainHost"
        class="text-xs text-amber-800 bg-amber-50 rounded-lg p-3"
        data-testid="no-tailscale"
      >
        This server has no Tailscale name yet. Connect Tailscale (Settings) or set PRINTERSHARE_TAILSCALE_HOST,
        because satellites reach this site over the tailnet.
      </p>

      <p
        v-if="data && data.pendingTokens.length"
        class="text-xs text-gray-500"
      >
        {{ data.pendingTokens.length }} pairing token(s) waiting to be used.
      </p>

      <Card
        v-if="data && data.satellites.length === 0"
        data-testid="no-satellites"
      >
        <p class="text-sm text-gray-600">
          No satellites yet. Click <b>Add satellite</b> to pair one.
        </p>
      </Card>

      <Card
        v-for="s in data?.satellites ?? []"
        :key="s.id"
        data-testid="satellite-card"
      >
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold text-gray-900 break-words">
              {{ s.label || s.name }}
              <span
                v-if="s.label"
                class="font-normal text-gray-500"
              >({{ s.name }})</span>
            </h2>
            <p class="text-xs text-gray-500 break-all">
              {{ s.address }} · v{{ s.version || '?' }} · last contact {{ ago(s.lastSeen) }}
            </p>
          </div>
          <StatusBadge
            :status="s.online ? 'ok' : 'offline'"
            :label="s.online ? 'Online' : 'Offline'"
            :data-testid="`satellite-state-${s.id}`"
          />
        </div>

        <div class="mt-3 grid gap-3 sm:grid-cols-2 text-xs text-gray-600">
          <div class="min-w-0">
            <p class="font-medium text-gray-700 mb-1">
              Announces on its network
            </p>
            <ul
              class="space-y-0.5"
              data-testid="satellite-announces"
            >
              <li
                v-for="q in s.report.announced.printers"
                :key="q"
                class="break-all"
              >
                Printer {{ q }}
              </li>
              <li v-if="s.report.announced.scanner">
                Scanner (eSCL)
              </li>
              <li
                v-if="!s.report.announced.printers.length && !s.report.announced.scanner"
                class="text-gray-400"
              >
                nothing yet
              </li>
            </ul>
          </div>
          <div class="min-w-0">
            <p class="font-medium text-gray-700 mb-1">
              Relays
            </p>
            <ul class="space-y-0.5">
              <li
                v-for="r in s.report.relays"
                :key="r.name"
                class="break-all"
              >
                <span :class="r.ok ? 'text-green-700' : 'text-red-600'">●</span>
                {{ r.name }} :{{ r.port }} · {{ r.connections }} conn.
                <span
                  v-if="r.lastError"
                  class="text-red-600"
                > · {{ r.lastError }}</span>
              </li>
              <li
                v-if="!s.report.relays.length"
                class="text-gray-400"
              >
                none reported
              </li>
            </ul>
          </div>
        </div>

        <div class="mt-3 text-xs text-gray-600">
          <p class="font-medium text-gray-700 mb-1">
            Printers shared back to this site
          </p>
          <ul class="space-y-2">
            <li
              v-for="p in s.report.shared"
              :key="p.id"
              class="flex flex-wrap items-center gap-2 justify-between rounded-lg bg-gray-50 p-2"
              data-testid="shared-printer"
            >
              <div class="min-w-0">
                <p class="text-gray-900 break-words">
                  {{ p.name }}
                  <span class="text-gray-500">{{ p.model }}</span>
                </p>
                <p class="text-gray-500 break-all">
                  {{ p.online ? `found at ${p.address}` : 'not found on its network right now' }} · relay :{{ p.relayPort }}
                </p>
              </div>
              <span
                v-if="s.queues[p.id]"
                class="text-green-700"
              >Queue {{ s.queues[p.id] }}</span>
              <Button
                v-else
                size="sm"
                variant="secondary"
                :loading="adding === `${s.id}/${p.id}`"
                :data-testid="`add-queue-${p.id}`"
                @click="addQueue(s.id, p.id)"
              >
                Add as queue
              </Button>
            </li>
            <li
              v-if="!s.report.shared.length"
              class="text-gray-400"
            >
              none (set SATELLITE_SHARED_PRINTERS on the satellite)
            </li>
          </ul>
          <p
            v-if="s.report.discovered.length"
            class="mt-2 text-gray-500 break-words"
          >
            Also seen on its network: {{ s.report.discovered.map(d => d.name).join(', ') }}
          </p>
        </div>

        <div class="mt-3 flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            :data-testid="`remove-${s.id}`"
            @click="remove(s)"
          >
            Remove
          </Button>
        </div>
      </Card>
    </div>

    <Modal
      v-model="showToken"
      title="Pair a satellite"
    >
      <div
        v-if="token"
        class="space-y-3 text-sm text-gray-600"
        data-testid="pairing-dialog"
      >
        <p>
          Put these lines into the satellite's environment
          (<span class="font-mono">/etc/printershare/satellite.env</span>, or the <span class="font-mono">.env</span>
          next to <span class="font-mono">docker-compose.satellite.yml</span>) and start it. The token works once
          and expires {{ expiresIn }}.
        </p>
        <pre
          class="font-mono text-xs bg-gray-900 text-gray-100 rounded-lg p-3 whitespace-pre-wrap break-all"
          data-testid="pairing-env"
        >{{ token.env }}</pre>
        <Button
          size="sm"
          variant="secondary"
          @click="copyEnv"
        >
          Copy
        </Button>
        <p class="text-xs text-gray-500">
          After pairing, the satellite receives its own long-lived secret; the token is then useless.
        </p>
      </div>
    </Modal>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import AppShell from '@/components/layout/AppShell.vue'
import Card from '@/components/ui/Card.vue'
import Button from '@/components/ui/Button.vue'
import Modal from '@/components/ui/Modal.vue'
import StatusBadge from '@/components/ui/StatusBadge.vue'
import { useToastStore } from '@/stores/toast'

interface SharedPrinter { id: string; name: string; model: string; rp: string; relayPort: number; online: boolean; address: string | null }
interface Satellite {
  id: string
  name: string
  label: string
  address: string
  version: string
  lastSeen: string | null
  online: boolean
  report: {
    announced: { printers: string[]; scanner: boolean }
    shared: SharedPrinter[]
    relays: { name: string; port: number; ok: boolean; connections: number; lastError: string }[]
    discovered: { name: string; address: string | null }[]
  }
  queues: Record<string, string>
}
interface SitesData { satellites: Satellite[]; pendingTokens: { label: string; expiresAt: string }[]; mainHost: string | null }

const toast = useToastStore()
const data = ref<SitesData | null>(null)
const loadError = ref('')
const creating = ref(false)
const adding = ref('')
const showToken = ref(false)
const token = ref<{ token: string; expiresAt: string; env: string } | null>(null)
let timer: ReturnType<typeof setInterval> | undefined

/** Human "x min ago" for an ISO date. */
function ago(iso: string | null): string {
  if (!iso) return 'never'
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString()
}

const expiresIn = computed(() => {
  if (!token.value) return ''
  const m = Math.max(0, Math.round((Date.parse(token.value.expiresAt) - Date.now()) / 60000))
  return `in ${m} minutes`
})

/** Load satellites. */
async function load(): Promise<void> {
  try {
    const r = await fetch('/api/v1/satellites')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    data.value = await r.json() as SitesData
    loadError.value = ''
  } catch (err) {
    loadError.value = `Could not load sites: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** Create a pairing token and show the env lines. */
async function createToken(): Promise<void> {
  creating.value = true
  try {
    const r = await fetch('/api/v1/satellites/pairing-tokens', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    token.value = await r.json()
    showToken.value = true
    void load()
  } catch (err) {
    toast.error('Could not create a pairing token', err instanceof Error ? err.message : String(err))
  } finally {
    creating.value = false
  }
}

/** Copy the env block. */
async function copyEnv(): Promise<void> {
  try {
    await navigator.clipboard.writeText(token.value?.env ?? '')
    toast.success('Copied!', 'Satellite settings copied')
  } catch {
    toast.error('Copy failed', 'Your browser did not allow clipboard access')
  }
}

/** Create a CUPS queue for a shared-back printer. */
async function addQueue(id: string, printerId: string): Promise<void> {
  adding.value = `${id}/${printerId}`
  try {
    const r = await fetch(`/api/v1/satellites/${encodeURIComponent(id)}/printers/${encodeURIComponent(printerId)}/queue`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    })
    const body = await r.json().catch(() => ({})) as { error?: string; queue?: string }
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`)
    toast.success('Queue added', `${body.queue} prints through the satellite`)
    await load()
  } catch (err) {
    toast.error('Could not add the queue', err instanceof Error ? err.message : String(err))
  } finally {
    adding.value = ''
  }
}

/** Forget a satellite (revokes its secret). */
async function remove(s: Satellite): Promise<void> {
  if (!window.confirm(`Remove ${s.label || s.name}? It will stop working until paired again.`)) return
  const r = await fetch(`/api/v1/satellites/${encodeURIComponent(s.id)}`, { method: 'DELETE' })
  if (!r.ok) toast.error('Could not remove the satellite', `HTTP ${r.status}`)
  await load()
}

onMounted(() => {
  void load()
  timer = setInterval(load, 15_000)
})
onUnmounted(() => clearInterval(timer))
</script>
