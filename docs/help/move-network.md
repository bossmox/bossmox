# The move network and the speed limit

## What it does

Proxmox nodes check on each other over the cluster heartbeat (corosync). When Proxmox's Migration setting is empty, live moves run on the heartbeat's network too. A few big moves at once can fill that network. The nodes then lose touch, and with HA on, a node can restart itself to protect its guests, restarting healthy VMs elsewhere.

BossMox looks at which networks the heartbeat uses, which network moves use, and which other networks every node shares. Proxmox doesn't report port speeds, so BossMox judges by networks, not speeds.

- While moves share the heartbeat's only network, BossMox moves one guest at a time.
- When moves have a network of their own, it moves up to three at a time.
- When it can't tell (a node offline, a heartbeat address given as a name), it moves one at a time.

A heartbeat with a backup network counts as not sharing its only one.

## How to use it

**Health check** warns "VM moves and the cluster heartbeat share one network". Its **Fix this** opens one screen:

- The networks every node shares that the heartbeat doesn't use, each with any network storage BossMox knows of on it.
- A speed limit. It starts switched on at 250 MB/s when the chosen network also carries storage, so moves leave most of it for the disks.
- A "What changes" line naming exactly what Proxmox will be set to.

**Make the change** saves it and then reads Proxmox back, so the result says what is set, not what was asked.

Without a second shared network, the screen gives the steps instead: a second port on each node on its own switch or VLAN, an address for every node on that network in Proxmox, then Fix this again. Until then it offers **Set the limit**.

**Settings** has the same two switches under Recommended settings: **VM moves use their own network** and **Limit how fast moves run**. The limit is a box you can type in, any whole number from 1 to 10,000 MB/s, with 25, 50, 100 and 250 one click away. Every change asks first and names what will change.

## What BossMox checks first

- The heartbeat's networks are never offered for moves.
- Changing the move network keeps the move type (secure or insecure) as it was. Turning it off clears the network.
- The speed limit is written in Proxmox's unit, KiB/s, and keeps any other limits (restore, clone) as they were.
- These are Proxmox's own cluster settings, read fresh each time and kept nowhere in BossMox. They apply to moves started from BossMox or Proxmox, from the next move on. Moves already running finish as they are.
- Changing them needs the Sys.Modify permission on `/` in Proxmox. Without it the switches show locked, with that reason.

## If something goes wrong

- Recommended limits: 50 MB/s while moves share the heartbeat's network (about half of a 1 Gb port), none when moves have their own network, and 250 MB/s when their network also carries storage. BossMox can't see port speed: on a 1 Gb network that carries storage, 250 MB/s is no limit at all, so pick a lower number.
- While a run is going and a limit is set, the run window says moves are limited and offers **Change it**, which opens Settings.
- If Fix this stops part way, anything saved before that step stays saved. Settings shows what's set now.

## Proxmox's own page

[datacenter.cfg: the migration and bwlimit settings](https://pve.proxmox.com/pve-docs/datacenter.cfg.5.html)

[Cluster manager, including the migration network](https://pve.proxmox.com/pve-docs/chapter-pvecm.html)
