# HA and restarts: maintenance, and why runs wait

## What it does

Proxmox's HA has a shutdown policy that decides what happens to protected guests when a node restarts or shuts down. BossMox recommends **Migrate**. Under it, HA moves its guests to another node before the node goes down and brings them back afterwards. Health check and Settings both offer to set it, and the **Status** tab of the **High availability** app offers all four of Proxmox's choices: **Depends on the kind of shutdown** (Proxmox's default), **Wait for the node**, **Start them elsewhere** and **Move them first** (Migrate).

BossMox's own restarts move guests first either way. The policy matters for restarts done outside BossMox, from Proxmox or by hand. With Proxmox's default policy, a restart leaves the HA guests stopped until their node is back, and a shutdown starts them on another node once the node is gone.

Migrate has one side effect. As a node goes down, HA puts it in maintenance. HA lets it out only once its manager notices the node is back, which is a few seconds after Proxmox lists the node online. Until then nothing can move onto that node.

## How to use it

You don't have to do anything. After every restart in a run (Update all nodes, Restart, Upgrade this node and the cluster upgrade), BossMox checks whether HA still holds the node in the maintenance HA started itself. If it does, BossMox waits for HA to let it back before starting what it shut down and bringing the moved guests home.

The run window shows the wait as a bar named "Waiting for HA to let" and the node's name, with a percentage and the time so far. HA usually lets go within about 30 seconds. BossMox checks every 3 seconds and waits up to 3 minutes. Past the usual time, the bar says it's taking longer than usual and shows the 3-minute limit, so a full bar doesn't read as stuck.

The restart itself has a bar too. Its usual time is that node's last measured restart, or 2½ minutes before BossMox has timed one.

## What BossMox checks first

BossMox tells the two kinds of maintenance apart from HA's own status:

- **Maintenance HA started itself** (because the node went down under Migrate). BossMox waits this out, up to 3 minutes.
- **Maintenance a person asked for**, such as the **Maintenance** button on a node's Overview in Nodes, which uses Proxmox's HA maintenance mode. BossMox never waits this out. It stays until someone presses **End maintenance**.

A read of HA's status that fails isn't taken as an answer: BossMox reads again, still within the 3 minutes. When HA's status can't be read at all, when HA doesn't list the node, or when no guest is under HA, there's nothing to wait for and the run carries on.

## If something goes wrong

- If HA still holds the node after 3 minutes, that isn't an error. The restart worked. The run starts what it shut down, and doesn't try the moves home. Each guest that stays away says "HA still holds" the node "in maintenance, so nothing can move onto it yet".
- A node whose guests didn't all come home doesn't read as a plain done. Its note names them and says **Move everything back** on the node's Overview brings them home. Once HA has let the node go, use that button.
- A guest whose home is another node by now isn't counted as missing.
- On a cluster with this policy a restart takes a few seconds to half a minute longer. That's the wait for HA.
- The **Maintenance** button is for root@pam only. Guests HA doesn't look after have to be off the node first: **Empty this node** moves them.

## Proxmox's own page

[High availability: shutdown policy and maintenance mode](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
