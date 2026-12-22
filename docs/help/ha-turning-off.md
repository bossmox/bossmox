# Turning off a guest HA looks after

## What it does

HA keeps each protected guest the way it was last asked to: running, or off. A guest set to keep running that goes off without HA being told, which is what a shutdown from inside the guest does (Start, Shut down in Windows, or `poweroff` in Linux), is started again by HA within seconds. That's HA doing its job: from where it stands, the guest went down on its own.

So to switch off a protected guest and have it stay off, tell HA. BossMox does that for you:

- **Turn off** in the guest's **High availability** section, and in the High availability app, asks HA to shut the guest down properly and keep it off until it's turned on again. You pick how long HA waits: 1, 3, 10 (the default) or 30 minutes. If the guest hasn't shut down by then, HA cuts its power, and anything unsaved is lost. A Windows guest installing updates as it shuts down can need the longer waits.
- **Shut down** at the top of a protected guest's page, and **Force off** under **Power** beside it, also go through HA. Shut down waits HA's own minute before it cuts the power, so for a guest that may take longer, use Turn off.
- **Pause HA** has HA leave the guest alone, for work that needs it off for a while or needs shutting down from inside. It can then be shut down any way, have hardware added (a TPM for Windows 11, say) and be started again, and HA won't step in. While HA is paused, HA also won't start it on another node if its node fails, so resume it when you're done.

## How to use it

1. To switch it off: open the guest and press **Turn off** in its High availability section (or **Shut down** at the top). It stays off until you press **Turn on** or **Start**.
2. To work on it: press **Pause HA**. The badge says "HA: paused". Do the work, then press **Resume HA**. HA takes the guest back as it is then, read from the guest itself: running, so HA keeps it running, or off, so HA keeps it off. Resuming never starts a guest you left off.
3. Changes that wait for a restart, like a new TPM or processor type, say so at the top of the guest's page (on its Hardware and Settings tabs), with **Turn off** and **Pause HA** beside them when the guest is protected.

## What BossMox checks first

- **HA started it again:** when HA starts a guest that nobody asked to start in the last day, the guest's page shows when and on which node, above the buttons to turn it off properly. BossMox reads this from Proxmox's task lists: a start by HA's own service (its log says so, which tells it apart from root starting the guest by hand) with no request for it in the two minutes before. It says "again" only when HA itself had the guest running before. When BossMox can't see what came before the start, it says so in plainer words, since protecting a guest that's off or turning its HA setting on looks the same. Nothing shows while HA is paused or keeps the guest off.
- **What HA did:** the High availability app's **What HA did** tab lists the last 7 days: starts nobody asked for, guests started on another node after theirs stopped answering, moves HA made on its own, starts, moves and shutdowns that failed, what people asked HA to do through Proxmox, and starts and shutdowns people did themselves while HA was paused. A move asked for with **Move** leaves no request in Proxmox's tasks, so it's listed as HA's move, from one node to the other. Each has its Proxmox log.

## If something goes wrong

- A guest that hasn't shut down when its wait is up is powered off by HA.
- If a task list can't be read, for a node that's offline, the What HA did tab and the guest's notice say which node is missing. A node with more tasks than BossMox reads at once (1,000) is named too: its oldest may be missing.
- A guest HA tried to start more times than its **Limits** allow is left in an error state: Health check has **Fix this**.

## Proxmox's own page

[High availability: resource states](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
