// Beta test version v1.3.0
/**
 * @store system
 * @description Pinia store for server-wide state: aggregated health (polled
 * by the shell/dashboard), host info, a snapshot of settings and whether
 * the first-run wizard has been completed (used by the router guard).
 *
 * API endpoints:
 * - `GET /api/v1/health`        → {@link HealthData}  (server/routes/health.js)
 * - `GET /api/v1/system/info`   → {@link SystemInfo}  (server/routes/system.js)
 * - `GET /api/v1/settings`      → key/value settings snapshot
 * - `GET /api/v1/wizard/state`  → `{ completed }`
 *
 * All fetches are best-effort: failures keep the previous value.
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

/** Health of one container/service. */
interface ServiceHealth {
  status: 'ok' | 'error' | 'offline' | 'unknown' | 'disabled'
  message?: string
  ip?: string
}

/** Scan-volume disk usage. */
interface DiskHealth {
  percentUsed:  number
  availableGb:  number
  status:       'ok' | 'warning' | 'critical'
}

/** Result of one printershare-doctor check; DoctorHealth is its last run. */
interface DoctorCheck { id: string; status: string; message: string }
interface DoctorHealth {
  overall: string
  checked_at: string | null
  stale: boolean
  fixes_applied: string[]
  problems: DoctorCheck[]
}

/** Payload of `GET /api/v1/health`. */
interface HealthData {
  status: string
  services: Record<string, ServiceHealth>
  disk?: DiskHealth | null
  doctor?: DoctorHealth | null
  timestamp: string
}

/** Payload of `GET /api/v1/system/info`. */
interface SystemInfo {
  hostname: string
  ip: string
  platform: string
  arch: string
  uptime: number
  version: string
}

export const useSystemStore = defineStore('system', () => {
  const health         = ref<HealthData | null>(null)
  const info           = ref<SystemInfo | null>(null)
  const settingsSnapshot = ref<Record<string, string> | null>(null)
  const wizardCompleted = ref<boolean | null>(null)
  const pollInterval   = ref<ReturnType<typeof setInterval> | null>(null)

  /** Refresh {@link health}; errors are swallowed (keeps last value). */
  async function fetchHealth() {
    try {
      const r = await fetch('/api/v1/health')
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      health.value = await r.json() as HealthData
    } catch { /* silent */ }
  }

  /** Refresh host info. */
  async function fetchInfo() {
    try {
      const r = await fetch('/api/v1/system/info')
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      info.value = await r.json() as SystemInfo
    } catch { /* silent */ }
  }

  /** Refresh the settings snapshot. */
  async function fetchSettingsSnapshot() {
    try {
      const r = await fetch('/api/v1/settings')
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      settingsSnapshot.value = await r.json() as Record<string, string>
    } catch { /* silent */ }
  }

  /**
   * Fetch wizard completion once and cache it. A network error counts as
   * "not completed" so the router sends the user to the wizard.
   */
  async function ensureWizardChecked() {
    if (wizardCompleted.value !== null) return
    try {
      const r = await fetch('/api/v1/wizard/state')
      const data = await r.json()
      wizardCompleted.value = Boolean(data.completed)
    } catch {
      wizardCompleted.value = false
    }
  }

  /**
   * Fetch health now and then every `intervalMs` (replaces any running poll).
   * @param intervalMs - Poll interval in ms (default 10 s).
   */
  function startPolling(intervalMs = 10_000) {
    fetchHealth()
    if (pollInterval.value) clearInterval(pollInterval.value)
    pollInterval.value = setInterval(fetchHealth, intervalMs)
  }

  /** Stop the health poll (call on unmount). */
  function stopPolling() {
    if (pollInterval.value) {
      clearInterval(pollInterval.value)
      pollInterval.value = null
    }
  }

  return {
    health,
    info,
    settingsSnapshot,
    wizardCompleted,
    fetchHealth,
    fetchInfo,
    fetchSettingsSnapshot,
    ensureWizardChecked,
    startPolling,
    stopPolling,
  }
})
