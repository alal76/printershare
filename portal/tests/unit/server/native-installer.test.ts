// Beta test version v1.3.0
/**
 * scripts/lib/native-common.sh: the Samba [Scans] share is added exactly
 * once (idempotent re-runs, legacy duplicates removed) using the same
 * managed-block markers as the portal's Security step.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const req = createRequire(import.meta.url);
const C = req('../../../server/lib/security-config');
const LIB = path.resolve(__dirname, '../../../../scripts/lib/native-common.sh');

function runShare(conf: string) {
  execFileSync('bash', ['-c', 'set -euo pipefail; source "$1"; SCANS_DIR=/srv/printershare/scans; ps_smb_scans_share scanner "$2"', 'x', LIB, conf]);
}

describe('native installer: Samba share', () => {
  const legacy = '[global]\n   workgroup = WORKGROUP\n\n[Scans]\n   path = /old\n\n[homes]\n   browseable = no\n\n[Scans]\n   path = /old2\n';

  it('uses the same markers as the portal', () => {
    const lib = fs.readFileSync(LIB, 'utf8');
    expect(lib).toContain(`PS_BEGIN_MARK='${C.BEGIN_MARK}'`);
    expect(lib).toContain(`PS_END_MARK='${C.END_MARK}'`);
  });

  it('removes duplicate legacy [Scans] sections and is idempotent', () => {
    const conf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-smb-')), 'smb.conf');
    fs.writeFileSync(conf, legacy);
    runShare(conf);
    const once = fs.readFileSync(conf, 'utf8');
    runShare(conf);
    runShare(conf);
    const thrice = fs.readFileSync(conf, 'utf8');
    expect(thrice).toBe(once);
    expect(once.match(/^\[Scans\]$/gm)).toHaveLength(1);
    expect(once).toContain('[homes]');
    expect(once).toContain('workgroup = WORKGROUP');
    expect(once).not.toContain('/old');
    expect(once).toContain('valid users    = scanner');
  });

  it('leaves a block written by the Security step alone, and the portal replaces the installer block cleanly', () => {
    const conf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-smb-')), 'smb.conf');
    fs.writeFileSync(conf, legacy);
    runShare(conf);
    const portal = C.mergeManagedBlock(fs.readFileSync(conf, 'utf8'), ['[Scans]', '   hosts allow = 192.168.1.0/24'], { legacySection: 'Scans' });
    expect(portal.match(/^\[Scans\]$/gm)).toHaveLength(1);
    fs.writeFileSync(conf, portal);
    runShare(conf);
    expect(fs.readFileSync(conf, 'utf8')).toBe(portal);
  });
});
