/**
 * Shared API mock for e2e specs that visit many routes (layout/overflow,
 * navigation). Routes every `/api/v1/**` request to a canned JSON body so
 * each view renders realistic content without a backend; unknown
 * endpoints get `{}`. Host names are documentation placeholders only.
 */
import type { Page } from '@playwright/test'

export const BASE = 'http://printershare.local'

/** Build the /api/v1/setup payload for one printer, LAN or Tailscale. */
export function mockSetup(via: 'lan' | 'tailscale' = 'lan', tailscaleAvailable = true) {
  const host = via === 'tailscale' ? 'printershare.example-tailnet.ts.net' : 'printershare.local'
  const portal = `http://${host}`
  const q = via === 'tailscale' ? '?via=tailscale' : ''
  const api = `${portal}/api/v1/setup/printers/Office_Laser`
  return {
    host,
    portalBase: portal,
    via,
    tailscale: tailscaleAvailable
      ? { available: true, host: 'printershare.example-tailnet.ts.net', source: 'magicdns' }
      : { available: false, host: null, source: null },
    publicSetup: true,
    guestPrinting: false,
    detectedOs: 'windows',
    scanWebUrl: `${portal}/scanner/`,
    printers: [{
      name: 'Office_Laser',
      info: 'Office Laser With A Rather Long Descriptive Name For Wrapping',
      makeModel: 'Samsung SCX-3400 Series',
      location: '',
      shared: true,
      urls: {
        ipp: `ipp://${host}:631/printers/Office_Laser`,
        http: `http://${host}:631/printers/Office_Laser`,
        ppd: `http://${host}:631/printers/Office_Laser.ppd`,
        installSh: `${api}/install.sh${q}`,
        installPs1: `${api}/install.ps1${q}`,
        installBat: `${api}/install.bat${q}`,
        ppdDownload: `${api}/ppd`,
        mobileconfig: `${api}/airprint.mobileconfig${q}`,
      },
      vendorDrivers: [{ label: 'Vendor support', url: 'https://example.com/drivers' }],
      localDrivers: {},
    }],
    scanners: [{ device: 'airscan:e0:x', vendor: 'Samsung', model: 'SCX-3400', type: 'eSCL' }],
  }
}

/** A paired satellite as returned by GET /api/v1/satellites. */
export function mockSatellite(over: Record<string, unknown> = {}) {
  return {
    id: 'sat_0123456789abcdef',
    name: 'pi-zero-second-house',
    label: 'Second house',
    address: 'fd7a:115c:a1e0::9',
    version: '1.3.0',
    createdAt: '2027-01-01T10:00:00.000Z',
    lastSeen: new Date().toISOString(),
    online: true,
    report: {
      announced: { printers: ['Office_Laser'], scanner: true },
      shared: [{ id: 'Study_Laser', name: 'Study Laser', model: 'Brother HL-L2350DW', rp: 'ipp/print', relayPort: 8631, online: true, address: '192.168.1.77' }],
      relays: [
        { name: 'ipp', port: 631, ok: true, connections: 12, lastError: '' },
        { name: 'escl', port: 8090, ok: true, connections: 3, lastError: '' },
      ],
      discovered: [{ name: 'Brother HL-L2350DW series', address: '192.168.1.77' }],
    },
    queues: {},
    ...over,
  }
}

const FIXTURES: Record<string, unknown> = {
  '/api/v1/satellites': { satellites: [mockSatellite()], pendingTokens: [], mainHost: 'printershare.example-tailnet.ts.net', escl: true },
  '/api/v1/auth/config': { authEnabled: false, publicSetup: true },
  '/api/v1/auth/me': { authenticated: true, authEnabled: false },
  '/api/v1/health': {
    status: 'ok',
    services: {
      cups: { status: 'ok', uptime: 3600 },
      scanservjs: { status: 'ok', uptime: 3600 },
      samba: { status: 'ok', uptime: 3600 },
    },
  },
  '/api/v1/devices': {
    usb: [],
    printers: [{
      name: 'Office_Laser', state: 'idle', stateReasons: [], location: 'Study room upstairs',
      makeModel: 'Samsung SCX-3400 Series', uri: 'ipp://localhost:631/printers/Office_Laser',
      hasDriver: true, driverName: 'Samsung SCX-3400 Series',
    }],
  },
  '/api/v1/scans': { files: [] },
  '/api/v1/printer/queue': { jobs: [], status: 'ok' },
  '/api/v1/jobs': { jobs: [] },
  '/api/v1/settings': { PORTAL_AUTH: 'false', GUEST_PRINTING: 'false', ALLOWED_NETWORKS: '192.168.1.0/24' },
  '/api/v1/services/components': { components: [], native: false },
}

/** Install the catch-all API mock on `page` (call before `page.goto`). */
export async function mockApi(page: Page, overrides: Record<string, unknown> = {}): Promise<void> {
  await page.route(/\/api\/v1\//, async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/v1/setup') {
      const via = url.searchParams.get('via') === 'tailscale' ? 'tailscale' : 'lan'
      return route.fulfill({ json: overrides['/api/v1/setup'] ?? mockSetup(via) })
    }
    const body = overrides[url.pathname] ?? FIXTURES[url.pathname] ?? {}
    return route.fulfill({ json: body })
  })
}
