# 0048: Remove a node that's gone for good

**Date:** 2026-12-08. **Status:** accepted for building. Plan: 0.3.4 item 3.

## Context

When a node dies for good, Proxmox's way to take it out of the cluster is a root console: move or back up what was on it, `pvecm delnode` on another node, then delete its folder under `/etc/pve/nodes` by hand, and never start the old node again as it was. BossMox can add a node (ADR 0047) and shut one down or mark it for maintenance (0.3.3), but not remove one.

The lab (0.3.4 item 3, "Lab answers") showed what's left to handle once a node is gone:
- HA guests come back on other nodes by themselves once HA has fenced the node.
- Plain guests stay on the gone node, and Proxmox keeps reporting them as running. No API moves them: moving the config file inside `/etc/pve` is Proxmox's way.
- `DELETE /cluster/config/nodes/{node}` removes the node from corosync and works through the API.
- The node's folder, HA's record of it and BossMox's own node list all still name it afterwards.

## Decision

- **Remove from the cluster is offered only for a node that's gone:** Proxmox shows it offline and its API doesn't answer. A live node has to be emptied and shut down first, with the screens that already exist. root@pam only. Refused while any other change is going.
- **Refused with the reason:** a cluster without the majority, because Proxmox can change nothing then and lowering the expected votes could let two halves run the same guests; a cluster with a tie-breaker unless the lab proves Proxmox's way; a node with Ceph.
- **HA guests:** removal waits until HA has moved them.
- **Other guests whose disks are on storage another node sees:** each config is moved to a node the person picks, with one fixed shell line per guest. They arrive stopped. Starting them is the person's choice, with a warning that a plain guest has no fencing, so it should only be started once the old node is unplugged or off.
- **Guests with a disk on the gone node's own storage:** their disks went with the node, so restoring from backup is the only way back (Rocky agreed, 2026-12-08). BossMox keeps a copy of each config in its own records and lists them as "lost with <node>: restore from backup". The exception is a guest that Proxmox replicates to another node: its config is moved to the node holding the replica, as Proxmox's guide does after a node failure, and it comes back as of the last replication.
- **Every step is recorded before it's taken and read back after:** move configs, remove the node, remove its folder, clear HA's record if Proxmox doesn't, drop its address from BossMox's node list. A restart part way resumes.
- **Health gets an item for an address in BossMox's list that no cluster node has.** It's the other half of Add a node's unlisted-node item.
- **Where the code goes** (ADR 0046): `src/remove-node.ts`; the page side lives in `apps/nodes/`.

## Consequences

- One more thing a person no longer needs a root console for.
- BossMox runs root shell lines through a node's console, as it already does for updates and maintenance mode. The lines are fixed text with checked names and numeric ids (rule R2).
- BossMox can't prove a node is really off rather than cut off. The "gone" checks and the warning on starting moved guests are its answer; a plain guest is never started for the person.

## After the 0.3.4 release review

- Finish repeats the "gone" checks before any step up to removing the node, and is confirmed with the node's name. A node that came back can't have its guests' settings moved or be removed as a member.
- Discard sets a stopped removal aside while the node is still a member (typed name, audited). What was done stays done.

## Guests HA froze on the gone node (2026-12-09, Rocky chose this over leaving it out of 0.3.4)

**Found on the lab (Proxmox VE 9.3):** a node that went down while HA was turned off (Shut down everything) stays "unknown" once HA is back on. HA never fences it, and its HA guests stay "freeze" there for good. "Removal waits until HA has moved them" waited forever. More lab facts:

- With HA on, deleting the guest's HA entry makes HA drop it in about 10 s.
- With HA off, the delete never finishes.
- An entry added back before HA dropped the old one stays frozen on the dead node, even after the config moved.
- Deleting an entry takes the guest out of every rule, and deletes rules left empty.
- Proxmox refuses to create a resource-affinity rule with fewer than two guests.

**Decision:**

- With HA off or still turning on, the plan refuses and says to turn HA back on (Health check).
- With HA on, each frozen guest gets two steps. First: take it out of HA, wait until HA lets go (90 s at most), and move its config. Second, saved separately so a move never runs twice after HA owns the guest again: put back its HA entry and rules.
- A frozen guest lost with the node is taken out of HA, and its HA settings are kept with its other settings.
- **A guest HA would start goes back stopped.** The gone node was never fenced, and starting the guest elsewhere could make two copies. The person starts it once the node is off. Shut down everything's guests were already set to stopped, and Start them again starts them.
- Discard puts every guest it took out of HA back in. It uses the guest's state as it was only when the node is back on; otherwise stopped.
- Start them again waits while a stopped removal holds guests out of HA.
- The read and put-back of an HA entry with its rules is one helper (`src/ha-entry.ts`), shared with Shut down everything.

**Not taken:** leaving it to HA (it never acts), and releasing 0.3.4 with an honest "remove it in Proxmox" message (Rocky: "I think A is the correct way").
