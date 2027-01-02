// Beta test version v1.3.0
/**
 * Client helper scripts (clients/*): no default Samba password anywhere, and
 * passwords never end up in argv, URLs or /etc/fstab.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const dir = path.resolve(__dirname, '../../../../clients');
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');

describe('client scripts', () => {
  it.each(['client-linux.sh', 'client-macos.sh', 'client-windows.bat'])('%s has no default password', (f) => {
    const s = read(f);
    expect(s).not.toMatch(/scanner123/);
    expect(s).not.toMatch(/SMB_PASS:-[^}]/); // no ${SMB_PASS:-<default>}
  });

  it('Linux mounts CIFS with a root-only credentials file, not password=', () => {
    const s = read('client-linux.sh');
    expect(s).not.toMatch(/password=\$\{SMB_PASS\}/);
    expect(s).toMatch(/umask 077/);
    expect(s).toMatch(/credentials=\$\{SMB_CRED\}/);
    expect(s).toMatch(/read -rsp/); // hidden prompt
  });

  it('macOS never puts the password in the smb:// URL', () => {
    expect(read('client-macos.sh')).not.toMatch(/SMB_PASS/);
  });

  it('Windows lets net use prompt for the password', () => {
    expect(read('client-windows.bat')).toContain('net use Z: "\\\\%SERVER_IP%\\Scans" * /user:');
  });

  it('NFS: native path first, then the Docker path', () => {
    expect(read('client-linux.sh')).toMatch(/\/srv\/printershare\/scans \//);
    expect(read('client-macos.sh')).toMatch(/\/srv\/printershare\/scans \/exports\/scans/);
  });
});
