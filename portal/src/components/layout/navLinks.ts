// Beta test version v1.3.0
/**
 * Navigation entries shared by the desktop sidebar, the tablet rail and the
 * phone bottom bar (+ its "More" sheet), so every screen size reaches the
 * same pages.
 */
import type { Component } from 'vue'
import {
  LayoutDashboardIcon, UsbIcon, ScanIcon, PrinterIcon, ShareIcon,
  DownloadIcon, FileTextIcon, SettingsIcon, LifeBuoyIcon, Building2Icon,
} from 'lucide-vue-next'

export interface NavLink { to: string; label: string; short: string; icon: Component }

/** Shown directly in the phone bottom bar. */
export const primaryLinks: NavLink[] = [
  { to: '/dashboard', label: 'Dashboard', short: 'Home',    icon: LayoutDashboardIcon },
  { to: '/devices',   label: 'Devices',   short: 'Devices', icon: UsbIcon },
  { to: '/scan',      label: 'Scan',      short: 'Scan',    icon: ScanIcon },
  { to: '/print',     label: 'Print',     short: 'Print',   icon: PrinterIcon },
]

/** In the phone "More" sheet; listed normally in the sidebar/rail. */
export const secondaryLinks: NavLink[] = [
  { to: '/sharing',   label: 'Sharing',           short: 'Sharing',  icon: ShareIcon },
  { to: '/setup',     label: 'Drivers & setup',   short: 'Setup',    icon: DownloadIcon },
  { to: '/sites',     label: 'Sites',             short: 'Sites',    icon: Building2Icon },
  { to: '/help',      label: 'Remote use & help', short: 'Help',     icon: LifeBuoyIcon },
  { to: '/docs',      label: 'Documents',         short: 'Docs',     icon: FileTextIcon },
  { to: '/settings',  label: 'Settings',          short: 'Settings', icon: SettingsIcon },
]

/** True if `current` is `path` or nested below it. */
export function isActivePath(current: string, path: string): boolean {
  return current === path || current.startsWith(path + '/')
}
