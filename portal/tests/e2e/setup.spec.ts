// Beta test version v1.3.0
import { test, expect } from '@playwright/test'
import { mockApi, mockSetup } from './support/mock-api'

const base = 'http://printershare.local'
const MOCK_SETUP = {
  host: 'printershare.local',
  portalBase: base,
  publicSetup: true,
  detectedOs: 'windows',
  scanWebUrl: `${base}/scanner/`,
  printers: [{
    name: 'Office_Laser',
    info: 'Office Laser',
    makeModel: 'Samsung SCX-3400 Series',
    location: '',
    shared: true,
    urls: {
      ipp: 'ipp://printershare.local:631/printers/Office_Laser',
      http: 'http://printershare.local:631/printers/Office_Laser',
      ppd: 'http://printershare.local:631/printers/Office_Laser.ppd',
      installSh: `${base}/api/v1/setup/printers/Office_Laser/install.sh`,
      installPs1: `${base}/api/v1/setup/printers/Office_Laser/install.ps1`,
      installBat: `${base}/api/v1/setup/printers/Office_Laser/install.bat`,
      ppdDownload: `${base}/api/v1/setup/printers/Office_Laser/ppd`,
    },
    vendorDrivers: [{ label: 'HP support', url: 'https://support.hp.com/us-en/drivers' }],
    localDrivers: {},
  }],
  scanners: [{ device: 'airscan:e0:x', vendor: 'Samsung', model: 'SCX-3400', type: 'eSCL' }],
}

test.describe('Drivers & setup page', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('/api/v1/setup', route => route.fulfill({ json: MOCK_SETUP }))
    await page.goto('/setup')
  })

  test('lists shared printers and scanners', async ({ page }) => {
    await expect(page.getByTestId('setup-printer')).toHaveCount(1)
    await expect(page.getByText('Office Laser', { exact: true })).toBeVisible()
    await expect(page.getByTestId('setup-scanner')).toContainText('SCX-3400')
  })

  test('OS tabs switch the instructions', async ({ page }) => {
    await page.getByRole('tab', { name: 'Windows' }).click()
    await expect(page.getByRole('link', { name: /installer \(\.bat\)/i })).toBeVisible()
    await page.getByRole('tab', { name: 'Linux' }).click()
    await expect(page.getByRole('link', { name: /installer \(\.sh\)/i })).toBeVisible()
    await expect(page.getByText(/lpadmin -p Office_Laser/)).toBeVisible()
    await page.getByRole('tab', { name: 'Android' }).click()
    await expect(page.getByText(/No driver needed/)).toBeVisible()
  })
})

test.describe('Drivers & setup: remote use and new platforms', () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page)
  })

  test('"Away, over Tailscale" rebuilds installers for the tailnet name and explains mDNS', async ({ page }) => {
    await page.goto('/setup')
    await page.getByRole('tab', { name: 'Windows' }).click()
    const bat = page.getByRole('link', { name: /installer \(\.bat\)/i })
    await expect(bat).not.toHaveAttribute('href', /via=tailscale/)
    await page.getByTestId('via-tailscale').click()
    await expect(page.getByTestId('tailscale-note')).toContainText('does not carry Bonjour/mDNS')
    await expect(page.getByTestId('tailscale-note')).toContainText('printershare.example-tailnet.ts.net')
    await expect(bat).toHaveAttribute('href', /install\.bat\?via=tailscale$/)
    await page.getByTestId('via-lan').click()
    await expect(bat).not.toHaveAttribute('href', /via=tailscale/)
  })

  test('Tailscale choice is disabled with an explanation when unavailable', async ({ page }) => {
    await page.unrouteAll()
    await mockApi(page, { '/api/v1/setup': mockSetup('lan', false) })
    await page.goto('/setup')
    await expect(page.getByTestId('via-tailscale')).toBeDisabled()
    await expect(page.getByTestId('tailscale-unavailable')).toBeVisible()
  })

  test('iPhone/iPad tab offers the AirPrint profile with install steps', async ({ page }) => {
    await page.goto('/setup')
    await page.getByRole('tab', { name: 'iPhone / iPad' }).click()
    const link = page.getByTestId('mobileconfig-link')
    await expect(link).toHaveAttribute('href', /airprint\.mobileconfig$/)
    await expect(page.getByTestId('ios-instructions')).toContainText('Profile Downloaded')
    await expect(page.getByTestId('ios-instructions')).toContainText('Unverified')
    await page.getByTestId('via-tailscale').click()
    await expect(link).toHaveAttribute('href', /airprint\.mobileconfig\?via=tailscale$/)
  })

  test('ChromeOS and Android tabs explain adding by address', async ({ page }) => {
    await page.goto('/setup')
    await page.getByRole('tab', { name: 'ChromeOS' }).click()
    await expect(page.getByTestId('chromeos-instructions')).toContainText('Add manually')
    await expect(page.getByTestId('chromeos-instructions')).toContainText('printers/Office_Laser')
    await expect(page.getByText(/built-in Scan app/)).toBeVisible()
    await page.getByRole('tab', { name: 'Android' }).click()
    await expect(page.getByTestId('android-instructions')).toContainText('Default Print Service')
    await expect(page.getByTestId('android-instructions')).toContainText('Mopria')
    await expect(page.getByTestId('android-instructions')).toContainText('Samsung')
  })

  test('has a QR code and a link to the guide', async ({ page }) => {
    await page.goto('/setup')
    await expect(page.getByTestId('qr-code')).toBeVisible()
    await page.getByTestId('help-link').click()
    await expect(page).toHaveURL(/\/help$/)
  })
})

test.describe('OS auto-detection', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  })
  test('ChromeOS user agent opens the ChromeOS tab (not Linux)', async ({ page }) => {
    await mockApi(page)
    await page.goto('/setup')
    await expect(page.getByRole('tab', { name: 'ChromeOS' })).toHaveAttribute('aria-selected', 'true')
  })
})

test.describe('iPadOS detection', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  })
  test('desktop-class iPad UA with touch opens the iPhone / iPad tab', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 })
    })
    await mockApi(page)
    await page.goto('/setup')
    await expect(page.getByRole('tab', { name: 'iPhone / iPad' })).toHaveAttribute('aria-selected', 'true')
  })
})
