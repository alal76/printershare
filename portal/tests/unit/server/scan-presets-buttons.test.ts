/**
 * Scan presets (validation, CRUD, scan request mapping), scanner-button
 * config (SANE button parsing, validation, scanbd rendering, token) and the
 * new scan routes (presets, process, duplex, buttons, scanner-button
 * trigger). External tools are mocked by replacing functions on the
 * processing module; tokens are generated at runtime.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';

const req = createRequire(import.meta.url);

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-presets-data-'));
const scansDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-presets-scans-'));
process.env['PORTAL_DATA_DIR'] = dataDir;
process.env['SCANS_PATH'] = scansDir;

const request = req('supertest');
const express = req('express');
const presets = req('../../../server/lib/scan-presets');
const buttons = req('../../../server/lib/scanner-buttons');
const processing = req('../../../server/lib/scan-processing');
const scansRouter = req('../../../server/routes/scans');
const buttonRouter = req('../../../server/routes/scanner-button');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/scans', scansRouter);
  app.use('/api/v1/scanner-button', buttonRouter);
  return app;
}

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(scansDir, { recursive: true, force: true });
});
beforeEach(() => {
  for (const f of fs.readdirSync(dataDir)) fs.rmSync(path.join(dataDir, f), { force: true });
});

describe('scan presets', () => {
  it('ships Receipt, Document, Photo and Custom', () => {
    expect(presets.listPresets().map((p: { id: string }) => p.id)).toEqual(['receipt', 'document', 'photo', 'custom']);
  });

  it('validates every field', () => {
    const bad = presets.validatePreset({ name: '', resolution: 123, mode: 'Sepia', format: 'gif', quality: 'x', source: 'Tray', ocr: 'yes', blankThreshold: 9 });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/name is required.*resolution.*mode.*format.*quality.*source.*ocr must be true or false.*blankThreshold/);
  });

  it('requires PDF output for OCR / clean-up / blank removal', () => {
    const r = presets.validatePreset({ name: 'Pics', format: 'jpg', ocr: true });
    expect(r).toEqual({ ok: false, errors: ['OCR, clean-up and blank-page removal need PDF output'] });
  });

  it('strips control characters and markup from names', () => {
    const r = presets.validatePreset({ name: '  <b>Tax\u0000 docs</b>  ' });
    expect(r.ok && r.preset.name).toBe('bTax docs/b');
  });

  it('edits built-ins as overrides and resets them', () => {
    expect(presets.updatePreset('receipt', { resolution: 600 }).preset).toMatchObject({ resolution: 600, modified: true, builtin: true });
    expect(presets.getPreset('receipt').resolution).toBe(600);
    expect(presets.deletePreset('receipt')).toEqual({ ok: true, reset: true });
    expect(presets.getPreset('receipt')).toMatchObject({ resolution: 300, modified: false });
  });

  it('creates custom presets with unique ids and enforces the limit', () => {
    const a = presets.createPreset({ name: 'Tax docs', ocr: true });
    const b = presets.createPreset({ name: 'Tax docs' });
    expect([a.preset.id, b.preset.id]).toEqual(['tax-docs', 'tax-docs-2']);
    for (let i = 0; i < presets.MAX_CUSTOM - 2; i++) presets.createPreset({ name: `P${i}` });
    expect(presets.createPreset({ name: 'One too many' })).toEqual({ ok: false, errors: [`at most ${presets.MAX_CUSTOM} custom presets`] });
  });

  it('maps a preset to a scanservjs request and processing options', () => {
    const { request: r, processing: p } = presets.scanRequestFromPreset({ ...presets.getPreset('document'), source: 'ADF' });
    expect(r).toEqual({ params: { resolution: 300, mode: 'Color', source: 'ADF' }, pipeline: 'PDF (JPG | @:pipeline.medium-quality)', filters: [], batch: 'auto', index: 1 });
    expect(p).toMatchObject({ ocr: true, deskew: true, rotate: true, removeBlank: true });
    expect(presets.pipelineFor({ format: 'png' })).toBe('PNG');
  });
});

describe('scanner buttons', () => {
  const SCANIMAGE_A = [
    "All options specific to device `pixma:04A9190D':",
    '  Scan mode:',
    '    --resolution auto|75|150|300|600|1200dpi [75]',
    '        Sets the resolution of the scanned image.',
    '    --mode auto|Color|Gray|Lineart [Color]',
    '  Sensors:',
    '    --button-controlled[=(yes|no)] [no]',
    '        When enabled, scan process will not start immediately.',
    '    --button-1[=(yes|no)] [no] [hardware]',
    '        Button 1',
    '    --button-2[=(yes|no)] [no] [hardware]',
    '        Button 2',
    '  Extras:',
    '    --scan[=(yes|no)] [no] [hardware]',
    '        Scan button',
    '    --threshold 0..100% [inactive]',
  ].join('\n');

  it('parses hardware button options from scanimage -A', () => {
    expect(buttons.parseSaneButtons(SCANIMAGE_A)).toEqual([
      { name: 'button-1', description: 'Button 1' },
      { name: 'button-2', description: 'Button 2' },
      { name: 'scan', description: 'Scan button' },
    ]);
    expect(buttons.parseSaneButtons("All options specific to device `x':\n  Standard:\n    --mode Color|Gray [Color]\n")).toEqual([]);
  });

  const ctx = { presetIds: ['document', 'receipt'], paperlessAvailable: false };

  it('validates mappings', () => {
    const r = buttons.validateConfig({
      enabled: true,
      actions: [
        { button: 'scan', presetId: 'document', destination: 'scans' },
        { button: 'scan', presetId: 'nope', destination: 'folder', folder: '../etc' },
        { button: 'email', presetId: 'receipt', destination: 'paperless' },
      ],
    }, ctx);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([
      'button 2: "scan" is mapped twice',
      'button 2: unknown preset "nope"',
      'button 2: folder must be a simple name (letters, digits, space, . _ -)',
      expect.stringMatching(/^button 3: PAPERLESS_CONSUME_DIR is not set/),
    ]);
    expect(buttons.validateConfig({ enabled: true, actions: [] }, ctx).errors).toEqual(['map at least one button before enabling']);
  });

  it('renders a scanbd device section with one action per button', () => {
    const v = buttons.validateConfig({
      enabled: true, device: 'pixma:04A9190D',
      actions: [
        { button: 'button-1', presetId: 'document', destination: 'folder', folder: 'Inbox' },
        { button: 'scan', presetId: 'receipt', destination: 'scans' },
      ],
    }, ctx);
    expect(v.ok).toBe(true);
    const text = buttons.renderScanbdConfig(v.config, { presets: [{ id: 'document', name: 'Document' }, { id: 'receipt', name: 'Receipt' }] });
    expect(text).toContain('device printershare {');
    expect(text).toContain('filter = "^pixma:04A9190D$"');
    expect(text).toContain('action printershare_button_1 {');
    expect(text).toContain('filter = "^button-1$"');
    expect(text).toContain('desc   = "Document to Scans/Inbox"');
    expect(text).toContain('action printershare_scan {');
    expect(text).toContain(`script = "${buttons.DEFAULT_SCRIPT}"`);
    expect(text.match(/numerical-trigger/g)).toHaveLength(2);
    // balanced braces
    expect((text.match(/{/g) || []).length).toBe((text.match(/}/g) || []).length);
  });

  it('escapes regex characters in device ids and maps action names back', () => {
    expect(buttons.escapeRegex('airscan:e0:Office (MFP)')).toBe('airscan:e0:Office \\(MFP\\)');
    const config = { actions: [{ button: 'button-1' }, { button: 'scan' }] };
    expect(buttons.findAction(config, 'printershare_button_1')).toEqual({ button: 'button-1' });
    expect(buttons.findAction(config, 'scan')).toEqual({ button: 'scan' });
    expect(buttons.findAction(config, 'printershare_copy')).toBeNull();
  });

  it('creates a 0600 token and checks it in constant time', () => {
    const t = buttons.ensureToken();
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(buttons.ensureToken()).toBe(t);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(dataDir, 'scanner-button.token')).mode & 0o777).toBe(0o600);
    }
    expect(buttons.checkToken(t)).toBe(true);
    const wrong = t.slice(0, 63) + (t.endsWith('0') ? '1' : '0');
    expect(buttons.checkToken(wrong)).toBe(false);
    expect(buttons.checkToken(undefined)).toBe(false);
  });
});

describe('scan routes', () => {
  it('GET /presets returns presets and editor options; CRUD works', async () => {
    const app = makeApp();
    const list = await request(app).get('/api/v1/scans/presets');
    expect(list.status).toBe(200);
    expect(list.body.options.formats).toEqual(['pdf', 'jpg', 'png', 'tiff']);
    const created = await request(app).post('/api/v1/scans/presets').send({ name: 'Letters', ocr: true });
    expect(created.status).toBe(201);
    const bad = await request(app).put(`/api/v1/scans/presets/${created.body.preset.id}`).send({ format: 'png' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/need PDF output/);
    expect((await request(app).put('/api/v1/scans/presets/missing').send({})).status).toBe(404);
    expect((await request(app).delete(`/api/v1/scans/presets/${created.body.preset.id}`)).body).toEqual({ ok: true, reset: false });
  });

  it('POST /process validates input and queues a job', async () => {
    const app = makeApp();
    fs.writeFileSync(path.join(scansDir, 'doc.pdf'), '%PDF');
    expect((await request(app).post('/api/v1/scans/process').send({ file: 'missing.pdf', processing: { ocr: true } })).status).toBe(404);
    expect((await request(app).post('/api/v1/scans/process').send({ file: 'doc.pdf', processing: {} })).status).toBe(400);
    const orig = processing.processFile;
    processing.processFile = async () => ({ status: 'done', steps: ['ocr'], removedPages: [], warnings: [] });
    try {
      const r = await request(app).post('/api/v1/scans/process').send({ file: 'doc.pdf', processing: { ocr: true } });
      expect(r.status).toBe(202);
      await scansRouter.queue().idle();
      const jobs = await request(app).get('/api/v1/scans/jobs');
      expect(jobs.body.jobs[0]).toMatchObject({ id: r.body.job.id, file: 'doc.pdf', status: 'done', steps: ['ocr'] });
    } finally {
      processing.processFile = orig;
    }
  });

  it('POST /duplex interleaves, reports unequal counts, and hides temp files', async () => {
    const app = makeApp();
    fs.writeFileSync(path.join(scansDir, 'fronts.pdf'), '%PDF');
    fs.writeFileSync(path.join(scansDir, 'backs.pdf'), '%PDF');
    const origTools = processing.detectTools;
    const origInter = processing.interleaveDuplex;
    processing.detectTools = async () => ({ duplex: true });
    try {
      processing.interleaveDuplex = async () => { throw new processing.DuplexCountError(3, 2); };
      const bad = await request(app).post('/api/v1/scans/duplex').send({ fronts: 'fronts.pdf', backs: 'backs.pdf' });
      expect(bad.status).toBe(400);
      expect(bad.body).toMatchObject({ fronts: 3, backs: 2, error: expect.stringMatching(/3 pages but the backs scan has 2/) });

      processing.interleaveDuplex = async (_f: string, _b: string, out: string) => {
        fs.writeFileSync(out, '%PDF merged');
        return { pages: 4, order: processing.interleaveOrder(2, 2) };
      };
      const ok = await request(app).post('/api/v1/scans/duplex').send({ fronts: 'fronts.pdf', backs: 'backs.pdf', outputName: 'letter' });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ name: 'letter.pdf', pages: 4 });
      expect(fs.readFileSync(path.join(scansDir, 'letter.pdf'), 'utf8')).toBe('%PDF merged');
      expect(fs.readdirSync(scansDir).some(n => n.startsWith('.'))).toBe(false);
      expect((await request(app).post('/api/v1/scans/duplex').send({ fronts: 'fronts.pdf', backs: 'fronts.pdf' })).status).toBe(400);
      expect((await request(app).post('/api/v1/scans/duplex').send({ fronts: 'a.jpg', backs: 'b.pdf' })).status).toBe(400);
    } finally {
      processing.detectTools = origTools;
      processing.interleaveDuplex = origInter;
    }
  });

  it('GET /buttons renders the scanbd config without leaking the token; PUT validates', async () => {
    const app = makeApp();
    const r = await request(app).get('/api/v1/scans/buttons');
    expect(r.status).toBe(200);
    expect(r.body.scanbdConfig).toContain('device printershare {');
    const token = fs.readFileSync(path.join(dataDir, 'scanner-button.token'), 'utf8').trim();
    expect(JSON.stringify(r.body)).not.toContain(token);
    const bad = await request(app).put('/api/v1/scans/buttons').send({ enabled: true, actions: [{ button: 'Scan!', presetId: 'document' }] });
    expect(bad.status).toBe(400);
    const ok = await request(app).put('/api/v1/scans/buttons').send({ enabled: true, actions: [{ button: 'scan', presetId: 'receipt', destination: 'scans' }] });
    expect(ok.status).toBe(200);
    expect(ok.body.scanbdConfig).toContain('Receipt to Scans folder');
  });

  it('POST /scanner-button requires the token, an enabled mapping and a known button', async () => {
    const app = makeApp();
    const token = buttons.ensureToken();
    expect((await request(app).post('/api/v1/scanner-button').send({ button: 'scan' })).status).toBe(401);
    expect((await request(app).post('/api/v1/scanner-button').set('X-PrinterShare-Button-Token', 'x'.repeat(64)).send({ button: 'scan' })).status).toBe(401);
    expect((await request(app).post('/api/v1/scanner-button').set('X-PrinterShare-Button-Token', token).send({ button: 'scan' })).status).toBe(403);
    buttons.writeConfig({ enabled: true, device: '', actions: [{ button: 'scan', presetId: 'receipt', destination: 'scans', folder: '' }] });
    expect((await request(app).post('/api/v1/scanner-button').set('X-PrinterShare-Button-Token', token).send({ button: 'copy' })).status).toBe(404);
  });
});
