// Beta test version v1.3.0
/**
 * Cloud Backup wizard step: its settings survive the wizard build
 * (sanitizePatch allow-list) and scan-save-upload.sh honours them.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const req = createRequire(import.meta.url);
const { sanitizePatch } = req('../../../server/routes/settings');
const HOOK = path.resolve(__dirname, '../../../../scanservjs/scripts/scan-save-upload.sh');

describe('Cloud Backup settings', () => {
  it('are kept by sanitizePatch (used by POST /wizard/build)', () => {
    expect(sanitizePatch({ RCLONE_ENABLED: '1', RCLONE_PROVIDER: 's3', RCLONE_BUCKET: 'my-bucket/scans', NOT_ALLOWED: 'x' }))
      .toEqual({ RCLONE_ENABLED: '1', RCLONE_PROVIDER: 's3', RCLONE_BUCKET: 'my-bucket/scans' });
  });
  it.each([
    [{ RCLONE_ENABLED: 'yes' }], [{ RCLONE_PROVIDER: 'ftp' }],
    [{ RCLONE_BUCKET: '../etc' }], [{ RCLONE_BUCKET: '-rf' }], [{ RCLONE_BUCKET: 'a\nb' }], [{ RCLONE_BUCKET: 'x:y' }],
  ])('rejects %j', (patch) => {
    expect(() => sanitizePatch(patch)).toThrow();
  });
});

function runHook(env: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-upl-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'rclone.log');
  fs.writeFileSync(path.join(bin, 'rclone'),
    `#!/bin/sh\nif [ "$1" = listremotes ]; then printf 'gdrive:\\nonedrive:\\ndropbox:\\ns3:\\n'; exit 0; fi\necho "$@" >> "${log}"\n`, { mode: 0o755 });
  const file = path.join(dir, 'scan.pdf');
  fs.writeFileSync(file, 'x');
  execFileSync('bash', [HOOK, file], {
    env: { PATH: `${bin}:${process.env.PATH}`, PS_ENV_FILE: path.join(dir, 'none.env'), ...env },
  });
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
}

describe('scan-save-upload.sh', () => {
  it('uploads only to the chosen provider, under the chosen path', () => {
    const calls = runHook({ RCLONE_ENABLED: '1', RCLONE_PROVIDER: 'dropbox', RCLONE_BUCKET: 'Office/scans/' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^copy .*scan\.pdf dropbox:Office\/scans\/\d{4}-\d{2}-\d{2}\//);
  });
  it('does nothing when cloud backup is disabled', () => {
    expect(runHook({ RCLONE_ENABLED: '0', RCLONE_PROVIDER: 'gdrive' })).toEqual([]);
  });
  it('keeps the legacy behaviour without a provider (gdrive + onedrive, Scans/)', () => {
    const calls = runHook({});
    expect(calls.map(c => c.split(' ')[2].split(':')[0])).toEqual(['gdrive', 'onedrive']);
    expect(calls[0]).toMatch(/gdrive:Scans\//);
  });
  it('reads the wizard choices from the native env file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-upl-env-'));
    const envFile = path.join(dir, 'portal.env');
    fs.writeFileSync(envFile, 'RCLONE_ENABLED=1\nRCLONE_PROVIDER=s3\nRCLONE_BUCKET=bucket1\n');
    const calls = runHook({ PS_ENV_FILE: envFile });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/ s3:bucket1\//);
  });
});
