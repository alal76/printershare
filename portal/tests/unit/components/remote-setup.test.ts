// Beta test version v1.3.0
/** Client OS detection and the QR code component. */
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import { encode } from 'uqr'
import { detectClientOs } from '../../../src/composables/useClientOs'
import QrCode from '../../../src/components/ui/QrCode.vue'

describe('detectClientOs', () => {
  it.each([
    ['Mozilla/5.0 (X11; CrOS x86_64 15633.69.0) AppleWebKit/537.36 Chrome/119.0 Safari/537.36', 0, 'chromeos'],
    ['Mozilla/5.0 (Linux; Android 11; CrOS) AppleWebKit/537.36', 0, 'chromeos'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15', 5, 'ios'], // iPadOS
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15', 0, 'macos'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5, 'ios'],
    ['Mozilla/5.0 (Linux; Android 14; SM-X700) AppleWebKit/537.36', 5, 'android'],
    ['Mozilla/5.0 (Windows NT 10.0; ARM64)', 0, 'windows'],
    ['Mozilla/5.0 (X11; FreeBSD amd64; rv:120.0) Gecko/20100101 Firefox/120.0', 0, 'linux'],
    ['curl/8.0', 0, null],
  ])('%s (touch %d) → %s', (ua, touch, want) => {
    expect(detectClientOs(ua, touch)).toBe(want)
  })
})

describe('QrCode', () => {
  it('draws exactly the encoder\'s dark modules, with an accessible label', () => {
    const value = 'http://printershare.local/setup'
    const w = mount(QrCode, { props: { value, size: 120 } })
    const svg = w.get('svg')
    const m = encode(value, { border: 2, ecc: 'M' })
    expect(svg.attributes('viewBox')).toBe(`0 0 ${m.size} ${m.size}`)
    expect(svg.attributes('aria-label')).toContain(value)
    const dark = m.data.flat().filter(Boolean).length
    expect((w.get('path').attributes('d').match(/M/g) ?? []).length).toBe(dark)
  })
})
