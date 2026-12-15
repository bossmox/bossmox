# USB and PCI devices for VMs

## What it does

Gives a VM a USB device plugged into a node (a backup drive, a licence dongle, a Zigbee stick) or a PCI device in it (a graphics card, a network card).

It works in two steps, the way Proxmox does it now:

1. **Name the device once** in Settings, under USB devices for VMs or PCI devices for VMs, with where it is on each node it's plugged into.
2. **Add it to a VM** from the VM's Hardware tab, by that name.

Because the VM asks for the name and not a port on one node, it can still move to any node that has the same device named. A device set straight on a node's port (from Proxmox's own screens) is shown on the VM's Hardware tab, but that VM can't move.

## How to use it

To name a device:

1. Open Settings and find USB devices for VMs or PCI devices for VMs. Press **Add a USB device mapping** (or **Add a PCI device mapping**).
2. Give it a name VMs will ask for, such as `backup-disk` or `gpu`.
3. Under Where it is on each node, pick a node. BossMox lists the devices that node has; pick one and it fills in the IDs. Press **Add another node** for each other node with the same device.
4. Press **Add**.

To give it to a VM:

1. Open the VM's Hardware tab. Under Passed-through devices, press **Add a USB device** or **Add a PCI device**.
2. Pick the device by name and press **Add device**.

**Remove** on the VM takes it off that VM only. **Delete** in Settings removes the name; VMs that use it can't start with it until it's named again.

## What BossMox checks first

- Names follow Proxmox's rules (a letter first, then letters, numbers, - and _). Each node's entry is checked against Proxmox's own description of a mapping.
- A device already on the VM isn't added twice, and a VM with all its device slots used says so.
- On a q35 VM, a PCI device is added as PCI Express.
- Deleting a name, or removing a device from a VM, needs the confirm to name exactly what you saw.
- Everything runs with your own Proxmox sign-in: naming needs Mapping.Modify, using one needs Mapping.Use on it.

## If something goes wrong

- A PCI device needs IOMMU turned on in the node's firmware and boot settings. Without it, the devices are listed with no IOMMU group, and a VM given one won't start.
- To take one node out of a mapping, press **Change**, empty every field in that node's row, and save. A mapping needs at least one node.
- A VM with a PCI device can't be moved while it runs, and can't hibernate.
- A USB device usually appears in a running VM at once. A PCI device appears after the VM is shut down and started.
- USB hubs and PCI bridges aren't offered, since they aren't devices a VM can use.

## Proxmox's own page

[Resource mappings](https://pve.proxmox.com/pve-docs/chapter-qm.html#resource_mapping)

[PCI passthrough](https://pve.proxmox.com/wiki/PCI_Passthrough)
