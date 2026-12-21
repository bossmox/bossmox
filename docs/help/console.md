# The console: resize it, or give it its own tab

## What it does

**Console** shows a VM's screen, a container's terminal, a VM's serial port or a node's shell in a window on the BossMox desktop. You can make that window the size you need, or move the console to a browser tab of its own.

- **Resize:** drag the window's right edge, bottom edge or bottom-right corner. A VM's screen scales to fit the window; a terminal gets more or fewer lines and columns.
- **Maximize:** the square button in the title bar, or a double-click on the title, fills the browser below the top bar. Press it again (it's called Restore then) to put the window back where it was, at its size.
- **Open in new tab:** moves the console to its own tab, filling it, with the same buttons: Shut down, Restart, Force off, and for a VM Force BIOS and Send Ctrl+Alt+Del. The window on the desktop closes. Closing the console in that tab closes the tab.

## How to use it

1. Open the guest in VMs and Containers, or the node in Nodes, and press **Console**.
2. Drag an edge or the corner, or press the square button, to size it.
3. Press **Open in new tab** to give it a tab of its own. Its address can be bookmarked: it opens that console again after you sign in.

## What BossMox checks first

- The tab's address holds only the guest's number (and a serial port's name) or the node's name. BossMox checks their shape before using them, and the server checks the console request as it does from the desktop, with your own Proxmox sign-in.
- The address never holds a command. The BossMox update terminal, which types its command for you, stays on the desktop.
- A console's address opens the console only when it comes from BossMox's own button, a bookmark or being typed in. A link to it on another site opens the plain desktop instead, so a page elsewhere can't open a console for you. Browsers only say where a link came from over HTTPS (or to localhost), so on an install reached over plain HTTP a link from elsewhere still opens the console.

## If something goes wrong

- **The new tab was blocked:** your browser stopped BossMox opening a tab. Allow pop-ups for BossMox's address, then press Open in new tab again. The console stays in its window until then.
- **The tab didn't close:** some browsers don't let a page close a tab it didn't open itself, for example one opened from a bookmark. The page says the console is closed; close the tab yourself.
- **The console didn't open:** the reason shows first (the guest is off, its node is down, or your account can't open its console). Press **Try again** once that's sorted.
- **Guest isn't here:** the guest in the address isn't in this cluster any more, or your Proxmox account can't see it.
- On a phone, the console always fills the screen, so it has no edges to drag.

## Proxmox's own page

[Graphical user interface: the console](https://pve.proxmox.com/pve-docs/chapter-pve-gui.html)
