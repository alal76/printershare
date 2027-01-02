# Beta test version v1.3.0
# ============================================================================
# ipp-usb/Dockerfile — OpenPrinting ipp-usb daemon (legacy Docker mode).
#
# ipp-usb turns an "IPP-over-USB" (USB class 7/1/4) printer or MFP into a
# normal network IPP/eSCL endpoint on localhost, so CUPS can use it
# driverlessly (IPP Everywhere) and scanners can be reached via eSCL/AirScan.
# Devices without IPP-over-USB support are ignored by it and are driven by
# the CUPS usb backend / SANE instead.
#
# Runtime expectations (docker-compose.yml): privileged, network_mode host
# (endpoints bind to localhost and are announced via the host's avahi over
# the bind-mounted /var/run/dbus), /dev/bus/usb bind-mounted, the
# ipp-usb-state volume at /var/ipp-usb, and ipp-usb/ipp-usb.conf mounted
# read-only at /etc/ipp-usb/ipp-usb.conf.
# 24.04 is used (newer than the CUPS image) for a recent ipp-usb release.
# ============================================================================
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ipp-usb \
      avahi-daemon \
      ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# State directory mounted via volume in compose
RUN mkdir -p /var/ipp-usb

# First port of the 60000-60010 range from ipp-usb.conf; each attached
# IPP-over-USB device gets the next free port (documentation only — with
# host networking EXPOSE has no effect).
EXPOSE 60000

# Run in foreground; ipp-usb manages its own discovery loop
CMD ["/usr/sbin/ipp-usb"]
