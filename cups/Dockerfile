# Beta test version v1.3.0
# ============================================================================
# cups/Dockerfile — CUPS print server image (legacy Docker deployment mode).
#
# The primary target today is the native/LXC install (scripts/install-native.sh,
# scripts/proxmox/install.sh); this image is kept for the Docker mode. It runs
# cupsd + avahi in one container so shared queues are announced via DNS-SD
# (AirPrint for iOS/macOS, IPP Everywhere/Mopria for Android/Windows).
#
# Runtime expectations (provided by docker-compose.yml, not this image):
#   - USB access: /dev/bus/usb bind-mounted plus device_cgroup_rules
#     'c 189:* rmw' so the CUPS usb backend can talk to the printer
#   - network_mode: host so avahi's mDNS announcements reach the LAN
#   - cap_add NET_ADMIN + SYS_ADMIN
#   - volumes cups-config:/etc/cups and cups-ppd:/usr/share/cups/model so
#     queues and PPDs survive rebuilds
#   - CUPSADMIN / CUPSPASSWORD env for the web-admin user (see entrypoint.sh)
#   - build arg EXTRA_PACKAGES (from CUPS_EXTRA_PACKAGES) for extra drivers
# ============================================================================
FROM ubuntu:26.04

LABEL description="CUPS print server with AirPrint/Mopria (IPP Everywhere) for USB printer LAN sharing"

ENV DEBIAN_FRONTEND=noninteractive

# Optional extra packages injected by the wizard (e.g. printer-driver-escpr)
ARG EXTRA_PACKAGES=""

# Print stack + drivers in one layer (apt lists removed to keep it small):
#   cups, cups-bsd (lpr/lpq), cups-filters (PDF pipeline, driverless),
#   printer-driver-cups-pdf (virtual PDF printer; the package was named
#   cups-pdf before Ubuntu 26.04), cups-ipp-utils (ippfind/ipptool),
#   foomatic + gutenprint + hplip (classic PPD drivers for many models),
#   avahi/dbus/libnss-mdns (DNS-SD announcing and .local resolution),
#   curl (HEALTHCHECK and the entrypoint's readiness probe).
RUN apt-get update && apt-get install -y --no-install-recommends \
    cups cups-bsd cups-filters printer-driver-cups-pdf cups-ipp-utils \
    foomatic-db-compressed-ppds foomatic-db-engine \
    printer-driver-gutenprint hplip \
    avahi-daemon avahi-utils dbus libnss-mdns iproute2 \
    ca-certificates curl wget \
    && if [ -n "$EXTRA_PACKAGES" ]; then \
         apt-get install -y --no-install-recommends $EXTRA_PACKAGES; \
       fi \
    && rm -rf /var/lib/apt/lists/*

# Project cupsd.conf (listen on all interfaces, sharing + web admin on).
COPY cupsd.conf /etc/cups/cupsd.conf
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# 631/tcp: IPP printing + CUPS web UI (/admin is password-protected).
EXPOSE 631

# Healthy once cupsd answers HTTP on 631.
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD curl -sf http://localhost:631/ || exit 1

# entrypoint.sh starts dbus → avahi → cupsd and keeps cupsd as the main
# process (see that file).
CMD ["/entrypoint.sh"]
