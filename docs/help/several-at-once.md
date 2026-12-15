# Several at once

## What it does

Starts, shuts down, restarts, pauses, hibernates or resumes a group of guests in one go, so you don't have to open each one.

It follows each guest's start order (set in its Settings): going up, lower numbers go first; shutting down, pausing or hibernating, higher numbers go first. Guests with no order go last when starting and first when stopping. Within one order number, up to three go at a time.

## How to use it

1. In VMs and Containers, press **Select**. A tick box appears beside each guest.
2. Tick the ones you want, or use **All shown** to tick every guest that's showing (templates can't be ticked).
3. Press Start, Shut down, Restart, Pause, Hibernate or Resume. BossMox names the guests it will act on and asks once. Ticked guests that don't need it (Start on one that's already running, for example) are counted as skipped.
4. A line above the list shows how it's going. Press **Show** on it for each guest's state.

On a node's page, **All its guests** does the same for every guest on that node.

## What BossMox checks first

- Templates are left out, and so are guests that are already in the state asked for (Start skips running ones, for example).
- Containers are left out of Pause, Hibernate and Resume.
- The confirm names the guests BossMox will act on. If any of them change state between your look and your press, nothing is done and BossMox asks you to look again.
- Only one group runs at a time, and not while an update run, a set of moves, a one-node upgrade, Add or Remove a node or Shut down everything is going. Those wait for the group too.
- Each action runs with your own Proxmox sign-in, so a guest you can't control is reported, not touched.

## If something goes wrong

- A guest that fails is marked with Proxmox's reason; the others carry on.
- If Proxmox takes longer than BossMox's wait for a guest, that guest is marked "Didn't work: Proxmox is taking a long time". Proxmox may still finish it, so check it on its page.
- If you sign out part way, the guests not yet started are skipped and marked "you signed out".
- The group is only shown to the person who started it and to root.

## Proxmox's own page

[Virtual machines: start and shutdown order](https://pve.proxmox.com/pve-docs/chapter-qm.html)
