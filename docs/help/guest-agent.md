# The guest agent

## What it does

The QEMU guest agent is a small program inside a VM that lets Proxmox talk to the system running in it. With it running, a VM's Overview shows:

- its addresses,
- the system inside and the name it gives itself,
- how full each of its own disks is, as the system inside sees them.

And two buttons work:

- **Reset a password** sets a new password for an account inside the VM, such as root or Administrator, without anyone signing in. Use it when a password is lost.
- **Free unused space** tells the VM's storage which parts of its disks the system inside no longer uses, so thin storage (LVM-thin, ZFS, Ceph, qcow2 files) can take that space back.

## How to use it

1. Install the agent inside the VM: `apt install qemu-guest-agent` on Debian or Ubuntu, `dnf install qemu-guest-agent` on Fedora or Rocky, `apk add qemu-guest-agent` on Alpine, or the virtio-win guest tools on Windows. Start it, or restart the VM.
2. Turn on **The guest agent is installed inside it** in the VM's Settings. A VM's Overview offers a button for this when it's off.
3. Shut the VM down and start it once, so Proxmox connects the agent.

Then, on the VM's Overview:

- **Reset a password**: type the account's name and the new password twice, then press Reset password.
- **Free unused space**: press it and confirm. The VM keeps running.

## What BossMox checks first

- The account name is checked for its shape, and the reset is tied to the VM the dialog was opened for. The password is 5 to 1024 characters on one line.
- The password goes to Proxmox and on to the agent. It's never written to BossMox's log, which records only whose password was reset.
- Each runs with your own Proxmox sign-in, so Proxmox checks your rights for that VM's guest agent. The permission names differ between Proxmox versions; if one is refused, Proxmox's message names what's missing.

## If something goes wrong

- If the Overview still says the address is unknown, either the setting is off or the program inside isn't running. Check both, and that the VM was started again after the setting changed.
- The account has to exist already. The agent doesn't make new ones.
- Freeing space only helps on disks with **discard** turned on, on storage that can take space back. On other storage it does nothing harmful.
- Some agents (older Windows ones especially) don't answer every question; the Overview shows what came back.

## Proxmox's own page

[The QEMU guest agent](https://pve.proxmox.com/wiki/Qemu-guest-agent)
