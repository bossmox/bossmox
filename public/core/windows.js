/* Windows, the taskbar and drawing an app into its window. */
import { $, esc } from "./dom.js";
import { APPS } from "./apps.js";
import { S, wins } from "./state.js";
import { loadAhead } from "./ahead.js";
import { drawTaskLog, loadTaskLog } from "../apps/tasks/tasks.js";
import { drawHealthCheck, loadHealthCheck } from "../apps/health/health.js";
import { drawSettings, loadSettings } from "../apps/settings/settings.js";
import { renderList, shownList, vmsShell } from "../apps/vms/list.js";
import { renderDetail } from "../apps/vms/detail.js";
import { monView, renderServers } from "../apps/nodes/nodes.js";
import { storeView } from "../apps/storage/storage.js";
import { drawStore, loadStorage } from "../apps/storage/pools.js";
import { loadNetwork } from "../apps/network/network.js";
import { startCreate } from "../apps/create/create.js";
import { drawBackups, loadBackups } from "../apps/backups/backups.js";
import { drawHelpApp } from "../apps/help/help.js";
import { shownGuest } from "../features/guest-list.js";
import { onClick } from "./events.js";

/* Window manager */
export function openWin(app) {
  if (wins[app]) {
    wins[app].classList.remove("hidden");
    focusWin(app);
    return;
  }
  const a = APPS[app];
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
  el.innerHTML = `<div class="tbar"><span>${title}</span>${app === "vms" ? `<button class="btn tbarbtn" data-open="create">Create</button>` : ""}
    <button class="wbtn" data-min="${app}" aria-label="Minimize ${named}"><svg viewBox="0 0 16 16"><path d="M3 12h10"/></svg></button>
    <button class="wbtn" data-close="${app}" aria-label="Close ${named}"><svg viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13"/></svg></button></div>
    <div class="wbody"></div>`;
  $("#windows").append(el);
  wins[app] = el;
  el.addEventListener("pointerdown", () => focusWin(app));
  drag(el, $(".tbar", el));
  render(app);
  focusWin(app);
  if (["vms", "monitor", "network", "storage", "backups", "tasklog"].includes(app)) loadAhead();
}

function focusWin(app) {
  wins[app].style.zIndex = ++S.z;
  renderTasks(app);
}

export function renderTasks(active) {
  const top =
    active ||
    Object.keys(wins)
      .filter((k) => !wins[k].classList.contains("hidden"))
      .sort((a, b) => wins[b].style.zIndex - wins[a].style.zIndex)[0];
  $("#tasks").innerHTML = Object.keys(wins)
    .map((k) => `<button class="task ${k === top ? "on" : ""}" data-open="${k}">${esc(APPS[k].title)}</button>`)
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

export function render(app) {
  const w = wins[app];
  if (!w) return;
  $(".wbody", w).innerHTML = RENDER[app]();
  if (app === "vms") {
    const keep = S.data ? shownGuest(shownList(), S.sel) : S.sel;
    if (keep !== S.sel) {
      S.sel = keep;
      S.tab = "overview";
    }
    renderList();
    renderDetail();
  }
  if (app === "monitor") renderServers();
  if (app === "backups") {
    drawBackups();
    loadBackups();
  }
  if (app === "help") drawHelpApp();
  if (app === "health") {
    drawHealthCheck();
    loadHealthCheck();
  }
  if (app === "settings") {
    S.recommended = null;
    drawSettings();
    loadSettings();
  }
  if (app === "storage") {
    drawStore();
    loadStorage();
  }
  if (app === "tasklog") {
    $("#tlshow").value = S.tlShow ?? "all";
    drawTaskLog();
    loadTaskLog();
  }
  if (app === "create") startCreate();
  if (app === "network") loadNetwork();
}

const RENDER = {
  terminal: () => "",
  console: () => `<div class="vncwrap"><div class="vnctools"><span id="vncstate">Connecting.</span><div class="actions conacts"></div></div><div id="vncbox"></div></div>`,
  vms: vmsShell,
  monitor: monView,
  storage: storeView,
  create: () => `<div id="newbox" class="bkbox"></div>`,
  tasklog: () =>
    `<div class="vms"><aside><div id="tlnodes"></div></aside><div id="tlbox"><div class="tltools"><input class="search" id="tlq" type="search" placeholder="Find a task" aria-label="Find a task" value="${esc(S.tlQ ?? "")}"><select id="tlshow" aria-label="Which tasks"><option value="all">All tasks</option><option value="problems">Problems only</option></select></div><div id="tlrows"></div></div></div>`,
  network: () => `<div class="vms"><aside><div id="netlist"></div></aside><div id="netdetail"></div></div>`,
  backups: () => `<div id="bkbox" class="bkbox"></div>`,
  health: () => `<div id="hcbox" class="bkbox"></div>`,
  settings: () => `<div id="setbox" class="bkbox"></div>`,
  help: () => `<div class="vms"><aside><div id="helplist"></div></aside><div id="helpdoc" class="helpdoc"></div></div>`,
};

const closers = {};
/** What an app does when its window's close button is pressed: return true if it took care of closing. */
export const onClose = (app, fn) => {
  closers[app] = fn;
};

/* Buttons and fields this module answers (ADR 0046). */
onClick("open", (d) => openWin(d.open));
onClick("close", (d) => {
  if (closers[d.close]?.() === true) return;
  wins[d.close].remove();
  delete wins[d.close];
  return renderTasks();
});
onClick("min", (d) => {
  wins[d.min].classList.add("hidden");
  return renderTasks();
});
