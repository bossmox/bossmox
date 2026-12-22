# Pause, hibernate and resume a VM

## What it does

**Pause** freezes a running VM where it is. It stays in the node's memory and does nothing until you resume it, and its programs carry on exactly where they stopped. Use it to free the processor for a moment, or to hold a VM still while you look at something.

**Hibernate** saves the VM's memory to its storage and switches it off. It uses no memory on the node until you resume it, and it comes back with everything still open. Use it before a long break, or to free the node's memory without shutting the system inside down.

**Resume** brings either one back. A hibernated VM's page says Hibernated, and its Start button is called Resume.

Containers can't be paused or hibernated from BossMox: Proxmox's container checkpointing is experimental and failed on our test cluster.

## How to use it

1. Open the VM in VMs and Containers.
2. Choose **Power** at the top of its page, then **Pause** or **Hibernate**. BossMox asks first and says what each does.
3. Press **Resume** when you want it back.

To do it to several VMs at once, use **Select** in the list (see "Several at once").

## What BossMox checks first

- Only VMs are offered these choices, and only when they're in a state that can take them: Pause on a running VM, Resume on a paused or hibernated one.
- The server checks again that it's a VM, so a container request is refused with a plain reason.
- Each one runs with your own Proxmox sign-in, so Proxmox's permissions apply.

## If something goes wrong

- Hibernating needs room on the VM's storage for its whole memory. If there isn't any, Proxmox refuses and the task shows why.
- A VM with a device passed through to it, or some other hardware Proxmox can't save, can't be hibernated. Proxmox says so in the task.
- A paused VM's clock stops too. Most systems put it right by themselves once resumed.

## Proxmox's own page

[Virtual machines: suspend and hibernate](https://pve.proxmox.com/pve-docs/chapter-qm.html)
