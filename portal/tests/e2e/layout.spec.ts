/**
 * Responsive layout: every main route at phone (360px), tablet (768px) and
 * desktop (1280px) widths must not overflow horizontally, and the right
 * navigation must show (bottom bar + More sheet / icon rail / sidebar).
 *
 * Overflow is checked on the document AND on the <main> scroller: <main>
 * clips horizontally, so a too-wide table would otherwise be hidden rather
 * than detected. Set E2E_SCREENSHOTS=1 to attach a full-page screenshot of
 * every route/width to the report.
 */
import { test, expect } from '@playwright/test'
import { mockApi } from './support/mock-api'

const ROUTES = ['/dashboard', '/devices', '/scan', '/print', '/sharing', '/sites', '/setup', '/help', '/docs', '/settings', '/settings/security']
const SIZES = [
  { name: 'phone',   width: 360,  height: 740 },
  { name: 'tablet',  width: 768,  height: 1024 },
  { name: 'desktop', width: 1280, height: 800 },
] as const

for (const size of SIZES) {
  test.describe(`no horizontal overflow at ${size.name} (${size.width}px)`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height })
      await mockApi(page)
    })

    for (const path of ROUTES) {
      test(path, async ({ page }, testInfo) => {
        await page.goto(path)
        await expect(page.locator('main')).toBeVisible()
        await page.waitForLoadState('networkidle')
        const m = await page.evaluate(() => {
          const main = document.querySelector('main')
          return {
            doc: document.documentElement.scrollWidth,
            inner: window.innerWidth,
            mainScroll: main ? main.scrollWidth : 0,
            mainClient: main ? main.clientWidth : 0,
          }
        })
        if (process.env['E2E_SCREENSHOTS']) {
          await testInfo.attach(`${size.name}${path.replace(/\//g, '_')}.png`, {
            body: await page.screenshot({ fullPage: true }),
            contentType: 'image/png',
          })
        }
        expect(m.doc, 'document scrollWidth').toBeLessThanOrEqual(m.inner)
        expect(m.mainScroll, '<main> scrollWidth').toBeLessThanOrEqual(m.mainClient + 1)
      })
    }
  })
}

test.describe('direct loads', () => {
  test('loading and reloading /scan shows the portal Scan page, not scanservjs', async ({ page }) => {
    await mockApi(page)
    const res = await page.goto('/scan')
    expect(res?.status()).toBe(200)
    await expect(page.locator('main')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Scan' }).first()).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(/\/scan$/)
    await expect(page.locator('main')).toBeVisible()
  })
})

test.describe('navigation per form factor', () => {
  test.beforeEach(async ({ page }) => { await mockApi(page) })

  test('phone: bottom bar with a More menu reaching setup, settings and help', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.goto('/dashboard')
    await expect(page.getByTestId('nav-bottom')).toBeVisible()
    await expect(page.getByTestId('nav-rail')).toBeHidden()
    await page.getByTestId('more-button').click()
    const sheet = page.getByTestId('more-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('menuitem', { name: /Drivers/ })).toBeVisible()
    await expect(sheet.getByRole('menuitem', { name: /Settings/ })).toBeVisible()
    await sheet.getByRole('menuitem', { name: /help/i }).click()
    await expect(page).toHaveURL(/\/help$/)
    await expect(page.getByTestId('more-sheet')).toBeHidden()
  })

  test('tablet: icon rail instead of the bottom bar', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 1100 })
    await page.goto('/dashboard')
    await expect(page.getByTestId('nav-rail')).toBeVisible()
    await expect(page.getByTestId('nav-bottom')).toBeHidden()
    await expect(page.getByTestId('nav-sidebar')).toBeHidden()
    await page.getByTestId('nav-rail').getByRole('link', { name: 'Drivers & setup' }).click()
    await expect(page).toHaveURL(/\/setup$/)
  })

  test('desktop: full sidebar', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/dashboard')
    await expect(page.getByTestId('nav-sidebar')).toBeVisible()
    await expect(page.getByTestId('nav-rail')).toBeHidden()
    await expect(page.getByTestId('nav-bottom')).toBeHidden()
  })
})
