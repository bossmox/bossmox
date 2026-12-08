# 0047: Add a node after setup

**Date:** 2026-12-08. **Status:** accepted for building (#38). Plan: 0.3.4 item 2.

## Context

The setup wizard can add nodes to a new cluster, but after setup there is no way to grow the cluster in BossMox: the person has to go to Proxmox. The design was written and reviewed for 0.3.3 and moved to 0.3.4. One question was left: how BossMox trusts a node it has never seen before it hands that node the cluster's root password, which Proxmox's join needs.

The review's answer was to have the person read the node's certificate fingerprint on its console and paste or type it into BossMox. That assumes someone is at the node. Rocky: "most people don't stand at new nodes - they install the software - get the management IP and go to their computer to do the rest".

## Decision

- **Add a node is done from the person's computer, the way the setup wizard does it.** BossMox reads the new node's certificate and shows its name and fingerprint, then signs in to it with the root password set at install. It checks the node is fresh: not in a cluster, no guests, a name no cluster node has, the cluster's major version. Only then does it ask for the cluster's root password, saying it goes to that node for the join. Both passwords are dropped when the join call returns.
- **What this protects against:** a wrong address (a typo, an old address, another machine). Nothing sensitive is sent until the node has proved it knows its own root password and looks like a node just installed.
- **What it doesn't:** someone already on the management network posing as the node and relaying to it. Proxmox's own join from its web screen has the same exposure. The dialog says to do this only on a network you control. Comparing the fingerprint stays possible, and the dialog says where Proxmox shows it, but it isn't required.
- **The rest follows the reviewed design:** root@pam only; refused while a run, move or upgrade is going; heartbeat links passed for every network the cluster uses; a cluster with a tie-breaker refused until proven on the lab; storages the new node won't see listed before the join; the node added to BossMox's own list live, after its certificate checks out against the cluster's CA, with a Health item to add any node BossMox doesn't list.
- **Where the code goes** (ADR 0046): the join checks move out of `src/wizard.ts` into one server file the wizard and the app share; the page side lives in `apps/nodes/`.

## Consequences

- One fewer reason to open Proxmox.
- The trust step is the wizard's, which the 0.3.3 design review called weak against a deliberate attacker. That is accepted here for the reason above, and recorded so a later reader doesn't take it for an oversight.
- Removing a node is a separate item.
