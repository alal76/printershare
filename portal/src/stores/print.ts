// Beta test version v1.3.0
/**
 * @store print
 * @description Pinia store for the Print page: upload-and-print plus the
 * job queue of the default printer.
 *
 * API endpoints (see `server/routes/print.js`):
 * - `POST   /api/v1/printer/print`     multipart `file` + `printer`
 * - `GET    /api/v1/printer/queue`     → `{ status, jobs }`
 * - `DELETE /api/v1/printer/jobs/:id`
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

/** A CUPS job as listed in the queue. */
export interface PrintJob {
  id:      string
  name:    string
  state:   string
  created: string
}

/**
 * Upload a file and submit it as a print job.
 * @param file    - Document to print (type/size checked server-side).
 * @param printer - Queue name, or `'default'` for the CUPS default.
 * @returns Parsed JSON response from the server.
 * @throws Error carrying the backend's `{ error }` message on non-2xx.
 */
async function printFile(file: File, printer = 'default') {
  const fd = new FormData()
  fd.append('file', file)
  fd.append('printer', printer)
  const r = await fetch('/api/v1/printer/print', { method: 'POST', body: fd })
  if (!r.ok) {
    const err = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    throw new Error(err.error ?? 'Print failed')
  }
  return r.json()
}

export const usePrintStore = defineStore('print', () => {
  const jobs        = ref<PrintJob[]>([])
  const printerState = ref<'ok' | 'error' | 'offline' | 'unknown'>('unknown')
  const isLoading   = ref(false)

  /** Reload printer status and job list. Throws on HTTP errors. */
  async function fetchQueue() {
    isLoading.value = true
    try {
      const r = await fetch('/api/v1/printer/queue')
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const data = await r.json()
      printerState.value = data.status ?? 'unknown'
      jobs.value = data.jobs ?? []
    } finally {
      isLoading.value = false
    }
  }

  /** Cancel a job; optimistic local removal (response not checked). */
  async function cancelJob(id: string) {
    await fetch(`/api/v1/printer/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' })
    jobs.value = jobs.value.filter(j => j.id !== id)
  }

  return { jobs, printerState, isLoading, fetchQueue, printFile, cancelJob }
})
