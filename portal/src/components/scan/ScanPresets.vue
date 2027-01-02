<template>
  <div class="space-y-3">
    <div class="flex items-center justify-between">
      <h2 class="text-sm font-semibold text-gray-700">
        Quick scan
      </h2>
      <button
        type="button"
        class="text-xs text-primary-600 hover:underline"
        :aria-expanded="editing"
        @click="editing = !editing"
      >
        {{ editing ? 'Done' : 'Edit presets' }}
      </button>
    </div>

    <!-- One-tap preset buttons (large touch targets on phones) -->
    <div
      class="grid grid-cols-2 sm:grid-cols-4 gap-2"
      role="group"
      aria-label="Scan presets"
    >
      <button
        v-for="p in scanStore.presets"
        :key="p.id"
        type="button"
        class="rounded-xl border border-gray-200 bg-white px-3 py-3 text-left hover:border-primary-300 hover:bg-primary-50 disabled:opacity-50 min-h-[3.5rem]"
        :disabled="busy !== null"
        :data-testid="`preset-${p.id}`"
        @click="scanWith(p)"
      >
        <span class="flex items-center gap-1.5 text-sm font-medium text-gray-900">
          <span
            v-if="busy === p.id"
            class="animate-spin inline-block w-3.5 h-3.5 border-2 border-primary-400 border-t-transparent rounded-full"
          ></span>
          {{ p.name }}
        </span>
        <span class="block text-xs text-gray-400 truncate">{{ summary(p) }}</span>
      </button>
    </div>

    <!-- Editor -->
    <div
      v-if="editing"
      class="space-y-3 rounded-xl border border-gray-200 p-3"
    >
      <div class="flex flex-wrap gap-2">
        <button
          v-for="p in scanStore.presets"
          :key="p.id"
          type="button"
          class="px-2.5 py-1 rounded-lg text-xs border"
          :class="draft?.id === p.id ? 'border-primary-400 bg-primary-50 text-primary-700' : 'border-gray-200 text-gray-600'"
          @click="edit(p)"
        >
          {{ p.name }}
        </button>
        <button
          type="button"
          class="px-2.5 py-1 rounded-lg text-xs border border-dashed border-gray-300 text-gray-500"
          :disabled="customCount >= (scanStore.presetOptions?.maxCustom ?? 20)"
          @click="newPreset"
        >
          + New preset
        </button>
      </div>

      <form
        v-if="draft"
        class="space-y-3"
        aria-label="Preset editor"
        @submit.prevent="save"
      >
        <div>
          <label
            for="preset-name"
            class="block text-xs font-medium text-gray-700 mb-1"
          >Name</label>
          <input
            id="preset-name"
            v-model="draft.name"
            maxlength="40"
            class="w-full rounded-xl border-gray-200 text-sm"
            required
          />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label
              for="preset-resolution"
              class="block text-xs font-medium text-gray-700 mb-1"
            >Resolution</label>
            <select
              id="preset-resolution"
              v-model.number="draft.resolution"
              class="w-full rounded-xl border-gray-200 text-sm"
            >
              <option
                v-for="r in opts.resolutions"
                :key="r"
                :value="r"
              >
                {{ r }} dpi
              </option>
            </select>
          </div>
          <div>
            <label
              for="preset-mode"
              class="block text-xs font-medium text-gray-700 mb-1"
            >Colour</label>
            <select
              id="preset-mode"
              v-model="draft.mode"
              class="w-full rounded-xl border-gray-200 text-sm"
            >
              <option
                v-for="m in opts.modes"
                :key="m"
                :value="m"
              >
                {{ m === 'Line Art' ? 'Black & White' : m }}
              </option>
            </select>
          </div>
          <div>
            <label
              for="preset-format"
              class="block text-xs font-medium text-gray-700 mb-1"
            >Format</label>
            <select
              id="preset-format"
              v-model="draft.format"
              class="w-full rounded-xl border-gray-200 text-sm"
            >
              <option
                v-for="f in opts.formats"
                :key="f"
                :value="f"
              >
                {{ f.toUpperCase() }}
              </option>
            </select>
          </div>
          <div>
            <label
              for="preset-source"
              class="block text-xs font-medium text-gray-700 mb-1"
            >Paper source</label>
            <select
              id="preset-source"
              v-model="draft.source"
              class="w-full rounded-xl border-gray-200 text-sm"
            >
              <option value="Flatbed">
                Flatbed
              </option>
              <option value="ADF">
                Auto Feed (ADF)
              </option>
            </select>
          </div>
        </div>

        <ProcessingOptions
          v-model="processing"
          :disabled="draft.format !== 'pdf'"
        />

        <p
          v-if="error"
          class="text-xs text-red-600"
          role="alert"
        >
          {{ error }}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            :loading="saving"
          >
            Save preset
          </Button>
          <Button
            v-if="draft.id && (!draft.builtin || draft.modified)"
            type="button"
            size="sm"
            variant="ghost"
            @click="remove"
          >
            {{ draft.builtin ? 'Reset to default' : 'Delete' }}
          </Button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * Scan presets: one-tap buttons (Receipt, Document, Photo, Custom and the
 * user's own) that run a scan with the preset's settings and queue its
 * post-processing (`POST /api/v1/scans/run` with `presetId`), plus an
 * inline editor for the presets stored server-side
 * (`/api/v1/scans/presets`). No props, no emits; results are toasts and
 * a refreshed file list.
 */
import { ref, computed, onMounted } from 'vue'
import Button from '@/components/ui/Button.vue'
import ProcessingOptions from '@/components/scan/ProcessingOptions.vue'
import { useScanStore, type ScanPreset, type ProcessingOptions as Processing } from '@/stores/scan'
import { useToastStore } from '@/stores/toast'

const scanStore = useScanStore()
const toast = useToastStore()

const editing = ref(false)
const busy    = ref<string | null>(null)
const draft   = ref<Partial<ScanPreset> | null>(null)
const saving  = ref(false)
const error   = ref('')

const opts = computed(() => scanStore.presetOptions ?? {
  resolutions: [75, 100, 150, 200, 300, 600, 1200], modes: ['Color', 'Grayscale', 'Line Art'],
  formats: ['pdf', 'jpg', 'png', 'tiff'], qualities: ['high', 'medium', 'low'], sources: ['Flatbed', 'ADF'], maxCustom: 20,
})
const customCount = computed(() => scanStore.presets.filter(p => !p.builtin).length)

/** Two-way binding of the draft's processing fields for <ProcessingOptions>. */
const processing = computed<Processing>({
  get: () => ({
    ocr: draft.value?.ocr ?? false, deskew: draft.value?.deskew ?? false, rotate: draft.value?.rotate ?? false,
    removeBlank: draft.value?.removeBlank ?? false, blankThreshold: draft.value?.blankThreshold ?? 0.05,
  }),
  set: (v) => { if (draft.value) Object.assign(draft.value, v) },
})

/** Short description under each preset button, e.g. "300 dpi · Grey · PDF · OCR". */
function summary(p: ScanPreset): string {
  const parts = [`${p.resolution} dpi`, p.mode === 'Line Art' ? 'B&W' : p.mode === 'Grayscale' ? 'Grey' : 'Colour', p.format.toUpperCase()]
  if (p.source === 'ADF') parts.push('ADF')
  if (p.ocr) parts.push('OCR')
  return parts.join(' · ')
}

/** Run a scan with preset `p`. */
async function scanWith(p: ScanPreset) {
  busy.value = p.id
  try {
    const r = await scanStore.runPreset(p.id)
    toast.success(`${p.name} scanned`, r.jobId ? `${r.name || 'Scan'} saved — processing in the background.` : `${r.name || 'Scan'} saved.`)
    await scanStore.fetchFiles()
  } catch (err: unknown) {
    toast.error('Scan failed', err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = null
  }
}

/** Start editing a copy of `p`. */
function edit(p: ScanPreset) {
  draft.value = { ...p }
  error.value = ''
}

/** Start a new custom preset from the Custom defaults. */
function newPreset() {
  const base = scanStore.presets.find(p => p.id === 'custom')
  draft.value = { ...(base ?? {}), id: undefined, builtin: false, modified: false, name: 'My preset' }
  error.value = ''
}

/** Save the draft; validation errors from the server are shown inline. */
async function save() {
  if (!draft.value) return
  // Image formats can't carry OCR / clean-up: clear them so the server accepts it.
  if (draft.value.format !== 'pdf') Object.assign(draft.value, { ocr: false, deskew: false, rotate: false, removeBlank: false })
  saving.value = true
  error.value = ''
  try {
    await scanStore.savePreset(draft.value)
    toast.success('Preset saved', draft.value.name ?? '')
    draft.value = null
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}

/** Delete a custom preset or reset a built-in one. */
async function remove() {
  if (!draft.value?.id) return
  try {
    await scanStore.deletePreset(draft.value.id)
    draft.value = null
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

onMounted(() => {
  scanStore.fetchPresets().catch(() => { /* presets are optional; the manual form still works */ })
})
</script>
