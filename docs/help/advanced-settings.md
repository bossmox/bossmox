# Advanced settings

## What it does

The Settings tab of a VM or container shows the common choices in plain words. **Advanced: every other Proxmox option** opens the rest: the settings Proxmox has that BossMox doesn't give a screen of its own, with Proxmox's own names and help.

The list comes from Proxmox's own description of its settings, which BossMox carries for the Proxmox version it was built against. Every value is checked against that description before it's sent.

## How to use it

1. Open the guest, go to Settings and open **Advanced**.
2. Change what you need. A blank field means Proxmox's default.
3. Fields made of several parts show each part on its own.
4. Press **Save changes** at the bottom. The common settings and the advanced ones are saved together.

## What BossMox checks first

- Each value must match what Proxmox accepts: numbers within range, choices from the list, text in the right shape. A value that doesn't is refused with the field's name.
- Some settings aren't offered here: ones that have their own screen in BossMox (disks, network cards, boot order, cloud-init, devices), ones that run code on the node (`hookscript`, `args`), and ones that can't be changed after a guest is made.
- Not offered yet: settings whose values BossMox can't check yet (`watchdog`, `rng0`, `smbios1`, `amd-sev`, `intel-tdx`) and numbered ones with no screen (`serial`, `parallel`, `numa`, `virtiofs`). Use Proxmox's own screens for those for now.
- The change runs with your own Proxmox sign-in, so Proxmox's permissions apply.

## If something goes wrong

- Proxmox checks again and may refuse a combination BossMox can't know about. Its reason is shown.
- Some settings only take effect after the guest is shut down and started. Proxmox keeps them as waiting changes until then.
- If a setting stops a VM starting, change it back here: the old value is what Proxmox showed before you saved.

## Proxmox's own page

[Virtual machines: settings](https://pve.proxmox.com/pve-docs/chapter-qm.html)

[Containers: settings](https://pve.proxmox.com/pve-docs/chapter-pct.html)
