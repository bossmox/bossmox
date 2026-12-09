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
