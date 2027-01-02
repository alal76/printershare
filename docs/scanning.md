# Scanning

The **Scan** page runs scans through scanservjs and saves them to the Scans
folder. That folder is shared over Samba/NFS, and Paperless consumes it when
enabled. This page covers the extras:

- [Presets](#presets): one-tap Receipt / Document / Photo / Custom and your own
- [Post-processing](#post-processing): OCR (searchable PDF), deskew, auto-rotate, blank-page removal
- [Double-sided scanning with a single-sided feeder](#double-sided-scanning-with-a-single-sided-feeder)
- [Physical scanner button](#physical-scanner-button) (scanbd)
- [Vendor scanner drivers](#vendor-scanner-drivers) (brscan4, epsonscan2)

## Presets

Presets bundle these settings:

- resolution
- colour mode
- format (PDF, JPEG, PNG, TIFF) and quality
- paper source (flatbed or ADF)
- post-processing defaults

Tap a preset to scan straight away. This is the quickest way to scan from a
phone.

| Preset | Settings | After scanning |
|---|---|---|
| Receipt | 300 dpi, greyscale, PDF | OCR, straighten |
| Document | 300 dpi, colour, PDF | OCR, straighten, auto-rotate, remove blank pages |
| Photo | 600 dpi, colour, JPEG (high quality) | none |
| Custom | 300 dpi, colour, PDF | none (edit to taste) |

Use **Edit presets** to change a preset or add one (up to 20). Editing a
built-in preset stores your version, and **Reset to default** brings back the
original. Presets are stored on the server in
`$PORTAL_DATA_DIR/scan-presets.json`, so every device sees the same ones. OCR
and clean-up need PDF output, so the editor refuses them for image formats.

If a preset uses the ADF with PDF output, the whole stack becomes one
document.

## Post-processing

Post-processing runs on the server **after** the scan, in a background queue.
The scan request returns as soon as the scanner is done, and the
**Processing** panel shows progress.

| Option | Tool | Notes |
|---|---|---|
| Searchable PDF (OCR) | `ocrmypdf` + Tesseract | Adds an invisible text layer. Pages that already have text are skipped |
| Straighten pages | `ocrmypdf --deskew` | Works without OCR too: text recognition is then skipped (`--tesseract-timeout 0`) |
| Auto-rotate pages | `ocrmypdf --rotate-pages` | Uses Tesseract's orientation detection |
| Remove blank pages | `pdftoppm` + `qpdf` | Conservative, see below |

Safety rules:

- The scan is replaced only when **every** requested step succeeded. The
  replacement is an atomic rename inside the Scans folder.
- If OCR fails or hits the time limit, the original file stays exactly as
  scanned, and the job is listed as *Failed — the original scan was kept*.
- A missing tool is not treated as a failure. That step is skipped with a
  warning, and the option shows as "not available" in the UI
  (`GET /api/v1/scans/capabilities`).
- Post-processing applies to PDF scans. It is ignored for image scans.
- Jobs run one at a time by default (`SCAN_PROCESS_CONCURRENCY`, 1–4), each
  with a time limit (`SCAN_PROCESS_TIMEOUT_SEC`, default 600 s). On timeout the
  tool is killed.
- The queue is in memory. If the portal restarts, queued jobs are dropped;
  their scans stay unprocessed and are never damaged.

### Blank-page removal

Each page is rendered as a 50 dpi greyscale image. A page counts as blank when
less than the threshold share of its pixels is dark (grey level below 128).

- The default threshold is **0.05 %**, adjustable per preset or scan from
  0.01 % to 1 %.
- A 4 % margin at every edge is ignored, so scanner shadows and punched holes
  don't count.
- A single-page document is never changed.
- If every page looks blank, nothing is removed. The scan is more likely just
  very light.
- Removed page numbers are logged and shown in the Processing panel.

Raise the threshold if faint back-sides (show-through) are not being removed.
Lower it if nearly empty pages, such as a page with only a signature, get
dropped.

### OCR

OCR needs `ocrmypdf` and Tesseract language data on the machine that runs the
portal.

- **Native / Proxmox installs** install `ocrmypdf`, `tesseract-ocr` and
  `tesseract-ocr-eng`. Set `PRINTERSHARE_NO_OCR=1` to skip them (several
  hundred MB with dependencies). To add languages: `apt install tesseract-ocr-deu tesseract-ocr-fra`.
- **Docker**: OCR adds roughly **450 MB** to the portal image (Python,
  Ghostscript, Tesseract; measured in CI: 772 MB without, 1.22 GB with,
  uncompressed), so it is optional. Use one of these:
  - pull the published variant: `PORTAL_IMAGE=portal-ocr` in `.env`. It
    includes eng, deu, fra, spa, ita and nld.
  - or build it yourself: `PORTAL_WITH_OCR=true` and
    `PORTAL_OCR_LANGS="eng deu"` in `.env`, then
    `docker compose build portal && docker compose up -d portal`.

`SCAN_OCR_LANGUAGES` chooses which installed languages are used, `+`-separated
(default `eng`, e.g. `eng+deu`). Defaulting to the UI language is planned.
`qpdf` and `poppler-utils` are always in the portal image; they are small and
needed for duplex, blank removal and combine.

In Docker mode the portal now mounts the Scans folder **read-write**. This is
needed for post-processing, and it also fixes combine/delete, which failed on
the old read-only mount.

## Double-sided scanning with a single-sided feeder

For scanners whose ADF scans only one side:

1. Choose a PDF format and **Auto Feed (ADF)**, tick **Double-sided (feeder
   scans one side)**, then press **Start double-sided scan**.
2. **Scan fronts**: put the stack face up and scan it.
3. **Flip stack and scan backs**: turn the whole stack over without
   re-ordering it, and scan again. The backs arrive in reverse order.
4. The portal interleaves the pages (front 1, back 1, front 2, back 2, …, with
   the backs reversed) and shows the page order plus a link to open the PDF:
   - **Keep** deletes the two partial scans and runs the chosen
     post-processing on the combined PDF.
   - **Undo** deletes the combined PDF and keeps both partial scans.

If the two passes have different page counts (a skipped or double-fed sheet),
nothing is combined. The page explains what happened and offers **Scan backs
again**, which deletes the bad backs scan, or **Start over**.

API: `POST /api/v1/scans/duplex { fronts, backs }`. It returns 400 with both
page counts when they differ.

## Physical scanner button

Many scanners have buttons ("Scan", "Email", "Copy", numbered buttons) that
the SANE backend reports as read-only *sensor* options. **scanbd** polls them
and runs a script when one is pressed. PrinterShare ships that script. The
portal then scans with the preset mapped to the button and saves the result to
the chosen destination:

| Destination | Where |
|---|---|
| Scans folder | The Scans folder root, which is the Samba/NFS share. In the default Docker setup Paperless also consumes it |
| Sub-folder of Scans | `Scans/<name>`, e.g. `Scans/Inbox` |
| Paperless | `PAPERLESS_CONSUME_DIR`, only offered when set (a separate consume folder) |

### Set up

1. On the **Scan** page, open **Scanner button** and press **Check scanner
   buttons**. This runs `scanimage -d <device> -A` and lists the button
   options the device reports. If it reports none, scanbd can't see the
   buttons either. Use presets instead. Many network (eSCL) scanners report
   no buttons; USB scanners with pixma, epson2, fujitsu or genesys backends
   often do.
2. Map each button to a preset and a destination, tick **Enable scanner
   buttons** and **Save**. The page shows the generated scanbd section.
3. On the server:

   ```bash
   sudo apt install scanbd
   # Paste the generated section into the file below (or save it from the page):
   sudo nano /etc/scanbd/scanner.d/printershare.conf
   echo 'include(scanner.d/printershare.conf)' | sudo tee -a /etc/scanbd/scanbd.conf
   sudo systemctl restart scanbd
   ```

   The installers put the trigger script at
   `/usr/local/bin/printershare-button.sh` (source:
   `scripts/scanbd/printershare-button.sh`). It reads a per-install token and
   calls `POST /api/v1/scanner-button`. That endpoint accepts no session; only
   the token is checked, in constant time.
   - **Native / Proxmox**: the token is
     `/var/lib/printershare/portal-data/scanner-button.token` (created when the
     Scanner button section is first opened, mode 0600). The script finds it
     automatically. scanbd runs as root, so it can read it.
   - **Docker**: run scanbd on the host and copy the token out of the portal
     container:
     `docker exec ps-portal cat /app/data/scanner-button.token | sudo tee /etc/printershare/scanner-button.token >/dev/null && sudo chmod 600 /etc/printershare/scanner-button.token`.
     Then set `PRINTERSHARE_PORTAL_URL=http://127.0.0.1` in scanbd's
     environment, so the script goes through nginx.

### How scanbd and normal scans share the device

scanbd keeps the scanner open while it polls for button presses. It lets go
only while its action script runs, so the script waits until the scan has
finished. OCR and delivery then continue in the background.

While scanbd is running, scans started from the portal or from eSCL apps would
find the device busy. The standard fix is scanbd's **manager mode**:

1. Let `scanbm` (it ships with scanbd) take over the `saned` socket.
2. Point SANE clients at it through the `net` backend: `net` in
   `/etc/sane.d/dll.conf`, and `localhost` in `/etc/sane.d/net.conf`.

scanbd then pauses polling whenever a client connects. See the scanbd README
for your distribution. If you don't want that setup, enable the button only
while you use it.

## Vendor scanner drivers

Brother's `brscan4` and Epson's `epsonscan2` are proprietary and **not in the
Debian/Ubuntu archive**, so they are no longer in the apt package lists. apt
installs failed because of them. The SANE `epson2` backend for older Perfection
scanners ships in `libsane1`; there is no separate `libsane-epson2` package.

`scripts/vendor-drivers.sh` installs a vendor driver only after verifying its
SHA-256. Nothing is vendored in this repository: the manifest
`scripts/vendor-drivers.json` holds the vendor URL and checksum.

```bash
sudo scripts/vendor-drivers.sh list
sudo scripts/vendor-drivers.sh install brscan4        # amd64: download + verify + apt install
# No manifest download (e.g. epsonscan2): fetch it from the vendor page, then
sudo scripts/vendor-drivers.sh install epsonscan2 --file ./epsonscan2_6.7.x_amd64.deb --sha256 <checksum>
```

- A checksum mismatch aborts with exit code 3 and installs nothing. If a
  vendor republishes a file, the manifest entry must be re-verified and updated
  on purpose.
- The manifest checksums were computed from the vendor download when the entry
  was added. Epson distributes a bundle: extract it and pass the core `.deb`.
- `apply-device-quirks.sh` (Proxmox installer, USB hotplug) prints the install
  hint when a matching device is attached.
- **Docker**: the scanservjs container is rebuilt from its image, so a driver
  installed with `docker exec` is lost when the container is recreated. Build a
  derived image instead:

  ```dockerfile
  FROM ghcr.io/alal76/printershare/scanservjs:1.3.0
  COPY brscan4-0.4.11-1.amd64.deb /tmp/
  RUN echo "027b73648722ac8c8eb1a9c419d284a6562cc763feac9740a2b75a683b092972  /tmp/brscan4-0.4.11-1.amd64.deb" | sha256sum -c - \
   && apt-get update && apt-get install -y /tmp/brscan4-0.4.11-1.amd64.deb && rm -rf /var/lib/apt/lists/* /tmp/*.deb
  ```
