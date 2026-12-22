# 0059. Menus on the VM page

Date: 2026-12-22 · Status: accepted (0.3.11)

## Context

A running VM's page had up to 12 buttons in one row (Console, SPICE viewer, Shut down, Restart, Pause, Hibernate, Force off, Clone, Move, Boot menu, Make template, Delete), wrapping onto two lines at different sizes, with Delete and Force off sitting among everyday buttons. BossMox had no drop-down menu anywhere (the desktop's right-click menu is its own thing). Rocky, 2026-12-22: "there's 11 buttons, all different sizes, no dropdown menus etc - it's time to get it cleaned up".

## Decision

- **At most four buttons, one height.** Running: Console (a menu when the VM has SPICE), Shut down, Power, More. Stopped: Start (Resume when hibernated), More. Paused: Resume, Console, Power, More. Template: New from template, More.
- **Power:** Restart, Pause, Hibernate, then Force off in red after a divider. **More:** Clone, Move, Boot menu, Make template, then Delete in red after a divider. The everyday action stays a button; rarer and dangerous ones are one click further and set apart.
- **One shared menu piece, `public/core/menu.js`.** A menu's entries are the page's ordinary buttons with their own `data-<key>`, so each runs the code it ran as a button and the server's checks are unchanged. One menu open at a time; click or down arrow opens it, arrow keys, Home and End move, Esc, Tab or a click elsewhere closes it. On a phone it opens as a full-width sheet at the bottom of the window.
- **A greyed entry says why under its label** (Boot menu while the VM is on or hibernated), and stays reachable by keyboard with no key, so it does nothing. A disabled button shows no tooltip, which is why the old row wrapped Boot menu in a span with a title.
- **Redraws keep the menu open.** The VM page redraws on every refresh; `menu.js` remembers the open menu and the entry with focus, and `keepMenus()` puts them back after the redraw. Sign-out forgets it.

The design was checked first against the standing rules (`50_AI_ASSISTANT/knowledge/coding/` in the Brain, S1–S14 and B1–B15); the first release built that way (`PLAN_0.3.11.md`, row 1).

## Consequences

- Any page can use `menu()`, `entry()` and `divider` for its own buttons; the VM page is the only one changed in 0.3.11.
- Help articles that said "press Boot menu / Pause / Move at the top of the page" now name the menu.
- A test reads the header in every machine state (running with and without SPICE, container, stopped, one node, hibernated, paused, template) and checks the four-button limit and each menu's entries.
