# ESP32 as a USB print bridge

Can a cheap ESP32 board take the place of a Raspberry Pi for sharing a USB printer or scanner?
Sometimes, for printing only. This page covers which chips can do it, what works and what doesn't,
open-source firmware that exists today, and how to connect an ESP32 bridge to PrinterShare.

*Last researched: January 2027. ESP32 firmware for this changes quickly, so check each project's
current state before you rely on it.*

> **Short version:** an ESP32 can forward print data from the network to a USB printer. It **cannot**
> run CUPS, Ghostscript, printer drivers or SANE. Let PrinterShare on a Linux host do that work and
> use the ESP32 only as a network-to-USB bridge.

---

## 1. Which ESP32 chips can act as a USB host?

A print bridge needs a **USB OTG/host** controller. Most ESP32 variants only have a USB-Serial-JTAG
*device* port (for flashing and logs), and that port cannot drive a printer.

| Chip | USB host | Internal SRAM / PSRAM | Network | Price class | Use as print bridge? |
|---|---|---|---|---|---|
| ESP32 (classic) | None | 520 KB / up to 4-8 MB ext. | Wi-Fi 4, BT, Ethernet MAC | $ | No |
| ESP32-C3 | None (USB-Serial-JTAG device only) | 400 KB / none | Wi-Fi 4, BLE | $ | No |
| ESP32-C6 | None (USB-Serial-JTAG device only) | 512 KB / none | Wi-Fi 6, BLE, 802.15.4 | $ | No |
| ESP32-C5 | None (USB-Serial-JTAG device only) | 384 KB / ext. PSRAM | Dual-band Wi-Fi 6, BLE, 802.15.4 | $ | No |
| ESP32-H2 | None (USB-Serial-JTAG device only) | 320 KB / none | BLE, 802.15.4 (no Wi-Fi) | $ | No |
| ESP32-S2 | **OTG full-speed (12 Mbit/s)** | 320 KB / up to 2 MB ext. (quad) | Wi-Fi 4 only | $ | Possible, but S3 is better |
| ESP32-S3 | **OTG full-speed (12 Mbit/s)** | 512 KB / 2-16 MB (octal on N16R8 etc.) | Wi-Fi 4, BLE 5 | $ (boards ~$5-15) | **Yes, the usual choice** |
| ESP32-P4 | **OTG high-speed 480 Mbit/s + a second OTG FS** | 768 KB / 16-32 MB in-package | **No radio.** Ethernet MAC (10/100); Wi-Fi via an ESP32-C6/C5 companion | $$ (boards ~$18-35) | Promising (Ethernet, HS), little software so far |
| ESP32-S31 (new, 2026) | OTG high-speed 480 Mbit/s | 512 KB / ext. octal PSRAM | Wi-Fi 6, BLE 5.4, 802.15.4, Gigabit Ethernet MAC | $$ | Best hardware on paper; SDK and community support still thin |

Notes:
- The S2 and S3 USB host runs at **full speed only**. High-speed-only devices won't enumerate, but
  almost every printer falls back to 12 Mbit/s. That is plenty for print data, though slow for scans.
- The ESP32-H4 also has a USB OTG controller (ESPHome's `usb_host` component lists it), but it has no
  Wi-Fi or Ethernet, so it isn't useful here.
- ESP-IDF ships a USB Host Library plus CDC-ACM, MSC, HID and UVC class drivers. It has **no printer
  class driver**. Printer firmware claims interface class `0x07` itself and streams to the bulk-OUT
  endpoint (the `usb_host_lib` example is the usual starting point).

---

## 2. What is feasible?

### (a) Wi-Fi raw print bridge (JetDirect 9100 / LPD 515): works, recommended if you use an ESP32

The ESP32-S3 enumerates the printer and copies bytes from TCP port 9100 (or an LPD queue on 515)
to the printer's bulk-OUT endpoint. PrinterShare adds a queue pointing at `socket://<esp32-ip>:9100`.
CUPS on the PrinterShare host runs the filters and driver, and clients get AirPrint, IPP Everywhere
and Mopria from PrinterShare as usual.

- **Works well with** printers that accept a standard page language: PostScript or PCL lasers,
  ESC/P and ESC/POS, label printers with a CUPS driver (for example DYMO or Zebra).
- **Host-based / GDI printers** (e.g. HP LaserJet 1010/P1102, many cheap inkjets) also work if CUPS
  has a driver that produces their data stream (foo2zjs, hplip, brlaser, gutenprint). The bridge
  doesn't care what the bytes mean. Some models need firmware uploaded on power-up, which a raw
  bridge won't do unless the firmware handles it.
- **Status reporting is limited.** Reading the bulk-IN endpoint (PJL status, the IEEE 1284 Device ID)
  only works if the firmware forwards it. Most projects send one way only, so CUPS sees "job sent",
  not "out of paper". Ink and toner levels normally need SNMP, which only a few projects emulate.
- **IPP-over-USB printers** (USB interface class 7/1/4, i.e. printers that `ipp-usb` would handle)
  usually still accept raw PCL or PWG on the legacy 7/1/2 interface. Check the model's specs before
  you buy.

### (b) ESP32 as a USB/IP server: works, experimental

The ESP32 exports the raw USB device over USB/IP (TCP 3240). A Linux host attaches it with the stock
`usbip` tools, and the printer then looks locally attached: CUPS, ipp-usb, SANE and scanservjs all
work. This is the **only ESP32 route that supports scanning**.

- Several active ESPHome/ESP-IDF projects exist (see section 3). Reported throughput is about
  **400-700 KB/s** over good 2.4 GHz Wi-Fi, against about 1 MB/s theoretical for USB full speed.
- RAM is the constraint. Projects recommend S3 boards with octal PSRAM (N16R8), and some require DMA
  buffers in internal SRAM. One S3 DWC2 bulk-OUT DMA silicon bug needs a workaround in firmware.
- The S3 is limited to full-speed devices, one device at a time in most projects. USB/IP has **no
  authentication or encryption**, so keep it on a trusted LAN or VLAN.
- The P4 (high speed, Ethernet) is the better USB/IP target. `usbipdcpp_esp32` says it strongly
  recommends P4 over S3.

### (c) Standalone IPP/AirPrint on the ESP32: niche

An ESP32 can answer IPP on port 631 and advertise `_ipp._tcp` over mDNS, so phones see an AirPrint
printer with no Linux host. But there is no CUPS, no filters and no drivers: whatever the phone sends
(PDF, PWG raster or URF) must either be accepted natively by the printer or converted on the chip.
The most advanced project (WARMW00D, below) converts PWG/URF raster into PCL XL, PCL 5 or PostScript
using PSRAM queues. That covers PCL and PostScript lasers, not GDI printers or inkjets with vendor
languages. With about 512 KB of SRAM, full-page rasters at 600 dpi are only practical as streams.
Use this only if you have no always-on Linux box. With PrinterShare, (a) is simpler and supports
more printers.

### (d) Scanning: not possible standalone

SANE backends, scanservjs and AirSane need Linux and far more memory than an ESP32 has, and there is
no eSCL scanner emulation for ESP32. Your options:
1. **USB/IP** from an ESP32-S3 or P4 (option b) to a PrinterShare host, where SANE drives the
   scanner. Expect slow colour scans at full speed.
2. An all-in-one that already supports **eSCL/AirScan over the network**. PrinterShare can register
   it as a network scanner, and no ESP32 is needed.
3. A **Raspberry Pi** running PrinterShare, or `ipp-usb` for IPP-over-USB devices, next to the printer.

---

## 3. Open-source projects (verified January 2027)

Last push dates are from the GitHub API on 2027-01-02. "Maturity" is an honest estimate: nearly all
of these are single-maintainer hobby projects.

**Raw 9100 / LPD print servers (ESP32-S3)**

| Project | What it does | Last activity | Maturity |
|---|---|---|---|
| [WARMW00D/ESP32-S3-WiFi-PrintServer](https://github.com/WARMW00D/ESP32-S3-WiFi-PrintServer) | RAW 9100 + LPR 515 + IPP with on-chip PWG to PCL/PS conversion, SNMP, PJL status, web portal (Arduino) | 2026-12-29 (release v1.3.33, 2026-12-22) | Most complete; actively developed, tested on HP lasers |
| [LoveLH/ESP32-S3-USB-PrintServer](https://github.com/LoveLH/ESP32-S3-USB-PrintServer) | RAW 9100 + IPP/AirPrint passthrough + USB/IP, web UI, OTA, mDNS (Chinese docs) | 2026-12-30 (release v2.9.7) | Active; current code marked dev |
| [rohan2388/esp32-print-server](https://github.com/rohan2388/esp32-print-server) | ESP-IDF JetDirect-style bridge, tested with a Canon PIXMA | 2026-12-17 | Early |
| [hassanmahfuj/esp32-s3-print-server](https://github.com/hassanmahfuj/esp32-s3-print-server) | PlatformIO port of WARMW00D's firmware: RAW 9100 + LPR 515 | 2026-10-29 | Early |
| [NitsuaFox/thermal-bridge](https://github.com/NitsuaFox/thermal-bridge) | RAW 9100, 4 KiB bounded buffer with backpressure, setup dashboard | 2026-09-28 | Self-described experimental |
| [cosmicboy6/esp32-s3-dymo450-printserver](https://github.com/cosmicboy6/esp32-s3-dymo450-printserver) | DYMO LabelWriter 450, RAW 9100 advertised via mDNS | 2026-11-24 | Single-model |
| [cosmicboy6/esp32-s3-hp1010-printserver](https://github.com/cosmicboy6/esp32-s3-hp1010-printserver) / [codinglava/laserjet1010-esp32-s3](https://github.com/codinglava/laserjet1010-esp32-s3) | HP LaserJet 1010 raw bridges | 2026-11-24 / 2026-10-20 | Single-model |

**USB/IP servers**

| Project | What it does | Last activity | Maturity |
|---|---|---|---|
| [M-Abozaid/airusb](https://github.com/M-Abozaid/airusb) | ESPHome USB/IP server for S3 (printers, scanners, audio); 400-700 KB/s; mDNS `_usbip._tcp`; experimental AirPrint | 2026-12-22 | Most popular (~270 stars); public repo only since Dec 2026 |
| [yunsmall/usbipdcpp_esp32](https://github.com/yunsmall/usbipdcpp_esp32) | ESP-IDF USB/IP server for **S3 and P4**, hubs and multiple devices, prebuilt binaries | 2026-11-21 | Active; the base for several other projects |
| [pldrobot/ESP32S3-USBIP-Server](https://github.com/pldrobot/ESP32S3-USBIP-Server) | One device over Wi-Fi/Ethernet, web dashboard, OTA | 2026-11-22 (release v1.0.0) | Early but packaged |
| [tiehfood/esphome-usbip-printer](https://github.com/tiehfood/esphome-usbip-printer) | ESPHome USB/IP on Waveshare ESP32-S3-ETH (Ethernet), aimed at HP P1102w | 2026-02-19 | Working for its target; inactive since Feb 2026 |
| [PedroPerfecto/esphome-usbip-server](https://github.com/PedroPerfecto/esphome-usbip-server) | ESPHome external component, S2/S3 | 2026-10-18 | Early |
| [psdscsv/esp32_usb_over_ip](https://github.com/psdscsv/esp32_usb_over_ip) | Faster/stabler fork of usbipdcpp_esp32 (Chinese docs; debug probes, serial, HID) | 2026-09-24 | Not printer-focused |

**Official building blocks:** the ESP-IDF
[USB Host library](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/peripherals/usb_host.html)
(`examples/peripherals/usb/host/usb_host_lib`) and ESPHome's
[`usb_host`](https://esphome.io/components/usb_host/) component (S2/S3/S31/P4; used by `usb_uart`).
Neither includes a printer class. **Tasmota** has no USB print server feature.

---

## 4. Recommended hardware

| Board | Why | Caveats |
|---|---|---|
| **ESP32-S3-DevKitC-1 N16R8** (16 MB flash, 8 MB PSRAM) | Cheap, the reference board most projects test on | Native USB is a USB-C/micro port that does **not** supply 5 V by default. You need an OTG adapter plus external 5 V, or bridge the board's USB-OTG power pad |
| **Espressif ESP32-S3-USB-OTG** | Real USB-A host socket with a 5 V / 500 mA current-limited supply (GPIO-controlled) | More expensive; check the firmware supports its `USB_SEL`/power GPIOs |
| **Waveshare ESP32-S3-ETH** | Wired Ethernet (more reliable than 2.4 GHz for USB/IP) | Host pins/port need checking per board revision |
| **Waveshare ESP32-P4-WIFI6-POE-ETH** (P4 + C6) | USB-A **high-speed** OTG port, 100 Mbit Ethernet, optional PoE | Few print/USB-IP firmwares target P4 yet. Ships with chip rev 1.x or 3.x. Check VBUS behaviour when powered by PoE |
| LilyGO T-Dongle S3 and similar "stick" boards | Tiny | Its USB-A plug is **male** (a device connector). You'd need a female adapter and external 5 V, so it's not recommended |

Power and USB notes:
- The **printer must be self-powered** from its own mains supply. The ESP32 only powers the USB
  data side.
- The host port must provide **5 V on VBUS**. Many dev boards don't. A **powered USB hub** between
  the ESP32 and the printer fixes both power and flaky enumeration (the firmware must allow hubs).
- S2/S3 are **full-speed only**. Printers fall back fine; scanners over USB/IP will be slow.
- Prefer **Ethernet** (S3-ETH, P4) or a strong 2.4 GHz signal. Keep the watchdog on, use a static
  DHCP lease, and keep 9100/3240 off untrusted networks (no authentication).

---

## 5. Setup: ESP32 raw bridge + PrinterShare (recommended ESP32 path)

1. Flash a raw-9100 firmware from section 3 and set up Wi-Fi following its README. Note the IP address
   from the serial log or your router, and give it a **static DHCP lease**.
2. Test reachability from the PrinterShare host: `nc -vz <esp32-ip> 9100`.
3. Find a driver. Raw `socket://` queues **need a driver/PPD**. `-m everywhere` does **not** work for
   `socket://`, because driverless setup needs an IPP endpoint to query.

   ```bash
   lpinfo -m | grep -i <model>                       # native install
   docker exec ps-cups lpinfo -m | grep -i <model>   # Docker install
   ```

4. **Add the queue through the portal:** *Devices → Add printer*, URI `socket://<esp32-ip>:9100`
   (or `lpd://<esp32-ip>/queue` if the firmware provides LPD), then choose the driver in the picker.
   The same through the API:

   ```bash
   curl -b cookies.txt -X POST http://<server-ip>/api/v1/devices/printer \
        -H 'Content-Type: application/json' \
        -d '{"name":"ESP32-Printer","uri":"socket://<esp32-ip>:9100","driver":"<driver-from-lpinfo>"}'
   ```

   **Or manually with lpadmin:**

   ```bash
   # Native install
   sudo lpadmin -p ESP32-Printer -E -v socket://<esp32-ip>:9100 -m <driver-from-lpinfo-m>
   # Docker install
   docker exec ps-cups lpadmin -p ESP32-Printer -E -v socket://<esp32-ip>:9100 -m <driver-from-lpinfo-m>
   ```

   If no bundled driver matches, upload the vendor `.ppd` from the portal (it calls
   `POST /api/v1/devices/printer/:name/ppd`).
5. Print a test page from the portal (or `lp -d ESP32-Printer /etc/hosts`). Phones and laptops now
   see **ESP32-Printer** through PrinterShare's AirPrint/IPP Everywhere/Mopria advertisement, as
   described in the [README](../README.md).

### USB/IP path (printing + scanning)

Flash a USB/IP firmware (e.g. airusb or usbipdcpp_esp32), then on the PrinterShare host run:

```bash
sudo modprobe vhci-hcd && usbip list -r <esp32-ip>        # find the busid, often 1-1
sudo bash scripts/install-usbip-client.sh <esp32-ip> <busid>
```

[`scripts/install-usbip-client.sh`](../scripts/install-usbip-client.sh) installs the tools and a
systemd unit that re-attaches at boot. The printer/scanner then shows up in `lsusb` and PrinterShare
treats it as a local USB device (auto-add, ipp-usb, SANE). For a Pi next to the printer, use
[`scripts/install-usbip-server.sh`](../scripts/install-usbip-server.sh) instead.

---

## 6. Recommendation

- **The reliable choice:** a Raspberry Pi Zero 2 W next to the printer, either running PrinterShare
  itself or [`install-usbip-server.sh`](../scripts/install-usbip-server.sh). It gives you full
  print, scan and driver support.
- **Viable on ESP32:** an ESP32-S3 (N16R8) raw-9100 bridge feeding an existing PrinterShare host,
  best for PostScript/PCL lasers and label printers that have a CUPS driver.
- **No scanning on ESP32** except through experimental USB/IP to a Linux host.
- **ESP32-P4/S31** (high-speed USB, Ethernet) are promising but their firmware is still immature.
