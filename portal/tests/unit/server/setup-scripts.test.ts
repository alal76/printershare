// Beta test version v1.3.0
/**
 * Unit tests for server/lib/setup-scripts.js — validation, escaping and the
 * generated per-OS installers.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';

const req = createRequire(import.meta.url);
const S = req('../../../server/lib/setup-scripts');

const urlsFor = (queue: string, hostname = 'printershare.local') =>
  S.buildPrinterUrls({ hostname, cupsPort: 631, queue, portalBase: `http://${hostname}` });

const hasCmd = (cmd: string) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;

describe('queue name validation', () => {
  it.each(['Samsung_SCX-3400', 'USB-Printer', 'office.laser', 'a', 'Q1'])('accepts %s', (name) => {
    expect(S.isValidQueueName(name)).toBe(true);
  });

  it.each([
    '', '.', '..', '../etc', 'a/b', 'a b', "a'b", 'a"b', 'a;rm -rf /', '$(id)', '`id`',
    'a\nb', '-rf', '.hidden', 'x'.repeat(128), 'naïve', 'a\\b', 'a#b',
  ])('rejects %j', (name) => {
    expect(S.isValidQueueName(name)).toBe(false);
  });
});

describe('host validation', () => {
  it('parses hostnames, IPv4 and IPv6 with optional ports', () => {
    expect(S.parseHost('printershare.local')).toEqual({ hostname: 'printershare.local', port: null });
    expect(S.parseHost('192.168.1.10:8080')).toEqual({ hostname: '192.168.1.10', port: 8080 });
    expect(S.parseHost('[fe80::1]:80')).toEqual({ hostname: '[fe80::1]', port: 80 });
    expect(S.parseHost('host.example.')).toEqual({ hostname: 'host.example', port: null });
  });

  it.each([
    undefined, '', 'evil.com/path', "evil'.com", 'a b', 'host:99999', 'host:0', '-bad.example',
    'bad-.example', 'x;id', '$(id)', '[::1', '[zz::1]', 'user@host', 'host:80:80', 'a\r\nb',
  ])('rejects %j', (h) => {
    expect(S.parseHost(h)).toBeNull();
  });

  it('refuses to build URLs for invalid input', () => {
    expect(() => urlsFor("q'; rm -rf /")).toThrow();
    expect(() => urlsFor('q', 'evil.com/x')).toThrow();
  });
});

describe('quoting helpers', () => {
  it('shQuote makes values literal', () => {
    expect(S.shQuote("it's")).toBe(`'it'\\''s'`);
    const out = spawnSync('sh', ['-c', `printf %s ${S.shQuote("a'$(id)`x` b")}`], { encoding: 'utf8' });
    expect(out.stdout).toBe("a'$(id)`x` b");
  });

  it('psQuote doubles ASCII and typographic single quotes', () => {
    expect(S.psQuote("it's")).toBe("'it''s'");
    expect(S.psQuote('a\u2019b')).toBe("'a\u2019\u2019b'");
    expect(S.psQuote('$env:X `n')).toBe("'$env:X `n'");
  });

  it('rejects control characters', () => {
    expect(() => S.shQuote('a\nb')).toThrow();
    expect(() => S.psQuote('a\u0000b')).toThrow();
  });

  it('batSafe only allows URL-safe characters and doubles %', () => {
    expect(S.batSafe('http://h:631/a%20b')).toBe('http://h:631/a%%20b');
    for (const bad of ['a&b', 'a|b', 'a"b', 'a^b', 'a<b', 'a>b', 'a b', 'a!b']) {
      expect(() => S.batSafe(bad)).toThrow();
    }
  });
});

describe('generated installers', () => {
  const queue = 'Samsung_SCX-3400';
  const urls = urlsFor(queue);

  it('sh installer targets the right IPP URI and PPD URL', () => {
    const sh = S.generateShInstaller({ queue, urls });
    expect(sh).toContain("IPP_URI='ipp://printershare.local:631/printers/Samsung_SCX-3400'");
    expect(sh).toContain("PPD_URL='http://printershare.local:631/printers/Samsung_SCX-3400.ppd'");
    expect(sh).toContain('-m everywhere');
    expect(spawnSync('sh', ['-n'], { input: sh }).status).toBe(0);
  });

  it('sh installer runs lpadmin with the expected argv (stubbed)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-setup-'));
    const log = path.join(dir, 'log');
    for (const cmd of ['lpadmin', 'cupsenable', 'cupsaccept']) {
      fs.writeFileSync(path.join(dir, cmd), `#!/bin/sh\nprintf '%s|' ${cmd} "$@" >> '${log}'\necho >> '${log}'\n`, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(dir, 'sudo'), '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });
    const script = path.join(dir, 'install.sh');
    fs.writeFileSync(script, S.generateShInstaller({ queue, urls }));
    const r = spawnSync('sh', [script, 'everywhere'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
    });
    expect(r.status).toBe(0);
    const calls = fs.readFileSync(log, 'utf8');
    expect(calls).toContain(`lpadmin|-p|${queue}|-E|-v|ipp://printershare.local:631/printers/${queue}|-m|everywhere|`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sh installer rejects unknown modes', () => {
    const r = spawnSync('sh', ['-s', 'bogus'], { input: S.generateShInstaller({ queue, urls }), encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/unknown mode/);
  });

  it('ps1 installer has the driver fallback chain and literal-quoted values', () => {
    const ps1 = S.generatePs1Installer({ queue, urls });
    expect(ps1).toContain("$HttpUrl = 'http://printershare.local:631/printers/Samsung_SCX-3400'");
    expect(ps1).toContain("'Microsoft IPP Class Driver'");
    expect(ps1).toContain("'Microsoft PS Class Driver'");
    expect(ps1).toContain('Add-Printer -IppURL $HttpUrl');
    expect(ps1.indexOf('-IppURL')).toBeLessThan(ps1.indexOf('Add-HttpPrinter $IppDriver'));
    expect(ps1.indexOf('Add-HttpPrinter $IppDriver')).toBeLessThan(ps1.indexOf('Add-HttpPrinter $PsDriver'));
    expect(ps1).toContain('\r\n');
  });

  it.skipIf(!hasCmd('pwsh'))('ps1 installer parses without errors in PowerShell', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-setup-'));
    const file = path.join(dir, 'install.ps1');
    fs.writeFileSync(file, S.generatePs1Installer({ queue, urls }));
    const r = spawnSync('pwsh', ['-NoProfile', '-Command',
      '$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:PS_FILE, [ref]$null, [ref]$e); $e.Count'],
    { encoding: 'utf8', env: { ...process.env, PS_FILE: file } });
    expect(r.stdout.trim()).toBe('0');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('bat wrapper references the ps1 URL and uses Bypass', () => {
    const bat = S.generateBatWrapper({ queue, urls });
    expect(bat).toContain('-ExecutionPolicy Bypass');
    expect(bat).toContain('http://printershare.local/api/v1/setup/printers/Samsung_SCX-3400/install.ps1');
    expect(bat).toContain(`printershare-${queue}.ps1`);
  });

  it('generators refuse injection attempts in queue names', () => {
    const evil = "x'; Remove-Item C:\\ -Recurse; '";
    expect(() => S.generateShInstaller({ queue: evil, urls })).toThrow();
    expect(() => S.generatePs1Installer({ queue: evil, urls })).toThrow();
    expect(() => S.generateBatWrapper({ queue: evil, urls })).toThrow();
  });
});

describe('driver path resolution', () => {
  const base = '/var/lib/printershare/drivers';

  it('resolves valid paths inside the base', () => {
    expect(S.driverPath(base, 'q1', 'windows', 'setup.exe')).toBe(`${base}/q1/windows/setup.exe`);
    expect(S.driverPath(base, 'q1', 'macos')).toBe(`${base}/q1/macos`);
  });

  it.each([
    ['..', 'windows', 'x'],
    ['q1', '../..', 'x'],
    ['q1', 'windows', '..'],
    ['q1', 'windows', '../../etc/passwd'],
    ['q1', 'windows', '/etc/passwd'],
    ['q1', 'windows', 'a/b'],
    ['q1', 'windows', '.htaccess'],
    ['q1', 'beos', 'x'],
    ['q/../../x', 'windows', 'x'],
  ])('rejects %j/%j/%j', (q, o, f) => {
    expect(S.driverPath(base, q, o, f)).toBeNull();
  });
});

describe('OS detection', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', 'macos'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 'ios'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8)', 'android'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 'linux'],
    ['Mozilla/5.0 (X11; CrOS x86_64 15633.69.0) AppleWebKit/537.36 Chrome/119.0 Safari/537.36', 'chromeos'],
    ['Mozilla/5.0 (Linux; Android 11; CrOS) AppleWebKit/537.36', 'chromeos'],
    ['Mozilla/5.0 (X11; FreeBSD amd64; rv:120.0) Gecko/20100101 Firefox/120.0', 'linux'],
    ['curl/8.0', 'unknown'],
  ])('%s → %s', (ua, expected) => {
    expect(S.detectOs(ua)).toBe(expected);
  });
});
