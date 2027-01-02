<!--
  HelpView — route `/help` ("Remote use & setup"). A plain-language guide
  for adding the shared printers and scanners on every kind of device, at
  home and away (Tailscale), with a compatibility table and a QR code that
  opens the Drivers & setup page on a phone.

  Static content only: no API calls, so it also works for signed-out
  visitors when PORTAL_PUBLIC_SETUP=true (bare page without the AppShell
  nav, like SetupView). Print-friendly: the `@media print` rules below hide
  the navigation and print link targets. The same content lives in
  docs/remote-access.md and docs/clients.md; keep them in step.
-->
<template>
  <component
    :is="guest ? 'div' : AppShell"
    v-bind="guest ? { class: 'min-h-screen bg-gray-50 p-4 sm:p-8' } : { title: 'Remote use & setup' }"
  >
    <article
      class="help-page max-w-3xl mx-auto space-y-6 text-sm text-gray-700"
      data-testid="help-page"
    >
      <header class="space-y-2">
        <h1 class="text-lg font-semibold text-gray-900">
          Printing and scanning from your devices
        </h1>
        <p>
          This guide explains how to use the shared printers and scanners from a computer, phone or tablet,
          at home and when you are away. For ready-made installers, open
          <RouterLink
            to="/setup"
            class="text-primary-600 hover:underline"
            data-testid="help-setup-link"
          >
            Drivers &amp; setup
          </RouterLink>
          on the device you want to set up.
        </p>
        <button
          type="button"
          class="no-print px-3 py-1.5 rounded-xl text-xs font-medium border border-gray-200 bg-white hover:bg-gray-50"
          @click="printPage"
        >
          Print this guide
        </button>
      </header>

      <!-- QR code -->
      <Card>
        <div class="flex flex-col sm:flex-row gap-4 items-start">
          <QrCode
            :value="setupUrl"
            :size="132"
            label="QR code that opens the Drivers and setup page"
          />
          <div class="space-y-1 min-w-0">
            <h2 class="text-sm font-semibold text-gray-900">
              Set up a phone or tablet
            </h2>
            <p>Point the phone's camera at this code. It opens the Drivers &amp; setup page on the phone.</p>
            <p
              class="font-mono text-xs text-gray-500 break-all"
              data-testid="help-setup-url"
            >
              {{ setupUrl }}
            </p>
          </div>
        </div>
      </Card>

      <!-- Home vs away -->
      <Card>
        <h2 class="text-sm font-semibold text-gray-900 mb-2">
          At home and away
        </h2>
        <div class="space-y-2">
          <p>
            <b>At home (same Wi-Fi or network):</b> most devices find the printers and scanners by themselves.
            This automatic discovery is called Bonjour or mDNS.
          </p>
          <p>
            <b>Away from home:</b> use <b>Tailscale</b>, a free app that connects your own devices privately.
            Install it on the device, sign in with the same account as the PrinterShare server, and switch it on.
          </p>
          <p class="rounded-lg bg-amber-50 text-amber-900 p-2">
            <b>Important:</b> Tailscale does not carry Bonjour/mDNS, so printers and scanners
            <b>do not appear automatically</b> over Tailscale. Add each printer once by its address instead: on the
            Drivers &amp; setup page choose <i>Away, over Tailscale</i> and use the installer, iPhone/iPad profile or
            address shown there. For scanning, use the web scanner in your browser.
          </p>
        </div>
      </Card>

      <!-- OS switcher -->
      <div
        class="flex flex-wrap gap-2 no-print"
        role="tablist"
        aria-label="Operating system"
      >
        <button
          v-for="o in CLIENT_OSES"
          :key="o.id"
          type="button"
          role="tab"
          :aria-selected="os === o.id"
          :data-testid="`help-tab-${o.id}`"
          class="px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors"
          :class="os === o.id ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'"
          @click="os = o.id"
        >
          {{ o.label }}
        </button>
      </div>

      <!-- Per-OS sections: the selected one on screen, all of them on paper -->
      <Card
        v-for="sec in SECTIONS"
        :key="sec.os"
        class="help-section"
        :class="{ 'screen-hidden': os !== sec.os }"
        :data-testid="`help-section-${sec.os}`"
      >
        <h2 class="text-sm font-semibold text-gray-900 mb-2">
          {{ sec.title }}
        </h2>
        <h3 class="text-xs font-semibold text-gray-900 uppercase tracking-wide mt-2 mb-1">
          Printing at home
        </h3>
        <ol class="list-decimal ml-5 space-y-1">
          <li
            v-for="(step, i) in sec.home"
            :key="i"
          >
            {{ step }}
          </li>
        </ol>
        <h3 class="text-xs font-semibold text-gray-900 uppercase tracking-wide mt-3 mb-1">
          Printing away (Tailscale)
        </h3>
        <ol class="list-decimal ml-5 space-y-1">
          <li
            v-for="(step, i) in sec.away"
            :key="i"
          >
            {{ step }}
          </li>
        </ol>
        <h3 class="text-xs font-semibold text-gray-900 uppercase tracking-wide mt-3 mb-1">
          Scanning
        </h3>
        <p>{{ sec.scan }}</p>
      </Card>

      <!-- Compatibility table -->
      <Card>
        <h2 class="text-sm font-semibold text-gray-900 mb-2">
          What works where
        </h2>
        <div
          class="overflow-x-auto -mx-1"
          data-testid="compat-table"
        >
          <table class="min-w-[36rem] w-full text-xs text-left">
            <thead class="text-gray-500">
              <tr>
                <th class="p-1.5 font-medium">
                  System
                </th>
                <th class="p-1.5 font-medium">
                  Printing
                </th>
                <th class="p-1.5 font-medium">
                  Scanning
                </th>
                <th class="p-1.5 font-medium">
                  Away (Tailscale)
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 align-top">
              <tr
                v-for="row in COMPAT"
                :key="row.system"
              >
                <td class="p-1.5 font-medium text-gray-900">
                  {{ row.system }}
                </td>
                <td class="p-1.5">
                  {{ row.print }}
                </td>
                <td class="p-1.5">
                  {{ row.scan }}
                </td>
                <td class="p-1.5">
                  {{ row.remote }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <!-- Troubleshooting -->
      <Card>
        <h2 class="text-sm font-semibold text-gray-900 mb-2">
          If something doesn't work
        </h2>
        <ul class="list-disc ml-5 space-y-1">
          <li>The printer doesn't appear at home: check the device is on the same Wi-Fi (not a guest network), then add it by address from Drivers &amp; setup.</li>
          <li>Nothing works away from home: open the Tailscale app and make sure it is switched on and signed in.</li>
          <li>Printing asks for a user name and password: use the printing login your administrator gave you.</li>
          <li>Scanning away from home: scanner apps can't find the scanner over Tailscale. Use the web scanner in your browser.</li>
        </ul>
      </Card>
    </article>
  </component>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import AppShell from '@/components/layout/AppShell.vue'
import Card from '@/components/ui/Card.vue'
import QrCode from '@/components/ui/QrCode.vue'
import { useAuthStore } from '@/stores/auth'
import { detectClientOs, CLIENT_OSES, type ClientOs } from '@/composables/useClientOs'

/** One OS's instructions: numbered steps at home / away and a scanning note. */
interface HelpSection { os: ClientOs; title: string; home: string[]; away: string[]; scan: string }
/** One row of the compatibility table. */
interface CompatRow { system: string; print: string; scan: string; remote: string }

const auth  = useAuthStore()
const guest = computed(() => auth.authEnabled && !auth.authenticated)
const os    = ref<ClientOs>(detectClientOs(globalThis.navigator?.userAgent ?? '', globalThis.navigator?.maxTouchPoints ?? 0) ?? 'windows')

/** Drivers & setup page on the host this guide was opened from (encoded in the QR code). */
const setupUrl = computed(() => `${globalThis.location?.origin ?? ''}/setup`)

/** Open the browser's print dialog. */
function printPage(): void {
  globalThis.print?.()
}

const SECTIONS: HelpSection[] = [
  {
    os: 'windows',
    title: 'Windows 11 / 10 (including Windows on ARM)',
    home: [
      'Open Drivers & setup on the PC and choose Windows.',
      'Download both installer files (.bat and .ps1) for your printer into the same folder.',
      'Double-click the .bat file and allow it to make changes. The printer is added with the driver built into Windows; no download from the printer maker is needed.',
      'Print from any program and pick the new printer.',
    ],
    away: [
      'Switch Tailscale on.',
      'Open Drivers & setup, choose "Away, over Tailscale", and download the installer again. This copy uses the Tailscale address.',
      'Run it like at home. The printer then works whenever Tailscale is on.',
    ],
    scan: 'Windows 11 can add the scanner under Settings → Bluetooth & devices → Printers & scanners. Otherwise install the free "Windows Scan" app from the Microsoft Store, or use the web scanner in your browser.',
  },
  {
    os: 'macos',
    title: 'Mac (macOS)',
    home: [
      'Usually nothing to do: choose File → Print and pick the printer.',
      'If it is missing: System Settings → Printers & Scanners → Add Printer, select it and click Add.',
    ],
    away: [
      'Switch Tailscale on.',
      'Open Drivers & setup, choose macOS and "Away, over Tailscale", download the installer (.sh) and run it in Terminal, or add the printer by hand with the address shown there (IP tab, protocol IPP).',
    ],
    scan: 'Open Image Capture or Preview → File → Import from Scanner (at home). Away, use the web scanner in your browser.',
  },
  {
    os: 'ios',
    title: 'iPhone and iPad',
    home: [
      'Nothing to install: tap Share → Print in any app and pick the printer.',
      'If it is missing (for example on a guest Wi-Fi), install the printer profile as described below.',
    ],
    away: [
      'Install Tailscale from the App Store, sign in and switch it on.',
      'Open Drivers & setup in Safari, choose "Away, over Tailscale", and tap "Install AirPrint profile" for your printer, then tap Allow.',
      'Open Settings → Profile Downloaded → Install. iOS shows "Unverified" because the profile isn\'t signed; that is expected and it only adds the printer.',
      'Print with Share → Print while Tailscale is on.',
    ],
    scan: 'Use the web scanner in Safari, or any AirScan/eSCL scanning app (at home).',
  },
  {
    os: 'android',
    title: 'Android phones and tablets (including Samsung and Amazon Fire)',
    home: [
      'Nothing to install on most phones: open a document or photo, choose Print (or Share → Print) and pick the printer. The built-in "Default Print Service" finds it.',
      'If it is missing: Settings → Connected devices → Connection preferences → Printing → Default Print Service → Add printer → "Add printer by IP address", and enter the address shown on Drivers & setup.',
      'Still missing? Install "Mopria Print Service" from Google Play and switch it on.',
      'Samsung: the printing settings are under Settings → Connections → More connection settings → Printing. Amazon Fire: Settings → Connected Devices → Printing.',
    ],
    away: [
      'Install Tailscale from Google Play (or the Amazon Appstore), sign in and switch it on.',
      'Open Drivers & setup, choose "Away, over Tailscale", and add the printer by IP address as above using the Tailscale address shown there.',
    ],
    scan: 'Install "Mopria Scan" from Google Play (at home, same Wi-Fi), or use the web scanner in your browser.',
  },
  {
    os: 'chromeos',
    title: 'Chromebook (ChromeOS)',
    home: [
      'Press Ctrl+P in any page or app; the printer usually appears by itself.',
      'If it is missing: Settings → Print and scan → Printers → Add printer → Add manually. Enter the address and queue shown on Drivers & setup and choose the IPP protocol.',
    ],
    away: [
      'Install Tailscale from Google Play, sign in and switch it on.',
      'Add the printer manually as above, using the Tailscale address shown on Drivers & setup with "Away, over Tailscale" selected.',
    ],
    scan: 'Open the built-in Scan app (at home, same network only). Away, use the web scanner in your browser.',
  },
  {
    os: 'linux',
    title: 'Linux and FreeBSD',
    home: [
      'Most desktops find the printer by themselves (Settings → Printers).',
      'Otherwise download the installer (.sh) from Drivers & setup and run it in a terminal. It needs CUPS (FreeBSD: install the cups package first).',
    ],
    away: [
      'Switch Tailscale on.',
      'Download the installer again with "Away, over Tailscale" selected and run it.',
    ],
    scan: 'Install sane-airscan; then Document Scanner, Simple Scan or XSane find the scanner (at home). Away, use the web scanner in your browser.',
  },
]

const COMPAT: CompatRow[] = [
  { system: 'Windows 11, Windows 10 (recent)', print: 'Installer; built-in Microsoft IPP Class Driver', scan: 'Windows Scan app, or web scanner', remote: 'Yes: Tailscale installer' },
  { system: 'Windows 10 (older builds)', print: 'Installer falls back to the built-in Microsoft PS Class Driver', scan: 'Windows Scan app, or web scanner', remote: 'Yes: Tailscale installer' },
  { system: 'Windows on ARM', print: 'Installer; built-in class drivers (no vendor x64 drivers needed)', scan: 'Windows Scan app, or web scanner', remote: 'Yes: Tailscale installer' },
  { system: 'macOS', print: 'AirPrint, automatic', scan: 'Image Capture / Preview', remote: 'Yes: installer or add by IP' },
  { system: 'iPhone / iPad (iOS, iPadOS)', print: 'AirPrint, automatic', scan: 'Web scanner, eSCL apps', remote: 'Yes: AirPrint profile' },
  { system: 'Android 8+ (incl. Samsung, Fire)', print: 'Default Print Service or Mopria', scan: 'Mopria Scan, or web scanner', remote: 'Yes: add by IP address' },
  { system: 'ChromeOS', print: 'Built-in (IPP), automatic or add manually', scan: 'Scan app (same network), or web scanner', remote: 'Yes: add manually; scan via web' },
  { system: 'Linux (Debian, Ubuntu, Fedora, Arch, …)', print: 'CUPS, IPP Everywhere (driverless)', scan: 'sane-airscan', remote: 'Yes: Tailscale installer' },
  { system: 'FreeBSD', print: 'CUPS (pkg install cups) + installer', scan: 'sane-airscan, or web scanner', remote: 'Yes: Tailscale installer' },
]
</script>

<style>
/* Show only the selected OS on screen; print every OS section. */
@media screen {
  .help-page .screen-hidden { display: none; }
}
/* Print: drop the app chrome, let content flow, show link targets. */
@media print {
  body:has(.help-page) header.h-14,
  body:has(.help-page) nav,
  body:has(.help-page) .no-print { display: none !important; }
  body:has(.help-page) .h-screen,
  body:has(.help-page) .overflow-hidden,
  body:has(.help-page) main { height: auto !important; overflow: visible !important; }
  body:has(.help-page) main { padding: 0 !important; }
  .help-page .help-section { break-inside: avoid; }
  .help-page a[href^="http"]::after { content: " (" attr(href) ")"; }
}
</style>
