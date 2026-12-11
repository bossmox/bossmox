# When guests stay away: Move everything back

## What it does

When BossMox moves guests off a node, for a restart, an update or **Empty this node**, it writes down each guest's home node and where it went. That record is kept on the BossMox server, so every browser and every person signed in sees the same list.

After a restart, the run brings guests home by itself. Sometimes a guest can't come home: its home node doesn't have room while keeping the free share you set, or HA still holds the node in maintenance. That guest stays where it is, running, and stays on the record as away.

**Move everything back** sends home every guest the record still has as away from that node.

## How to use it

You find **Move everything back** in two places:

- On the node's Overview in Nodes, under a note such as "2 moved off this node", with the date and each guest's name and where it is now.
- In a finished run's window, under "Still away from" and the node's name.

**Empty this node** doesn't bring anything back by itself. When you're done with the node, use **Move everything back** on its Overview.

Press it, check the list of guests and press the button named after the node, such as **Move back to node1**. A window follows the moves. You can close it: the moves carry on, on the server. **Stop after this one** lets the guest moving now finish and starts nothing else.

Moves run one at a time while moves share the cluster heartbeat's only network, and up to three at a time when they have a network of their own. BossMox's own VM comes home last.

## What BossMox checks first

- Before each guest, BossMox checks its home node has room with fresh numbers: memory, processor and any disk that has to be copied, keeping the free share. A guest that doesn't fit stays where it is, running, and the others carry on.
- A guest that someone moved somewhere else since BossMox moved it is left alone and dropped from the record. Whoever moved it decided where it lives now.
- Your Proxmox account has to see every guest. One that sees only some would drop the others from the record, so BossMox refuses.
- It's refused while a run or another set of moves is going. Try again when that ends.

## If something goes wrong

- "Stayed where it is: no room at home" means the home node would fall under the free share. Free some room there, or lower **Keep free on each node** in the next run's plan.
- A node that restarted moments ago can look busy for a while. During a run, BossMox gives it up to 5 minutes to settle before guests come home. A guest turned away only because the node was busy is tried again every 15 seconds within that time.
- If HA still holds the node in maintenance, nothing can move onto it yet. In a run, each guest that stays says so; **Move everything back** says so instead of starting. Try it again once HA has let the node go, usually within a minute.
- If a move fails, the moves stop there and the window shows Proxmox's reason. Guests already home stay home.

## Proxmox's own page

[Virtual machines, including migration](https://pve.proxmox.com/pve-docs/chapter-qm.html)

[Containers, including migration](https://pve.proxmox.com/pve-docs/chapter-pct.html)
