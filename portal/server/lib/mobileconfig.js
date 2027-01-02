// Beta test version v1.3.0
'use strict';

/**
 * @module lib/mobileconfig
 * @description AirPrint configuration profiles (.mobileconfig) for iPhone
 * and iPad. A profile with a `com.apple.airprint` payload adds a printer to
 * iOS/iPadOS by address, which is what makes printing work where Bonjour
 * can't reach: over Tailscale, across VLANs/subnets, or on networks that
 * filter mDNS.
 *
 * The profile is unsigned, so iOS shows it as "Unverified" when installing;
 * that is expected (signing would need a certificate the user trusts).
 *
 * Pure: no I/O. Every value is validated first and then XML-escaped.
 */

const crypto = require('node:crypto');
const net = require('node:net');
const { isValidQueueName, parseHost } = require('./setup-scripts');

/**
 * Escape text for an XML element body / attribute. Control characters are
 * rejected outright (no value in a profile legitimately contains them).
 * @param {unknown} value
 * @returns {string}
 * @throws {Error} on control characters
 */
function xmlEscape(value) {
  const s = String(value);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('control characters are not allowed');
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * Deterministic RFC 4122-shaped (version 5 style) UUID from a seed, so
 * re-downloading a profile for the same printer replaces it on the device
 * instead of installing a duplicate.
 * @param {string} seed
 * @returns {string} upper-case UUID
 */
function stableUuid(seed) {
  const b = crypto.createHash('sha1').update(`printershare:${seed}`).digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50; // version 5
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const h = b.toString('hex').toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Reverse-DNS identifier component: letters, digits, '-' only. */
function idPart(s) {
  return String(s).replace(/[^A-Za-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'printer';
}

/**
 * Build an unsigned AirPrint configuration profile for one CUPS queue.
 *
 * @param {object} o
 * @param {string} o.queue        CUPS queue name (validated)
 * @param {string} o.host         host name or IP clients connect to (no brackets needed for IPv6)
 * @param {number} [o.port=631]   IPP port
 * @param {boolean} [o.forceTls=false] ForceTLS (true when the printer must be reached over IPPS)
 * @param {string} [o.displayName] human name shown in the profile (defaults to the queue)
 * @param {'lan'|'tailscale'} [o.variant='lan'] included in names/identifiers so both variants can coexist
 * @returns {string} XML property list
 * @throws {Error} on an invalid queue, host, port, display name or variant
 */
function generateAirPrintProfile({ queue, host, port = 631, forceTls = false, displayName, variant = 'lan' }) {
  if (!isValidQueueName(queue)) throw new Error('invalid queue name');
  const bare = String(host || '').replace(/^\[(.*)\]$/, '$1');
  const parsed = net.isIPv6(bare) ? { hostname: bare, port: null } : parseHost(bare);
  if (!parsed || parsed.port !== null) throw new Error('invalid host');
  const p = Number(port);
  if (!(Number.isInteger(p) && p >= 1 && p <= 65535)) throw new Error('invalid port');
  if (variant !== 'lan' && variant !== 'tailscale') throw new Error('invalid variant');
  const name = String(displayName || queue).trim().slice(0, 100) || queue;
  const where = variant === 'tailscale' ? ' (Tailscale)' : '';

  const seed = `${variant}|${bare}|${p}|${queue}`;
  const profileUuid = stableUuid(`profile|${seed}`);
  const payloadUuid = stableUuid(`payload|${seed}`);
  const baseId = `local.printershare.airprint.${variant}.${idPart(queue)}`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>AirPrint</key>
      <array>
        <dict>
          <key>ForceTLS</key>
          <${forceTls ? 'true' : 'false'}/>
          <key>IPAddress</key>
          <string>${xmlEscape(bare)}</string>
          <key>Port</key>
          <integer>${p}</integer>
          <key>ResourcePath</key>
          <string>${xmlEscape(`printers/${queue}`)}</string>
        </dict>
      </array>
      <key>PayloadDisplayName</key>
      <string>${xmlEscape(`AirPrint: ${name}${where}`)}</string>
      <key>PayloadIdentifier</key>
      <string>${xmlEscape(`${baseId}.payload`)}</string>
      <key>PayloadType</key>
      <string>com.apple.airprint</string>
      <key>PayloadUUID</key>
      <string>${payloadUuid}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>${xmlEscape(`Adds the printer "${name}" shared by PrinterShare at ${bare}${where}.`)}</string>
  <key>PayloadDisplayName</key>
  <string>${xmlEscape(`PrinterShare: ${name}${where}`)}</string>
  <key>PayloadIdentifier</key>
  <string>${xmlEscape(baseId)}</string>
  <key>PayloadOrganization</key>
  <string>PrinterShare</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${profileUuid}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}

module.exports = { xmlEscape, stableUuid, generateAirPrintProfile };
