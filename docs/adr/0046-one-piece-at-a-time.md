# 0046: One piece at a time

**Date:** 2026-12-07. **Status:** accepted and built 2026-12-07, see Result (Rocky: "we need to be able to pick up 1 piece, make a change, and KNOW it doesn't affect anything else").

## Context

The server was already split by job: about 60 files, every write listed by name in `src/actions/`, every read in `src/routes/get.ts`. The browser side was not. `public/app.js` had grown to 5,632 lines: every window in one file, one shared state object (`S`, about 90 keys) that any code could read or change, and one click handler with 190 branches. The 10-second refresh called each window's drawing code by name, and signing out reset other windows' state by hand. Nothing in the file's shape kept a change to Storage from reaching Nodes, so the only way to know was to read all of it. The November 2026 review had already named the file (then 3,631 lines), and our own rule says to split a file at about 800 lines.

`src/server.ts` (1,184 lines) also still held about fifteen functions that gather data for screens, beside the sign-in, cookie and upload plumbing.

## Decision

- **Three layers in `public/`, loaded as ES modules** (no build step, no new library): `core/` (what every window needs: DOM and text helpers, API calls, dialogs and confirm-by-name, following a task, windows, the event registry, live data, sign-in), `features/` (pieces more than one window shows: runs and moves, the upgrade check, usage charts, notices, help buttons, form pickers, the guest list), and `apps/<app>/` (one folder per window). `main.js` is the only file that lists every app.
- **The walls are checked, not hoped for.** A test reads every import: core imports only core; features import core and features; an app imports core, features and its own folder, never another app. When one window opens another, it asks core to show it by name. No module exports a `let`, and there is no shared state object: shared facts are read through functions. Sign-out and new live data are events that apps subscribe to, so core never names an app. Each button key is claimed by one module; a second claim fails, and so does a button whose key no module claims. Every bus topic said is heard and every topic heard is said. Every name a module imports must be one the other module exports. Files stay under 800 lines. Lint fails on a name used but not imported.
- **What a change can reach follows from the layer.** Inside an app folder: that window only. A feature: the apps that import it (`git grep` the file name). Core: everything, so core stays small.
- **A screen check proves it.** `dev/screen-check/` serves a copy of `public/` with API answers recorded once from a test cluster, refuses every write with one fixed answer, and on a browser presses every button of every window from a fresh page with the clock frozen. The old and new front ends must produce the same screens and the same API calls. Later changes use it the same way: a change to one window should change only that window's screens.
- **`server.ts` keeps the web plumbing;** the data-gathering functions move to files by area.

## Consequences

- Nothing a user sees changes. The screen check is the proof, and a lab click-through follows it.
- Browser checks that called page functions directly (`openWin(...)`, `S.detail`) stop working: modules don't put names on `window`. Checks press buttons instead, as a person would.
- Adding a window means a new folder and one line in `main.js`. Adding a piece two windows share means a `features/` file.
- Not covered: the server's own modules import each other freely, as before. Their guard is the test suite (logic takes its client as a parameter and is tested).

## Result (2026-12-07)

- `public/app.js` (5,632 lines) became 56 modules; the largest is 379 lines. `src/server.ts` went from 1,184 to 926 lines; its loaders are in `src/loads/` by area, each made from a client passed in and tested against a fake Proxmox. The Health check loader stayed in `server.ts`.
- The walls test (`test/front-end-walls.test.ts`) found a wrong bus topic before the first commit: a finished task would have stopped refreshing Nodes.
- The screen check found what lint and all 641 tests missed: one import asked a module for a name it does not export, and in the browser that stops every module loading, so the page was blank. Fixed, and the walls test now checks every imported name.
- Screen check, old (48f0738) against new: 575 steps across all 11 windows, one and two presses deep, all the same screen and the same API calls, no script errors. `compare.mjs` leaves out `<script>` tags (how the page loads is what this changes) and compares API calls as a set with counts, since pieces that load their own data may ask in another order. Two steps first differed on Copy the command, where the clipboard answered at another moment; rerun alone, the old page shows the same as the new.
- A read-only click-through of the build on the lab cluster (every window, the guest tabs, a node, two live refreshes, sign out and in) showed no script errors.
