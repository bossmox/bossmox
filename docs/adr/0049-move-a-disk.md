# 0049: Move a disk to other storage

**Date:** 2026-12-09. **Status:** accepted for building. Plan: 0.3.4 item 4a.

## Context

BossMox can add, grow and remove a guest's disk, but not move one to other storage. Two of its own messages point at a move and offer nothing (audit D6, D7): "Snapshots aren't available" when the disk's storage can't take snapshots, and HA's "its disk is on storage only this node has". Shut down everything (ADR 0050) also has to move BossMox's own disks to its node's own storage and back.

On the lab (0.3.4 item 4, "Lab answers"): a running VM's disk moves live (`move_disk`, 10 s for 1 GB, the VM kept answering). Proxmox refuses two cases: "you can't move a disk with snapshots and delete the source", and "cannot move volumes of a running container". A cloud-init drive moves, but on a running VM the old volume stays behind until the VM's next start.

## Decision

- **Hardware tab, each disk: Move.** The dialog lists the storages on the guest's node that take that kind of disk, are on and have room, and says which ones every node shares. The old copy is removed after the move (Proxmox's "Delete source").
- **Proxmox's refusals are said before trying:** a container has to be shut down first; a disk with snapshots can't move.
- **The snapshot and HA messages offer the move**, with the list narrowed to storage that takes snapshots or that every node shares.
- **One server action, `disk-move`:** the slot is checked against the guest's config and the storage against the node's list; the person's own ticket does the move, so Proxmox's permissions apply; the task is followed to the end.

## Consequences

- Two dead ends in BossMox's own messages get a button.
- Shut down everything reuses the same move for BossMox's own disks.
- Moving a disk off a node's own storage doesn't by itself make a guest ready for HA; the HA check still runs after.
