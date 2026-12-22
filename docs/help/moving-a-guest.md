# Moving a VM or container

## What it does

BossMox moves guests between nodes in three ways:

- **Move** on a guest's page moves that one guest to a node you pick.
- **Empty this node** on a node's Overview moves every running guest off that node, for maintenance. The node isn't restarted.
- Restart, Shut down and Update all nodes move guests as part of a run.

A running VM keeps running while it moves. A running container can't move live, so it shuts down, moves and starts again on the new node. Disks on the old node's own storage are copied across, which takes longer. Disks on storage every node shares stay where they are.

While a guest moves, BossMox shows the percent done, each disk's and the memory's progress, and the speed, from Proxmox's task log. For a guest under HA, Proxmox's HA does the move and BossMox follows HA's real move task, so progress and failures show as they happen.

## How to use it

**One guest:** open it in Virtual Machines and choose **More**, then **Move**. Pick the node under **Move to** and press the Move button. The list holds the nodes Proxmox itself says can take the guest.

**A whole node:** in Nodes, pick the node and press **Empty this node**. BossMox shows where each running guest will go. Type the node's name to start. You can close the window and the moves carry on. **Stop after this one** lets the current move finish. When you're done, **Move everything back** on the node's Overview brings the guests home.

## What BossMox checks first

For **Empty this node** and for runs, BossMox plans every guest before anything moves, from fresh numbers:

- **Memory:** the node it goes to keeps at least the Keep free share of its memory free afterwards (10% unless you change it for a run). A guest counts at its full set memory, because a VM can grow to it.
- **Processor:** the target's load plus the guest's stays under the rest (90% busy at 10% free), and the guest has no more cores than the target.
- **Storage:** every storage the guest uses exists on the target. A disk that has to be copied leaves the target's storage with the same free share.
- **Versions:** never to a node on an older Proxmox version. A VM set to the host's exact processor type only goes to a node with the same processor model.

Biggest guests are placed first, each on the node with the most memory left after it, so the load spreads. If any guest can't be placed, nothing moves, and the message names the guest, the node and the number that ruled it out.

Some guests can't move at all, and BossMox says which reason applies: passed-through hardware, a container folder on its node, a disc image from the node's own storage in its drive or in a snapshot, a snapshot on the node's own storage, or an HA rule that keeps it off the other nodes.

## If something goes wrong

- "Can't move" on **Empty this node** means nothing was moved. Fix the named reason, or shut that guest down first.
- A disc in the drive: in a run, choose **Eject its disc, then move**. Otherwise, change the disc to **No disc** on the guest's Settings tab. If Proxmox keeps the disc in a running VM's drive until its next start, BossMox says so: shut the guest down or restart it first.
- "Proxmox's HA is still finishing a move of this guest": wait a minute and try again.
- If BossMox runs in a container on the node, Empty this node is refused, because moving the container would stop BossMox part way.
- A failed move stops the moves there and shows Proxmox's reason.

## Proxmox's own page

[Virtual machines, including migration](https://pve.proxmox.com/pve-docs/chapter-qm.html)

[Containers, including migration](https://pve.proxmox.com/pve-docs/chapter-pct.html)
