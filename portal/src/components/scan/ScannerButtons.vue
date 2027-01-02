<template>
  <details
    class="group rounded-xl border border-gray-100 bg-white"
    @toggle="onToggle"
  >
    <summary class="px-4 py-3 text-sm font-semibold text-gray-700 cursor-pointer select-none list-none flex items-center gap-1">
      <ChevronRightIcon class="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
      Scanner button
      <span
        v-if="config?.enabled"
        class="ml-2 text-xs font-medium text-green-700 bg-green-50 rounded-full px-2"
      >on</span>
    </summary>

    <div
      v-if="config"
      class="px-4 pb-4 space-y-4"
    >
      <p class="text-xs text-gray-500">
        Press a button on the scanner to run a preset and save the result. Uses
        <code>scanbd</code> on the server; setup steps are in the scanning guide.
      </p>

      <!-- Detection -->
      <div class="space-y-2">
        <Button
          size="sm"
          variant="secondary"
          :loading="detecting"
          @click="detect"
        >
          Check scanner buttons
        </Button>
        <p
          v-if="detected"
          class="text-xs"
          :class="detected.supported ? 'text-green-700' : 'text-amber-700'"
          data-testid="button-detect-result"
        >
          <template v-if="detected.supported">
            {{ detected.device }} reports {{ detected.buttons.length }} button{{ detected.buttons.length === 1 ? '' : 's' }}:
            {{ detected.buttons.map(b => b.name).join(', ') }}
          </template>
          <template v-else>
            {{ detected.device || 'This scanner' }} does not report any buttons through SANE, so scanbd can't see
            them. Use presets in the portal instead.
          </template>
        </p>
      </div>

      <!-- Mapping -->
      <div class="space-y-2">
        <div
          v-for="(a, i) in config.actions"
          :key="i"
          class="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end"
        >
          <div>
            <label
              :for="`btn-name-${i}`"
              class="block text-xs text-gray-600 mb-1"
            >Button</label>
            <input
              :id="`btn-name-${i}`"
              v-model.trim="a.button"
              :list="detected?.buttons.length ? 'sane-buttons' : undefined"
              class="w-full rounded-xl border-gray-200 text-sm"
            />
          </div>
          <div>
            <label
              :for="`btn-preset-${i}`"
              class="block text-xs text-gray-600 mb-1"
            >Preset</label>
            <select
              :id="`btn-preset-${i}`"
              v-model="a.presetId"
              class="w-full rounded-xl border-gray-200 text-sm"
            >
              <option
                v-for="p in scanStore.presets"
                :key="p.id"
                :value="p.id"
              >
                {{ p.name }}
              </option>
            </select>
          </div>
          <div>
            <label
              :for="`btn-dest-${i}`"
              class="block text-xs text-gray-600 mb-1"
            >Save to</label>
            <select
              :id="`btn-dest-${i}`"
              v-model="a.destination"
              class="w-full rounded-xl border-gray-200 text-sm"
            >
              <option value="scans">
                Scans folder (shared)
              </option>
              <option value="folder">
                Sub-folder of Scans
              </option>
              <option
                v-if="paperlessAvailable"
                value="paperless"
              >
                Paperless
              </option>
            </select>
          </div>
          <div class="flex gap-2 items-end">
            <div
              v-if="a.destination === 'folder'"
              class="flex-1"
            >
              <label
                :for="`btn-folder-${i}`"
                class="block text-xs text-gray-600 mb-1"
              >Folder</label>
              <input
                :id="`btn-folder-${i}`"
                v-model.trim="a.folder"
                maxlength="40"
                class="w-full rounded-xl border-gray-200 text-sm"
              />
            </div>
            <button
              type="button"
              class="p-2 text-xs text-gray-400 hover:text-red-500"
              :aria-label="`Remove button ${a.button}`"
              @click="config.actions.splice(i, 1)"
            >
              Remove
            </button>
          </div>
        </div>
        <datalist id="sane-buttons">
          <option
            v-for="b in detected?.buttons ?? []"
            :key="b.name"
            :value="b.name"
          >
            {{ b.description }}
          </option>
        </datalist>
        <button
          type="button"
          class="text-xs text-primary-600 hover:underline"
          @click="addAction"
        >
          + Map another button
        </button>
      </div>

      <label class="flex items-center gap-2 text-sm text-gray-700">
        <input
          v-model="config.enabled"
          type="checkbox"
          class="rounded border-gray-300"
        />
        Enable scanner buttons
      </label>

      <p
        v-if="error"
        class="text-xs text-red-600"
        role="alert"
      >
        {{ error }}
      </p>
      <Button
        size="sm"
        :loading="saving"
        @click="save"
      >
        Save
      </Button>

      <!-- Generated scanbd config + install hints -->
      <div class="space-y-1">
        <p class="text-xs font-medium text-gray-600">
          scanbd configuration (<code>/etc/scanbd/scanner.d/printershare.conf</code>)
        </p>
        <pre
          class="text-xs bg-gray-50 rounded-lg p-3 overflow-x-auto"
          data-testid="scanbd-config"
        >{{ scanbdConfig }}</pre>
        <p class="text-xs text-gray-500">
          Install the script <code>{{ script }}</code> from <code>scripts/scanbd/</code>; it reads the token from
          <code>{{ native ? tokenFile : '/etc/printershare/scanner-button.token' }}</code>
          <template v-if="!native">
            (copy it out of the portal container: <code>docker exec ps-portal cat {{ tokenFile }}</code>)
          </template>.
        </p>
      </div>
    </div>
  </details>
</template>

<script setup lang="ts">
/**
 * Physical scanner button settings (collapsed by default). Loads
 * `GET /api/v1/scans/buttons` when first opened; "Check scanner buttons"
 * asks the server which buttons the device reports via SANE
 * (`GET /api/v1/scans/buttons/detect`); the mapping (button → preset →
 * destination) is saved with `PUT /api/v1/scans/buttons`, and the generated
 * scanbd device section is shown for copying. No props, no emits.
 */
import { ref } from 'vue'
import { ChevronRightIcon } from 'lucide-vue-next'
import Button from '@/components/ui/Button.vue'
import { useScanStore } from '@/stores/scan'
import { useToastStore } from '@/stores/toast'

interface ButtonAction { button: string; presetId: string; destination: 'scans' | 'folder' | 'paperless'; folder: string }
interface ButtonConfig { enabled: boolean; device: string; actions: ButtonAction[] }

const scanStore = useScanStore()
const toast = useToastStore()

const config       = ref<ButtonConfig | null>(null)
const scanbdConfig = ref('')
const tokenFile    = ref('')
const script       = ref('')
const native       = ref(false)
const paperlessAvailable = ref(false)
const detected  = ref<{ device: string; buttons: { name: string; description: string }[]; supported: boolean } | null>(null)
const detecting = ref(false)
const saving    = ref(false)
const error     = ref('')

/** Load the config the first time the section is opened. */
async function onToggle(e: Event) {
  if (!(e.target as HTMLDetailsElement).open || config.value) return
  try {
    if (!scanStore.presets.length) await scanStore.fetchPresets().catch(() => {})
    const r = await fetch('/api/v1/scans/buttons')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const data = await r.json()
    config.value = data.config
    scanbdConfig.value = data.scanbdConfig
    tokenFile.value = data.tokenFile
    script.value = data.script
    native.value = Boolean(data.native)
    paperlessAvailable.value = Boolean(data.paperlessAvailable)
  } catch (err: unknown) {
    toast.error('Scanner button', err instanceof Error ? err.message : String(err))
  }
}

async function detect() {
  detecting.value = true
  try {
    const r = await fetch('/api/v1/scans/buttons/detect')
    const data = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`)
    detected.value = data
    if (config.value && !config.value.device && data.device) config.value.device = data.device
  } catch (err: unknown) {
    toast.error('Button check failed', err instanceof Error ? err.message : String(err))
  } finally {
    detecting.value = false
  }
}

function addAction() {
  config.value?.actions.push({ button: detected.value?.buttons[0]?.name ?? 'scan', presetId: 'document', destination: 'scans', folder: '' })
}

async function save() {
  if (!config.value) return
  saving.value = true
  error.value = ''
  try {
    const r = await fetch('/api/v1/scans/buttons', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config.value),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`)
    config.value = data.config
    scanbdConfig.value = data.scanbdConfig
    toast.success('Scanner button saved', 'Update the scanbd config on the server and restart scanbd.')
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}
</script>
