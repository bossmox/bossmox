# Several at once

## What it does

Starts, shuts down, restarts, pauses, hibernates or resumes a group of guests in one go, so you don't have to open each one.

It follows each guest's start order (set in its Settings): going up, lower numbers go first; shutting down, pausing or hibernating, higher numbers go first. Guests with no order go last when starting and first when stopping. Within one order number, up to three go at a time.

## How to use it

1. In VMs and Containers, press **Select**. A tick box appears beside each guest.
2. Tick the ones you want, or use **All** to tick every guest that's showing.
3. The bar at the bottom offers what the ticked guests can do. Press one. BossMox asks you to confirm with the number of guests.
4. A line under the list shows how it's going. Press it for each guest's state.

On a node's page, **All its guests** does the same for every guest on that node.

## What BossMox checks first

- Templates are left out, and so are guests that are already in the state asked for (Start skips running ones, for example).
- Containers are left out of Pause and Hibernate.
- The number you confirm must be the number of guests the server would act on, so nothing changes under you.
- Only one group runs at a time, and not while an update run, a set of moves, Add or Remove a node or Shut down everything is going.
- Each action runs with your own Proxmox sign-in, so a guest you can't control is reported, not touched.

## If something goes wrong

- A guest that fails is marked with Proxmox's reason; the others carry on.
- If a guest takes longer than BossMox's wait for it, it's marked as still going. Check it on its page.
- The group is only shown to the person who started it and to root.

## Proxmox's own page

[Virtual machines: start and shutdown order](https://pve.proxmox.com/pve-docs/chapter-qm.html)
