# Remove a node that's gone for good

## What it does

**Remove from the cluster** takes a dead node out of the cluster without a root console. It's for a node that is gone and won't come back as it was. Removing it is for good. Reinstall that machine before it goes back on this network.

BossMox deals with what the node leaves behind:

- **Guests whose disks are on storage another node sees** move to a node you pick. They arrive stopped.
- **Guests Proxmox replicates to another node** come back on the node holding the replica, stopped, as of the last replication.
- **Guests with a disk on the gone node's own storage** are lost with it. BossMox keeps their settings in its own records, and you restore them from a backup in Backups.
- **HA rules or groups, storage definitions and replication jobs** that name the node are updated or removed. Each is listed first.

Then BossMox removes the node from the cluster, removes its folder from the cluster's files, and takes it out of BossMox's own node list.

## How to use it

1. In Nodes, pick the offline node and press **Remove from the cluster**. The button only shows for a node that's offline.
2. BossMox reads what's left on the node and what in the cluster names it, and lists each guest and what will happen to it. Where more than one node can take a guest, pick one.
3. Type the node's name and press the red button named after it, such as **Remove node3**.
4. The window shows each step as it's done.

Start the moved guests only once the old node is unplugged or powered off. Nothing fences it for them: if it's only cut off rather than gone, two copies could write the same disk. BossMox never starts these guests for you.

## What BossMox checks first

It refuses, with the reason, when:

- you aren't signed in as root@pam;
- anything else is changing the cluster, or an earlier removal stopped part way;
- the cluster has lost its majority. BossMox won't lower the votes Proxmox needs, because if the node is only cut off, both halves could run the same guests;
- the node is online, or something still answers at its address. Empty it and shut it down first;
- the cluster has a tie-breaker vote, or the node has Ceph;
- HA is turned off for the whole cluster, or still bringing guests back from the node. HA takes about 2 minutes after a node goes down.

HA freezes its guests on a node that went down while HA was off, and never brings them back. BossMox takes each such guest out of HA, moves its settings, then puts its HA settings and rules back. A guest HA would start goes back stopped.

## If something goes wrong

- Every step is recorded before it's taken and read back after. If one fails, Health check shows "Removing" with the node's name "stopped part way" and a **Finish** button.
- **Finish** checks again that the node is gone before it carries on. Type the node's name to confirm.
- If the node is back to stay, **Discard** sets the removal aside while the node is still a member. What was done stays done, except that guests taken out of HA go back in. A guest whose settings already moved stays on its new node: don't start it while the old node runs.
- Health check also flags an address in BossMox's node list that no node has, with a button to take it out.

## Proxmox's own page

[Cluster manager: removing a cluster node](https://pve.proxmox.com/pve-docs/chapter-pvecm.html)
