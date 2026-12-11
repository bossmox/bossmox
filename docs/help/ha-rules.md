# Rules: keeping guests together or apart

## What it does

Proxmox VE 9 has HA rules. A node-affinity rule says which nodes the guests in it should run on. A resource-affinity rule keeps guests together on one node, or apart on different nodes. Proxmox VE 8 has HA groups instead, which list the nodes a guest may run on.

BossMox doesn't create or edit rules or groups. You make them in Proxmox's own HA screens. What BossMox does is respect them when it moves guests, and keep them intact when it has to take a guest out of HA for a while.

## How to use it

Set up your rules in Proxmox. Then use BossMox as usual:

- **Moves follow the rules.** When BossMox plans where a guest goes, for Empty this node or a run, it asks Proxmox which nodes are allowed. A node an HA rule keeps the guest off is ruled out, and the plan says "an HA rule keeps it off" with the guests involved. On Proxmox VE 8, a guest in a restricted HA group only goes to that group's nodes, and the plan names the group.
- **Keep this guest running** adds the guest to HA with Proxmox's defaults. It doesn't put the guest in any rule or group. Add it to a rule in Proxmox afterwards if you want one.

## What BossMox checks first

Deleting a guest's HA entry also takes it out of every rule, and Proxmox deletes a rule left empty. So before BossMox takes a guest out of HA, it reads the guest's HA settings and every rule that names it, and keeps them.

- **Shut down everything** takes BossMox's own VM out of HA, with its rules kept. **Start them again** puts the VM back in HA and back in its rules.
- **Remove a node** takes guests that HA froze on the gone node out of HA so their settings can move, then puts their HA settings and rules back. A guest whose disk was lost with the node stays out of HA, with its HA settings kept in BossMox's records.
- **Remove a node** also takes the gone node out of any node-affinity rule that names it, and removes a rule that only had that node. On Proxmox VE 8 it does the same for HA groups, and refuses if a group has only that node: give the group another node in Proxmox first.

## If something goes wrong

- Proxmox refuses a resource-affinity rule with fewer than two guests in HA. When BossMox puts a guest back and the other guests of that rule aren't in HA yet, that rule waits until the next of them is back.
- If a guest can't go back into a rule, the step says which rule. Add it back in Proxmox.
- A guest that Remove a node puts back in HA goes back stopped when HA would have started it. The gone node was never fenced, so starting it elsewhere could make two copies. Start it once the old node is unplugged or off.
- If a plan says no node can take a guest because of a rule, change the rule in Proxmox, or choose Shut down for that guest in the run.

## Proxmox's own page

[High availability: rules and groups](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
