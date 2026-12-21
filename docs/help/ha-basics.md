# What HA does for you

## What it does

Proxmox's high availability (HA) watches the guests you put under it. If the node a protected guest runs on fails, HA starts that guest on another node. In BossMox you turn it on with the **Keep this guest running** switch on a guest's page, shown on clusters with two or more nodes, or for several guests at once with **Protect guests** in the **High availability** app.

HA works by fencing. Once the first guest is protected, every node arms a watchdog. From then on, a node that loses touch with the others for about a minute restarts itself, so it can't keep running a guest that another node is about to start. That is right when a node has really failed. It is wrong when the node was fine and only its heartbeat network was busy or had a hiccup: then guests that were running fine get restarted.

## How to use it

1. Open the guest in Virtual Machines and flip **Keep this guest running**.
2. BossMox checks whether HA can look after it. If something is missing, it says what, with a button where it has one.
3. The first time on a cluster, the window explains fencing and checks this cluster live: whether the heartbeat has a backup network, and whether moves share the heartbeat's only network.
4. Press **Keep it running**. BossMox asks Proxmox to keep the guest started under HA, with Proxmox's defaults for where it runs. If the guest is off, HA starts it.

Once a guest is protected, its page shows an **HA** badge beside its state, in the header and in the guest list ("HA: kept running", "HA: kept off", "HA: paused"), and its Overview has a **High availability** section in place of the switch. That section says what HA does for it and has the buttons: **Turn off** or **Turn on**, **Pause HA**, **Move**, **Limits** and **Stop protecting**. How to switch off a protected guest, and why a shutdown from inside it doesn't stay, is in the Help article **Turning off a guest HA looks after**.

The **High availability** app has everything HA in one place: every protected guest with the same buttons, HA's status on each node, the shutdown policy, the rules, and what HA did in the last 7 days. HA's state shows in plain words, such as "Protected and running", "HA is moving it", "Waiting for its node to come back" or "HA gave up on it: Health check has the fix".

## What BossMox checks first

- **Votes:** three or more, or two nodes and a working tie-breaker. With two votes, when one node fails the other loses its majority and can't start anything, so HA can't help.
- **Disks:** every disk on storage all the nodes share. A disk on storage only its node has gets a button to move it to shared storage. A disc image from the node's own storage gets **Change the disc**.
- **Nothing tied to one node:** passed-through devices, USB or a container folder on the node.
- **Room:** at least one other node could take the guest, by the same placement BossMox uses for moves.

Nothing is sent to Proxmox until these pass. The warnings about the heartbeat and moves don't block you: they say where to fix each one, and the choice is yours.

## If something goes wrong

- When HA can't start or move a guest, it puts it in an error state and stops trying. Health check then shows "HA gave up on" and the guest's name, with **Fix this**. Fix this sets the guest to disabled under HA, waits for HA to leave its error state, and starts it again.
- If the guest is also locked, Fix this clears the lock first, but only a lock left by a stopped backup, move or snapshot, only for root@pam, and only when no task still uses the guest.
- Before shutting every node down at once, stop the HA guests first, or use **Shut down everything**. Otherwise HA can leave a guest half-moved and locked.
- With HA turned off for the whole cluster, Health check says so and offers **Turn HA back on**.

## Proxmox's own page

[High availability](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)

[High Availability (wiki)](https://pve.proxmox.com/wiki/High_Availability)
