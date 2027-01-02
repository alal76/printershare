// Beta test version v1.3.0
/**
 * @store scan
 * @description Pinia store for the Scan page: the list of saved scan files
 * and the scanner "context" (default device + its capabilities) used to
 * build the scan controls.
 *
 * API endpoints (see `server/routes/scans.js`):
 * - `GET    /api/v1/scans`          → `{ files: ScanFile[] }`
 * - `GET    /api/v1/scans/context`  → `{ device: ScannerDevice | null }`
 * - `DELETE /api/v1/scans/:name`
 * - `GET    /api/v1/scans/presets` (+ POST, PUT/DELETE `/presets/:id`)
 * - `POST   /api/v1/scans/run` with `presetId` (one-tap preset scans)
 * - `GET    /api/v1/scans/jobs`          post-processing jobs (polled while active)
 * - `GET    /api/v1/scans/capabilities`  OCR / blank removal / duplex availability
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

/** A saved scan on the server's scan volume. */
export interface ScanFile {
  name:     string
  size:     number
  date:     string
  mimeType: string
  url:      string
}

/** Pipeline / batch / filter choices offered by scanservjs. */
export interface ScannerSettings {
  pipeline:  { options: string[]; default: string }
  batchMode: { options: string[]; default: string }
  filters:   { options: string[]; default: string[] }
}

/** A scanner with its SANE feature options and scanservjs settings. */
export interface ScannerDevice {
  id:       string
  name:     string
  features: Record<string, { options?: (string | number)[]; default?: string | number }>
  settings: ScannerSettings
}

/** Post-processing choices (OCR, clean-up, blank-page removal). */
export interface ProcessingOptions {
  ocr:            boolean
  deskew:         boolean
  rotate:         boolean
  removeBlank:    boolean
  blankThreshold: number
}

/** A scan preset (built-in or custom), see server/lib/scan-presets.js. */
export interface ScanPreset extends ProcessingOptions {
  id:         string
  name:       string
  resolution: number
  mode:       'Color' | 'Grayscale' | 'Line Art'
  format:     'pdf' | 'jpg' | 'png' | 'tiff'
  quality:    'high' | 'medium' | 'low'
  source:     'Flatbed' | 'ADF'
  builtin:    boolean
  modified:   boolean
}

/** Allowed values for the preset editor. */
export interface PresetOptions {
  resolutions: number[]
  modes:       string[]
  formats:     string[]
  qualities:   string[]
  sources:     string[]
  maxCustom:   number
}

/** A post-processing job (server/lib/scan-jobs.js). */
export interface ScanJob {
  id:           string
  file:         string
  status:       'queued' | 'running' | 'done' | 'skipped' | 'failed'
  steps:        string[]
  removedPages: number[]
  warnings:     string[]
  error:        string | null
  source:       string
  destination:  string | null
  output?:      string | null
  queuedAt:     string
  finishedAt:   string | null
}

/** Which post-processing tools the server has. */
export interface ScanCapabilities {
  ocr:              boolean
  blank:            boolean
  duplex:           boolean
  languages:        string[]
  defaultLanguages: string
}

/** Error text from a JSON error response, or `HTTP <status>`. */
async function errorText(r: Response): Promise<string> {
  const data = await r.json().catch(() => null) as { error?: string } | null
  return data?.error ?? `HTTP ${r.status}`
}

export const useScanStore = defineStore('scan', () => {
  const files     = ref<ScanFile[]>([])
  const isLoading = ref(false)
  const context   = ref<{ device: ScannerDevice | null } | null>(null)

  /** Reload the file list. Throws on HTTP errors (caller handles). */
  async function fetchFiles() {
    isLoading.value = true
    try {
      const r = await fetch('/api/v1/scans')
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const data = await r.json()
      files.value = data.files ?? []
    } finally {
      isLoading.value = false
    }
  }

  /** Load scanner context; failures leave `context` unchanged. */
  async function fetchContext() {
    try {
      const r = await fetch('/api/v1/scans/context')
      if (!r.ok) return
      context.value = await r.json()
    } catch {
      // best effort — UI degrades gracefully without context
    }
  }

  /**
   * Delete a scan file. Optimistic: the entry is removed locally without
   * checking the response status.
   */
  async function deleteFile(name: string) {
    await fetch(`/api/v1/scans/${encodeURIComponent(name)}`, { method: 'DELETE' })
    files.value = files.value.filter(f => f.name !== name)
  }

  // ── Presets ─────────────────────────────────────────────────────────────
  const presets       = ref<ScanPreset[]>([])
  const presetOptions = ref<PresetOptions | null>(null)

  /** Load presets and the editor's allowed values. Throws on HTTP errors. */
  async function fetchPresets() {
    const r = await fetch('/api/v1/scans/presets')
    if (!r.ok) throw new Error(await errorText(r))
    const data = await r.json() as { presets: ScanPreset[]; options: PresetOptions }
    presets.value = data.presets ?? []
    presetOptions.value = data.options ?? null
  }

  /**
   * Create (no `id`) or update a preset, then reload the list.
   * @throws Error with the server's validation message
   */
  async function savePreset(preset: Partial<ScanPreset>) {
    const { id, ...rest } = preset
    const body: Partial<ScanPreset> = { ...rest }
    delete body.builtin
    delete body.modified
    const r = await fetch(id ? `/api/v1/scans/presets/${encodeURIComponent(id)}` : '/api/v1/scans/presets', {
      method:  id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    })
    if (!r.ok) throw new Error(await errorText(r))
    await fetchPresets()
  }

  /** Delete a custom preset or reset a built-in one. */
  async function deletePreset(id: string) {
    const r = await fetch(`/api/v1/scans/presets/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (!r.ok) throw new Error(await errorText(r))
    await fetchPresets()
  }

  /**
   * One-tap scan with a preset. Resolves with the saved file name and the
   * queued processing job id (if any).
   */
  async function runPreset(id: string): Promise<{ name: string; jobId: string | null }> {
    const r = await fetch('/api/v1/scans/run', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ presetId: id }),
    })
    if (!r.ok) throw new Error(`Scan failed: ${await errorText(r)}`)
    const data = await r.json() as { name?: string; file?: { name?: string }; job?: { id: string } }
    if (data.job) void pollJobs()
    return { name: data.file?.name ?? data.name ?? '', jobId: data.job?.id ?? null }
  }

  // ── Processing jobs + capabilities ─────────────────────────────────────
  const jobs         = ref<ScanJob[]>([])
  const capabilities = ref<ScanCapabilities | null>(null)
  let pollTimer: ReturnType<typeof setTimeout> | null = null

  /** Load the job list once. Failures are ignored (panel just stays as is). */
  async function fetchJobs() {
    try {
      const r = await fetch('/api/v1/scans/jobs')
      if (r.ok) jobs.value = (await r.json() as { jobs: ScanJob[] }).jobs ?? []
    } catch { /* best effort */ }
  }

  /**
   * Poll the job list every 2 s while anything is queued or running; the
   * file list is refreshed when a job finishes (names/sizes change).
   */
  async function pollJobs() {
    if (pollTimer) return
    const tick = async () => {
      const wasActive = jobs.value.filter(j => j.status === 'queued' || j.status === 'running').map(j => j.id)
      await fetchJobs()
      const active = jobs.value.some(j => j.status === 'queued' || j.status === 'running')
      if (wasActive.some(id => jobs.value.find(j => j.id === id && j.status !== 'queued' && j.status !== 'running'))) {
        void fetchFiles().catch(() => {})
      }
      pollTimer = active ? setTimeout(tick, 2000) : null
    }
    pollTimer = setTimeout(tick, 300)
  }

  /** Stop polling (component unmount). */
  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = null
  }

  /** Load post-processing tool availability; failures leave it null. */
  async function fetchCapabilities() {
    try {
      const r = await fetch('/api/v1/scans/capabilities')
      if (r.ok) capabilities.value = await r.json() as ScanCapabilities
    } catch { /* best effort */ }
  }

  /** Queue processing for an existing scan. */
  async function processFile(name: string, processing: Partial<ProcessingOptions>) {
    const r = await fetch('/api/v1/scans/process', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ file: name, processing }),
    })
    if (!r.ok) throw new Error(await errorText(r))
    void pollJobs()
  }

  return {
    files, isLoading, context, fetchFiles, fetchContext, deleteFile,
    presets, presetOptions, fetchPresets, savePreset, deletePreset, runPreset,
    jobs, capabilities, fetchJobs, pollJobs, stopPolling, fetchCapabilities, processFile,
  }
})
