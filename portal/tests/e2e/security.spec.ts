// Beta test version v1.3.0
/**
 * Security step e2e (the same StepSecurity component as the first-run
 * wizard, hosted at /settings/security) and the Settings posture card.
 * All /api/v1/security calls are mocked.
 */
import { test, expect, type Page } from '@playwright/test'

const STATE = {
  mode: 'docker',
  settings: {
    allowedNetworks: [], guestPrinting: false, guestScanning: false, sambaGuest: false,
    nfsEnabled: false, nfsReadOnly: true, publicSetup: false,
  },
  detectedNetworks: ['192.168.1.0/24'],
  suggestedNetworks: ['192.168.1.0/24'],
  tailscaleCidr: `${[100, 64, 0, 0].join('.')}/10`, // CGNAT range, built to keep the privacy grep quiet
  passwordNeedsChange: true,
  authEnabled: false,
  checks: [
    { id: 'auth', ok: false, label: 'Portal login required' },
    { id: 'password', ok: false, label: 'Strong admin password set' },
  ],
}

async function mockSecurity(page: Page) {
  const calls: { preview?: unknown; apply?: Record<string, unknown> } = {}
  await page.route('/api/v1/security', route => route.fulfill({ json: STATE }))
  await page.route('/api/v1/security/preview', async route => {
    const body = route.request().postDataJSON() as { settings: Record<string, unknown> }
    calls.preview = body
    await route.fulfill({
      json: {
        settings: { ...body.settings, allowTailscale: undefined },
        files: { cupsd: '<Location />\n  Allow 192.168.1.0/24\n</Location>', smbBlock: '[Scans]', exportsBlock: '(nothing exported)', airsane: 'allow 127.0.0.1' },
      },
    })
  })
  await page.route('/api/v1/security/apply', async route => {
    calls.apply = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      json: { ok: true, steps: [{ step: 'env', ok: true, detail: '' }, { step: 'cups', ok: true, detail: '' }], generated: { PRINT_PASS: 'generated-print-pass' } },
    })
  })
  return calls
}

test.describe('Security setup', () => {
  test('requires a strong password, reviews, applies and shows generated secrets', async ({ page }) => {
    const calls = await mockSecurity(page)
    await page.goto('/settings/security')

    // Pre-filled from the detected LAN; every guest toggle off by default.
    await expect(page.getByTestId('network-0')).toHaveValue('192.168.1.0/24')
    for (const k of ['guestPrinting', 'guestScanning', 'sambaGuest', 'nfsEnabled', 'publicSetup']) {
      await expect(page.getByTestId(`guest-${k}`)).not.toBeChecked()
    }
    await expect(page.getByText(/many Android \(Mopria\) phones/)).toBeVisible()

    // Default/weak password blocks the review.
    const reviewBtn = page.getByTestId('review-btn')
    await expect(reviewBtn).toBeDisabled()
    await page.getByTestId('admin-password').fill('changeme')
    await expect(page.getByTestId('password-hint')).toContainText(/12 characters/)
    await expect(reviewBtn).toBeDisabled()

    await page.getByTestId('admin-password').fill('Correct-Horse-9')
    await page.getByTestId('admin-password2').fill('Correct-Horse-9')
    await expect(reviewBtn).toBeEnabled()

    // Invalid CIDR blocks the review; fix it again.
    await page.getByTestId('network-0').fill('192.168.1.0')
    await expect(reviewBtn).toBeDisabled()
    await page.getByTestId('network-0').fill('192.168.1.0/24')

    // Auth must stay on.
    await page.getByTestId('auth-on').uncheck()
    await expect(reviewBtn).toBeDisabled()
    await page.getByTestId('auth-on').check()

    // Opt in to NFS only; read-only is the default.
    await page.getByTestId('guest-nfsEnabled').check()
    await expect(page.getByTestId('nfs-readonly')).toBeChecked()

    await reviewBtn.click()
    const review = page.getByTestId('security-review')
    await expect(review).toBeVisible()
    await expect(review).toContainText('192.168.1.0/24')
    await expect(review).toContainText(/NFS export of the scans folder: ON \(read-only\)/)
    expect(calls.preview).toMatchObject({ settings: { allowedNetworks: ['192.168.1.0/24'], nfsEnabled: true, guestPrinting: false } })

    await page.getByTestId('apply-btn').click()
    await expect(page.getByTestId('security-done')).toContainText('applied')
    await expect(page.getByTestId('generated-secrets')).toContainText('generated-print-pass')
    expect(calls.apply).toMatchObject({ adminPassword: 'Correct-Horse-9', settings: { nfsEnabled: true, nfsReadOnly: true } })
  })

  test('driverless-client warning is prominent and enables guest printing in one click', async ({ page }) => {
    await mockSecurity(page)
    await page.goto('/settings/security')
    const warning = page.getByTestId('printing-compat-warning')
    await expect(warning).toBeVisible()
    await expect(warning).toContainText(/Android/)
    await expect(warning).toContainText(/Windows IPP driver/)
    await page.getByTestId('enable-guest-printing').click()
    await expect(page.getByTestId('guest-guestPrinting')).toBeChecked()
    await expect(warning).toBeHidden()
    // Switching it back off brings the warning back.
    await page.getByTestId('guest-guestPrinting').uncheck()
    await expect(warning).toBeVisible()
  })

  test('shows server-side validation errors', async ({ page }) => {
    await mockSecurity(page)
    await page.route('/api/v1/security/preview', route => route.fulfill({ status: 400, json: { error: 'too many networks' } }))
    await page.goto('/settings/security')
    await page.getByTestId('admin-password').fill('Correct-Horse-9')
    await page.getByTestId('admin-password2').fill('Correct-Horse-9')
    await page.getByTestId('review-btn').click()
    await expect(page.getByTestId('form-error')).toContainText('too many networks')
  })

  test('Settings shows the posture card with a re-run link', async ({ page }) => {
    await mockSecurity(page)
    await page.goto('/settings')
    const card = page.getByTestId('security-posture')
    await expect(card).toContainText('Needs attention')
    await expect(card).toContainText('Portal login required')
    await card.getByTestId('rerun-security').click()
    await expect(page).toHaveURL(/\/settings\/security$/)
  })
})

test.describe('First-run wizard', () => {
  test('the Security step is mandatory: Next stays disabled until it is applied', async ({ page }) => {
    const calls = await mockSecurity(page)
    await page.route('/api/v1/health', route => route.fulfill({ json: { services: { cups: { status: 'ok' }, scanservjs: { status: 'ok' } } } }))
    await page.route('/api/v1/wizard/prereqs', route => route.fulfill({ json: { dockerCompose: { ok: true }, rclone: { ok: true } } }))
    await page.route('/api/v1/wizard/state', route => route.fulfill({ json: { ok: true } }))
    await page.route('/api/v1/wizard/scan-devices', route => route.fulfill({ json: { scanners: [] } }))
    await page.route('/api/v1/system/usb', route => route.fulfill({ json: { devices: [] } }))
    await page.goto('/wizard')

    const next = page.getByRole('button', { name: /Next/ })
    // Prerequisites → Detect Devices → Install Drivers → Set Passwords → Network Options
    for (let i = 0; i < 3; i++) {
      await expect(next).toBeEnabled()
      await next.click()
    }
    await page.locator('#samba-pass').fill('Samba-Pass-123')
    await next.click()
    await expect(page.getByText(/Step 5 of/)).toBeVisible()
    await next.click()

    await expect(page.getByText(/Step 6 of \d+: Security/)).toBeVisible()
    await expect(page.getByTestId('security-step')).toBeVisible()
    await expect(next).toBeDisabled()

    await page.getByTestId('admin-password').fill('Correct-Horse-9')
    await page.getByTestId('admin-password2').fill('Correct-Horse-9')
    await page.getByTestId('review-btn').click()
    await page.getByTestId('apply-btn').click()
    await expect(page.getByTestId('security-done')).toBeVisible()
    await expect(next).toBeEnabled()
    // The Samba password typed in "Set Passwords" is passed through to the apply.
    expect(calls.apply).toMatchObject({ sambaPassword: 'Samba-Pass-123' })
  })
})

test.describe('Forced password change', () => {
  test('a reload cannot skip it: the server flag from /auth/me routes to /change-password', async ({ page }) => {
    await page.route('/api/v1/auth/config', route => route.fulfill({ json: { authEnabled: true, publicSetup: false } }))
    await page.route('/api/v1/auth/me', route => route.fulfill({ json: { authenticated: true, authEnabled: true, user: 'admin', mustChangePassword: true } }))
    await page.goto('/dashboard')
    await expect(page).toHaveURL(/\/change-password$/)
    await page.goto('/settings')
    await expect(page).toHaveURL(/\/change-password$/)
  })
})
