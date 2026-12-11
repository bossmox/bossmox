# Add a node

## What it does

**Add a node** joins a freshly installed Proxmox VE machine to your cluster from your own computer. You don't have to stand at the new machine or open its console. BossMox checks that the address really is a new node, asks Proxmox to join it, waits for it to come online, and adds it to BossMox's own node list.

## How to use it

Before you start, install Proxmox VE on the new machine, the same major version as the cluster. Give it its own name, set its root password and note its address.

1. In Nodes, press **Add a node**. Type the new node's address and press **Next**.
2. **Step 1 of 2:** BossMox reads the node's certificate and shows its name. Under "Its certificate" is the fingerprint, if you want to compare it with the new node's own Proxmox page. Type the root password you set at install and press **Check it**.
3. **Step 2 of 2:** BossMox shows the address the node will use for each heartbeat link, and any storage the new node won't see because that storage is limited to named nodes. Type the cluster's root password and the node's name, then press the button named after it, such as **Join node4**.
4. The window follows the join: asking the node to join, waiting for it to come online in the cluster, and adding it to BossMox's node list.

Proxmox's join needs the cluster's root password, so BossMox hands it to the new node for the join and drops both passwords as soon as the join call returns. Do this only on a network you control: BossMox checks the new node by its root password, and someone already on that network could pose as it.

## What BossMox checks first

Before any password goes anywhere:

- You're signed in as root@pam. Proxmox only lets root@pam add a node.
- This Proxmox is a cluster. A single node is made into a cluster in setup.
- Nothing else is changing the cluster: a run, a set of moves, an upgrade, Remove a node or Shut down everything.
- The cluster has no tie-breaker vote. Proxmox would leave the tie-breaker half set up, so BossMox refuses. Remove it first, add the node, then set it up again only if the cluster has an even number of nodes.
- The address isn't this machine by name (such as localhost or 127.0.0.1) or a node already in the cluster, and something answers there.

With the new node's root password, BossMox then checks the node is fresh: not in another cluster, no guests on it, a name no node here has, and the cluster's major version of Proxmox VE. It also needs an address on each network the cluster uses for its heartbeat links.

## If something goes wrong

- "That isn't the new node's root password" or "That isn't the cluster's root password": type it again.
- If root on the new node or the cluster signs in with a one-time code, BossMox can't take it here. Turn it off until the node has joined.
- If the new node or the cluster changed after the check, start Add a node again.
- If the node isn't online in the cluster after 4 minutes, the window says so. Check it in Proxmox before trying anything else.
- If the join worked but the node couldn't be added to BossMox's node list, the window says "joined, one thing left". Health check then offers to add it.

## Proxmox's own page

[Cluster manager: adding nodes](https://pve.proxmox.com/pve-docs/chapter-pvecm.html)

[Cluster Manager (wiki)](https://pve.proxmox.com/wiki/Cluster_Manager)
