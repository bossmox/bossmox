# What a VM starts from

## What it does

A VM tries its disks, disc drives and network cards in an order each time it starts, and starts from the first one that works. **Starts from** on its Hardware tab shows that order.

Two buttons are for one start only, without changing the order:

- **Boot menu** (under **More** at the top of a stopped VM's page) starts it straight into its firmware's boot menu and opens the console, so you can pick a disc or the network this once.
- **Force BIOS** (in a running VM's console) restarts it into the same menu.

## How to use it

To change the order:

1. On the VM's Hardware tab, under Starts from, press **Change the order**.
2. Tick what it may start from. Use the arrows to put them in order, top first.
3. Press **Save order**. It takes effect at the next start.

To start from something else once:

1. Shut the VM down and choose **More**, then **Boot menu**, or press **Force BIOS** in its console while it runs.
2. In the menu, pick the device with the arrow keys and Enter.

## What BossMox checks first

- Only the VM's own disks, disc drives, network cards and passed-through devices can be in the order, each once. The cloud-init drive isn't one.
- At least one has to be ticked.
- Force BIOS restarts the VM at once, like a reset button, so it asks first.

## If something goes wrong

- A VM made in an older Proxmox may have the old-style order. BossMox shows "Proxmox's old default" and saving writes the new style.
- If the menu doesn't appear, the VM may have started past it. Press Force BIOS again from the console.
- A UEFI VM shows its own menu ("Please select boot device"); a BIOS VM shows "Select boot device" with numbers.

## Proxmox's own page

[Virtual machines: boot order](https://pve.proxmox.com/pve-docs/chapter-qm.html)
