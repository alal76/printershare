<!-- Beta test version v1.3.0 -->
<!--
  SetupView — route `/setup` ("Drivers & setup"). Per-OS instructions for
  adding the shared printers/scanners on a client: copyable IPP URLs,
  one-click installers (install.sh / .ps1 / .bat), AirPrint profiles for
  iPhone/iPad, PPD download, vendor driver links, admin-supplied drivers.

  "Where is this device?" switches between the local network and
  Tailscale: with Tailscale every URL/installer/profile is built for the
  tailnet name (GET /api/v1/setup?via=tailscale), because Bonjour/mDNS
  discovery does not work over Tailscale.

  API: GET /api/v1/setup[?via=tailscale] (plus download links under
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
          Pick your device below. Phones, tablets, Macs and Chromebooks need no driver; Windows and Linux
          get a one-click installer for each shared printer.
          <RouterLink
            to="/help"
            class="text-primary-600 hover:underline whitespace-nowrap"
            data-testid="help-link"
          >
            Step-by-step guide →
          </RouterLink>
        </p>
      </div>

      <!-- OS switcher (pre-selected from the browser, always changeable) -->
      <div
        class="flex flex-wrap gap-2"
        role="tablist"
        aria-label="Operating system"
      >
        <button
          v-for="o in CLIENT_OSES"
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

      <!-- Local network vs Tailscale -->
      <div
        class="rounded-xl border border-gray-200 bg-white p-3 space-y-2"
        data-testid="where-switch"
      >
        <p class="text-xs font-medium text-gray-700">
          Where is this device?
        </p>
        <div
          class="flex flex-wrap gap-2"
          role="radiogroup"
          aria-label="Network"
        >
          <button
            type="button"
            role="radio"
            :aria-checked="via === 'lan'"
            class="px-3 py-1.5 rounded-xl text-xs font-medium border"
            :class="via === 'lan' ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'"
            data-testid="via-lan"
            @click="setVia('lan')"
          >
            Same network (home / office Wi-Fi)
          </button>
          <button
            type="button"
            role="radio"
            :aria-checked="via === 'tailscale'"
            :disabled="!tailscaleAvailable"
            class="px-3 py-1.5 rounded-xl text-xs font-medium border disabled:opacity-50"
            :class="via === 'tailscale' ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'"
            data-testid="via-tailscale"
            @click="setVia('tailscale')"
          >
            Away, over Tailscale
          </button>
        </div>
        <p
          v-if="via === 'tailscale' && data"
          class="text-xs text-indigo-900 bg-indigo-50 rounded-lg p-2 break-words"
          data-testid="tailscale-note"
        >
          Using <span class="font-mono break-all">{{ data.host }}</span>. Tailscale does not carry Bonjour/mDNS, so
          printers and scanners will <strong>not appear automatically</strong>: add each printer by address with the
          installer, profile or URL below. Install Tailscale on this device and sign in to the same tailnet first.
        </p>
        <p
          v-else-if="data && !tailscaleAvailable"
          class="text-xs text-gray-500"
          data-testid="tailscale-unavailable"
        >
          Remote use over Tailscale is not available: Tailscale is not connected on the server and
          PRINTERSHARE_TAILSCALE_HOST is not set. See the
          <RouterLink
            to="/help"
            class="text-primary-600 hover:underline"
          >
            guide
          </RouterLink>.
        </p>
        <p
          v-else-if="data"
          class="text-xs text-gray-500"
        >
          On the same network, printers are found automatically (Bonjour/mDNS). Away from home, choose Tailscale.
        </p>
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
            class="mt-4 border border-gray-100 rounded-xl p-4 space-y-3 min-w-0"
            data-testid="setup-printer"
          >
            <div class="min-w-0">
              <p class="text-sm font-medium text-gray-900 break-words">
                {{ p.info }}
                <span
                  v-if="!p.shared"
                  class="ml-2 text-xs text-amber-600"
                >(not shared on the network)</span>
              </p>
              <p class="text-xs text-gray-500 break-all">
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
                the built-in Microsoft IPP Class Driver (Windows 11 and recent Windows 10), or falls back to the
                built-in Microsoft PS Class Driver (generic PostScript; older Windows 10 builds and Windows on ARM);
                PrinterShare converts the job for the printer.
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
              <p v-if="os === 'macos' && via === 'tailscale'">
                Over Tailscale, add the printer by address: run the installer below, or System Settings → Printers &amp;
                Scanners → Add Printer → IP tab, Address <span class="font-mono break-all">{{ ippHostPort(p) }}</span>,
                Protocol “Internet Printing Protocol – IPP”, Queue <span class="font-mono break-all">printers/{{ p.name }}</span>.
              </p>
              <p v-else-if="os === 'macos'">
                Usually nothing to install: the printer appears in the Print dialog through AirPrint
                (System Settings → Printers &amp; Scanners → Add Printer if it doesn't). The installer below adds it
                by address when Bonjour can't reach this network.
              </p>
              <p v-else>
                Works on Debian/Ubuntu/Fedora/Arch and other CUPS systems (FreeBSD: install the
                <span class="font-mono">cups</span> package first). The installer adds a driverless (IPP Everywhere) queue.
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

            <!-- iPhone / iPad -->
            <div
              v-else-if="os === 'ios'"
              class="text-xs text-gray-600 space-y-2"
              data-testid="ios-instructions"
            >
              <p v-if="via === 'lan'">
                No driver needed. Tap Share → Print in any app; the printer appears through AirPrint when your iPhone
                or iPad is on the same Wi-Fi. If it doesn't (guest Wi-Fi, separate network), install the profile:
              </p>
              <p v-else>
                Over Tailscale, AirPrint can't find printers by itself. Install this profile once; the printer then
                appears under Share → Print whenever Tailscale is switched on:
              </p>
              <a
                :href="p.urls.mobileconfig"
                class="btn bg-primary-600 text-white hover:bg-primary-700 px-3 py-1.5 text-xs rounded-xl inline-block"
                data-testid="mobileconfig-link"
              >Install AirPrint profile{{ via === 'tailscale' ? ' (Tailscale)' : '' }}</a>
              <ol class="list-decimal ml-4 space-y-0.5">
                <li>Open this page in <b>Safari</b>, tap the button, then tap <b>Allow</b>.</li>
                <li>Open <b>Settings</b> → <b>Profile Downloaded</b> (or General → VPN &amp; Device Management) → <b>Install</b>.</li>
                <li>iOS labels the profile “Unverified” because it isn't signed. That is expected; it only adds this printer.</li>
              </ol>
            </div>

            <!-- Android -->
            <div
              v-else-if="os === 'android'"
              class="text-xs text-gray-600 space-y-2"
              data-testid="android-instructions"
            >
              <p v-if="via === 'lan'">
                No driver needed. In any app choose Print (or Share → Print); Android's built-in
                <b>Default Print Service</b> finds the printer on the same Wi-Fi.
              </p>
              <p>
                If it doesn't appear{{ via === 'tailscale' ? ' (always the case over Tailscale)' : '' }}: Settings →
                Connected devices → Connection preferences → Printing → Default Print Service → ⋮ → <b>Add printer</b> →
                “Add printer by IP address”, and enter <span class="font-mono break-all">{{ data.host }}</span>.
                Some print apps ask for the full address instead:
              </p>
              <CopyLine
                label="Printer address"
                :text="p.urls.ipp"
              />
              <p>
                Alternatively install <b>Mopria Print Service</b> from Google Play (⋮ → Add printer → manual).
                Samsung phones and tablets: Settings → Connections → More connection settings → Printing.
                Amazon Fire tablets: Settings → Connected Devices → Printing (built-in print service).
              </p>
              <p
                v-if="data.guestPrinting === false"
                class="text-amber-700"
              >
                If printing asks for a password and then fails, ask the administrator to allow guest printing:
                many Android print services can't send a password.
              </p>
            </div>

            <!-- ChromeOS -->
            <div
              v-else
              class="text-xs text-gray-600 space-y-2"
              data-testid="chromeos-instructions"
            >
              <p v-if="via === 'lan'">
                No driver needed. Printers on the same network usually appear by themselves under Settings →
                Print and scan → Printers (older versions: Settings → Advanced → Printing) or in the print dialog.
              </p>
              <p>
                To add it by address: Settings → Print and scan → Printers → <b>Add printer</b> → <b>Add manually</b>:
                Address <span class="font-mono break-all">{{ ippHostPort(p) }}</span>, Protocol <b>IPP</b>,
                Queue <span class="font-mono break-all">printers/{{ p.name }}</span>. Leave the manufacturer on
                “Generic” / IPP Everywhere if asked.
              </p>
              <CopyLine
                label="Queue"
                :text="`printers/${p.name}`"
              />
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
                  class="break-all"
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
                  class="break-all"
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
            <p
              v-if="via === 'tailscale'"
              class="text-indigo-900"
            >
              Over Tailscale, scanner apps can't discover the scanner (no Bonjour). Use the web scanner below;
              it works in any browser.
            </p>
            <p v-else-if="os === 'macos'">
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
            <p v-else-if="os === 'chromeos'">
              Open the built-in <b>Scan</b> app (Launcher → Scan). It finds eSCL scanners on the same network only;
              otherwise use the web scanner below.
            </p>
            <p v-else>
              Install <b>Mopria Scan</b> from Google Play (finds eSCL scanners on the same Wi-Fi), or use the web
              scanner below.
            </p>
            <p class="break-all">
              Works everywhere, any browser:
              <a
                :href="data.scanWebUrl"
                class="text-primary-600 hover:underline"
              >{{ data.scanWebUrl }}</a>
              <span v-if="guest"> (may ask for the portal login)</span>
            </p>
          </div>
        </Card>

        <!-- ── Open on another device ───────────────────────────────── -->
        <Card>
          <div class="flex flex-col sm:flex-row gap-4 items-start">
            <QrCode
              :value="pageUrl"
              :size="132"
              label="QR code that opens this setup page"
            />
            <div class="text-xs text-gray-600 space-y-1 min-w-0">
              <p class="text-sm font-medium text-gray-900">
                Set up a phone or tablet
              </p>
              <p>Point the phone's camera at this code to open this page there.</p>
              <p class="font-mono break-all text-gray-500">
                {{ pageUrl }}
              </p>
            </div>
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
import QrCode from '@/components/ui/QrCode.vue'
import { useAuthStore } from '@/stores/auth'
import { useToastStore } from '@/stores/toast'
import { detectClientOs, CLIENT_OSES, type ClientOs } from '@/composables/useClientOs'

interface SetupPrinter {
  name: string
  info: string
  makeModel: string
  location: string
  shared: boolean
  urls: {
    ipp: string; http: string; ppd: string; installSh: string; installPs1: string
    installBat: string; ppdDownload: string; mobileconfig: string
  }
  vendorDrivers: { label: string; url: string }[]
  localDrivers: Partial<Record<ClientOs, string[]>>
}
interface SetupScanner { device: string; vendor: string; model: string; type: string }
interface SetupData {
  host: string
  portalBase: string
  via?: 'lan' | 'tailscale'
  tailscale?: { available: boolean; host: string | null; source: 'config' | 'magicdns' | 'ip' | null }
  publicSetup: boolean
  guestPrinting?: boolean
  detectedOs: ClientOs | 'unknown'
  scanWebUrl: string
  printers: SetupPrinter[]
  scanners: SetupScanner[]
}

const auth  = useAuthStore()
const toast = useToastStore()
const guest = computed(() => auth.authEnabled && !auth.authenticated)

const os        = ref<ClientOs>(detectClientOs(globalThis.navigator?.userAgent ?? '') ?? 'windows')
const via       = ref<'lan' | 'tailscale'>('lan')
const data      = ref<SetupData | null>(null)
const loading   = ref(true)
const loadError = ref<string | null>(null)
const tailscaleAvailable = ref(false)

/** This page's URL for the QR code (portal base as the server saw it, so it works from a phone). */
const pageUrl = computed(() => `${data.value?.portalBase ?? globalThis.location?.origin ?? ''}/setup`)

/** Load the setup data for the chosen network (`via`). */
async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const r = await fetch(via.value === 'tailscale' ? '/api/v1/setup?via=tailscale' : '/api/v1/setup')
    if (!r.ok) {
      const body = await r.json().catch(() => ({})) as { error?: string }
      throw new Error(body.error ?? `HTTP ${r.status}`)
    }
    data.value = await r.json() as SetupData
    tailscaleAvailable.value = Boolean(data.value.tailscale?.available)
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

/** Switch between local-network and Tailscale URLs and reload. */
function setVia(v: 'lan' | 'tailscale'): void {
  if (via.value === v) return
  via.value = v
  void load()
}

onMounted(load)

/** `host:port` part of the printer's ipp:// URL (for "add by address" dialogs). */
function ippHostPort(p: SetupPrinter): string {
  const m = /^ipps?:\/\/([^/]+)\//.exec(p.urls.ipp)
  return m ? m[1] : p.urls.ipp
}

/** PowerShell one-liner that downloads and runs the queue's install.ps1. */
function winOneLiner(p: SetupPrinter): string {
  return `powershell -NoProfile -ExecutionPolicy Bypass -Command "iwr -UseBasicParsing '${p.urls.installPs1}' -OutFile $env:TEMP\\ps-setup.ps1; & $env:TEMP\\ps-setup.ps1"`
}

/** Admin-supplied driver files for the selected OS. */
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
    return () => h('div', { class: 'flex items-center gap-2 p-2 rounded-lg bg-gray-50 min-w-0' }, [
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
