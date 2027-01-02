// Beta test version v1.3.0
import { existsSync } from 'node:fs'
import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test'

/**
 * Playwright configuration for end-to-end tests.
 *
 * The web server started here is the **preview** build (Vite + Express).
 * API calls are mocked at the network layer via `page.route()` in each spec.
 *
 * Projects:
 *   - default (every run): chromium, mobile-chrome (Pixel 5), mobile-safari (iPhone 12)
 *   - extended (E2E_EXTENDED=1; nightly/manual workflow e2e-extended.yml):
 *     iPad (gen 7), iPad Pro 11, Galaxy Tab S4, desktop Firefox, desktop
 *     WebKit, and Microsoft Edge when it is installed (channel `msedge`;
 *     skipped otherwise, or forced with E2E_EDGE=1).
 */

/** True when a Microsoft Edge install is present (Playwright channel `msedge`). */
function edgeInstalled(): boolean {
  if (process.env['E2E_EDGE'] === '1') return true
  if (process.env['E2E_EDGE'] === '0') return false
  return [
    '/opt/microsoft/msedge/msedge',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].some(p => existsSync(p))
}

const extendedProjects: NonNullable<PlaywrightTestConfig['projects']> = [
  { name: 'ipad',          use: { ...devices['iPad (gen 7)'] } },
  { name: 'ipad-pro-11',   use: { ...devices['iPad Pro 11'] } },
  { name: 'galaxy-tab-s4', use: { ...devices['Galaxy Tab S4'] } },
  { name: 'firefox',       use: { ...devices['Desktop Firefox'] } },
  { name: 'webkit',        use: { ...devices['Desktop Safari'] } },
  ...(edgeInstalled() ? [{ name: 'msedge', use: { ...devices['Desktop Edge'], channel: 'msedge' } }] : []),
]
export default defineConfig({
  testDir:    './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env['CI']),
  retries:    process.env['CI'] ? 2 : 0,
  workers:    process.env['CI'] ? 1 : undefined,
  // Extended runs keep an HTML report (with E2E_SCREENSHOTS attachments) as a CI artifact.
  reporter:   process.env['CI']
    ? (process.env['E2E_EXTENDED'] ? [['dot'], ['html', { open: 'never' }]] : 'dot')
    : 'list',

  use: {
    baseURL:        'http://localhost:4173',
    trace:          'on-first-retry',
    screenshot:     'only-on-failure',
  },

  projects: [
    {
      name:    'chromium',
      use:     { ...devices['Desktop Chrome'] },
    },
    {
      name:    'mobile-chrome',
      use:     { ...devices['Pixel 5'] },
    },
    {
      name:    'mobile-safari',
      use:     { ...devices['iPhone 12'] },
    },
    ...(process.env['E2E_EXTENDED'] ? extendedProjects : []),
  ],

  webServer: {
    command:           'npm run preview',
    url:               'http://localhost:4173',
    reuseExistingServer: !process.env['CI'],
    timeout:           60_000,
  },
})
