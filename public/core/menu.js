/*
 * Drop-down menus (0.3.11, ADR 0059). A menu is a button that opens a short list of the page's ordinary buttons: each
 * entry keeps its own data-<key>, so it runs the code it ran as a button, and the server's checks don't change.
 * One menu is open at a time. It opens on click (or the down arrow), the arrow keys move through it, and Esc, Tab or a
 * click elsewhere closes it. Pages redraw on every refresh, so the open menu and the entry with focus are remembered
 * here and put back by keepMenus() after a redraw (known bug B5).
 */
import { onSignOut } from "./bus.js";
import { esc } from "./dom.js";
import { onClick } from "./events.js";

/** The open menu's id, and which entry had focus (-1: the menu's own button). */
let open = null;

const caret = `<svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>`;

/** A menu's button and its entries. `id` is unique on the page; `label` is fixed text. */
export const menu = (id, label, entries, { primary = false } = {}) =>
  `<div class="menu"><button class="btn${primary ? " primary" : ""}" aria-haspopup="menu" aria-expanded="false" aria-controls="menu-${esc(id)}" data-menu="${esc(id)}">${esc(label)}${caret}</button><div class="menupop" id="menu-${esc(id)}" role="menu" hidden>${entries.join("")}</div></div>`;

/**
 * One entry. `attrs` is the button's data attributes, built by the caller from fixed keys and numbers. With `why` the
 * entry is greyed and says why under its label: it stays reachable by keyboard so the reason can be read, but has no key,
 * so pressing it does nothing.
 */
export const entry = (label, attrs, { danger = false, why = "" } = {}) =>
  why
    ? `<button type="button" role="menuitem" class="mi" aria-disabled="true">${esc(label)}<small>${esc(why)}</small></button>`
    : `<button type="button" role="menuitem" class="mi${danger ? " danger" : ""}" ${attrs}>${esc(label)}</button>`;

export const divider = `<hr role="separator">`;

const items = (pop) => [...pop.querySelectorAll('[role="menuitem"]')];
const parts = (id) => {
  const button = document.querySelector(`[data-menu="${CSS.escape(id)}"]`);
  return button ? { button, pop: button.nextElementSibling } : null;
};

function show(id, focus) {
  const p = parts(id);
  if (!p) return;
  p.pop.hidden = false;
  p.button.setAttribute("aria-expanded", "true");
  // Opens to the left when there's no room on the right.
  p.pop.classList.remove("left");
  if (p.pop.getBoundingClientRect().right > window.innerWidth - 8) p.pop.classList.add("left");
  open = { id, focus };
  if (focus >= 0) items(p.pop)[Math.min(focus, items(p.pop).length - 1)]?.focus();
}

/** Closes the open menu; `back` puts the keyboard on its button again. */
export function closeMenu(back = false) {
  if (!open) return;
  const p = parts(open.id);
  open = null;
  if (!p) return;
  p.pop.hidden = true;
  p.button.setAttribute("aria-expanded", "false");
  if (back) p.button.focus();
}

/** After a page redraws: the menu that was open is open again, with focus where it was. */
export function keepMenus() {
  if (!open) return;
  const was = open;
  if (parts(was.id)) show(was.id, was.focus);
  else open = null;
}

onClick("menu", (d) => {
  const again = open?.id === d.menu;
  closeMenu();
  if (!again) show(d.menu, 0);
});

document.addEventListener("click", (e) => {
  if (!open) return;
  const p = parts(open.id);
  if (!p) {
    open = null;
    return;
  }
  if (e.target.closest("[data-menu]") === p.button) return;
  const chose = p.pop.contains(e.target);
  if (chose && e.target.closest('[aria-disabled="true"]')) return;
  // The entry's own handler has run by now (events.js listens first); if it opened a dialog, the dialog keeps focus.
  const kept = p.pop.contains(document.activeElement);
  closeMenu(chose && kept);
});

document.addEventListener("focusin", (e) => {
  if (!open) return;
  const p = parts(open.id);
  if (p?.pop.contains(e.target)) open.focus = items(p.pop).indexOf(e.target);
});

// Captured, so Esc closes the menu and not the window or dialog around it.
document.addEventListener(
  "keydown",
  (e) => {
    const onButton = e.target.closest?.("[data-menu]");
    if (!open) {
      if (onButton && e.key === "ArrowDown") {
        e.preventDefault();
        show(onButton.dataset.menu, 0);
      }
      return;
    }
    const p = parts(open.id);
    if (!p) return;
    const list = items(p.pop);
    const at = list.indexOf(document.activeElement);
    const go = (i) => {
      e.preventDefault();
      list[(i + list.length) % list.length]?.focus();
    };
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === "Tab") closeMenu();
    else if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at < 0 ? list.length - 1 : at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
  },
  true,
);

onSignOut(() => {
  open = null;
});
