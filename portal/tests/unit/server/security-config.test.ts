// Beta test version v1.3.0
/**
 * Unit tests for the Security wizard core (lib/security-config.js) and the
 * apply layer (lib/security-apply.js) with an injected fake system context.
 */
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';

const req = createRequire(import.meta.url);
const C = req('../../../server/lib/security-config');
const A = req('../../../server/lib/security-apply');

const base = { allowedNetworks: ['192.168.1.0/24'] };

describe('CIDR validation', () => {
  it.each([
    ['192.168.1.0/24', '192.168.1.0/24'],
    ['192.168.1.77/24', '192.168.1.0/24'],
    ['10.0.0.0/8', '10.0.0.0/8'],
    [' 172.16.5.4/32 ', '172.16.5.4/32'],
    ['fd00:1234::/64', 'fd00:1234::/64'],
  ])('accepts %s → %s', (raw, norm) => {
    expect(C.parseCidr(raw)).toMatchObject({ ok: true, cidr: norm });
  });

  it.each([
    '192.168.1.0', '0.0.0.0/0', '192.168.1.0/4', '256.1.1.1/24', '192.168.1.0/33', '::/0',
    'foo/24', '192.168.1.0/24\nAllow all', '192.168.1.0/24 rw', '*', '', '1.2.3.4/24; rm -rf /',
  ])('rejects %j', (raw) => {
    expect(C.parseCidr(raw).ok).toBe(false);
  });
});

describe('validateSecuritySettings', () => {
  it('defaults every guest toggle to off and NFS read-only', () => {
    const v = C.validateSecuritySettings(base);
    expect(v.ok).toBe(true);
    expect(v.settings).toMatchObject({
      guestPrinting: false, guestScanning: false, sambaGuest: false,
      nfsEnabled: false, nfsReadOnly: true, publicSetup: false,
    });
  });

  it('requires at least one network, de-duplicates, caps the list', () => {
    expect(C.validateSecuritySettings({ allowedNetworks: [] }).ok).toBe(false);
    expect(C.validateSecuritySettings({ allowedNetworks: ['192.168.1.5/24', '192.168.1.0/24'] }).settings.allowedNetworks)
      .toEqual(['192.168.1.0/24']);
    const many = Array.from({ length: 20 }, (_, i) => `10.${i}.0.0/16`);
    expect(C.validateSecuritySettings({ allowedNetworks: many }).ok).toBe(false);
  });

  it('rejects non-boolean toggles (no truthy strings)', () => {
    const v = C.validateSecuritySettings({ ...base, guestPrinting: 'true' });
    expect(v.ok).toBe(false);
    expect(v.errors[0]).toMatch(/guestPrinting/);
  });

  it('adds the Tailscale range only when requested', () => {
    expect(C.validateSecuritySettings({ ...base, allowTailscale: true }).settings.allowedNetworks).toContain(C.TAILSCALE_CIDR);
    expect(C.validateSecuritySettings(base).settings.allowedNetworks).not.toContain(C.TAILSCALE_CIDR);
  });
});

describe('password policy', () => {
  it.each(['changeme', 'short1A!', 'lowercaseonly', 'admin', 'aaaaaaaaaaaa'])('rejects %j', (p) => {
    expect(C.passwordProblems(p, 'admin').length).toBeGreaterThan(0);
  });
  it.each(['Correct-Horse-9', 'a very long passphrase here'])('accepts %j', (p) => {
    expect(C.passwordProblems(p, 'admin')).toEqual([]);
  });
  it('rejects the username as password', () => {
    expect(C.passwordProblems('SuperAdminUser1', 'superadminuser1')).toContain('must not equal the username');
  });
});

describe('LAN subnet detection', () => {
  it('keeps private IPv4 LANs and drops loopback, docker and public addresses', () => {
    const nets = C.detectLanSubnets({
      lo:      [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
      eth0:    [{ address: '192.168.1.23', netmask: '255.255.255.0', family: 'IPv4', internal: false },
                { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false }],
      docker0: [{ address: '172.17.0.1', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
      wan0:    [{ address: '203.0.113.9', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    });
    expect(nets).toEqual(['192.168.1.0/24']);
  });

  it('parses `ip -o -f inet addr show` output', () => {
    const out = '1: lo    inet 127.0.0.1/8 scope host lo\n2: eth0    inet 10.0.5.20/16 brd 10.0.255.255 scope global eth0\n3: docker0    inet 172.17.0.1/16 scope global docker0';
    expect(C.parseIpAddrOutput(out)).toEqual(['10.0.0.0/16']);
  });
});

describe('cupsd.conf rendering', () => {
  it('guest printing off: allow-list + Basic auth on print operations', () => {
    const conf = C.renderCupsdConf({ allowedNetworks: ['192.168.1.0/24'], guestPrinting: false });
    expect(conf).toMatch(/<Location \/>\n {2}Order allow,deny\n {2}Allow localhost\n {2}Allow 192\.168\.1\.0\/24\n<\/Location>/);
    expect(conf).not.toMatch(/Allow all/);
    const printLimit = conf.slice(conf.indexOf('<Limit Create-Job'), conf.indexOf('</Limit>', conf.indexOf('<Limit Create-Job')));
    expect(printLimit).toContain('AuthType Basic');
    expect(printLimit).toContain('Require valid-user');
  });

  it('guest printing on: anonymous printing, still network-restricted', () => {
    const conf = C.renderCupsdConf({ allowedNetworks: ['192.168.1.0/24'], guestPrinting: true });
    const printLimit = conf.slice(conf.indexOf('<Limit Create-Job'), conf.indexOf('</Limit>', conf.indexOf('<Limit Create-Job')));
    expect(printLimit).not.toContain('Require valid-user');
    expect(conf).toContain('Allow 192.168.1.0/24');
  });

  it('admin locations are loopback + the listed admin hosts only', () => {
    const conf = C.renderCupsdConf({
      allowedNetworks: ['192.168.1.0/24'], guestPrinting: true,
      internalNetworks: ['172.30.57.0/24'], adminHosts: ['172.30.57.10', '172.30.57.11'],
    });
    for (const loc of ['<Location /admin>', '<Location /admin/conf>', '<Location /admin/log>']) {
      const admin = conf.slice(conf.indexOf(loc), conf.indexOf('</Location>', conf.indexOf(loc)));
      expect(admin).toContain('Allow localhost');
      expect(admin).toContain('Allow 172.30.57.10');
      expect(admin).toContain('Allow 172.30.57.11');
      expect(admin).not.toContain('172.30.57.0/24');
      expect(admin).not.toContain('192.168.1.0/24');
    }
    const root = conf.slice(conf.indexOf('<Location />'), conf.indexOf('</Location>', conf.indexOf('<Location />')));
    expect(root).toContain('Allow 172.30.57.0/24');
    expect(root).toContain('Allow 192.168.1.0/24');
  });
});

describe('Samba block', () => {
  const opts = { shareName: 'Scans', path: '/srv/printershare/scans', user: 'scanner', allowedNetworks: ['192.168.1.0/24'] };

  it('guest off: valid users, map to guest = Never, hosts allow', () => {
    const lines = C.renderSmbBlock({ ...opts, guest: false }).join('\n');
    expect(lines).toContain('map to guest = Never');
    expect(lines).toContain('valid users    = scanner');
    expect(lines).toContain('guest ok       = no');
    expect(lines).toContain('hosts allow    = 127.0.0.1 ::1 192.168.1.0/24');
    expect(lines).toContain('hosts deny     = ALL');
  });

  it('guest on: guest ok + force user', () => {
    const lines = C.renderSmbBlock({ ...opts, guest: true }).join('\n');
    expect(lines).toContain('map to guest = Bad User');
    expect(lines).toContain('guest ok       = yes');
    expect(lines).toContain('force user     = scanner');
  });

  it('rejects names that could inject sections or parameters', () => {
    expect(() => C.renderSmbBlock({ ...opts, guest: false, shareName: 'Scans]\n[evil' })).toThrow();
    expect(() => C.renderSmbBlock({ ...opts, guest: false, user: 'a b' })).toThrow();
    expect(() => C.renderSmbBlock({ ...opts, guest: false, path: '/srv/x\n   guest ok = yes' })).toThrow();
  });
});

describe('NFS exports and AirSane access', () => {
  it('disabled → nothing exported', () => {
    expect(C.renderExportsBlock({ path: '/srv/scans', allowedNetworks: ['192.168.1.0/24'], enabled: false, readOnly: true })).toEqual([]);
  });
  it('enabled → read-only by default, root_squash, only allowed networks', () => {
    const [line] = C.renderExportsBlock({ path: '/srv/scans', allowedNetworks: ['192.168.1.0/24', '10.0.0.0/8'], enabled: true, readOnly: true });
    expect(line).toBe('/srv/scans 192.168.1.0/24(ro,sync,no_subtree_check,root_squash,insecure) 10.0.0.0/8(ro,sync,no_subtree_check,root_squash,insecure)');
    expect(line).not.toContain('*');
    expect(line).not.toContain('no_root_squash');
  });
  it('AirSane: loopback only unless guest scanning', () => {
    expect(C.renderAirsaneAccess({ allowedNetworks: ['192.168.1.0/24'], guestScanning: false })).not.toContain('192.168.1.0/24');
    expect(C.renderAirsaneAccess({ allowedNetworks: ['192.168.1.0/24'], guestScanning: true })).toContain('allow 192.168.1.0/24');
  });
});

describe('managed block merging', () => {
  const legacySmb = '[global]\n   workgroup = WORKGROUP\n\n[Scans]\n   path = /srv/scans\n   valid users = scanner\n\n[homes]\n   browseable = no\n';

  it('replaces the legacy [Scans] section and keeps other sections', () => {
    const out = C.mergeManagedBlock(legacySmb, ['[Scans]', '   path = /new'], { legacySection: 'Scans' });
    expect(out).toContain('workgroup = WORKGROUP');
    expect(out).toContain('[homes]');
    expect(out.match(/\[Scans\]/g)).toHaveLength(1);
    expect(out).toContain('path = /new');
    expect(out).not.toContain('path = /srv/scans');
  });

  it('is idempotent', () => {
    const once = C.mergeManagedBlock(legacySmb, ['[Scans]', '   path = /new'], { legacySection: 'Scans' });
    const twice = C.mergeManagedBlock(once, ['[Scans]', '   path = /new'], { legacySection: 'Scans' });
    expect(twice).toBe(once);
  });

  it('removes a legacy wide-open exports line and the block when disabled', () => {
    const exportsFile = '# existing\n/srv/scans *(rw,sync,no_subtree_check,no_root_squash,insecure)\n/other 10.0.0.0/8(ro)\n';
    const enabled = C.mergeManagedBlock(exportsFile, ['/srv/scans 192.168.1.0/24(ro)'], { legacyLinePrefix: '/srv/scans' });
    expect(enabled).not.toContain('*(rw');
    expect(enabled).toContain('/other 10.0.0.0/8(ro)');
    const disabled = C.mergeManagedBlock(enabled, [], { legacyLinePrefix: '/srv/scans' });
    expect(disabled).not.toContain('/srv/scans');
    expect(disabled).not.toContain(C.BEGIN_MARK);
  });
});

describe('env round-trip', () => {
  it('buildEnvPatch ↔ settingsFromEnv', () => {
    const s = C.validateSecuritySettings({ ...base, guestPrinting: true, nfsEnabled: true, nfsReadOnly: false }).settings;
    const back = C.settingsFromEnv(C.buildEnvPatch(s));
    expect(back).toMatchObject({ allowedNetworks: ['192.168.1.0/24'], guestPrinting: true, nfsEnabled: true, nfsReadOnly: false, sambaGuest: false });
    expect(C.buildEnvPatch(s).PORTAL_AUTH).toBe('true');
  });
  it('missing env means the safe defaults', () => {
    expect(C.settingsFromEnv({})).toMatchObject({ guestPrinting: false, guestScanning: false, sambaGuest: false, nfsEnabled: false, nfsReadOnly: true, publicSetup: false });
  });
});

// ── apply layer with a fake system ─────────────────────────────────────────
function fakeCtx(native: boolean, env: Record<string, string> = {}) {
  const files: Record<string, string> = {
    '/etc/samba/smb.conf': '[global]\n   workgroup = WORKGROUP\n\n[Scans]\n   path = /srv/scans\n',
    '/etc/exports': '/srv/scans *(rw,sync,no_subtree_check,no_root_squash,insecure)\n',
  };
  const commands: Array<{ cmd: string; args: string[]; input?: string }> = [];
  const envWrites: Record<string, string>[] = [];
  const restarts: string[] = [];
  return {
    files, commands, envWrites, restarts,
    ctx: {
      native,
      paths: A.NATIVE_PATHS,
      env: () => ({ SCANS_PATH: '/srv/scans', ...env }),
      writeEnv: (p: Record<string, string>) => { envWrites.push(p); },
      readFile: (p: string) => files[p] ?? '',
      writeFile: (p: string, t: string) => { files[p] = t; },
      run: (cmd: string, args: string[], opts: { input?: string } = {}) => { commands.push({ cmd, args, input: opts.input }); return { ok: cmd !== 'id', out: '' }; },
      restart: (name: string) => { restarts.push(name); return { ok: true }; },
      composeFile: '/config/docker-compose.yml',
    },
  };
}

describe('applySecurity (native)', () => {
  it('writes every config, creates the print user via stdin, restarts services', () => {
    const f = fakeCtx(true);
    const s = C.validateSecuritySettings(base).settings;
    const r = A.applySecurity(s, { adminPassword: 'Correct-Horse-9' }, f.ctx);
    expect(r.ok).toBe(true);
    expect(f.files['/etc/cups/cupsd.conf']).toContain('Require valid-user');
    expect(f.files['/etc/samba/smb.conf']).toContain('valid users    = scanner');
    expect(f.files['/etc/exports']).not.toContain('*(rw');
    expect(f.files['/etc/exports']).not.toContain(C.BEGIN_MARK); // NFS disabled → no block
    expect(f.files['/etc/airsane/access.conf']).not.toContain('192.168.1.0/24');
    expect(f.restarts).toEqual(expect.arrayContaining(['cups', 'samba', 'airsane']));
    const chpasswd = f.commands.find(c => c.cmd === 'chpasswd');
    expect(chpasswd?.args).toEqual([]);                 // secret never in argv
    expect(chpasswd?.input).toMatch(/^printer:.{16,}\n$/);
    expect(f.envWrites[0]).toMatchObject({ PORTAL_AUTH: 'true', GUEST_PRINTING: 'false', PORTAL_PASS: 'Correct-Horse-9' });
    expect(r.generated.PRINT_PASS).toBeTruthy();
    for (const c of f.commands) expect(c.args.join(' ')).not.toContain(r.generated.PRINT_PASS);
  });

  it('re-applying is idempotent for the managed files', () => {
    const f = fakeCtx(true, { PRINT_PASS: 'existing-Print-Pass-1', SAMBA_PASS: 'existing-Samba-1' });
    const s = C.validateSecuritySettings({ ...base, nfsEnabled: true }).settings;
    A.applySecurity(s, {}, f.ctx);
    const first = { smb: f.files['/etc/samba/smb.conf'], exp: f.files['/etc/exports'] };
    A.applySecurity(s, {}, f.ctx);
    expect(f.files['/etc/samba/smb.conf']).toBe(first.smb);
    expect(f.files['/etc/exports']).toBe(first.exp);
    expect(first.exp).toContain('192.168.1.0/24(ro,');
  });

  it('guest toggles change the rendered output', () => {
    const f = fakeCtx(true, { PRINT_PASS: 'existing-Print-Pass-1', SAMBA_PASS: 'existing-Samba-1' });
    const s = C.validateSecuritySettings({ ...base, guestPrinting: true, guestScanning: true, sambaGuest: true, publicSetup: true }).settings;
    A.applySecurity(s, {}, f.ctx);
    expect(f.files['/etc/cups/cupsd.conf']).not.toContain('Require valid-user');
    expect(f.files['/etc/samba/smb.conf']).toContain('guest ok       = yes');
    expect(f.files['/etc/airsane/access.conf']).toContain('allow 192.168.1.0/24');
    expect(f.envWrites[0]).toMatchObject({ PORTAL_PUBLIC_SETUP: 'true', GUEST_SCANNING: 'true', SAMBA_GUEST: 'true' });
    expect(f.commands.find(c => c.cmd === 'chpasswd')).toBeUndefined();
  });
});

describe('applySecurity (docker)', () => {
  it('writes cupsd.conf through the container and recreates env-driven services', () => {
    const f = fakeCtx(false, { COMPOSE_PROFILES: 'docs,nfs', PRINT_PASS: 'existing-Print-Pass-1', SAMBA_PASS: 'existing-Samba-1' });
    const s = C.validateSecuritySettings(base).settings;
    A.applySecurity(s, {}, f.ctx);
    const tee = f.commands.find(c => c.args.includes('tee'));
    expect(tee?.args).toEqual(['exec', '-i', 'ps-cups', 'tee', '/etc/cups/cupsd.conf']);
    // Only the compose subnet (not the whole Docker range); /admin = portal + nginx.
    expect(tee?.input).toContain('Allow 172.30.57.0/24');
    expect(tee?.input).not.toContain('172.16.0.0/12');
    const admin = tee!.input!.slice(tee!.input!.indexOf('<Location /admin>'));
    expect(admin.slice(0, admin.indexOf('</Location>'))).toMatch(/Allow localhost\n {2}Allow 172\.30\.57\.10\n {2}Allow 172\.30\.57\.11\n/);
    const up = f.commands.find(c => c.args.includes('up'));
    expect(up?.args).toEqual(expect.arrayContaining(['--force-recreate', '--no-deps', 'cups', 'samba']));
    expect(up?.args).not.toContain('nfs');
    expect(f.envWrites[0].COMPOSE_PROFILES).toBe('docs');
  });

  it('enabling NFS adds the profile', () => {
    expect(A.withNfsProfile('docs', true)).toBe('docs,nfs');
    expect(A.withNfsProfile('', false)).toBe('');
  });
});

describe('network topology (Docker)', () => {
  const T = req('../../../server/lib/network-topology');
  it('uses the compose defaults and honours valid overrides', () => {
    expect(T.dockerTopology({})).toEqual({ subnet: '172.30.57.0/24', portalIp: '172.30.57.10', nginxIp: '172.30.57.11' });
    expect(T.dockerTopology({ PS_NETWORK_SUBNET: '10.99.0.7/24', PS_PORTAL_IP: '10.99.0.2', PS_NGINX_IP: '10.99.0.3' }))
      .toEqual({ subnet: '10.99.0.0/24', portalIp: '10.99.0.2', nginxIp: '10.99.0.3' });
  });
  it('falls back to defaults on garbage, never to "trust everything"', () => {
    expect(T.dockerTopology({ PS_NETWORK_SUBNET: '0.0.0.0/0', PS_NGINX_IP: 'nginx; rm' }).subnet).toBe('172.30.57.0/24');
    expect(T.trustProxyList({ TRUST_PROXY: 'true,*' })).toEqual(['loopback', '172.30.57.11']);
    expect(T.trustProxyList({ TRUST_PROXY: 'loopback, 10.0.0.5' })).toEqual(['loopback', '10.0.0.5']);
  });
  it('applies the topology env to cupsd.conf', () => {
    const infra = A.cupsInfrastructure(false, { PS_NETWORK_SUBNET: '10.99.0.0/24', PS_PORTAL_IP: '10.99.0.2', PS_NGINX_IP: '10.99.0.3' });
    expect(infra).toEqual({ internalNetworks: ['10.99.0.0/24'], adminHosts: ['10.99.0.2', '10.99.0.3'] });
    expect(A.cupsInfrastructure(true)).toEqual({ internalNetworks: [], adminHosts: [] });
  });
});
