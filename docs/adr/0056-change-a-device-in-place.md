# 56. Change a device in place: one editor for packed device values

Date: 2026-12-15. Status: accepted. Ships in 0.3.8 (every VM tool).

## Context

Up to 0.3.7 a VM's disks, network cards and other devices could be added and removed, but not changed. Proxmox keeps each one as a packed value in the VM's config: `scsi1: local-lvm:vm-100-disk-1,cache=writeback,discard=on,size=32G`, `net0: virtio=BC:24:11:..,bridge=vmbr0,tag=5`. Changing one option means writing the whole value back.

Proxmox's schema (ADR 0055) describes every part of these values. Some parts BossMox can't check (the volume name, its size, a urlencoded serial), and some are written by Proxmox itself (the size after a grow). A screen that rebuilds the value from the form would drop or rewrite those.

Some settings the published schema only names by format (`pve-qm-rng`, `pve-vm-cpu-conf` and four more). Their parts are defined on the node, and `dev/pve-schema/dump-formats.pl` prints them, so the pinned schema now carries them as ordinary packed fields.

## Decision

- **Change parts, keep the rest.** One function takes a slot's current value, the parts a screen may change, and the changes. Each change is checked against that part's schema entry. Every other part, including the ones BossMox can't check, is kept exactly as it was, in its place. An emptied part is removed (only if Proxmox allows it to be missing). The result is compared with what Proxmox has now, so a stale screen can't overwrite a newer change: the browser sends the value it showed, and a different value on the VM refuses the save.
- **Each screen names its own parts** (an allow-list per kind of slot), so a disk screen can't set a disk's volume or size, and a card screen can't move it to a bridge that isn't on the node.
- **Which bus a part exists on is the schema's call.** `ssd` isn't a part of `virtio[n]`, so it can't be set there.
- **Detach, attach and change bus** are separate actions with their own confirms, because they move a volume between slots.

## Consequences

- Disks, network cards, the display, the CPU's flags and the other devices share one tested path.
- Proxmox options added to these values later can be offered by adding a name to a screen's list.
- Parts outside a screen's list can only be changed in Proxmox, by design.
