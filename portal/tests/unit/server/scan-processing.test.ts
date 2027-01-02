/**
 * Scan post-processing: duplex interleave order, blank-page detection on
 * generated greyscale images, the OCR pipeline with the external tools
 * mocked (success, failure → original kept, timeout), and the job queue
 * (concurrency, timeout, history).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it, expect, afterAll } from 'vitest';

const req = createRequire(import.meta.url);
const P = req('../../../server/lib/scan-processing');
const { ScanJobQueue } = req('../../../server/lib/scan-jobs');

const quietLog = { info: () => {}, warn: () => {} };

/** Binary PGM (P5) of w×h white pixels with optional dark rectangles. */
function pgm(w: number, h: number, rects: Array<[number, number, number, number]> = [], noise = 0): Buffer {
  const px = Buffer.alloc(w * h, 255);
  for (let i = 0; i < noise; i++) px[(i * 7919) % px.length] = 90;   // scattered specks
  for (const [x, y, rw, rh] of rects) {
    for (let yy = y; yy < y + rh; yy++) for (let xx = x; xx < x + rw; xx++) px[yy * w + xx] = 20;
  }
  return Buffer.concat([Buffer.from(`P5\n# generated\n${w} ${h}\n255\n`, 'latin1'), px]);
}

describe('interleaveOrder', () => {
  it('pairs front k with back n-k+1 (backs were scanned reversed)', () => {
    expect(P.interleaveOrder(3, 3)).toEqual([
      { src: 'front', page: 1 }, { src: 'back', page: 3 },
      { src: 'front', page: 2 }, { src: 'back', page: 2 },
      { src: 'front', page: 3 }, { src: 'back', page: 1 },
    ]);
  });

  it('handles a single sheet', () => {
    expect(P.interleaveOrder(1, 1)).toEqual([{ src: 'front', page: 1 }, { src: 'back', page: 1 }]);
  });

  it('rejects unequal counts with a clear message', () => {
    expect(() => P.interleaveOrder(5, 4)).toThrow(P.DuplexCountError);
    expect(() => P.interleaveOrder(5, 4)).toThrow(/fronts scan has 5 pages but the backs scan has 4/);
    expect(() => P.interleaveOrder(0, 0)).toThrow(/at least one page/);
  });

  it('builds qpdf argv without a shell', () => {
    const args = P.interleaveArgs(P.interleaveOrder(2, 2), '/s/f.pdf', '/s/b.pdf', '/s/out.pdf');
    expect(args).toEqual(['--empty', '--pages', '/s/f.pdf', '1', '/s/b.pdf', '2', '/s/f.pdf', '2', '/s/b.pdf', '1', '--', '/s/out.pdf']);
  });

  it('interleaveDuplex counts pages and refuses unequal stacks before writing', async () => {
    const calls: string[][] = [];
    const run = async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: args[1].includes('front') ? '3\n' : '2\n', stderr: '' };
    };
    await expect(P.interleaveDuplex('/s/front.pdf', '/s/back.pdf', '/s/o.pdf', { run })).rejects.toThrow(P.DuplexCountError);
    expect(calls.every(c => c[1] === '--show-npages')).toBe(true);
  });
});

describe('blank-page detection', () => {
  it('parses binary and ASCII PGM', () => {
    const img = P.parsePgm(pgm(4, 3));
    expect([img.width, img.height, img.maxval, img.pixels.length]).toEqual([4, 3, 255, 12]);
    const ascii = P.parsePgm(Buffer.from('P2\n2 2\n255\n0 255\n255 255\n'));
    expect(Array.from(ascii.pixels)).toEqual([0, 255, 255, 255]);
    expect(() => P.parsePgm(Buffer.from('P6\n1 1\n255\n'))).toThrow(/not a PGM/);
  });

  it('treats a white page with scanner speckle and edge shadow as blank', () => {
    // 400×560 ≈ A4 at 50 dpi; dark strip along the left edge (inside the margin).
    const page = pgm(400, 560, [[0, 0, 10, 560]], 40);
    const r = P.isBlankPage(page);
    expect(r.blank).toBe(true);
  });

  it('keeps a page with a single short line of text', () => {
    const page = pgm(400, 560, [[60, 80, 60, 6]]);   // one word-sized mark
    const r = P.isBlankPage(page);
    expect(r.blank).toBe(false);
    expect(r.inkPercent).toBeGreaterThan(0.05);
  });

  it('threshold is configurable', () => {
    const page = pgm(400, 560, [[60, 80, 60, 6]]);
    expect(P.isBlankPage(page, { thresholdPercent: 5 }).blank).toBe(true);
  });

  it('never removes the only page or every page', () => {
    expect(P.chooseBlankPages([true])).toMatchObject({ keep: [1], removed: [] });
    expect(P.chooseBlankPages([true, true])).toMatchObject({ keep: [1, 2], removed: [], reason: expect.stringMatching(/kept all/) });
    expect(P.chooseBlankPages([false, true, false, true])).toEqual({ keep: [1, 3], removed: [2, 4] });
  });

  it('compacts page ranges for qpdf', () => {
    expect(P.pageRanges([1, 2, 3, 5, 7, 8])).toBe('1-3,5,7-8');
  });
});

describe('processFile (tools mocked)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-proc-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const allTools = { qpdf: true, pdftoppm: true, ocrmypdf: true, languages: ['eng'], ocr: true, blank: true, duplex: true };

  /** Fake runner: writes outputs like the real tools would. */
  function fakeRun(opts: { ocrFails?: boolean, hang?: boolean, pages?: Buffer[] } = {}) {
    const calls: string[][] = [];
    const run = (cmd: string, args: string[], o: { signal?: AbortSignal } = {}) => {
      calls.push([cmd, ...args]);
      if (cmd === 'qpdf' && args[0] === '--show-npages') return Promise.resolve({ code: 0, stdout: `${opts.pages?.length ?? 1}\n`, stderr: '' });
      if (cmd === 'pdftoppm') {
        const prefix = args[args.length - 1];
        (opts.pages ?? []).forEach((b, i) => fs.writeFileSync(`${prefix}-${i + 1}.pgm`, b));
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      if (cmd === 'qpdf') {
        fs.writeFileSync(args[args.length - 1], `%PDF pages ${args[3]}`);
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      if (cmd === 'ocrmypdf') {
        if (opts.hang) {
          return new Promise((_, reject) => o.signal?.addEventListener('abort', () => reject(new P.ProcessTimeoutError('ocrmypdf'))));
        }
        if (opts.ocrFails) return Promise.resolve({ code: 2, stdout: '', stderr: 'tesseract: error\nInputFileError' });
        fs.writeFileSync(args[args.length - 1], '%PDF with text layer');
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      return Promise.resolve({ code: 127, stdout: '', stderr: 'unknown' });
    };
    return { run, calls };
  }

  it('replaces the scan with the OCR output and passes languages/clean-up flags', async () => {
    const f = path.join(dir, 'a.pdf');
    fs.writeFileSync(f, '%PDF original');
    const { run, calls } = fakeRun();
    const r = await P.processFile(f, { ocr: true, deskew: true, rotate: true, languages: 'eng+deu' }, { run, tools: allTools });
    expect(r.status).toBe('done');
    expect(r.steps).toEqual(['ocr', 'deskew', 'rotate']);
    expect(fs.readFileSync(f, 'utf8')).toBe('%PDF with text layer');
    const ocr = calls.find(c => c[0] === 'ocrmypdf')!;
    expect(ocr).toEqual(expect.arrayContaining(['-l', 'eng+deu', '--deskew', '--rotate-pages', '--skip-text']));
    expect(ocr).not.toContain('--tesseract-timeout');
    expect(fs.readdirSync(dir).filter(n => n.startsWith('.'))).toEqual([]);
  });

  it('keeps the original untouched when OCR fails', async () => {
    const f = path.join(dir, 'b.pdf');
    fs.writeFileSync(f, '%PDF original');
    const pages = [pgm(100, 140, [[20, 20, 30, 10]]), pgm(100, 140)];
    const { run } = fakeRun({ ocrFails: true, pages });
    await expect(P.processFile(f, { ocr: true, removeBlank: true }, { run, tools: allTools })).rejects.toThrow(/ocrmypdf failed \(exit 2\)/);
    expect(fs.readFileSync(f, 'utf8')).toBe('%PDF original');
  });

  it('removes blank pages with qpdf and reports them', async () => {
    const f = path.join(dir, 'c.pdf');
    fs.writeFileSync(f, '%PDF original');
    const pages = [pgm(100, 140, [[20, 20, 30, 10]]), pgm(100, 140), pgm(100, 140, [[20, 60, 40, 8]])];
    const { run, calls } = fakeRun({ pages });
    const r = await P.processFile(f, { removeBlank: true }, { run, tools: allTools });
    expect(r.removedPages).toEqual([2]);
    expect(calls.find(c => c[0] === 'qpdf' && c.includes('--pages'))).toContain('1,3');
    expect(fs.readFileSync(f, 'utf8')).toMatch(/^%PDF pages 1,3/);
  });

  it('clean-up without OCR skips recognition (--tesseract-timeout 0)', async () => {
    const f = path.join(dir, 'd.pdf');
    fs.writeFileSync(f, '%PDF original');
    const { run, calls } = fakeRun();
    await P.processFile(f, { deskew: true }, { run, tools: allTools });
    expect(calls.find(c => c[0] === 'ocrmypdf')).toEqual(expect.arrayContaining(['--tesseract-timeout', '0', '--deskew']));
  });

  it('aborting (timeout) kills the step and keeps the original', async () => {
    const f = path.join(dir, 'e.pdf');
    fs.writeFileSync(f, '%PDF original');
    const { run } = fakeRun({ hang: true });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    await expect(P.processFile(f, { ocr: true }, { run, tools: allTools, signal: ac.signal })).rejects.toThrow(/timed out/);
    expect(fs.readFileSync(f, 'utf8')).toBe('%PDF original');
  });

  it('skips images and missing tools with a warning instead of failing', async () => {
    const img = path.join(dir, 'p.jpg');
    fs.writeFileSync(img, 'jpeg');
    expect((await P.processFile(img, { ocr: true }, { run: fakeRun().run, tools: allTools })).status).toBe('skipped');
    const f = path.join(dir, 'f.pdf');
    fs.writeFileSync(f, '%PDF original');
    const r = await P.processFile(f, { ocr: true }, { run: fakeRun().run, tools: { ...allTools, ocrmypdf: false, ocr: false } });
    expect(r.status).toBe('skipped');
    expect(r.warnings.join(' ')).toMatch(/ocrmypdf/);
  });

  it('validates OCR language lists', () => {
    expect(P.ocrLanguages('eng+deu')).toBe('eng+deu');
    expect(P.ocrLanguages('eng; rm -rf /')).toBe(P.ocrLanguages(undefined));
    expect(P.ocrLanguages('chi_sim')).toBe('chi_sim');
  });

  it('detectTools reports availability from the probes', async () => {
    const run = async (cmd: string) => {
      if (cmd === 'tesseract') return { code: 0, stdout: 'List of available languages (3):\neng\nosd\ndeu\n', stderr: '' };
      if (cmd === 'ocrmypdf') throw Object.assign(new Error('spawn ocrmypdf ENOENT'), { code: 'ENOENT' });
      return { code: 0, stdout: '', stderr: '' };
    };
    const t = await P.detectTools({ run, fresh: true });
    expect(t).toMatchObject({ qpdf: true, pdftoppm: true, ocrmypdf: false, ocr: false, blank: true, duplex: true, languages: ['eng', 'deu'] });
    P.resetToolCache();
  });
});

describe('ScanJobQueue', () => {
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

  it('runs at most `concurrency` jobs at once and records results', async () => {
    let active = 0, peak = 0;
    const q = new ScanJobQueue({
      concurrency: 2, log: quietLog,
      process: async () => { active++; peak = Math.max(peak, active); await wait(15); active--; return { status: 'done', steps: ['ocr'] }; },
    });
    for (let i = 0; i < 5; i++) q.enqueue({ file: `s${i}.pdf` });
    await q.idle();
    expect(peak).toBe(2);
    expect(q.list().every((j: { status: string }) => j.status === 'done')).toBe(true);
  });

  it('times out a job, aborts the worker and marks it failed (original kept)', async () => {
    let aborted = false;
    const q = new ScanJobQueue({
      timeoutMs: 20, log: quietLog,
      process: (_job: unknown, { signal }: { signal: AbortSignal }) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }),
    });
    const job = q.enqueue({ file: 'slow.pdf' });
    await q.idle();
    const done = q.get(job.id);
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(/timed out .* original scan was kept/);
    expect(aborted).toBe(true);
  });

  it('a failing worker marks the job failed and the queue continues', async () => {
    const q = new ScanJobQueue({
      log: quietLog,
      process: async (job: { file: string }) => { if (job.file === 'bad.pdf') throw new Error('ocrmypdf failed'); return { status: 'done' }; },
    });
    const a = q.enqueue({ file: 'bad.pdf' });
    const b = q.enqueue({ file: 'good.pdf' });
    await q.idle();
    expect(q.get(a.id)).toMatchObject({ status: 'failed', error: 'ocrmypdf failed' });
    expect(q.get(b.id).status).toBe('done');
  });

  it('keeps only the last historySize finished jobs', async () => {
    const q = new ScanJobQueue({ historySize: 3, log: quietLog, process: async () => ({ status: 'done' }) });
    for (let i = 0; i < 6; i++) q.enqueue({ file: `h${i}.pdf` });
    await q.idle();
    expect(q.list().map((j: { file: string }) => j.file)).toEqual(['h5.pdf', 'h4.pdf', 'h3.pdf']);
  });
});
