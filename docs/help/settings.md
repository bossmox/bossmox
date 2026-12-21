# Settings

## What it does

**Settings** holds the cluster settings BossMox recommends, where alerts go, and what keeps the cluster going when a part of it fails. Most of what it changes are Proxmox's own settings, read fresh each time you open it and kept nowhere in BossMox. So they apply however you manage the cluster, and Proxmox's own screens show the same values.

It has four sections.

**Recommended settings.** Each row is a switch with what it does and why, and a tag: "Recommended on", "Recommended off" or "As recommended". A row with no tag means BossMox doesn't lean either way. The top line counts how many are set the way BossMox recommends.

- **VM moves use their own network**: Proxmox's Migration setting. Keeps live moves off the cluster heartbeat's only network.
- **Limit how fast moves run**: a speed limit for every move. Type any whole number from 1 to 10,000 MB/s, or press 25, 50, 100 or 250.
- **HA moves its guests before a node shuts down**: Proxmox's HA shutdown policy, Migrate. Recommended when HA manages any guest.
- **Running guests start again after a node restart**: Start at boot for every running guest.

The first three show on clusters with two or more nodes.

**Alerts.** Where a message goes when something fails: phone push through ntfy, email through an Outlook or Microsoft 365 account, Discord, Slack, Microsoft Teams or Gotify. **Send a test** checks it arrives.

**Redundancy.** On a cluster:

- **Tie-breaker vote**: for a cluster with an even number of nodes, a small machine outside the cluster gives the deciding vote, so the cluster keeps its majority with one node down.
- **Backup network for the heartbeat**: offered when every node has a second network on its own port.
- **Guests HA keeps running**: how many guests HA protects, with a button that opens the **High availability** app, where each one is listed with its buttons.

**Supporting BossMox.** A link to sponsor the project on GitHub.

## How to use it

Open **Settings** from the desktop and flip a switch. Every flip asks first and names exactly what will change. Changing the network or speed while a switch is on asks too. **Read again** reads the settings fresh from Proxmox.

**Start at boot** only switches on from here. To turn it off for one guest, use that guest's page.

## What BossMox checks first

- The cluster switches need the Sys.Modify permission on `/` in Proxmox. Without it they show locked, with that reason.
- The heartbeat's networks are never offered for moves.
- Each switch changes only its own part. The move network keeps the move type, secure or insecure. The speed limit keeps any other limits, such as restore or clone. The HA switch keeps the other HA settings.
- Setting up the tie-breaker or the backup heartbeat network needs a root@pam sign-in. Both are confirmed by typing the cluster's name.
- Changing alerts needs the Mapping.Modify permission on `/mapping/notifications` in Proxmox.

## If something goes wrong

- "BossMox couldn't tell which networks the nodes share" means a node is offline or a heartbeat address is a name rather than a number. BossMox moves one VM at a time until it can tell.
- If the backup heartbeat network doesn't connect on every node within a minute, BossMox puts the old heartbeat file back and says what it saw.
- A tie-breaker shown as "Not connected" doesn't count. Check the vote machine is on and reachable on port 5403.
- If a change didn't take, **Read again** shows what Proxmox has now.

## Proxmox's own page

[datacenter.cfg: migration, bwlimit and ha settings](https://pve.proxmox.com/pve-docs/datacenter.cfg.5.html)

[High availability](https://pve.proxmox.com/pve-docs/chapter-ha-manager.html)
