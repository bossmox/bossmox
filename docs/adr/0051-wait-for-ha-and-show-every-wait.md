# 0051: Wait for HA after a restart, and show every wait as a bar

**Date:** 2026-12-11. **Status:** accepted. Plan: 0.3.5 items A and G.

## Context

Rocky's first Update all nodes on Maverick with 0.3.4 (2026-12-10) stopped three times, once per node. Maverick's HA shutdown policy is `migrate`, the setting BossMox's own Health check recommends ("HA moves its guests before a node shuts down"). Under it, HA puts a node in maintenance as it goes down and lets it out only once HA's manager notices the node is back. That is a few seconds after Proxmox lists it online: 3 s and 8 s on Maverick, 24 s on the lab (2026-12-11). BossMox's restart wait ended at "online", so the moves home and the next node's plan both saw a node in maintenance and had nowhere to put anything.

Reproduced on the lab with 0.3.4 (2026-12-11, Restart a node on bmx8-node3 with HA guest `db` on it): the run said done at 14:23:40, HA let the node go at 14:23:55, and both guests stayed on node2 with no word in the run.

How Proxmox tells the two kinds of maintenance apart (lab, Proxmox VE 9.3): `/cluster/ha/status/manager_status` lists both as `node_status: "maintenance"`, but maintenance a person asked for (`ha-manager crm-command node-maintenance enable`, which BossMox's own Maintenance uses) also carries `node_request.<node>.maintenance = 1`. The kind HA starts on its own has an empty `node_request`.

Rocky (2026-12-11), on the scope: "any timers need a visual representation - or a percentage graph so people know what to expect".

## Decision

- **After a restart, BossMox waits for HA to let the node back** (`rebootAndWait`, `src/reboot.ts`), when HA holds it in its own maintenance: `node_status` maintenance with no `node_request.maintenance`. Up to 3 minutes, read every 3 seconds. Maintenance a person asked for is never waited out. A failed read isn't an answer: only HA's own "let go" ends the wait early (0.3.5 review). When HA's status can't be read at all (3 tries), HA doesn't list the node, or no guest is under HA (HA stops updating its status once it has nothing to look after), there's nothing to wait for.
- **HA still holding the node after 3 minutes isn't an error.** The restart worked. The run goes on to start what it shut down; the moves home aren't tried, and each guest that stays away says "HA still holds <node> in maintenance, so nothing can move onto it yet".
- **A node whose guests didn't all come home doesn't read as a plain done.** Its note names them and says Move everything back brings them home. A guest whose home is another node by now isn't counted.
- The same wait covers every caller: Update all nodes, Restart a node, Upgrade this node and the cluster upgrade.
- **Every wait is recorded as it begins,** on the run's node record (`wait`: what, since, about how long it usually takes, the most BossMox waits), and on the upgrade's job, so any browser draws the same bar, a reopened window included. The waits: the restart, HA letting the node back, a node shutting down; and the steps of the longer jobs that wait on something bounded: Add a node (the new node coming online), Remove a node (HA letting go of a guest), the backup heartbeat link (every node connecting) and Shut down everything (each step's task or check). Those steps carry their own `wait`, and every step list on the page draws it the same way. Where nobody knows the usual time (Shut down everything's steps), the bar counts to the most BossMox waits and says "Still waiting" past it. A restart's "usually" is that node's last measured restart (asked to online), kept in moves.json `restartMs`; 2½ minutes before the first.
- The page draws each wait as a bar with a percentage and the time so far against what to expect. Past the usual time it says it's taking longer than usual, against the limit, so a full bar never reads as stuck.
- Health check's text for the HA setting says runs wait for HA after a restart.

- **Past the wait** (0.3.5 review): an HA guest started for the run counts as started wherever HA runs it, since HA won't run it on a node it holds. Move everything back pressed by hand onto a node HA still holds says so and moves nothing. A restart time is kept only when it's sane (5 s to 20 min), so a clock jump can't set the next "usually".
- **Step waits** (Add a node, Remove a node, backup heartbeat link, Shut down everything): each wait replaces the last, so the limit shown is the one under way, and waits saved on a record are dropped when BossMox loads it after a restart.

## Consequences

- An update run on a cluster with HA's `migrate` policy finishes in one go.
- A restart takes a few seconds to half a minute longer on such clusters.
- A wait shows by itself what to expect; the second restart of a node is the first with a measured estimate.
