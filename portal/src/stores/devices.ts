// Beta test version v1.3.0
/**
 * @store devices
 * @description Pinia store for everything attached to the print server:
 * USB devices seen on the bus, CUPS print queues, SANE scanners and
 * manually-added network (eSCL/WSD) scanners. Used by the Devices page,
 * the Dashboard inventory and the Print/Scan pages.
 *
 * API endpoints (all under `/api/v1/devices`, see `server/routes/devices.js`):
 * - `GET    /`                              → `{ usb, printers, scanners }`
 * - `POST   /printer`, `DELETE /printer/:name`, `POST /printer/auto-add`
 * - `POST   /printer/:name/{ppd,default,test,action,option}`
 * - `GET    /printer/:name/attributes`, `GET /drivers?q=`
 * - `POST   /scanner/default`, `GET|POST /scanner/network`,
 *   `DELETE /scanner/network/:name`, `POST /reset`
 *
 * Mutating actions throw on failure (callers show a toast); the list
 * fetches record the failure in `error` instead.
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

/** A USB device as reported by the server's lsusb-based detection. */
export interface UsbDevice {
  bus:          string
  device:       string
  vid:          string
  pid:          string
  vidpid:       string
  name:         string
  make:         string
  model:        string
  capabilities: {
    print: boolean
    scan:  boolean
    fax:   boolean
    escl:  boolean
  }
}

/** A CUPS print queue, including IPP state reasons and driver binding. */
export interface CupsPrinter {
  name:         string
  state:        'idle' | 'busy' | 'disabled' | 'unknown'
  uri:          string
  accepting:    boolean
  stateReasons: string[]
  statusMsg:    string
  location:     string
  info:         string
  jobCount:     number
  default:      boolean
  hasDriver:    boolean
  driverName:   string | null
}

/** Queue-control verbs accepted by `POST /printer/:name/action`. */
export type PrinterAction = 'enable' | 'disable' | 'accept' | 'reject' | 'cancel-jobs' | 'resume'

/** One PPD/IPP option (e.g. PageSize, Duplex) with its choices. */
export interface PrinterOption {
  key:     string
  label:   string
  current: string | null
  values:  { value: string; label: string; current: boolean }[]
}

/** A SANE backend device (`scanimage -L`). */
export interface SaneScanner {
  device:  string
  vendor:  string
  model:   string
  type:    string
  default: boolean
}

/** A network scanner registered with the SANE airscan backend. */
export interface NetworkScanner {
  name:     string
  url:      string
  protocol: string
  disabled: boolean
}

/** Devices store (setup-style Pinia store; see file header). */
export const useDevicesStore = defineStore('devices', () => {
  const usb            = ref<UsbDevice[]>([])
  const printers       = ref<CupsPrinter[]>([])
  const scanners       = ref<SaneScanner[]>([])
  const networkScanners = ref<NetworkScanner[]>([])
  const loading  = ref(false)
  const error    = ref<string | null>(null)

  /** Load manually added network scanners; silently ignored where unsupported. */
  async function fetchNetworkScanners() {
    try {
      const r = await fetch('/api/v1/devices/scanner/network')
      if (!r.ok) return // native-only feature — silently skip if unavailable
      const data = await r.json() as { scanners: NetworkScanner[] }
      networkScanners.value = data.scanners ?? []
    } catch { /* best-effort — not fatal if unreachable */ }
  }

  /**
   * Register a network scanner and refresh both scanner lists.
   * @param name     - Display name (validated server-side).
   * @param url      - eSCL/WSD endpoint URL.
   * @param protocol - `'eSCL'` or `'WSD'`.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function addNetworkScanner(name: string, url: string, protocol: 'eSCL' | 'WSD'): Promise<void> {
    const r = await fetch('/api/v1/devices/scanner/network', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ name, url, protocol }),
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Failed to add network scanner')
    }
    await fetchNetworkScanners()
    await fetchDevices()
  }

  /**
   * Unregister a network scanner by name.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function removeNetworkScanner(name: string): Promise<void> {
    const r = await fetch(`/api/v1/devices/scanner/network/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Failed to remove network scanner')
    }
    networkScanners.value = networkScanners.value.filter(s => s.name !== name)
  }

  /** Reload USB devices, printers and scanners; sets `loading`/`error`. */
  async function fetchDevices() {
    loading.value = true
    error.value   = null
    try {
      const r = await fetch('/api/v1/devices')
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const data = await r.json()
      usb.value      = data.usb      ?? []
      printers.value = data.printers ?? []
      scanners.value = data.scanners ?? []
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  /**
   * Create a CUPS queue.
   * @param name   - Queue name.
   * @param uri    - Device URI (usb://, ipp://, socket://, lpd://, ...).
   * @param driver - Optional `lpinfo -m` driver id; omitted = server picks
   *                 (driverless/IPP Everywhere where possible).
   * @returns The driver the server actually used.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function addPrinter(name: string, uri: string, driver?: string): Promise<{ driver: string }> {
    const r = await fetch('/api/v1/devices/printer', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ name, uri, driver: driver || undefined }),
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Failed to add printer')
    }
    const data = await r.json() as { driver: string }
    await fetchDevices()
    return data
  }

  /**
   * Upload a vendor PPD file (multipart field `ppd`) and bind it to a queue.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function uploadPpd(name: string, file: File): Promise<void> {
    const form = new FormData()
    form.append('ppd', file)
    const r = await fetch(`/api/v1/devices/printer/${encodeURIComponent(name)}/ppd`, {
      method: 'POST',
      body:   form,
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Failed to apply PPD')
    }
    await fetchDevices()
  }

  /**
   * Delete a CUPS queue and drop it from local state.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function removePrinter(name: string): Promise<void> {
    const r = await fetch(`/api/v1/devices/printer/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Failed to remove printer')
    }
    printers.value = printers.value.filter(p => p.name !== name)
  }

  /**
   * Let the server create a queue for a detected USB device.
   * @param vidpid - `vvvv:pppp` USB id from {@link UsbDevice.vidpid}.
   * @param name   - Optional queue name override.
   * @returns The created queue's name and URI.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function autoAddPrinter(vidpid: string, name?: string): Promise<{ name: string; uri: string }> {
    const r = await fetch('/api/v1/devices/printer/auto-add', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ vidpid, name }),
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Auto-add failed')
    }
    const data = await r.json() as { name: string; uri: string }
    await fetchDevices()
    return data
  }

  /**
   * Remove all printer queues (factory-reset of the device setup).
   * @returns Removed queue names and per-queue error strings.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function resetAll(): Promise<{ removed: string[]; errors: string[] }> {
    const r = await fetch('/api/v1/devices/reset', { method: 'POST' })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Reset failed')
    }
    const data = await r.json() as { removed: string[]; errors: string[] }
    await fetchDevices()
    return data
  }

  /**
   * Make a queue the CUPS default destination.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function setDefaultPrinter(name: string): Promise<void> {
    const r = await fetch(`/api/v1/devices/printer/${encodeURIComponent(name)}/default`, {
      method: 'POST',
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Failed to set default printer')
    }
    await fetchDevices()
  }

  /**
   * Set the default SANE device used by the Scan page.
   * @throws Error carrying the backend's `{ error }` message on non-2xx.
   */
  async function setDefaultScanner(device: string): Promise<void> {
    const r = await fetch('/api/v1/devices/scanner/default', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ device }),
    })
    if (!r.ok) {
      const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      throw new Error(e.error ?? 'Failed to set default scanner')
    }
    await fetchDevices()
  }

  return {
    usb, printers, scanners, loading, error,
    fetchDevices, addPrinter, autoAddPrinter, removePrinter,
    resetAll, testPrint: testPrintDevice,
    printerAction: printerActionFn,
    fetchPrinterAttributes: fetchPrinterAttributesFn,
    setPrinterOption: setPrinterOptionFn,
    setDefaultPrinter, setDefaultScanner, uploadPpd,
    networkScanners, fetchNetworkScanners, addNetworkScanner, removeNetworkScanner,
  }
})

/** One entry from the driver catalogue search. */
export interface DriverOption {
  id:          string
  description: string
}

/**
 * Search the installed driver/PPD catalogue (`lpinfo -m` — foomatic-db,
 * gutenprint, hplip). Used to pick a real driver for printers that don't
 * support driverless IPP Everywhere (older network printers, socket://
 * and lpd:// raw queues).
 *
 * @param q - Free-text search (make/model).
 * @returns Matching driver ids and descriptions.
 * @throws Error carrying the backend's `{ error }` message on non-2xx.
 */
export async function searchDrivers(q: string): Promise<DriverOption[]> {
  const r = await fetch(`/api/v1/devices/drivers?q=${encodeURIComponent(q)}`)
  if (!r.ok) {
    const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    throw new Error((e as { error?: string }).error ?? 'Driver search failed')
  }
  const data = await r.json() as { drivers: DriverOption[] }
  return data.drivers ?? []
}

/**
 * Send a test page to the named printer.
 * Defined outside the store to satisfy the lint rule "prefer-top-level-await".
 *
 * @returns Server confirmation message.
 * @throws Error carrying the backend's `{ error }` message on non-2xx.
 */
export async function testPrintDevice(name: string): Promise<string> {
  const r = await fetch(`/api/v1/devices/printer/${encodeURIComponent(name)}/test`, {
    method: 'POST',
  })
  if (!r.ok) {
    const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    throw new Error((e as { error?: string }).error ?? 'Test print failed')
  }
  const data = await r.json() as { message?: string }
  return data.message ?? 'Test page sent'
}

/**
 * Run a queue-control action (pause/resume/accept/reject/cancel jobs).
 * Exposed on the store as `printerAction`.
 * @throws Error carrying the backend's `{ error }` message on non-2xx.
 */
export async function printerActionFn(name: string, action: PrinterAction): Promise<void> {
  const r = await fetch(`/api/v1/devices/printer/${encodeURIComponent(name)}/action`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ action }),
  })
  if (!r.ok) {
    const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    throw new Error((e as { error?: string }).error ?? 'Action failed')
  }
}

/**
 * Load the configurable options of a queue. Exposed as `fetchPrinterAttributes`.
 * @throws Error carrying the backend's `{ error }` message on non-2xx.
 */
export async function fetchPrinterAttributesFn(name: string): Promise<PrinterOption[]> {
  const r = await fetch(`/api/v1/devices/printer/${encodeURIComponent(name)}/attributes`)
  if (!r.ok) {
    const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    throw new Error((e as { error?: string }).error ?? 'Could not load attributes')
  }
  const data = await r.json() as { options?: PrinterOption[] }
  return data.options ?? []
}

/**
 * Set a queue default option (`lpadmin -o key=value` server-side).
 * Exposed as `setPrinterOption`.
 * @throws Error carrying the backend's `{ error }` message on non-2xx.
 */
export async function setPrinterOptionFn(name: string, key: string, value: string): Promise<void> {
  const r = await fetch(`/api/v1/devices/printer/${encodeURIComponent(name)}/option`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ key, value }),
  })
  if (!r.ok) {
    const e = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    throw new Error((e as { error?: string }).error ?? 'Could not set option')
  }
}
