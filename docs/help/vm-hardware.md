# A VM's hardware: disks, cards and other devices

## What it does

The parts of a VM people change most can be changed from its Hardware and Settings tabs, without Proxmox's own screens. Rarer options (a disk's serial number or WWN, byte-rate limits) are still set in Proxmox:

- **A disk's options:** write cache, discard (so thin storage gets freed space back), showing it as an SSD, its own IO thread, whether backups and replication include it, read-only, and speed limits.
- **Detach, attach and change bus:** take a disk off the VM and keep it as an unused disk, put an unused disk back on any bus, or move a disk from one bus to another (SCSI, VirtIO block, SATA, IDE).
- **Network cards:** the model, MAC address, network, VLAN or trunk, firewall switch, disconnected, speed limit, queues and MTU.
- **Disc drives:** add another drive or remove one. **Change disc** puts in or takes out a disc.
- **EFI disk and TPM:** UEFI keeps its settings on the EFI disk; Windows 11 and BitLocker keep their keys in the TPM.
- **Serial ports**, with a console BossMox can open, and **shared folders** from the node (virtiofs).
- **Display:** its type, video memory and clipboard sharing. For a VM with a SPICE display, **Console** at the top of its page becomes a menu, and its **SPICE viewer** opens the VM in virt-viewer.
- **Processor flags** and **System information (SMBIOS)** on the Settings tab, and **Processor types of your own** in Settings.

## How to use it

Disks, on the VM's Hardware tab:

1. **Options** opens the disk's options listed above. Speed limits and the less common options are folded away until you open them. Change what you need and press **Save**.
2. **Detach** takes the disk off and keeps it, with its data, under Unused disks. **Attach** there puts it back on the bus you pick. **Erase** there deletes it for good. The disk's own **Remove** button erases it too: it asks you to type `erase` first.
3. **Change bus** needs the VM shut down. The disk keeps its data and its place in what the VM starts from. Options the new bus doesn't have (SSD on VirtIO block, for one) are dropped: each bus in the dialog's list says which it would drop, before you press Change bus.

Network cards: **Change** on the card. A new model or MAC looks like a new card to the system inside, so it may need its address set again.

Other devices, on the Hardware tab under Other devices:

1. **Add an EFI disk** or **Add a TPM**, and pick where to keep it. They're made the way Create makes them: the EFI disk with Microsoft's Secure Boot keys enrolled. Switching a VM to UEFI in Settings also adds an EFI disk by itself, but without the keys enrolled, so Secure Boot starts off. **Erase** on either needs the VM shut down.
2. **Add a serial port** gives the VM a serial port, from its next start. Once it has started with the port, **Open console** on the port opens a text console; press Enter if nothing shows. The system inside has to have a console on that port (Linux: `console=ttyS0`).
3. **Share a folder** gives the VM a folder from the node. Name the folder first in Settings, under Shared folders for VMs, with where it is on each node. Inside, mount it by its name: for a folder named media, `mount -t virtiofs media /mnt/media`. Windows needs the VirtIO drivers and WinFsp.
4. **Display Options** sets the display type, video memory and clipboard sharing.

On the Settings tab:

1. **Processor flags** turns each flag on, off or leaves it to the processor type: nested virtualization, AES, and the Spectre and Meltdown fixes among them.
2. **System information (SMBIOS)** sets the maker, product, version, serial number, SKU and family the system inside reads. Some software checks these. The VM's UUID isn't changed.
3. **Processor types of your own** (in Settings): a processor type with the flags you choose, made once. Every VM can pick it in Processor type: one named fleet shows as `custom-fleet`. It's a way to give every VM the same processor on nodes of different ages.

SPICE: set Display to SPICE (qxl) in Settings, shut the VM down and start it. Choosing **Console**, then **SPICE viewer**, then downloads a file that virt-viewer (Remote Viewer) opens.

## What BossMox checks first

- Each change sends only the parts you changed, and keeps everything else in that device's line exactly as Proxmox has it. If the device changed since BossMox showed it, nothing is saved and you're asked to look again.
- Every value is checked against Proxmox's own rules for it before it's sent.
- A boot disk can't be detached, and changing a bus needs the VM shut down.
- Erasing an EFI disk or TPM needs the VM shut down and you to type `erase`. Detaching keeps the data; Erase and a disk's Remove delete it.
- A MAC address that can't be used on a card (an odd first number) is refused, and so is clearing it: a new MAC would break any DHCP reservation for the card. A card's network has to be one of its node's bridges.
- SMBIOS text is written the way Proxmox reads it (base64), so spaces and punctuation are fine.
- Processor flags need a processor type. A VM with none set runs as Proxmox's default (kvm64 on most nodes), so that default is what's written with the flags, and the processor stays the same.
- The SPICE file carries a one-time ticket that works for about 30 seconds. It goes to your browser only, never to a log.

## If something goes wrong

- Most disk and device changes wait until the VM is shut down and started again. The line at the top of the VM's page says when something is waiting for a restart.
- A flag the node's processor doesn't have stops the VM from starting. Set it back to "As the processor type has it".
- A VM that won't start after a bus change usually lacks the driver for the new bus inside (Windows and VirtIO, most often). Change the bus back.
- SPICE: the file points the viewer at the node's cluster address, so the computer running the viewer has to reach that address on port 3128. A cluster with its own network for cluster traffic may need the viewer's computer on that network too. Open the file within 30 seconds of downloading it.

## Proxmox's own page

[QEMU/KVM virtual machines](https://pve.proxmox.com/wiki/Qemu/KVM_Virtual_Machines)
