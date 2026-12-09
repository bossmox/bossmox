# 0050: Shut down everything

**Date:** 2026-12-09. **Status:** accepted for building. Plan: 0.3.4 item 4b. Design from `PLAN_0.3.3.md` section B (moved to 0.3.4 on 2026-12-03) and the 0.3.3 review notes.

## Context

Powering off a whole cluster has two dangers Proxmox's docs describe: HA moves guests away from a node that's shutting down, so guests chase each other between nodes; and a node that loses the majority while HA is active resets itself through its watchdog. BossMox adds a third problem: it runs in one of the cluster's VMs, so it can't be there to bring things back unless it starts first and without shared storage.

Rocky's rule (2026-12-03): BossMox's node goes last; BossMox's VM comes out of HA; its disks go to the node's own storage if needed; the node shuts itself down after BossMox's VM stops. "Start them again" restores HA and shared storage, because BossMox's normal place is HA on shared storage.

What the lab showed (0.3.4 item 4, "Lab answers"), on Proxmox VE 9.3:
- Proxmox has a cluster-wide HA off switch, `disarm-ha`, documented for maintenance that loses the majority. It releases every watchdog. It stays disarmed through a power cycle. `arm-ha` turns it back on.
- With HA guests stopped but HA still armed, a node's HA agent kept its watchdog. Waiting for HA to go idle is not enough.
- With HA disarmed, the last node ran without the majority with no reset.
- Shutting a node down and stopping its guests don't need the majority. The last node's own shutdown stopped BossMox's VM cleanly before powering off.
- BossMox's VM with its disks on the node's own storage came back with the SAN still off, once most nodes were up.

## Decision

- **Nodes → Shut down everything,** root@pam only, confirmed with the cluster's name. Refused with the reason while anything else changes the cluster, without the majority, with Ceph, with a node offline that BossMox didn't shut down on purpose, when HA has guests and Proxmox has no `disarm-ha`, and when BossMox's VM doesn't start at boot.
- **Order:** record everything; BossMox's VM out of HA (its HA entry and every rule naming it kept in full); BossMox's disks to its node's own storage; HA guests requested `stopped`; every other guest shut down with Proxmox's `stopall` (180 s, then forced, in each guest's own shutdown order); HA disarmed; every other node shut down; BossMox's own node shut down last.
- **No root helper and no waiting job on the node.** The 0.3.3 design had BossMox power its VM off from inside and leave a job on the node to shut it down after. The lab showed the node's own shutdown already stops BossMox's VM first, without the majority, so BossMox's last call is to shut its own node down. This keeps Rocky's order (BossMox's VM stops, then its node) with nothing left running that BossMox doesn't watch.
- **Start them again,** from the record, once the majority, the nodes and the storage are back: HA armed, BossMox's disks back (leftover volumes checked by full id and deleted first), BossMox back in HA and its rules, HA guests' requested states as recorded, the other guests that were running started.
- **Every step recorded before and read back after.** A stop part way offers Finish or Start them again.
- **Where the code goes** (ADR 0046): `src/shutdown-all.ts`; the page side lives in `apps/nodes/`.

## Consequences

- A whole-cluster power-off without a root console, and without fencing.
- Guests with Start at boot turn on by themselves when their node and storage are back. BossMox lists them in the confirm instead of changing their settings.
- While HA is disarmed nothing protects HA guests. Start them again re-arms it first.
- Needs `disarm-ha` on a cluster with HA guests. BossMox checks for it in the API rather than by version (the lab has it on Proxmox VE 9.3.1, pve-ha-manager 5.2.8; the first version with it isn't checked). Clusters without it are refused with the reason when HA has guests.

## After the 0.3.4 release review

- Finish is confirmed with the cluster's name and doesn't trust steps marked done: it repeats the ones that can be (stopping guests, HA, the nodes) and refuses if BossMox's VM moved node.
- Start them again brings the guests back first and BossMox's own disks after, so an undo before BossMox restarted isn't held up by its own open cloud-init volume (kept as a note instead). It doesn't wait for a node removed from the cluster since.
- A missing HA state is never taken as armed. The plan refuses when BossMox's node list can't reach its own node, and when two running guests have BossMox's network address.
- Health check shows HA turned off for the whole cluster when there's no shutdown record to put it back, with Turn HA back on.
