<template>
  <div
    class="rounded-xl border border-primary-200 bg-primary-50 p-4 space-y-3"
    data-testid="duplex-panel"
  >
    <div class="flex items-center gap-2">
      <span class="text-sm font-semibold text-primary-800">Double-sided scan</span>
      <span class="text-xs text-primary-600">step {{ stepNumber }} of 3</span>
      <button
        type="button"
        class="ml-auto text-xs text-gray-500 hover:text-red-500"
        :disabled="working"
        @click="startOver"
      >
        Cancel
      </button>
    </div>

    <!-- 1: fronts -->
    <template v-if="state === 'fronts'">
      <p class="text-sm text-gray-700">
        Put the stack <strong>face up</strong> in the feeder and scan the front sides.
      </p>
      <Button
        size="sm"
        :loading="working"
        @click="scanFronts"
      >
        Scan fronts
      </Button>
    </template>

    <!-- 2: backs -->
    <template v-else-if="state === 'backs'">
      <p class="text-sm text-gray-700">
        Fronts saved ({{ frontsFile }}). Take the stack out, <strong>flip it over as a whole</strong>
        (don't re-order the pages) and put it back in the feeder.
      </p>
      <Button
        size="sm"
        :loading="working"
        @click="scanBacks"
      >
        Flip stack and scan backs
      </Button>
    </template>

    <!-- page-count mismatch -->
    <template v-else-if="state === 'mismatch'">
      <p
        class="text-sm text-red-700"
        role="alert"
      >
        {{ mismatch }}
      </p>
      <div class="flex flex-wrap gap-2">
        <Button
          size="sm"
          :loading="working"
          @click="rescanBacks"
        >
          Scan backs again
        </Button>
        <Button
          size="sm"
          variant="ghost"
          :disabled="working"
          @click="startOver"
        >
          Start over
        </Button>
      </div>
    </template>

    <!-- 3: preview -->
    <template v-else-if="state === 'preview' && merged">
      <p class="text-sm text-gray-700">
        Combined into <strong>{{ merged.name }}</strong> ({{ merged.pages }} pages):
      </p>
      <ol
        class="text-xs text-gray-600 grid grid-cols-2 sm:grid-cols-4 gap-1"
        aria-label="Page order"
      >
        <li
          v-for="(o, i) in merged.order"
          :key="i"
        >
          Page {{ i + 1 }}: {{ o.src === 'front' ? 'front' : 'back' }} {{ o.src === 'front' ? o.page : merged.order.length / 2 - o.page + 1 }}
        </li>
      </ol>
      <a
        :href="`/api/v1/scans/${encodeURIComponent(merged.name)}`"
        target="_blank"
        rel="noopener"
        class="inline-block text-sm text-primary-700 underline"
      >Open the PDF to check it</a>
      <div class="flex flex-wrap gap-2">
        <Button
          size="sm"
          :loading="working"
          @click="keep"
        >
          Keep
        </Button>
        <Button
          size="sm"
          variant="ghost"
          :disabled="working"
          @click="undo"
        >
          Undo
        </Button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
/**
 * Two-pass duplex for scanners with a single-sided document feeder:
 * 1. "Scan fronts" (ADF batch → one PDF),
 * 2. "Flip stack and scan backs" (second PDF, pages arrive in reverse),
 * 3. `POST /api/v1/scans/duplex` interleaves them (backs reversed) and the
 *    result is previewed with its page order.
 * "Keep" deletes the two partial scans and queues the chosen
 * post-processing on the combined PDF; "Undo" deletes the combined PDF and
 * keeps the two partial scans. A page-count mismatch is shown with the
 * option to rescan the backs (the bad backs scan is deleted).
 *
 * Props: `request` — the current scan settings (params/pipeline/filters);
 *        `processing` — post-processing to apply after "Keep".
 * Emits: `done` when the flow ends (kept, undone or cancelled).
 */
import { ref, computed } from 'vue'
import Button from '@/components/ui/Button.vue'
import { useScanStore, type ProcessingOptions } from '@/stores/scan'
import { useToastStore } from '@/stores/toast'

interface ScanRequest {
  params:   { resolution: number; mode: string; source?: string }
  pipeline: string
  filters:  string[]
}

const props = defineProps<{ request: ScanRequest; processing: ProcessingOptions }>()
const emit = defineEmits<{ done: [] }>()
const scanStore = useScanStore()
const toast = useToastStore()

type State = 'fronts' | 'backs' | 'mismatch' | 'preview'
const state      = ref<State>('fronts')
const working    = ref(false)
const frontsFile = ref('')
const backsFile  = ref('')
const mismatch   = ref('')
const merged     = ref<{ name: string; pages: number; order: { src: 'front' | 'back'; page: number }[] } | null>(null)

const stepNumber = computed(() => (state.value === 'fronts' ? 1 : state.value === 'preview' ? 3 : 2))

/** One ADF batch scan with the current settings; resolves with the file name. */
async function scanStack(): Promise<string> {
  const r = await fetch('/api/v1/scans/run', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ ...props.request, params: { ...props.request.params, source: 'ADF' }, batch: 'auto', index: 1 }),
  })
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    throw new Error(`Scan failed: HTTP ${r.status}${text ? ` — ${text.slice(0, 200)}` : ''}`)
  }
  const data = await r.json() as { name?: string; file?: { name?: string } }
  const name = data.file?.name ?? data.name ?? ''
  if (!name) throw new Error('The scanner did not return a file name')
  return name
}

/** Delete a scan, ignoring "already gone". */
async function remove(name: string) {
  if (name) await fetch(`/api/v1/scans/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => {})
}

/** Run `fn` with the busy flag and error toasts. */
async function step(fn: () => Promise<void>) {
  working.value = true
  try { await fn() } catch (err: unknown) {
    toast.error('Double-sided scan', err instanceof Error ? err.message : String(err))
  } finally {
    working.value = false
    void scanStore.fetchFiles().catch(() => {})
  }
}

function scanFronts() {
  return step(async () => {
    frontsFile.value = await scanStack()
    state.value = 'backs'
  })
}

function scanBacks() {
  return step(async () => {
    backsFile.value = await scanStack()
    const r = await fetch('/api/v1/scans/duplex', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ fronts: frontsFile.value, backs: backsFile.value }),
    })
    const data = await r.json().catch(() => ({})) as { error?: string; name?: string; pages?: number; order?: { src: 'front' | 'back'; page: number }[]; fronts?: number }
    if (r.status === 400 && data.fronts !== undefined) {
      mismatch.value = data.error ?? 'The page counts differ.'
      state.value = 'mismatch'
      return
    }
    if (!r.ok || !data.name) throw new Error(data.error ?? `HTTP ${r.status}`)
    merged.value = { name: data.name, pages: data.pages ?? 0, order: data.order ?? [] }
    state.value = 'preview'
  })
}

/** Discard the mismatched backs scan and try the backs again. */
function rescanBacks() {
  return step(async () => {
    await remove(backsFile.value)
    backsFile.value = ''
    state.value = 'backs'
  })
}

/** Keep the combined PDF: delete the partial scans, queue processing. */
function keep() {
  return step(async () => {
    if (!merged.value) return
    await remove(frontsFile.value)
    await remove(backsFile.value)
    const p = props.processing
    if (p.ocr || p.deskew || p.rotate || p.removeBlank) await scanStore.processFile(merged.value.name, p)
    toast.success('Double-sided scan saved', merged.value.name)
    reset()
  })
}

/** Undo the merge: delete the combined PDF, keep both partial scans. */
function undo() {
  return step(async () => {
    if (merged.value) await remove(merged.value.name)
    toast.info('Merge undone', 'The fronts and backs scans were kept as separate files.')
    reset()
  })
}

/** Cancel: delete whatever partial scans this flow produced. */
function startOver() {
  return step(async () => {
    await remove(frontsFile.value)
    await remove(backsFile.value)
    reset()
  })
}

function reset() {
  state.value = 'fronts'
  frontsFile.value = ''
  backsFile.value = ''
  merged.value = null
  mismatch.value = ''
  emit('done')
}
</script>
