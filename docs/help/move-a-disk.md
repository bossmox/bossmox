# Move a disk to other storage

## What it does

**Move** on a disk copies that disk to another storage on the same node, then removes the old copy. The guest stays on its node. Only the place its disk is kept changes.

People use it to:

- put a disk on storage that can take snapshots, when the storage it's on can't;
- put a disk on storage every node shares, so HA can bring the guest back on another node;
- free space on a full storage.

A running VM keeps running while its disk moves. A container has to be shut down first, because Proxmox can't move a running container's disk.

## How to use it

1. Open the guest in Virtual Machines and go to its Hardware tab.
2. Next to the disk, press **Move**.
3. The window says how big the disk is and where it is now. **Move it to** lists the storages on the guest's node that can hold this kind of disk, are switched on and have room for it. Ones every node shares are marked "every node shares it".
4. Pick one and press **Move disk**. BossMox follows Proxmox's task to the end.

Two of BossMox's own messages lead here with the list narrowed for you:

- "Snapshots aren't available" on a guest's page offers **Move it**, with only storage that can take snapshots in the list.
- When HA can't keep a guest running because a disk is on storage only its node has, the message offers a button to move that disk to shared storage, with only shared storage in the list.

On a folder or share, BossMox asks Proxmox for the qcow2 format, as Proxmox's own screen does, so the disk can still be snapshotted there.

## What BossMox checks first

Before anything is sent, BossMox says why it won't work in these cases:

- The guest has snapshots. Proxmox can't move a disk that has them. Delete the snapshots first, or back the guest up and restore it to the other storage.
- The guest is a running container. Shut it down first.
- No other storage on the node has room for the disk.

The server checks again when you press Move disk: the disk is really in that slot, the storage is on the guest's node and is on, it isn't the storage the disk is on now, and it has room. The move runs with your own Proxmox sign-in, so Proxmox's permissions apply.

A disk move is refused while a run, a set of moves, Add a node, Remove a node or Shut down everything is going. Those plan around where disks are now.

## If something goes wrong

- If Proxmox refuses the move, the task shows its reason.
- For a guest under HA, moving a disk to storage only its node has means HA can't bring it back on another node. The window warns you when that applies.
- Moving a disk to shared storage doesn't protect the guest by itself. Turn on **Keep this guest running** on its page afterwards, and BossMox checks everything HA needs again.
- A disk shown as a folder on the node itself isn't a Proxmox volume and has no Move button.

## Proxmox's own page

[Virtual machines: disks and the move disk option](https://pve.proxmox.com/pve-docs/chapter-qm.html)

[Storage](https://pve.proxmox.com/pve-docs/chapter-pvesm.html)
