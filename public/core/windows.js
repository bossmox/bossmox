/*
 * Windows, the taskbar and drawing an app into its window (ADR 0046). Each app registers itself; nothing here names one.
 */
import { $, esc } from "./dom.js";
import { onClick } from "./events.js";
import { loadAhead } from "./ahead.js";

const apps = new Map();
const wins = {};
let z = 100;

/**
 * An app's window: title (and label, for screen readers, when it says more), colour, size, its desktop icon (glyph)
 * unless noIcon, extra title-bar buttons (tools), what its body starts as (view), what it does once drawn (opened),
 * whether opening it loads ahead (ahead), what its close button does first (close: true if it closed itself), and
 * what show(app, ...) does (show; without it, show just opens the window).
 */
export function registerApp(name, spec) {
  if (apps.has(name)) throw new Error(`${name} is registered twice`);
  apps.set(name, spec);
}
/** The apps with a desktop icon, in the order they registered. */
export const desktopApps = () => [...apps].filter(([, a]) => !a.noIcon);
/** An app's registration: its title, colour, glyph and so on. */
export const appInfo = (app) => apps.get(app);
/** A window whose title says what it shows (Console: web01). Takes effect when the window next opens. */
export const setTitle = (app, title) => {
  apps.get(app).title = title;
};
export const isOpen = (app) => Boolean(wins[app]);
export const windowOf = (app) => wins[app] ?? null;
export function closeWindow(app) {
  if (!wins[app]) return;
  wins[app].remove();
  delete wins[app];
}
export const closeAll = () => Object.keys(wins).forEach(closeWindow);
/** Opens an app on something: a guest, a node, a tab. The app decides what that means. */
export function show(app, ...args) {
  const a = apps.get(app);
  return a.show ? a.show(...args) : openWin(app);
}

/** Draws the app's window body again from scratch, if the window is open. */
export function render(app) {
  const w = wins[app];
  if (!w) return;
  const a = apps.get(app);
  $(".wbody", w).innerHTML = a.view();
  a.opened?.();
}

export function openWin(app) {
  if (wins[app]) {
    wins[app].classList.remove("hidden");
    focusWin(app);
    return;
  }
  const a = apps.get(app);
  const n = Object.keys(wins).length;
  const el = document.createElement("section");
  el.className = "win";
  el.setAttribute("aria-label", a.label ?? a.title);
  const vw = innerWidth,
    vh = innerHeight,
    w = Math.min(a.w, vw - 40),
    h = Math.min(a.h, vh - 90);
  el.style.cssText = `width:${w}px;height:${h}px;left:${Math.max(20, (vw - w) / 2 - 120 + n * 30)}px;top:${Math.max(58, (vh - h) / 2 - 10 + n * 26)}px`;
  const title = esc(a.title);
  const named = esc(a.label ?? a.title);
  el.innerHTML = `<div class="tbar"><span>${title}</span>${a.tools ?? ""}
    <button class="wbtn" data-min="${app}" aria-label="Minimize ${named}"><svg viewBox="0 0 16 16"><path d="M3 12h10"/></svg></button>
    <button class="wbtn" data-close="${app}" aria-label="Close ${named}"><svg viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13"/></svg></button></div>
    <div class="wbody"></div>`;
  $("#windows").append(el);
  wins[app] = el;
  el.addEventListener("pointerdown", () => focusWin(app));
  drag(el, $(".tbar", el));
  render(app);
  focusWin(app);
  if (a.ahead) loadAhead();
}

function focusWin(app) {
  wins[app].style.zIndex = ++z;
  renderTasks(app);
}

export function renderTasks(active) {
  const top =
    active ||
    Object.keys(wins)
      .filter((k) => !wins[k].classList.contains("hidden"))
      .sort((a, b) => wins[b].style.zIndex - wins[a].style.zIndex)[0];
  $("#tasks").innerHTML = Object.keys(wins)
    .map((k) => `<button class="task ${k === top ? "on" : ""}" data-open="${k}">${esc(apps.get(k).title)}</button>`)
    .join("");
}

function drag(el, handle) {
  handle.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || innerWidth <= 760) return;
    const sx = e.clientX - el.offsetLeft,
      sy = e.clientY - el.offsetTop;
    handle.setPointerCapture(e.pointerId);
    const move = (m) => {
      el.style.left = `${Math.min(innerWidth - 120, Math.max(-200, m.clientX - sx))}px`;
      el.style.top = `${Math.min(innerHeight - 60, Math.max(46, m.clientY - sy))}px`;
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("open", (d) => openWin(d.open));
onClick("close", (d) => {
  if (apps.get(d.close)?.close?.() === true) return;
  closeWindow(d.close);
  return renderTasks();
});
onClick("min", (d) => {
  wins[d.min].classList.add("hidden");
  return renderTasks();
});
