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
 * whether opening it loads ahead (ahead), what its close button does first (close: true if it closed itself), what
 * show(app, ...) does (show; without it, show just opens the window), and whether it can be resized and maximized
 * (resizable: the consoles, 0.3.10).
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
/** Where a resizable window last was, and whether maximized, so a Reconnect puts it back as it was (review 0.3.10 K). */
const placed = {};
export function closeWindow(app) {
  if (!wins[app]) return;
  const el = wins[app];
  // Its own size and place as set on it, not as laid out: maximized, minimized or on a phone those are the browser's (round 2).
  const px = (v) => Number.parseFloat(v) || 0;
  if (apps.get(app).resizable)
    placed[app] = { css: el.style.cssText, max: el.classList.contains("max"), w: px(el.style.width), h: px(el.style.height), left: px(el.style.left), top: px(el.style.top) };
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
  // Put back where it last was, if that still fits the browser and its title bar is in reach (the limits drag keeps).
  const was = a.resizable ? placed[app] : null;
  if (fitsAgain(was, vw, vh)) el.style.cssText = was.css;
  const title = esc(a.title);
  const named = esc(a.label ?? a.title);
  const max = a.resizable ? `<button class="wbtn wmax" data-max="${app}" aria-label="Maximize ${named}" title="Maximize"><svg viewBox="0 0 16 16"><path d="M3 3h10v10H3z"/></svg></button>` : "";
  el.innerHTML = `<div class="tbar"><span>${title}</span>${a.tools ?? ""}
    <button class="wbtn" data-min="${app}" aria-label="Minimize ${named}"><svg viewBox="0 0 16 16"><path d="M3 12h10"/></svg></button>${max}
    <button class="wbtn" data-close="${app}" aria-label="Close ${named}"><svg viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13"/></svg></button></div>
    <div class="wbody"></div>${a.resizable ? `<i class="grip e" data-edge="e"></i><i class="grip s" data-edge="s"></i><i class="grip se" data-edge="se"></i>` : ""}`;
  $("#windows").append(el);
  wins[app] = el;
  el.addEventListener("pointerdown", () => focusWin(app));
  drag(el, $(".tbar", el));
  if (a.resizable) {
    el.classList.add("sizable");
    for (const g of el.querySelectorAll(".grip")) grip(el, g);
    // Not on a phone, where windows fill the screen, nor on a console's own page (review 0.3.10 L).
    $(".tbar", el).addEventListener("dblclick", (e) => {
      if (!e.target.closest("button") && innerWidth > 760 && !document.body.classList.contains("alone")) toggleMax(app);
    });
    // Clicking Maximize leaves the keyboard with the console, so typing doesn't press it again (review 0.3.10 J).
    $(".wmax", el).addEventListener("mousedown", (e) => e.preventDefault());
    // Maximized again if it was, with its button saying Restore; not on a phone or a console's own page (round 1).
    if (was?.max && vw > 760 && !document.body.classList.contains("alone")) toggleMax(app);
  }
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

/** Whether a window's last size and place still fit the browser, with its title bar in reach (the limits drag keeps). */
export const fitsAgain = (was, vw, vh) => Boolean(was && was.w > 0 && was.h > 0 && was.w <= vw && was.h <= vh - 46 && was.left <= vw - 120 && was.top <= vh - 60);

/** The smallest a resizable window gets, and how a drag on an edge changes its size, kept inside the browser. */
export const MIN_W = 420;
export const MIN_H = 280;
export function sizeFor(edge, start, dx, dy, view) {
  // The smallest size wins over the browser's edge: a window parked near the edge doesn't collapse (review 0.3.10 G).
  const w = edge.includes("e") ? Math.round(Math.max(MIN_W, Math.min(view.w - start.left, start.w + dx))) : start.w;
  const h = edge.includes("s") ? Math.round(Math.max(MIN_H, Math.min(view.h - start.top, start.h + dy))) : start.h;
  return { w, h };
}

function grip(el, handle) {
  handle.addEventListener("pointerdown", (e) => {
    if (innerWidth <= 760 || el.classList.contains("max") || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    const start = { w: el.offsetWidth, h: el.offsetHeight, left: el.offsetLeft, top: el.offsetTop };
    const sx = e.clientX,
      sy = e.clientY;
    handle.setPointerCapture(e.pointerId);
    el.classList.add("sizing");
    const move = (m) => {
      const { w, h } = sizeFor(handle.dataset.edge, start, m.clientX - sx, m.clientY - sy, { w: innerWidth, h: innerHeight });
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    };
    // Ends however the drag ends: let go, cancelled by the browser (touch), or the capture lost (review 0.3.10 F).
    const ends = ["pointerup", "pointercancel", "lostpointercapture"];
    const up = () => {
      el.classList.remove("sizing");
      handle.removeEventListener("pointermove", move);
      for (const k of ends) handle.removeEventListener(k, up);
    };
    handle.addEventListener("pointermove", move);
    for (const k of ends) handle.addEventListener(k, up);
  });
}

/** Maximize fills the browser below the top bar; again puts it back where it was, at its size. */
export function toggleMax(app) {
  const el = wins[app];
  if (!el) return;
  const on = el.classList.toggle("max");
  const b = $(".wmax", el);
  if (b) {
    const named = apps.get(app).label ?? apps.get(app).title;
    b.setAttribute("aria-label", `${on ? "Restore" : "Maximize"} ${named}`);
    b.title = on ? "Restore" : "Maximize";
    b.innerHTML = on ? `<svg viewBox="0 0 16 16"><path d="M5 3h8v8M3 5h8v8H3z"/></svg>` : `<svg viewBox="0 0 16 16"><path d="M3 3h10v10H3z"/></svg>`;
  }
}

function drag(el, handle) {
  handle.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || innerWidth <= 760 || el.classList.contains("max")) return;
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
onClick("max", (d) => toggleMax(d.max));
onClick("min", (d) => {
  wins[d.min].classList.add("hidden");
  return renderTasks();
});
