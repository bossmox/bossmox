# Turning off a guest HA looks after

## What it does

HA keeps each protected guest the way it was last asked to: running, or off. A guest set to keep running that goes off without HA being told, which is what a shutdown from inside the guest does (Start, Shut down in Windows, or `poweroff` in Linux), is started again by HA within seconds. That's HA doing its job: from where it stands, the guest went down on its own.

So to switch off a protected guest and have it stay off, tell HA. BossMox does that for you:

- **Shut down** and **Force off** on a protected guest's page go through HA. HA shuts it down and keeps it off until it's started again.
- **Turn off** in the guest's **High availability** section, and in the High availability app, does the same.
- **Pause HA** has HA leave the guest alone, for work that needs it off for a while or needs shutting down from inside. It can then be shut down any way, have hardware added (a TPM for Windows 11, say) and be started again, and HA won't step in. While HA is paused, HA also won't start it on another node if its node fails, so resume it when you're done.

## How to use it

1. To switch it off: open the guest and press **Turn off** in its High availability section (or **Shut down** at the top). It stays off until you press **Turn on** or **Start**.
2. To work on it: press **Pause HA**. The badge says "HA: paused". Do the work, then press **Resume HA**. HA takes the guest back as it is then: running, so HA keeps it running, or off, so HA keeps it off. Resuming never starts a guest you left off.
3. Changes that wait for a restart, like a new TPM or processor type, say so on the guest's page, with **Turn off** and **Pause HA** beside them when the guest is protected.

## What BossMox checks first

- **HA started it again:** when HA starts a guest that nobody asked to start, the guest's page shows when and on which node, with the buttons to turn it off properly. BossMox reads this from Proxmox's task lists: a start by HA with no request for it in the two minutes before.
- **What HA did:** the High availability app's **What HA did** tab lists the last 7 days: starts nobody asked for, guests started on another node after theirs stopped answering, moves HA made on its own, starts that failed, and what people asked HA to do. Each has its Proxmox log.

## If something goes wrong

- A guest that won't answer a shutdown keeps running; Force off cuts its power through HA.
- If a task list can't be read, for a node that's offline, the What HA did tab says which node is missing.
- A guest HA tried to start more times than its **Limits** allow is left in an error state: Health check has **Fix this**.

## Proxmox's own page

[High availability: resource states](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
