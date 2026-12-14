# 54. HA moves a guest its own rule prefers on the node being restarted

Date: 2026-12-14. Status: accepted. Shipped as 0.3.6 patch 3 (ADR 0053).

## Context

On the lab, Update all nodes said Not ready: "an HA rule keeps it off" for the BossMox VM, whose rule is `node-affinity`, nodes `bmx8-node1:2,bmx8-node2:1`, not strict. It looked like a misread, since the rule allows node2. It wasn't. Proxmox VE 9.3's migrate check lists node2 and node3 as not allowed (cause `node-affinity`): while node1 is up, only the rule's top-priority online node is allowed, and a hand move fails with "resource 'vm:100' not allowed on target node 'bmx8-node2'". HA maintenance on node1 did move it to node2 (50 s), and back once maintenance ended. A run empties a node by moving guests itself, so a guest held by a priority rule could never leave.

## Decision

For update and restart runs only, with HA's shutdown policy Migrate: a guest whose only block is its own node-affinity rule is left to HA. Proxmox's restart under Migrate puts the node in maintenance and HA moves it to the rule's next priority (any other online node when the rule isn't strict and none of its nodes is up). BossMox:

- plans it as "HA moves it to X at the restart", with room checked, and kept, on every node HA may pick (on a tie HA chooses, so all of them);
- leaves it out of its own moves, and counts its room whenever it plans them, including the re-plan before each batch;
- reads the policy and the next node again right before the restart, and stops without restarting if either changed;
- after the restart (which already waits for HA to let the node back, ADR 0051), waits up to 5 minutes for HA to bring it home, and says where it is if it hasn't.

Only guests on shared storage: HA's move at the restart doesn't copy local disks. Under another policy the refusal says Migrate (Health check) would allow it. Upgrades, shutdowns and Move everything keep the old refusal.

Patch 3 also puts a BossMox update in the top bar beside the Proxmox notice (Rocky: "most people won't look in the places - especially if they have notices they want to ignore"). Not dismissable; it opens Update now. On phones it is a dot, like Proxmox's notice.

## Consequences

- A guest that arrives on the node during the run is never left to HA; it moves or stops the run as before.
- Reserving room on every tied node can refuse a plan that would have fit; that is on the safe side.
- If HA's move fails at the restart, HA's own policy decides; BossMox reports where the guest ended up, and a guest that is back running on its node counts as home even if HA restarted it there.

## Tested (lab, Proxmox VE 9.3.1, 2026-12-14)

Update 3 nodes (6977409): node1's restart moved the BossMox VM to node2 and back (Proxmox tasks qmigrate 100 both ways); BossMox kept answering through it. Restart node1 (dcd6631, and 3abc7c9 with the cache container also on node1): cache moved by BossMox, BossMox VM by HA, both home. Screen check at 1440 and 390 px: plan wording, top bar pill and its Update now window.
