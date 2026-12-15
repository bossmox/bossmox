# Replication: a copy of a VM on another node

## What it does

Proxmox copies a VM's disks to another node on a schedule. If the VM's node is lost, the VM can start on the other node with at most one schedule's worth of changes missing. HA uses the copy when it moves the VM, so the move takes seconds instead of copying the whole disk.

The first copy sends the whole disk. After that only what changed since the last copy is sent.

It works only with ZFS: every disk of the VM has to be on ZFS storage, and the other node has to have the same ZFS storage.

## How to use it

1. Open the VM's Snapshots tab. Under Replication, press **Copy to another node**.
2. Pick the node, how often it copies (every 15 minutes is Proxmox's own default), and if you like a speed limit and notes.
3. Press **Start copying**. The first copy runs at the next scheduled time, or press **Copy now**.

Each copy shows when it last ran, how long it took and when it runs next.

- **Change** sets how often, the speed limit and notes, or pauses it.
- **Log** shows the last run, step by step.
- **Remove** stops copying. The copy on the other node is deleted at the job's next run; the VM itself isn't touched.

## What BossMox checks first

- Every disk is on ZFS storage that the other node has. If one isn't, BossMox says which storage and doesn't offer the button. Move those disks first, from the Hardware tab.
- One copy per node: Proxmox allows only one job from a VM to each node.
- The schedule comes from a list, and the speed limit is a number of MB/s.
- Removing a copy needs the confirm to name it.

## If something goes wrong

- A failed copy shows its error under the job, with how many times in a row it failed. Proxmox tries again at the next scheduled time.
- "No space": the other node's ZFS pool is full. Each copy also keeps a snapshot on both sides.
- A disk you don't want copied (a scratch disk) can be left out: on the Hardware tab, open its **Options** and turn off Included in replication.

## Proxmox's own page

[Storage replication](https://pve.proxmox.com/wiki/Storage_Replication)
