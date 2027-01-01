import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { readDoctorStatus, MAX_AGE_MS } = require('../../../server/lib/doctor-status.js');

const tmp = path.join(os.tmpdir(), `doctor-${process.pid}.json`);
afterEach(() => { try { fs.unlinkSync(tmp); } catch { /* none */ } });

const write = (o: object) => fs.writeFileSync(tmp, JSON.stringify(o));
const NOW = Date.parse('2027-01-01T12:00:00Z');

describe('readDoctorStatus', () => {
  it('returns null when the doctor has never run', () => {
    expect(readDoctorStatus(tmp, NOW)).toBeNull();
  });

  it('reports a switched-off printer and scanner as offline with the message', () => {
    write({
      overall: 'warn', checked_at: '2027-01-01T11:58:00Z', fixes_applied: [],
      printer: { status: 'offline', message: 'printer switched off or disconnected' },
      scanner: { status: 'offline', message: 'scanner unavailable — switched off or disconnected' },
      checks: [{ id: 'printer_usb', status: 'offline', message: 'printer switched off or disconnected' },
               { id: 'disk', status: 'ok', message: '' }],
    });
    const r = readDoctorStatus(tmp, NOW);
    expect(r.printer).toMatchObject({ status: 'offline', message: 'printer switched off or disconnected' });
    expect(r.scanner.status).toBe('offline');
    expect(r.doctor.problems.map((c: { id: string }) => c.id)).toEqual(['printer_usb']);
  });

  it('maps online/not_configured and lists applied fixes', () => {
    write({ overall: 'ok', checked_at: '2027-01-01T11:59:00Z', fixes_applied: ['pdf_pipeline'],
            printer: { status: 'online', message: 'attached' }, scanner: { status: 'not_configured', message: '' }, checks: [] });
    const r = readDoctorStatus(tmp, NOW);
    expect(r.printer.status).toBe('ok');
    expect(r.scanner.status).toBe('disabled');
    expect(r.doctor.fixes_applied).toEqual(['pdf_pipeline']);
  });

  it('marks a stale file as unknown rather than trusting old state', () => {
    write({ overall: 'ok', checked_at: new Date(NOW - MAX_AGE_MS - 1000).toISOString(),
            printer: { status: 'online' }, scanner: { status: 'online' }, checks: [] });
    const r = readDoctorStatus(tmp, NOW);
    expect(r.printer.status).toBe('unknown');
    expect(r.doctor.stale).toBe(true);
  });
});
