# 0058: The console can be resized and moved to its own tab

Date: 2026-12-21. Status: accepted (Rocky, 0.3.10 scope).

## Context

Rocky, during 0.3.9: Proxmox opens a console on a page of its own (`https://<node>:8006/?console=kvm&novnc=1&vmid=119&vmname=MCS-Task-02&node=pve-node3`), but BossMox's console window has a fixed size and can't leave the desktop. A Windows install or a long terminal session needs more room than 980 by 680.

## Decision

- **Resizable windows are a window-system flag** (`resizable` in `registerApp`, ADR 0046's core): grips on the right edge, bottom edge and corner, a Maximize/Restore button, double-click on the title. Only the console and terminal windows set it; every other window keeps its size. Sizes stay inside the browser and above 420 by 280. On a phone, windows already fill the screen, so there are no grips.
- **A console's own page is BossMox's own page** with `?console=<id>` (`&serial=serialN`) or `?shell=<node>`: the desktop is hidden, the console fills the tab, and the tab closes when the console does. The address is checked by shape on the page (`aloneTarget`) and the server checks the console request as from the desktop. It never carries a command, so the update terminal (which types one) doesn't get a tab. A link from another site doesn't open it: the sign-in cookie is SameSite=Strict, but that only keeps it off the request for the static page, and the page's own requests then carry it (review 0.3.10 B). So the server sends a request for `/` with `console` or `shell` that the browser marks as from elsewhere (`Sec-Fetch-Site` other than `same-origin` or `none`) to `/` without them, and every page carries `Cross-Origin-Opener-Policy: same-origin`, so a site that opened a BossMox tab keeps no handle on it. Browsers send `Sec-Fetch-Site` and honour COOP only over HTTPS (BossMox's default) or to localhost; an install run with `BOSSMOX_ALLOW_HTTP` doesn't get either.
- **Open in new tab moves the console**: the window on the desktop closes, so one console isn't open twice by accident. A blocked pop-up leaves it where it was and says so.
- Sign-out on the console's page closes the window but not the tab; after signing in again the console opens again.

## After the review (2026-12-21)

Reconnect replaces a terminal only once the new one is ready, in one step, so the page never sees an empty desktop and closes its tab. Open in new tab closes the window its button is in, and shows only while the console is connected. A console that doesn't open on its own page says so, with Try again. When a console's connection closes the page checks its sign-in at once, so signing out in another tab clears the console's text within a moment; a closed console's page stops polling. Grips end on cancel and lost capture too, and keep off the VM's screen; the smallest size wins over the browser's edge; a resizable window keeps its size and Maximize across a Reconnect. A run in progress doesn't open its dialog over a console's own page.

## Consequences

- noVNC already watches its box and rescales (`scaleViewport`); xterm refits from a ResizeObserver, now on the next frame, since refitting inside the observer's call made the browser report a loop on every resize step.
- Found on the lab: the terminal sized its rows to its box's whole height, padding included, so its last line was cut off by a few pixels (more when maximized, where a one-pixel overflow also showed scroll bars). The box now has a margin, not padding, and console window bodies never scroll.
