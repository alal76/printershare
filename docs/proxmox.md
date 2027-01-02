<!-- Beta test version v1.3.0 -->
# Proxmox LXC USB passthrough

If the host is an LXC container on Proxmox, pass USB through from the Proxmox node first:

1. On the **Proxmox node**, identify the LXC ID and USB device:
   ```bash
   pct list && lsusb
   ```
2. Stop the container, add USB passthrough flags:
   ```bash
   pct stop <CTID>
   pct set <CTID> -features nesting=1,keyctl=1
   ```
3. Edit `/etc/pve/lxc/<CTID>.conf`:
   ```ini
   lxc.cgroup2.devices.allow: c 189:* rwm
   lxc.mount.entry: /dev/bus/usb dev/bus/usb none bind,optional,create=dir
   ```
4. Start and verify:
   ```bash
   pct start <CTID>
   pct exec <CTID> -- lsusb
   ```

See also the Proxmox helper scripts in [`scripts/proxmox/`](../scripts/proxmox/).
