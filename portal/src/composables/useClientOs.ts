// Beta test version v1.3.0
/**
 * Client operating systems the Drivers & setup page has instructions for.
 * Detection is only used to pre-select a tab, never for anything security-relevant.
 */
export type ClientOs = 'windows' | 'macos' | 'linux' | 'ios' | 'android'

/**
 * Guess the visitor's OS from a User-Agent string.
 * iPadOS 13+ reports itself as "Macintosh"; touch support is used to tell it apart.
 */
export function detectClientOs(ua: string, maxTouchPoints = globalThis.navigator?.maxTouchPoints ?? 0): ClientOs | null {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  if (/Windows/i.test(ua)) return 'windows'
  if (/Macintosh|Mac OS X/i.test(ua)) return maxTouchPoints > 1 ? 'ios' : 'macos'
  if (/Linux|X11|CrOS/i.test(ua)) return 'linux'
  return null
}
