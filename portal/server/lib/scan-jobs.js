'use strict';

/**
 * @module lib/scan-jobs
 * @description In-memory post-processing queue for finished scans (OCR,
 * clean-up, blank-page removal, delivery to a destination). The scan request
 * only enqueues; work runs here with bounded concurrency and a per-job
 * timeout, so a slow OCR run never blocks the HTTP request or the scanner.
 *
 * Job lifecycle: queued → running → done | skipped | failed. A failed or
 * timed-out job leaves the original scan untouched (lib/scan-processing
 * replaces the file only after every step succeeded). The last
 * `historySize` jobs are kept for `GET /api/v1/scans/jobs`; nothing is
 * persisted — a portal restart forgets queued jobs (their scans stay as
 * they were).
 *
 * Environment (read by the default queue):
 *   SCAN_PROCESS_CONCURRENCY  parallel jobs, 1–4 (default 1; OCR is CPU heavy)
 *   SCAN_PROCESS_TIMEOUT_SEC  per-job limit, 30–3600 (default 600)
 */

const crypto = require('node:crypto');
const { makeLogger } = require('./logger');

/** Clamp an integer env value into [min, max], falling back to `def`. */
function envInt(name, def, min, max) {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : def;
}

class ScanJobQueue {
  /**
   * @param {object} opts
   * @param {(job: object, ctx: { signal: AbortSignal }) => Promise<object>} opts.process
   *        does the work; its resolved value is merged into the job
   *        (`status`, `steps`, `removedPages`, `warnings`, ...)
   * @param {number} [opts.concurrency=1]
   * @param {number} [opts.timeoutMs=600000]
   * @param {number} [opts.historySize=50]
   * @param {{ info: Function, warn: Function }} [opts.log]
   */
  constructor({ process, concurrency = 1, timeoutMs = 600_000, historySize = 50, log } = {}) {
    if (typeof process !== 'function') throw new TypeError('process function required');
    this.process = process;
    this.concurrency = Math.max(1, concurrency);
    this.timeoutMs = timeoutMs;
    this.historySize = historySize;
    this.log = log || makeLogger('scan-jobs');
    this.jobs = [];       // newest last
    this.running = 0;
    this.idleWaiters = [];
  }

  /**
   * Queue a job.
   * @param {{ file: string, options?: object, source?: string, destination?: object }} spec
   * @returns {object} a copy of the new job (id, status 'queued', ...)
   */
  enqueue(spec) {
    const job = {
      id: crypto.randomUUID(),
      file: spec.file,
      options: spec.options || {},
      destination: spec.destination || null,
      source: spec.source || 'ui',
      status: 'queued',
      steps: [],
      removedPages: [],
      warnings: [],
      error: null,
      queuedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
    };
    this.jobs.push(job);
    this.trim();
    setImmediate(() => this.pump());
    return { ...job };
  }

  /** @returns {object[]} copies, newest first */
  list() { return this.jobs.slice().reverse().map(j => ({ ...j })); }

  /** @returns {object|null} copy of one job */
  get(id) { const j = this.jobs.find(x => x.id === id); return j ? { ...j } : null; }

  /** Resolves when nothing is queued or running (tests, shutdown). */
  idle() {
    if (this.running === 0 && !this.jobs.some(j => j.status === 'queued')) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  /** Drop the oldest finished jobs beyond historySize (queued/running stay). */
  trim() {
    while (this.jobs.length > this.historySize) {
      const i = this.jobs.findIndex(j => j.status !== 'queued' && j.status !== 'running');
      if (i < 0) break;
      this.jobs.splice(i, 1);
    }
  }

  /** Start queued jobs while below the concurrency limit. */
  pump() {
    while (this.running < this.concurrency) {
      const job = this.jobs.find(j => j.status === 'queued');
      if (!job) break;
      this.running++;
      this.runJob(job).finally(() => {
        this.running--;
        this.trim();
        this.pump();
        if (this.running === 0 && !this.jobs.some(j => j.status === 'queued')) {
          this.idleWaiters.splice(0).forEach(r => r());
        }
      });
    }
  }

  /**
   * Run one job under the timeout. The AbortSignal is passed to the worker
   * (which kills its child processes); the timer also settles the job even
   * if the worker ignores the signal.
   */
  async runJob(job) {
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    const ac = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new Error(`timed out after ${Math.round(this.timeoutMs / 1000)} s; the original scan was kept`));
      }, this.timeoutMs);
    });
    try {
      const r = await Promise.race([this.process(job, { signal: ac.signal }), timeout]);
      Object.assign(job, {
        status: r?.status === 'skipped' ? 'skipped' : 'done',
        steps: r?.steps ?? [],
        removedPages: r?.removedPages ?? [],
        warnings: r?.warnings ?? [],
        output: r?.output ?? null,
      });
      if (job.removedPages.length) this.log.info(`${job.file}: removed blank page(s) ${job.removedPages.join(', ')}`);
      this.log.info(`${job.file}: ${job.status}${job.steps.length ? ` (${job.steps.join(', ')})` : ''}${job.warnings.length ? ` — ${job.warnings.join('; ')}` : ''}`);
    } catch (err) {
      job.status = 'failed';
      job.error = String(err?.message || err).slice(0, 300);
      this.log.warn(`${job.file}: processing failed, original kept — ${job.error}`);
    } finally {
      clearTimeout(timer);
      job.finishedAt = new Date().toISOString();
    }
  }
}

let defaultQueue = null;

/**
 * The process-wide queue used by the routes (created on first use).
 * @param {(job: object, ctx: { signal: AbortSignal }) => Promise<object>} process
 * @returns {ScanJobQueue}
 */
function getQueue(process) {
  if (!defaultQueue) {
    defaultQueue = new ScanJobQueue({
      process,
      concurrency: envInt('SCAN_PROCESS_CONCURRENCY', 1, 1, 4),
      timeoutMs: envInt('SCAN_PROCESS_TIMEOUT_SEC', 600, 30, 3600) * 1000,
    });
  }
  return defaultQueue;
}

module.exports = { ScanJobQueue, getQueue, envInt };
