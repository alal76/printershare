// Beta test version v1.3.0
/** The Tailscale auth key must never appear in argv (lib/tailscale.js). */
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const req = createRequire(import.meta.url);
const T = req('../../../server/lib/tailscale');
const KEY = 'tskey-auth-kAbCdEf1234-0123456789abcdefSECRET';

describe('tailscale up with an auth key', () => {
  it('passes the key as file:<path>, with 0600 perms, and removes it afterwards', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ts-test-'));
    let seen: { cmd: string; args: string[]; fileContent: string; mode: number } | null = null;
    const spawnFn = (cmd: string, args: string[]) => {
      const file = args.find(a => a.startsWith('--auth-key=file:'))!.slice('--auth-key=file:'.length);
      seen = { cmd, args, fileContent: fs.readFileSync(file, 'utf8'), mode: fs.statSync(file).mode & 0o777 };
      const child = new EventEmitter();
      setImmediate(() => child.emit('close', 0));
      return child;
    };
    expect(await T.tailscaleUpWithKey(KEY, { spawnFn, baseDir: base })).toBe(0);
    expect(seen!.cmd).toBe('tailscale');
    expect(seen!.args.join(' ')).not.toContain(KEY);
    expect(seen!.args.join(' ')).not.toContain('SECRET');
    expect(seen!.fileContent.trim()).toBe(KEY);
    expect(seen!.mode).toBe(0o600);
    expect(fs.readdirSync(base)).toEqual([]); // key file and its dir are gone
  });

  it('cleans up when spawning fails, and rejects malformed keys without running anything', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-ts-test-'));
    const failing = () => { const c = new EventEmitter(); setImmediate(() => c.emit('error', new Error('ENOENT'))); return c; };
    await expect(T.tailscaleUpWithKey(KEY, { spawnFn: failing, baseDir: base })).rejects.toThrow('ENOENT');
    expect(fs.readdirSync(base)).toEqual([]);
    let ran = false;
    await expect(T.tailscaleUpWithKey('tskey-x --operator=root', { spawnFn: () => { ran = true; }, baseDir: base }))
      .rejects.toThrow(/Invalid/);
    expect(ran).toBe(false);
  });

  it('buildUpArgs never embeds a key', () => {
    expect(T.buildUpArgs('/tmp/x/authkey')).toEqual(['up', '--auth-key=file:/tmp/x/authkey', '--accept-routes']);
  });
});
