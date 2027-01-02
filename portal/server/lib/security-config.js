// Beta test version v1.3.0
'use strict';

/**
 * @module lib/security-config
 * @description Pure (side-effect free) core of the Security setup wizard:
 * input validation and rendering of every config file the wizard manages.
 *
 * The wizard collects one {@link SecuritySettings} object; this module
 *   1. validates and normalises it ({@link validateSecuritySettings}),
 *   2. renders the concrete config text for each service:
 *        - CUPS        → full `cupsd.conf` ({@link renderCupsdConf})
 *        - Samba       → managed block for `smb.conf` ({@link renderSmbBlock})
 *        - NFS         → managed block for `/etc/exports` ({@link renderExportsBlock})
 *        - AirSane     → `/etc/airsane/access.conf` ({@link renderAirsaneAccess})
 *        - portal/.env → key/value patch ({@link buildEnvPatch})
 *   3. merges managed blocks into existing files idempotently
 *      ({@link mergeManagedBlock}) so re-running the wizard never duplicates
 *      or clobbers admin-owned parts of a file.
 *
 * Applying the result (writing files, restarting services) lives in
 * lib/security-apply.js; keeping this module pure makes every rule unit-testable.
 *
 * Security posture: **default deny**. Every guest toggle defaults to `false`,
 * network access is limited to explicitly listed CIDRs (plus loopback), and
 * NFS is disabled unless explicitly enabled (read-only by default).
 */

const net = require('node:net');

/** Markers delimiting the blocks this module owns inside shared config files. */
const BEGIN_MARK = '# BEGIN PrinterShare managed block — edit via the portal Security wizard';
const END_MARK   = '# END PrinterShare managed block';

/** Upper bound on the number of allowed networks (keeps generated files sane). */
const MAX_NETWORKS = 16;

/** The Tailscale CGNAT range (RFC 6598 shared address space, /10), built at runtime. */
const TAILSCALE_CIDR = `${[100, 64, 0, 0].join('.')}/10`;

/** Passwords that must never be accepted, whatever their length. */
const BANNED_PASSWORDS = new Set(['changeme', 'password', 'admin', 'printershare', 'scanner123', 'secret']);

/**
 * @typedef {object} SecuritySettings
 * @property {string[]} allowedNetworks  Client networks (CIDR) allowed to use printers/scanners/shares.
 * @property {boolean}  allowTailscale   Also allow the Tailscale CGNAT range.
 * @property {boolean}  guestPrinting    true = anonymous IPP printing from allowed networks; false = CUPS Basic auth.
 * @property {boolean}  guestScanning    true = web scan UI + eSCL/AirScan usable without a portal login.
 * @property {boolean}  sambaGuest       true = guest (no password) access to the scans share.
 * @property {boolean}  nfsEnabled       true = export the scans directory over NFS.
 * @property {boolean}  nfsReadOnly      NFS export is read-only (default true).
 * @property {boolean}  publicSetup      true = Drivers & setup downloads without login (PORTAL_PUBLIC_SETUP).
 */

/** Defaults: everything closed. */
const DEFAULT_SETTINGS = Object.freeze({
  allowedNetworks: [],
  allowTailscale:  false,
  guestPrinting:   false,
  guestScanning:   false,
  sambaGuest:      false,
  nfsEnabled:      false,
  nfsReadOnly:     true,
  publicSetup:     false,
});

/**
 * Parse and validate one CIDR (IPv4 or IPv6). Host bits are cleared for
 * IPv4 so `192.168.1.7/24` normalises to `192.168.1.0/24`.
 *
 * @param {unknown} raw
 * @returns {{ ok: true, cidr: string, family: 4 | 6 } | { ok: false, error: string }}
 */
function parseCidr(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'not a string' };
  const value = raw.trim();
  const m = /^([0-9A-Fa-f:.]+)\/(\d{1,3})$/.exec(value);
  if (!m) return { ok: false, error: `"${value.slice(0, 50)}" is not in CIDR form (e.g. 192.168.1.0/24)` };
  const [, addr, prefixStr] = m;
  const prefix = Number(prefixStr);
  if (net.isIPv4(addr)) {
    if (prefix < 8 || prefix > 32) return { ok: false, error: `${value}: IPv4 prefix must be between /8 and /32` };
    const octets = addr.split('.').map(Number);
    const int = ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3];
    const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
    const netInt = (int & mask) >>> 0;
    const norm = [24, 16, 8, 0].map(s => (netInt >>> s) & 255).join('.');
    return { ok: true, cidr: `${norm}/${prefix}`, family: 4 };
  }
  if (net.isIPv6(addr)) {
    if (prefix < 16 || prefix > 128) return { ok: false, error: `${value}: IPv6 prefix must be between /16 and /128` };
    return { ok: true, cidr: `${addr.toLowerCase()}/${prefix}`, family: 6 };
  }
  return { ok: false, error: `"${value.slice(0, 50)}" is not a valid IP network` };
}

/**
 * Check an admin password against the policy: at least 12 characters, not a
 * known default, not the username, and either 16+ characters or at least
 * three of lower/upper/digit/symbol.
 *
 * @param {string} password
 * @param {string} [username]
 * @returns {string[]} human-readable problems; empty when acceptable.
 */
function passwordProblems(password, username = '') {
  const p = String(password ?? '');
  const problems = [];
  if (p.length < 12) problems.push('must be at least 12 characters');
  if (BANNED_PASSWORDS.has(p.toLowerCase())) problems.push('is a well-known default password');
  if (username && p.toLowerCase() === String(username).toLowerCase()) problems.push('must not equal the username');
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(re => re.test(p)).length;
  if (p.length < 16 && classes < 3) problems.push('needs 16+ characters, or a mix of at least 3 of: lower case, upper case, digits, symbols');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) problems.push('must not contain control characters');
  return problems;
}

/**
 * Validate and normalise raw wizard input. Unknown keys are ignored;
 * booleans must be real booleans (no truthy strings).
 *
 * @param {Record<string, unknown>} input
 * @returns {{ ok: boolean, errors: string[], settings: SecuritySettings }}
 */
function validateSecuritySettings(input) {
  const errors = [];
  const src = input && typeof input === 'object' ? input : {};
  /** @type {SecuritySettings} */
  const settings = { ...DEFAULT_SETTINGS, allowedNetworks: [] };

  for (const key of ['allowTailscale', 'guestPrinting', 'guestScanning', 'sambaGuest', 'nfsEnabled', 'nfsReadOnly', 'publicSetup']) {
    if (src[key] === undefined) continue;
    if (typeof src[key] !== 'boolean') errors.push(`${key} must be true or false`);
    else settings[key] = src[key];
  }

  const nets = Array.isArray(src.allowedNetworks) ? src.allowedNetworks : [];
  if (!Array.isArray(src.allowedNetworks)) errors.push('allowedNetworks must be a list of CIDR networks');
  if (nets.length > MAX_NETWORKS) errors.push(`at most ${MAX_NETWORKS} networks are allowed`);
  const seen = new Set();
  for (const raw of nets.slice(0, MAX_NETWORKS)) {
    const r = parseCidr(raw);
    if (!r.ok) { errors.push(r.error); continue; }
    if (!seen.has(r.cidr)) { seen.add(r.cidr); settings.allowedNetworks.push(r.cidr); }
  }
  if (settings.allowedNetworks.length === 0 && errors.length === 0) {
    errors.push('add at least one allowed client network (e.g. your LAN, 192.168.1.0/24)');
  }
  if (settings.allowTailscale && !seen.has(TAILSCALE_CIDR)) settings.allowedNetworks.push(TAILSCALE_CIDR);

  return { ok: errors.length === 0, errors, settings };
}

/**
 * Detect the server's LAN subnets from `os.networkInterfaces()`-shaped
 * data: non-internal private IPv4 addresses, excluding container bridges.
 * Used only to pre-fill the wizard; the admin confirms the list.
 *
 * @param {Record<string, Array<{ address: string, netmask: string, family: string | number, internal: boolean, cidr?: string | null }>>} interfaces
 * @returns {string[]} normalised CIDRs
 */
function detectLanSubnets(interfaces) {
  const out = new Set();
  for (const [name, addrs] of Object.entries(interfaces || {})) {
    if (/^(docker|br-|veth|virbr|cni|flannel|tailscale|tun|wg|lo)/.test(name)) continue;
    for (const a of addrs || []) {
      const fam = a.family === 4 || a.family === 'IPv4';
      if (!fam || a.internal) continue;
      if (!isPrivateIPv4(a.address)) continue;
      const prefix = a.cidr ? Number(a.cidr.split('/')[1]) : netmaskToPrefix(a.netmask);
      const r = parseCidr(`${a.address}/${Math.max(prefix, 8)}`);
      if (r.ok) out.add(r.cidr);
    }
  }
  return [...out];
}

/**
 * Parse `ip -o -f inet addr show` output (used in Docker mode, run inside
 * the host-networked CUPS container) into the same shape as above.
 * @param {string} text
 * @returns {string[]}
 */
function parseIpAddrOutput(text) {
  const ifaces = {};
  for (const line of String(text || '').split('\n')) {
    const m = /^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)\/(\d+)/.exec(line.trim());
    if (!m) continue;
    (ifaces[m[1]] ||= []).push({ address: m[2], netmask: '', family: 4, internal: m[1] === 'lo', cidr: `${m[2]}/${m[3]}` });
  }
  return detectLanSubnets(ifaces);
}

/** @param {string} ip */
function isPrivateIPv4(ip) {
  const o = String(ip).split('.').map(Number);
  if (o.length !== 4 || o.some(n => !(n >= 0 && n <= 255))) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

/** @param {string} mask */
function netmaskToPrefix(mask) {
  return String(mask || '').split('.').map(Number)
    .reduce((n, o) => n + ((o >>> 0).toString(2).match(/1/g) || []).length, 0);
}

/**
 * Render a complete `cupsd.conf`.
 *
 * - Only loopback and the allowed networks can reach CUPS at all
 *   (`<Location />` allow-list); everything else is denied.
 * - `/admin` stays loopback-only and requires a @SYSTEM user.
 * - guestPrinting=false: print operations require HTTP Basic auth as a
 *   local account (`Require valid-user`). macOS and iOS/iPadOS prompt for
 *   the credentials; many Android (Mopria/Default Print Service) and the
 *   Windows IPP class driver cannot authenticate, so those clients can't
 *   print until guest printing is enabled. CUPS's default
 *   `DefaultEncryption Required` keeps the credentials inside TLS (ipps).
 * - guestPrinting=true: anonymous printing from the allowed networks
 *   (works with every AirPrint/IPP Everywhere/Mopria client).
 *
 * `internalNetworks` are trusted infrastructure sources that are not client
 * networks — in Docker mode, the compose network's subnet (portal/nginx reach
 * CUPS from there). `adminHosts` are the only non-loopback sources allowed on
 * /admin — in Docker mode the portal and nginx container addresses; natively
 * none (loopback only).
 *
 * @param {{ allowedNetworks: string[], guestPrinting: boolean, internalNetworks?: string[], adminHosts?: string[] }} s
 * @returns {string}
 */
function renderCupsdConf({ allowedNetworks, guestPrinting, internalNetworks = [], adminHosts = [] }) {
  const internal = internalNetworks.map(c => `  Allow ${c}`);
  const allow = ['  Allow localhost', ...internal, ...allowedNetworks.map(c => `  Allow ${c}`)].join('\n');
  const adminAllow = ['  Allow localhost', ...adminHosts.map(h => `  Allow ${h}`)].join('\n');
  const printAuth = guestPrinting
    ? '    # Guest printing enabled: anonymous printing from the allowed networks.'
    : '    # Guest printing disabled: printing requires a local account (HTTP Basic over TLS).\n    AuthType Basic\n    Require valid-user';
  return `# PrinterShare cupsd.conf — generated by the portal Security wizard.
# Manual edits are overwritten the next time the wizard is applied.
# Guest printing: ${guestPrinting ? 'ENABLED' : 'disabled'}; allowed networks: ${allowedNetworks.join(', ') || '(none)'}
LogLevel warn
MaxLogSize 0
Listen 0.0.0.0:631
Browsing On
BrowseLocalProtocols dnssd
ServerAlias *
DefaultAuthType Basic
WebInterface Yes

# Who may talk to CUPS at all: loopback + the allowed client networks.
<Location />
  Order allow,deny
${allow}
</Location>

# Administration: loopback (+ the portal/nginx containers in Docker mode) only.
<Location /admin>
  AuthType Default
  Require user @SYSTEM
  Order allow,deny
${adminAllow}
</Location>
<Location /admin/conf>
  AuthType Default
  Require user @SYSTEM
  Order allow,deny
${adminAllow}
</Location>
<Location /admin/log>
  AuthType Default
  Require user @SYSTEM
  Order allow,deny
${adminAllow}
</Location>

<Policy default>
  JobPrivateAccess default
  JobPrivateValues default
  SubscriptionPrivateAccess default
  SubscriptionPrivateValues default
  <Limit Create-Job Print-Job Print-URI Validate-Job>
${printAuth}
    Order deny,allow
  </Limit>
  <Limit Send-Document Send-URI Hold-Job Release-Job Restart-Job Purge-Jobs Set-Job-Attributes Create-Job-Subscription Renew-Subscription Cancel-Subscription Get-Notifications Reprocess-Job Cancel-Current-Job Suspend-Current-Job Resume-Job Cancel-My-Jobs Close-Job CUPS-Move-Job CUPS-Get-Document>
    Require user @OWNER @SYSTEM
    Order deny,allow
  </Limit>
  <Limit CUPS-Add-Modify-Printer CUPS-Delete-Printer CUPS-Add-Modify-Class CUPS-Delete-Class CUPS-Set-Default CUPS-Get-Devices>
    AuthType Default
    Require user @SYSTEM
    Order deny,allow
  </Limit>
  <Limit Pause-Printer Resume-Printer Enable-Printer Disable-Printer Pause-Printer-After-Current-Job Hold-New-Jobs Release-Held-New-Jobs Deactivate-Printer Activate-Printer Restart-Printer Shutdown-Printer Startup-Printer Promote-Job Schedule-Job-After Cancel-Jobs CUPS-Accept-Jobs CUPS-Reject-Jobs>
    AuthType Default
    Require user @SYSTEM
    Order deny,allow
  </Limit>
  <Limit Cancel-Job CUPS-Authenticate-Job>
    Require user @OWNER @SYSTEM
    Order deny,allow
  </Limit>
  <Limit All>
    Order deny,allow
  </Limit>
</Policy>
`;
}

/** Samba/Unix user and share names we are willing to write into smb.conf. */
const SAFE_SMB_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
/** Absolute paths without spaces or shell/smb.conf metacharacters. */
const SAFE_PATH = /^\/[A-Za-z0-9_./-]{0,255}$/;

/**
 * Render the Samba managed block (a `[global]` fragment plus the share).
 * Appended at the end of smb.conf: Samba merges repeated `[global]`
 * sections, and `map to guest` is a global-only parameter.
 *
 * @param {{ shareName: string, path: string, user: string, guest: boolean, allowedNetworks: string[] }} s
 * @returns {string[]} lines (without BEGIN/END markers)
 */
function renderSmbBlock({ shareName, path: sharePath, user, guest, allowedNetworks }) {
  if (!SAFE_SMB_NAME.test(shareName)) throw new Error('invalid Samba share name');
  if (!SAFE_SMB_NAME.test(user)) throw new Error('invalid Samba user name');
  if (!SAFE_PATH.test(sharePath)) throw new Error('invalid share path');
  const hosts = ['127.0.0.1', '::1', ...allowedNetworks].join(' ');
  return [
    '[global]',
    `   map to guest = ${guest ? 'Bad User' : 'Never'}`,
    '',
    `[${shareName}]`,
    '   comment        = PrinterShare scans',
    `   path           = ${sharePath}`,
    '   browseable     = yes',
    '   read only      = no',
    `   hosts allow    = ${hosts}`,
    '   hosts deny     = ALL',
    ...(guest
      ? ['   guest ok       = yes', `   force user     = ${user}`]
      : ['   guest ok       = no', `   valid users    = ${user}`]),
    '   create mask    = 0664',
    '   directory mask = 0775',
  ];
}

/**
 * Render the NFS managed block for /etc/exports. Returns no lines when NFS
 * is disabled (the block is then removed, un-exporting the directory).
 * Always `root_squash`; read-only unless explicitly made writable.
 *
 * @param {{ path: string, allowedNetworks: string[], enabled: boolean, readOnly: boolean }} s
 * @returns {string[]}
 */
function renderExportsBlock({ path: exportPath, allowedNetworks, enabled, readOnly }) {
  if (!SAFE_PATH.test(exportPath)) throw new Error('invalid export path');
  if (!enabled || allowedNetworks.length === 0) return [];
  const opts = `${readOnly ? 'ro' : 'rw'},sync,no_subtree_check,root_squash,insecure`;
  return [`${exportPath} ${allowedNetworks.map(c => `${c}(${opts})`).join(' ')}`];
}

/**
 * Render AirSane's access file. eSCL has no authentication, so with guest
 * scanning disabled only loopback may connect (the portal and the
 * login-protected nginx /escl/ proxy still work); enabled = the allowed networks.
 *
 * @param {{ allowedNetworks: string[], guestScanning: boolean }} s
 * @returns {string}
 */
function renderAirsaneAccess({ allowedNetworks, guestScanning }) {
  const lines = [
    '# Generated by the PrinterShare Security wizard — manual edits are overwritten.',
    `# Guest scanning (eSCL/AirScan without login): ${guestScanning ? 'ENABLED' : 'disabled'}`,
    'allow 127.0.0.1',
    'allow ::1',
  ];
  if (guestScanning) for (const c of allowedNetworks) lines.push(`allow ${c}`);
  return `${lines.join('\n')}\n`;
}

/**
 * Replace (or append) the PrinterShare managed block in a config file.
 * Idempotent: applying the same block twice yields identical text.
 * Optionally removes an unmanaged legacy section (e.g. the `[Scans]`
 * share older installers appended to smb.conf, or a legacy exports line).
 *
 * @param {string} existing                 current file content
 * @param {string[]} blockLines             new block content (markers added here); [] removes the block
 * @param {{ legacySection?: string, legacyLinePrefix?: string }} [opts]
 * @returns {string}
 */
function mergeManagedBlock(existing, blockLines, opts = {}) {
  let lines = String(existing || '').split('\n');

  // 1. Drop the previous managed block.
  const b = lines.indexOf(BEGIN_MARK);
  const e = lines.indexOf(END_MARK);
  if (b !== -1 && e > b) lines.splice(b, e - b + 1);

  // 2. Drop an unmanaged legacy smb.conf section `[Name]` up to the next section.
  if (opts.legacySection) {
    const header = `[${opts.legacySection}]`.toLowerCase();
    const start = lines.findIndex(l => l.trim().toLowerCase() === header);
    if (start !== -1) {
      let end = start + 1;
      while (end < lines.length && !/^\s*\[/.test(lines[end]) && lines[end] !== BEGIN_MARK) end++;
      lines.splice(start, end - start);
    }
  }
  // 3. Drop legacy single lines (e.g. `/srv/scans *(rw,...)` in /etc/exports).
  if (opts.legacyLinePrefix) {
    const prefix = `${opts.legacyLinePrefix} `;
    lines = lines.filter(l => !l.startsWith(prefix));
  }

  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (blockLines.length) {
    if (lines.length) lines.push('');
    lines.push(BEGIN_MARK, ...blockLines, END_MARK);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The .env keys the wizard writes. Secrets (passwords) are merged in by the
 * caller; this covers the posture flags.
 *
 * @param {SecuritySettings} s
 * @returns {Record<string, string>}
 */
function buildEnvPatch(s) {
  return {
    PORTAL_AUTH:          'true',
    ALLOWED_NETWORKS:     s.allowedNetworks.join(','),
    GUEST_PRINTING:       String(s.guestPrinting),
    GUEST_SCANNING:       String(s.guestScanning),
    SAMBA_GUEST:          String(s.sambaGuest),
    NFS_ENABLED:          String(s.nfsEnabled),
    NFS_READONLY:         String(s.nfsReadOnly),
    PORTAL_PUBLIC_SETUP:  String(s.publicSetup),
    SECURITY_CONFIGURED_AT: new Date().toISOString(),
  };
}

/**
 * Read the current posture back from env-style key/values (the inverse of
 * {@link buildEnvPatch}); missing keys mean the safe default.
 * @param {Record<string, string | undefined>} env
 * @returns {SecuritySettings & { configuredAt: string | null }}
 */
function settingsFromEnv(env) {
  const flag = (k, d) => (env[k] === undefined || env[k] === '' ? d : String(env[k]).toLowerCase() === 'true');
  return {
    allowedNetworks: String(env.ALLOWED_NETWORKS || '').split(',').map(s => s.trim()).filter(Boolean),
    allowTailscale:  String(env.ALLOWED_NETWORKS || '').split(',').includes(TAILSCALE_CIDR),
    guestPrinting:   flag('GUEST_PRINTING', false),
    guestScanning:   flag('GUEST_SCANNING', false),
    sambaGuest:      flag('SAMBA_GUEST', false),
    nfsEnabled:      flag('NFS_ENABLED', false),
    nfsReadOnly:     flag('NFS_READONLY', true),
    publicSetup:     flag('PORTAL_PUBLIC_SETUP', false),
    configuredAt:    env.SECURITY_CONFIGURED_AT || null,
  };
}

module.exports = {
  BEGIN_MARK,
  END_MARK,
  DEFAULT_SETTINGS,
  TAILSCALE_CIDR,
  MAX_NETWORKS,
  parseCidr,
  passwordProblems,
  validateSecuritySettings,
  detectLanSubnets,
  parseIpAddrOutput,
  renderCupsdConf,
  renderSmbBlock,
  renderExportsBlock,
  renderAirsaneAccess,
  mergeManagedBlock,
  buildEnvPatch,
  settingsFromEnv,
};
