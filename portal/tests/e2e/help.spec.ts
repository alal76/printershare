/**
 * "Remote use & setup" guide (/help): per-OS sections with a manual
 * switcher, the Tailscale/mDNS explanation, the compatibility table and
 * the QR code that opens /setup on the current host.
 */
import { test, expect } from '@playwright/test'
import { mockApi } from './support/mock-api'

test.describe('Remote use & setup guide', () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page)
    await page.goto('/help')
  })

  test('explains Tailscale and mDNS and shows the QR code for /setup', async ({ page }) => {
    await expect(page.getByTestId('help-page')).toContainText('Tailscale does not carry Bonjour/mDNS')
    await expect(page.getByTestId('qr-code')).toBeVisible()
    await expect(page.getByTestId('help-setup-url')).toHaveText(/^http:\/\/localhost:4173\/setup$/)
  })

  test('OS switcher shows one section at a time', async ({ page }) => {
    await page.getByTestId('help-tab-chromeos').click()
    await expect(page.getByTestId('help-section-chromeos')).toBeVisible()
    await expect(page.getByTestId('help-section-windows')).toBeHidden()
    await page.getByTestId('help-tab-ios').click()
    await expect(page.getByTestId('help-section-ios')).toContainText('Profile Downloaded')
    await page.getByTestId('help-tab-android').click()
    await expect(page.getByTestId('help-section-android')).toContainText('Mopria')
  })

  test('compatibility table covers every platform', async ({ page }) => {
    const table = page.getByTestId('compat-table')
    for (const name of ['Windows 11', 'Windows 10 (older builds)', 'Windows on ARM', 'macOS', 'iPhone / iPad', 'Android', 'ChromeOS', 'Linux', 'FreeBSD']) {
      await expect(table).toContainText(name)
    }
  })

  test('print media shows every OS section and hides navigation', async ({ page }) => {
    await page.emulateMedia({ media: 'print' })
    for (const os of ['windows', 'macos', 'ios', 'android', 'chromeos', 'linux']) {
      await expect(page.getByTestId(`help-section-${os}`)).toBeVisible()
    }
    await expect(page.locator('nav').first()).toBeHidden()
  })

  test('links to Drivers & setup', async ({ page }) => {
    await page.getByTestId('help-setup-link').click()
    await expect(page).toHaveURL(/\/setup$/)
  })
})
