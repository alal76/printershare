// Beta test version v1.3.0
'use strict';

/**
 * @module lib/setup-scripts
 * @description Pure helpers for the "Drivers & setup" feature: strict input
 * validation (CUPS queue names, hosts, driver file names) and generation of
 * per-OS client installers (POSIX sh for macOS/Linux, PowerShell + a .bat
 * wrapper for Windows).
 *
 * Nothing in here touches the network, the filesystem or child processes, so
 * every escaping rule can be unit-tested in isolation. Every value that ends
 * up inside a generated script is (1) validated against a conservative
 * allow-list first and (2) still quoted with the target language's literal
 * (non-interpolating) quoting, so a validation bug alone is not enough to
 * inject code.
 */

const path = require('node:path');

/**
 * CUPS queue names: CUPS itself allows any printable character except
 * space, '/', '\\', '#', and quotes. We accept a conservative subset and
 * require an alphanumeric first character, which also rules out '.' and
 * '..' when the name is used as a directory component under DRIVERS_DIR.
 */
const SAFE_QUEUE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/;

/** DNS name / IPv4 literal (no port). Labels may not start or end with '-'. */
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;
/** Bracketed IPv6 literal (optionally with a zone-free address). */
const IPV6_RE = /^\[[0-9A-Fa-f:.]{2,45}\]$/;

/** Operating systems we hand out driver folders/instructions for. */
const DRIVER_OSES = ['windows', 'macos', 'linux', 'ios', 'android'];

/** Driver file names an admin may drop into DRIVERS_DIR/<queue>/<os>/. */
const SAFE_DRIVER_FILE = /^[A-Za-z0-9][A-Za-z0-9._ ()+-]{0,199}$/;

/** Windows driver names tried by the generated PowerShell script, in order. */
const WINDOWS_DRIVERS = {
  ipp:        'Microsoft IPP Class Driver',
  postscript: 'Microsoft PS Class Driver',
};

/** @param {unknown} name @returns {boolean} true if a safe CUPS queue name (SAFE_QUEUE) */
function isValidQueueName(name) {
  return typeof name === 'string' && SAFE_QUEUE.test(name);
}

/** @param {unknown} os @returns {boolean} true if one of DRIVER_OSES */
function isValidDriverOs(os) {
  return typeof os === 'string' && DRIVER_OSES.includes(os);
}

/** @param {unknown} file @returns {boolean} true if a safe driver file name (no '..') */
function isValidDriverFile(file) {
  return typeof file === 'string' && SAFE_DRIVER_FILE.test(file) && !file.includes('..');
}

/**
 * Parse and validate a Host header value (or a configured host override).
 * Returns the hostname (IPv6 kept in brackets) and optional port, or null
 * for anything that isn't a plain hostname / IPv4 / [IPv6] with an optional
 * numeric port. Never throws.
 *
 * @param {unknown} raw
 * @returns {{ hostname: string, port: number | null } | null}
 */
function parseHost(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 300) return null;

  let hostname;
  let portStr = null;
  if (value.startsWith('[')) {
    const m = /^(\[[^\]]*\])(?::(\d{1,5}))?$/.exec(value);
    if (!m) return null;
    hostname = m[1];
    portStr = m[2] ?? null;
    if (!IPV6_RE.test(hostname)) return null;
  } else {
    const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(value);
    if (!m) return null;
    hostname = m[1];
    portStr = m[2] ?? null;
    if (!HOSTNAME_RE.test(hostname)) return null;
    hostname = hostname.replace(/\.$/, '');
  }

  let port = null;
  if (portStr !== null) {
    port = Number.parseInt(portStr, 10);
    if (!(port >= 1 && port <= 65535)) return null;
  }
  return { hostname, port };
}

/**
 * Quote a string as a single POSIX-shell word. Single quotes make the
 * content fully literal; an embedded single quote is closed, escaped and
 * reopened. NUL and other control characters are rejected outright because
 * they have no business in a hostname/queue/URL.
 *
 * @param {string} value
 * @returns {string}
 */
function shQuote(value) {
  const s = String(value);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('control characters are not allowed');
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Quote a string as a PowerShell verbatim (single-quoted) string literal.
 * PowerShell treats the typographic quotes U+2018..U+201B as single quotes
 * too, so each of them is doubled as well; `$` and backticks are literal
 * inside single quotes.
 *
 * @param {string} value
 * @returns {string}
 */
function psQuote(value) {
  const s = String(value);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('control characters are not allowed');
  return `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q)}'`;
}

/**
 * cmd.exe has no reliable general-purpose escaping, so values embedded in
 * the .bat wrapper are restricted to a URL-safe allow-list instead (and
 * `%` is doubled so it can't expand a variable).
 *
 * @param {string} value
 * @returns {string}
 */
function batSafe(value) {
  const s = String(value);
  if (!/^[A-Za-z0-9._~:/[\]@%-]*$/.test(s)) throw new Error('value is not safe for a .bat file');
  return s.replace(/%/g, '%%');
}

/**
 * Build all the URLs a client needs for one queue.
 *
 * `via` ('tailscale') is appended as a query string to the portal download
 * URLs so the downloaded installers/profiles are built for the same host.
 *
 * @param {{ hostname: string, cupsPort: number, queue: string, portalBase: string, via?: 'lan'|'tailscale' }} opts
 * @returns {{ ipp: string, http: string, ppd: string, installSh: string,
 *            installPs1: string, installBat: string, ppdDownload: string,
 *            mobileconfig: string }}
 *          direct CUPS URLs (ipp/http/ppd) plus portal download URLs
 * @throws {Error} on an invalid queue, host or port
 */
function buildPrinterUrls({ hostname, cupsPort, queue, portalBase, via = 'lan' }) {
  if (!isValidQueueName(queue)) throw new Error('invalid queue name');
  if (!parseHost(hostname)) throw new Error('invalid host');
  const port = Number(cupsPort);
  if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new Error('invalid CUPS port');
  const base = `${hostname}:${port}/printers/${queue}`;
  const api  = `${portalBase}/api/v1/setup/printers/${queue}`;
  const q    = via === 'tailscale' ? '?via=tailscale' : '';
  return {
    ipp:        `ipp://${base}`,
    http:       `http://${base}`,
    ppd:        `http://${base}.ppd`,
    installSh:  `${api}/install.sh${q}`,
    installPs1: `${api}/install.ps1${q}`,
    installBat: `${api}/install.bat${q}`,
    ppdDownload:`${api}/ppd`,
    mobileconfig: `${api}/airprint.mobileconfig${q}`,
  };
}

/**
 * Build the portal base URL the generated scripts point back to. Does not
 * validate by itself — `host` must already come from parseHost(); any
 * `proto` other than "https" becomes "http".
 * @param {string} proto
 * @param {{ hostname: string, port: number | null }} host
 * @returns {string} e.g. `http://printershare.local:8080`
 */
function buildPortalBase(proto, host) {
  const scheme = proto === 'https' ? 'https' : 'http';
  return `${scheme}://${host.hostname}${host.port ? `:${host.port}` : ''}`;
}

/**
 * Generate a POSIX sh installer for macOS and Linux that adds the shared
 * queue to the local CUPS.
 *
 * Strategy (mode "auto"):
 *   1. `lpadmin -m everywhere` — driverless IPP Everywhere. The client sends
 *      PDF/raster and PrinterShare's own queue converts for the device.
 *   2. Generic PostScript PPD — works with every CUPS queue that has a
 *      driver on the server, because the server converts PostScript.
 * Mode "ppd" installs the PPD served by PrinterShare's CUPS instead. Only
 * use it when the client has the same vendor filters installed (the PPD
 * references the server-side filter programs).
 *
 * @param {{ queue: string, displayName?: string, urls: ReturnType<typeof buildPrinterUrls> }} opts
 * @returns {string}
 */
function generateShInstaller({ queue, displayName, urls }) {
  if (!isValidQueueName(queue)) throw new Error('invalid queue name');
  const localName = isValidQueueName(displayName) ? displayName : queue;
  return `#!/bin/sh
# PrinterShare client installer for macOS and Linux (generated).
# Adds the shared printer "${localName}" to this computer's CUPS.
#
# Usage:  sh install.sh [auto|everywhere|generic|ppd]
#   auto        driverless IPP Everywhere, falling back to generic PostScript (default)
#   everywhere  driverless IPP Everywhere only
#   generic     generic PostScript driver (the server converts for the printer)
#   ppd         the PPD served by PrinterShare (needs the same vendor filters locally)
set -eu

QUEUE=${shQuote(localName)}
IPP_URI=${shQuote(urls.ipp)}
PPD_URL=${shQuote(urls.ppd)}
MODE="\${1:-auto}"

say() { printf '==> %s\\n' "$*"; }
die() { printf 'ERROR: %s\\n' "$*" >&2; exit 1; }

case "$MODE" in auto|everywhere|generic|ppd) ;; *) die "unknown mode: $MODE" ;; esac

command -v lpadmin >/dev/null 2>&1 || die "CUPS (lpadmin) not found. Linux: install the 'cups' package; macOS ships it."

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || die "run this script as root"
  SUDO="sudo"
fi

add_everywhere() {
  say "Adding $QUEUE via driverless IPP Everywhere ($IPP_URI)"
  $SUDO lpadmin -p "$QUEUE" -E -v "$IPP_URI" -m everywhere
}

generic_ppd() {
  for f in \\
    /System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/PrintCore.framework/Versions/A/Resources/Generic.ppd \\
    /usr/share/ppd/cupsfilters/Generic-PDF_Printer-PDF.ppd \\
    /usr/share/cups/model/Generic-PDF_Printer-PDF.ppd; do
    [ -r "$f" ] && { echo "$f"; return 0; }
  done
  return 1
}

add_generic() {
  if ppd=$(generic_ppd); then
    say "Adding $QUEUE with generic driver $ppd"
    $SUDO lpadmin -p "$QUEUE" -E -v "$IPP_URI" -P "$ppd"
  else
    say "Adding $QUEUE with the CUPS generic PostScript model"
    $SUDO lpadmin -p "$QUEUE" -E -v "$IPP_URI" -m drv:///sample.drv/generic.ppd
  fi
}

add_ppd() {
  tmp=$(mktemp "\${TMPDIR:-/tmp}/printershare-ppd.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  say "Downloading PPD from $PPD_URL"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$PPD_URL" -o "$tmp" || die "could not download the PPD"
  else
    wget -qO "$tmp" "$PPD_URL" || die "could not download the PPD"
  fi
  head -c 11 "$tmp" | grep -q '^\\*PPD-Adobe' || die "downloaded file is not a PPD"
  $SUDO lpadmin -p "$QUEUE" -E -v "$IPP_URI" -P "$tmp"
}

case "$MODE" in
  everywhere) add_everywhere ;;
  generic)    add_generic ;;
  ppd)        add_ppd ;;
  auto)       add_everywhere || { say "IPP Everywhere failed - trying generic PostScript"; add_generic; } ;;
esac

$SUDO cupsenable "$QUEUE" 2>/dev/null || true
$SUDO cupsaccept "$QUEUE" 2>/dev/null || true
say "Done. Printer '$QUEUE' is installed. Make it the default with: lpoptions -d $QUEUE"
`;
}

/**
 * Generate a PowerShell installer for Windows 10/11.
 *
 * Fallback chain for -Driver Auto (see docs/drivers-and-setup.md):
 *   1. Add-Printer -IppURL  — Windows 11 22H2+ directed IPP discovery; the OS
 *      picks the inbox "Microsoft IPP Class Driver". Works even with Windows
 *      protected print mode enabled.
 *   2. Internet (http) port + "Microsoft IPP Class Driver" if that driver is
 *      in the driver store (it is often missing from the Add Printer list).
 *   3. Internet (http) port + "Microsoft PS Class Driver" — generic
 *      PostScript; PrinterShare's CUPS queue converts PostScript for the
 *      printer. This is the long-standing known-good path for CUPS queues.
 * -Driver IPP forces 1-2, -Driver PostScript forces 3.
 *
 * @param {{ queue: string, displayName?: string, urls: ReturnType<typeof buildPrinterUrls> }} opts
 * @returns {string}
 */
function generatePs1Installer({ queue, displayName, urls }) {
  if (!isValidQueueName(queue)) throw new Error('invalid queue name');
  const localName = isValidQueueName(displayName) ? displayName : queue;
  const lines = [
    '# PrinterShare client installer for Windows 10/11 (generated).',
    `# Adds the shared printer "${localName}" using the inbox Microsoft class drivers.`,
    '# Usage: powershell -ExecutionPolicy Bypass -File install.ps1 [-Driver Auto|IPP|PostScript] [-Name <name>]',
    '[CmdletBinding()]',
    'param(',
    "  [ValidateSet('Auto', 'IPP', 'PostScript')]",
    "  [string]$Driver = 'Auto',",
    `  [string]$Name = ${psQuote(localName)}`,
    ')',
    '',
    "$ErrorActionPreference = 'Stop'",
    `$HttpUrl = ${psQuote(urls.http)}`,
    `$IppDriver = ${psQuote(WINDOWS_DRIVERS.ipp)}`,
    `$PsDriver = ${psQuote(WINDOWS_DRIVERS.postscript)}`,
    '',
    '# Re-launch elevated: adding a local printer needs administrator rights.',
    '$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())',
    'if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {',
    "  Write-Host 'Requesting administrator rights...'",
    "  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('\"{0}\"' -f $PSCommandPath), '-Driver', $Driver, '-Name', ('\"{0}\"' -f ($Name -replace '\"', '')))",
    '  Start-Process -FilePath powershell.exe -Verb RunAs -ArgumentList $argList -Wait',
    '  exit',
    '}',
    '',
    'function Install-ClassDriver([string]$DriverName) {',
    '  if (Get-PrinterDriver -Name $DriverName -ErrorAction SilentlyContinue) { return $true }',
    '  try { Add-PrinterDriver -Name $DriverName -ErrorAction Stop; return $true }',
    '  catch { Write-Warning ("Driver not available: {0} ({1})" -f $DriverName, $_.Exception.Message); return $false }',
    '}',
    '',
    'function Enable-InternetPrinting {',
    '  # http:// printer ports need the "Internet Printing Client" feature.',
    '  try {',
    "    $f = Get-WindowsOptionalFeature -Online -FeatureName 'Printing-Foundation-InternetPrinting-Client' -ErrorAction Stop",
    "    if ($f.State -ne 'Enabled') {",
    "      Write-Host 'Enabling the Internet Printing Client feature...'",
    "      Enable-WindowsOptionalFeature -Online -FeatureName 'Printing-Foundation-InternetPrinting-Client' -All -NoRestart | Out-Null",
    '    }',
    '  } catch { Write-Verbose $_.Exception.Message }',
    '}',
    '',
    'function Add-HttpPrinter([string]$DriverName) {',
    '  Enable-InternetPrinting',
    '  Add-Printer -Name $Name -DriverName $DriverName -PortName $HttpUrl -ErrorAction Stop',
    '}',
    '',
    'if (Get-Printer -Name $Name -ErrorAction SilentlyContinue) {',
    '  Write-Host ("Printer {0} already exists - replacing it." -f $Name)',
    '  Remove-Printer -Name $Name',
    '}',
    '',
    "$how = $null",
    "if ($Driver -ne 'PostScript' -and (Get-Command Add-Printer).Parameters.ContainsKey('IppURL')) {",
    '  try {',
    '    $before = @(Get-Printer | ForEach-Object { $_.Name })',
    '    Add-Printer -IppURL $HttpUrl -ErrorAction Stop',
    '    $new = Get-Printer | Where-Object { $before -notcontains $_.Name } | Select-Object -First 1',
    '    if ($new -and $new.Name -ne $Name) { Rename-Printer -Name $new.Name -NewName $Name }',
    "    $how = 'IPP directed discovery (Microsoft IPP Class Driver)'",
    '  } catch { Write-Warning ("IPP directed discovery failed: {0}" -f $_.Exception.Message) }',
    '}',
    "if (-not $how -and $Driver -ne 'PostScript' -and (Install-ClassDriver $IppDriver)) {",
    '  try { Add-HttpPrinter $IppDriver; $how = $IppDriver }',
    '  catch { Write-Warning ("{0} failed: {1}" -f $IppDriver, $_.Exception.Message) }',
    '}',
    "if (-not $how -and $Driver -ne 'IPP' -and (Install-ClassDriver $PsDriver)) {",
    '  try { Add-HttpPrinter $PsDriver; $how = ("{0} (generic PostScript)" -f $PsDriver) }',
    '  catch { Write-Warning ("{0} failed: {1}" -f $PsDriver, $_.Exception.Message) }',
    '}',
    '',
    'if (-not $how) {',
    "  Write-Host ''",
    "  Write-Host 'Could not add the printer automatically. Add it by hand:' -ForegroundColor Yellow",
    "  Write-Host '  Settings > Bluetooth & devices > Printers & scanners > Add device >'",
    "  Write-Host '  \"The printer that I want isn''t listed\" > \"Select a shared printer by name\":'",
    '  Write-Host ("  {0}" -f $HttpUrl)',
    '  Write-Host ("  then pick the driver: {0}" -f $PsDriver)',
    "  Write-Host 'Tip: if the URL uses a .local name and fails with 0x00002ef3, use the server IP address instead.'",
    '  exit 1',
    '}',
    'Write-Host ("Printer {0} added via {1}." -f $Name, $how) -ForegroundColor Green',
    "Write-Host 'If pages come out blank or garbled, re-run with: -Driver PostScript'",
    '',
  ];
  return lines.join('\r\n');
}

/**
 * Tiny .bat wrapper: runs install.ps1 from the same folder with
 * ExecutionPolicy Bypass, or downloads it from the portal first.
 *
 * @param {{ queue: string, urls: ReturnType<typeof buildPrinterUrls> }} opts
 * @returns {string}
 */
function generateBatWrapper({ queue, urls }) {
  if (!isValidQueueName(queue)) throw new Error('invalid queue name');
  const ps1Name = batSafe(`printershare-${queue}.ps1`);
  const url = batSafe(urls.installPs1);
  return [
    '@echo off',
    'rem PrinterShare client installer for Windows 10/11 (generated).',
    'rem Runs the PowerShell installer with ExecutionPolicy Bypass for this one run only.',
    'setlocal',
    `set "PS1=%~dp0${ps1Name}"`,
    'if not exist "%PS1%" (',
    `  set "PS1=%TEMP%\\${ps1Name}"`,
    `  powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -UseBasicParsing -Uri '${url}' -OutFile $env:PS1"`,
    ')',
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" %*',
    'pause',
    '',
  ].join('\r\n');
}

/**
 * Resolve a file inside DRIVERS_DIR/<queue>/<os>/ without allowing the
 * result to escape the base directory (checked on the lexical path here;
 * the route re-checks the real path after resolving symlinks).
 *
 * @param {string} baseDir
 * @param {string} queue
 * @param {string} os
 * @param {string} [file]
 * @returns {string | null}
 */
function driverPath(baseDir, queue, os, file) {
  if (!isValidQueueName(queue) || !isValidDriverOs(os)) return null;
  if (file !== undefined && !isValidDriverFile(file)) return null;
  const base = path.resolve(baseDir);
  const target = path.resolve(base, queue, os, ...(file === undefined ? [] : [file]));
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

/**
 * Guess the visitor's OS from a User-Agent string (used only to pre-select
 * a tab; never for anything security-relevant).
 * @param {string} ua
 * ChromeOS ("CrOS") is checked before Android/Linux: its UA also contains
 * "Linux" (and Android app WebViews on ChromeOS contain both). iPadOS 13+
 * reports "Macintosh"; the client refines that with maxTouchPoints.
 * @returns {'windows'|'macos'|'linux'|'ios'|'android'|'chromeos'|'unknown'}
 */
function detectOs(ua) {
  const s = String(ua || '');
  if (/iPhone|iPad|iPod/i.test(s)) return 'ios';
  if (/CrOS/.test(s)) return 'chromeos';
  if (/Android/i.test(s)) return 'android';
  if (/Windows/i.test(s)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(s)) return 'macos';
  if (/Linux|X11|FreeBSD|OpenBSD/i.test(s)) return 'linux';
  return 'unknown';
}

module.exports = {
  SAFE_QUEUE,
  DRIVER_OSES,
  WINDOWS_DRIVERS,
  isValidQueueName,
  isValidDriverOs,
  isValidDriverFile,
  parseHost,
  shQuote,
  psQuote,
  batSafe,
  buildPrinterUrls,
  buildPortalBase,
  generateShInstaller,
  generatePs1Installer,
  generateBatWrapper,
  driverPath,
  detectOs,
};
