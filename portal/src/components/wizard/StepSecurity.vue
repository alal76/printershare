<!-- Beta test version v1.3.0 -->
<!--
  StepSecurity — the Security step of the setup wizard, also used on its own
  at Settings → Security (/settings/security) to re-run it.

  Three phases:
    1. edit    — admin password, allowed client networks (CIDR list pre-filled
                 from the detected LAN), remote access advice, and one opt-in
                 toggle per guest capability (all off by default).
    2. review  — server renders exactly what will be written (POST
                 /api/v1/security/preview) so the admin can check it.
    3. done    — POST /api/v1/security/apply; shows per-step results and any
                 service passwords generated this run (shown once only).

  In the wizard the step reports `valid` only after a successful apply, so
  setup cannot finish without it. Emits `applied` in both contexts.
-->
<template>
  <div
    class="space-y-5"
    data-testid="security-step"
  >
    <div>
      <h3 class="font-semibold text-gray-900">
        Security
      </h3>
      <p class="text-sm text-gray-500">
        PrinterShare denies by default: a login is required, only your networks can connect, and
        nothing is shared anonymously unless you switch it on below.
      </p>
    </div>

    <div
      v-if="loading"
      class="flex items-center gap-2 text-sm text-gray-500"
    >
      <Loader2Icon class="w-4 h-4 animate-spin" /> Checking current settings…
    </div>

    <div
      v-else-if="loadError"
      class="p-3 rounded-xl bg-red-50 border border-red-100 text-sm text-red-700"
    >
      Could not load security settings: {{ loadError }}
      <button
        type="button"
        class="underline ml-1"
        @click="load"
      >
        Retry
      </button>
    </div>

    <!-- ── 1. Edit ────────────────────────────────────────────────────── -->
    <template v-else-if="phase === 'edit'">
      <!-- Admin password -->
      <section class="space-y-2">
        <h4 class="text-sm font-medium text-gray-800">
          Admin password
          <span
            v-if="state?.passwordNeedsChange"
            class="ml-1 text-xs font-normal text-red-600"
          >required: the current password is the default or too weak</span>
          <span
            v-else
            class="ml-1 text-xs font-normal text-gray-500"
          >(leave blank to keep the current one)</span>
        </h4>
        <input
          v-model="adminPassword"
          type="password"
          autocomplete="new-password"
          placeholder="New admin password"
          aria-label="New admin password"
          data-testid="admin-password"
          class="w-full rounded-xl border-gray-200 text-sm focus:ring-primary-500 focus:border-primary-500"
        />
        <input
          v-model="adminPassword2"
          type="password"
          autocomplete="new-password"
          placeholder="Repeat the password"
          aria-label="Repeat the admin password"
          data-testid="admin-password2"
          class="w-full rounded-xl border-gray-200 text-sm focus:ring-primary-500 focus:border-primary-500"
        />
        <p
          v-if="passwordHint"
          class="text-xs"
          :class="passwordOk ? 'text-green-700' : 'text-red-600'"
          data-testid="password-hint"
        >
          {{ passwordHint }}
        </p>
        <label class="flex items-start gap-2 text-sm text-gray-700">
          <input
            v-model="authStaysOn"
            type="checkbox"
            class="mt-0.5 rounded"
            data-testid="auth-on"
          />
          <span>Keep the portal login switched on. (Required. Without it anyone on your network could
            change printers, read scans and reconfigure this device.)</span>
        </label>
      </section>

      <!-- Allowed networks -->
      <section class="space-y-2">
        <h4 class="text-sm font-medium text-gray-800">
          Allowed client networks
        </h4>
        <p class="text-xs text-gray-500">
          Only devices in these networks can print, scan or open the shares (CIDR notation, e.g.
          <code>192.168.1.0/24</code>).
          <span v-if="state?.detectedNetworks.length">Detected on this device: {{ state.detectedNetworks.join(', ') }}.</span>
        </p>
        <div
          v-for="(_, i) in networks"
          :key="i"
          class="flex gap-2"
        >
          <input
            v-model="networks[i]"
            type="text"
            :aria-label="`Allowed network ${i + 1}`"
            :data-testid="`network-${i}`"
            class="flex-1 rounded-xl text-sm font-mono focus:ring-primary-500 focus:border-primary-500"
            :class="networks[i] && !cidrOk(networks[i]) ? 'border-red-300' : 'border-gray-200'"
          />
          <button
            type="button"
            class="btn-secondary text-xs py-2"
            :disabled="networks.length === 1"
            @click="networks.splice(i, 1)"
          >
            Remove
          </button>
        </div>
        <button
          type="button"
          class="text-xs text-primary-600 hover:underline"
          data-testid="add-network"
          @click="networks.push('')"
        >
          + Add network
        </button>
        <label class="flex items-start gap-2 text-sm text-gray-700">
          <input
            v-model="settings.allowTailscale"
            type="checkbox"
            class="mt-0.5 rounded"
            data-testid="allow-tailscale"
          />
          <span>Also allow devices on my Tailscale network ({{ state?.tailscaleCidr }}).</span>
        </label>
      </section>

      <!-- Remote access -->
      <section class="p-3 rounded-xl bg-indigo-50 border border-indigo-100 text-xs text-indigo-900 space-y-1">
        <p class="font-medium">
          Remote access
        </p>
        <p>
          <strong>Recommended: Tailscale.</strong> It gives your devices an encrypted private link to this
          server from anywhere, with no open ports (Settings → Tailscale, or the Remote Access step).
        </p>
        <p>
          Do <strong>not</strong> forward ports 631, 445, 2049, 80 or 443 on your router. None of these
          services are built to face the internet.
        </p>
      </section>

      <!-- Guest toggles -->
      <section class="space-y-2">
        <h4 class="text-sm font-medium text-gray-800">
          Guest access (each is off unless you switch it on)
        </h4>
        <!-- Prominent: authenticated printing breaks many driverless clients. -->
        <div
          v-if="!settings.guestPrinting"
          role="alert"
          class="p-3 rounded-xl border-2 border-amber-300 bg-amber-50 text-sm text-amber-900 space-y-2"
          data-testid="printing-compat-warning"
        >
          <p class="font-semibold flex items-center gap-1.5">
            <AlertTriangleIcon class="w-4 h-4 flex-shrink-0" />
            Printing will ask for a password
          </p>
          <p class="text-xs">
            With guest printing off, every print job needs the print user's password. iPhone, iPad, Mac and
            Linux ask for it once. <strong>Many Android phones (Mopria / Default Print Service) and the
              built-in Windows IPP driver cannot send a password and will fail to print.</strong>
          </p>
          <button
            type="button"
            class="btn-secondary text-xs py-1.5"
            data-testid="enable-guest-printing"
            @click="settings.guestPrinting = true"
          >
            Allow guest printing (no password, allowed networks only)
          </button>
        </div>
        <div
          v-for="g in guestOptions"
          :key="g.key"
          class="p-3 rounded-xl border"
          :class="settings[g.key] ? 'border-amber-200 bg-amber-50' : 'border-gray-100'"
        >
          <label class="flex items-start gap-2 text-sm text-gray-800">
            <input
              v-model="settings[g.key]"
              type="checkbox"
              class="mt-0.5 rounded"
              :data-testid="`guest-${g.key}`"
            />
            <span>
              <span class="font-medium">{{ g.label }}</span>
              <span class="block text-xs text-gray-600">{{ g.risk }}</span>
              <span
                v-if="g.note"
                class="block text-xs text-gray-500 mt-0.5"
              >{{ g.note }}</span>
            </span>
          </label>
          <label
            v-if="g.key === 'nfsEnabled' && settings.nfsEnabled"
            class="flex items-start gap-2 text-sm text-gray-700 mt-2 ml-6"
          >
            <input
              v-model="settings.nfsReadOnly"
              type="checkbox"
              class="mt-0.5 rounded"
              data-testid="nfs-readonly"
            />
            <span>Read-only (recommended). If unticked, NFS clients on the allowed networks can change and delete scans.</span>
          </label>
        </div>
      </section>

      <p
        v-if="formError"
        class="text-sm text-red-600"
        data-testid="form-error"
      >
        {{ formError }}
      </p>
      <div class="flex justify-end">
        <Button
          :loading="busy"
          :disabled="!canReview"
          data-testid="review-btn"
          @click="review"
        >
          Review changes
        </Button>
      </div>
    </template>

    <!-- ── 2. Review ──────────────────────────────────────────────────── -->
    <template v-else-if="phase === 'review' && preview">
      <div
        class="space-y-2"
        data-testid="security-review"
      >
        <h4 class="text-sm font-medium text-gray-800">
          Review
        </h4>
        <ul class="text-sm text-gray-700 space-y-1">
          <li>Portal login: <strong>on</strong>{{ adminPassword ? ', admin password will be changed' : '' }}</li>
          <li>Allowed networks: <code class="text-xs">{{ preview.settings.allowedNetworks.join(', ') }}</code></li>
          <li
            v-for="g in guestOptions"
            :key="g.key"
          >
            {{ g.label }}: <strong :class="preview.settings[g.key] ? 'text-amber-700' : ''">{{ preview.settings[g.key] ? 'ON' : 'off' }}</strong>
            <span v-if="g.key === 'nfsEnabled' && preview.settings.nfsEnabled"> ({{ preview.settings.nfsReadOnly ? 'read-only' : 'read-write' }})</span>
          </li>
        </ul>
        <details class="text-xs">
          <summary class="cursor-pointer text-gray-600">
            Show the configuration that will be written
          </summary>
          <div
            v-for="(body, name) in preview.files"
            :key="name"
            class="mt-2"
          >
            <p class="font-medium text-gray-700">
              {{ fileLabels[name] || name }}
            </p>
            <pre class="bg-gray-50 rounded-lg p-2 overflow-x-auto max-h-48">{{ body }}</pre>
          </div>
        </details>
        <p class="text-xs text-gray-500">
          Applying rewrites the CUPS, Samba, NFS and AirSane configuration and restarts those services.
          Print jobs in progress may be interrupted.
        </p>
      </div>
      <p
        v-if="formError"
        class="text-sm text-red-600"
        data-testid="form-error"
      >
        {{ formError }}
      </p>
      <div class="flex justify-between">
        <Button
          variant="ghost"
          :disabled="busy"
          @click="phase = 'edit'"
        >
          Change settings
        </Button>
        <Button
          :loading="busy"
          data-testid="apply-btn"
          @click="applyNow"
        >
          Apply security settings
        </Button>
      </div>
    </template>

    <!-- ── 3. Done ────────────────────────────────────────────────────── -->
    <template v-else-if="phase === 'done' && result">
      <div
        class="p-3 rounded-xl text-sm"
        :class="result.ok ? 'bg-green-50 border border-green-100 text-green-800' : 'bg-amber-50 border border-amber-100 text-amber-800'"
        data-testid="security-done"
      >
        {{ result.ok ? 'Security settings applied.' : 'Applied with problems. Check the steps below.' }}
      </div>
      <ul class="text-xs space-y-1">
        <li
          v-for="s in result.steps"
          :key="s.step"
          :class="s.ok ? 'text-gray-600' : 'text-red-600'"
        >
          {{ s.ok ? '✓' : '✗' }} {{ s.step }}<span v-if="s.detail">: {{ s.detail }}</span>
        </li>
      </ul>
      <div
        v-if="Object.keys(result.generated).length"
        class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1"
        data-testid="generated-secrets"
      >
        <p class="font-medium">
          New service passwords (shown once, write them down):
        </p>
        <p
          v-for="(v, k) in result.generated"
          :key="k"
        >
          {{ secretLabels[k] || k }}: <code class="select-all">{{ v }}</code>
        </p>
      </div>
      <div class="flex justify-end">
        <Button
          variant="secondary"
          size="sm"
          @click="phase = 'edit'"
        >
          Change again
        </Button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue'
import { Loader2Icon, AlertTriangleIcon } from 'lucide-vue-next'
import Button from '@/components/ui/Button.vue'
import { useAuthStore } from '@/stores/auth'

/** Guest/permission flags posted to the server (all default to off). */
interface SecuritySettings {
  allowedNetworks: string[]
  allowTailscale: boolean
  guestPrinting: boolean
  guestScanning: boolean
  sambaGuest: boolean
  nfsEnabled: boolean
  nfsReadOnly: boolean
  publicSetup: boolean
}
type GuestKey = 'guestPrinting' | 'guestScanning' | 'sambaGuest' | 'nfsEnabled' | 'publicSetup'

/** GET /api/v1/security response. */
interface SecurityState {
  mode: 'native' | 'docker'
  settings: SecuritySettings & { configuredAt?: string }
  configuredAt?: string
  detectedNetworks: string[]
  suggestedNetworks: string[]
  tailscaleCidr: string
  passwordNeedsChange: boolean
  authEnabled: boolean
}
interface PreviewResponse { settings: SecuritySettings; files: Record<string, string> }
interface ApplyResponse {
  ok: boolean
  steps: Array<{ step: string; ok: boolean; detail: string }>
  generated: Record<string, string>
}

const props = withDefaults(defineProps<{ config?: Record<string, string> }>(), { config: () => ({}) })
const emit = defineEmits<{
  (e: 'valid', v: boolean): void
  (e: 'applied', v: ApplyResponse): void
}>()

const guestOptions: Array<{ key: GuestKey; label: string; risk: string; note?: string }> = [
  {
    key: 'guestPrinting',
    label: 'Guest printing (anonymous IPP)',
    risk: 'Anyone on the allowed networks can print without a password and use up paper and ink.',
    note: 'Off: print clients must log in with the print user; many Android (Mopria) phones and the built-in Windows IPP driver cannot, and will fail to print.',
  },
  {
    key: 'guestScanning',
    label: 'Guest scanning (web scan and AirSane/eSCL)',
    risk: 'Anyone on the allowed networks can start scans and see what is left on the scanner glass.',
    note: 'Off: the web scan page needs a portal login, and network (eSCL) scanning from phones and computers is disabled.',
  },
  {
    key: 'sambaGuest',
    label: 'Samba guest access to the Scans share',
    risk: 'Anyone on the allowed networks can read, change and delete every scanned document without a password.',
  },
  {
    key: 'nfsEnabled',
    label: 'NFS export of the scans folder',
    risk: 'NFS has no passwords. Any device on the allowed networks can mount the folder.',
  },
  {
    key: 'publicSetup',
    label: 'Public "Drivers & setup" page',
    risk: 'Lets visitors download printer setup scripts without logging in. The scripts include the server address and share names, but no passwords.',
  },
]

const fileLabels: Record<string, string> = {
  cupsd: 'cupsd.conf (printing)',
  smbBlock: 'smb.conf share (Samba)',
  exportsBlock: '/etc/exports (NFS)',
  airsane: 'AirSane access.conf (network scanning)',
}
const secretLabels: Record<string, string> = {
  SAMBA_PASS: 'Samba password (user in SAMBA_USER)',
  PRINT_PASS: 'Print login password (user "printer")',
}

const auth = useAuthStore()
const loading = ref(true)
const loadError = ref('')
const busy = ref(false)
const formError = ref('')
const phase = ref<'edit' | 'review' | 'done'>('edit')
const state = ref<SecurityState | null>(null)
const preview = ref<PreviewResponse | null>(null)
const result = ref<ApplyResponse | null>(null)

const adminPassword = ref('')
const adminPassword2 = ref('')
const authStaysOn = ref(true)
const networks = ref<string[]>([''])
const settings = reactive<SecuritySettings>({
  allowedNetworks: [], allowTailscale: false,
  guestPrinting: false, guestScanning: false, sambaGuest: false,
  nfsEnabled: false, nfsReadOnly: true, publicSetup: false,
})

/** Client-side mirror of the server policy (server remains authoritative). */
function passwordProblem(p: string): string {
  if (p.length < 12) return 'Use at least 12 characters.'
  if (/^(changeme|password|admin|printershare)/i.test(p)) return 'That is a well-known default password.'
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(r => r.test(p)).length
  if (p.length < 16 && classes < 3) return 'Use 16+ characters, or mix upper/lower case, digits and symbols.'
  return ''
}

const passwordRequired = computed(() => Boolean(state.value?.passwordNeedsChange))
const passwordOk = computed(() => {
  if (!adminPassword.value) return !passwordRequired.value
  return !passwordProblem(adminPassword.value) && adminPassword.value === adminPassword2.value
})
const passwordHint = computed(() => {
  if (!adminPassword.value) return passwordRequired.value ? 'Choose a new admin password.' : ''
  const problem = passwordProblem(adminPassword.value)
  if (problem) return problem
  if (adminPassword.value !== adminPassword2.value) return 'The two passwords do not match.'
  return 'Strong password.'
})

/** Loose IPv4/IPv6 CIDR shape check; the server does the strict validation. */
function cidrOk(v: string): boolean {
  const s = v.trim()
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(s)
  if (v4) return v4.slice(1, 5).every(o => Number(o) <= 255) && Number(v4[5]) >= 8 && Number(v4[5]) <= 32
  return /^[0-9a-f:]+\/\d{1,3}$/i.test(s) && s.includes(':')
}
const cleanNetworks = computed(() => networks.value.map(n => n.trim()).filter(Boolean))
const canReview = computed(() =>
  authStaysOn.value && passwordOk.value && cleanNetworks.value.length > 0 && cleanNetworks.value.every(cidrOk))

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const r = await fetch('/api/v1/security')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const s = await r.json() as SecurityState
    state.value = s
    const current = s.settings
    settings.guestPrinting = current.guestPrinting
    settings.guestScanning = current.guestScanning
    settings.sambaGuest = current.sambaGuest
    settings.nfsEnabled = current.nfsEnabled
    settings.nfsReadOnly = current.nfsReadOnly
    settings.publicSetup = current.publicSetup
    settings.allowTailscale = current.allowedNetworks.includes(s.tailscaleCidr)
    networks.value = s.suggestedNetworks.length ? [...s.suggestedNetworks] : ['']
    // Already secured (e.g. wizard re-run or Back/Next): don't force a re-apply.
    if (s.configuredAt && !s.passwordNeedsChange && s.authEnabled) emit('valid', true)
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

function payload() {
  return { ...settings, allowedNetworks: cleanNetworks.value }
}

async function review() {
  busy.value = true
  formError.value = ''
  try {
    const r = await fetch('/api/v1/security/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: payload() }),
    })
    const body = await r.json() as PreviewResponse & { error?: string }
    if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`)
    preview.value = body
    phase.value = 'review'
  } catch (err) {
    formError.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

async function applyNow() {
  busy.value = true
  formError.value = ''
  try {
    const r = await fetch('/api/v1/security/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: payload(),
        adminPassword: adminPassword.value || undefined,
        // Samba password typed in the wizard's "Set Passwords" step, if any.
        sambaPassword: props.config.SAMBA_PASS || undefined,
      }),
    })
    const body = await r.json() as ApplyResponse & { error?: string }
    if (!r.ok && r.status !== 207) throw new Error(body.error || `HTTP ${r.status}`)
    result.value = body
    phase.value = 'done'
    adminPassword.value = ''
    adminPassword2.value = ''
    if (state.value) state.value.passwordNeedsChange = false
    // Auth is on now and the server issued a session cookie; sync the store
    // so the router guard and the forced password change see the new state.
    auth.mustChangePassword = false
    await auth.refresh()
    emit('applied', body)
    emit('valid', true)
  } catch (err) {
    formError.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  emit('valid', false)
  void load()
})
</script>
