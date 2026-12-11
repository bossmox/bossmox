# Update all nodes, step by step

## What it does

**Update all nodes** installs the waiting updates on every node, one node at a time, while your guests keep running.

A node needs a restart when a new kernel is among its updates. For that node, BossMox moves its running guests to other nodes (or shuts them down, if you choose), installs, restarts it, starts what it shut down and brings the moved guests home. Then it starts on the next node. A node with no new kernel only installs.

The run lives on the BossMox server. You can close the window and follow it from any browser: the desktop shows a line with **Show progress**.

## How to use it

1. Open Nodes and press **Update all nodes**. BossMox checks every node for updates first, installing nothing. For one node only, press **Install updates** on its Updates tab: the same run, for that node.
2. The start window lists each node with its number of updates, oldest Proxmox version first, and says whether it restarts. Each running guest gets a choice: **Move**, **Eject its disc, then move** (when its drive holds a disc from the node's own storage), or **Shut down, start again after**. BossMox's own VM always moves.
3. **Keep free on each node, for this run** sets the share of memory, storage and processor each node keeps spare after the moves: 5 to 30%, 10% unless you change it. It redraws the plan and saves nothing.
4. Type `confirm` (for one node, its name) and press **Start updating**.

BossMox installs with `apt-get dist-upgrade` in each node's root console. Config files you changed keep your version; the new one is saved beside each as `.dpkg-dist`, and the finished run lists them.

**Stop after this step** lets the step under way finish and starts nothing new. Nodes not reached yet can be run later with **Start again with the nodes not done**.

## What BossMox checks first

- The cluster has its majority and the nodes are online. A node you shut down on purpose from BossMox sits the run out.
- Every guest chosen to move has room on another node. If one doesn't fit, the window names it and the number that ruled it out. Choose Shut down for it, or lower Keep free.
- Installing needs root@pam, because Proxmox gives every other account a login prompt on the node's console. Signed in as anyone else, you type root@pam's password for this run. BossMox trades it for a root sign-in at once and doesn't keep the password.
- Your sign-in has at least 4 hours left. A run stops if the person who started it signs out.
- A cluster with two votes and guests under HA is refused, because a restart would leave the other node without its majority. Set up a tie-breaker first, or take those guests out of HA.
- A node whose update check failed is left out and named.

## If something goes wrong

- If the install ends with an error, or updates are still waiting after it, the run stops before that node restarts. Guests it shut down for that node are started again.
- If a guest chosen to move is still on the node, the node isn't updated or restarted.
- A guest that finds no room at home stays where it is, running. The finished run lists it under **Move everything back**.
- If BossMox itself restarts during a run, the run is marked stopped where it was. Check that node, then start again.
- On a one-node cluster nothing can move. BossMox installs, leaves the guests running and offers the restart as a separate button, such as **Restart node1 now**. BossMox's VM has to start at boot for this.

## Proxmox's own page

[Package repositories](https://pve.proxmox.com/wiki/Package_Repositories)

[System administration and software updates](https://pve.proxmox.com/pve-docs/chapter-sysadmin.html)
