/**
 * Sites view (/sites): satellite list with online state and what each one
 * announces, pairing-token dialog, "Add as queue" for shared-back printers,
 * removal, and the empty / no-Tailscale states. API mocked.
 */
import { test, expect } from '@playwright/test'
import { mockApi, mockSatellite } from './support/mock-api'

test.describe('Sites', () => {
  test('lists satellites with state, announcements and shared printers', async ({ page }) => {
    await mockApi(page, {
      '/api/v1/satellites': {
        satellites: [mockSatellite(), mockSatellite({ id: 'sat_fedcba9876543210', name: 'pi-office', label: '', online: false, lastSeen: '2027-01-01T10:00:00.000Z' })],
        pendingTokens: [], mainHost: 'printershare.example-tailnet.ts.net',
      },
    })
    await page.goto('/sites')
    await expect(page.getByTestId('satellite-card')).toHaveCount(2)
    await expect(page.getByTestId('satellite-state-sat_0123456789abcdef')).toHaveText(/Online/)
    await expect(page.getByTestId('satellite-state-sat_fedcba9876543210')).toHaveText(/Offline/)
    await expect(page.getByTestId('satellite-announces').first()).toContainText('Office_Laser')
    await expect(page.getByTestId('satellite-announces').first()).toContainText('Scanner (eSCL)')
    await expect(page.getByTestId('shared-printer').first()).toContainText('found at 192.168.1.77')
  })

  test('Add satellite shows the one-time pairing settings', async ({ page }) => {
    await mockApi(page)
    const token = 'x'.repeat(43)
    await page.route('**/api/v1/satellites/pairing-tokens', route => route.fulfill({
      status: 201,
      json: {
        token, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), mainHost: 'printershare.example-tailnet.ts.net',
        env: `PRINTERSHARE_ROLE=satellite\nSATELLITE_MAIN_HOST=printershare.example-tailnet.ts.net\nSATELLITE_PAIRING_TOKEN=${token}\n`,
      },
    }))
    await page.goto('/sites')
    await page.getByTestId('add-satellite').click()
    await expect(page.getByTestId('pairing-dialog')).toBeVisible()
    await expect(page.getByTestId('pairing-env')).toContainText('SATELLITE_MAIN_HOST=printershare.example-tailnet.ts.net')
    await expect(page.getByTestId('pairing-env')).toContainText(`SATELLITE_PAIRING_TOKEN=${token}`)
  })

  test('"Add as queue" creates a queue for a shared-back printer', async ({ page }) => {
    let added = false
    await mockApi(page)
    await page.route('**/api/v1/satellites/sat_0123456789abcdef/printers/Study_Laser/queue', (route) => {
      added = true
      return route.fulfill({ status: 201, json: { queue: 'Study_Laser', uri: 'ipp://[fd7a:115c:a1e0::9]:8631/ipp/print' } })
    })
    await page.goto('/sites')
    await page.getByTestId('add-queue-Study_Laser').click()
    await expect.poll(() => added).toBe(true)
  })

  test('remove asks for confirmation and calls DELETE', async ({ page }) => {
    let method = ''
    await mockApi(page)
    await page.route('**/api/v1/satellites/sat_0123456789abcdef', (route) => {
      method = route.request().method()
      return route.fulfill({ json: { ok: true } })
    })
    page.on('dialog', d => d.accept())
    await page.goto('/sites')
    await page.getByTestId('remove-sat_0123456789abcdef').click()
    await expect.poll(() => method).toBe('DELETE')
  })

  test('empty state and missing Tailscale name', async ({ page }) => {
    await mockApi(page, { '/api/v1/satellites': { satellites: [], pendingTokens: [], mainHost: null } })
    await page.goto('/sites')
    await expect(page.getByTestId('no-satellites')).toBeVisible()
    await expect(page.getByTestId('no-tailscale')).toBeVisible()
  })

  test('reachable from the navigation', async ({ page }) => {
    await mockApi(page)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/dashboard')
    await page.getByTestId('nav-sidebar').getByRole('link', { name: 'Sites' }).click()
    await expect(page).toHaveURL(/\/sites$/)
  })
})
