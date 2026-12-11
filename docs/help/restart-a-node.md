# Restart or shut down one node

## What it does

**Restart** and **Shut down** sit on each node's Overview in Nodes. Both empty the node first, so the guests on it keep running somewhere else or stop cleanly.

With **Restart**, BossMox moves or shuts down each running VM and container, restarts the node and waits until it's back. It then starts what it shut down and brings the moved guests home.

With **Shut down**, BossMox empties the node the same way, shuts it down and waits until the cluster lists it as off. Nothing comes back by itself. Guests it shut down stay off with the node. Guests it moved stay where they went until you press **Move everything back** on the node's Overview, once the node is on again.

Both run on the BossMox server, so you can close the window.

## How to use it

1. Open Nodes, pick the node and press **Restart** or **Shut down**.
2. BossMox reads what runs there and where each guest can go. Each running guest gets a choice: **Move**, **Eject its disc, then move** when that applies, or shut it down. For a restart the shut-down choice reads **Shut down, start again after**. For a shutdown it reads **Shut down, stays off with the node**. BossMox's own VM always moves.
3. **Back up first** saves a copy of the running guests to the storage you pick.
4. **Keep free on each node, for this run** sets the room every other node keeps after the moves.
5. For a restart, type `reboot`. For a shutdown, type the node's name. Then press the red button, such as **Restart node1** or **Shut down node1**.

While the node restarts, the run shows a bar with the time so far and about how long it usually takes. The first restart of a node is measured, so later ones show that node's own time. If HA holds the node in maintenance after it's back, the run waits for that too (see HA and restarts).

After a shutdown, the node's Overview lists the guests that went off with it and don't start by themselves, with **Start them** (or **Start it** for one). Use it once the node is back on.

## What BossMox checks first

- Every guest chosen to move fits on another node with the room you set. A guest that can't move anywhere is named with the reason, such as passed-through hardware or a snapshot on the node's own storage, and gets Shut down as its choice.
- BossMox's own VM can move. If BossMox runs in a container on that node, or its VM can't move, the run is refused.
- **Shut down** needs root@pam. It's refused unless the nodes still on afterwards keep more than half the votes, a tie-breaker counted. A two-node cluster needs a tie-breaker before one node can be shut down.
- A cluster with two votes and guests under HA can't restart a node: the other node would lose its majority.
- Anything still running on the node right before the restart or shutdown, such as a guest that arrived during the run, is moved off first.

## If something goes wrong

- If a guest chosen to move didn't move, the node isn't restarted, and guests shut down for it are started again.
- If the node doesn't come back within 20 minutes, the run stops and says so. Look at the node itself.
- A node asked to shut down that is still listed online after 15 minutes stops the run. What was shut down for it stays off, with a note.
- **Stop after this step** finishes the step under way and starts nothing new. Guests that moved stay where they are.

## Proxmox's own page

[Cluster manager](https://pve.proxmox.com/pve-docs/chapter-pvecm.html)

[High availability, including the shutdown policy](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
