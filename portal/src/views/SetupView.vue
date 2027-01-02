<!-- Beta test version v1.3.0 -->
<!--
  SetupView — route `/setup` ("Drivers & setup"). Per-OS instructions for
  adding the shared printers/scanners on a client: copyable IPP URLs,
  one-click installer downloads (install.sh / .ps1 / .bat), PPD download,
  vendor driver links and admin-supplied driver files.
  API: GET /api/v1/setup (plus download links under
  /api/v1/setup/printers/:queue/...).
  When PORTAL_PUBLIC_SETUP=true, signed-out visitors can open it too; they
  get a bare page without the AppShell nav (`guest` mode).
-->
<template>
  <component
    :is="guest ? 'div' : AppShell"
    v-bind="guest ? { class: 'min-h-screen bg-gray-50 p-4 sm:p-8' } : { title: 'Drivers & setup' }"
  >
    <div class="max-w-3xl space-y-6 mx-auto">
      <div>
        <h1
          v-if="guest"
          class="text-lg font-semibold text-gray-900 mb-1"
        >
          PrinterShare — Drivers &amp; setup
        </h1>
        <p class="text-sm text-gray-500">
          Pick your device below. Phones and Macs need no driver at all; Windows and Linux
          get a one-click installer for each shared printer.
        </p>
      </div>

      <!-- OS tabs -->
      <div
        class="flex flex-wrap gap-2"
        role="tablist"
        aria-label="Operating system"
      >
        <button
          v-for="o in OSES"
          :key="o.id"
          type="button"
          role="tab"
          :aria-selected="os === o.id"
          class="px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors"
          :class="os === o.id ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'"
          @click="os = o.id"
        >
          {{ o.label }}
        </button>
      </div>

      <p
        v-if="loading"
        class="text-sm text-gray-500"
      >
        Loading shared devices…
      </p>
      <p
        v-else-if="loadError"
        class="text-sm text-red-600"
      >
        {{ loadError }}
      </p>

      <template v-else-if="data">
        <!-- ── Printers ─────────────────────────────────────────────── -->
        <Card>
          <h2 class="text-sm font-semibold text-gray-900 mb-1">
            Shared printers ({{ data.printers.length }})
          </h2>
          <p
            v-if="data.printers.length === 0"
            class="text-xs text-gray-500"
          >
            No printers are configured yet. An administrator can add one on the Devices page.
          </p>

          <div
            v-for="p in data.printers"
            :key="p.name"
            class="mt-4 border border-gray-100 rounded-xl p-4 space-y-3"
            data-testid="setup-printer"
          >
            <div>
              <p class="text-sm font-medium text-gray-900">
                {{ p.info }}
                <span
                  v-if="!p.shared"
                  class="ml-2 text-xs text-amber-600"
                >(not shared on the network)</span>
              </p>
              <p class="text-xs text-gray-500">
                Queue <span class="font-mono">{{ p.name }}</span><span v-if="p.makeModel"> · {{ p.makeModel }}</span>
              </p>
            </div>

            <!-- Windows -->
            <div
              v-if="os === 'windows'"
              class="space-y-2 text-xs text-gray-600"
            >
              <div class="flex flex-wrap gap-2">
                <a
                  :href="p.urls.installBat"
                  class="btn bg-primary-600 text-white hover:bg-primary-700 px-3 py-1.5 text-xs rounded-xl"
                  download
                >Download installer (.bat)</a>
                <a
                  :href="p.urls.installPs1"
                  class="btn bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 px-3 py-1.5 text-xs rounded-xl"
                  download
                >PowerShell script (.ps1)</a>
              </div>
              <p>
                Download both files to the same folder and double-click the <b>.bat</b>. It adds the printer with
                the built-in Microsoft IPP Class Driver, or falls back to the built-in Microsoft PS Class Driver
                (generic PostScript); PrinterShare converts the job for the printer.
              </p>
              <CopyLine
                v-if="data.publicSetup"
                label="PowerShell one-liner"
                :text="winOneLiner(p)"
              />
              <p>
                By hand: Settings → Bluetooth &amp; devices → Printers &amp; scanners → Add device →
                “The printer that I want isn't listed” → “Select a shared printer by name”, then pick
                “Microsoft PS Class Driver”:
              </p>
              <CopyLine
                label="Printer URL"
                :text="p.urls.http"
              />
            </div>

            <!-- macOS / Linux -->
            <div
              v-else-if="os === 'macos' || os === 'linux'"
              class="space-y-2 text-xs text-gray-600"
            >
              <p v-if="os === 'macos'">
                Usually nothing to install: the printer appears in the Print dialog through AirPrint
                (System Settings → Printers &amp; Scanners → Add Printer if it doesn't). The installer below adds it
                by address when Bonjour can't reach this network.
              </p>
              <div class="flex flex-wrap gap-2">
                <a
                  :href="p.urls.installSh"
                  class="btn bg-primary-600 text-white hover:bg-primary-700 px-3 py-1.5 text-xs rounded-xl"
                  download
                >Download installer (.sh)</a>
                <a
                  :href="p.urls.ppdDownload"
                  class="btn bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 px-3 py-1.5 text-xs rounded-xl"
                  download
                >PPD file</a>
              </div>
              <CopyLine
                v-if="data.publicSetup"
                label="Terminal one-liner"
                :text="`curl -fsSL '${p.urls.installSh}' | sh`"
              />
              <CopyLine
                v-else
                label="Run the downloaded installer"
                :text="`sh ~/Downloads/printershare-${p.name}.sh`"
              />
              <CopyLine
                label="Or by hand"
                :text="`sudo lpadmin -p ${p.name} -E -v ${p.urls.ipp} -m everywhere`"
              />
            </div>

            <!-- iOS / Android -->
            <div
              v-else
              class="text-xs text-gray-600 space-y-1"
            >
              <p v-if="os === 'ios'">
                No driver needed. Tap Share → Print in any app; the printer appears through AirPrint
                when your iPhone or iPad is on the same Wi-Fi.
              </p>
              <p v-else>
                No driver needed. Android 8+ includes the Default Print Service (Mopria-based); if the printer
                doesn't appear under Print, install “Mopria Print Service” from Google Play and turn it on.
              </p>
            </div>

            <!-- Driver downloads -->
            <div
              v-if="localDriversFor(p).length || p.vendorDrivers.length"
              class="text-xs text-gray-600 space-y-1 pt-2 border-t border-gray-100"
            >
              <p class="font-medium text-gray-700">
                Vendor drivers (optional)
              </p>
              <ul class="space-y-0.5">
                <li
                  v-for="f in localDriversFor(p)"
                  :key="f"
                >
                  <a
                    :href="driverFileUrl(p.name, f)"
                    class="text-primary-600 hover:underline"
                    download
                  >{{ f }}</a>
                </li>
                <li
                  v-for="v in p.vendorDrivers"
                  :key="v.url"
                >
                  <a
                    :href="v.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-primary-600 hover:underline"
                  >{{ v.label }}</a>
                </li>
              </ul>
            </div>
          </div>
        </Card>

        <!-- ── Scanners ─────────────────────────────────────────────── -->
        <Card>
          <h2 class="text-sm font-semibold text-gray-900 mb-1">
            Shared scanners ({{ data.scanners.length }})
          </h2>
          <ul
            v-if="data.scanners.length"
            class="text-xs text-gray-600 mb-3 space-y-0.5"
          >
            <li
              v-for="s in data.scanners"
              :key="s.device"
              data-testid="setup-scanner"
            >
              {{ s.vendor }} {{ s.model }} <span class="text-gray-400">({{ s.type }})</span>
            </li>
          </ul>
          <p
            v-else
            class="text-xs text-gray-500 mb-3"
          >
            No scanner detected right now (it may be switched off).
          </p>
          <div class="text-xs text-gray-600 space-y-2">
            <p v-if="os === 'macos'">
              Open Image Capture or Preview → File → Import from Scanner. The scanner is announced over
              AirScan (eSCL), no driver needed.
            </p>
            <p v-else-if="os === 'windows'">
              Windows 11 can add eSCL scanners under Settings → Printers &amp; scanners → Add device; if it doesn't
              appear, install the free “Windows Scan” app from the Microsoft Store, or use the web scanner below.
            </p>
            <p v-else-if="os === 'linux'">
              Install <span class="font-mono">sane-airscan</span> (Debian/Ubuntu: <span class="font-mono">sudo apt install sane-airscan</span>),
              then any SANE app (Document Scanner, Simple Scan, XSane) finds it.
            </p>
            <p v-else-if="os === 'ios'">
              Use the web scanner below, or any AirScan/eSCL app from the App Store.
            </p>
            <p v-else>
              Use the web scanner below, or an eSCL-capable scanning app from Google Play.
            </p>
            <p>
              Works everywhere, any browser:
              <a
                :href="data.scanWebUrl"
                class="text-primary-600 hover:underline"
              >{{ data.scanWebUrl }}</a>
              <span v-if="guest"> (may ask for the portal login)</span>
            </p>
          </div>
        </Card>
      </template>
    </div>
  </component>
</template>

<script setup lang="ts">
import { ref, onMounted, defineComponent, h, computed } from 'vue'
import AppShell from '@/components/layout/AppShell.vue'
import Card from '@/components/ui/Card.vue'
import { useAuthStore } from '@/stores/auth'
import { useToastStore } from '@/stores/toast'
import { detectClientOs, type ClientOs } from '@/composables/useClientOs'

interface SetupPrinter {
  name: string
  info: string
  makeModel: string
  location: string
  shared: boolean
  urls: { ipp: string; http: string; ppd: string; installSh: string; installPs1: string; installBat: string; ppdDownload: string }
  vendorDrivers: { label: string; url: string }[]
  localDrivers: Partial<Record<ClientOs, string[]>>
}
interface SetupScanner { device: string; vendor: string; model: string; type: string }
interface SetupData {
  host: string
  portalBase: string
  publicSetup: boolean
  detectedOs: ClientOs | 'unknown'
  scanWebUrl: string
  printers: SetupPrinter[]
  scanners: SetupScanner[]
}

const OSES: { id: ClientOs; label: string }[] = [
  { id: 'windows', label: 'Windows' },
  { id: 'macos',   label: 'macOS' },
  { id: 'linux',   label: 'Linux' },
  { id: 'ios',     label: 'iPhone / iPad' },
  { id: 'android', label: 'Android' },
]

const auth  = useAuthStore()
const toast = useToastStore()
const guest = computed(() => auth.authEnabled && !auth.authenticated)

const os        = ref<ClientOs>(detectClientOs(globalThis.navigator?.userAgent ?? '') ?? 'windows')
const data      = ref<SetupData | null>(null)
const loading   = ref(true)
const loadError = ref<string | null>(null)

onMounted(async () => {
  try {
    const r = await fetch('/api/v1/setup')
    if (!r.ok) {
      const body = await r.json().catch(() => ({})) as { error?: string }
      throw new Error(body.error ?? `HTTP ${r.status}`)
    }
    data.value = await r.json() as SetupData
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
})

/** PowerShell one-liner that downloads and runs the queue's install.ps1. */
function winOneLiner(p: SetupPrinter): string {
  return `powershell -NoProfile -ExecutionPolicy Bypass -Command "iwr -UseBasicParsing '${p.urls.installPs1}' -OutFile $env:TEMP\\ps-setup.ps1; & $env:TEMP\\ps-setup.ps1"`
}

function localDriversFor(p: SetupPrinter): string[] {
  return p.localDrivers[os.value] ?? []
}

/** Download URL for an admin-supplied driver file for the selected OS. */
function driverFileUrl(queue: string, file: string): string {
  return `/api/v1/setup/printers/${encodeURIComponent(queue)}/drivers/${os.value}/${encodeURIComponent(file)}`
}

/** A labelled, copyable command/URL line. */
const CopyLine = defineComponent({
  props: { label: { type: String, required: true }, text: { type: String, required: true } },
  setup(props) {
    async function copy() {
      try {
        await navigator.clipboard.writeText(props.text)
        toast.success('Copied!', `${props.label} copied to clipboard`)
      } catch {
        toast.error('Copy failed', 'Your browser did not allow clipboard access')
      }
    }
    return () => h('div', { class: 'flex items-center gap-2 p-2 rounded-lg bg-gray-50' }, [
      h('div', { class: 'flex-1 min-w-0' }, [
        h('p', { class: 'text-[11px] font-medium text-gray-500' }, props.label),
        h('p', { class: 'font-mono text-xs text-gray-700 break-all' }, props.text),
      ]),
      h('button', {
        type: 'button',
        class: 'px-2 py-1 rounded-lg text-xs text-primary-600 hover:bg-primary-50 flex-shrink-0',
        'aria-label': `Copy ${props.label}`,
        onClick: copy,
      }, 'Copy'),
    ])
  },
})
</script>
