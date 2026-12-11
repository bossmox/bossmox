# What Health check looks at, and its fixes

## What it does

**Health check** reads the whole cluster and lists every check, the ones that pass included. Each problem comes with what it means and, where BossMox can do something about it, a button.

Checks sit in five groups: Nodes, Backups, Storage, Guests and BossMox. Each item has one of these marks:

- **Needs attention**: something is wrong now.
- **Worth a look**: not broken, but a risk.
- **Best practice**: a suggestion, not a fault.
- **Looks good**: it passed.
- **Turned off**: a check that has been switched off.

## How to use it

Open **Health check** from the desktop. The heading sums it up, for example "2 things are worth a look". **Check again** reads everything fresh.

Best-practice items have a cross to dismiss them. That hides them in this browser only. One comes back if its situation changes, and **Bring back** with the number dismissed shows them all again.

Some of the fixes it offers:

- **Fix this** on "VM moves and the cluster heartbeat share one network" opens one screen to give moves their own network, with a speed limit where that network also carries storage. See The move network and the speed limit.
- **Fix this** on "HA stops its guests when a node restarts outside BossMox" sets Proxmox's HA shutdown policy to Migrate, after asking.
- **Fix this** on "HA gave up on" a guest takes it out of HA's error state and starts it again, clearing a lock first when it's safe to.
- **Review and remove** on leftover disks lists each detached disk with its guest and size, all ticked. Untick any to keep. Removing one deletes its file from storage for good.
- **Start it at boot** or **Start them at boot** for running guests that wouldn't start again after a node restart.
- **Open Settings** for a tie-breaker vote on a two-node cluster, a backup network for the heartbeat, and alerts.
- **Start them again** after Shut down everything, **Finish** for a removal that stopped part way, and **Turn HA back on** when HA is off for the whole cluster.
- Node list items: add a cluster node BossMox doesn't use to reach Proxmox, or take out an address no node has.

It also looks at offline nodes, the cluster's votes, update channels and waiting updates, how long your Proxmox version gets updates, backup schedules and failed backups, storage that's nearly full or unreachable, failing or worn drives, guests that could use faster disk and network settings, BossMox's own address and certificate, and BossMox updates.

## What BossMox checks first

Each of the fixes above asks before it changes anything, and names what it will change. Cluster-wide settings need the Sys.Modify permission on `/` in Proxmox. Clearing a guest's lock needs root@pam.

Leftover disks are removed from the list you saw when the window opened, never from a newer reading. Before each one, the server checks the slot still holds the disk you saw. A disk that has changed is left alone.

## If something goes wrong

- If removing leftover disks fails, it stops at that disk and says which. Disks already removed stay removed.
- If a fix can't finish, its window says what's set now. **Check again** confirms it.
- "HA gave up on" a guest that's locked by something other than a stopped backup, move or snapshot isn't cleared by BossMox. Check it in Proxmox first.
- A dismissed best-practice item still applies. Dismissing only hides it.

## Proxmox's own page

[Proxmox VE administration guide](https://pve.proxmox.com/pve-docs/pve-admin-guide.html)

[High availability](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
