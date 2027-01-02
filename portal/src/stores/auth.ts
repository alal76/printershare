// Beta test version v1.3.0
import { defineStore } from 'pinia'
import { ref } from 'vue'

/**
 * Auth store: mirrors the server's session state for the router guard and
 * the shell (user menu / logout).
 *
 * Endpoints: GET /api/v1/auth/config, GET /api/v1/auth/me,
 * POST /api/v1/auth/login, POST /api/v1/auth/logout. The session itself is
 * the HttpOnly `ps_session` cookie set by the server — nothing
 * token-related is stored client-side.
 */

export const useAuthStore = defineStore('auth', () => {
  const authEnabled = ref(false)
  const authenticated = ref(false)
  const user = ref('')
  const initialized = ref(false)
  /**
   * Set from the login response only (GET /me doesn't report it), so it is
   * lost on a full page reload.
   */
  const mustChangePassword = ref(false)
  /** PORTAL_PUBLIC_SETUP=true: the Drivers & setup page is open to LAN guests. */
  const publicSetup = ref(false)

  /**
   * Re-read auth config and session status from the server. Network errors
   * are treated as "auth off"; a non-OK /me (401) means signed out when
   * auth is on. Always sets `initialized`.
   */
  async function refresh() {
    try {
      const cfg = await fetch('/api/v1/auth/config')
      if (cfg.ok) {
        const data = await cfg.json() as { authEnabled?: boolean; publicSetup?: boolean }
        authEnabled.value = Boolean(data.authEnabled)
        publicSetup.value = Boolean(data.publicSetup)
      }
    } catch {
      authEnabled.value = false
    }

    try {
      const res = await fetch('/api/v1/auth/me')
      if (res.ok) {
        const data = await res.json() as { authenticated?: boolean; user?: string; authEnabled?: boolean; mustChangePassword?: boolean }
        authEnabled.value = Boolean(data.authEnabled)
        authenticated.value = Boolean(data.authenticated)
        user.value = data.user || ''
        // Server-side flag (default password still active): survives reloads.
        mustChangePassword.value = Boolean(data.mustChangePassword)
      } else {
        authenticated.value = !authEnabled.value
        user.value = ''
      }
    } catch {
      authenticated.value = !authEnabled.value
      user.value = ''
    } finally {
      initialized.value = true
    }
  }

  /**
   * Sign in (server sets the session cookie), then refresh state.
   * @throws Error with the server's message on 401/429/other failures
   */
  async function login(username: string, password: string) {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` })) as { error?: string }
      throw new Error(err.error || 'Login failed')
    }
    const data = await res.json() as { mustChangePassword?: boolean }
    mustChangePassword.value = Boolean(data.mustChangePassword)
    await refresh()
  }

  /** Clear the session cookie server-side and reset local state. */
  async function logout() {
    await fetch('/api/v1/auth/logout', { method: 'POST' })
    authenticated.value = false
    user.value = ''
  }

  return {
    authEnabled,
    authenticated,
    user,
    initialized,
    mustChangePassword,
    publicSetup,
    refresh,
    login,
    logout,
  }
})
