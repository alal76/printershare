// Beta test version v1.3.0
import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

/**
 * SPA routes (HTML5 history mode; Express serves index.html for unknown
 * paths). Route meta flags:
 *   - plain: true              render without the AppShell nav chrome
 *   - public: true             reachable without a session (login page)
 *   - publicIfSetupOpen: true  public only when the server reports
 *                              PORTAL_PUBLIC_SETUP=true (Drivers & setup)
 *   - title                    page title shown in the shell header
 * Views are lazy-loaded (one chunk per page).
 */

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    redirect: '/dashboard',
  },
  {
    path: '/wizard',
    component: () => import('@/views/WizardView.vue'),
    meta: { plain: true },
  },
  {
    path: '/login',
    component: () => import('@/views/LoginView.vue'),
    meta: { plain: true, public: true },
  },
  {
    path: '/change-password',
    component: () => import('@/views/ChangePasswordView.vue'),
    meta: { plain: true, title: 'Change Password' },
  },
  {
    path: '/dashboard',
    component: () => import('@/views/DashboardView.vue'),
    meta: { title: 'Dashboard' },
  },
  {
    path: '/devices',
    component: () => import('@/views/DevicesView.vue'),
    meta: { title: 'Devices' },
  },
  {
    path: '/scan',
    component: () => import('@/views/ScanView.vue'),
    meta: { title: 'Scan' },
  },
  {
    path: '/print',
    component: () => import('@/views/PrintView.vue'),
    meta: { title: 'Print' },
  },
  {
    path: '/sharing',
    component: () => import('@/views/SharingView.vue'),
    meta: { title: 'Sharing' },
  },
  {
    path: '/setup',
    component: () => import('@/views/SetupView.vue'),
    // Public only when the server has PORTAL_PUBLIC_SETUP=true (see guard below).
    meta: { title: 'Drivers & setup', publicIfSetupOpen: true },
  },
  {
    // Satellite sites (pairing, status, shared-back printers).
    path: '/sites',
    component: () => import('@/views/SitesView.vue'),
    meta: { title: 'Sites' },
  },
  {
    // "Remote use & setup" guide: static help content, no API calls.
    path: '/help',
    component: () => import('@/views/HelpView.vue'),
    meta: { title: 'Remote use & setup', publicIfSetupOpen: true },
  },
  {
    path: '/docs',
    component: () => import('@/views/DocsView.vue'),
    meta: { title: 'Documents' },
  },
  {
    path: '/settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { title: 'Settings' },
  },
  {
    // Re-run the wizard's Security step (Settings → Security).
    path: '/settings/security',
    component: () => import('@/views/SecurityView.vue'),
    meta: { title: 'Security setup' },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/dashboard',
  },
]

export const router = createRouter({
  history: createWebHistory(),
  routes,
})

/**
 * Global auth guard. Loads auth state once (`GET /api/v1/auth/config` +
 * `/me`), then:
 *   - auth disabled → everything allowed (/login bounces to /dashboard);
 *   - not signed in → non-public routes redirect to /login?next=<path>;
 *   - signed in → /login bounces to /dashboard, and a pending forced
 *     password change pins the user to /change-password.
 * The server enforces auth on every API call regardless (app.js), so this
 * guard is UX only.
 */
router.beforeEach(async (to) => {
  const auth = useAuthStore()
  if (!auth.initialized) {
    await auth.refresh()
  }

  if (!auth.authEnabled) {
    if (to.path === '/login') return '/dashboard'
    return true
  }

  const isPublic = Boolean(to.meta.public) || (Boolean(to.meta.publicIfSetupOpen) && auth.publicSetup)
  if (!auth.authenticated && !isPublic) {
    return { path: '/login', query: { next: to.fullPath } }
  }
  if (auth.authenticated && to.path === '/login') {
    return '/dashboard'
  }
  // Force password change before any other page.
  if (auth.authenticated && auth.mustChangePassword && to.path !== '/change-password') {
    return '/change-password'
  }
  return true
})
