// Beta test version v1.3.0
import { test, expect } from '@playwright/test'

const base = 'http://printershare.local'
const MOCK_SETUP = {
  host: 'printershare.local',
  portalBase: base,
  publicSetup: true,
  detectedOs: 'windows',
  scanWebUrl: `${base}/scan/`,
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
