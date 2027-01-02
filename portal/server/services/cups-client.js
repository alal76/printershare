// Beta test version v1.3.0
'use strict';

/**
 * @module services/cups-client
 * @description Thin wrapper around the CUPS command-line clients (`lpstat`,
 * `lp`) used by routes/print.js to list queues and submit uploaded files.
 *
 * Security: every command is run via spawnSync with an argv array (no
 * shell), so printer names / file paths can never be interpreted as shell
 * syntax. The CUPS server is selected the usual way for the CUPS CLI
 * (CUPS_SERVER env var / client.conf).
 */

const { spawnSync } = require('node:child_process');
const { ensureAwakeForPrinterUri } = require('../lib/device-wake');

/**
 * Run a command synchronously (argv-only, no shell) and return trimmed stdout.
 * @param {string} command executable name
 * @param {string[]} args  argument vector
 * @param {number} [timeout] ms before the child is killed
 * @returns {string}
 * @throws {Error} with stderr/stdout text when the exit status is non-zero
 *                 (including timeouts, where status is null)
 */
function run(command, args, timeout = 10_000) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `${command} exited with ${result.status}`);
  }
  return result.stdout.trim();
}

/**
 * Map the tail of an `lpstat -p` line ("is idle.  enabled since …") to a
 * coarse state.
 * @param {string} detail text after "printer <name> "
 * @returns {'idle'|'busy'|'disabled'|'unknown'}
 */
function parsePrinterState(detail) {
  if (detail.startsWith('is idle')) return 'idle';
  if (detail.startsWith('is busy')) return 'busy';
  if (detail.startsWith('disabled')) return 'disabled';
  return 'unknown';
}

/**
 * Build a queue-name → device-URI map from `lpstat -v`
 * ("device for Office_Laser: usb://HP/LaserJet?serial=…").
 * @returns {Record<string, string>}
 * @throws {Error} if lpstat fails (callers decide whether that is fatal)
 */
function getUrisByPrinter() {
  const out = run('lpstat', ['-v'], 5000);
  const lines = out.split('\n');
  const map = {};
  for (const line of lines) {
    const m = /^device for (\S+):\s*(\S+)$/.exec(line.trim());
    if (!m) continue;
    map[m[1]] = m[2];
  }
  return map;
}

/**
 * List printers from CUPS.
 * @returns {Promise<Array<{ name: string, state: string, uri: string }>>}
 *          empty array if CUPS is unreachable (never rejects).
 */
async function listPrinters() {
  try {
    const printerOut = run('lpstat', ['-p'], 5000);
    const uris = getUrisByPrinter();
    const printers = [];

    for (const line of printerOut.split('\n')) {
      const m = /^printer (\S+)\s+(.+)$/.exec(line.trim());
      if (!m) continue;
      const name = m[1];
      printers.push({
        name,
        state: parsePrinterState(m[2]),
        uri: uris[name] || '',
      });
    }
    return printers;
  } catch {
    return [];
  }
}

/**
 * Print a file by calling `lp` with arg-array execution.
 *
 * @param {string} filePath     path of the (temporary) file to print
 * @param {string} printerName  CUPS queue name (passed as a single argv
 *                              element to `lp -d`, so no injection risk)
 * @param {{ copies?: string|number, color?: 'mono'|'color'|'auto' }} [opts]
 *        copies is clamped to a positive integer (default 1); 'auto' leaves
 *        the colour model to the queue default.
 * @returns {Promise<string>} CUPS job number, or a synthetic `job-<ts>` id if
 *          lp's output could not be parsed
 * @throws {Error} if `lp` exits non-zero (unknown queue, CUPS down, …)
 */
async function printFile(filePath, printerName, opts = {}) {
  // Best-effort: wake the target before submitting so the job doesn't sit
  // stuck in CUPS waiting on a sleeping USB or network printer.
  await ensureAwakeForPrinterUri(getUrisByPrinter()[printerName]);

  const copies = Number.parseInt(String(opts.copies || '1'), 10);
  const args = ['-d', printerName, '-n', Number.isInteger(copies) && copies > 0 ? String(copies) : '1'];

  if (opts.color === 'mono') args.push('-o', 'ColorModel=Gray');
  if (opts.color === 'color') args.push('-o', 'ColorModel=RGB');

  args.push(filePath);

  const out = run('lp', args, 30_000);
  // lp prints "request id is <queue>-<n> (1 file(s))"; keep just <n>.
  const m = /request id is \S+-(\d+)/i.exec(out);
  return m ? m[1] : `job-${Date.now()}`;
}

module.exports = { listPrinters, printFile };
