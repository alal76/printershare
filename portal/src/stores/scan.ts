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

  return { files, isLoading, context, fetchFiles, fetchContext, deleteFile }
})
