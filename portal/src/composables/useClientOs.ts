// Beta test version v1.3.0
/**
 * @composable useClientOs
 * @description User-Agent based OS sniffing for the Drivers & setup and
 * Help pages (pre-selects the matching tab; a manual switcher is always
 * shown). Pure function, no API calls.
 */

/**
 * Client operating systems the Drivers & setup page has instructions for.
 * Detection is only used to pre-select a tab, never for anything security-relevant.
 */
export type ClientOs = 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'chromeos'

/** Tabs in display order, with labels. */
export const CLIENT_OSES: { id: ClientOs; label: string }[] = [
  { id: 'windows',  label: 'Windows' },
  { id: 'macos',    label: 'macOS' },
  { id: 'ios',      label: 'iPhone / iPad' },
  { id: 'android',  label: 'Android' },
  { id: 'chromeos', label: 'ChromeOS' },
  { id: 'linux',    label: 'Linux / BSD' },
]

/**
 * Guess the visitor's OS from a User-Agent string.
 * - ChromeOS ("CrOS") is checked before Android and Linux (its UA contains "Linux").
 * - iPadOS 13+ Safari reports "Macintosh"; more than one touch point means iPad.
 *
 * @param ua             - User-Agent string (usually `navigator.userAgent`).
 * @param maxTouchPoints - Touch points of the device; defaults to the
 *                         browser's value (0 outside a browser, e.g. in tests).
 * @returns Detected OS, or `null` when the UA is unrecognised.
 */
export function detectClientOs(ua: string, maxTouchPoints = globalThis.navigator?.maxTouchPoints ?? 0): ClientOs | null {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/CrOS/.test(ua)) return 'chromeos'
  if (/Android/i.test(ua)) return 'android'
  if (/Windows/i.test(ua)) return 'windows'
  if (/Macintosh|Mac OS X/i.test(ua)) return maxTouchPoints > 1 ? 'ios' : 'macos'
  if (/Linux|X11|FreeBSD|OpenBSD/i.test(ua)) return 'linux'
  return null
}
