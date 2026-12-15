# Cloud-init: account, keys and address for a VM

## What it does

Cloud images, like Ubuntu's or Debian's cloud images, set themselves up from a small drive Proxmox writes for them: which account to make, its password, the SSH keys allowed in, the DNS servers and each network card's address. That's cloud-init.

BossMox shows a VM's cloud-init setup on its Hardware tab, and lets you change it. This is how you change a VM's address from BossMox: a VM normally sets its own address inside, so only a VM that reads cloud-init can be given one from outside.

## How to use it

If the VM has no cloud-init drive:

1. On its Hardware tab, under Cloud-init, press **Add a cloud-init drive** and pick where to keep it.

To set it up or change it:

1. Press **Change setup**.
2. Fill in what you need: the account, a password, SSH public keys (one per line), and for each network card Automatic (DHCP), a fixed address with its network size and gateway, or Not set. DNS servers and a search domain are optional.
3. Press **Save setup**. BossMox saves it and rebuilds the drive.
4. The system inside reads it the next time the VM starts.

**What it sends** shows what Proxmox builds from the setup for the system inside: the account and keys, the network, and the machine's name and ID. Passwords aren't shown.

**Remove drive** takes the drive off. The VM keeps the setup it already has, and Proxmox keeps the settings, ready for a new drive.

## What BossMox checks first

- The account name, every SSH key line, the DNS servers and each address are checked for their shape before anything is sent. A gateway has to be on the same network as the address.
- Only what you changed is sent. An empty field clears it, except the password: an empty password field keeps the one that's set.
- IPv6 settings made in Proxmox's own screens are kept when you change the IPv4 address or set it to Not set.
- The password is never shown back and never written to BossMox's log. Proxmox's own screens show it only as stars.
- Removing the drive needs the confirm to name it.

## If something goes wrong

- Nothing changes inside until the VM starts again. Most cloud images apply a new address at that start.
- A system that wasn't installed from a cloud image usually ignores the drive.
- If the VM can't be reached after an address change, check it on its Console: the address and gateway have to fit the network its card is on.

## Proxmox's own page

[Cloud-init support](https://pve.proxmox.com/wiki/Cloud-Init_Support)
