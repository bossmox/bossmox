/*
 * Drop-down menus (0.3.11, ADR 0059). A menu is a button that opens a short list of the page's ordinary buttons: each
 * entry keeps its own data-<key>, so it runs the code it ran as a button, and the server's checks don't change.
 * One menu is open at a time. It opens on click (or the down arrow), the arrow keys move through it, and Esc, Tab, a
 * click or right-click elsewhere, or the keyboard going anywhere else closes it. Pages redraw on every refresh, so the
 * open menu and the entry with focus are remembered here, by name, and put back by keepMenus() after a redraw.
 * The decisions are small functions of their own (opensLeft, refocus, keyFor), tested in test/vm-head.test.ts.
 */
import { onSignOut } from "./bus.js";
import { esc } from "./dom.js";
import { onClick } from "./events.js";

/** The open menu: its id, and the label of the entry with focus (null: none). */
let open = null;
/** The menu button that last had the keyboard, so a redraw can give it back (review 0.3.11 F). */
let onButton = null;

const caret = `<svg class="caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>`;

/** A menu's button and its entries. `id` is unique on the page (give it the object's id); `label` is fixed text. */
export const menu = (id, label, entries, { primary = false } = {}) =>
  `<div class="menu"><button type="button" class="btn${primary ? " primary" : ""}" aria-haspopup="menu" aria-expanded="false" aria-controls="menu-${esc(id)}" data-menu="${esc(id)}">${esc(label)}${caret}</button><div class="menupop" id="menu-${esc(id)}" role="menu" hidden>${entries.join("")}</div></div>`;

/**
 * One entry: the button it replaces, as `{ key: value }` for its data-<key> attributes (escaped here). With `why` it is
 * greyed and says why under its label; it stays reachable by keyboard so the reason can be read, but has no key, so
 * pressing it does nothing.
 */
export function entry(label, data = {}, { danger = false, why = "" } = {}) {
  if (why) return `<button type="button" role="menuitem" class="mi" aria-disabled="true">${esc(label)}<small>${esc(why)}</small></button>`;
  const attrs = Object.entries(data)
    .map(([k, v]) => {
      if (!/^[a-z][a-z0-9]*$/.test(k)) throw new Error(`bad data key ${k}`);
      return `data-${k}="${esc(v)}"`;
    })
    .join(" ");
  return `<button type="button" role="menuitem" class="mi${danger ? " danger" : ""}" ${attrs}>${esc(label)}</button>`;
}

export const divider = `<hr role="separator">`;

/** Whether a menu opens leftward: when its right edge would pass the edge of what clips it (review 0.3.11 A). */
export const opensLeft = (popRight, clipRight) => popRight > clipRight - 8;

/**
 * Which entry gets the keyboard after a redraw: the one that had it, by name. If it's gone the entries changed under
 * the person, so nothing is picked and the menu closes (review 0.3.11 C: never land on Force off or Delete by position).
 */
export const refocus = (labels, was) => (was == null ? -1 : labels.indexOf(was));

/**
 * What a key does while a menu is open. `inMenu`: the key came from the menu or its button; anything else closes the
 * menu and the key goes on to where it was aimed (review 0.3.11 B). A held-down Enter or Space does nothing, so a key
 * repeat can't open a menu, choose an entry and confirm it (review 0.3.11 E).
 */
export function keyFor(key, { inMenu, repeat }) {
  if (!inMenu) return "close";
  if (repeat && (key === "Enter" || key === " ")) return "ignore";
  return { Escape: "escape", Tab: "tab", ArrowDown: "next", ArrowUp: "prev", Home: "first", End: "last" }[key] ?? "pass";
}

const items = (pop) => [...pop.querySelectorAll('[role="menuitem"]')];
const labelOf = (el) => el.firstChild?.textContent.trim() ?? "";
const firstLabel = (pop) => (items(pop)[0] ? labelOf(items(pop)[0]) : null);
const parts = (id) => {
  const button = document.querySelector(`[data-menu="${CSS.escape(id)}"]`);
  return button ? { button, pop: button.nextElementSibling } : null;
};
/** The right edge of the nearest box that clips or scrolls the menu, or the browser's. */
function clipEdge(el) {
  for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
    const o = getComputedStyle(n).overflowX;
    if (o !== "visible") return Math.min(window.innerWidth, n.getBoundingClientRect().right);
  }
  return window.innerWidth;
}

function show(id, was) {
  const p = parts(id);
  if (!p) return;
  p.pop.hidden = false;
  p.button.setAttribute("aria-expanded", "true");
  p.pop.classList.remove("left");
  if (opensLeft(p.pop.getBoundingClientRect().right, clipEdge(p.pop))) p.pop.classList.add("left");
  const list = items(p.pop);
  const at = refocus(list.map(labelOf), was);
  open = { id, focus: was };
  if (at >= 0) list[at].focus();
  else if (was != null) closeMenu(true);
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

/** After a page redraws: the open menu is open again with the same entry focused, or its button has the keyboard again. */
export function keepMenus() {
  if (open) {
    if (parts(open.id)) show(open.id, open.focus);
    else open = null;
  } else if (onButton && document.activeElement === document.body) parts(onButton)?.button.focus();
}

onClick("menu", (d) => {
  const again = open?.id === d.menu;
  closeMenu();
  if (!again) show(d.menu, firstLabel(parts(d.menu)?.pop ?? document.createElement("i")));
});

// A click outside closes the menu before the page acts on it, so a redraw it causes can't reopen it (review 0.3.11 D).
document.addEventListener(
  "click",
  (e) => {
    if (!open) return;
    const p = parts(open.id);
    if (!p || (!p.pop.contains(e.target) && e.target.closest("[data-menu]") !== p.button)) closeMenu();
  },
  true,
);
// An entry closes the menu after its own handler has run (events.js listens on the way up, first). If that opened a
// dialog, the dialog keeps the keyboard. Clicks on the divider, the padding or a greyed entry do nothing (review G).
document.addEventListener("click", (e) => {
  if (!open) return;
  const p = parts(open.id);
  const it = e.target.closest('[role="menuitem"]');
  if (!p || !it || !p.pop.contains(it) || it.getAttribute("aria-disabled") === "true") return;
  closeMenu(p.pop.contains(document.activeElement));
});
document.addEventListener("contextmenu", () => closeMenu());
// A mouse press elsewhere takes the keyboard off a menu's button without a focus event, so the next redraw mustn't give
// it back.
document.addEventListener(
  "mousedown",
  (e) => {
    if (!e.target.closest?.("[data-menu]")) onButton = null;
  },
  true,
);

document.addEventListener("focusin", (e) => {
  const b = e.target.closest?.("[data-menu]");
  onButton = b ? b.dataset.menu : null;
  if (!open) return;
  const p = parts(open.id);
  if (!p) return;
  if (p.pop.contains(e.target)) open.focus = labelOf(e.target);
  else if (e.target !== p.button) closeMenu();
});

// Captured, so Esc closes the menu and not the window or dialog around it.
document.addEventListener(
  "keydown",
  (e) => {
    const button = e.target.closest?.("[data-menu]");
    if (!open) {
      if (button && e.key === "ArrowDown") {
        e.preventDefault();
        show(button.dataset.menu, firstLabel(button.nextElementSibling));
      } else if (button && e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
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
    const act = keyFor(e.key, { inMenu: p.pop.contains(e.target) || e.target === p.button, repeat: e.repeat });
    if (act === "close") closeMenu();
    else if (act === "ignore") e.preventDefault();
    else if (act === "escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    }
    // Tab moves on from the menu's button, not from an entry that is about to be hidden (review 0.3.11 F).
    else if (act === "tab") closeMenu(true);
    else if (act === "next") go(at + 1);
    else if (act === "prev") go(at < 0 ? list.length - 1 : at - 1);
    else if (act === "first") go(0);
    else if (act === "last") go(list.length - 1);
  },
  true,
);

onSignOut(() => {
  closeMenu();
  onButton = null;
});
