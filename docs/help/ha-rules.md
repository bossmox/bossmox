# Rules: keeping guests together or apart

## What it does

Proxmox VE 9 has HA rules. A node-affinity rule says which nodes the guests in it should run on. A resource-affinity rule keeps guests together on one node, or apart on different nodes. Proxmox VE 8 has HA groups instead, which list the nodes a guest may run on.

In BossMox, rules are on the **Rules** tab of the **High availability** app. Each one reads as a sentence, such as "db and web prefer node1 first, then node2" or "dc1 and dc2 stay on separate nodes". Proxmox VE 8's groups are shown there too, to read; changing them needs Proxmox's own screens.

## How to use it

1. Open **High availability** and pick **Rules**, then **Add a rule**. A rule can only name guests HA already looks after, so protect them first.
2. Give it a name, and pick what it does: **Keep guests on chosen nodes**, or **Keep guests together, or apart**.
3. Tick the guests. For chosen nodes, tick the nodes and give each a priority: HA runs the guests on the highest one that's up. **Only these nodes** makes it strict: if none of them is up, HA leaves the guests off rather than start them elsewhere. **Where they don't run** turns it around, to keep guests off those nodes.
4. **Change** edits a rule (not its type), **Delete** removes it, and **Turned off** keeps a rule but has HA ignore it.

BossMox also follows the rules in its own work:

- **Moves follow the rules.** When BossMox plans where a guest goes, for Empty this node or a run, it asks Proxmox which nodes are allowed. A node an HA rule keeps the guest off is ruled out, and the plan says "an HA rule keeps it off" with the guests involved. On Proxmox VE 8, a guest in a restricted HA group only goes to that group's nodes, and the plan names the group.
- **Keep this guest running** and **Protect guests** add guests to HA with Proxmox's defaults, in no rule. Add them to one on the Rules tab.

## What BossMox checks first

Deleting a guest's HA entry also takes it out of every rule, and Proxmox deletes a rule left empty. So when BossMox takes a guest out of HA for its own work (a node shutdown or removal), it reads the guest's HA settings and every rule that names it, and puts them back after. **Stop protecting** is for good: its confirm names the rules the guest leaves.

- **Shut down everything** takes BossMox's own VM out of HA, with its rules kept. **Start them again** puts the VM back in HA and back in its rules.
- **Remove a node** takes guests that HA froze on the gone node out of HA so their settings can move, then puts their HA settings and rules back. A guest whose disk was lost with the node stays out of HA, with its HA settings kept in BossMox's records.
- **Remove a node** also takes the gone node out of any node-affinity rule that names it, and removes a rule that only had that node. On Proxmox VE 8 it does the same for HA groups, and refuses if a group has only that node: give the group another node in Proxmox first.

## If something goes wrong

- Proxmox refuses a resource-affinity rule with fewer than two guests in HA. When BossMox puts a guest back and the other guests of that rule aren't in HA yet, that rule waits until the next of them is back.
- If a guest can't go back into a rule, the step says which rule. Add it back on the Rules tab.
- A guest that Remove a node puts back in HA goes back stopped when HA would have started it. The gone node was never fenced, so starting it elsewhere could make two copies. Start it once the old node is unplugged or off.
- If a plan says no node can take a guest because of a rule, change the rule on the Rules tab, or choose Shut down for that guest in the run.
- When Proxmox refuses a rule, BossMox shows its reason. Two rules that contradict each other (one guest kept on node1 only and on node2 only) are refused.

## Proxmox's own page

[High availability: rules and groups](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
