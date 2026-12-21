# 57. High availability in one place, and on each guest

Date: 2026-12-21. Status: accepted. Ships in 0.3.9.

## Context

Rocky, adding a TPM to a Windows VM on Maverick so it could go to Windows 11, shut it down from inside Windows, "what I would normally do ... I think that's what most people would do". It kept coming back on. The guest was in HA, which keeps a guest in the state it was last asked for, so HA started it again. Nothing on the VM said it was under HA, and "finding how/where to manage this is rough".

BossMox had a "Keep this guest running" switch on the VM's Overview (ADR 0036), a list in Settings → Cluster, and HA handling inside runs. It had no way to turn an HA guest off through HA, pause HA for one guest, move one through HA, change its limits, protect several at once, edit rules, see HA's status per node, or see what HA did.

Lab, Proxmox VE 9.3.1, 2026-12-21 (`tools_039/` in the project notes):

- The lab BossMox VM (vm:100, HA started) powered off from inside by its own `poweroff`: HA's local service started it again 4 s later. The only trace is a `qmstart` task by root@pam and `pve-ha-lrm: starting service vm:100`; no request task before it.
- Proxmox's own shutdown call on that guest (what BossMox's Shut down sends) answers "Requesting HA stop", makes a `hastop` task by the caller, then `qmshutdown` by root@pam; the HA resource's state becomes `stopped` and it stays off. Start likewise makes `hastart` then `qmstart`.
- HA state `ignored`: the guest powered off from inside stayed off; a plain start worked; HA reports it as `ignored`, with no CRM state.
- `/cluster/ha/status/current` gives per guest `request_state`, `crm_state`, `state`, `max_restart`, `max_relocate`, `failback`; per node the LRM's status line and its maintenance flags; the manager's node and whether its timestamp is old.

## Decision

1. **A High availability app** holds everything HA: its status (quorum, manager node, each node's local HA service, armed or not, the shutdown policy, changeable), every protected guest with what HA keeps it doing and what it is doing, per-guest actions, protect several at once, the rules (Proxmox 9: node-affinity and resource-affinity, add / change / delete; Proxmox 8: groups shown), and what HA did lately. Settings → Cluster links to it.
2. **On the guest:** a badge in the header and the list, and an HA panel in place of the switch, with the same actions. Shared code sits in `features/`, so the app and the VM screen draw the same buttons (ADR 0046 walls).
3. **The actions, in HA's own terms:**
   - *Turn on* / *Turn off*: the resource's state `started` / `stopped`. HA does the start or the clean shutdown.
   - *Pause HA*: state `ignored`. HA leaves the guest alone; anything can be done to it, in any way, until *Resume HA*. Resume sets `started` if the guest is running and `stopped` if it is off, so resuming never starts a guest someone switched off on purpose.
   - *Move*: HA's own migrate (live for a VM), or relocate (stop here, start there) when asked.
   - *Limits*: `max_restart`, `max_relocate`, comment.
4. **"HA started it again"** is read from the task lists, which Proxmox keeps for every node with no extra permission: a start of an HA guest by HA's local service (`qmstart` / `vzstart` by root@pam) with no request task for it (`hastart`, `hamigrate`, `harelocate`) in the two minutes before is a start nobody asked for. If the guest last ran on another node, HA started it there after that node stopped answering; otherwise it was found switched off while HA was keeping it running. A move by HA with no request before it is HA's own move (shutdown policy, rule, failback). The VM shows the latest unasked start from the last 24 hours, above the panel's *Turn off* and *Pause HA*. The app lists all of them for 7 days.

   **After the review (2026-12-21):** root@pam is both HA's service and a person, so the user alone can't tell them apart. Every task HA's service runs has `task started by HA resource agent` in its log (lab, Proxmox VE 9.3.1); root's own start of a paused guest hasn't. BossMox reads that line for root@pam's starts and stops (the newest 60). Every task of the guest, anyone's, says where it runs and whether it was last started or stopped; tasks are read from a month before the guest's day (two days before the app's week) so that's known. A start after a known running state is *restarted*; with nothing known it's *unasked-start*, said neutrally, since protecting a guest that's off looks the same. An HA move asked through the API leaves no request task, so a move's own shutdown and start (matched by guest, node and time, with 15 s for node clocks) are folded into one *moved* event, from the move task's node to the start's. HA's shutdown cuts the power when its timeout is up (60 s by default; `terminating now with SIGTERM`), so Turn off offers 1, 3, 10 (default, Rocky) or 30 minutes and sends it as `timeout`.

   **Second review (2026-12-21):** an unasked start is *restarted* only when HA's own start (or HA's move that shut it down and started it) came last, so a guest a person started and then protected isn't called "again". The cost: a guest protected while running, then shut down inside, gets the neutral words the first time, since Protect leaves no task. The log is read for the window's root@pam starts, stops and moves plus each guest's last start or move before it. A person's own start or stop is listed as theirs, except root@pam's while a node's list is missing (it may be a live move's start whose move isn't in view). Failed HA moves and stops are listed, and a failed stop doesn't settle the notice.
5. **Warnings where it bites:** Shut down and Force off on an HA guest say BossMox turns it off through HA so it stays off, and that a shutdown from inside the guest doesn't. "Waiting for a restart" and the dialogs for changes that only take effect after a restart (TPM, EFI disk, processor, and so on) say that HA will start the guest again on its own if it's shut down from inside, and offer Turn off or Pause HA.

## Consequences

- A guest left paused stays out of HA's care until someone resumes it; the badge and the app say "paused" so it isn't forgotten.
- The "started again" reading is inferred from tasks. A start done on the node's console with `qm start` on an HA guest still goes through HA (a request task), so it is not mistaken; a task list that has rotated away loses the history.
- Rules are edited with Proxmox's own fields, checked against its schema before sending; Proxmox's refusal is shown in words.
