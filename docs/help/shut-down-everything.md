# Shutting the whole cluster down

## What it does

**Shut down everything** powers off the whole cluster in a safe order, for example before planned work on the power. It's in the Nodes window, below the list of nodes.

Powering a cluster off by hand has two dangers. HA moves guests away from a node that's shutting down, so guests chase each other from node to node. And a node that loses the majority while HA is active resets itself. BossMox also runs in one of the cluster's VMs, so it has to be able to start first when the power comes back, without the shared storage.

So BossMox does it in this order, and records each step before it's taken:

1. BossMox's own VM comes out of HA, keeping its HA settings and rules to put back later.
2. If its disks are on shared storage, they move to its node's own storage, so it can start without the shared storage.
3. HA is asked to stop the guests it manages.
4. Every other running guest is shut down. Each gets 3 minutes to shut down cleanly, then it's forced off.
5. HA is turned off for the whole cluster, so no node resets itself as the others go.
6. Every other node shuts down.
7. BossMox's own node shuts down last. Proxmox shuts BossMox's VM down first, so the page goes quiet.

## How to use it

1. Open Nodes and press **Shut down everything**.
2. BossMox reads every node and guest and shows what it will do, with the names.
3. Type the cluster's name and press **Shut everything down**.
4. The window shows each step as it's done.

When the power is back, BossMox starts once most nodes are up. Health check then shows that the cluster was shut down and when, with **Start them again**. root@pam, and whoever shut it down, also see by whom.

Guests with Start at boot turn on by themselves once their node and storage are back. BossMox lists them in the plan rather than changing their settings.

## What BossMox checks first

It refuses, with the reason, when:

- you aren't signed in as root@pam;
- something else is changing the cluster, such as a run, a set of moves, Add a node or Remove a node;
- the cluster has lost its majority;
- the cluster runs Ceph;
- a node is offline that BossMox didn't shut down on purpose;
- guests are under HA and this Proxmox has no way to turn HA off for the whole cluster (`disarm-ha`);
- BossMox runs in a container rather than a VM, or its VM doesn't start at boot;
- BossMox's disks are on shared storage and have to move, but its VM has snapshots (Proxmox can't move a disk that has them), or its node has no storage of its own with room for them;
- BossMox's node list doesn't include its own node's address;
- the last shutdown hasn't been started again yet.

## If something goes wrong

- If a step fails, the shutdown stops part way and says which step. Health check shows "Shutting everything down stopped part way" with **See what's left**. From there, type the cluster's name and press **Finish shutting down**, or press **Start them again** to undo.
- Finish repeats the steps that can be repeated, and refuses if BossMox's VM is on another node than planned.
- A node that doesn't power off within 10 minutes is noted. The last node goes anyway, since HA is off by then.
- While HA is turned off, nothing protects the HA guests. Start them again turns it back on first.

## Proxmox's own page

[High availability, including turning HA off for maintenance](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)

[Cluster manager](https://pve.proxmox.com/pve-docs/chapter-pvecm.html)
