# 55. Three frames: a list engine, settings from Proxmox's schema, several at once

Date: 2026-12-14. Status: accepted. Ships in 0.3.7 (VMs and containers).

## Context

Through 0.3.6 BossMox hand-built every screen and every server action, and covered 162 of Proxmox's 716 API operations. Of the 545 left, 242 are lists of named things (add, edit, delete: firewall rules, users, roles, device mappings, pools, SDN), 176 are read-only views, 98 are one-off actions and 29 are settings pages. Built one at a time, that is more than a year of work. Rocky (2026-12-14): use the 80/20 rule, "get framing done so that it doesn't take us a year".

Proxmox publishes a schema for every operation (`apidoc.js`): each field's type, range, pattern, allowed values, default and description. The VM settings call alone describes 88 fields. Fields that pack several values into one string (`virtio,bridge=vmbr0,tag=5`) are described too, as a list of sub-fields.

## Decision

Three reusable pieces, built in 0.3.7 because VMs and containers need all three:

1. **A pinned copy of the schema.** A dev script (`dev/pve-schema/`) extracts the fields for the paths BossMox describes into `src/pve-schema.ts` (generated), with the Proxmox version it came from. BossMox never reads the schema from a live node: a Proxmox update changes what BossMox accepts only when the script is re-run and the diff reviewed.
2. **One field check.** `checkField` checks a value against its schema entry (type, range, pattern, length, allowed values, and each sub-field of a packed string). A field with a named format BossMox doesn't know is refused, not passed through.
3. **Frame 1, the list engine.** An object type is a description: Proxmox path, ID field, which fields are shown, in what words, and which are Advanced. One read route lists and reads any described type; three actions (`object-add`, `object-edit`, `object-delete`) change it. Delete needs a confirm that names the object (rule 3). One list window on the page draws any described type.
4. **Frame 2, every option.** Guest settings keep their hand-written fields on top. An Advanced section is generated from the schema for every other field, with Proxmox's description as help. Left out of Advanced, by a list in code: fields BossMox already hand-builds (disks, network cards, passthrough), Proxmox's request controls (`digest`, `delete`, `revert`, `skiplock`, `force`), fields that run code on the node itself (`args`, `hookscript`), and one-way or create-time fields (`template`, `unprivileged`, `arch`, `lock`, `vmid`).
5. **Frame 3, several at once.** Act on many guests with one progress list, through BossMox's own run engine, one Proxmox call per guest. Proxmox 9's `/cluster/bulk-action` is not used: BossMox also runs on Proxmox 8 clusters, and one call per guest gives a result per guest.

There is still no general pass-through (`src/actions/action.ts`): only described types and described or schema-listed fields reach Proxmox, and Proxmox still checks each user's own permissions.

## Consequences

- A later feature set (firewall, users and access, pools, SDN) is mostly descriptions and wording, plus whatever is really new in it.
- New Proxmox fields appear in Advanced after a schema refresh, not on their own.
- Advanced shows Proxmox's own descriptions, which are terse. Fields people actually use get plain words and move up into the hand-written part over time.
- A bad description can expose a field it shouldn't. Descriptions are reviewed like code, and the left-out list has a test.
