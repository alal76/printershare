// Beta test version v1.3.0
/** Virtual-XPS cups-pdf hook: rendered script is valid and does the right thing. */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const req = createRequire(import.meta.url);
const V = req('../../../server/lib/virtual-printers');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-xps-'));
  const hook = path.join(dir, 'hook.sh');
  fs.writeFileSync(hook, V.renderXpsHook('Virtual-XPS'), { mode: 0o755 });
  // Stub ghostscript: copy the input to -sOutputFile=...
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gs'), '#!/bin/sh\nfor a; do case "$a" in -sOutputFile=*) out="${a#-sOutputFile=}";; esac; last="$a"; done\ncp "$last" "$out"\n', { mode: 0o755 });
  const pdf = path.join(dir, 'job 1.pdf');
  fs.writeFileSync(pdf, '%PDF-1.4 test');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XPS_OUTDIR: path.join(dir, 'out') };
  return { dir, hook, pdf, env };
}

describe('Virtual-XPS hook', () => {
  it('is a multi-line, syntactically valid sh script with nothing pre-expanded', () => {
    const s = V.renderXpsHook('Virtual-XPS');
    expect(s.split('\n').length).toBeGreaterThan(8);
    expect(s.startsWith('#!/bin/sh\n')).toBe(true);
    expect(s).toContain('"$1"');
    expect(s).toContain('$(basename "${1%.pdf}")');
    expect(s).not.toContain('\\n');
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-xps-')), 'h.sh');
    fs.writeFileSync(f, s);
    execFileSync('sh', ['-n', f]);
  });

  it('converts jobs of its queue and removes the PDF', () => {
    const { dir, hook, pdf, env } = setup();
    execFileSync(hook, [pdf], { env: { ...env, PRINTER: 'Virtual-XPS' } });
    expect(fs.readFileSync(path.join(dir, 'out', 'job 1.xps'), 'utf8')).toBe('%PDF-1.4 test');
    expect(fs.existsSync(pdf)).toBe(false);
  });

  it('ignores jobs of other cups-pdf queues', () => {
    const { dir, hook, pdf, env } = setup();
    execFileSync(hook, [pdf], { env: { ...env, PRINTER: 'Virtual-PDF' } });
    expect(fs.existsSync(pdf)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'out'))).toBe(false);
  });

  it('rejects unsafe queue names', () => {
    expect(() => V.renderXpsHook('x"; rm -rf /; "')).toThrow();
  });
});
