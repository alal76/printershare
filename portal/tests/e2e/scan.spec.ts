/**
 * Scan page (/scan): one-tap presets and the preset editor, OCR/clean-up
 * options (incl. "not installed" state), the two-pass duplex flow for a
 * single-sided feeder (fronts → flip → backs → preview, Keep / Undo /
 * page-count mismatch), the processing-jobs panel and the scanner-button
 * section. API mocked.
 */
import { test, expect, type Page, type Request } from '@playwright/test'
import { mockApi } from './support/mock-api'

const PRESETS = [
  { id: 'receipt',  name: 'Receipt',  resolution: 300, mode: 'Grayscale', format: 'pdf', quality: 'medium', source: 'Flatbed', ocr: true,  deskew: true,  rotate: false, removeBlank: false, blankThreshold: 0.05, builtin: true, modified: false },
  { id: 'document', name: 'Document', resolution: 300, mode: 'Color',     format: 'pdf', quality: 'medium', source: 'Flatbed', ocr: true,  deskew: true,  rotate: true,  removeBlank: true,  blankThreshold: 0.05, builtin: true, modified: false },
  { id: 'photo',    name: 'Photo',    resolution: 600, mode: 'Color',     format: 'jpg', quality: 'high',   source: 'Flatbed', ocr: false, deskew: false, rotate: false, removeBlank: false, blankThreshold: 0.05, builtin: true, modified: false },
  { id: 'custom',   name: 'Custom',   resolution: 300, mode: 'Color',     format: 'pdf', quality: 'high',   source: 'Flatbed', ocr: false, deskew: false, rotate: false, removeBlank: false, blankThreshold: 0.05, builtin: true, modified: false },
]
const OPTIONS = { resolutions: [75, 100, 150, 200, 300, 600, 1200], modes: ['Color', 'Grayscale', 'Line Art'], formats: ['pdf', 'jpg', 'png', 'tiff'], qualities: ['high', 'medium', 'low'], sources: ['Flatbed', 'ADF'], maxCustom: 20 }
const CAPS = { ocr: true, blank: true, duplex: true, languages: ['eng'], defaultLanguages: 'eng', qpdf: true, pdftoppm: true, ocrmypdf: true }

async function setup(page: Page, overrides: Record<string, unknown> = {}) {
  await mockApi(page, {
    '/api/v1/scans/presets': { presets: PRESETS, options: OPTIONS },
    '/api/v1/scans/capabilities': CAPS,
    '/api/v1/scans/jobs': { jobs: [] },
    '/api/v1/scans/context': { device: null },
    ...overrides,
  })
}

/** Collect JSON bodies of requests matching method + path. */
function capture(page: Page, method: string, pathname: string): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = []
  page.on('request', (r: Request) => {
    if (r.method() === method && new URL(r.url()).pathname === pathname) bodies.push(r.postDataJSON() ?? {})
  })
  return bodies
}

test.describe('Scan presets', () => {
  test('one tap scans with the preset', async ({ page }) => {
    await setup(page)
    const runs = capture(page, 'POST', '/api/v1/scans/run')
    await page.route('**/api/v1/scans/run', route => route.fulfill({ json: { name: 'scan_receipt.pdf', job: { id: 'j1', status: 'queued' } } }))
    await page.goto('/scan')
    await page.getByTestId('preset-receipt').click()
    await expect(page.getByText('Receipt scanned')).toBeVisible()
    expect(runs[0]).toEqual({ presetId: 'receipt' })
  })

  test('editing a preset saves it and shows server validation errors', async ({ page }) => {
    await setup(page)
    let calls = 0
    const puts = capture(page, 'PUT', '/api/v1/scans/presets/receipt')
    await page.route('**/api/v1/scans/presets/receipt', route => {
      calls++
      return calls === 1
        ? route.fulfill({ status: 400, json: { error: 'resolution must be one of 75, 100' } })
        : route.fulfill({ json: { preset: PRESETS[0] } })
    })
    await page.goto('/scan')
    await page.getByRole('button', { name: 'Edit presets' }).click()
    await page.getByRole('button', { name: 'Receipt', exact: true }).last().click()
    await page.locator('#preset-resolution').selectOption('600')
    await page.getByRole('button', { name: 'Save preset' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'resolution must be one of' })).toBeVisible()
    await page.getByRole('button', { name: 'Save preset' }).click()
    await expect(page.getByText('Preset saved')).toBeVisible()
    expect(puts[0]).toMatchObject({ name: 'Receipt', resolution: 600, ocr: true })
    expect(puts[0]).not.toHaveProperty('builtin')
  })
})

test.describe('Processing options', () => {
  test('manual scan sends the chosen OCR / clean-up options', async ({ page }) => {
    await setup(page)
    const runs = capture(page, 'POST', '/api/v1/scans/run')
    await page.route('**/api/v1/scans/run', route => route.fulfill({ json: { name: 'scan.pdf' } }))
    await page.goto('/scan')
    await page.getByTestId('proc-ocr').check()
    await page.getByTestId('proc-removeBlank').check()
    await expect(page.locator('#blank-threshold')).toBeVisible()
    await page.getByRole('button', { name: /^Scan$/ }).click()
    await expect(page.getByText('Scan complete')).toBeVisible()
    expect(runs[0]['processing']).toEqual({ ocr: true, deskew: false, rotate: false, removeBlank: true, blankThreshold: 0.05 })
  })

  test('OCR options are disabled when the server has no OCR tools', async ({ page }) => {
    await setup(page, { '/api/v1/scans/capabilities': { ...CAPS, ocr: false, ocrmypdf: false, languages: [] } })
    await page.goto('/scan')
    await expect(page.getByTestId('proc-ocr')).toBeDisabled()
    await expect(page.getByTestId('proc-removeBlank')).toBeEnabled()
    await expect(page.getByText(/OCR tools are not installed/).first()).toBeVisible()
  })

  test('failed jobs say the original was kept', async ({ page }) => {
    await setup(page, {
      '/api/v1/scans/jobs': { jobs: [{ id: 'j1', file: 'scan_1.pdf', status: 'failed', steps: [], removedPages: [], warnings: [], error: 'ocrmypdf failed (exit 2)', source: 'ui', destination: null, queuedAt: '2027-01-02T10:00:00Z', finishedAt: '2027-01-02T10:00:05Z' }] },
    })
    await page.goto('/scan')
    await expect(page.getByTestId('job-failed')).toContainText('ocrmypdf failed (exit 2) — the original scan was kept.')
  })
})

test.describe('Double-sided with a single-sided feeder', () => {
  /** Select ADF + duplex and start the flow; `/run` answers fronts then backs. */
  async function startDuplex(page: Page) {
    let n = 0
    await page.route('**/api/v1/scans/run', route => route.fulfill({ json: { name: ++n === 1 ? 'fronts.pdf' : `backs-${n}.pdf` } }))
    await page.goto('/scan')
    await page.locator('#scan-source').selectOption('ADF')
    await page.getByLabel('Double-sided (feeder scans one side)').check()
    await page.getByRole('button', { name: 'Start double-sided scan' }).click()
    await expect(page.getByTestId('duplex-panel')).toContainText('step 1 of 3')
    await page.getByRole('button', { name: 'Scan fronts' }).click()
    await expect(page.getByTestId('duplex-panel')).toContainText('Fronts saved (fronts.pdf)')
  }

  test('fronts → flip → backs → preview → Keep', async ({ page }) => {
    await setup(page)
    const runs = capture(page, 'POST', '/api/v1/scans/run')
    const duplex = capture(page, 'POST', '/api/v1/scans/duplex')
    const deletes: string[] = []
    page.on('request', r => { if (r.method() === 'DELETE') deletes.push(decodeURIComponent(new URL(r.url()).pathname)) })
    await page.route('**/api/v1/scans/duplex', route => route.fulfill({
      json: { name: 'scan-duplex.pdf', pages: 4, order: [{ src: 'front', page: 1 }, { src: 'back', page: 2 }, { src: 'front', page: 2 }, { src: 'back', page: 1 }] },
    }))
    await startDuplex(page)
    await page.getByRole('button', { name: 'Flip stack and scan backs' }).click()
    const order = page.getByRole('list', { name: 'Page order' })
    await expect(order).toContainText('Page 1: front 1')
    await expect(order).toContainText('Page 2: back 1')
    await expect(order).toContainText('Page 4: back 2')
    await expect(page.getByRole('link', { name: 'Open the PDF to check it' })).toHaveAttribute('href', '/api/v1/scans/scan-duplex.pdf')
    await page.getByRole('button', { name: 'Keep' }).click()
    await expect(page.getByText('Double-sided scan saved')).toBeVisible()
    expect(runs.map(r => [r['batch'], (r['params'] as Record<string, unknown>)['source']])).toEqual([['auto', 'ADF'], ['auto', 'ADF']])
    expect(duplex[0]).toEqual({ fronts: 'fronts.pdf', backs: 'backs-2.pdf' })
    expect(deletes).toEqual(['/api/v1/scans/fronts.pdf', '/api/v1/scans/backs-2.pdf'])
  })

  test('Undo deletes only the combined PDF', async ({ page }) => {
    await setup(page)
    const deletes: string[] = []
    page.on('request', r => { if (r.method() === 'DELETE') deletes.push(decodeURIComponent(new URL(r.url()).pathname)) })
    await page.route('**/api/v1/scans/duplex', route => route.fulfill({ json: { name: 'scan-duplex.pdf', pages: 2, order: [{ src: 'front', page: 1 }, { src: 'back', page: 1 }] } }))
    await startDuplex(page)
    await page.getByRole('button', { name: 'Flip stack and scan backs' }).click()
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByText('Merge undone')).toBeVisible()
    expect(deletes).toEqual(['/api/v1/scans/scan-duplex.pdf'])
  })

  test('unequal page counts show a clear error and allow rescanning the backs', async ({ page }) => {
    await setup(page)
    const deletes: string[] = []
    page.on('request', r => { if (r.method() === 'DELETE') deletes.push(decodeURIComponent(new URL(r.url()).pathname)) })
    let attempt = 0
    await page.route('**/api/v1/scans/duplex', route => (++attempt === 1
      ? route.fulfill({ status: 400, json: { error: 'The fronts scan has 3 pages but the backs scan has 2. Check the stack.', fronts: 3, backs: 2 } })
      : route.fulfill({ json: { name: 'scan-duplex.pdf', pages: 6, order: [] } })))
    await startDuplex(page)
    await page.getByRole('button', { name: 'Flip stack and scan backs' }).click()
    await expect(page.getByRole('alert').filter({ hasText: '3 pages but the backs scan has 2' })).toBeVisible()
    await page.getByRole('button', { name: 'Scan backs again' }).click()
    expect(deletes).toEqual(['/api/v1/scans/backs-2.pdf'])
    await page.getByRole('button', { name: 'Flip stack and scan backs' }).click()
    await expect(page.getByText('Combined into')).toBeVisible()
  })
})

test.describe('Scanner button', () => {
  test('detects buttons and shows the generated scanbd config', async ({ page }) => {
    await setup(page, {
      '/api/v1/scans/buttons': {
        config: { enabled: false, device: '', actions: [{ button: 'scan', presetId: 'document', destination: 'scans', folder: '' }] },
        scanbdConfig: 'device printershare {\n    filter = "^.*"\n}\n',
        tokenFile: '/app/data/scanner-button.token', script: '/usr/local/bin/printershare-button.sh', paperlessAvailable: false, native: false,
      },
      '/api/v1/scans/buttons/detect': { device: 'pixma:04A9190D', buttons: [{ name: 'button-1', description: 'Button 1' }], supported: true },
    })
    const puts = capture(page, 'PUT', '/api/v1/scans/buttons')
    await page.route('**/api/v1/scans/buttons', route => (route.request().method() === 'PUT'
      ? route.fulfill({ json: { config: { ...route.request().postDataJSON() }, scanbdConfig: 'device printershare {\n    action printershare_scan {\n    }\n}\n' } })
      : route.fallback()))
    await page.goto('/scan')
    await page.getByText('Scanner button', { exact: true }).click()
    await expect(page.getByTestId('scanbd-config')).toContainText('device printershare {')
    await page.getByRole('button', { name: 'Check scanner buttons' }).click()
    await expect(page.getByTestId('button-detect-result')).toContainText('pixma:04A9190D reports 1 button: button-1')
    await page.getByLabel('Enable scanner buttons').check()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByTestId('scanbd-config')).toContainText('action printershare_scan')
    expect(puts[0]).toMatchObject({ enabled: true, device: 'pixma:04A9190D' })
  })

  test('says so when the scanner reports no buttons', async ({ page }) => {
    await setup(page, {
      '/api/v1/scans/buttons': { config: { enabled: false, device: '', actions: [] }, scanbdConfig: '', tokenFile: '/app/data/scanner-button.token', script: '/usr/local/bin/printershare-button.sh', paperlessAvailable: false, native: true },
      '/api/v1/scans/buttons/detect': { device: 'airscan:e0:Office', buttons: [], supported: false },
    })
    await page.goto('/scan')
    await page.getByText('Scanner button', { exact: true }).click()
    await page.getByRole('button', { name: 'Check scanner buttons' }).click()
    await expect(page.getByTestId('button-detect-result')).toContainText('does not report any buttons')
  })
})
