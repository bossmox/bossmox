# Start them again

## What it does

**Start them again** undoes Shut down everything once the power is back. It works from the record BossMox kept of the shutdown, so it puts things back the way they were, not the way they are now:

1. HA is turned back on for the whole cluster.
2. HA gets its guests back as they were. A guest HA had started is set to started again; one HA had kept off stays off.
3. The other guests that were running are started. One that is already running, for example because it has Start at boot, is left as it is.
4. If BossMox's disks were moved to its node's own storage for the shutdown, any old copies left behind are deleted, and the disks move back to where they were.
5. BossMox's VM goes back in HA, and back in its HA rules.

Your guests go first and BossMox's own disks after, so moving BossMox's disks back doesn't hold up starting your guests.

## How to use it

When the power is back, start the nodes. BossMox starts once most nodes are up. Then either:

- open Health check, find "The cluster was shut down by" with the name and time, and press **Start them again**; or
- open Nodes and press **Shut down everything**.

Either way, a window shows the last shutdown, its steps and a **Start them again** button. Press it there.

The window shows each step as it's done. It ends on "Everything is back", with a note for anything it left alone.

Only root@pam can start it. Other accounts see that the cluster was shut down and when, but not by whom.

## What BossMox checks first

The button stays greyed out, with the reason under it, until:

- the cluster has its majority back;
- every node from the shutdown is back on;
- the storage each guest needs is available on its node, and the storage BossMox's disks came from is back.

It also waits while a stopped Remove a node still holds guests out of HA.

## If something goes wrong

- If a node is gone for good, the waiting message says what to do: turn HA back on from Health check, remove the node (Nodes, then **Remove from the cluster**), which moves its guests to the other nodes, stopped, then Start them again.
- If a step fails, Health check shows "Starting everything again stopped part way" with **See what's left**, and you can press Start them again to carry on. A guest step that failed once is left for you to look at on the second try.
- A guest that is no longer under HA is left as it is, with a note.
- If HA is turned off and there's no shutdown record to put it back, Health check shows "HA is turned off for the whole cluster" with **Turn HA back on**.

## Proxmox's own page

[High availability](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)

[Cluster manager](https://pve.proxmox.com/pve-docs/chapter-pvecm.html)
