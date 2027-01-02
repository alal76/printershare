// Beta test version v1.3.0
'use strict';

/**
 * @module lib/security-apply
 * @description Applies a validated {@link module:lib/security-config~SecuritySettings}
 * object to the real system, in both deployment modes.
 *
 * Native / LXC (portal runs as root next to the services):
 *   - CUPS     writes /etc/cups/cupsd.conf (backup kept once), creates the
 *              print user when guest printing is off, restarts cups
 *   - Samba    merges the managed block into /etc/samba/smb.conf, sets the
 *              Samba password, restarts smbd
 *   - NFS      merges the managed block into /etc/exports, runs `exportfs -ra`
 *   - AirSane  writes /etc/airsane/access.conf, restarts airsane
 *
 * Docker (services are containers, configured through .env):
 *   - CUPS     writes cupsd.conf into the ps-cups config volume
 *              (`docker exec -i ps-cups tee …`, content on stdin)
 *   - Samba/NFS/CUPS user: env vars in .env, consumed by the samba/nfs/cups
 *              entrypoints; the containers are recreated with
 *              `docker compose up -d --force-recreate --no-deps …`
 *   - NFS      toggled by adding/removing `nfs` in COMPOSE_PROFILES
 *
 * Both modes write the posture flags to the portal env file and hot-apply
 * the ones the portal reads live (PORTAL_PUBLIC_SETUP, GUEST_SCANNING, …).
 *
 * Security: every external command is spawned with an argv array (no
 * shell); secrets are passed on stdin (never argv, so they don't show up in
 * `ps`); all values written to config files come from validated settings.
 * All side effects go through an injectable `ctx`, so tests can verify the
 * exact files and commands without touching the system.
 */

const fs     = require('node:fs');
const path   = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const deployment = require('./deployment');
const { writeEnvPatch, readEnv, DOTENV_PATH } = require('./env');
const auth = require('./auth');
const C = require('./security-config');
const { dockerTopology } = require('./network-topology');

/** Native file locations (overridable for tests). */
const NATIVE_PATHS = {
  cupsd:   '/etc/cups/cupsd.conf',
  smb:     '/etc/samba/smb.conf',
  exports: '/etc/exports',
  airsane: '/etc/airsane/access.conf',
};

/**
 * Generate a random password for service accounts (print user, Samba).
 * 18 random bytes, base64url — 24 characters, no quoting issues.
 * @returns {string}
 */
function randomPassword() {
  return crypto.randomBytes(18).toString('base64url');
}

/**
 * Run a command with an argv array, optionally feeding `input` on stdin.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ input?: string, timeout?: number }} [opts]
 * @returns {{ ok: boolean, out: string }}
 */
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input: opts.input, timeout: opts.timeout ?? 60_000 });
  if (r.error) return { ok: false, out: String(r.error.message) };
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim().slice(0, 600) };
}

/** Default (real) side-effect context. */
function defaultCtx() {
  return {
    native:    deployment.isNative(),
    paths:     NATIVE_PATHS,
    env:       () => readEnv(DOTENV_PATH, false),
    writeEnv:  (patch) => writeEnvPatch(patch, DOTENV_PATH),
    readFile:  (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } },
    writeFile: (p, text, mode = 0o644) => {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      // Keep the pre-PrinterShare original once, for manual rollback.
      const backup = `${p}.pre-printershare`;
      if (fs.existsSync(p) && !fs.existsSync(backup)) fs.copyFileSync(p, backup);
      fs.writeFileSync(p, text, { mode });
    },
    run,
    restart:   (name) => deployment.restartService(name, 60_000),
    composeFile: process.env.COMPOSE_FILE || '/config/docker-compose.yml',
  };
}

/**
 * Work out the secrets to write: a new admin password (if supplied),
 * and generated service passwords where none exist yet or a known default
 * is still in place. Returns the env patch plus the generated values that
 * must be shown to the admin once.
 *
 * @param {Record<string, string>} env        current env file
 * @param {import('./security-config').SecuritySettings} s
 * @param {string | undefined} adminPassword  validated by the caller
 * @param {string | undefined} [sambaPassword] optional Samba password from the wizard
 * @returns {{ patch: Record<string, string>, generated: Record<string, string> }}
 */
function planSecrets(env, s, adminPassword, sambaPassword) {
  const patch = {};
  const generated = {};
  // Rotate service passwords that are missing, a known default, or trivially short.
  const isWeak = (v) => !v || String(v).length < 8 || C.passwordProblems(v).includes('is a well-known default password');
  if (adminPassword) patch.PORTAL_PASS = adminPassword;
  if (!env.PORTAL_SECRET || env.PORTAL_SECRET.length < 32 || /^changeme/i.test(env.PORTAL_SECRET)) {
    patch.PORTAL_SECRET = crypto.randomBytes(32).toString('hex');
  }
  // A Samba password typed in the wizard's "Set Passwords" step wins when it
  // is strong enough; otherwise a missing/weak one is replaced by a random one.
  if (sambaPassword && !isWeak(sambaPassword)) patch.SAMBA_PASS = sambaPassword;
  else if (isWeak(env.SAMBA_PASS)) generated.SAMBA_PASS = patch.SAMBA_PASS = randomPassword();
  if (isWeak(env.CUPS_ADMIN_PASS)) patch.CUPS_ADMIN_PASS = randomPassword();
  if (!s.guestPrinting) {
    patch.PRINT_USER = env.PRINT_USER || 'printer';
    if (isWeak(env.PRINT_PASS)) generated.PRINT_PASS = patch.PRINT_PASS = randomPassword();
  }
  return { patch, generated };
}

/**
 * Non-client sources CUPS must accept. Native: none (nginx and the portal
 * talk to CUPS over loopback). Docker: the compose network subnet for
 * ordinary IPP requests, and only the portal + nginx containers for /admin.
 * @param {boolean} native
 * @param {Record<string, string | undefined>} [env] defaults to process.env
 * @returns {{ internalNetworks: string[], adminHosts: string[] }}
 */
function cupsInfrastructure(native, env = process.env) {
  if (native) return { internalNetworks: [], adminHosts: [] };
  const t = dockerTopology(env);
  return { internalNetworks: [t.subnet], adminHosts: [t.portalIp, t.nginxIp] };
}

/**
 * Render everything the settings imply, without applying it. Used by the
 * review screen (POST /api/v1/security/preview) and by {@link applySecurity}.
 *
 * @param {import('./security-config').SecuritySettings} s
 * @param {{ native: boolean, scansPath: string, sambaUser: string, sambaShare: string, existing: { smb: string, exports: string } }} o
 */
function renderAll(s, o) {
  const cupsd = C.renderCupsdConf({
    allowedNetworks:  s.allowedNetworks,
    guestPrinting:    s.guestPrinting,
    ...cupsInfrastructure(o.native, o.topologyEnv),
  });
  const smbBlock = C.renderSmbBlock({
    shareName: o.sambaShare, path: o.scansPath, user: o.sambaUser,
    guest: s.sambaGuest, allowedNetworks: s.allowedNetworks,
  });
  const exportsBlock = C.renderExportsBlock({
    path: o.scansPath, allowedNetworks: s.allowedNetworks, enabled: s.nfsEnabled, readOnly: s.nfsReadOnly,
  });
  return {
    cupsd,
    smbConf:     C.mergeManagedBlock(o.existing.smb, smbBlock, { legacySection: o.sambaShare }),
    exports:     C.mergeManagedBlock(o.existing.exports, exportsBlock, { legacyLinePrefix: o.scansPath }),
    airsane:     C.renderAirsaneAccess({ allowedNetworks: s.allowedNetworks, guestScanning: s.guestScanning }),
    smbBlock,
    exportsBlock,
  };
}

/**
 * Update COMPOSE_PROFILES so the `nfs` profile matches `enabled`.
 * @param {string} current  comma-separated profiles
 * @param {boolean} enabled
 * @returns {string}
 */
function withNfsProfile(current, enabled) {
  const set = new Set(String(current || '').split(',').map(p => p.trim()).filter(Boolean));
  if (enabled) set.add('nfs'); else set.delete('nfs');
  return [...set].join(',');
}

/**
 * Apply settings to the system. Never throws for individual service
 * failures — each step reports `{ step, ok, detail }` so the UI can show
 * exactly what worked. Throws only for invalid input (caller validated).
 *
 * @param {import('./security-config').SecuritySettings} s  validated settings
 * @param {{ adminPassword?: string, sambaPassword?: string }} secrets
 * @param {ReturnType<typeof defaultCtx>} [ctx]
 * @returns {{ ok: boolean, steps: Array<{ step: string, ok: boolean, detail: string }>, generated: Record<string, string> }}
 */
function applySecurity(s, secrets = {}, ctx = defaultCtx()) {
  const steps = [];
  const step = (name, ok, detail = '') => steps.push({ step: name, ok: Boolean(ok), detail: String(detail).slice(0, 600) });

  const env = ctx.env();
  const scansPath  = env.SCANS_PATH || process.env.SCANS_PATH || '/srv/printershare/scans';
  const sambaUser  = env.SAMBA_USER || 'scanner';
  const sambaShare = env.SAMBA_SHARE || 'Scans';
  const { patch: secretPatch, generated } = planSecrets(env, s, secrets.adminPassword, secrets.sambaPassword);
  const rendered = renderAll(s, {
    native: ctx.native, scansPath: ctx.native ? scansPath : '/shared', sambaUser, sambaShare,
    existing: ctx.native ? { smb: ctx.readFile(ctx.paths.smb), exports: ctx.readFile(ctx.paths.exports) } : { smb: '', exports: '' },
  });

  // 1. Portal env: posture flags + secrets (written first so containers pick them up).
  const envPatch = { ...C.buildEnvPatch(s), ...secretPatch };
  if (!ctx.native) envPatch.COMPOSE_PROFILES = withNfsProfile(env.COMPOSE_PROFILES, s.nfsEnabled);
  try {
    ctx.writeEnv(envPatch);
    for (const k of ['PORTAL_PUBLIC_SETUP', 'GUEST_SCANNING', 'GUEST_PRINTING', 'SAMBA_GUEST', 'ALLOWED_NETWORKS']) {
      process.env[k] = envPatch[k];
    }
    auth.setRuntimeAuth(true);
    if (secrets.adminPassword) auth.setRuntimePassword(secrets.adminPassword);
    step('portal settings', true, 'auth on; guest flags saved');
  } catch (err) {
    step('portal settings', false, err.message);
    return { ok: false, steps, generated: {} };
  }

  const printUser = envPatch.PRINT_USER || env.PRINT_USER || 'printer';
  const printPass = envPatch.PRINT_PASS || env.PRINT_PASS;

  if (ctx.native) {
    // 2. CUPS
    try {
      ctx.writeFile(ctx.paths.cupsd, rendered.cupsd, 0o640);
      if (!s.guestPrinting && printPass) {
        if (!ctx.run('id', ['-u', printUser]).ok) {
          ctx.run('useradd', ['--system', '--no-create-home', '--shell', '/usr/sbin/nologin', printUser]);
        }
        const pw = ctx.run('chpasswd', [], { input: `${printUser}:${printPass}\n` });
        if (!pw.ok) throw new Error(`could not set print user password: ${pw.out}`);
      }
      const r = ctx.restart('cups');
      step('cups', r.ok, r.ok ? `cupsd.conf written; guest printing ${s.guestPrinting ? 'on' : 'off'}` : r.message);
    } catch (err) { step('cups', false, err.message); }

    // 3. Samba
    try {
      ctx.writeFile(ctx.paths.smb, rendered.smbConf);
      const smbPass = envPatch.SAMBA_PASS || env.SAMBA_PASS;
      if (smbPass) ctx.run('smbpasswd', ['-a', '-s', sambaUser], { input: `${smbPass}\n${smbPass}\n` });
      const r = ctx.restart('samba');
      step('samba', r.ok, r.ok ? `share [${sambaShare}] guest ${s.sambaGuest ? 'on' : 'off'}` : r.message);
    } catch (err) { step('samba', false, err.message); }

    // 4. NFS
    try {
      ctx.writeFile(ctx.paths.exports, rendered.exports);
      const r = ctx.run('exportfs', ['-ra']);
      step('nfs', r.ok || !s.nfsEnabled, s.nfsEnabled ? `exported ${s.nfsReadOnly ? 'read-only' : 'read-write'}` : 'not exported');
    } catch (err) { step('nfs', false, err.message); }

    // 5. AirSane (eSCL)
    try {
      ctx.writeFile(ctx.paths.airsane, rendered.airsane);
      const r = ctx.restart('airsane');
      step('airsane', true, r.ok ? `eSCL guest scanning ${s.guestScanning ? 'on' : 'off'}` : `access file written (airsane not restarted: ${r.message || 'not installed'})`);
    } catch (err) { step('airsane', false, err.message); }
  } else {
    // 2. CUPS config lives in the ps-cups volume — write it through the container.
    const tee = ctx.run('docker', ['exec', '-i', 'ps-cups', 'tee', '/etc/cups/cupsd.conf'], { input: rendered.cupsd });
    step('cups config', tee.ok, tee.ok ? 'cupsd.conf written into the cups volume' : tee.out);

    // 3. Recreate the env-driven containers so they pick up the new .env.
    const base = ['compose', '-f', ctx.composeFile, '--env-file', DOTENV_PATH, '-p', 'printershare'];
    const services = ['cups', 'samba', ...(s.nfsEnabled ? ['nfs'] : [])];
    const up = ctx.run('docker', [...base, ...(s.nfsEnabled ? ['--profile', 'nfs'] : []), 'up', '-d', '--force-recreate', '--no-deps', ...services], { timeout: 300_000 });
    step('containers', up.ok, up.ok ? `recreated ${services.join(', ')}` : up.out);
    if (!s.nfsEnabled) {
      const rm = ctx.run('docker', [...base, '--profile', 'nfs', 'rm', '-sf', 'nfs']);
      step('nfs', true, rm.ok ? 'NFS container stopped/removed' : 'NFS not running');
    }
    step('scanning', true, `web scan/eSCL guest access ${s.guestScanning ? 'on' : 'off'} (enforced by nginx auth_request)`);
  }

  return { ok: steps.every(x => x.ok), steps, generated };
}

module.exports = {
  NATIVE_PATHS,
  cupsInfrastructure,
  applySecurity,
  renderAll,
  planSecrets,
  withNfsProfile,
  randomPassword,
  defaultCtx,
};
