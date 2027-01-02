#!/usr/bin/env bash
# ============================================================================
# vendor-drivers.sh — optional, checksum-verified install of proprietary
# scanner drivers that are not in the Debian/Ubuntu archive (brscan4,
# epsonscan2, ...). The catalogue is scripts/vendor-drivers.json; the
# device-quirks catalogue lists them under scan.vendor_packages and
# apply-device-quirks.sh prints a hint when such a device is attached.
#
# Usage:
#   vendor-drivers.sh list
#   vendor-drivers.sh install <id>                      download from the manifest URL
#   vendor-drivers.sh install <id> --file F --sha256 H  install a file you downloaded
#   vendor-drivers.sh verify  <file> <sha256>           only check a checksum
#
# Nothing is vendored in this repository. A download is installed only if its
# SHA-256 matches the manifest (or the --sha256 you pass); otherwise it is
# deleted and the script exits 3.
#
# Native / LXC installs: run as root on the PrinterShare host.
# Docker mode: the scanservjs container is rebuilt from its image, so a
#   driver installed with `docker exec` is lost on recreate. Build a derived
#   image instead (docs/scanning.md, "Vendor scanner drivers").
#
# Exit codes: 0 ok, 1 usage error, 2 missing tool / unsupported arch or
# entry, 3 checksum mismatch, 4 download or install failed.
# Side effects: downloads to a private temp dir (removed on exit) and runs
#   apt-get install on the verified .deb.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MANIFEST="${VENDOR_DRIVERS_MANIFEST:-$SCRIPT_DIR/vendor-drivers.json}"

die()  { echo "vendor-drivers: $2" >&2; exit "$1"; }
info() { echo "vendor-drivers: $*" >&2; }

need() { command -v "$1" >/dev/null 2>&1 || die 2 "$1 is required"; }

# sha256 of a file (sha256sum on Linux, shasum on macOS for `verify`).
file_sha256() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
    else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# verify <file> <expected>: exit 3 (and never install) on mismatch.
verify() {
    local file="$1" expected
    expected="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
    [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die 1 "sha256 must be 64 hex characters"
    [[ -f "$file" ]] || die 1 "no such file: $file"
    local actual
    actual="$(file_sha256 "$file")"
    if [[ "$actual" != "$expected" ]]; then
        die 3 "checksum mismatch for $(basename "$file"): expected $expected, got $actual — not installing"
    fi
    info "checksum OK ($actual)"
}

cmd_list() {
    need jq
    jq -r '.drivers | to_entries[] |
        "\(.key)\t\(.value.label)\n\tarchitectures: \((.value.downloads | keys | join(", ")) // "")\(if (.value.downloads | length) == 0 then "(manual download: " + .value.vendor_page + ")" else "" end)"' \
        "$MANIFEST"
}

cmd_install() {
    local id="${1:-}"; shift || true
    [[ "$id" =~ ^[a-z0-9][a-z0-9.+-]*$ ]] || die 1 "usage: $0 install <id> [--file F --sha256 H]"
    local file="" sha=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --file)   file="${2:-}"; shift 2 ;;
            --sha256) sha="${2:-}";  shift 2 ;;
            *) die 1 "unknown option: $1" ;;
        esac
    done
    need jq
    jq -e --arg id "$id" '.drivers[$id]' "$MANIFEST" >/dev/null || die 2 "unknown driver '$id' (see: $0 list)"
    [[ $EUID -eq 0 ]] || die 1 "run as root (installs a .deb with apt-get)"
    need apt-get

    local tmp
    tmp="$(mktemp -d)"
    # shellcheck disable=SC2064  # expand now: the trap must remove this dir
    trap "rm -rf '$tmp'" EXIT

    if [[ -n "$file" ]]; then
        [[ -n "$sha" ]] || die 1 "--file needs --sha256 (checksum from the vendor page or a trusted download)"
        [[ "$file" == *.deb ]] || die 1 "--file must be a .deb (extract vendor bundles first)"
        verify "$file" "$sha"
        cp -- "$file" "$tmp/driver.deb"
    else
        need curl; need dpkg
        local arch entry url
        arch="$(dpkg --print-architecture)"
        entry="$(jq -c --arg id "$id" --arg a "$arch" '.drivers[$id].downloads[$a] // empty' "$MANIFEST")"
        if [[ -z "$entry" ]]; then
            die 2 "no verified download for $id on $arch — fetch it from $(jq -r --arg id "$id" '.drivers[$id].vendor_page' "$MANIFEST") and use --file/--sha256"
        fi
        url="$(jq -r '.url' <<<"$entry")"
        sha="$(jq -r '.sha256' <<<"$entry")"
        [[ "$url" == https://* ]] || die 2 "manifest URL for $id is not https"
        info "downloading $url"
        curl -fsSL --proto '=https' --max-time 300 -o "$tmp/driver.deb" "$url" || die 4 "download failed"
        verify "$tmp/driver.deb" "$sha"
    fi

    info "installing $id (licence: $(jq -r --arg id "$id" '.drivers[$id].license' "$MANIFEST"))"
    apt-get install -y --no-install-recommends "$tmp/driver.deb" || die 4 "apt-get install failed"
    local note
    note="$(jq -r --arg id "$id" '.drivers[$id].post_install // empty' "$MANIFEST")"
    [[ -n "$note" ]] && info "next: $note"
    info "done — restart scanservjs (systemctl restart scanservjs) so SANE picks up the backend"
}

case "${1:-}" in
    list)    cmd_list ;;
    install) shift; cmd_install "$@" ;;
    verify)  [[ $# -eq 3 ]] || die 1 "usage: $0 verify <file> <sha256>"; verify "$2" "$3" ;;
    *)       die 1 "usage: $0 list | install <id> [--file F --sha256 H] | verify <file> <sha256>" ;;
esac
