const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const GLYPHS = {
  vms: '<rect x="4" y="5" width="24" height="16" rx="2"/><path d="M11 27h10M16 21v6"/><path d="M12 13l3 3 5-6"/>',
  create: '<path d="M16 6v20M6 16h20"/>',
  monitor: '<path d="M4 17h6l3-9 5 16 3-7h7"/>',
  storage: '<ellipse cx="16" cy="8" rx="11" ry="4"/><path d="M5 8v16c0 2 5 4 11 4s11-2 11-4V8M5 16c0 2 5 4 11 4s11-2 11-4"/>',
  network: '<circle cx="16" cy="6" r="3"/><circle cx="6" cy="25" r="3"/><circle cx="26" cy="25" r="3"/><path d="M16 9v8M16 17H6v5M16 17h10v5"/>',
  backups: '<path d="M5 16a11 11 0 1 0 4-8.5L5 11V5"/><path d="M16 10v7l5 3"/>',
  health: '<path d="M16 27s-10-6-10-13a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 7-10 13-10 13z"/><path d="M9 16h4l2-4 3 7 2-3h3"/>',
  settings: '<path d="M5 9h4M15 9h12M5 16h12M23 16h4M5 23h2M13 23h14"/><circle cx="12" cy="9" r="3"/><circle cx="20" cy="16" r="3"/><circle cx="10" cy="23" r="3"/>',
  help: '<circle cx="16" cy="16" r="11"/><path d="M12.5 12.5a3.5 3.5 0 1 1 5 3.2c-1 .5-1.5 1.3-1.5 2.3v1"/><circle cx="16" cy="23" r=".6"/>',
};
const APPS = {
  vms: { title: "VMs and Containers", color: "#0E7EA6", w: 920, h: 610 },
  create: { title: "Create", label: "Create a VM or container", color: "#178A5F", w: 560, h: 640 },
  monitor: { title: "Nodes", color: "#7A5AC8", w: 900, h: 620 },
  storage: { title: "Storage", color: "#B9680A", w: 760, h: 610 },
  network: { title: "Network", color: "#2F7A7E", w: 860, h: 580 },
  tasklog: { title: "All tasks", color: "#3C6E9E", w: 860, h: 610, noIcon: true },
  backups: { title: "Backups", color: "#C43838", w: 860, h: 610 },
  health: { title: "Health check", color: "#178A5F", w: 760, h: 640 },
  settings: { title: "Settings", color: "#56636E", w: 720, h: 620 },
  help: { title: "Help", color: "#3C6E9E", w: 820, h: 620 },
  terminal: { title: "Install updates", color: "#20262A", w: 860, h: 560, noIcon: true },
  console: { title: "Console", color: "#20262A", w: 980, h: 680, noIcon: true },
};

const S = {
  setChoice: {},
  watching: false,
  data: null,
  sel: null,
  tab: "overview",
  filter: "all",
  q: "",
  // Type and sort in VMs and Containers, remembered per browser (guest-list.js, ADR 0043).
  ...readGuestListPrefs(),
  z: 100,
  failed: false,
  server: null,
  serverTab: "overview",
  detail: null,
  detailError: "",
  details: {},
  nets: {},
  loadRun: 0,
  ticks: 0,
};
const wins = {};

/* Desktop */
$("#icons").innerHTML = Object.entries(APPS)
  .filter(([, a]) => !a.noIcon)
  .map(
    ([k, a]) => `
  <button class="icon" data-open="${k}"><span class="tile" style="background:${a.color}"><svg viewBox="0 0 32 32">${GLYPHS[k]}</svg></span>${a.title}</button>`,
  )
  .join("");

/*
 * Icons can be dragged to any spot on the desktop (ADR 0021). They snap to a grid, a drop on another icon swaps
 * the two, and the layout is kept per browser. Keyboard order follows reading order. Phone width keeps the fixed grid. Alt and an arrow key move the
 * focused icon; right-clicking the desktop offers Line up icons.
 */
const ICON_KEY = "bossmox.icons";
const CELL_W = 110,
  CELL_H = 124,
  EDGE = 26;
/** The fixed app order: the default layout, never the order the icons happen to sit in the page. */
const iconApps = () => Object.keys(APPS).filter((k) => !APPS[k].noIcon);
const freeIcons = () => !matchMedia("(max-width:760px)").matches;
// A function, not a const key, because S reads it while the script is still starting.
function readGuestListPrefs() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem("bossmox.guest-list") ?? "null");
  } catch {
    // Storage off or a broken value: the defaults.
  }
  const p = guestListPrefs(saved);
  return { vmType: p.type, vmSort: p.sort };
}
/** Saves only the choice the person just made, so a jump's temporary "all types" never overwrites the stored type. */
function saveGuestListPref(key, value) {
  try {
    const p = readGuestListPrefs();
    localStorage.setItem("bossmox.guest-list", JSON.stringify({ type: p.vmType, sort: p.vmSort, [key]: value }));
  } catch {
    // Storage can be off (a private window); the choice then lasts until the page closes.
  }
}
function readIconSpots() {
  try {
    const saved = JSON.parse(localStorage.getItem(ICON_KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}
function saveIconSpots(spots) {
  try {
    localStorage.setItem(ICON_KEY, JSON.stringify(spots));
  } catch {
    // Storage can be off (a private window); the layout then lasts until the page closes.
  }
}
/** How many cells fit: across up to the health panel, down to the bottom of the desktop. */
function iconRoom() {
  const desk = $("#desk").getBoundingClientRect();
  const side = $("#side").getBoundingClientRect();
  const right = side.width ? side.left - desk.left - 12 : desk.width - EDGE;
  return { cols: Math.max(1, Math.floor((right - EDGE + 6) / CELL_W)), rows: Math.max(1, Math.floor((desk.height - EDGE * 2 + 10) / CELL_H)) };
}
/** Every icon gets a cell inside the room: its saved one if free and still on screen, otherwise the first free one. */
function iconPlan(spots) {
  const { cols, rows } = iconRoom();
  const taken = new Set();
  const plan = {};
  const apps = iconApps();
  apps.forEach((app) => {
    const s = spots[app];
    if (!Array.isArray(s) || s.length !== 2) return;
    const [c, r] = s.map(Number);
    if (!Number.isInteger(c) || !Number.isInteger(r) || c < 0 || r < 0 || c >= cols || r >= rows || taken.has(`${c},${r}`)) return;
    plan[app] = [c, r];
    taken.add(`${c},${r}`);
  });
  // The default fills two columns, across then down, as the fixed grid always did.
  const free = [];
  for (let c = 0; c < Math.max(cols, 2); c++) for (let r = 0; r < rows; r++) free.push([c, r]);
  const twoUp = (i) => [i % Math.min(cols, 2), Math.floor(i / Math.min(cols, 2))];
  apps.forEach((app, i) => {
    if (plan[app]) return;
    let cell = twoUp(i);
    if (taken.has(`${cell[0]},${cell[1]}`) || cell[1] >= rows) cell = free.find(([c, r]) => !taken.has(`${c},${r}`)) ?? cell;
    plan[app] = cell;
    taken.add(`${cell[0]},${cell[1]}`);
  });
  return plan;
}
function layoutIcons() {
  const box = $("#icons");
  if (!freeIcons() || $("#desk").hidden) {
    box.classList.remove("free");
    box.querySelectorAll(".icon").forEach((b) => {
      b.style.removeProperty("left");
      b.style.removeProperty("top");
    });
    return;
  }
  box.classList.add("free");
  const plan = iconPlan(readIconSpots());
  const buttons = [...box.querySelectorAll(".icon")];
  for (const b of buttons) {
    if (b.classList.contains("dragging")) continue;
    const [c, r] = plan[b.dataset.open];
    b.style.left = `${EDGE + c * CELL_W}px`;
    b.style.top = `${EDGE + r * CELL_H}px`;
  }
  // Tab order follows reading order: across each row, then down.
  buttons
    .sort((a, b) => plan[a.dataset.open][1] - plan[b.dataset.open][1] || plan[a.dataset.open][0] - plan[b.dataset.open][0])
    .forEach((b) => {
      box.append(b);
    });
}
/** Puts an app's icon in a cell. Another icon already there swaps into the cell this one left. */
function moveIcon(app, cell) {
  const plan = iconPlan(readIconSpots());
  const from = plan[app];
  const other = Object.keys(plan).find((k) => k !== app && plan[k][0] === cell[0] && plan[k][1] === cell[1]);
  if (other) plan[other] = from;
  plan[app] = cell;
  saveIconSpots(plan);
  layoutIcons();
}
let iconDrag = null;
let swallowClick = false;
$("#icons").addEventListener("pointerdown", (e) => {
  const b = e.target.closest(".icon");
  if (!b || e.button !== 0 || !$("#icons").classList.contains("free")) return;
  iconDrag = { b, x: e.clientX, y: e.clientY, left: b.offsetLeft, top: b.offsetTop, moving: false };
});
document.addEventListener("pointermove", (e) => {
  const d = iconDrag;
  if (!d) return;
  const dx = e.clientX - d.x,
    dy = e.clientY - d.y;
  if (!d.moving) {
    if (Math.hypot(dx, dy) < 6) return;
    d.moving = true;
    d.b.classList.add("dragging");
    d.b.setPointerCapture?.(e.pointerId);
  }
  d.b.style.left = `${d.left + dx}px`;
  d.b.style.top = `${d.top + dy}px`;
});
document.addEventListener("pointerup", () => {
  const d = iconDrag;
  iconDrag = null;
  if (!d?.moving) return;
  d.b.classList.remove("dragging");
  swallowClick = true;
  setTimeout(() => (swallowClick = false), 0);
  const { cols, rows } = iconRoom();
  const col = Math.min(cols - 1, Math.max(0, Math.round((d.b.offsetLeft - EDGE) / CELL_W)));
  const row = Math.min(rows - 1, Math.max(0, Math.round((d.b.offsetTop - EDGE) / CELL_H)));
  moveIcon(d.b.dataset.open, [col, row]);
});
document.addEventListener("pointercancel", () => {
  if (!iconDrag) return;
  iconDrag.b.classList.remove("dragging");
  iconDrag = null;
  layoutIcons();
});
// A drag ends with a click on the icon; that click mustn't open the app.
$("#icons").addEventListener(
  "click",
  (e) => {
    if (!swallowClick) return;
    e.stopPropagation();
    e.preventDefault();
  },
  true,
);
$("#icons").addEventListener("keydown", (e) => {
  const b = e.target.closest(".icon");
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!b || !e.altKey || !step || !$("#icons").classList.contains("free")) return;
  e.preventDefault();
  const { cols, rows } = iconRoom();
  const [c, r] = iconPlan(readIconSpots())[b.dataset.open];
  moveIcon(b.dataset.open, [Math.min(cols - 1, Math.max(0, c + step[0])), Math.min(rows - 1, Math.max(0, r + step[1]))]);
  b.focus();
});
function closeDeskMenu() {
  $("#deskmenu")?.remove();
}
$("#desk").addEventListener("contextmenu", (e) => {
  if (!$("#icons").classList.contains("free") || e.target.closest("#side")) return;
  e.preventDefault();
  closeDeskMenu();
  const m = document.createElement("div");
  m.id = "deskmenu";
  m.setAttribute("role", "menu");
  m.innerHTML = `<button role="menuitem" data-lineup="1">Line up icons</button>`;
  m.style.left = `${Math.min(e.clientX, innerWidth - 180)}px`;
  m.style.top = `${Math.min(e.clientY, innerHeight - 60)}px`;
  document.body.append(m);
  m.querySelector("button").focus();
});
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#deskmenu")) closeDeskMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeDeskMenu();
});
new ResizeObserver(() => layoutIcons()).observe($("#desk"));

const count = (n) => ["No things", "One thing", "Two things", "Three things"][n] ?? `${n} things`;
function overallBars(c, nodeCount) {
  // Whole numbers from 10 GB up, so the amount fits on one line under a gauge.
  const size = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} TB` : n >= 10 ? `${Math.round(n)} GB` : `${Math.round(n * 10) / 10} GB`);
  // A half-circle gauge each. The arc turns the look's warning colour from 80% and its alert colour from 95%.
  const gauge = (label, value, pct) => {
    const p = Math.max(0, Math.min(Math.round(pct), 100));
    const level = p >= 95 ? "bad" : p >= 80 ? "warn" : "";
    return `<div class="gauge ${level}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="${label}, ${p}%, ${value}">
      <svg viewBox="0 0 100 56" aria-hidden="true"><path class="track" d="M8 50 A42 42 0 0 1 92 50" pathLength="100"/><path class="fill" d="M8 50 A42 42 0 0 1 92 50" pathLength="100" stroke-dasharray="${p} 100"/></svg>
      <b>${p}%</b><span>${label}</span><small>${value}</small></div>`;
  };
  return `<div class="overall" aria-label="${nodeCount === 1 ? "This node" : "Whole cluster"}">
    ${gauge("Processor", `${c.cores} cores`, c.cpuPct)}
    ${gauge("Memory", `${size(c.memUsedGb)} of ${size(c.memTotalGb)}`, c.memPct)}
    ${gauge("Storage", `${size(c.diskUsedGb)} of ${size(c.diskTotalGb)}`, c.diskPct)}
  </div>`;
}
function ago(t) {
  const s = Math.max(0, Math.round(Date.now() / 1000 - (t ?? 0)));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return when(t);
}
function renderTaskFeed() {
  const box = $("#taskfeed");
  const feed = S.data?.tasks;
  box.hidden = !feed;
  if (!feed) return;
  const dot = { running: "busy", ok: "running", warning: "warn", failed: "warn" };
  const word = { running: "Running", ok: "Finished", warning: "Finished with warnings", failed: "Failed" };
  const row = (t) =>
    `<button class="taskrow ${t.result === "failed" ? "bad" : ""}" data-taskview="${esc(t.upid)}" data-tasknode="${esc(t.node)}"><span class="dot ${dot[t.result]}"></span><span><b>${esc(t.what)}${t.target ? `: ${esc(t.target)}` : ""}</b><small>${word[t.result]} on ${esc(t.node)}, ${esc(ago(t.result === "running" ? t.startedAt : (t.endedAt ?? t.startedAt)))}</small></span></button>`;
  box.innerHTML = `<h2>Tasks</h2><p class="sub">${feed.running ? `${feed.running} running now` : "Nothing running now"}</p>
    ${feed.items.length ? `<div class="taskrows">${feed.items.map(row).join("")}</div>` : `<p class="meta">Nothing has run recently.</p>`}
    <p class="seeall"><button class="linkbtn" data-tasklog="all">See all tasks</button></p>`;
}
/* Every task on every node. The list arrives whole, so choosing a node or typing in the search box is instant. */
const taskRow = (t) => {
  const dot = { running: "busy", ok: "running", warning: "warn", failed: "warn" };
  const word = { running: "Running", ok: "Finished", warning: "Finished with warnings", failed: "Failed" };
  return `<button class="taskrow ${t.result === "failed" ? "bad" : ""}" data-taskview="${esc(t.upid)}" data-tasknode="${esc(t.node)}"><span class="dot ${dot[t.result]}"></span><span><b>${esc(t.what)}${t.target ? `: ${esc(t.target)}` : ""}</b><small>${esc(word[t.result])} on ${esc(t.node)}, ${esc(when(t.startedAt))}${t.who ? `, by ${esc(t.who)}` : ""}</small></span></button>`;
};
function drawTaskLog() {
  const list = $("#tlnodes");
  const rows = $("#tlrows");
  if (!list || !rows) return;
  const nodes = S.data?.nodes ?? [];
  const on = S.tlNode ?? "all";
  const log = S.taskLog;
  const count = (name) => {
    if (!log) return "";
    const n = log.items.filter((t) => name === "all" || t.node === name).length;
    return `<small>${n}${log.more ? "+" : ""} ${n === 1 ? "task" : "tasks"}</small>`;
  };
  const dotFor = (n) => `<span class="dot ${n.online ? "running" : "warn"}"></span>`;
  list.innerHTML = [
    `<button class="row ${on === "all" ? "on" : ""}" data-tlnode="all"><span></span><b>All nodes</b>${count("all")}</button>`,
    ...nodes.map((n) => `<button class="row ${n.name === on ? "on" : ""}" data-tlnode="${esc(n.name)}">${dotFor(n)}<b>${esc(n.name)}</b>${count(n.name)}</button>`),
  ].join("");
  if (!log) {
    rows.innerHTML = `<p class="empty">${esc(S.taskLogError || "Looking for tasks on every node.")}</p>`;
    return;
  }
  const q = (S.tlQ ?? "").toLowerCase();
  const shown = log.items.filter(
    (t) => (on === "all" || t.node === on) && (S.tlShow !== "problems" || t.result === "failed" || t.result === "warning") && `${t.what} ${t.target} ${t.who}`.toLowerCase().includes(q),
  );
  const paged = shown.slice(0, S.tlRows ?? 200);
  const missing = log.unreachable.filter((n) => on === "all" || n === on);
  rows.innerHTML = `${missing.length ? `<p class="meta">Couldn't reach ${esc(missing.join(", "))}, so its tasks aren't here.</p>` : ""}
    ${paged.map(taskRow).join("") || `<p class="empty">No tasks match.</p>`}
    ${shown.length > paged.length || log.more ? `<p class="seeall"><button class="linkbtn" data-tlmore="1">Show more</button></p>` : ""}`;
}
async function loadTaskLog() {
  const run = S.loadRun;
  try {
    const log = await signal(`api/tasks?limit=${S.tlLimit ?? 200}`);
    if (run !== S.loadRun) return;
    const changed = JSON.stringify(log) !== JSON.stringify(S.taskLog);
    S.taskLog = log;
    S.taskLogError = "";
    if (changed) drawTaskLog();
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.taskLogError = err.message || "BossMox lost contact with Proxmox.";
    if (!S.taskLog) drawTaskLog();
  }
}
function moreTasks() {
  S.tlRows = (S.tlRows ?? 200) + 200;
  const log = S.taskLog;
  if (log?.more && S.tlRows > (S.tlLimit ?? 200)) {
    S.tlLimit = Math.min((S.tlLimit ?? 200) * 2, 2000);
    return loadTaskLog();
  }
  drawTaskLog();
}
async function viewTask(node, upid) {
  const title = S.data?.tasks.items.find((t) => t.upid === upid) ?? S.taskLog?.items.find((t) => t.upid === upid);
  const heading = title ? `${title.what}${title.target ? `: ${title.target}` : ""}` : "Task";
  try {
    const view = await signal(`api/task?full=1&server=${encodeURIComponent(node)}&task=${encodeURIComponent(upid)}`);
    const words = !view.finished ? "Still running." : { ok: "Finished.", warning: "Finished with warnings.", failed: `It failed. ${view.message}` }[view.result];
    dialog(`<h3>${esc(heading)}</h3><p class="${view.result === "failed" ? "loginerr" : ""}">${esc(words)}</p>
      ${view.lines?.length ? `<pre class="tasklog whole">${esc(view.lines.join("\n"))}</pre>` : ""}${closeRow}`);
    const log = $("#dialog .tasklog");
    if (log) log.scrollTop = log.scrollHeight;
  } catch (err) {
    if (err.message !== "signed out") dialog(`<h3>${esc(heading)}</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}
function renderHealth() {
  renderTaskFeed();
  const h = $("#health");
  if (!S.data) {
    h.innerHTML = S.failed ? `<h1>Can't reach Proxmox</h1><p class="sub">${esc(S.failed)}</p><p class="meta">Trying again every 10 seconds.</p>` : `<h1>Connecting to Proxmox</h1>`;
    return;
  }
  const { nodes, vms, storage } = S.data;
  const avail = S.data.update?.available;
  const issues = [...(avail ? [{ kind: "bossmox-update", title: `BossMox ${avail.version} is available`, detail: "" }] : []), ...proxmoxIssues(), ...S.data.issues, ...diskIssues()];
  const up = nodes.filter((n) => n.online).length;
  const guests = vms.filter((v) => !v.template);
  const run = guests.filter((v) => v.running).length;
  const free = storage.reduce((sum, s) => sum + s.freeGb, 0);
  const freeText = free >= 1024 ? `${(free / 1024).toFixed(1)} TB` : `${Math.round(free)} GB`;
  const notes = readNotices();
  const keys = issues.map(noticeKey);
  const kept = notes.dismissed.filter((k) => keys.includes(k));
  // A problem that clears is forgotten, so it shows again if it ever comes back.
  if (kept.length !== notes.dismissed.length) saveNotices({ ...notes, dismissed: kept });
  const shown = issues.filter((i) => !kept.includes(noticeKey(i)));
  const heading = shown.length ? `${count(shown.length)} worth a look` : issues.length ? "Nothing new worth a look" : "Everything looks good";
  const controls = [
    `<button class="linkbtn" data-open="health">Open the health check</button>`,
    shown.length ? `<button class="linkbtn" data-noticetoggle="1" aria-expanded="${!notes.collapsed}">${notes.collapsed ? "Show notices" : "Hide notices"}</button>` : "",
    kept.length ? `<button class="linkbtn" data-noticerestore="1">Bring back ${kept.length} dismissed</button>` : "",
  ]
    .filter(Boolean)
    .join("");
  h.innerHTML = `
    <h1>${heading}</h1>
    <p class="sub">${up} of ${nodes.length} ${nodes.length === 1 ? "node" : "nodes"} online. ${run} of ${guests.length} ${guests.length === 1 ? "VM or container" : "VMs and containers"} running, and ${freeText} free.</p>
    ${overallBars(S.data.cluster, nodes.length)}
    ${runLine()}
    <div class="rack">${nodes
      .map((n) => {
        const on = vms.filter((v) => v.node === n.name);
        return `<button class="ru" data-server="${esc(n.name)}"><span>${esc(n.name)}</span>
        <span class="leds">${on.map((v) => `<i class="${!v.running ? "off" : v.issues.length ? "w" : ""}"></i>`).join("")}</span>
        <small>${n.online ? `${n.cpuPct}% busy` : "Offline"}</small></button>`;
      })
      .join("")}</div>
    ${shown.length && !notes.collapsed ? `<div class="look-items">${shown.map((i) => `<div class="look-row"><button class="look-item" ${i.vmId ? `data-vm="${i.vmId}"` : i.kind === "bossmox-update" ? 'data-bmupdate="1"' : i.kind === "pve-ended" ? 'data-open="health"' : i.kind === "pve-updates" ? 'data-rolling="1"' : 'data-open="storage"'}><span class="dot warn"></span><span>${esc(i.title)}</span></button><button class="look-x" data-noticex="${esc(noticeKey(i))}" aria-label="Dismiss ${esc(i.title)}" title="Dismiss">&times;</button></div>`).join("")}</div>` : ""}
    ${controls ? `<div class="look-controls">${controls}</div>` : ""}`;
}

/* Health check (ADR 0017): every check, the passes included, each problem with its fix. */
const HC_ORDER = { bad: 0, warn: 1, tip: 2, ok: 3, off: 4 };
const HC_WORDS = { bad: "Needs attention", warn: "Worth a look", tip: "Best practice", ok: "Looks good", off: "Turned off" };
/*
 * Best-practice items can be dismissed in this browser (ADR 0035). The key includes the detail, so one whose situation
 * changes shows again.
 */
const HC_DISMISSED = "bossmox-hc-dismissed";
const hcKey = (c) => `${c.id}:${c.detail}`;
function hcDismissed() {
  try {
    const list = JSON.parse(localStorage.getItem(HC_DISMISSED) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function hcSaveDismissed(list) {
  try {
    localStorage.setItem(HC_DISMISSED, JSON.stringify(list));
  } catch {
    /* kept for this page only */
  }
}
function healthFix(f) {
  if (!f) return "";
  const b = (attrs) => `<button class="btn" ${attrs}>${esc(f.label)}</button>`;
  switch (f.kind) {
    case "channel":
      return b(`data-channel="${esc(f.channel)}" data-channelserver="${esc(f.node)}"`);
    case "updates":
      return b(`data-hcupdates="${esc(f.node)}"`);
    case "protect":
      return b(`data-protect="1"`);
    case "add-storage":
      return b(`data-hcadd="1"`);
    case "open-storage":
      return b(`data-hcstore="${esc(f.node ?? "")}"`);
    case "tasks":
      return b(`data-tasklog="${esc(f.node)}"`);
    case "boot-on":
      return b(`data-hcboot="${esc(f.vmids.join(","))}"`);
    case "open-vm":
      return b(`data-vm="${f.vmids[0]}"`);
    case "backups-elsewhere":
      return b(`data-backupselsewhere="off"`);
    case "bossmox-update":
      return b(`data-bmupdate="1"`);
    case "update-check":
      return b(`data-updatecheck="${S.data?.update?.on === false ? "on" : "off"}"`);
    case "check-now":
      return b(`data-checknow="1"`);
    case "settings":
      return b(`data-open="settings"`);
    case "upgrade":
      return b(`data-upgrade="1"`);
    case "move-network":
      return b(`data-movefix="1"`);
    case "ha-policy":
      return b(`data-hapolicy="1"`);
    case "keep-address":
      return b(`data-keepaddr="1"`);
    case "leftover":
      return b(`data-leftover="1"`);
    case "ha-recover":
      return b(`data-harecover="${f.vmids[0]}" data-hanode="${esc(f.node)}"`);
    default:
      return "";
  }
}
function drawHealthCheck() {
  const box = $("#hcbox");
  if (!box) return;
  const checks = S.healthChecks;
  if (!checks) {
    box.innerHTML = `<p class="empty">${esc(S.healthError || "Checking everything. This takes a few seconds.")}</p>`;
    return;
  }
  const bad = checks.filter((c) => c.status === "bad").length;
  const warn = checks.filter((c) => c.status === "warn").length;
  const head = bad ? `${bad === 1 ? "One thing needs" : `${bad} things need`} attention` : warn ? `${warn === 1 ? "One thing is" : `${warn} things are`} worth a look` : "Everything looks good";
  const gone = hcDismissed();
  const hidden = checks.filter((c) => c.status === "tip" && gone.includes(hcKey(c)));
  // A dismissed key that no longer matches anything is forgotten, so it shows if it ever comes back.
  const live = gone.filter((k) => checks.some((c) => hcKey(c) === k));
  if (live.length !== gone.length) hcSaveDismissed(live);
  const shown = checks.filter((c) => !hidden.includes(c));
  const groups = ["Nodes", "Backups", "Storage", "Guests", "BossMox"]
    .map((g) => [g, shown.filter((c) => c.group === g).sort((a, b) => HC_ORDER[a.status] - HC_ORDER[b.status])])
    .filter(([, l]) => l.length);
  box.innerHTML = `<div class="sttop"><div><h2 class="hchead">${esc(head)}</h2><p class="meta" style="margin:2px 0 0">${checks.length} checks, ${checks.filter((c) => c.status === "ok").length} passed${checks.some((c) => c.status === "off") ? `, ${checks.filter((c) => c.status === "off").length} turned off` : ""}.${hidden.length ? ` <button class="linkbtn" data-hcback="1">Bring back ${hidden.length} dismissed</button>` : ""}</p></div><div class="actions"><button class="btn" data-hcagain="1">Check again</button></div></div>
    ${S.data?.cluster ? overallBars(S.data.cluster, S.data.nodes.length) : ""}
    ${groups
      .map(
        ([g, list]) =>
          `<h3 class="sthd">${esc(g)}</h3><div class="stgroup hcgroup">${list
            .map(
              (c) => `<div class="hcrow ${c.status}"><span class="dot ${c.status === "ok" ? "running" : c.status === "off" ? "" : c.status === "tip" ? "tip" : "warn"}" aria-hidden="true"></span>
      <div class="hctext"><b>${esc(c.title)}</b><span class="sr">${HC_WORDS[c.status]}.</span>${c.detail ? `<small>${esc(c.detail)}</small>` : ""}</div><div class="actions">${c.status === "ok" && c.fix?.kind !== "check-now" ? "" : healthFix(c.fix)}${c.id === "scheduled" && c.status === "warn" ? `<button class="btn" data-backupselsewhere="on">We back up another way</button>` : ""}${c.id === "bossmox-version" && (c.status === "ok" || c.fix?.kind === "bossmox-update") ? `<button class="btn" data-updatecheck="off">Stop checking</button>` : ""}${c.status === "tip" ? `<button class="look-x" data-hcx="${esc(hcKey(c))}" aria-label="Dismiss ${esc(c.title)}" title="Dismiss">&times;</button>` : ""}</div></div>`,
            )
            .join("")}</div>`,
      )
      .join("")}`;
}
async function loadHealthCheck() {
  const run = S.loadRun;
  try {
    const { checks } = await signal(`api/health${S.healthAgain ? "?again=1" : ""}`);
    S.healthAgain = false;
    if (run !== S.loadRun) return;
    S.healthChecks = checks;
    S.healthError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.healthError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawHealthCheck();
}

/*
 * Settings (ADR 0029). Recommended settings are Proxmox's own cluster options, read fresh each time, each a switch
 * with what it does and why. A flip asks first and names the change.
 */
function drawSettings() {
  const box = $("#setbox");
  if (!box) return;
  const list = S.recommended;
  if (!list) {
    box.innerHTML = `<p class="empty">${esc(S.recommendedError || "Reading the cluster's settings.")}</p>`;
    return;
  }
  const leaning = list.filter((s) => s.recommend !== null);
  const matching = leaning.filter((s) => s.on === s.recommend).length;
  const advice = (s) => (s.recommend === null ? "" : s.on === s.recommend ? `<span class="rec ok">As recommended</span>` : `<span class="rec">Recommended ${s.recommend ? "on" : "off"}</span>`);
  const pick = (s) =>
    s.choices?.length > 1 || (s.choices?.length && !s.on)
      ? `<select class="setpick" data-setpick="${esc(s.id)}" aria-label="${esc(s.title)}: choice" ${s.can ? "" : "disabled"}>${s.choices.map((c) => `<option value="${esc(c.value)}" ${c.value === (S.setChoice[s.id] ?? s.choice) ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select>`
      : "";
  const locked = (s) => !s.can || (s.onlyOn && s.on);
  box.innerHTML = `<div class="sttop"><div><h2 class="hchead">Recommended settings</h2><p class="meta" style="margin:2px 0 0">${matching} of ${leaning.length} set the way BossMox recommends. These are Proxmox's own settings, so they apply however you manage the cluster.</p></div><div class="actions"><button class="btn" data-setagain="1">Read again</button></div></div>
    <div class="stgroup">${list
      .map(
        (s) => `<div class="setrow">
      <div class="hctext"><b>${esc(s.title)}</b>${advice(s)}<small>${esc(s.detail)}</small>${s.why && !s.can ? `<small class="setwhy">${esc(s.why)}</small>` : ""}${pick(s)}</div>
      <button class="sw" role="switch" aria-checked="${s.on}" aria-label="${esc(s.title)}" data-setsw="${esc(s.id)}" ${locked(s) ? "disabled" : ""}><i></i></button></div>`,
      )
      .join("")}</div>
    ${alertsSection()}
    ${redundancySection()}
    ${supportSection()}`;
}

/* Supporting BossMox (#40): one quiet line in Settings, never a pop-up. Same words as the README. */
function supportSection() {
  return `<h3 class="sthd">Supporting BossMox</h3><div class="stgroup"><div class="setrow"><div class="hctext"><b>Free and open source</b><small>If BossMox helps you, you can support Rocky's work on it through GitHub Sponsors. Sponsorships go to Rocky personally.</small></div><div class="actions"><a class="btn" href="https://github.com/sponsors/twogunrock" target="_blank" rel="noopener noreferrer">Sponsor on GitHub</a></div></div></div>`;
}

/* Alerts (ADR 0038): Proxmox's own notifications, sent to a phone or a chat. Secrets go to Proxmox and are kept nowhere here. */
const AL_NAMES = { ntfy: "ntfy (phone push)", email: "Email (Outlook)", discord: "Discord", slack: "Slack", teams: "Microsoft Teams", gotify: "Gotify" };
const AL_HELP = {
  ntfy: "Free phone push. Install the ntfy app, subscribe to a topic name only you know, and type the same name here. Use your own ntfy server if you have one.",
  discord: "In the Discord channel: Edit channel, Integrations, Webhooks, New webhook, Copy webhook URL. Paste it here.",
  slack: "In Slack: create an incoming webhook for the channel (Slack's Incoming Webhooks app) and paste its link here.",
  teams: 'In the Teams channel: Workflows, "Post to a channel when a webhook request is received", then copy the link it gives and paste it here.',
  gotify: "Your Gotify server's address and an app token from its Apps page.",
  email:
    "Sends from an Outlook.com, Hotmail or Microsoft 365 account you sign in with. BossMox can send as that account and can't read its mail. A Microsoft 365 work account needs its admin to approve BossMox once.",
};
function alertsSection() {
  const a = S.alerts;
  if (!a) return "";
  let detail;
  let tag;
  let action = "";
  if (a.kind) {
    tag = a.confirmed ? `<span class="rec ok">Set up</span>` : `<span class="rec">Not checked yet</span>`;
    const what = ["failures and warnings", ...(a.updates ? ["new updates"] : []), ...(a.allBackups ? ["every backup"] : [])];
    const said = what.length > 1 ? `${what.slice(0, -1).join(", ")} and ${what.at(-1)}` : what[0];
    const to = a.kind === "email" && S.email?.account ? `${S.email.to.join(", ")}, from ${S.email.account}` : `${AL_NAMES[a.kind]}${a.where ? ` (${a.where})` : ""}`;
    detail = `${a.kind === "email" ? "BossMox emails" : "Proxmox sends"} ${said} to ${to}.${a.confirmed ? "" : " Send a test, and say whether it came."}`;
    if (a.canChange) action = `<button class="btn" data-altest="1">Send a test</button><button class="btn" data-alsetup="1">Change</button><button class="btn" data-aloff="1">Turn off</button>`;
  } else if (a.others.length) {
    tag = `<span class="rec ok">Set up</span>`;
    detail = `Proxmox sends alerts through ${a.others.join(", ")}, set up outside BossMox.`;
  } else {
    tag = `<span class="rec">Best practice</span>`;
    detail = "Right now a fenced node, a failed backup or a failed replication tells no one. Proxmox can send them to your phone or a chat channel, even when BossMox is down.";
    if (a.canChange) action = `<button class="btn primary" data-alsetup="1">Set up</button>`;
  }
  if (!a.canChange) detail += " Changing alerts needs the Mapping.Modify permission on /mapping/notifications in Proxmox.";
  return `<h3 class="sthd">Alerts</h3><div class="stgroup"><div class="setrow"><div class="hctext"><b>When something fails</b>${tag}<small>${esc(detail)}</small></div><div class="actions">${action}</div></div></div>`;
}
function openAlertsSetup(kind = null) {
  const a = S.alerts;
  if (!a) return;
  const k = kind ?? a.kind ?? "ntfy";
  const changing = a.kind === k;
  const keepNote = changing ? `<p class="meta">Leave this empty to keep the one Proxmox has. To send somewhere new, paste it again.</p>` : "";
  const fields =
    k === "ntfy"
      ? `<label class="field restartname"><span>Topic</span><input id="altopic" autocomplete="off" spellcheck="false" placeholder="a name only you know"></label>
       <label class="field restartname"><span>ntfy server (optional)</span><input id="alserver" autocomplete="off" spellcheck="false" placeholder="https://ntfy.sh"></label>
       <label class="field restartname"><span>Access token (optional)</span><input id="altoken" type="password" autocomplete="off"></label>`
      : k === "gotify"
        ? `<label class="field restartname"><span>Gotify address</span><input id="alserver" autocomplete="off" spellcheck="false" placeholder="https://push.example.org"></label>
       <label class="field restartname"><span>App token</span><input id="altoken" type="password" autocomplete="off"></label>`
        : k === "email"
          ? emailFields()
          : `<label class="field restartname"><span>Webhook link</span><input id="allink" type="password" autocomplete="off" spellcheck="false"></label>`;
  dialog(`<h3>${changing ? "Change alerts" : "Send Proxmox's alerts somewhere"}</h3>
    <p>${k === "email" ? "Proxmox hands these to BossMox, which emails them. While BossMox is down they don't arrive: for alerts that do, pick one of the others." : "Proxmox itself sends these, so they arrive even when BossMox is down."}</p>
    <label class="field restartname"><span>Send them to</span><select id="alkind">${Object.entries(AL_NAMES)
      .map(([v, l]) => `<option value="${v}" ${v === k ? "selected" : ""}>${esc(l)}</option>`)
      .join("")}</select></label>
    <p class="meta">${esc(AL_HELP[k])}</p>
    ${fields}
    ${k === "email" ? "" : keepNote}
    <p class="meta">${k === "email" ? "Saving gives each node BossMox's certificate, so Proxmox can reach BossMox over HTTPS. It can vouch for BossMox's own address and nothing else. Sign in as root@pam to do it. BossMox keeps the Outlook sign-in encrypted." : `${a.viaProxy ? "BossMox runs behind your own proxy here: what you type is encrypted to that proxy, and the step from it to BossMox is yours to secure. " : "What you type goes to Proxmox encrypted. "}Proxmox keeps it in its own private settings to send the alerts; BossMox doesn't keep it anywhere.`}</p>
    <label class="check"><input type="checkbox" checked disabled> Failures and warnings: fenced nodes, failed backups, failed replication</label>
    <label class="check"><input type="checkbox" id="alupdates" ${a.kind ? (a.updates ? "checked" : "") : "checked"}> New updates are available</label>
    <label class="check"><input type="checkbox" id="albackups" ${a.allBackups ? "checked" : ""}> Every backup, including the ones that worked</label>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-algo="1">Save and send a test</button></div>`);
}
async function saveAlerts() {
  const v = (id) => $(id)?.value?.trim() ?? "";
  const body = {
    server: onlineNodes()[0],
    kind: $("#alkind").value,
    alertServer: v("#alserver"),
    topic: v("#altopic"),
    link: v("#allink"),
    token: v("#altoken"),
    updates: $("#alupdates").checked,
    allBackups: $("#albackups").checked,
  };
  if (body.kind === "email") {
    if (!S.email?.account) return formError("Connect an Outlook account first.");
    const to = v("#alto");
    if (to !== S.email.to.join(", ")) {
      const r = await post("api/action/email-recipients", { server: body.server, to });
      if (!r.ok) return formError((await r.json()).error);
    }
    const go = document.querySelector("[data-algo]");
    if (go) {
      go.disabled = true;
      go.textContent = "Setting up the nodes";
    }
  }
  try {
    const res = await post("api/action/alerts-save", body);
    const out = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) return formError(out.error);
  } catch (err) {
    return formError(err.message || "BossMox lost contact with Proxmox.");
  }
  sendAlertTest();
}
async function sendAlertTest() {
  dialog(`<h3>Sending a test</h3><p>Proxmox is sending a test alert.</p>`);
  try {
    const res = await post("api/action/alerts-test", { server: onlineNodes()[0] });
    const out = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(out.error);
  } catch (err) {
    S.afterTask = () => loadSettings();
    return dialog(
      `<h3>The test didn't send</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><p class="meta">${S.alerts?.kind === "email" ? "Check Health check for a node without BossMox's certificate, and that the Outlook account is still connected." : "Check the link or token, and that the node can reach the service."}</p>${closeRow}`,
    );
  }
  dialog(`<h3>Did the test arrive?</h3><p>Proxmox sent a test alert. It should show up within a minute.</p>
    <div class="row-end"><button class="btn" data-alno="1">It didn't</button><button class="btn primary" data-alyes="1">It arrived</button></div>`);
}
async function confirmAlerts(arrived) {
  if (!arrived) {
    S.afterTask = () => loadSettings();
    return dialog(
      `<h3>It didn't arrive</h3><p>${S.alerts?.kind === "email" ? "Look in the junk folder first: a first email from a new sender often lands there. Then check the addresses under Change." : "Usual causes: a typo in the link, topic or token; the ntfy app subscribed to a different topic; or the nodes can't reach the service (a firewall, or no internet). Change fixes the first two."}</p>${closeRow}`,
    );
  }
  try {
    const res = await post("api/action/alerts-confirm", { server: onlineNodes()[0] });
    if (!res.ok) throw new Error((await res.json()).error);
  } catch (err) {
    return dialog(`<h3>That wasn't saved</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  S.healthChecks = null;
  S.healthAgain = true;
  closeDialog();
  loadSettings();
}

/* Email through Outlook (ADR 0040): connect by code, then the addresses alerts go to. */
function emailFields() {
  const m = S.email;
  if (!m?.ready) return `<p class="loginerr">This BossMox install needs updating before it can send email.</p>`;
  if (!m.account) return `<p>No account is connected yet.</p><div class="actions"><button class="btn primary" data-emconnect="1">Connect an Outlook account</button></div>`;
  return `<p class="meta">Sends from <b>${esc(m.account)}</b>. <button class="btn" data-emconnect="1">Use another account</button></p>
    <label class="field restartname"><span>Send to</span><input id="alto" autocomplete="off" spellcheck="false" value="${esc(m.to.join(", "))}"></label>
    <p class="meta">Up to 10 addresses, separated by commas.</p>`;
}
async function connectOutlook() {
  dialog(`<h3>Connecting Outlook</h3><p>Asking Microsoft for a sign-in code.</p>`);
  try {
    const res = await post("api/action/email-start", { server: onlineNodes()[0] });
    const out = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(out.error);
  } catch (err) {
    S.afterTask = () => loadSettings();
    return dialog(`<h3>Microsoft didn't start the sign-in</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Microsoft.")}</p>${closeRow}`);
  }
  waitForOutlook();
}
async function waitForOutlook() {
  S.emailWait = (S.emailWait ?? 0) + 1;
  const run = S.emailWait;
  for (;;) {
    const m = await signal("api/email").catch(() => null);
    if (run !== S.emailWait) return;
    if (m) S.email = m;
    const s = m?.signIn;
    if (m?.account && !s) return openAlertsSetup("email");
    if (s?.error) {
      S.afterTask = () => loadSettings();
      return dialog(`<h3>The sign-in didn't finish</h3><p class="loginerr">${esc(s.error)}</p>${closeRow}`);
    }
    if (s?.code && !$("#emcode"))
      dialog(`<h3>Sign in to Outlook</h3>
        <p>On any device, open <a href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">${esc(s.link.replace(/^https:\/\//, ""))}</a> and enter this code:</p>
        <p class="emcode" id="emcode">${esc(s.code)}</p>
        <p class="meta">Sign in with the account alerts should come from, and approve BossMox. It asks to send mail as you and to stay signed in; it can't read your mail. This window moves on by itself.</p>
        <div class="row-end"><button class="btn" data-emcancel="1">Cancel</button></div>`);
    await new Promise((r) => setTimeout(r, 3000));
    if (run !== S.emailWait || !$("#emcode")) return;
  }
}
async function cancelOutlook() {
  S.emailWait = (S.emailWait ?? 0) + 1;
  await post("api/action/email-cancel", { server: onlineNodes()[0] }).catch(() => null);
  closeDialog();
  loadSettings();
}

/*
 * Getting ready to upgrade Proxmox (ADR 0042): Proxmox's own checker on every node, read and explained, beside
 * BossMox's own checks. Nothing is changed on the nodes.
 */
const UP_HANDLING = {
  blocks: ["bad", "Fix first"],
  fix: ["warn", "BossMox can fix this"],
  bossmox: ["ok", "BossMox takes care of it"],
  advice: ["off", "Good to know"],
};
const upgrading = (u) => Object.values(u?.upgrades ?? {}).some((j) => !j.finishedAt);
/** What a node runs now: an upgrade since the check (one node, or a cluster run) beats what the check read. */
function nowOn(n, up, checkedAt) {
  // Only an upgrade that ended after the check is newer than what the check read: an old run's record stays on disk.
  const since = (at) => (at ?? Number.POSITIVE_INFINITY) > (checkedAt ?? 0);
  const ran = since(S.run?.finishedAt) && S.run?.nodes?.find((x) => x.name === n.node && x.phase === "done" && x.upgrade?.version);
  return (up?.phase === "done" && since(up.finishedAt) && up.version) || ran?.upgrade?.version || n.version;
}
/** Upgrade this node (ADR 0044): offered when the cluster is ready, nothing else runs, and this node isn't on the new version. */
function canUpgradeOne(u, n, up, src) {
  if (!u.ready || u.running || upgrading(u) || S.run?.running || src?.backup) return false;
  const major = Number.parseInt(nowOn(n, up, u.checkedAt) ?? "", 10);
  return Number.isFinite(major) && major < Number(u.to);
}
function upgradeBody(u) {
  if (!u.checkedAt && !u.running) return `<p>BossMox runs Proxmox's own upgrade checker on every node, one at a time, and explains what it finds. It only reads: nothing on the nodes changes.</p>`;
  if (u.running) return `<p>Running Proxmox's checker on each node. This takes about a minute per node.</p>`;
  const verdict = u.ready
    ? `<p class="okline">Nothing stands in the way of upgrading to Proxmox VE ${esc(String(u.to))}.</p>`
    : `<p class="loginerr">${u.blocking === 1 ? "One thing has" : `${u.blocking} things have`} to be fixed before upgrading${u.to ? ` to Proxmox VE ${esc(String(u.to))}` : ""}.</p>`;
  const nodeBlock = (n) => {
    const counts = n.counts
      ? `${n.counts.passed} passed, ${n.counts.warnings} ${n.counts.warnings === 1 ? "warning" : "warnings"}, ${n.counts.failures} ${n.counts.failures === 1 ? "failure" : "failures"}`
      : "";
    const items = n.items
      .map((i, idx) => {
        const [tone, words] = UP_HANDLING[i.handling] ?? UP_HANDLING.advice;
        const at = `${n.node}:${idx}`;
        return `<div class="snap"><div><span class="dot ${tone}"></span><b>${esc(i.title)}</b> <span class="rec${tone === "ok" ? " ok" : ""}">${esc(words)}</span>${helpButton(i.help, at, i.title)}${i.detail ? `<small>${esc(i.detail)}</small>` : ""}${S.helpOpen === at ? helpBox(i.help) : ""}${i.fixId === "lvm-autoactivation" ? `<div class="actions"><button class="btn" data-upfix="lvm">Turn it off</button></div>` : ""}${i.original && i.original !== i.title ? `<details class="hbdetails"><summary>Proxmox's words</summary><pre class="meta">${esc(i.original)}</pre></details>` : ""}</div></div>`;
      })
      .join("");
    const pin = u.fixes?.pins?.[n.node];
    const pinWords = !pin
      ? "Before this node restarts for the upgrade, BossMox pins its port names, so a new kernel can't rename them."
      : !pin.ok
        ? `Pinning didn't work: ${pin.error}`
        : pin.already
          ? "Every port already has a fixed name, so a new kernel can't rename them."
          : `Pinned: ${pin.renames.map((r) => `${r.from} becomes ${r.to}`).join(", ")}, at the next restart.${pin.kept?.length ? ` ${pin.kept.map((k) => k.name).join(", ")} ${pin.kept.length === 1 ? "keeps its name" : "keep their names"}: another file already fixes ${pin.kept.length === 1 ? "it" : "them"}.` : ""}`;
    const up = u.upgrades?.[n.node];
    const upWords = up
      ? up.phase === "done"
        ? `<div class="snap"><div><span class="dot ok"></span><b>Upgraded to Proxmox VE ${esc(up.version ?? String(up.to))}</b><small>Running kernel ${esc(up.kernel ?? "unknown")}.${up.keptConfig?.length ? ` These config files had been changed, so they were kept, with the new version beside each as .dpkg-dist: ${esc(up.keptConfig.join(", "))}.` : ""}${up.freeChannel?.turnedOff?.length ? ` It stays on the free update channel: BossMox turned off the paid source the upgrade added (${esc(up.freeChannel.turnedOff.join(", "))}).` : ""}${up.freeChannel?.note ? ` ${esc(up.freeChannel.note)}` : ""}</small></div></div>`
        : up.phase === "failed"
          ? `<div class="snap"><div><span class="dot bad"></span><b>The upgrade stopped</b><small>${esc(up.error ?? "")}</small></div></div>`
          : `<div class="snap"><div><span class="dot warn"></span><b>Upgrading to Proxmox VE ${esc(String(up.to))}</b><small>You can close this window; the upgrade carries on.</small>${upSteps(up)}</div></div>`
      : "";
    const src = u.sources?.[n.node];
    const srcErr = src?.error ? `<p class="loginerr">${esc(src.error)}</p>` : "";
    const srcBack = src?.backup && !src.switchedAt ? `<div class="actions"><button class="btn" data-upsrcback="${esc(n.node)}">Put the old sources back</button></div>` : "";
    const srcWords = upWords
      ? `${upWords}${up?.phase === "failed" && src?.backup ? `${srcErr}<div class="actions"><button class="btn" data-upsrcback="${esc(n.node)}">Put the old sources back</button></div>` : ""}`
      : src?.backup && !src.switchedAt
        ? `${srcErr}${srcBack}`
        : src?.backup
          ? `<div class="snap"><div><span class="dot warn"></span><b>Update sources switched to the next release</b><small>Normal updates are held for this node until it's upgraded or the old sources are back.${src.others?.length ? ` Left as they were: ${esc(src.others.map((o) => o.uri).join(", "))}.` : ""}</small></div><div class="actions"><button class="btn primary" data-upnode="${esc(n.node)}">Upgrade to Proxmox VE ${esc(String(u.to ?? ""))}</button><button class="btn" data-upsrcback="${esc(n.node)}">Put the old sources back</button></div></div>${srcErr}`
          : src?.error
            ? `<p class="loginerr">${esc(src.error)}</p>`
            : "";
    return `<div class="restartlist"><div class="snap"><div><b>${esc(n.node)}</b><small>${nowOn(n, up, u.checkedAt) ? `Proxmox VE ${esc(nowOn(n, up, u.checkedAt))}` : "Version unknown"}${counts ? `. Checker: ${esc(counts)}` : ""}</small><small>${esc(pinWords)}${helpButton("upgrade-port-names", `${n.node}:pin`, "Pinning the port names")}</small></div>${!pin?.ok || canUpgradeOne(u, n, up, src) ? `<div class="actions">${canUpgradeOne(u, n, up, src) ? `<button class="btn" data-runupgradeone="${esc(n.node)}">Upgrade this node</button>` : ""}${!pin?.ok ? `<button class="btn" data-uppin="${esc(n.node)}">Pin port names now</button>` : ""}</div>` : ""}</div>${S.helpOpen === `${n.node}:pin` ? helpBox("upgrade-port-names") : ""}${n.error ? `<p class="loginerr">${esc(n.error)}</p>` : ""}${srcWords}${items || (n.error ? "" : `<p class="meta">Nothing to look at on this node.</p>`)}</div>`;
  };
  const lvm = u.fixes?.lvm;
  const lvmWords = lvm
    ? `<details class="hbdetails" ${lvm.every((r) => r.ok) ? "" : "open"}><summary>${lvm.every((r) => r.ok) ? "Autoactivation was turned off" : "Turning off autoactivation didn't finish"}</summary><pre class="meta">${esc(lvm.map((r) => `${r.node}\n${r.lines.join("\n")}`).join("\n\n"))}</pre></details>`
    : "";
  return `${verdict}${lvmWords}${u.nodes.map(nodeBlock).join("")}<p class="meta">Checked ${esc(new Date(u.checkedAt).toLocaleString())}.</p>`;
}
/*
 * Help (ADR 0044). The articles come from the server once per page load, all together; the page never asks for a
 * file by name. A ? opens an article under its item in the same window (the upgrade window is a dialog, so a second
 * window behind it couldn't be used), and the Help app lists them all.
 */
async function helpArticles() {
  if (!S.help) {
    try {
      S.help = (await signal("api/help")).articles ?? {};
      S.helpFailed = false;
    } catch (err) {
      if (err.message === "signed out") throw err;
      S.helpFailed = true;
      return {};
    }
  }
  return S.help;
}
const helpTitle = (md) => /^# (.+)$/m.exec(md ?? "")?.[1] ?? "";
function helpButton(key, at, title) {
  if (!key) return "";
  const open = S.helpOpen === at;
  return `<button class="helpq" data-help="${esc(key)}" data-helpat="${esc(at)}" aria-expanded="${open}" aria-label="${open ? "Hide" : "More about"}: ${esc(title)}">?</button>`;
}
function helpBox(key) {
  const md = S.help?.[key];
  if (!S.help) return `<div class="helpbox"><p class="meta">${S.helpFailed ? "BossMox couldn't load the help. Press the ? again to try again." : "Loading."}</p></div>`;
  if (!md) return `<div class="helpbox"><p class="meta">This article isn't available in this copy of BossMox.</p></div>`;
  return `<div class="helpbox">${helpHtml(md)}<p class="meta"><button class="linkbtn" data-helpapp="${esc(key)}">Open in Help</button></p></div>`;
}
async function toggleHelp(at) {
  S.helpOpen = S.helpOpen === at ? null : at;
  const redraw = () => {
    if (!$("#upbody") || !S.upgradeView) return;
    $("#upbody").innerHTML = upgradeBody(S.upgradeView);
    document.querySelector(`#upbody [data-helpat="${CSS.escape(at)}"]`)?.focus();
  };
  redraw();
  try {
    await helpArticles();
  } catch {
    return;
  }
  redraw();
}
async function drawHelpApp(key = S.helpDoc) {
  let articles;
  try {
    articles = await helpArticles();
  } catch {
    return;
  }
  const list = $("#helplist");
  const doc = $("#helpdoc");
  if (!list || !doc) return;
  const keys = Object.keys(articles).sort((a, b) => helpTitle(articles[a]).localeCompare(helpTitle(articles[b])));
  S.helpDoc = keys.includes(key) ? key : keys[0];
  list.innerHTML = keys.length
    ? `<p class="meta">Upgrading Proxmox</p>${keys.map((k) => `<button class="row ${k === S.helpDoc ? "on" : ""}" data-helpdoc="${esc(k)}"><b>${esc(helpTitle(articles[k]))}</b></button>`).join("")}`
    : `<p class="meta">No articles in this copy of BossMox.</p>`;
  doc.innerHTML = S.helpDoc ? helpHtml(articles[S.helpDoc]) : "";
}

async function openUpgrade() {
  let u;
  try {
    u = await signal("api/upgrade");
  } catch (err) {
    if (err.message === "signed out") return;
    return dialog(`<h3>Upgrade Proxmox</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  drawUpgrade(u);
  if (u.running || upgrading(u)) followUpgradeCheck();
}
function drawUpgrade(u) {
  S.upgradeView = u;
  dialog(`<h3>Get ready to upgrade${u.to ? ` to Proxmox VE ${esc(String(u.to))}` : " Proxmox"}</h3>
    <div id="upbody">${upgradeBody(u)}</div>
    <div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn${u.ready ? "" : " primary"}" data-upgradecheck="1" ${u.running ? "disabled" : ""}>${u.checkedAt ? "Check again" : "Run the checker"}</button>${u.ready && !u.running && !S.run?.running ? `<button class="btn primary" data-runupgrade="1">Upgrade all nodes</button>` : ""}</div>`);
}
async function startUpgradeCheck() {
  try {
    const res = await post("api/action/upgrade-check", { server: onlineNodes()[0] });
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) return dialog(`<h3>The checker didn't start</h3><p class="loginerr">${esc((await res.json()).error)}</p>${closeRow}`);
  } catch (err) {
    return dialog(`<h3>The checker didn't start</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  drawUpgrade({ running: true, nodes: [], checkedAt: null, to: null });
  followUpgradeCheck();
}
function askLvmFix() {
  dialog(`<h3>Turn off autoactivation for existing disks?</h3>
    <p>BossMox runs Proxmox's own command on every node, one at a time: <code>pve-lvm-disable-autoactivation</code>. It changes one setting on each existing VM disk, so a node only opens a disk when a guest there needs it. Disks on shared storage are changed once. It creates no disks and moves no data; running VMs and HA aren't affected.</p>
    <p class="meta">Proxmox strongly recommends this for LVM storage shared between nodes. Proxmox VE 9 makes new disks this way.</p>
    <label class="field restartname"><span>Type confirm to turn it off on every node</span><input id="rname" data-word="confirm" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" id="rgo" data-uplvmgo="1" disabled>Turn it off</button></div>`);
  $("#rname").focus();
}
function askPin(node) {
  dialog(`<h3>Pin the port names on ${esc(node)}?</h3>
    <p>BossMox runs Proxmox's <code>pve-network-interface-pinning</code> on ${esc(node)}. Each network port gets a fixed name (nic0, nic1 and so on), and the network settings, firewall and SDN settings are changed to match. Nothing changes until ${esc(node)} restarts.</p>
    <p class="meta">BossMox does this anyway before it restarts a node for the upgrade. Doing it now means the restart after the next update already uses the new names, and you can see the result before upgrading.</p>
    <label class="field restartname"><span>Type ${esc(node)} to confirm</span><input id="rname" data-word="${esc(node.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" id="rgo" data-uppingo="${esc(node)}" disabled>Pin port names</button></div>`);
  $("#rname").focus();
}
function askSourcesBack(node) {
  dialog(`<h3>Put the old update sources back on ${esc(node)}?</h3>
    <p>BossMox restores the copy of ${esc(node)}'s sources it saved before switching them, and refreshes the package lists. Nothing is installed or removed.</p>
    <label class="field restartname"><span>Type ${esc(node)} to confirm</span><input id="rname" data-word="${esc(node.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" id="rgo" data-upsrcbackgo="${esc(node)}" disabled>Put them back</button></div>`);
  $("#rname").focus();
}
async function runUpgradeFix(action, node, body, words, checkAfter) {
  dialog(`<h3>${esc(words)}</h3><p>This can take a minute.</p>`);
  try {
    const res = await post(`api/action/${action}`, { server: node, ...body });
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error((await res.json()).error);
  } catch (err) {
    return dialog(
      `<h3>That didn't finish</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><div class="row-end"><button class="btn primary" data-upgrade="1">Back</button></div>`,
    );
  }
  if (checkAfter) return startUpgradeCheck();
  openUpgrade();
}
async function followUpgradeCheck() {
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    if (!$("#upbody")) return;
    const u = await signal("api/upgrade").catch(() => null);
    if (!u || !$("#upbody")) return;
    if (upgrading(u)) {
      $("#upbody").innerHTML = upgradeBody(u);
      continue;
    }
    if (!u.running) return drawUpgrade(u);
  }
}

/* Redundancy (ADR 0035): a backup network for the cluster heartbeat, set up here when every node has a second port. */
const HB_WHY =
  "The nodes check on each other over one network. If it has trouble, they lose touch, and HA can restart a node to protect its guests. A second network on its own port keeps them in touch.";
function redundancySection() {
  const v = S.heartbeat?.view;
  if (!v || v.state === "single") return "";
  const guests = S.haList ?? [];
  const haRows = `<div class="setrow"><div class="hctext"><b>Guests HA keeps running</b><small>${guests.length ? "If a node fails, HA starts these on another node. Turn it on for a guest from its page." : "None yet. Turn it on for a guest from its page, under Keep this guest running."}</small>${guests.map((g) => `<div class="snap"><div>${esc(g.name)}<small>On ${esc(g.node)}. ${esc(HA_WORDS[g.state] ?? g.state)}</small></div><div class="actions"><button class="btn" data-haoff="${g.id}">Stop protecting</button></div></div>`).join("")}</div></div>`;
  const job = S.heartbeat.job;
  let detail = "";
  let action = "";
  if (job?.running) {
    detail = "Being set up now.";
    action = `<button class="btn" data-hbwatch="1">Show progress</button>`;
  } else if (v.state === "backed-up") detail = `Set up. The nodes check on each other over ${v.links} networks.`;
  else if (v.state === "offer") {
    detail = `${HB_WHY} Every node has ${v.network} on a second port.${v.sharesMoves ? " Moves use that network too, which is fine for a backup: the heartbeat only falls back to it when the main network fails." : ""}`;
    action = v.canSetUp ? `<button class="btn primary" data-hbsetup="1">Set up</button>` : "";
    if (!v.canSetUp) detail += " Setting it up changes a file in a node's console, so it needs a root@pam sign-in.";
  } else if (v.state === "no-port")
    detail = `${HB_WHY} That needs a second network port on every node, on a network of its own${v.nodes.length ? `. ${v.nodes.join(", ")} ${v.nodes.length === 1 ? "doesn't have one" : "don't have one"}` : ", shared by all of them"}.`;
  else detail = v.why;
  return `<h3 class="sthd">Redundancy</h3><div class="stgroup">${tieBreakerRow()}<div class="setrow"><div class="hctext"><b>Backup network for the heartbeat</b>${v.state === "backed-up" ? `<span class="rec ok">Set up</span>` : `<span class="rec">Best practice</span>`}<small>${esc(detail)}</small></div><div class="actions">${action}</div></div>${haRows}</div>`;
}
/* A tie-breaker vote for a two-node cluster (ADR 0037). The person sets up the vote machine and types its password in a node's console. */
const TB_WHY =
  "With two nodes there are two votes, so when one is down the other has half, not a majority: guests keep running, but nothing can be started, stopped or changed until it's back, and HA can't help. A small third machine outside the cluster gives the deciding vote.";
function tieBreakerRow() {
  const t = S.tieBreaker;
  const v = t?.view;
  if (!v || v.state === "single") return "";
  const j = t.job;
  let detail;
  let action = "";
  let tag = `<span class="rec">Best practice</span>`;
  if (v.state === "set") {
    tag = v.connected ? `<span class="rec ok">Set up</span>` : `<span class="rec">Not connected</span>`;
    detail = v.connected
      ? "The cluster has a third vote, so it keeps its majority when one node is down."
      : "A tie-breaker is set up, but it isn't connected, so its vote doesn't count. Check that the vote machine is on and reachable on port 5403.";
    // Just set up from this BossMox: the step that's left is on the vote machine.
    if (v.connected && j?.result === "ready") {
      detail += " Password sign-in for root on the vote machine can go again now.";
      action = `<button class="btn" data-tbverify="1">Check the vote</button>`;
    }
  } else if (v.state === "odd") {
    tag = `<span class="rec ok">Not needed</span>`;
    detail = `A tie-breaker only helps with an even number of nodes. With ${v.nodes}, the cluster already keeps its majority when one is down.`;
  } else {
    detail = TB_WHY;
    if (j?.running) action = `<button class="btn" data-tbwatch="1">Show progress</button>`;
    else if (j?.result === "ready") {
      detail += ` The nodes are ready. Next: run the setup in ${j.node}'s console, then check the vote.`;
      action = `<button class="btn" data-tbconsole="1">Open the console</button><button class="btn primary" data-tbverify="1">Check the vote</button>`;
    } else if (v.canSetUp) action = `<button class="btn primary" data-tbsetup="1">Set up</button>`;
    else detail += " Setting it up needs a root@pam sign-in.";
  }
  return `<div class="setrow"><div class="hctext"><b>Tie-breaker vote</b>${tag}<small>${esc(detail)}</small></div><div class="actions">${action}</div></div>`;
}
function openTieBreakerSetup() {
  const v = S.tieBreaker?.view;
  if (v?.state !== "offer") return;
  const lines = v.lines.join("\n");
  dialog(`<h3>Set up a tie-breaker vote?</h3>
    <p>${esc(TB_WHY)}</p>
    <p><b>1. The vote machine.</b> Any Debian or Ubuntu machine outside this cluster that stays on: a Raspberry Pi, a small VM on another host, a NAS that runs containers. Not a guest on this cluster: its vote would go down with the node. As root there, run:</p>
    <pre class="tblines">${esc(lines)}</pre>
    <div class="row-end" style="margin-top:-4px"><button class="btn" data-tbcopy="1">Copy</button></div>
    <p class="meta">The second line lets root sign in with a password, which the setup needs once. If root has no password there, set one with passwd. You type it into a node's console in step 3, which BossMox passes on to the node without keeping it, and afterwards you can turn password sign-in off again.</p>
    <label class="field restartname"><span>2. The vote machine's address</span><input id="tbaddr" autocomplete="off" spellcheck="false" placeholder="192.168.1.50"></label>
    <p class="meta">BossMox then checks every node reaches it, and installs the tie-breaker software on the nodes. 3. A node's console opens with the setup command typed in; you press Enter and type the vote machine's root password there.</p>
    <label class="field restartname"><span>Type the cluster's name, ${esc(v.clusterName)}, to confirm</span><input id="tbname" autocomplete="off" spellcheck="false"></label>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-tbgo="1">Check and prepare</button></div>`);
  $("#tbaddr").focus();
}
async function startTieBreaker() {
  const v = S.tieBreaker?.view;
  if (v?.state !== "offer") return;
  const address = $("#tbaddr").value.trim();
  const confirm = $("#tbname").value.trim();
  if (!address) return formError("Type the vote machine's address.");
  if (confirm !== v.clusterName) return formError(`Type ${v.clusterName} to confirm.`);
  try {
    const res = await post("api/action/tiebreaker-prepare", { server: onlineNodes()[0], address, confirm });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) return formError(body.error);
  } catch (err) {
    return formError(err.message || "BossMox lost contact with Proxmox.");
  }
  watchTieBreaker();
}
async function watchTieBreaker() {
  S.taskRunning = true;
  S.tbWatch = (S.tbWatch ?? 0) + 1;
  const me = S.tbWatch;
  for (;;) {
    let t;
    try {
      t = await signal("api/tiebreaker");
    } catch (err) {
      S.taskRunning = false;
      if (err.message === "signed out") return;
      return dialog(`<h3>Lost sight of it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
    }
    if (me !== S.tbWatch) return;
    const j = t.job;
    const steps = (j?.steps ?? [])
      .map((s) => `<div class="hbstep"><span class="dot ${s.state === "ok" ? "running" : s.state === "failed" ? "warn" : "busy"}" aria-hidden="true"></span><span>${esc(s.text)}</span></div>`)
      .join("");
    const done = j && !j.running;
    S.tieBreaker = t;
    if (done && j.result === "ready") {
      S.taskRunning = false;
      return dialog(`<h3>The nodes are ready</h3><div class="hbsteps">${steps}</div>
        <p><b>3. In ${esc(j.node)}'s console</b>, the command <code>pvecm qdevice setup ${esc(j.address)}</code> is typed in for you. Press Enter, type <b>yes</b> if it asks about the vote machine's key, then type the vote machine's root password. When it finishes, come back to Settings and press Check the vote.</p>
        <div class="row-end"><button class="btn" data-dlg="cancel">Later</button><button class="btn primary" data-tbconsole="1">Open the console</button></div>`);
    }
    dialog(
      `<h3>${done ? "It stopped" : "Preparing the tie-breaker"}</h3><div class="hbsteps" aria-live="polite">${steps || "<p>Starting.</p>"}</div>${done && j.error ? `<p class="loginerr">${esc(j.error)}</p>` : ""}${done ? closeRow : ""}`,
    );
    if (done) {
      S.taskRunning = false;
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
function openTieBreakerConsole() {
  const j = S.tieBreaker?.job;
  if (!j) return;
  closeDialog();
  openNodeConsole(
    j.node,
    `pvecm qdevice setup ${j.address}`,
    `The tie-breaker setup is typed in. Press Enter, type yes if it asks about the vote machine's key, then the vote machine's root password. Then close this and press Check the vote in Settings.`,
    `Tie-breaker: ${j.node}`,
  );
}
async function verifyTieBreaker() {
  dialog(`<h3>Checking the vote</h3><p>Reading the cluster's votes on a node.</p>`);
  try {
    const r = await signal("api/tiebreaker?verify=1");
    const after = S.tieBreaker?.view?.after;
    dialog(
      r.voting
        ? `<h3>The tie-breaker is voting</h3><p>The cluster has ${r.total} votes, so it keeps its majority when one node is down.</p>${after ? `<p class="meta">Password sign-in for root on the vote machine can go again. As root there, run:</p><pre class="tblines">${esc(after)}</pre>` : ""}${closeRow}`
        : `<h3>Not voting yet</h3><p class="loginerr">The cluster has ${r.total ?? "?"} votes and no tie-breaker vote. If the setup in the console didn't finish, run it again there; if it did, give it a minute and check again.</p>${closeRow}`,
    );
    S.afterTask = () => loadSettings();
  } catch (err) {
    if (err.message === "signed out") return;
    dialog(`<h3>Couldn't check</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}
function openHeartbeatSetup() {
  const v = S.heartbeat?.view;
  if (v?.state !== "offer") return;
  const lines = Object.entries(v.addresses)
    .map(([node, a]) => `<li>${esc(node)} gets ${esc(a)} as its backup heartbeat address</li>`)
    .join("");
  dialog(`<h3>Set up a backup network for the heartbeat?</h3>
    <p>${esc(HB_WHY)} BossMox adds ${esc(v.network)} as a second heartbeat network. The current one stays the main one; the nodes only use the new one if the main one fails.</p>
    <ul class="hblist">${lines}</ul>
    ${v.sharesMoves ? `<p class="meta">Moves use ${esc(v.network)} too. That's fine for a backup.</p>` : ""}
    <details class="hbdetails"><summary>What changes, exactly</summary><p class="meta">In /etc/pve/corosync.conf, which Proxmox copies to every node: each node gets a ring${v.link}_addr line with the address above, the totem section gets an interface for link ${v.link}, and config_version goes up by one. First, BossMox checks every node can reach the others on ${esc(v.network)}. The old file is kept as corosync.conf.bak. If the new link isn't connected on every node within a minute, BossMox puts the old file back.</p></details>
    <label class="field restartname"><span>Type the cluster's name, ${esc(v.clusterName)}, to confirm</span><input id="hbname" autocomplete="off" spellcheck="false"></label>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-hbgo="1">Set up</button></div>`);
  $("#hbname").focus();
}
async function startHeartbeat() {
  const v = S.heartbeat?.view;
  if (v?.state !== "offer") return;
  const confirm = $("#hbname").value.trim();
  if (confirm !== v.clusterName) return formError(`Type ${v.clusterName} to confirm.`);
  try {
    const res = await post("api/action/heartbeat-link-add", { server: onlineNodes()[0], network: v.network, confirm });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) return dialog(`<h3>It didn't start</h3><p class="loginerr">${esc(body.error)}</p>${closeRow}`);
  } catch (err) {
    return dialog(`<h3>It didn't start</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  watchHeartbeat();
}
/** Follows the setup: one line per step, until it ends. */
async function watchHeartbeat() {
  S.taskRunning = true;
  S.hbWatch = (S.hbWatch ?? 0) + 1;
  const me = S.hbWatch;
  for (;;) {
    let h;
    try {
      h = await signal("api/heartbeat");
    } catch (err) {
      S.taskRunning = false;
      if (err.message === "signed out") return;
      return dialog(
        `<h3>Lost sight of it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")} The change carries on; open Settings again to see how it ended.</p>${closeRow}`,
      );
    }
    if (me !== S.hbWatch) return;
    const j = h.job;
    const steps = (j?.steps ?? [])
      .map((s) => `<div class="hbstep"><span class="dot ${s.state === "ok" ? "running" : s.state === "failed" ? "warn" : "busy"}" aria-hidden="true"></span><span>${esc(s.text)}</span></div>`)
      .join("");
    const done = j && !j.running;
    const head = !done
      ? "Setting up the backup heartbeat network"
      : j.result === "added"
        ? "The heartbeat has a backup network"
        : j.result === "restored"
          ? "It didn't connect, so nothing changed"
          : "It stopped";
    dialog(
      `<h3>${esc(head)}</h3><div class="hbsteps" aria-live="polite">${steps || "<p>Starting.</p>"}</div>${done && j.error && j.result !== "restored" ? `<p class="loginerr">${esc(j.error)}</p>` : ""}${done ? closeRow : ""}`,
    );
    if (done) {
      S.taskRunning = false;
      S.heartbeat = h;
      S.afterTask = () => {
        S.healthChecks = null;
        loadSettings();
      };
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}
async function loadSettings() {
  const run = S.loadRun;
  try {
    const [{ settings }, heartbeat, ha, tb, alerts, email] = await Promise.all([
      signal("api/recommended"),
      signal("api/heartbeat").catch(() => null),
      signal("api/ha").catch(() => null),
      signal("api/tiebreaker").catch(() => null),
      signal("api/alerts").catch(() => null),
      signal("api/email").catch(() => null),
    ]);
    if (run !== S.loadRun) return;
    S.recommended = settings;
    S.heartbeat = heartbeat;
    S.haList = ha?.guests ?? null;
    S.tieBreaker = tb;
    S.alerts = alerts;
    S.email = email;
    S.recommendedError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.recommendedError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawSettings();
}
/** What flipping a switch (or changing its pick while on) will do, in words, before anything changes. */
function askSetting(id, on, choice) {
  const s = S.recommended?.find((x) => x.id === id);
  if (!s) return;
  const after = async () => {
    S.setChoice = {};
    S.healthChecks = null;
    await loadSettings();
    if (wins.health) loadHealthCheck();
  };
  const save = (extra) => () => runAction(id === "boot" ? "boot-on" : "recommended-set", onlineNodes()[0], "Saving", extra, after);
  if (id === "boot") {
    const names = S.data?.vms.filter((v) => s.guests.includes(v.id)).map((v) => v.name) ?? [];
    return confirmAction(
      `Start ${names.length === 1 ? names[0] : `${names.length} guests`} at boot?`,
      `${names.join(", ")} will start by themselves whenever ${names.length === 1 ? "its node" : "their nodes"} start. Nothing changes while ${names.length === 1 ? "it's" : "they're"} running now.`,
      "Start at boot",
      save({ guests: s.guests.join(",") }),
    );
  }
  const words = {
    "move-network": on
      ? [
          `Move VMs and containers over ${choice}?`,
          `Proxmox's Migration setting changes to ${choice} for the whole cluster. Moves started after this, from BossMox or Proxmox, use that network, and BossMox moves up to 3 at a time. Moves already running finish where they are.`,
          `Use ${choice}`,
        ]
      : [
          "Move VMs and containers over the heartbeat's network again?",
          "Proxmox's Migration setting is cleared, so moves go back to the network the cluster heartbeat uses, and BossMox moves one at a time.",
          "Clear it",
        ],
    "move-limit": on
      ? [
          `Limit moves to ${choice} MB/s?`,
          `Every move in the cluster, from BossMox or Proxmox, runs at ${choice} MB/s or less. Bigger VMs and containers take longer to move.`,
          `Limit to ${choice} MB/s`,
        ]
      : ["Remove the move speed limit?", "Moves run as fast as their network allows.", "Remove the limit"],
    "ha-shutdown": on
      ? [
          "Have HA move its guests before a node shuts down?",
          "Proxmox's HA shutdown policy changes to Migrate for the whole cluster. When a node shuts down or restarts, the guests HA manages move to another node first, and come back after.",
          "Turn it on",
        ]
      : ["Go back to Proxmox's default shutdown policy?", "When a node restarts, the guests HA manages stop and wait for it to come back.", "Go back"],
  }[id];
  confirmAction(words[0], words[1], words[2], save({ id, on, choice }), !on && s.recommend === true);
}

/*
 * Fix this, for moves on the heartbeat's only network (ADR 0030). One screen: which network moves should use, and a
 * speed limit when that network also carries storage. It says exactly what changes before anything does.
 */
async function moveFix() {
  S.moveFix = { loading: true };
  drawMoveFix();
  try {
    const { settings } = await signal("api/recommended");
    S.recommended = settings;
  } catch (err) {
    if (err.message === "signed out") return;
    S.moveFix = { error: err.message || "BossMox lost contact with Proxmox." };
    return drawMoveFix();
  }
  const net = S.recommended.find((x) => x.id === "move-network");
  const limit = S.recommended.find((x) => x.id === "move-limit");
  const pick = net?.choices?.[0];
  S.moveFix = {
    net: net?.on ? null : (net?.choice ?? null),
    limitOn: !!(limit?.on || pick?.storage || !net?.choices?.length),
    speed: limit?.on ? limit.choice : pick?.storage ? "250" : (limit?.choice ?? "50"),
  };
  drawMoveFix();
}
function drawMoveFix() {
  const f = S.moveFix;
  const close = (label = "Cancel") => `<div class="row-end"><button class="btn" data-dlg="cancel">${label}</button></div>`;
  const head = "<h3>Give moves their own network</h3>";
  if (f.loading) return dialog(`${head}<p>Reading the cluster's networks.</p>${close()}`);
  if (f.error) return dialog(`${head}<p class="loginerr">${esc(f.error)}</p>${close("Close")}`);
  if (f.done) return dialog(`<h3>Done</h3><p>${esc(f.done)}</p>${close("Close")}`);
  const net = S.recommended.find((x) => x.id === "move-network");
  const limit = S.recommended.find((x) => x.id === "move-limit");
  if (!net || net.on) return dialog(`${head}<p>Moves already have a network of their own, so there's nothing to fix.</p>${close("Close")}`);
  if (!limit?.can && limit?.why) return dialog(`${head}<p>${esc(limit.why)}</p>${close("Close")}`);
  const speeds = (limit?.choices ?? []).map((c) => `<option value="${esc(c.value)}" ${c.value === f.speed ? "selected" : ""}>${esc(c.label)}</option>`).join("");
  const limitRow = (line) =>
    `<label class="mfline"><input type="checkbox" id="mflimit" ${f.limitOn ? "checked" : ""}> <span>Limit moves to</span> <select id="mfspeed" aria-label="Move speed limit">${speeds}</select></label><p class="meta">${esc(line)}</p>`;
  const limitChange = f.limitOn && (!limit?.on || limit.choice !== f.speed);
  if (!net.choices?.length) {
    // No second network yet: say what it takes, and offer the limit in the meantime.
    return dialog(`${head}<p>Moves run on the only network the nodes use to check on each other. BossMox can't give moves another one yet, because the nodes don't share a second network.</p>
      <ol class="mfsteps"><li>Give each node a second network port, connected to its own switch or VLAN. A 10 Gb port is best.</li><li>In Proxmox, give every node an address on that network: the node, then System, then Network, then the port, with the same network for all of them.</li><li>Come back to Health check and use Fix this again. BossMox will offer that network.</li></ol>
      <p class="stq">Until then</p>${limitRow("A limit leaves the heartbeat room while moves share its network. 50 MB/s keeps about half of a 1 Gb port free.")}
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-mfgo="1" ${limitChange ? "" : "disabled"}>Set the limit</button></div>`);
  }
  const chosen = net.choices.find((c) => c.value === f.net) ?? net.choices[0];
  const changes = [`Proxmox's Migration network becomes ${chosen.value}`];
  if (limitChange) changes.push(`moves are limited to ${f.speed} MB/s`);
  if (!f.limitOn && limit?.on) changes.push("the move speed limit is removed");
  dialog(`${head}<p>Moves run on the only network the nodes use to check on each other, so heavy moves can make them lose touch. ${net.choices.length === 1 ? "This network reaches" : "These networks reach"} every node and ${net.choices.length === 1 ? "leaves" : "leave"} the heartbeat alone:</p>
    <div class="choices" role="radiogroup" aria-label="Network for moves" style="grid-template-columns:1fr">${net.choices.map((c) => `<button class="choice ${c === chosen ? "on" : ""}" role="radio" aria-checked="${c === chosen}" data-mfnet="${esc(c.value)}"><b>${esc(c.value)}</b><small>${c.storage ? `Also carries ${esc(c.storage.join(", "))}, so a speed limit keeps moves from crowding the disks.` : "Nothing else BossMox knows of uses it."}</small></button>`).join("")}</div>
    ${limitRow(chosen.storage ? "250 MB/s is about 2 Gbps: most of a 10 Gb link stays free for the disks, and a 16 GB VM still moves in about a minute." : "Not needed on a network of its own. It only makes moves slower.")}
    <p><b>What changes:</b> ${esc(changes.join(", and "))}. This is for the whole cluster, from BossMox and Proxmox alike. BossMox then moves up to 3 at a time. Moves already running finish where they are.</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-mfgo="1">Make the change</button></div>`);
}
async function applyMoveFix() {
  const f = S.moveFix;
  const net = S.recommended.find((x) => x.id === "move-network");
  const limit = S.recommended.find((x) => x.id === "move-limit");
  const steps = [];
  if (net?.choices?.length && !net.on) steps.push({ id: "move-network", on: true, choice: f.net ?? net.choices[0].value });
  if (f.limitOn && (!limit?.on || limit.choice !== f.speed)) steps.push({ id: "move-limit", on: true, choice: f.speed });
  if (!f.limitOn && limit?.on && net?.choices?.length) steps.push({ id: "move-limit", on: false, choice: "" });
  S.moveFix = { loading: true };
  dialog(`<h3>Saving</h3><p>Changing Proxmox's settings.</p>`);
  try {
    for (const step of steps) {
      const res = await post("api/action/recommended-set", { server: onlineNodes()[0], ...step });
      const body = await res.json();
      if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
      if (!res.ok) throw new Error(body.error);
    }
    // Read back from Proxmox, so the result says what is set, not what was asked.
    const { settings } = await signal("api/recommended");
    S.recommended = settings;
    const n = settings.find((x) => x.id === "move-network");
    const l = settings.find((x) => x.id === "move-limit");
    S.moveFix = {
      done: `${n?.on ? `Moves now run on ${n.choice}, apart from the heartbeat, up to 3 at a time.` : "Moves still share the heartbeat's network."} ${l?.on ? `They're limited to ${l.choice} MB/s.` : "There's no speed limit."} Settings shows these and can change them.`,
    };
  } catch (err) {
    S.moveFix = { error: `${err.message || "BossMox lost contact with Proxmox."} Anything before that step was saved, and Settings shows what's set now.` };
  }
  drawMoveFix();
  S.healthChecks = null;
  if (wins.health) loadHealthCheck();
  if (wins.settings) drawSettings();
}

/*
 * Leftover disks (ADR 0031): each one named with its guest and size, all ticked, and removed one by one. A removal
 * deletes the disk file for good, so the button is red and says how many.
 */
function drawLeftover() {
  const disks = S.healthChecks?.find((c) => c.id === "leftover")?.fix?.disks ?? [];
  // Removal works from this list, not the health check's latest: a disk found after the window opened is never removed unseen (#59).
  S.leftoverShown = [...disks];
  const keep = S.leftoverKeep ?? new Set();
  const picked = disks.filter((d) => !keep.has(d.volume));
  dialog(`<h3>Remove leftover disks?</h3><p>These disks are detached from their guests and nothing uses them. Removing one deletes its file from storage for good. The guests themselves aren't touched.</p>
    <div class="lolist">${disks.map((d) => `<label class="mfline"><input type="checkbox" data-lokeep="${esc(d.volume)}" ${keep.has(d.volume) ? "" : "checked"}> <span><b>${esc(d.guest)}</b>: ${esc(d.volume)}${d.sizeGb !== null ? ` (${Math.round(d.sizeGb)} GB)` : ""}</span></label>`).join("")}</div>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" data-logo="1" ${picked.length ? "" : "disabled"}>Remove ${picked.length === 1 ? "1 disk" : `${picked.length} disks`}</button></div>`);
}
async function removeLeftover() {
  const disks = (S.leftoverShown ?? []).filter((d) => !(S.leftoverKeep ?? new Set()).has(d.volume));
  const done = [];
  dialog(`<h3>Removing</h3><p>Removing ${disks.length === 1 ? "1 disk" : `${disks.length} disks`}.</p>`);
  let problem = "";
  for (const d of disks) {
    try {
      const res = await post("api/action/leftover-remove", { server: d.node, guest: String(d.vmid), type: d.type, slot: d.slot, confirm: d.volume });
      const body = await res.json();
      if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
      if (!res.ok) throw new Error(body.error);
      done.push(d);
    } catch (err) {
      problem = `${d.volume} wasn't removed: ${err.message || "BossMox lost contact with Proxmox."}`;
      break;
    }
  }
  const freed = Math.round(done.reduce((a, d) => a + (d.sizeGb ?? 0), 0));
  dialog(
    `<h3>${problem ? "Stopped" : "Done"}</h3><p>${esc(`${done.length === 1 ? "1 disk" : `${done.length} disks`} removed${freed ? `, ${freed} GB freed` : ""}.`)}</p>${problem ? `<p class="loginerr">${esc(problem)}</p>` : ""}<div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
  );
  S.leftoverKeep = new Set();
  S.healthChecks = null;
  S.healthAgain = true;
  drawHealthCheck();
  loadHealthCheck();
}

/* Notices are one person's view, so this lives in the browser. The problem itself stays on the guest's own page. */
const NOTICES_KEY = "bossmox-notices";
/** Leaves out the changing part of a title, so a disk going from 91% to 92% full doesn't undo a dismissal. */
const noticeKey = (i) => (i.vmId ? `${i.kind}:${i.vmId}` : `${i.kind}:${i.title.split(" is ")[0]}`);
function readNotices() {
  try {
    const n = JSON.parse(localStorage.getItem(NOTICES_KEY) ?? "{}");
    return { collapsed: n.collapsed === true, dismissed: Array.isArray(n.dismissed) ? n.dismissed : [] };
  } catch {
    return { collapsed: false, dismissed: [] };
  }
}
function saveNotices(value) {
  try {
    localStorage.setItem(NOTICES_KEY, JSON.stringify(value));
  } catch {
    /* the choice just won't be remembered */
  }
}

/* Window manager */
function openWin(app) {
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
/*
 * The header's notice about Proxmox itself (ADR 0042): a version whose updates have stopped (red, opens Health
 * check) and nodes with updates waiting (amber, opens Update all nodes). In the middle of the bar, because it matters;
 * it can't be dismissed, and goes away once there's nothing to do.
 */
const updatesText = (u) => `Updates on ${u.nodes.length === 1 ? u.nodes[0] : `${u.nodes.length} nodes`}`;
function proxmoxIssues() {
  const p = S.data?.proxmox;
  if (!p) return [];
  return [
    ...(p.ended ? [{ kind: "pve-ended", title: `${p.ended.text}${p.ended.newer ? `: upgrade to Proxmox VE ${p.ended.newer}` : ""}`, detail: "" }] : []),
    ...(p.updates ? [{ kind: "pve-updates", title: `${updatesText(p.updates)} (${p.updates.total} waiting)`, detail: "" }] : []),
  ];
}
function renderProxmoxNotice() {
  const el = $("#pvenote");
  const p = S.data?.proxmox;
  const parts = p ? [...(p.ended ? [`Proxmox VE ${p.ended.major} has ended`] : []), ...(p.updates ? [updatesText(p.updates)] : [])] : [];
  el.hidden = !parts.length;
  $("#bar").classList.toggle("noticed", parts.length > 0);
  if (!parts.length) return;
  el.className = `pvenote ${p.ended ? "bad" : "warn"}`;
  el.dataset.pvenote = p.ended ? "ended" : "updates";
  el.title = [...(p.ended ? [`${p.ended.text}. It gets no security fixes.`] : []), ...(p.updates ? [`${p.updates.total} updates waiting on ${p.updates.nodes.join(", ")}.`] : [])].join(" ");
  el.innerHTML = `<span class="pvedot" aria-hidden="true"></span><span class="pvetext">${esc(parts.join(" · "))}</span>`;
  el.setAttribute("aria-label", el.title);
}
function renderTasks(active) {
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
function render(app) {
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

/* VMs and Containers */
const selected = () => S.data?.vms.find((v) => v.id === S.sel) ?? null;
// A small screen for a VM, a box for a container, drawn like the app glyphs.
const TYPE_GLYPH = {
  qemu: '<rect x="4" y="6" width="24" height="16" rx="2"/><path d="M11 27h10M16 22v5"/>',
  lxc: '<path d="M16 4l11 6v12l-11 6-11-6V10z"/><path d="M5 10l11 6 11-6M16 16v12"/>',
};
// Named in the list, where the icon is the only sign of the type; hidden where the word is printed beside it.
const typeIcon = (v, named = true) =>
  `<svg class="gtype" viewBox="0 0 32 32" ${named ? `role="img" aria-label="${guestTypeWord(v)}"><title>${guestTypeWord(v)}</title>` : 'aria-hidden="true">'}${TYPE_GLYPH[v.type] ?? TYPE_GLYPH.qemu}</svg>`;
const dotClass = (v) => (v.issues.length ? "warn" : v.running ? "running" : "");
const stateWord = (v) => `${v.template ? "Template" : v.paused ? "Paused" : v.running ? "Running" : "Shut down"} on ${v.node}`;

function vmsShell() {
  return `<div class="vms"><aside>
    <div class="tools"><div class="pair wide"><input class="search" id="vmq" type="search" placeholder="Find a VM or container" aria-label="Find a VM or container" value="${esc(S.q)}">
    <select class="search" id="vmsort" aria-label="Sort by">${GUEST_SORTS.map(([k, l]) => `<option value="${k}" ${k === S.vmSort ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="pair"><select class="search" id="vmnode" aria-label="Show VMs and containers on"></select>
    <select class="search" id="vmtype" aria-label="Show which type">${GUEST_TYPES.map(([k, l]) => `<option value="${k}" ${k === S.vmType ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="seg" id="seg"></div></div>
    <div id="vmlist"></div></aside><div id="vmdetail"></div></div>`;
}
const shownList = () => guestList(S.data?.vms ?? [], { q: S.q, node: S.vmNode, state: S.filter, type: S.vmType, sort: S.vmSort });
/**
 * After a filter, sort or search change, or when the window opens: if the guest in the detail pane is no longer in
 * the list, the pane moves to the first guest the list shows, so its buttons never act on a hidden guest. Not on the
 * timed refresh, which leaves a Settings form alone while someone is editing it.
 */
function refilter() {
  const keep = shownGuest(shownList(), S.sel);
  const moved = keep !== S.sel;
  if (moved) {
    S.sel = keep;
    S.tab = "overview";
  }
  renderList();
  if (moved) renderDetail();
}
function renderList() {
  if (!$("#vmlist")) return;
  $("#seg").innerHTML = [
    ["all", "All"],
    ["running", "Running"],
    ["look", "Needs a look"],
  ]
    .map(([k, l]) => `<button class="${S.filter === k ? "on" : ""}" data-filter="${k}">${l}</button>`)
    .join("");
  if (!S.data) {
    $("#vmlist").innerHTML = `<p class="empty">Waiting for Proxmox.</p>`;
    return;
  }
  // Only nodes that exist now; one that left the cluster drops back to every node.
  const names = S.data.nodes.map((n) => n.name);
  if (S.vmNode && !names.includes(S.vmNode)) S.vmNode = "";
  $("#vmnode").innerHTML = `<option value="">Every node</option>${names.map((n) => `<option value="${esc(n)}" ${n === S.vmNode ? "selected" : ""}>On ${esc(n)}</option>`).join("")}`;
  const list = shownList();
  const what = { all: "VMs or containers", qemu: "VMs", lxc: "containers" }[S.vmType];
  $("#vmlist").innerHTML = list.length
    ? list
        .map(
          (v) => `<button class="row guest ${v.id === S.sel ? "on" : ""}" data-pick="${v.id}">
      <span class="dot ${dotClass(v)}"></span><b>${esc(v.name)}</b>${typeIcon(v)}<small>${esc(stateWord(v))}</small></button>`,
        )
        .join("")
    : `<p class="empty">No ${what} match${S.vmNode ? ` on ${esc(S.vmNode)}` : ""}. Try a different word or filter.</p>`;
}
function renderDetail() {
  const box = $("#vmdetail");
  if (!box) return;
  const v = selected();
  if (!v) {
    box.innerHTML = `<p class="empty">${S.data?.vms.length ? "Pick a VM or container to see its details." : "There are no VMs or containers yet."}</p>`;
    return;
  }
  box.innerHTML = `
    <div class="head"><div><h2>${esc(v.name)}</h2>
      <div class="state">${typeIcon(v, false)}${guestTypeWord(v)}</div>
      <div class="state"><span class="dot ${dotClass(v)}"></span>${esc(stateWord(v))}</div></div>
      <div class="actions">${
        v.template
          ? `<button class="btn primary" data-clone="${v.id}">New from template</button>`
          : v.running
            ? `<button class="btn" data-console="${v.id}">Console</button><button class="btn" data-power="shutdown">Shut down</button><button class="btn" data-power="reboot">Restart</button><button class="btn" data-power="stop">Force off</button>`
            : `<button class="btn primary" data-power="start">Start</button>`
      }${v.template ? "" : `<button class="btn" data-clone="${v.id}">Clone</button>`}${(S.data?.nodes.length ?? 0) > 1 && !v.template ? `<button class="btn" data-move="${v.id}">Move</button>` : ""}${v.type === "qemu" && !v.template ? `<span ${v.running ? 'title="The machine has to be powered off to access this menu"' : ""}><button class="btn" ${v.running ? "disabled" : `data-bootmenu="${v.id}"`}>Boot menu</button></span>` : ""}${v.template ? "" : `<button class="btn" data-maketemplate="${v.id}">Make template</button>`}<button class="btn" data-guestdelete="${v.id}">Delete</button></div></div>
    <div id="vmwaiting">${waitingWords(v)}</div>
    <div class="tabs" role="tablist">${[["overview", "Overview"], ["hardware", "Hardware"], ...(v.template ? [] : [["snapshots", "Snapshots"]]), ["settings", "Settings"]].map(([k, l]) => `<button role="tab" aria-selected="${S.tab === k}" class="${S.tab === k ? "on" : ""}" data-tab="${k}">${l}</button>`).join("")}</div>
    <div class="tabpane">${TAB[S.tab](v)}</div>`;
  if (S.tab === "snapshots") checkSnapshots(v);
  if (S.tab === "overview" && v.running) loadAddress(v);
  if (S.tab === "overview") loadUsage();
  if (S.tab === "settings") {
    if (!S.cpuTypes) loadCpuTypes(v.node);
    loadWaiting(v);
  }
}
/* Keep this guest running (ADR 0036): Proxmox HA for one guest. */
const HA_WORDS = {
  started: "Protected and running",
  stopped: "Protected, kept off",
  error: "HA gave up on it: Health check has the fix",
  fence: "Its node failed; HA is fencing it",
  recovery: "HA is starting it on another node",
  migrate: "HA is moving it",
  relocate: "HA is moving it",
  disabled: "Protected, but HA is set to leave it off",
  freeze: "Paused while its node restarts",
  request_stop: "HA is stopping it",
  ignored: "HA is ignoring it for now",
};
function haRow(v) {
  const on = Boolean(v.ha);
  const words = on ? (HA_WORDS[v.ha] ?? `HA state: ${v.ha}`) : "Off. Turn it on and HA starts it on another node if this one fails.";
  return `<div class="setrow harow"><div class="hctext"><b>Keep this guest running</b><small>${esc(words)}</small></div>
    <button class="sw" role="switch" aria-checked="${on}" aria-label="Keep ${esc(v.name)} running" data-haswitch="${v.id}"><i></i></button></div>`;
}
async function askHa(id) {
  const v = S.data?.vms.find((x) => x.id === id);
  if (!v) return;
  if (v.ha) {
    return confirmAction(`Stop protecting ${v.name}?`, `HA won't restart ${v.name} on another node any more if ${v.node} fails. It keeps running where it is.`, "Stop protecting", () =>
      runAction("ha-unprotect", v.node, `Stop protecting ${v.name}`, { id }, () => refresh()),
    );
  }
  dialog(`<h3>Checking ${esc(v.name)}</h3><p>Seeing whether HA can look after it.</p>`);
  let c;
  try {
    c = await signal(`api/ha?id=${id}`);
  } catch (err) {
    if (err.message === "signed out") return;
    return dialog(`<h3>Couldn't check it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  if (c.problems.length) {
    const eject = c.problems.some((p) => p.fix === "eject");
    return dialog(
      `<h3>HA can't keep ${esc(c.name)} running yet</h3>${c.problems.map((p) => `<p class="loginerr">${esc(p.text)}</p>`).join("")}<div class="row-end"><button class="btn" data-dlg="cancel">Close</button>${eject ? `<button class="btn primary" data-haeject="${id}">Change the disc</button>` : ""}</div>`,
    );
  }
  const fencing = c.firstTime
    ? `<div class="advice hafence"><div><b>This turns on fencing for the whole cluster</b>From now on, a node that loses touch with the others for about a minute restarts itself, and HA starts its protected guests on another node. That's right when a node has really failed. It's wrong when the node was fine and only its heartbeat network was busy or had a hiccup: then guests that were running fine get restarted.${c.warnings.map((w) => `<span class="haline ${c.safe ? "ok" : ""}">${esc(w)}</span>`).join("")}</div></div>`
    : "";
  S.pending = () => runAction("ha-protect", c.node, `Protecting ${c.name}`, { id }, () => refresh());
  dialog(`<h3>Keep ${esc(c.name)} running?</h3>
    <p>If ${esc(c.node)} fails, HA starts ${esc(c.name)} on another node.${c.running ? "" : ` It's off now, so HA starts it as soon as it's protected.`}</p>
    ${fencing}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-dlg="ok">Keep it running</button></div>`);
}
/** What each of Proxmox's lock names means, in plain words (the list from Proxmox's own code, 2026-11-19). */
const LOCK_WORDS = {
  backup: "a backup was taking it",
  create: "it was being created",
  destroyed: "it was being deleted",
  disk: "a disk was being changed",
  fstrim: "its disk was being trimmed",
  migrate: "it was being moved to another node",
  mounted: "its disk was mounted for maintenance",
  rollback: "a snapshot was being rolled back",
  snapshot: "a snapshot was being taken",
  "snapshot-delete": "a snapshot was being deleted",
  clone: "it was being copied",
  suspending: "it was being suspended",
  suspended: "it's suspended",
};
async function askHaRecover(id, node) {
  const v = S.data?.vms.find((x) => x.id === id);
  const name = v?.name ?? `Guest ${id}`;
  // The lock seen here is the one confirmed: a different one by the time it's cleared is refused (ADR 0044).
  const lock = v?.lock ?? "";
  const held = lock
    ? `${name} is locked: ${LOCK_WORDS[lock] ?? `"${lock}"`}. BossMox clears the lock only if no Proxmox task, backup, or BossMox move or run is still using ${name}; then `
    : "BossMox ";
  confirmAction(`Bring ${name} back under HA?`, `${held}it sets ${name} to disabled under HA and starts it again.`, "Bring it back", () =>
    runAction("ha-recover", node, `Bringing ${name} back`, { id, lock }, () => {
      // Read fresh, past the health cache, so the item that was fixed goes.
      S.healthChecks = null;
      S.healthAgain = true;
      drawHealthCheck();
      loadHealthCheck();
      refresh();
    }),
  );
}

const when = (t) => (t ? new Date(t * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Time not recorded");
const TAB = {
  overview: (v) => `
    ${v.issues.map((i) => `<div class="advice"><div><b>${esc(i.title)}</b>${esc(i.detail)}</div></div>`).join("")}
    <div class="facts">
      <div class="fact"><label>Processor</label><b>${v.cpuPct}% busy</b><div class="meter"><i style="width:${Math.min(v.cpuPct, 100)}%"></i></div></div>
      <div class="fact"><label>Memory</label><b>${v.memUsedGb} of ${v.memTotalGb} GB</b><div class="meter"><i style="width:${v.memTotalGb ? Math.min((v.memUsedGb / v.memTotalGb) * 100, 100) : 0}%"></i></div></div>
      <div class="fact"><label>Disk size</label><b>${v.diskGb} GB</b></div>
    </div>
    <dl class="plain">
      <dt>Type</dt><dd>${esc(v.kind)}</dd>
      <dt>Operating system</dt><dd>${esc(v.os)}</dd>
      <dt>Processor cores</dt><dd>${v.cores}</dd>
      ${v.running ? `<dt>Address</dt><dd id="vmaddr">${esc(addressWords(v))}</dd>` : ""}
      ${v.running && v.type === "qemu" ? `<dd class="agenthelp" id="vmagent">${agentHelp(v)}</dd>` : ""}
      <dt>Starts at boot</dt><dd>${v.startsAtBoot ? "Yes" : "No"}</dd>
      <dt>Snapshots</dt><dd>${v.snapshots.length || "None"}</dd>
    </dl>
    ${v.template || (S.data?.nodes.length ?? 0) < 2 ? "" : haRow(v)}
    ${v.template ? "" : usagePane(`guest:${v.node}:${v.type}:${v.id}`)}`,
  hardware: (v) => {
    const lock = v.template ? "" : "1";
    const disk = (d) =>
      `<div class="snap"><div>${d.boot ? "Boot disk" : d.mount ? esc(d.mount) : "Disk"}<small>${Number(d.sizeGb)} GB on ${esc(d.storage)}, ${esc(d.slot)}</small></div>${lock ? `<div class="actions"><button class="btn" data-diskgrow="${esc(d.slot)}">Grow</button>${d.boot ? "" : `<button class="btn" data-diskremove="${esc(d.slot)}">Remove</button>`}</div>` : ""}</div>`;
    const nic = (n) =>
      `<div class="snap"><div>${esc(n.bridge || "Not connected")}${n.vlan ? `, VLAN ${esc(n.vlan)}` : ""}<small>${v.type === "lxc" ? `${esc(addrWords(n))}, ` : ""}${esc(n.model)}, ${esc(n.mac)}</small></div><div class="actions">${lock && v.type === "lxc" ? `<button class="btn" data-addrchange="${esc(n.slot)}">Change address</button>` : ""}${lock && v.nics.length > 1 ? `<button class="btn" data-nicremove="${esc(n.slot)}">Remove</button>` : ""}</div></div>`;
    return `${v.configLoaded ? "" : `<p class="meta">Proxmox didn't return this guest's settings.</p>`}
      <div class="hwhead"><h3>Disks</h3>${lock ? `<button class="btn" data-diskadd="1">Add a disk</button>` : ""}</div>${v.disks.map(disk).join("") || `<p class="empty">No disks.</p>`}
      ${v.type === "qemu" ? discSection(v) : ""}
      <div class="hwhead"><h3>Network</h3>${lock ? `<button class="btn" data-nicadd="1">Add a network card</button>` : ""}</div>${v.nics.map(nic).join("") || `<p class="empty">Not connected to a network.</p>`}
      ${v.running && lock ? `<p class="meta">It's running. Added disks usually appear right away, but some changes wait until it's shut down and started.</p>` : ""}`;
  },
  snapshots: (
    v,
  ) => `<div class="head"><p class="meta" style="margin-top:0">A snapshot saves ${esc(v.name)} as it is now, so you can go back to it later. It isn't a backup: it lives on the same disk.</p>
      ${S.snapSupport?.[v.id] === false ? "" : `<div class="actions"><button class="btn primary" data-snaptake="1">Take a snapshot</button></div>`}</div>
    ${S.snapSupport?.[v.id] === false ? snapshotAdvice(v) : ""}
    ${
      v.snapshots.length
        ? v.snapshots
            .map(
              (s) =>
                `<div class="snap"><div>${esc(s.name)}<small>${esc(s.description ? `${s.description}, ${when(s.takenAt)}` : when(s.takenAt))}</small></div><div class="actions"><button class="btn" data-snaprestore="${esc(s.name)}">Go back to this</button><button class="btn" data-snapdelete="${esc(s.name)}">Delete</button></div></div>`,
            )
            .join("")
        : S.snapSupport?.[v.id] === false
          ? ""
          : `<p class="empty">This ${v.type === "lxc" ? "container" : "VM"} has no snapshots yet.</p>`
    }`,
  settings: (v) => settingsPane(v),
};

/* Servers and Storage */
function monView() {
  return `<div class="vms"><aside><div id="srvlist"></div></aside><div id="srvdetail"></div></div>`;
}
const signal = (url) =>
  fetch(url).then(async (res) => {
    const body = await res.json();
    if (res.status === 401) {
      showLogin("You've been signed out. Sign in again to continue.");
      throw new Error("signed out");
    }
    if (!res.ok) throw new Error(body.error);
    return body;
  });
async function loadServer(name = S.server) {
  if (!name) return;
  const run = S.loadRun;
  try {
    const [body] = await Promise.all([signal(`api/server?name=${encodeURIComponent(name)}`), loadMoves()]);
    if (run !== S.loadRun) return;
    S.details[name] = body;
    if (name !== S.server) return;
    const changed = JSON.stringify(body) !== JSON.stringify(S.detail);
    S.detail = body;
    S.detailError = "";
    if (changed) renderServerDetail();
  } catch (err) {
    if (run !== S.loadRun || name !== S.server) return;
    S.detailError = err.message || "BossMox couldn't get this node's details.";
    if (!S.detail) renderServerDetail();
  }
}
/**
 * Keeps every node and guest loaded ahead of time, so switching between them shows the page at once.
 * One request at a time, so a big cluster doesn't get hit with all of them together, and only while
 * the window that shows them is open. The first run, at sign-in, covers windows that aren't open yet.
 */
async function loadCpuTypes(node) {
  if (S.cpuTypes || !node) return;
  try {
    S.cpuTypes = (await signal(`api/cpu-types?server=${encodeURIComponent(node)}`)).types;
  } catch {
    /* the common types are still offered */
  }
}
async function loadAhead() {
  if (S.loadingAhead || !S.data) return;
  S.loadingAhead = true;
  const run = S.loadRun;
  const first = !S.loadedAhead;
  S.loadedAhead = true;
  S.aheadRuns = (S.aheadRuns ?? 0) + 1;
  try {
    if (first || wins.monitor) {
      for (const n of S.data.nodes.filter((x) => x.online)) {
        if (run !== S.loadRun) return;
        await loadServer(n.name);
      }
    }
    if (first || wins.network) {
      for (const n of (S.data?.nodes ?? []).filter((x) => x.online)) {
        if (run !== S.loadRun) return;
        const net = await signal(`api/network?server=${encodeURIComponent(n.name)}`).catch(() => null);
        if (!net || run !== S.loadRun) continue;
        const changed = JSON.stringify(net) !== JSON.stringify(S.nets[n.name]);
        S.nets[n.name] = net;
        if (changed && n.name === S.netServer && $("#netdetail")) drawNetwork(net);
      }
    }
    if (first) await loadCpuTypes(onlineNodes()[0]);
    if (first || wins.tasklog) await loadTaskLog();
    if (first || wins.storage) await loadStorage();
    if (first || S.aheadRuns % 10 === 0) {
      for (const node of onlineNodes()) {
        if (run !== S.loadRun) return;
        if (!wins.storage || node !== S.storeNode) await loadStorageMap(node);
      }
    }
    // Disks answer slowly and rarely change, but a failing one should still reach the desktop.
    if (first || wins.storage || S.aheadRuns % 10 === 0) {
      for (const node of onlineNodes()) {
        if (run !== S.loadRun) return;
        await loadDisks(node);
      }
    }
    // Backups mean asking every storage on every node, so this one runs a third as often.
    if (first || (wins.backups && S.aheadRuns % 3 === 0)) await loadBackups();
    if (first || wins.vms) {
      for (const v of S.data?.vms ?? []) {
        if (run !== S.loadRun) return;
        if (v.running) await loadAddress(v);
        if (!v.template) await loadWaiting(v);
        if (!v.template) await checkSnapshots(v);
      }
    }
  } finally {
    S.loadingAhead = false;
  }
}
function pickServer(name) {
  if (name !== S.server) {
    S.server = name;
    S.detail = S.details[name] ?? null;
    S.detailError = "";
  }
  S.serverTab = "overview";
  renderServers();
  renderServerDetail();
  loadServer();
}
/**
 * The free channel on every node that needs it (ADR 0044). Each node is asked for the same advice its own page shows,
 * so a node with a subscription, or already on the free channel, is never offered; then one switch after another.
 */
async function freeChannelEverywhere() {
  dialog(`<h3>Checking every node's update channel</h3><p>This only reads.</p>`);
  let need;
  let unread = [];
  try {
    // A node that can't be read is named, never quietly left out (rule R10).
    const all = await Promise.all(
      onlineNodes().map((n) =>
        signal(`api/server?name=${encodeURIComponent(n)}`).then(
          (d) => ({ n, offer: d.channel?.offer ?? null }),
          (err) => {
            if (err.message === "signed out") throw err;
            return { n, offer: null, unread: true };
          },
        ),
      ),
    );
    need = all.filter((x) => x.offer === "free").map((x) => x.n);
    unread = [...all.filter((x) => x.unread).map((x) => x.n), ...(S.data?.nodes ?? []).filter((x) => !x.online).map((x) => x.name)];
  } catch (err) {
    if (err.message === "signed out") return closeDialog();
    return dialog(`<h3>Couldn't read every node</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  if (!need.length) return dialog(`<h3>Nothing to switch</h3><p>No node needs the free channel.</p>${closeRow}`);
  confirmAction(
    `Use the free channel on ${need.length === 1 ? need[0] : `${need.length} nodes`}?`,
    `${need.join(", ")}. Proxmox's free channel gets the same software as the paid one, sooner and with less testing. On each, BossMox turns the paid sources off without deleting them, then checks for updates. Nodes with a subscription aren't listed.`,
    "Use the free channel",
    () => switchChannels(need, unread),
  );
}
async function switchChannels(nodes, unread = []) {
  const done = [];
  const checkFailed = [];
  for (const n of nodes) {
    dialog(`<h3>Switching ${esc(n)} to the free channel</h3><p>${done.length} of ${nodes.length} done.</p>`);
    try {
      const res = await post("api/action/update-channel", { server: n, channel: "free" });
      if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      const check = body.task ? await followTask(n, body.task) : null;
      done.push(n);
      if (check && check.result === "failed") checkFailed.push(n);
    } catch (err) {
      return dialog(
        `<h3>${esc(n)} wasn't switched</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><p>${done.length ? `Switched: ${esc(done.join(", "))}.` : "Nothing was switched."} The rest weren't touched.</p>${closeRow}`,
      );
    }
  }
  await refresh();
  if (S.server) loadServer();
  dialog(
    `<h3>On the free channel</h3><p>${esc(done.join(", "))}.</p>${checkFailed.length ? `<p class="loginerr">The check for updates after switching failed on ${esc(checkFailed.join(", "))}. Open that node's Updates tab to see why.</p>` : ""}${unread.length ? `<p class="meta">Not checked, BossMox couldn't read ${esc(unread.join(", "))}.</p>` : ""}${closeRow}`,
  );
}
function renderServers() {
  const list = $("#srvlist");
  if (!list) return;
  if (!S.data) {
    list.innerHTML = `<p class="empty">Waiting for Proxmox.</p>`;
    return;
  }
  if (!S.server && S.data.nodes[0]) {
    pickServer(S.data.nodes[0].name);
    return;
  }
  // A one-node install gets the same guided update (ADR 0044); it used to find it only through the header's notice.
  const rolling = `<button class="btn rollbtn" data-rolling="1">${S.data.nodes.length > 1 ? "Update all nodes" : `Update ${esc(S.data.nodes[0]?.name ?? "")}`}</button>`;
  const rows = S.data.nodes
    .map(
      (n) => `<button class="row ${n.name === S.server ? "on" : ""}" data-server="${esc(n.name)}">
    <span class="dot ${n.online ? "running" : "warn"}"></span><b>${esc(n.name)}</b><small>${n.online ? `${n.cpuPct}% busy, ${n.memPct}% memory` : "Offline"}</small></button>`,
    )
    .join("");
  list.innerHTML = rows + rolling;
  if (S.serverTab === "overview") renderServerDetail();
}
const CHANNEL_WORDS = { free: "Use the free channel", enterprise: "Use the enterprise channel" };
const channelButton = (d) =>
  d.channel?.offer
    ? `<button class="btn" data-channel="${d.channel.offer}" data-channelserver="${esc(d.name)}">${CHANNEL_WORDS[d.channel.offer]}</button>${
        // Every option (ADR 0044): the same switch for every node that needs it, not one confirm per node.
        d.channel.offer === "free" && (S.data?.nodes?.length ?? 0) > 1 ? `<button class="btn" data-channelall="free">On every node</button>` : ""
      }`
    : "";
const noAccess = (what, perm) => `<p class="empty">Your Proxmox account can't see ${what}. It needs ${perm} on this node.</p>`;
const SERVER_TAB = {
  overview: (d, node) => {
    const on = S.data?.vms.filter((v) => v.node === d.name) ?? [];
    const a = d.summary;
    return `
    ${(() => {
      const m = movedGuests(d.name);
      return m
        ? `<div class="advice"><div><b>${m.guests.length} moved off this node</b>${esc(awayWords(m))}</div><button class="btn" data-moveback="${esc(d.name)}">Move everything back</button></div>`
        : "";
    })()}
    ${d.channel && !d.channel.ok ? `<div class="advice"><div><b>${esc(d.channel.headline)}</b>${esc(d.channel.note)}</div>${channelButton(d)}</div>` : ""}
    ${d.updates?.total ? `<div class="advice"><div><b>${d.updates.total} ${d.updates.total === 1 ? "update is" : "updates are"} waiting</b>${d.updates.rebootNeeded ? "This includes a new kernel, so the node will need a restart." : "No restart should be needed."}</div><button class="btn" data-servertab="updates">See updates</button></div>` : ""}
    ${
      a
        ? `<div class="facts">
      <div class="fact"><label>Processor</label><b>${node?.cpuPct ?? 0}% busy</b><div class="meter"><i style="width:${Math.min(node?.cpuPct ?? 0, 100)}%"></i></div></div>
      <div class="fact"><label>Memory</label><b>${a.memUsedGb} of ${a.memTotalGb} GB</b><div class="meter"><i style="width:${a.memTotalGb ? (a.memUsedGb / a.memTotalGb) * 100 : 0}%"></i></div></div>
      <div class="fact"><label>System disk</label><b>${a.diskUsedGb} of ${a.diskTotalGb} GB</b><div class="meter"><i style="width:${a.diskTotalGb ? (a.diskUsedGb / a.diskTotalGb) * 100 : 0}%"></i></div></div>
    </div>
    <dl class="plain">
      <dt>Proxmox version</dt><dd>${esc(a.proxmoxVersion)}</dd>
      <dt>Kernel</dt><dd>${esc(a.kernel)}</dd>
      <dt>Running for</dt><dd>${esc(a.uptime)}</dd>
      <dt>Processor</dt><dd>${esc(a.processor)}, ${a.cpus} threads</dd>
      ${d.channel ? `<dt>Update channel</dt><dd>${esc(d.channel.name)}</dd>` : ""}
    </dl>
    ${usagePane(`node:${d.name}`)}`
        : noAccess("this node's status", "Sys.Audit")
    }
    <article class="server" style="margin-top:20px"><header><span>Running here</span><small>${on.filter((v) => v.running).length} of ${on.length}</small></header>
      <div class="bays">${on.map((v) => `<button class="bay ${v.running ? "" : "stopped"} ${v.issues.length ? "warn" : ""}" data-vm="${v.id}"><i></i>${esc(v.name)}</button>`).join("")}<span class="spare"></span></div></article>`;
  },
  updates: (d) => {
    if (!d.updates) return noAccess("waiting updates", "Sys.Modify");
    const group = (title, items, open) =>
      items.length
        ? `<details class="upgroup" ${open ? "open" : ""}><summary>${title} (${items.length})</summary>
      ${items.map((u) => `<div class="snap"><div>${esc(u.name)}<small>${esc(u.title)}</small></div><code class="ver">${esc(u.from)} to ${esc(u.to)}</code></div>`).join("")}</details>`
        : "";
    return `
    <div class="head"><div>${d.channel ? `<p class="meta" style="margin-top:0">Update channel: ${esc(d.channel.name)}. ${esc(d.channel.note)}</p>` : ""}</div>
      <div class="actions">${channelButton(d)}<button class="btn" data-check="${esc(d.name)}">Check for updates</button>${d.updates.total ? `<button class="btn primary" data-install="${esc(d.name)}">Install updates</button>` : ""}</div></div>
    ${
      d.updates.total
        ? `<p style="margin-top:10px"><b>${d.updates.total} waiting.</b> ${d.updates.rebootNeeded ? "The new kernel means a restart afterward." : "No restart should be needed."}</p>
      ${group("Kernel", d.updates.kernel, true)}${group("Proxmox", d.updates.proxmox, true)}${group("Everything else", d.updates.other, false)}
      <p class="meta">This list is from the node's last check for updates.</p>`
        : `<p class="empty">This node is up to date as of its last check for updates.</p>`
    }`;
  },
  services: (d) => {
    if (!d.services) return noAccess("services", "Sys.Audit");
    const off = d.services.filter((v) => v.enabled && !v.running);
    return `${off.length ? `<div class="advice"><div><b>${off.length} ${off.length === 1 ? "service should be running but isn't" : "services should be running but aren't"}</b>${off.map((v) => esc(v.name)).join(", ")}</div></div>` : ""}
    ${d.services.map((v) => `<div class="snap"><div>${esc(v.name)}</div><span class="state"><span class="dot ${v.running ? "running" : v.enabled ? "warn" : ""}"></span>${v.running ? "Running" : v.enabled ? "Stopped" : "Off"}</span></div>`).join("")}`;
  },
  activity: (d) => {
    if (!d.tasks) return noAccess("recent activity", "Sys.Audit");
    if (!d.tasks.length) return `<p class="empty">No recent activity on this node.</p>`;
    const words = { running: "Running", ok: "Finished", warning: "Finished with warnings", failed: "Failed" };
    const dots = { running: "busy", ok: "running", warning: "warn", failed: "warn" };
    return `<p class="seeall" style="margin:0 0 8px"><button class="linkbtn" data-tasklog="${esc(S.server)}">See all tasks on this node</button></p>${d.tasks.map((t) => `<button class="snap tasksnap" data-taskview="${esc(t.upid)}" data-tasknode="${esc(S.server)}"><div>${esc(t.what)}${t.target ? ` on ${esc(t.target)}` : ""}<small>${esc(when(t.startedAt))}, by ${esc(t.who)}</small></div><span class="state"><span class="dot ${dots[t.result]}"></span>${words[t.result]}</span></button>`).join("")}`;
  },
};
function renderServerDetail() {
  const box = $("#srvdetail");
  if (!box) return;
  if (!S.server) {
    box.innerHTML = `<p class="empty">Pick a node to see its details.</p>`;
    return;
  }
  const node = S.data?.nodes.find((n) => n.name === S.server);
  const d = S.detail;
  const body = d ? SERVER_TAB[S.serverTab](d, node) : S.detailError ? `<p class="empty">${esc(S.detailError)}</p>` : `<p class="empty">Loading this node's details.</p>`;
  const top = box.scrollTop;
  box.innerHTML = `
    <div class="head"><div><h2>${esc(S.server)}</h2>
      <div class="state"><span class="dot ${node?.online ? "running" : "warn"}"></span>${node?.online ? "Online" : "Offline"}${d?.summary ? `, running for ${esc(d.summary.uptime)}` : ""}</div></div>
      <div class="actions"><button class="btn" data-nodeconsole="${esc(S.server)}" ${node?.online ? "" : "disabled"}>Console</button><button class="btn" data-emptynode="${esc(S.server)}" ${node?.online ? "" : "disabled"}>Empty this node</button><button class="btn danger" data-restartserver="${esc(S.server)}">Restart</button><button class="btn danger" data-shutdownserver="${esc(S.server)}" ${node?.online ? "" : "disabled"}>Shut down</button>${S.moves?.down?.[S.server]?.why === "maintenance" ? `<button class="btn" data-maint="off:${esc(S.server)}">End maintenance</button>` : `<button class="btn" data-maint="on:${esc(S.server)}" ${node?.online ? "" : "disabled"}>Maintenance</button>`}</div></div>
    ${downLine(S.server)}${leftOffLine(S.server)}
    <div class="tabs" role="tablist">${[
      ["overview", "Overview"],
      ["updates", d?.updates?.total ? `Updates (${d.updates.total})` : "Updates"],
      ["services", "Services"],
      ["activity", "Activity"],
    ]
      .map(([k, l]) => `<button role="tab" aria-selected="${S.serverTab === k}" class="${S.serverTab === k ? "on" : ""}" data-servertab="${k}">${l}</button>`)
      .join("")}</div>
    <div class="tabpane">${body}</div>`;
  box.scrollTop = top;
  if (S.serverTab === "overview") loadUsage();
}
/*
 * Usage graphs (ADR 0022): Proxmox's own history for a node or guest, one small chart per measure, one scale each.
 * The screens around them redraw every 10 seconds, so the data is cached here and fetched at most once a minute.
 */
const USAGE_RANGES = [
  ["hour", "Last hour"],
  ["day", "Last day"],
  ["week", "Last week"],
];
S.usage = {};
S.usageRange = "hour";
const usageKey = (key) => `${key}|${S.usageRange}`;
function usagePane(key) {
  return `<section class="usage" data-usage="${esc(key)}">
    <div class="uhead"><h3>Usage</h3><div class="seg" role="group" aria-label="Time range">${USAGE_RANGES.map(([k, l]) => `<button class="${S.usageRange === k ? "on" : ""}" data-urange="${k}" aria-pressed="${S.usageRange === k}">${l}</button>`).join("")}</div></div>
    <div class="ubody">${usageCharts(S.usage[usageKey(key)])}</div></section>`;
}
async function loadUsage() {
  const el = document.querySelector("[data-usage]");
  if (!el) return;
  const key = el.dataset.usage;
  const k = usageKey(key);
  const hit = S.usage[k];
  if (hit && (hit.loading || Date.now() - hit.at < 60000)) return;
  S.usage[k] = { ...hit, loading: true, at: hit?.at ?? 0 };
  const [kind, node, type, id] = key.split(":");
  const q = new URLSearchParams({ server: node, range: S.usageRange, ...(kind === "guest" ? { type, vmid: id } : {}) });
  try {
    const res = await fetch(`api/usage?${q}`);
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    S.usage[k] = res.ok ? { at: Date.now(), data: body } : { at: Date.now(), error: body.error || "Proxmox didn't return this history." };
  } catch {
    S.usage[k] = { at: Date.now(), error: "BossMox lost contact with Proxmox." };
  }
  const now = document.querySelector(`[data-usage="${CSS.escape(key)}"] .ubody`);
  if (now && usageKey(key) === k) now.innerHTML = usageCharts(S.usage[k]);
}
const fmt = (v, unit) => (v === null || v === undefined ? "no data" : `${v >= 100 || unit === "%" ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2)}${unit === "%" ? "%" : ` ${unit}`}`);
/** A round top for the scale, so gridlines land on numbers people read easily. */
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}
const whenLabel = (t, range) =>
  new Date(t * 1000).toLocaleString([], range === "week" ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { hour: "numeric", minute: "2-digit" });
function usageCharts(hit) {
  if (!hit?.data) return hit?.error ? `<p class="empty">${esc(hit.error)}</p>` : `<p class="empty">Loading usage.</p>`;
  const u = hit.data;
  if (!u.points.length) return `<p class="empty">Proxmox has no history for this yet.</p>`;
  const charts = [
    { title: "Processor", unit: "%", max: 100, series: [["cpu", "Busy"]], note: u.cores ? `of ${u.cores} ${u.cores === 1 ? "core" : "cores"}` : "" },
    { title: "Memory", unit: "GB", max: u.memTotalGb || null, series: [["memGb", "In use"]], note: u.memTotalGb ? `of ${u.memTotalGb} GB` : "" },
    {
      title: "Network",
      unit: "Mbit/s",
      max: null,
      series: [
        ["netIn", "In"],
        ["netOut", "Out"],
      ],
    },
    ...(u.kind === "guest"
      ? [
          {
            title: "Disk activity",
            unit: "MB/s",
            max: null,
            series: [
              ["diskRead", "Read"],
              ["diskWrite", "Write"],
            ],
          },
        ]
      : []),
  ];
  return `<div class="ugrid">${charts.map((c) => usageChart(u, c)).join("")}</div>`;
}
function usageChart(u, c) {
  const W = 600,
    H = 120,
    pts = u.points;
  const values = c.series.flatMap(([k]) => pts.map((p) => p[k]).filter((v) => v !== null && v !== undefined));
  const top = c.max ?? niceMax(Math.max(0, ...values));
  const x = (i) => (pts.length === 1 ? W : (i / (pts.length - 1)) * W);
  const y = (v) => H - (Math.min(v, top) / top) * H;
  const path = (k) =>
    pts.reduce((d, p, i) => (p[k] === null || p[k] === undefined ? d : `${d}${i && pts[i - 1][k] !== null && pts[i - 1][k] !== undefined ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`), "");
  const latest = (k) => [...pts].reverse().find((p) => p[k] !== null && p[k] !== undefined)?.[k] ?? null;
  const peak = (k) => Math.max(...pts.map((p) => p[k] ?? 0));
  const summary = `${c.title}, ${USAGE_RANGES.find(([r]) => r === u.range)[1].toLowerCase()}: ${c.series.map(([k, l]) => `${c.series.length > 1 ? `${l} ` : ""}now ${fmt(latest(k), c.unit)}, peak ${fmt(peak(k), c.unit)}`).join("; ")}.`;
  const data = esc(JSON.stringify({ unit: c.unit, range: u.range, series: c.series, t: pts.map((p) => p.t), v: c.series.map(([k]) => pts.map((p) => p[k] ?? null)) }));
  return `<figure class="uchart">
    <figcaption><b>${c.title}</b>${c.series.length === 1 ? `<span>${fmt(latest(c.series[0][0]), c.unit)} ${c.note ?? ""}</span>` : `<span class="ukey">${c.series.map(([k, l], i) => `<span><i class="s${i + 1}"></i>${l} ${fmt(latest(k), c.unit)}</span>`).join("")}</span>`}</figcaption>
    <div class="uplot" data-uplot="${data}">
      <span class="uscale">${fmt(top, c.unit)}</span>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(summary)}">
        <line class="ugridline" x1="0" x2="${W}" y1="0.5" y2="0.5"/><line class="ugridline" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/><line class="ubase" x1="0" x2="${W}" y1="${H - 0.5}" y2="${H - 0.5}"/>
        ${c.series.map(([k], i) => `<path class="uline s${i + 1}" d="${path(k)}"/>`).join("")}
        <line class="ucross" x1="0" x2="0" y1="0" y2="${H}" hidden/>
      </svg>
      <div class="utip" hidden></div>
    </div>
    <div class="uaxis"><span>${esc(whenLabel(pts[0].t, u.range))}</span><span>Now</span></div>
  </figure>`;
}
/* Hovering a chart shows the time and every series' value there. */
document.addEventListener("pointermove", (e) => {
  const plot = e.target.closest?.(".uplot");
  document.querySelectorAll(".uplot").forEach((p) => {
    if (p === plot) return;
    p.querySelector(".ucross")?.setAttribute("hidden", "");
    p.querySelector(".utip")?.setAttribute("hidden", "");
  });
  if (!plot) return;
  const d = JSON.parse(plot.dataset.uplot);
  const box = plot.querySelector("svg").getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  const i = Math.round(f * (d.t.length - 1));
  const cross = plot.querySelector(".ucross");
  const cx = d.t.length === 1 ? 600 : (i / (d.t.length - 1)) * 600;
  cross.setAttribute("x1", cx);
  cross.setAttribute("x2", cx);
  cross.removeAttribute("hidden");
  const tip = plot.querySelector(".utip");
  tip.innerHTML = `<b>${esc(whenLabel(d.t[i], d.range))}</b>${d.series.map(([, l], s) => `<span>${d.series.length > 1 ? `<i class="s${s + 1}"></i>${esc(l)} ` : ""}${fmt(d.v[s][i], d.unit)}</span>`).join("")}`;
  tip.hidden = false;
  const left = (cx / 600) * box.width;
  tip.style.left = `${Math.min(Math.max(left, 60), box.width - 60)}px`;
});
function storeView() {
  return `<div id="stbox" class="stbox"></div>`;
}
const USE_WORDS = { images: "VM disks", rootdir: "Container disks", backup: "Backups", iso: "Installer discs", vztmpl: "Container templates" };
const onlineNodes = () => (S.data?.nodes ?? []).filter((n) => n.online).map((n) => n.name);
/* Storage as disks and pools (ADR 0014): one view, shaped like a disk manager, with every action on it. */
const guestName = (vmid) => S.data?.vms.find((v) => v.id === vmid)?.name ?? `Guest ${vmid}`;
// Always a number, whatever arrives: the result goes straight into the page (CodeQL #2).
const sizeWords = (raw) => sizeText(Number(raw));
const sizeText = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10} TB` : n > 0 && n < 0.1 ? "under 0.1 GB" : `${n >= 10 ? Math.round(n) : n} GB`);
function diskLine(d) {
  const facts = [d.kind, sizeWords(d.sizeGb)];
  const known = S.diskData?.[S.storeNode]?.find((x) => x.path === d.path);
  const wipe = known?.canWipe;
  // The server's reason, when it gives one, for not offering a drive.
  const blocked = d.blocked || known?.blocked || "";
  return `<div class="stdisk"><div><b>${esc(d.model || d.path)}</b>${d.system ? `<span class="sttag">System disk</span>` : ""}
      <small>${esc(facts.join(", "))}${d.model ? `, ${esc(d.path)}` : ""}${d.wearLeft === null ? "" : `, ${Number(d.wearLeft)}% life left`}</small>
      ${d.givenTo ? `<small>Given to ${esc(d.givenTo)} directly. It reads and writes this drive itself, so BossMox won't touch it.</small>` : blocked ? `<small>${esc(blocked)}</small>` : d.otherUses.length ? `<small>Also has ${esc(d.otherUses.join(", "))}, which isn't Proxmox storage.</small>` : ""}</div>
    <div class="actions"><button class="linkbtn healthbtn ${d.failing ? "bad" : ""}" data-diskhealth="${esc(d.path)}"><span class="dot ${d.failing ? "warn" : d.health === "UNKNOWN" ? "" : "running"}"></span>${d.failing ? "Failing" : d.health === "UNKNOWN" ? "Health unknown" : "Healthy"}</button>${wipe ? `<button class="btn" data-diskwipe="${esc(d.path)}">Wipe</button>` : ""}</div></div>`;
}
function poolBlock(p, onSystem = false) {
  const pct = p.totalGb ? Math.min(100, Math.round((p.usedGb / p.totalGb) * 100)) : 0;
  const who = (g) => (S.data?.vms.some((v) => v.id === g.vmid) ? guestName(g.vmid) : `Left over from guest ${g.vmid}`);
  const guest = (g) =>
    g.usedGb !== null && g.usedGb < g.gb
      ? g.usedGb < 0.1
        ? `${who(g)} (${sizeWords(g.gb)} disk, nearly empty)`
        : `${who(g)} ${sizeWords(g.usedGb)} of a ${sizeWords(g.gb)} disk`
      : p.thin
        ? `${who(g)} (${sizeWords(g.gb)} disk)`
        : `${who(g)} ${sizeWords(g.gb)}`;
  const using = [...p.guests.map(guest), ...p.files.filter((f) => f.gb >= 0.1).map((f) => `${f.label} ${sizeWords(f.gb)}`), ...(p.otherGb ? [`${p.otherLabel} ${sizeWords(p.otherGb)}`] : [])];
  const facts = [
    p.layout,
    p.thin ? "Disks here take space only as they fill." : "",
    p.overGivenGb ? `The disks given out here add up to ${sizeWords(p.overGivenGb)}, more than the pool holds. If they all fill up, guests on it stop.` : "",
    p.snapshots,
    p.otherNodes,
  ].filter(Boolean);
  const holds = p.uses.map((u) => USE_WORDS[u]).filter(Boolean);
  const listed = S.storeList?.some((s) => s.id === p.id);
  const open = S.openPools?.has(`${S.storeNode}/${p.id}`);
  return `<div class="stpool ${p.overGivenGb ? "warnpool" : ""}">
    <div class="sthead"><div><b>${esc(p.id)}</b> <span class="inl">${esc(p.title)}</span></div>
      ${listed ? `<div class="actions"><button class="btn" data-stedit="${esc(p.id)}">Change use</button>${p.shared || !p.disks.length ? `<button class="btn" data-stremove="${esc(p.id)}">Remove</button>` : onSystem ? "" : `<button class="btn" data-pooldel="${esc(p.id)}">Delete</button>`}</div>` : ""}</div>
    ${p.active ? `<small>${sizeWords(p.usedGb)} used of ${sizeWords(p.totalGb)}, ${sizeWords(p.freeGb)} free</small><div class="meter"><i style="width:${pct}%"></i></div>` : `<p class="loginerr">This node can't reach it right now.</p>`}
    ${using.length ? `<small>Using it: ${esc(using.join(", "))}</small>` : ""}
    <small>Holds ${esc(
      holds
        .join(", ")
        .toLowerCase()
        .replace(/\bvm\b/g, "VM") || "nothing yet",
    )}.</small>
    ${facts.map((f) => `<small>${esc(f)}</small>`).join("")}
    ${p.details ? `<small class="stdetails">${esc(p.details)}</small>` : ""}
    ${p.active ? `<div><button class="linkbtn" data-poolopen="${esc(p.id)}" aria-expanded="${open ? "true" : "false"}">${open ? "Hide what's on it" : "What's on it"}</button></div>${open ? poolItemsList(p) : ""}` : ""}</div>`;
}
const ITEM_WORDS = { disk: "Disks", disc: "Installer discs", template: "Container templates", backup: "Backups", import: "Imports", snippet: "Snippets", other: "Other" };
function poolItemsList(p) {
  const holdsDiscs = p.uses.includes("iso");
  const groups = Object.keys(ITEM_WORDS)
    .map((k) => [k, p.items.filter((i) => i.kind === k)])
    .filter(([, list]) => list.length);
  const row = (i) => {
    const what = i.kind === "disk" ? (i.leftover ? "Left over from a guest that no longer exists" : `${i.owner || guestName(i.vmid)}'s disk`) : "";
    const size = i.usedGb !== null && i.usedGb < i.gb ? `${sizeWords(i.usedGb)} of ${sizeWords(i.gb)}` : sizeWords(i.gb);
    const button =
      i.kind === "backup"
        ? `<button class="btn" data-open="backups">Open Backups</button>`
        : i.canDelete
          ? `<button class="btn ${i.leftover ? "danger" : ""}" data-itemdelete="${esc(i.volid)}" data-itempool="${esc(p.id)}">Delete</button>`
          : "";
    return `<div class="snap"><div>${esc(i.name)}<small>${esc([what, size].filter(Boolean).join(", "))}${!i.canDelete && i.kind !== "backup" && i.kind !== "disk" ? `. ${esc(i.whyNot)}` : ""}</small></div><div class="actions">${button}</div></div>`;
  };
  return `<div class="stitems">
    ${groups.map(([k, list]) => `<p class="stitemhd">${ITEM_WORDS[k]} (${list.length})</p>${list.map(row).join("")}`).join("") || `<p class="meta">Nothing Proxmox keeps track of is on it.</p>`}
    ${p.otherGb ? `<p class="meta">${esc(p.otherLabel)} take ${sizeWords(p.otherGb)}. Proxmox only lists what it keeps track of, so those can't be shown here.</p>` : ""}
    ${holdsDiscs ? `<div class="row-end"><button class="btn" data-itemupload="${esc(p.id)}">Upload an installer disc</button></div>` : ""}</div>`;
}
/* Guided Add storage (ADR 0015): plain questions, BossMox picks the type, the server says what will happen. */
const PURPOSES = [
  ["vms", "VMs and containers", "Their disks, with snapshots."],
  ["files", "Backups and installer discs", "Backups, ISOs and container templates."],
  ["both", "Both", "One drive for everything. Fine to start with; backups are safer on a different drive from the guests."],
];
const POOL_NAMES = { vms: "vmpool", files: "backups", both: "storage" };
function askSetup() {
  S.setup = { where: "", devices: new Set(), purpose: "vms", name: POOL_NAMES.vms, named: false };
  drawSetup();
}
function drawSetup(problem = "") {
  const st = S.setup;
  const node = S.storeNode;
  const drives = (S.diskData?.[node] ?? []).filter((d) => d.free || d.canWipe);
  const blocked = (S.diskData?.[node] ?? []).find((d) => d.blocked)?.blocked ?? "";
  const choice = (key, value, title, line, on, disabled = false) =>
    `<button class="choice ${on ? "on" : ""}" role="radio" aria-checked="${on}" data-setup="${key}" data-setupval="${value}" ${disabled ? "disabled" : ""}><b>${esc(title)}</b><small>${esc(line)}</small></button>`;
  const where = `<p class="stq">Where is it?</p><div class="choices" role="radiogroup" aria-label="Where is it">
    ${choice("where", "drive", "A drive in this computer", drives.length ? `${drives.length} on ${node} can be used.` : blocked || `${node} has no drive that can be used. Every drive already holds something.`, st.where === "drive", !drives.length)}
    ${choice("where", "nas", "A NAS or file server", "Storage over the network. Every node can use it.", st.where === "nas")}</div>`;
  // iSCSI is on the way (Rocky, 2026-11-09): shown so people know, greyed out until it's built and tested.
  const nasPart =
    st.where !== "nas"
      ? ""
      : `<p class="stq">How does it share?</p><div class="choices" role="radiogroup" aria-label="How it shares" style="grid-template-columns:1fr">
    ${choice("share", "nfs", "NFS", "Shared folders, the usual choice for Linux and most NAS boxes.", false)}
    ${choice("share", "smb", "SMB", "Windows file sharing. Needs a username and password.", false)}
    <button class="choice" role="radio" aria-checked="false" aria-disabled="true" disabled><b>iSCSI</b><small>A disk on the NAS, used as if it were inside the node.</small><span class="soon">Coming soon</span></button></div>`;
  const drivePart =
    st.where !== "drive"
      ? ""
      : `
    <p class="stq">Which ${drives.length > 1 ? "drives" : "drive"}?</p><fieldset class="uses"><legend class="sr">Drives</legend>${drives.map((d) => `<label class="createcheck"><input type="checkbox" data-setupdisk="${esc(d.path)}" ${st.devices.has(d.path) ? "checked" : ""}> ${esc(d.model || d.path)}, ${sizeWords(d.sizeGb)}${d.model ? ` <small class="inl">${esc(d.path)}</small>` : ""} <small class="inl">${d.free ? "empty" : `has old data (${esc(d.used)})`}</small></label>`).join("")}</fieldset>
    <p class="stq">What's it for?</p><div class="choices" role="radiogroup" aria-label="What it's for" style="grid-template-columns:1fr">${PURPOSES.map(([k, t, l]) => choice("purpose", k, t, l, st.purpose === k)).join("")}</div>
    <label class="field restartname"><span>Name</span><input id="setupname" maxlength="31" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(st.name)}"></label>
    ${(S.diskData?.[node] ?? []).some((d) => d.free) ? `<p class="meta"><button class="linkbtn" data-diskmake="1">Choose the type myself</button></p>` : ""}`;
  dialog(`<h3>Add storage to ${esc(node)}</h3>${problem ? `<p class="loginerr">${esc(problem)}</p>` : ""}${where}${nasPart}${drivePart}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button>${st.where === "drive" ? `<button class="btn primary" data-setupnext="1">Continue</button>` : ""}</div>`);
}
async function setupSummary() {
  const st = S.setup;
  st.name = $("#setupname")?.value.trim() ?? st.name;
  if (!st.devices.size) return drawSetup("Pick a drive.");
  const node = S.storeNode;
  const q = new URLSearchParams({ server: node, devices: [...st.devices].join(","), purpose: st.purpose, name: st.name });
  const res = await fetch(`api/setup-plan?${q}`);
  const plan = await res.json().catch(() => ({}));
  if (!res.ok) return drawSetup(plan.error || "BossMox couldn't work that out.");
  dialog(`<h3>Make ${esc(st.name)}?</h3><p>${esc(plan.summary)}</p>
    <label class="field restartname"><span>Type erase to go ahead</span><input id="setupconfirm" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-setupback="1">Back</button><button class="btn danger" id="setupgo" data-setupgo="1" disabled>Erase and make ${esc(st.name)}</button></div>`);
}
function setupGo() {
  const st = S.setup;
  const node = S.storeNode;
  runAction("storage-setup", node, `Making ${st.name} on ${node}. This can take a minute.`, { devices: [...st.devices], purpose: st.purpose, name: st.name, confirm: "erase" }, async () => {
    await loadDisks(node);
    await afterStorage();
  });
}
/* Deleting a pool on a local drive: explained when it can't be done, typed name when it can. */
function askPoolDelete(id) {
  const m = S.storeMaps?.[S.storeNode];
  const g = m?.groups.find((x) => x.pools.some((p) => p.id === id));
  const p = g?.pools.find((x) => x.id === id);
  if (!p) return;
  const node = S.storeNode;
  const users = (S.data?.vms ?? []).filter((v) => v.usesStorage.includes(id)).map((v) => v.name);
  const why = g.disks.some((d) => d.system)
    ? `${id} is on the system disk, alongside Proxmox itself, so BossMox won't delete it. A fresh install splits the system disk into a folder (local) and a pool for guests (local-lvm). That's normal, and both are useful.`
    : users.length
      ? `${users.join(", ")} still ${users.length === 1 ? "uses" : "use"} it. Move or remove ${users.length === 1 ? "that" : "those"} first.`
      : p.items.length
        ? `There's still something on it. Open What's on it, and delete or move ${p.items.length === 1 ? "it" : "them"} first.`
        : "";
  if (why) return dialog(`<h3>${esc(id)} can't be deleted${g.disks.some((d) => d.system) ? "" : " yet"}</h3><p>${esc(why)}</p>${closeRow}`);
  const drives = g.disks.map((d) => (d.model ? `${d.model} (${d.path})` : d.path)).join(" and ");
  S.poolDelete = id;
  dialog(`<h3>Delete ${esc(id)}?</h3><p>This erases ${esc(id)} from ${esc(drives)}. The ${g.disks.length === 1 ? "drive becomes" : "drives become"} empty, ready to use for something else. It can't be undone.</p>
    <label class="field restartname"><span>Type ${esc(id)} to go ahead</span><input id="pooldelconfirm" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="pooldelgo" data-pooldelgo="1" disabled>Delete ${esc(id)}</button></div>`);
  S.poolDeleteNode = node;
}
function askItemDelete(pool, volid) {
  const i =
    S.storeMaps?.[S.storeNode] &&
    [...S.storeMaps[S.storeNode].groups.flatMap((g) => g.pools), ...S.storeMaps[S.storeNode].unplaced, ...S.storeMaps[S.storeNode].network]
      .find((p) => p.id === pool)
      ?.items.find((x) => x.volid === volid);
  if (!i) return;
  const node = S.storeNode;
  const line = i.leftover
    ? `This disk is left over from guest ${i.vmid}, which no longer exists, and nothing uses it. Deleting it frees ${sizeWords(i.usedGb ?? i.gb)} on ${pool}. It can't be undone.`
    : `This deletes ${i.name} from ${pool}, freeing ${sizeWords(i.gb)}. It can't be undone.`;
  confirmAction(
    `Delete ${i.name}?`,
    line,
    `Delete ${i.name}`,
    () => runAction("content-delete", node, `Deleting ${i.name}`, { storage: pool, volid, confirm: volid }, () => loadStorageMap(node)),
    true,
  );
}
function mapPane() {
  const nodes = onlineNodes();
  S.storeNode = nodes.includes(S.storeNode) ? S.storeNode : nodes[0];
  const m = S.storeMaps?.[S.storeNode];
  const pick =
    nodes.length > 1
      ? `<label class="field stnode"><span>Node</span><select id="stnode">${nodes.map((n) => `<option ${n === S.storeNode ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>`
      : `<div></div>`;
  const top = `<div class="sttop">${pick}<div class="actions"><button class="btn primary" data-setupstart="1">Add storage</button></div></div>`;
  if (!m) return `${top}<p class="empty">${esc(S.mapError || "Looking at this node's disks and storage.")}</p>`;
  const section = (heading, body) => `<h3 class="sthd">${heading}</h3>${body}`;
  return `${top}
    ${m.groups
      .map(
        (g) =>
          `<section class="stgroup">${g.disks.length > 1 ? `<p class="stmany">${g.disks.length} disks working together</p>` : ""}${g.disks.map(diskLine).join("")}${g.disks.some((d) => d.system) && g.pools.length > 1 ? `<small class="stnote">Proxmox itself lives here too. A fresh install splits this disk into a folder for files and a pool for guests' disks. That's normal, and both stay.</small>` : ""}${g.pools
            .map((p) =>
              poolBlock(
                p,
                g.disks.some((d) => d.system),
              ),
            )
            .join("")}</section>`,
      )
      .join("")}
    ${m.empty.length ? section("Empty disks", `<section class="stgroup">${m.empty.map(diskLine).join("")}<small class="stnote">Nothing is on these yet. Add storage turns them into a pool.</small></section>`) : ""}
    ${m.otherDisks.length ? section("Disks used by something else", `<section class="stgroup">${m.otherDisks.map(diskLine).join("")}</section>`) : ""}
    ${m.unplaced.length ? section("On this node, disk not identified", `<section class="stgroup">${m.unplaced.map(poolBlock).join("")}</section>`) : ""}
    ${m.network.length ? section("Network storage", `<section class="stgroup">${m.network.map(poolBlock).join("")}</section>`) : ""}`;
}
async function loadStorageMap(node) {
  if (!node) return;
  const run = S.loadRun;
  try {
    const { map } = await signal(`api/storage-map?server=${encodeURIComponent(node)}`);
    if (run !== S.loadRun) return;
    S.storeMaps = { ...S.storeMaps, [node]: map };
    S.mapError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.mapError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawStore();
}
function drawStore() {
  const box = $("#stbox");
  if (!box) return;
  const html = mapPane();
  if (html === box.dataset.drawn) return;
  box.innerHTML = html;
  box.dataset.drawn = html;
}
async function loadStorage() {
  const run = S.loadRun;
  try {
    const { list } = await signal("api/storage-list");
    if (run !== S.loadRun) return;
    S.storeList = list;
    S.storeError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.storeError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawStore();
  if ($("#stbox")) await loadStorageMap(S.storeNode ?? onlineNodes()[0]);
}
async function loadDisks(node) {
  const run = S.loadRun;
  try {
    const { disks } = await signal(`api/disks?server=${encodeURIComponent(node)}`);
    if (run !== S.loadRun) return;
    S.diskData = { ...S.diskData, [node]: disks };
    drawStore();
    renderHealth();
  } catch {
    /* the next pass asks again, and the tab says it's still looking */
  }
}
const afterStorage = async () => {
  await refresh();
  await loadStorage();
};
function askAddShare(kind = "") {
  S.scan = null;
  dialog(`<h3>Add ${kind === "smb" ? "an SMB share" : kind === "nfs" ? "an NFS share" : "network storage"}</h3><p>BossMox looks at what the NAS shares, so you can pick from a list.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname" ${kind ? "hidden" : ""}><span>Type</span><select id="sharekind"><option value="nfs" ${kind === "smb" ? "" : "selected"}>NFS</option><option value="smb" ${kind === "smb" ? "selected" : ""}>SMB (Windows sharing)</option></select></label>
    <label class="field restartname"><span>NAS address</span><input id="sharehost" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="192.168.1.20"></label>
    <div id="smbfields" hidden><div class="createrow"><label class="field"><span>Username</span><input id="shareuser" autocomplete="off" autocapitalize="none" spellcheck="false"></label><label class="field"><span>Password</span><input id="sharepass" type="password" autocomplete="new-password"></label></div></div>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-stscan="1">Look for shares</button></div>`);
  $("#smbfields").hidden = kind !== "smb";
  $("#sharehost").focus();
}
async function scanShares() {
  const kind = $("#sharekind").value;
  const host = $("#sharehost").value.trim();
  const username = $("#shareuser").value.trim();
  const password = $("#sharepass").value;
  if (!host) return formError("Enter the NAS address.");
  const server = onlineNodes()[0];
  if (!server) return formError("No node is online to look from.");
  const go = $("[data-stscan]");
  go.disabled = true;
  go.textContent = "Looking";
  try {
    const res = await post("api/storage-scan", { server, kind, host, username, password });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error);
    if (!out.shares) throw new Error(`${server} couldn't reach ${host}${kind === "smb" ? ", or that sign-in was refused" : ""}.`);
    if (!out.shares.length) throw new Error(`${host} isn't sharing anything with this node.`);
    S.scan = { server, kind, host, username, password, shares: out.shares };
    const suggest = (out.shares[0].split("/").filter(Boolean).pop() ?? "nas").replace(/[^A-Za-z0-9-]/g, "-");
    dialog(`<h3>Add ${esc(host)}</h3><p class="loginerr" id="formerr" hidden></p>
      <label class="field restartname"><span>Shared folder</span><select id="sharepath">${out.shares.map((x) => `<option>${esc(x)}</option>`).join("")}</select></label>
      <label class="field restartname"><span>Name in BossMox</span><input id="shareid" maxlength="64" value="${esc(`nas-${suggest}`)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <fieldset class="uses"><legend>What it's for</legend>${["backup", "iso", "vztmpl", "images", "rootdir"].map((u) => `<label class="createcheck"><input type="checkbox" value="${u}" ${u === "backup" || u === "iso" ? "checked" : ""}> ${USE_WORDS[u]}</label>`).join("")}</fieldset>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-stsave="1">Test and add</button></div>`);
  } catch (err) {
    go.disabled = false;
    go.textContent = "Look for shares";
    if (err.message !== "signed out") formError(err.message || "BossMox lost contact with Proxmox.");
  }
}
const pickedUses = () => [...document.querySelectorAll(".uses input:checked")].map((c) => c.value);
function saveShare() {
  const c = S.scan;
  const id = $("#shareid").value.trim();
  const uses = pickedUses();
  if (!uses.length) return formError("Pick at least one thing to keep there.");
  if (S.storeList?.some((s) => s.id.toLowerCase() === id.toLowerCase())) return formError(`${id} already exists. Pick another name.`);
  runAction("storage-add", c.server, `Testing and adding ${id}`, { kind: c.kind, id, host: c.host, path: $("#sharepath").value, username: c.username, password: c.password, uses }, afterStorage);
  S.scan = null;
}
function askEditStorage(id) {
  const s = S.storeList.find((x) => x.id === id);
  S.editStore = id;
  dialog(`<h3>What's ${esc(id)} for?</h3><p class="loginerr" id="formerr" hidden></p>
    <fieldset class="uses"><legend>Keep on it</legend>${s.usesAllowed.map((u) => `<label class="createcheck"><input type="checkbox" value="${u}" ${s.uses.includes(u) ? "checked" : ""}> ${USE_WORDS[u]}</label>`).join("")}</fieldset>
    <p class="meta">Turning something off doesn't delete what's already there.</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-stuses="1">Save</button></div>`);
}
/**
 * Nothing on the node can hold this. Say so, and offer the fix instead of stopping (ADR 0014): a storage that
 * could hold it gets a button to start doing so, otherwise the way to add one.
 */
function noPlaceFor(title, server, use) {
  const words = USE_WORDS[use].toLowerCase().replace(/\bvm\b/g, "VM");
  const could = (S.storeList ?? []).filter((x) => !x.disabled && x.usesAllowed.includes(use) && !x.uses.includes(use) && (!x.nodes.length || x.nodes.includes(server)));
  const pick = could[0];
  S.noPlace = pick ? { id: pick.id, uses: [...pick.uses, use] } : null;
  dialog(`<h3>${esc(title)}</h3><p>${esc(server)} has no storage set up for ${esc(words)}.${pick ? ` ${esc(pick.id)} can hold them too, without changing anything already on it.` : " Add a NAS, or make storage on an empty disk, and pick this as one of the things it's for."}</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button>${pick ? `<button class="btn primary" data-noplace="1">Let ${esc(pick.id)} hold ${esc(words)}</button>` : `<button class="btn primary" data-openstore="1">Open Storage</button>`}</div>`);
}
function saveUses() {
  const uses = pickedUses();
  if (!uses.length) return formError("Pick at least one thing to keep there.");
  runAction("storage-edit", onlineNodes()[0], `Changing ${S.editStore}`, { id: S.editStore, uses }, afterStorage);
}
function askRemoveStorage(id) {
  dialog(`<h3>Remove ${esc(id)}?</h3><p>BossMox and Proxmox stop using it. Nothing on it is erased, so you can add it back later.</p>
    <label class="field restartname"><span>Type ${esc(id)} to confirm</span><input id="rname" data-word="${esc(id.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-stremovego="${esc(id)}" disabled>Remove</button></div>`);
  $("#rname").focus();
}
async function showDiskHealth(path) {
  const node = S.storeNode;
  const d = S.diskData?.[node]?.find((x) => x.path === path);
  dialog(`<h3>${esc(path)} on ${esc(node)}</h3><p>Asking the disk.</p>${closeRow}`);
  try {
    const r = await signal(`api/disk-smart?server=${encodeURIComponent(node)}&disk=${encodeURIComponent(path)}`);
    const rows = (r.attributes ?? []).map((a) => `${a.name ?? a.id}: ${a.raw ?? a.value ?? ""}`);
    const body = rows.length ? rows.join("\n") : (r.text ?? "");
    dialog(`<h3>${esc(path)} on ${esc(node)}</h3><p class="${d?.failing ? "loginerr" : ""}">${d?.failing ? "This disk reports a problem. Move what's on it and replace it." : (r.health ?? "UNKNOWN") === "UNKNOWN" ? "This disk doesn't report its health. Virtual disks and some USB drives can't." : "This disk reports that it's healthy."}</p>
      ${body.trim() ? `<pre class="tasklog whole">${esc(body)}</pre>` : ""}${closeRow}`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't ask that disk", err);
  }
}
function askWipe(path) {
  const node = S.storeNode;
  const d = S.diskData[node].find((x) => x.path === path);
  S.editDisk = path;
  dialog(`<h3>Wipe ${esc(path)} on ${esc(node)}?</h3><p>Everything on this ${Number(d.sizeGb)} GB disk is erased for good. It holds ${esc(d.used)} now.</p>
    <label class="field restartname"><span>Type erase to confirm</span><input id="rname" data-word="erase" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-diskwipego="1" disabled>Wipe disk</button></div>`);
  $("#rname").focus();
}
function askMakeStorage() {
  const free = S.diskData[S.storeNode].filter((d) => d.free);
  dialog(`<h3>Make storage on ${esc(S.storeNode)}</h3><p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>Type</span><select id="mkkind"><option value="zfs">ZFS: copies, checks and snapshots</option><option value="lvmthin">LVM-thin: simple, with snapshots</option><option value="directory">Folder: holds anything, including backups</option></select></label>
    <label class="field restartname"><span>Name</span><input id="mkname" maxlength="31" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="fast"></label>
    <fieldset class="uses" id="mkdisks"><legend>Disks</legend>${free.map((d) => `<label class="createcheck"><input type="checkbox" value="${esc(d.path)}"> ${esc(d.path)}, ${Number(d.sizeGb)} GB${d.model ? ` ${esc(d.model)}` : ""}</label>`).join("")}</fieldset>
    <div id="mkraidwrap"></div><div id="mkfswrap" hidden><label class="field restartname"><span>Format</span><select id="mkfs"><option>ext4</option><option>xfs</option></select></label></div>
    <label class="field restartname"><span>Everything on these disks is erased. Type erase to confirm</span><input id="rname" data-word="erase" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-mkgo="1" disabled>Make storage</button></div>`);
  drawMakeChoices();
}
const pickedDisks = () => [...document.querySelectorAll("#mkdisks input:checked")].map((c) => c.value);
/** Only offers layouts the number of picked disks can actually do. */
function drawMakeChoices() {
  const kind = $("#mkkind").value;
  const n = pickedDisks().length;
  $("#mkfswrap").hidden = kind !== "directory";
  const was = $("#mkraid")?.value;
  const options = [
    ["single", "One disk, no copies", n === 1],
    ["mirror", "Mirror: survives losing all but one disk", n >= 2],
    ["raidz", "RAIDZ: survives losing 1 disk", n >= 3],
    ["raidz2", "RAIDZ2: survives losing 2 disks", n >= 4],
    ["raid10", "Striped mirrors: fast, survives 1 per pair", n >= 4 && n % 2 === 0],
  ].filter((o) => o[2]);
  $("#mkraidwrap").innerHTML =
    kind === "zfs" && options.length
      ? `<label class="field restartname"><span>How the disks work together</span><select id="mkraid">${options.map(([k, l]) => `<option value="${k}" ${k === was ? "selected" : ""}>${l}</option>`).join("")}</select></label>`
      : "";
}
function makeStorage() {
  const kind = $("#mkkind").value;
  const devices = pickedDisks();
  const name = $("#mkname").value.trim();
  if (!name) return formError("Enter a name.");
  if (!devices.length) return formError("Pick a disk.");
  if (kind !== "zfs" && devices.length !== 1) return formError("This type uses one disk.");
  const node = S.storeNode;
  runAction("disk-storage", node, `Making ${name} on ${node}`, { kind, name, devices, raid: $("#mkraid")?.value ?? "", filesystem: $("#mkfs").value, confirm: "erase" }, async () => {
    await loadDisks(node);
    await afterStorage();
  });
}
function diskIssues() {
  return Object.entries(S.diskData ?? {}).flatMap(([node, disks]) => disks.filter((d) => d.failing).map((d) => ({ kind: "disk-health", title: `${d.path} on ${node} is failing`, detail: "" })));
}
/* Confirmations and following a task */
const dialog = (html) => {
  $("#dialog").innerHTML = html;
  $("#scrim").classList.add("on");
  const last = [...document.querySelectorAll("#dialog button")].pop();
  last?.focus();
};
const closeDialog = () => {
  if (S.taskRunning) return;
  $("#scrim").classList.remove("on");
};
// #35: the confirm shows exactly what the server read and will write, the VM it changes, and how to undo it.
async function confirmKeepAddress() {
  const a = await signal("api/own-address")
    .then((r) => r.address)
    .catch(() => null);
  if (a?.state !== "fix")
    return dialog(
      `<h3>Keep this address</h3><p>BossMox couldn't read its own address or its VM just now. Try again in a moment.</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
    );
  return confirmAction(
    "Keep this address?",
    `BossMox will keep ${a.address}, gateway ${a.gateway}${a.dns?.length ? `, DNS ${a.dns.join(" and ")}` : ""}. This is saved in the cloud-init settings of VM ${a.vm.id} (${a.vm.name}) on ${a.vm.node}. Nothing changes now: it applies the next time that VM starts. Reserving the address in your router as well is the safe choice: if it's inside the router's DHCP range, the router could hand it to another device. On that start the VM also gets a new SSH host key, because cloud-init treats new settings as a new machine; if you SSH to it, your computer will warn that the key changed. To undo it, in Proxmox open VM ${a.vm.id}'s Cloud-Init tab, set IP Config back to DHCP and choose Regenerate Image.`,
    "Keep this address",
    () =>
      runAction("keep-address", onlineNodes()[0], "Saving", { confirm: String(a.vm.id) }, async () => {
        S.healthChecks = null;
        S.healthAgain = true;
        await loadHealthCheck();
      }),
  );
}
function confirmAction(title, line, label, run, danger = false) {
  S.pending = run;
  dialog(
    `<h3>${esc(title)}</h3><p>${esc(line)}</p><div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn ${danger ? "danger" : "primary"}" data-dlg="ok">${esc(label)}</button></div>`,
  );
}
function drawTask(title, view, error) {
  const running = !error && !view?.finished;
  const slow = running && Date.now() - S.taskStarted > 10000;
  const help = S.taskHelp;
  const noAnswer = help && view?.result === "failed" && /timeout/i.test(view.message ?? "");
  const words =
    error ||
    (noAnswer
      ? help.failed
      : slow
        ? (help?.waiting ?? "This is taking a while. It carries on in Proxmox even if you stop watching.")
        : running
          ? "Working on it."
          : { ok: "Finished.", warning: "Finished with warnings.", failed: `It failed. ${view.message}` }[view.result]);
  const force = help && (slow || noAnswer) ? `<button class="btn danger" data-forceoff="${help.guest}">Force off</button>` : "";
  dialog(`<h3>${esc(title)}</h3><p class="${error || view?.result === "failed" ? "loginerr" : ""}">${esc(words)}</p>
    ${view?.lines?.length ? `<pre class="tasklog">${esc(view.lines.join("\n"))}</pre>` : ""}
    <div class="row-end">${slow ? `<button class="btn" data-taskleave="1">Stop watching</button>` : `<button class="btn" data-dlg="cancel" ${running ? "disabled" : ""}>Close</button>`}${force}</div>`);
  const log = $("#dialog .tasklog");
  if (log) log.scrollTop = log.scrollHeight;
}
async function runAction(action, server, title, extra = {}, after = null, help = null) {
  S.taskRunning = true;
  S.afterTask = after;
  S.taskStarted = Date.now();
  S.taskHelp = help;
  S.taskToken = (S.taskToken ?? 0) + 1;
  const me = S.taskToken;
  drawTask(title);
  try {
    const res = await post(`api/action/${action}`, { server, ...extra });
    const body = await res.json();
    if (res.status === 401) {
      S.taskRunning = false;
      closeDialog();
      return showLogin("You've been signed out. Sign in again to continue.");
    }
    if (!res.ok) throw new Error(body.error);
    if (!body.task) {
      S.taskRunning = false;
      return drawTask(title, { finished: true, result: "ok", lines: [] });
    }
    const url = `api/task?server=${encodeURIComponent(server)}&task=${encodeURIComponent(body.task)}`;
    let view;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      view = await signal(url);
      if (me !== S.taskToken) return;
      drawTask(title, view);
      if (view.finished) break;
    }
    S.taskRunning = false;
    // What runs after success (clearing a deleted guest, re-checking a fix) mustn't run when Close ends a failure (#59).
    if (view.result === "failed") S.afterTask = null;
    loadServer();
  } catch (err) {
    if (me !== S.taskToken) return;
    S.taskRunning = false;
    S.afterTask = null;
    drawTask(title, null, err.message || "BossMox lost contact with Proxmox.");
  }
}

/* Update terminal */
let term = null;
/*
 * Guests moved off a node (ADR 0025). The record and the moves live on the BossMox server, so every browser sees
 * the same, and closing this page doesn't strand a move half done.
 */
async function loadMoves() {
  try {
    S.moves = await signal("api/moves");
  } catch (err) {
    if (err.message === "signed out") throw err;
  }
  return S.moves;
}
function movedGuests(server) {
  const a = S.moves?.away?.[server];
  return a?.guests?.length ? a : null;
}
const awayWords = (a) => a.guests.map((g) => `${g.name} (on ${g.to})`).join(", ");
/** Starts moving guests off a node or home to it. Returns the job's id. */
async function startMoves(action, server) {
  const res = await post(`api/action/${action}`, { server, confirm: server });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body.task;
}
/** One line on guests that stayed away because their home had no room, or "". */
function stayedWords(job) {
  const stayed = job.guests.filter((g) => g.state === "stayed");
  if (!stayed.length) return "";
  return `${stayed.map((g) => g.name).join(", ")} stayed where ${stayed.length === 1 ? "it is" : "they are"}: ${job.node} doesn't have room while keeping ${keepFree()}% free. ${stayed.length === 1 ? "It's" : "They're"} running, and Move everything back on ${job.node}'s Overview tries again later.`;
}
const keepFree = () => S.data?.preferences?.keepFreePct ?? 10;
const KEEP_CHOICES = [5, 10, 15, 20, 25, 30];
/**
 * The room to keep on each node for this run only (ADR 0044): changing it plans again with it and saves nothing; the
 * setting for every run is in Settings. `again` redraws the window it's in.
 */
const keepFreeField = (again, current = keepFree()) =>
  `<label class="field restartname"><span>Keep free on each node, for this run</span><select id="keepfree" data-keepagain="${esc(again)}">${KEEP_CHOICES.map((n) => `<option value="${n}" ${n === current ? "selected" : ""}>${n}% of memory, storage and processor${n === keepFree() ? " (your setting)" : ""}</option>`).join("")}</select></label>`;
const jobOf = (m, id) => (m?.job && id && `job:${m.job.startedAt}` === id ? m.job : null);
function jobRows(job, home) {
  const word = (g) =>
    ({
      done: home ? `Back on ${g.target}` : `Moved to ${g.target}`,
      failed: home ? "Didn't get home" : "Didn't move",
      stayed: "Stayed where it is: no room at home",
      moving: `${home ? "Moving back" : `Moving to ${g.target}`}${Number.isFinite(g.percent) ? `, ${g.percent}%` : ""}`,
      waiting: job.running ? "Waiting its turn" : "Not moved",
    })[g.state];
  const dot = (g) => (g.state === "done" ? "running" : g.state === "failed" || g.state === "stayed" || (!job.running && g.state === "waiting") ? "warn" : "busy");
  return job.guests.map((g) => `<div class="snap"><div>${esc(g.name)}${moveMeter(g)}</div><span class="state"><span class="dot ${dot(g)}"></span>${esc(word(g))}</span></div>`).join("");
}
/** Follows a move job started from a node's Overview until it ends. */
async function followMoves(id, title) {
  let shown = false;
  for (;;) {
    let job = null;
    try {
      job = jobOf(await loadMoves(), id);
    } catch {
      return;
    }
    // Closed, or another window opened over it: stop following. The moves carry on without it (#57).
    if (shown && !($("#scrim").classList.contains("on") && $("#dialog [data-moveswin]"))) return;
    if (job) {
      shown = true;
      const words = job.error
        ? `<p class="loginerr">${esc(job.error)}</p>`
        : `<p>${job.running ? "One at a time, each checked for room first. You can close this: the moves carry on." : stayedWords(job) ? esc(stayedWords(job)) : "All of them are home."}</p>`;
      dialog(
        `<h3 data-moveswin="1">${esc(title)}</h3>${words}<div class="restartlist">${jobRows(job, job.kind === "home")}</div><div class="row-end">${job.running ? `<button class="btn" data-movestop="${esc(job.node)}">Stop after this one</button>` : ""}<button class="btn" data-dlg="cancel">Close</button></div>`,
      );
      if (!job.running) {
        await refresh();
        renderServerDetail();
        return;
      }
    }
    await wait(2000);
  }
}
/**
 * Empty this node (ADR 0044): every running guest moved to other nodes, nothing restarted, for maintenance. The plan
 * comes from the run planner, so it's the same room rules and the same answer about BossMox itself.
 */
/** Guests a restart or shutdown of this node left off (review 0.3.3 G M5), with Start. */
function leftOffLine(server) {
  const l = S.moves?.leftOff?.[server];
  if (!l?.guests?.length) return "";
  const n = l.guests.length;
  return `<div class="advice"><div><b>${n === 1 ? "1 guest" : `${n} guests`} left off when ${esc(server)} ${l.why === "restart" ? "restarted" : "shut down"}</b>${esc(l.guests.map((g) => g.name).join(", "))}: ${n === 1 ? "it doesn't" : "they don't"} start by ${n === 1 ? "itself" : "themselves"}.</div><button class="btn" data-startleft="${esc(server)}">Start ${n === 1 ? "it" : "them"}</button></div>`;
}
/** Restart now after a one-node update (ADR 0045, review 0.3.3 N M4): names what won't come back by itself first. */
async function confirmRestartNow(server) {
  const v = await signal(`api/restart-now?server=${encodeURIComponent(server)}`).catch((err) => ({ problem: err.message || "BossMox couldn't check the node just now. Try again." }));
  if (v.problem) return dialog(`<h3>Restart ${esc(server)} now?</h3><p class="loginerr">${esc(v.problem)}</p>${closeRow}`);
  const left = v.guests?.length
    ? `<p>These don't start by themselves, so they stay off after the restart: <b>${esc(v.guests.join(", "))}</b>. BossMox lists them on ${esc(server)}'s Overview with Start.</p>`
    : "<p>Every guest on it starts again by itself.</p>";
  dialog(`<h3>Restart ${esc(server)} now?</h3><p>Every guest on ${esc(server)} stops while it restarts, BossMox included. BossMox comes back by itself in about two minutes; reload this page then.</p>${left}
      <label class="field restartname"><span>Type reboot to restart</span><input id="rname" data-word="reboot" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-rebootgo="${esc(server)}" disabled>Restart ${esc(server)}</button></div>`);
  $("#rname").focus();
}
/** A node down on purpose (ADR 0045): what it is, since when, and by whom when this person may see that. */
function downLine(server) {
  const d = S.moves?.down?.[server];
  if (!d) return "";
  const who = d.by ? ` by ${esc(d.by)}` : "";
  const when = d.at ? `, ${esc(new Date(d.at).toLocaleString())}` : "";
  return d.why === "maintenance"
    ? `<div class="advice"><div><b>In maintenance${who}${when}</b>Proxmox's HA keeps its guests off this node. Runs on the other nodes go on without it while the cluster keeps its majority.</div></div>`
    : `<div class="advice"><div><b>Shut down on purpose${who}${when}</b>Runs on the other nodes go on without it while the cluster keeps its majority.</div></div>`;
}
/** Mark a node down for maintenance, or end it (ADR 0045). Confirmed with the node's name. */
function askMaintenance(server, on) {
  const word = server.toLowerCase();
  const how = on
    ? `Proxmox's HA maintenance mode moves the guests HA looks after off ${esc(server)} by itself, and keeps them off until maintenance ends. Guests HA doesn't look after have to be off it first: Empty this node moves them. Runs on the other nodes go on without it while the cluster keeps its majority. Only root@pam can do this, because Proxmox only takes it from a root console.`
    : `HA brings back the guests it moved off ${esc(server)} by itself. Guests that Empty this node moved come back with Move everything back.`;
  dialog(`<h3>${on ? `Put ${esc(server)} in maintenance?` : `End maintenance on ${esc(server)}?`}</h3><p>${how}</p>
    <label class="field restartname"><span>Type ${esc(word)} to confirm</span><input id="rname" data-word="${esc(word)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-maintgo="${on ? "on" : "off"}:${esc(server)}" disabled>${on ? "Start maintenance" : "End maintenance"}</button></div>`);
  $("#rname").focus();
}
async function openEmptyNode(server) {
  dialog(`<h3>Planning how to empty ${esc(server)}</h3><p>Reading what runs there and where it can go. This only reads.</p>`);
  let plan;
  try {
    plan = await signal(`api/run-plan?kind=restart&server=${encodeURIComponent(server)}`);
  } catch (err) {
    if (err.message === "signed out") return closeDialog();
    return dialog(`<h3>Couldn't plan it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  const vms = plan.nodes?.[0]?.vms ?? [];
  if (!vms.length) return dialog(`<h3>Nothing is running on ${esc(server)}</h3><p>There's nothing to move.</p>${closeRow}`);
  const blocked = vms.filter((v) => !v.canMove || (v.self && v.type === "lxc"));
  const row = (v) => {
    const words =
      v.self && v.type === "lxc"
        ? "BossMox itself, in a container: it can't move without stopping"
        : !v.canMove
          ? `Can't move: ${v.why}`
          : v.type === "lxc"
            ? `Restarts on ${v.to}: a container can't move while it runs`
            : `Moves to ${v.to}, keeps running`;
    // The note under the name, so the row's own words stay short enough for one line.
    return `<div class="snap"><div>${esc(v.name)}${v.self ? "<small>BossMox itself: it moves last</small>" : ""}</div><span class="state"><span class="dot ${blocked.includes(v) ? "warn" : v.type === "lxc" ? "busy" : "running"}"></span>${esc(words)}</span></div>`;
  };
  const list = `<div class="restartlist">${vms.map(row).join("")}</div>`;
  if (blocked.length)
    return dialog(`<h3>${esc(server)} can't be emptied as it is</h3><p>${blocked.length === 1 ? "One guest" : `${blocked.length} guests`} can't move. Nothing has been moved.</p>${list}${closeRow}`);
  dialog(`<h3>Empty ${esc(server)}?</h3>
    <p>BossMox moves each running guest to another node, one at a time, checking for room first and keeping ${keepFree()}% free. ${esc(server)} isn't restarted; use Move everything back when you're done with it.</p>
    ${list}
    <label class="field restartname"><span>Type ${esc(server)} to start</span><input id="rname" data-word="${esc(server.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" id="rgo" data-emptygo="${esc(server)}" disabled>Empty ${esc(server)}</button></div>`);
  $("#rname").focus();
}
function askMoveBack(server) {
  const m = movedGuests(server);
  if (!m) return;
  confirmAction(
    `Move ${m.guests.length} back to ${server}?`,
    `${awayWords(m)} will move back to ${server}, one at a time. BossMox checks that ${server} has room before each one.`,
    `Move back to ${server}`,
    async () => {
      try {
        followMoves(await startMoves("move-home", server), `Moving back to ${server}`);
      } catch (err) {
        dialog(`<h3>Nothing moved</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
      }
    },
  );
}
async function stopMoves(server) {
  const res = await post("api/action/move-stop", { server });
  if (!res.ok) throw new Error((await res.json()).error);
}

/*
 * Restart and Update all nodes (ADR 0027). The page asks what to do with each running VM, then the BossMox server
 * runs it. This page, or any other, only follows: closing it changes nothing.
 */
const PHASE_WORDS = {
  waiting: "Waiting its turn",
  checking: "Checking the cluster",
  emptying: "Moving and shutting down",
  installing: "Installing updates",
  restarting: "Restarting",
  shuttingdown: "Shutting down",
  // The steps under the node say which part (ADR 0044); this word only names the stage.
  upgrading: "Upgrading",
  starting: "Starting guests again",
  returning: "Bringing guests home",
  done: "Done",
  failed: "Stopped here",
};
/** Bytes the way Proxmox writes them, in binary units (ADR 0045, A4). */
function binSize(n) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let v = Number(n) || 0;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
/** A moving guest's meter: a bar from its percent, then each disk, memory sent and speed (ADR 0045, A4). */
function moveMeter(g) {
  if (g?.state !== "moving") return "";
  const p = g.progress ?? {};
  const bits = [];
  for (const d of p.disks ?? []) if (Number(d.total) > 0) bits.push(`${d.drive}: ${binSize(d.done)} of ${binSize(d.total)}`);
  if (Number.isFinite(p.sent)) bits.push(`memory: ${binSize(p.sent)} sent`);
  if (Number(p.speed) > 0) bits.push(`${binSize(p.speed)}/s`);
  const pct = Number.isFinite(g.percent) ? Math.max(0, Math.min(100, g.percent)) : null;
  const bar = pct === null ? "" : `<div class="meter" role="progressbar" aria-label="Moved" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>`;
  return bar || bits.length ? `${bar}${bits.length ? `<small>${esc(bits.join(" · "))}</small>` : ""}` : "";
}
/** The move job's entry for a guest of the run while it's the one moving. */
const runMoving = (id) => (S.moves?.job?.running ? S.moves.job.guests.find((x) => x.id === id && x.state === "moving") : null);
/** A guest's move percent from the move job, when it's the one moving (ADR 0044). */
function movingPercent(id) {
  const g = S.moves?.job?.running ? S.moves.job.guests.find((x) => x.id === id && x.state === "moving") : null;
  return Number.isFinite(g?.percent) ? `, ${g.percent}%` : "";
}
function vmWords(v, running = true) {
  return (
    {
      waiting: !running ? (v.choice === "shutdown" ? "Not shut down" : "Not moved") : v.choice === "shutdown" ? "Will shut down" : "Will move",
      moving: `Moving${movingPercent(v.id)}`,
      moved: `On ${v.on ?? "another node"}`,
      stopping: "Shutting down",
      off: S.run?.kind === "shutdown" ? "Off" : "Off for the restart",
      starting: "Starting",
      started: "Running again",
      home: "Back home",
      stayed: `Stayed on ${v.on ?? "another node"}`,
      failed: v.note ? `Problem: ${v.note}` : "Problem",
    }[v.state] ?? v.state
  );
}
const vmDot = (v) => (["home", "started", "moved"].includes(v.state) ? "running" : ["failed", "stayed"].includes(v.state) ? "warn" : v.state === "waiting" || v.state === "off" ? "" : "busy");

/** Opens the start window: what will happen to each running VM, with a choice for each. */
async function openRunStart(kind, server = "", only = "", keep = undefined) {
  S.taskRunning = true;
  try {
    if (kind === "update") {
      const names = only ? [only] : onlineNodes();
      dialog(`<h3>Checking ${only ? esc(only) : "every node"} for updates</h3><p>This looks for new updates. It doesn't install anything.</p>`);
      await Promise.all(
        names.map(async (n) => {
          const res = await post("api/action/check-updates", { server: n });
          const body = await res.json();
          if (!res.ok) throw new Error(body.error);
          // A failed check leaves that node's list stale. The plan reads Proxmox's task list and leaves it out, named (#55, #73).
          await followTask(n, body.task);
        }),
      );
    } else if (kind === "upgrade") dialog(`<h3>Planning the upgrade</h3><p>Reading each node's version and what runs on it.</p>`);
    else dialog(`<h3>Planning the ${kind === "shutdown" ? "shutdown" : "restart"} of ${esc(server)}</h3><p>Reading what runs there and where it can go.</p>`);
    const [plan, reboot] = await Promise.all([
      signal(
        `api/run-plan?kind=${kind}${kind === "restart" || kind === "shutdown" ? `&server=${encodeURIComponent(server)}` : ""}${only ? `&only=${encodeURIComponent(only)}` : ""}${keep !== undefined ? `&keep=${keep}` : ""}`,
      ),
      kind === "restart" || kind === "shutdown" ? signal(`api/reboot-plan?server=${encodeURIComponent(server)}`).catch(() => null) : null,
    ]);
    S.taskRunning = false;
    drawRunStart(kind, server, plan, reboot, only, keep);
  } catch (err) {
    S.taskRunning = false;
    if (err.message === "signed out") return closeDialog();
    dialog(`<h3>Couldn't prepare it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}
function drawRunStart(kind, server, plan, reboot, only = "", keep = undefined) {
  S.runStart = { kind, server, plan, reboot, only, keep };
  const again = `run:${kind}:${server}:${only}`;
  const busy = reboot?.busy?.length ? [`Wait for this to finish first: ${reboot.busy.join(", ")}.`] : [];
  const blocked = [...plan.blocked, ...busy];
  if (blocked.length)
    return dialog(
      `<h3>Not ready</h3>${blocked.map((b) => `<p class="loginerr">${esc(b)}</p>`).join("")}${kind === "update" && only ? `<p class="meta">Proxmox's updater window still works for ${esc(only)}: it installs only, without moving guests or restarting.</p>` : ""}<div class="row-end"><button class="btn" data-dlg="cancel">Close</button>${kind === "update" && only ? `<button class="btn" data-updaterwin="${esc(only)}">Proxmox's updater window</button>` : ""}<button class="btn" data-runagain="${esc(again)}">Check again</button></div>`,
    );
  const skipped = (plan.notChecked ?? [])
    .map(
      (n) =>
        `<p class="loginerr">Left out: ${esc(n.name)}. Its check for updates failed (${esc(n.why)}), so BossMox doesn't know what it needs. If its update channel needs a subscription it doesn't have, Health check can switch it to the free one.</p>`,
    )
    .join("");
  if (!plan.nodes.length && kind === "upgrade") return dialog(`<h3>Every node is on the new version</h3><p>Nothing is left to upgrade.</p>${closeRow}`);
  if (!plan.nodes.length && only) return dialog(`<h3>Nothing to install on ${esc(only)}</h3><p>It's up to date.</p>${closeRow}`);
  if (!plan.nodes.length)
    return dialog(skipped ? `<h3>Nothing to install on the nodes that were checked</h3>${skipped}${closeRow}` : `<h3>Every node is up to date</h3><p>Nothing is waiting to install.</p>${closeRow}`);
  const to = plan.nodes[0]?.upgrade?.to;
  const restarts = plan.nodes.filter((n) => n.restart);
  const pick = (v) => {
    if (v.self) return `<span class="state">BossMox itself: moves${v.to ? ` to ${esc(v.to)}` : ""}</span>`;
    const opts = [
      v.canMove ? `<option value="move" ${v.choice === "move" ? "selected" : ""}>Move${v.to ? ` to ${esc(v.to)}` : ""}</option>` : "",
      v.discSlots.length ? `<option value="eject">Eject its disc, then move</option>` : "",
      `<option value="shutdown" ${v.choice === "shutdown" ? "selected" : ""}>${kind === "shutdown" ? "Shut down, stays off with the node" : "Shut down, start again after"}</option>`,
    ].join("");
    return `<select data-vmchoice="${v.id}" aria-label="What to do with ${esc(v.name)}">${opts}</select>`;
  };
  const row = (v) => `<div class="snap"><div>${esc(v.name)}${!v.canMove && !v.self ? `<small>${esc(v.why)}</small>` : ""}</div>${pick(v)}</div>`;
  const nodeBlock = (n) =>
    `<div class="restartlist"><div class="snap"><div><b>${esc(n.name)}</b>${kind === "update" ? `<small>${n.updates} ${n.updates === 1 ? "update" : "updates"}${n.version ? `, version ${esc(n.version)}` : ""}</small>` : kind === "upgrade" ? `<small>${n.upgrade?.finishing ? `Packages on Proxmox VE ${esc(n.version ?? "")} already, not restarted yet: BossMox finishes it` : `Proxmox VE ${esc(n.version ?? "")} to ${esc(String(n.upgrade?.to ?? ""))}`}</small>` : ""}</div><span class="state">${kind === "shutdown" ? (n.vms.length ? "Shuts down" : "Shuts down, nothing running") : kind === "upgrade" ? (n.vms.length ? "Upgrades and restarts" : "Upgrades and restarts, nothing running") : n.restartLater ? "Installs, then you restart it" : n.restart ? (n.vms.length ? "Restarts" : "Restarts, nothing running") : "No restart needed"}</span></div>${n.restartLater ? `<p class="meta">BossMox runs on ${esc(n.name)}, the only node, so nothing can move off it. BossMox installs the updates and leaves its guests running. It then offers Restart now as a separate step, when it suits you: everything on the node stops while it restarts, BossMox included, for about two minutes.</p>` : ""}${n.vms.map(row).join("")}</div>`;
  const how =
    kind === "upgrade"
      ? `${plan.nodes.length === 1 ? `BossMox upgrades ${esc(plan.nodes[0].name)} on its own.` : "BossMox upgrades one node at a time, in this order."} For each node it moves or shuts down each running VM and container as chosen below, switches the node's update sources, runs Proxmox's checker, installs Proxmox VE ${esc(String(to ?? ""))}, checks again, pins the port names and restarts it. Once it's back on the new version, it starts what it shut down and brings the rest home. Guests never move from a node on the new version to one on the old. Each node takes 10 to 30 minutes. Stop lets the node under way finish its upgrade and start what it shut down, then ends the run. Guests it moved stay where they are: Move everything back on a node's Overview brings them home. It runs on the BossMox server: you can close this window, and follow it from any browser.`
      : kind === "update" && only
        ? `BossMox updates ${esc(only)} on its own. If it needs a restart, BossMox first moves or shuts down each running VM and container as chosen below, then installs, restarts, starts what it shut down and brings the rest home. Config files you've changed keep your version. It runs on the BossMox server: you can close this window, and follow it from any browser.`
        : kind === "update"
          ? "BossMox updates one node at a time, in this order. For a node that restarts, it moves or shuts down each running VM and container as chosen below, installs, restarts, starts what it shut down and brings the rest home. Config files you've changed keep your version. It runs on the BossMox server: you can close this window, and follow it from any browser."
          : kind === "shutdown"
            ? `BossMox moves or shuts down each running VM and container as chosen below, then shuts ${esc(server)} down and waits until the cluster lists it as off. It stays off: nothing comes back by itself. What was shut down stays off with it, and what moved stays where it went until you choose Move everything back on its Overview, once it's on again. It runs on the BossMox server: you can close this window, and follow it from any browser.`
            : "BossMox moves or shuts down each running VM and container as chosen below, restarts the node, then starts what it shut down and brings the rest home. It runs on the BossMox server: you can close this window, and follow it from any browser.";
  // One node is confirmed with its name, like every other action on one object (ADR 0044).
  const word = only ? only.toLowerCase() : kind === "shutdown" ? server.toLowerCase() : kind === "restart" ? "reboot" : "confirm";
  dialog(`<h3>${kind === "upgrade" ? `Upgrade ${plan.nodes.length === 1 ? esc(plan.nodes[0].name) : `${plan.nodes.length} nodes`} to Proxmox VE ${esc(String(to ?? ""))}?` : kind === "update" ? `Update ${plan.nodes.length === 1 ? esc(plan.nodes[0].name) : `${skipped ? "" : "all "}${plan.nodes.length} nodes`}?` : kind === "shutdown" ? `Shut down ${esc(server)}?` : `Restart ${esc(server)}?`}</h3>
    <p>${how}</p>${skipped}
    ${restarts.some((n) => n.vms.length) ? `<p class="meta">${plan.moveBatch > 1 ? `Moves run up to ${plan.moveBatch} at a time.` : plan.moveShared ? "Moves run one at a time: they share the cluster heartbeat's only network. Health check says how to give them their own." : "Moves run one at a time."}</p>` : ""}
    ${plan.nodes.map(nodeBlock).join("")}
    ${restarts.some((n) => n.vms.length) ? keepFreeField(again, keep ?? keepFree()) : ""}
    ${kind !== "restart" && kind !== "shutdown" && !plan.keepsMajority && restarts.length ? `<div class="advice" style="margin-top:12px"><div><b>This cluster has only ${plan.votes} votes</b>Everything keeps running, but nothing can be started, stopped or changed while a node restarts.</div></div>` : ""}
    ${(kind === "restart" || kind === "shutdown") && reboot?.backupStorages?.length && restarts[0]?.vms.length ? `<div class="restartbackup"><select id="rstore" aria-label="Backup storage" data-bkwarn="${esc(server)}">${reboot.backupStorages.map((s) => poolOption(server, s)).join("")}</select><button class="btn" data-backup="${esc(server)}">Back up first</button></div>${backupWarnLine(server, reboot.backupStorages[0].name)}` : ""}
    ${
      plan.needsRoot
        ? `<div class="advice"><div><b>Installing needs root@pam</b>Proxmox gives every other account a login prompt on the node's console, so BossMox can't install with your sign-in. Type root@pam's password to use it for this run only: BossMox trades it for a root sign-in at once and keeps that in memory until the run ends. The password itself isn't kept or saved.${only ? ` Or use Proxmox's updater window instead: it installs only, without moving guests or restarting.` : ""}<label class="field"><span>root@pam's password</span><input id="rootpw" type="password" autocomplete="new-password"></label><p class="loginerr" id="rootpwerr" hidden>Type root@pam's password first${only ? ", or use Proxmox's updater window" : ""}.</p></div>${only ? `<button class="btn" data-updaterwin="${esc(only)}">Proxmox's updater window</button>` : ""}</div>`
        : ""
    }
    <label class="field restartname"><span>Type ${esc(only || word)} to start</span><input id="rname" data-word="${esc(word)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-runstart="1" disabled>${kind === "upgrade" ? "Start upgrading" : kind === "update" ? "Start updating" : kind === "shutdown" ? `Shut down ${esc(server)}` : `Restart ${esc(server)}`}</button></div>`);
  S.restart = { server, guests: restarts.flatMap((n) => n.vms) };
  $("#rname").focus();
}
async function startRun() {
  const { kind, server, only, keep } = S.runStart ?? {};
  if (!kind) return;
  const choices = Object.fromEntries([...document.querySelectorAll("[data-vmchoice]")].map((s) => [s.dataset.vmchoice, s.value]));
  const confirm = $("#rname").value;
  // Root's password for this run (ADR 0045, R13): read once, sent once, never kept in the page's state.
  const rootField = $("#rootpw");
  const rootPassword = rootField ? rootField.value : "";
  if (rootField && !rootPassword) {
    $("#rootpwerr").hidden = false;
    return rootField.focus();
  }
  if (rootField) rootField.value = "";
  dialog(`<h3>Starting</h3><p>${Object.values(choices).includes("eject") ? "Taking the chosen discs out, then checking" : "Checking"} the plan once more.</p>`);
  try {
    const res = await post("api/action/run-start", {
      server: kind === "restart" || kind === "shutdown" ? server : onlineNodes()[0],
      kind,
      choices,
      confirm,
      ...(only ? { only } : {}),
      ...(keep !== undefined && keep !== keepFree() ? { keepFreePct: keep } : {}),
      ...(rootPassword ? { rootPassword } : {}),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    openRun();
  } catch (err) {
    dialog(
      `<h3>It didn't start</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn" data-runagain="run:${esc(kind)}:${esc(server)}:${esc(only ?? "")}">Check again</button></div>`,
    );
  }
}
/** Follows the run in a window until it's closed. The run itself doesn't care whether anyone is watching. */
async function openRun() {
  S.runView = (S.runView ?? 0) + 1;
  const me = S.runView;
  // Once per window: the cluster's own move speed limit, if this account may read it (ADR 0045, A8).
  S.moveLimit = await signal("api/move-limit")
    .then((r) => r.mb ?? null)
    .catch(() => null);
  for (;;) {
    try {
      S.run = (await signal("api/run")).run;
      // An upgrade run's node under way: its steps and package count come from the upgrade's own view (ADR 0044).
      S.upgradeLive = S.run?.kind === "upgrade" && S.run.running ? await signal("api/upgrade").catch(() => null) : null;
      // A guest moving in the run: its percent is on the move job.
      if (S.run?.running && S.run.nodes.some((n) => n.vms.some((v) => v.state === "moving"))) await loadMoves().catch(() => null);
    } catch (err) {
      if (err.message === "signed out") return;
    }
    if (me !== S.runView) return;
    drawRun(S.run);
    renderHealth();
    if (!S.run?.running) {
      await refresh();
      await loadMoves().catch(() => {});
      // Drawn again with the move record, so what's still away shows (ADR 0045, A7).
      if (me === S.runView && S.run) drawRun(S.run);
      return;
    }
    await wait(3000);
  }
}
/**
 * The steps of one node's upgrade with check marks (ADR 0044: "step X of X with check marks"), and while the packages
 * install, how many are set up and how long since the node last reported. Numbers only, from the server.
 */
const UP_STEPS = [
  ["checking", "Proxmox's checker"],
  ["upgrading", "Installing the new version"],
  ["rechecking", "Checking the new packages"],
  ["pinning", "Pinning the port names"],
  ["restarting", "Restarting"],
  ["verifying", "Checking it came back on the new version"],
];
function upSteps(job) {
  if (!job) return "";
  const steps = job.finishing ? UP_STEPS.slice(2) : UP_STEPS;
  const at = job.phase === "done" ? steps.length : steps.findIndex(([k]) => k === job.phase);
  const failed = job.phase === "failed";
  const p = job.progress;
  const quiet = p ? Math.max(0, Math.round(p.quietSeconds + (Date.now() - p.at) / 1000)) : 0;
  const packages =
    p && job.phase === "upgrading"
      ? `<small>${Number(p.total) ? `${Math.min(Number(p.done), Number(p.total))} of about ${Number(p.total)} packages set up` : "Downloading and unpacking"}. Last activity ${quiet < 90 ? `${quiet} ${quiet === 1 ? "second" : "seconds"}` : `${Math.round(quiet / 60)} minutes`} ago.</small>`
      : "";
  const row = ([, words], i) => {
    const state = failed ? "" : i < at ? "done" : i === at ? "now" : "";
    const mark = state === "done" ? "✓" : state === "now" ? "•" : "";
    return `<li class="upstep ${state}"><span class="upmark" aria-hidden="true">${mark}</span>${esc(words)}${state === "now" ? `<span class="visually-hidden"> (now)</span>${packages}` : ""}</li>`;
  };
  const counter = !failed && at >= 0 && at < steps.length ? `<small>Step ${at + 1} of ${steps.length}</small>` : "";
  return `${counter}<ol class="upsteps">${steps.map(row).join("")}</ol>`;
}
/** What Stop will do from where the run is now (design review M9): built from the step, not one fixed sentence. */
function stopWords(run) {
  const n = run.nodes[run.current];
  if (!n) return "Stop was pressed. Nothing new starts.";
  const step = (PHASE_WORDS[n.phase] ?? n.phase).toLowerCase();
  if (n.phase === "waiting" || n.phase === "checking") return `Stop was pressed: the run stops before ${n.name} is touched.`;
  if (n.phase === "upgrading") return `Stop was pressed: ${n.name} finishes its upgrade, restart included, then the run stops. Nothing else starts.`;
  return `Stop was pressed: ${n.name} finishes ${step}, then the run stops. Guests that were moved stay where they are; Move everything back brings them home.`;
}
function drawRun(run) {
  if (!run) return dialog(`<h3>Nothing is running</h3>${closeRow}`);
  const to = run.nodes[0]?.upgrade?.to;
  const what =
    run.kind === "upgrade"
      ? `Upgrading ${run.nodes.length === 1 ? run.nodes[0].name : `${run.nodes.length} nodes`} to Proxmox VE ${to ?? ""}`
      : run.kind === "update"
        ? run.nodes.length === 1
          ? `Updating ${run.nodes[0].name}`
          : `Updating ${run.nodes.length} nodes`
        : run.kind === "shutdown"
          ? `Shutting down ${run.nodes[0]?.name ?? ""}`
          : `Restarting ${run.nodes[0]?.name ?? ""}`;
  const title = run.running
    ? what
    : run.error
      ? `${what}: stopped`
      : run.kind === "upgrade"
        ? `Upgraded to Proxmox VE ${to ?? ""}`
        : run.kind === "update"
          ? "Updated"
          : run.kind === "shutdown"
            ? `${run.nodes[0]?.name ?? ""} is off`
            : `${run.nodes[0]?.name ?? ""} restarted`;
  const kept = run.nodes.flatMap((n) => n.keptConfig.map((f) => `${n.name}: ${f}`));
  const stayed = run.nodes.flatMap((n) => n.vms.filter((v) => v.state === "stayed"));
  // A node a Stop left partway reads as stopped, not as the step it was in.
  const halted = (n, i) => !run.running && i === run.current && !["done", "failed", "waiting"].includes(n.phase);
  const nodeBlock = (
    n,
    i,
  ) => `<div class="restartlist"><div class="snap"><div><b>${esc(n.name)}</b>${n.upgrade?.version && n.upgrade?.kernel ? `<small>Now on Proxmox VE ${esc(n.upgrade.version)}, kernel ${esc(n.upgrade.kernel)}</small>` : ""}${n.note ? `<small>${esc(n.note)}</small>` : ""}</div><span class="state"><span class="dot ${n.phase === "done" ? "running" : n.phase === "failed" || halted(n, i) ? "warn" : i === run.current && run.running ? "busy" : ""}"></span>${esc(halted(n, i) ? `Stopped after ${(PHASE_WORDS[n.phase] ?? n.phase).toLowerCase()}` : (PHASE_WORDS[n.phase] ?? n.phase))}</span></div>
    ${run.kind === "upgrade" && run.running && i === run.current && n.phase === "upgrading" ? `<div class="snap"><div>${upSteps(S.upgradeLive?.upgrades?.[n.name])}</div></div>` : ""}
    ${!run.running && n.restartLater && n.phase === "done" && !n.restartAsked ? `<div class="row-end"><button class="btn danger" data-rebootnow="${esc(n.name)}">Restart ${esc(n.name)} now</button></div>` : ""}
    ${n.restart ? n.vms.map((v) => `<div class="snap"><div>${esc(v.name)}${v.note && !["failed", "stayed"].includes(v.state) ? `<small>${esc(v.note)}</small>` : ""}${v.state === "moving" ? moveMeter(runMoving(v.id)) : ""}</div><span class="state"><span class="dot ${vmDot(v)}"></span>${esc(vmWords(v, run.running))}</span></div>`).join("") : ""}</div>`;
  dialog(`<h3>${esc(title)}</h3>
    ${run.error ? `<p class="loginerr">${esc(run.error)}</p>` : run.running ? `<p>Started by ${esc(run.by)}. It runs on the BossMox server, so this window can be closed; open it again from the desktop.</p>` : `<p>Everything that was planned is done.</p>`}
    ${run.running && run.stop ? `<p class="okline" role="status">${esc(stopWords(run))}</p>` : ""}
    ${run.running && S.moveLimit ? `<div class="advice"><div>Moves are limited to ${esc(String(S.moveLimit))} MB/s in this cluster's settings, so each one takes longer.</div><button class="btn" data-runsettings="1">Change it</button></div>` : ""}
    ${run.running && run.nodes.length > 1 ? `<p class="meta">${run.current < 0 ? "A node you can't see is being worked on." : `Node ${Math.min(run.current + 1, run.nodes.length)} of ${run.nodes.length}.`} ${run.nodes.filter((n) => n.phase === "done").length} done.</p>` : ""}
    ${run.nodes.map(nodeBlock).join("")}
    ${stayed.map((v) => `<p class="meta">${esc(v.name)} stays on ${esc(v.on ?? "another node")}, running: ${esc((v.note ?? "its home had no room").replace(/\.$/, ""))}.</p>`).join("")}
    ${stayed.length ? `<p class="meta">Move everything back on a node's Overview tries again later.</p>` : ""}
    ${!run.running ? stillAwayBlocks() : ""}
    ${kept.length ? `<p class="meta">Config files you'd changed kept your version. The new one from the update sits beside each as .dpkg-dist: ${esc(kept.join(", "))}.</p>` : ""}
    <div class="row-end">${run.running && !run.stop ? `<button class="btn" data-runstop="1">Stop after this step</button>` : run.running ? `<button class="btn" disabled>Stopping after this step</button>` : ""}${!run.running && run.kind !== "restart" && run.kind !== "shutdown" && run.nodes.some((n) => n.phase === "waiting") ? `<button class="btn primary" data-runagain="run:${esc(run.kind)}::${esc(run.only ?? (run.kind === "upgrade" && run.nodes.length === 1 ? run.nodes[0].name : ""))}:${run.keepFreePct ?? ""}">Start again with the nodes not done</button>` : ""}<button class="btn" data-runclose="1">Close</button></div>`);
}
/**
 * After a run: every guest BossMox still has recorded as away, by home node, with Move everything back (ADR 0045, A7).
 * From the move record the server already cut to what this viewer may see.
 */
function stillAwayBlocks() {
  return Object.entries(S.moves?.away ?? {})
    .filter(([, a]) => a?.guests?.length)
    .map(([home, a]) => `<div class="advice"><div><b>Still away from ${esc(home)}</b>${esc(awayWords(a))}</div><button class="btn" data-moveback="${esc(home)}">Move everything back</button></div>`)
    .join("");
}
/** A line on the desktop while a run is going, for any browser. */
function runLine() {
  const r = S.run;
  if (!r?.running) return "";
  const n = r.nodes[r.current];
  return `<div class="look-items"><div class="look-row"><button class="look-item" data-runopen="1"><span class="dot busy"></span><span>${esc(r.kind === "upgrade" ? "Upgrading Proxmox VE" : r.kind === "update" ? "Updating nodes" : r.kind === "shutdown" ? "Shutting down a node" : "Restarting a node")}${n ? `: ${esc(n.name)}, ${esc((PHASE_WORDS[n.phase] ?? n.phase).toLowerCase())}` : ""}</span></button></div></div>`;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const closeRow = `<div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`;
async function followTask(server, task) {
  for (;;) {
    await wait(1000);
    const view = await signal(`api/task?server=${encodeURIComponent(server)}&task=${encodeURIComponent(task)}`);
    if (view.finished) return view;
  }
}

/* Network, read only for now: a wrong change here can cut off the server, so editing needs its own design. */
function drawNetwork(n) {
  const fact = (label, value) => (value ? `<dt>${label}</dt><dd>${esc(value)}</dd>` : "");
  const card = (
    i,
  ) => `<article class="netcard"><header><span class="dot ${i.active ? "running" : ""}"></span><b>${esc(i.name)}</b><small>${esc(i.kind)}${i.active ? "" : ", not connected"}</small></header>
    ${i.note ? `<p class="meta">${esc(i.note)}</p>` : ""}
    <dl class="plain">${fact("Address", i.address)}${fact("Gateway", i.gateway)}${fact("Uses", i.ports.join(", "))}${fact("Part of", i.partOf)}${i.kind === "Virtual switch" ? `<dt>Guests</dt><dd>${esc(i.guests.join(", ") || "None")}</dd>` : ""}</dl></article>`;
  $("#netdetail").innerHTML =
    `<div class="head"><div><h2>${esc(n.server)}</h2><div class="state">${n.dnsServers.length ? `Looks up names with ${esc(n.dnsServers.join(", "))}` : "No name server set"}${n.searchDomain ? `, in ${esc(n.searchDomain)}` : ""}</div></div></div>
    ${n.interfaces.map(card).join("") || `<p class="empty">This node didn't report any network connections.</p>`}
    <p class="meta">BossMox shows the network but can't change it yet. A wrong change here can cut off the node, so that's coming with a safety net.</p>`;
}
async function loadNetwork() {
  const list = $("#netlist");
  if (!list) return;
  const nodes = S.data?.nodes ?? [];
  S.netServer ??= nodes.find((n) => n.online)?.name;
  list.innerHTML = nodes
    .map(
      (n) =>
        `<button class="row ${n.name === S.netServer ? "on" : ""}" data-netserver="${esc(n.name)}"><span class="dot ${n.online ? "running" : "warn"}"></span><b>${esc(n.name)}</b><small>${n.online ? "Online" : "Offline"}</small></button>`,
    )
    .join("");
  const box = $("#netdetail");
  const asked = S.netServer;
  if (!asked) {
    box.innerHTML = `<p class="empty">Waiting for a node to come online.</p>`;
    return;
  }
  if (S.nets[asked]) drawNetwork(S.nets[asked]);
  const run = S.loadRun;
  try {
    const n = await signal(`api/network?server=${encodeURIComponent(asked)}`);
    if (run !== S.loadRun || asked !== S.netServer || !$("#netdetail")) return;
    const changed = JSON.stringify(n) !== JSON.stringify(S.nets[asked]);
    S.nets[asked] = n;
    if (changed) drawNetwork(n);
  } catch (err) {
    if (err.message !== "signed out" && $("#netdetail")) $("#netdetail").innerHTML = `<p class="empty">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>`;
  }
}

/** Redrawn only when it changes, so an opened explanation doesn't snap shut on the next address check. */
function drawAgentHelp(v) {
  const box = $("#vmagent");
  const html = agentHelp(v);
  if (box && box.dataset.drawn !== html) {
    box.innerHTML = html;
    box.dataset.drawn = html;
  }
}
function agentHelp(v) {
  const a = S.addresses?.[v.id];
  if (!a || a.known) return "";
  return `<details class="agentmore"><summary>How to set that up</summary><small>The guest agent is a small program inside the VM that tells Proxmox its address and lets it shut down cleanly. To install it: on Debian or Ubuntu, <code>apt install qemu-guest-agent</code>; on Windows, the guest tools on the virtio-win disc. ${v.agent ? "Its setting is already on here, so once it's installed it should show up within a minute." : `Its setting is off here too. Turning it on takes effect after ${esc(v.name)} is shut down and started again.`}</small>${v.agent ? "" : `<button class="linkbtn" data-agenton="${v.id}">Turn on the guest agent setting</button>`}</details>`;
}
function snapshotAdvice(v) {
  const fix = S.snapFix?.[v.id] ?? [];
  if (!fix.length) return `<div class="advice"><div><b>Snapshots aren't available for ${esc(v.name)}</b>The storage holding its disk can't take them. Backups still work.</div></div>`;
  return `<div class="advice"><div><b>Snapshots aren't available for ${esc(v.name)} yet</b>Its disks are kept in a format that can't be snapshotted. BossMox can convert them where they are, which takes about a minute for every few GB. ${v.running ? "Shut it down first." : ""}</div><button class="btn" data-snapfix="${v.id}" ${v.running ? "disabled" : ""}>Make snapshots work</button></div>`;
}
/* A guest's address, asked for only while its Overview is showing */
function addressWords(v) {
  const a = S.addresses?.[v.id];
  if (!a) return "Checking";
  if (a.list.length) return a.list.join(", ");
  if (v.type === "qemu" && !a.known) return "Unknown until the guest agent is running inside it";
  return "None yet";
}
async function loadAddress(v) {
  const got = S.addresses?.[v.id];
  if (got && Date.now() - got.at < 20000) return;
  S.addresses = { ...S.addresses, [v.id]: { list: got?.list ?? [], known: got?.known ?? true, at: Date.now() } };
  if (v.type === "qemu" && !v.agent) {
    S.addresses[v.id].known = false;
    if (S.sel === v.id && $("#vmaddr")) $("#vmaddr").textContent = addressWords(v);
    if (S.sel === v.id) drawAgentHelp(v);
    return;
  }
  try {
    const r = await signal(`api/guest-addresses?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}`);
    S.addresses[v.id] = { list: r.addresses, known: r.known, at: Date.now() };
    if (S.sel === v.id && $("#vmaddr")) $("#vmaddr").textContent = addressWords(v);
    if (S.sel === v.id) drawAgentHelp(v);
  } catch {
    /* the next look asks again */
  }
}

/* Hardware */
const planFor = (v) => signal(`api/create-plan?server=${encodeURIComponent(v.node)}&kind=${v.type}`);
const after = () => refresh().then(renderDetail);
/** Where a storage is and what it can't do, in a few words, from the storage map. Empty until the map has loaded. */
function poolWords(node, id) {
  const m = S.storeMaps?.[node];
  if (!m) return "";
  for (const g of m.groups) {
    const p = g.pools.find((x) => x.id === id);
    if (p)
      return `${g.disks.some((d) => d.system) ? "on the system disk" : `on ${g.disks.map((d) => (d.model ? `${d.model} (${d.path})` : d.path)).join(" + ")}`}${p.snapshots.startsWith("Snapshots don't") ? ", no snapshots" : ""}`;
  }
  const n = m.network.find((x) => x.id === id);
  return n ? `${n.title.toLowerCase()}${n.details ? ` at ${n.details}` : ""}` : "";
}
const poolOption = (node, s, selected = false) => {
  const words = poolWords(node, s.name ?? s);
  const free = s.freeGb === undefined ? "" : `, ${s.freeGb} GB free`;
  return `<option value="${esc(s.name ?? s)}" ${selected ? "selected" : ""}>${esc(s.name ?? s)}${words ? `, ${esc(words)}` : ""}${free}</option>`;
};
const storageOptions = (plan, node = plan.server ?? S.storeNode) => plan.storages.map((s) => poolOption(node, s)).join("");
/** A backup on the same computer as the guests goes down with it. Said under every place a backup is saved. */
function backupWarning(node, id) {
  const m = S.storeMaps?.[node];
  if (!m || m.network.some((p) => p.id === id)) return "";
  const g = m.groups.find((x) => x.pools.some((p) => p.id === id));
  if (!g) return "";
  return g.disks.some((d) => d.system)
    ? "This is the system disk, the same drive Proxmox runs from. If that drive fails, these backups go with it. A NAS, or at least another drive, is much safer."
    : "This drive is in the same computer as the guests. If the computer fails or is stolen, the backups go with it. A NAS is safer.";
}
const backupWarnLine = (node, id) => `<p class="meta warnline" data-bkwarnfor="${esc(node)}">${esc(backupWarning(node, id))}</p>`;
/** A network as a person sees it: the node's own network, a port it's plugged into, or guests only. */
function bridgeWords(node, name) {
  const i = S.nets?.[node]?.interfaces?.find((x) => x.name === name);
  if (!i) return name;
  if (i.gateway) return `${name}, the network the node itself is on`;
  if (i.ports?.length) return `${name}, connected to ${i.ports.join(" and ")}`;
  return `${name}, guests only: no network port, so they can only reach each other`;
}
const bridgeOptions = (node, list) => list.map((b) => `<option value="${esc(b)}">${esc(bridgeWords(node, b))}</option>`).join("");
const formError = (text) => {
  const e = $("#formerr");
  e.textContent = text;
  e.hidden = false;
};
function askGrow(slot) {
  const v = selected();
  S.editDisk = slot;
  dialog(`<h3>Grow this disk</h3><p>It's ${v.disks.find((d) => d.slot === slot)?.sizeGb} GB now. A disk can only grow, and the system inside ${esc(v.name)} may need telling about the new space.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>GB to add</span><input id="growby" type="number" min="1" value="8"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-growgo="1">Grow disk</button></div>`);
  $("#growby").focus();
}
function growDisk() {
  const v = selected();
  const addGb = Number($("#growby").value);
  if (!Number.isInteger(addGb) || addGb < 1) return formError("Enter a whole number of GB.");
  runAction("disk-grow", v.node, `Growing a disk on ${v.name}`, { ...guestBody(v), disk: S.editDisk, addGb }, after);
}
async function askAddDisk() {
  const v = selected();
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  dialog(`<h3>Add a disk to ${esc(v.name)}</h3><p class="loginerr" id="formerr" hidden></p>
    <div class="createrow"><label class="field"><span>Size in GB</span><input id="disksize" type="number" min="1" value="32"></label></div>
    <label class="field"><span>Keep it on</span><select id="diskstore">${storageOptions(plan, v.node)}</select></label>
    ${v.type === "lxc" ? `<label class="field"><span>Where it appears</span><input id="diskmount" placeholder="/data" autocomplete="off" autocapitalize="none" spellcheck="false"></label>` : ""}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-diskaddgo="1">Add disk</button></div>`);
}
function addDisk() {
  const v = selected();
  const sizeGb = Number($("#disksize").value);
  if (!Number.isInteger(sizeGb) || sizeGb < 1) return formError("Enter a whole number of GB.");
  if (v.type === "lxc" && !$("#diskmount").value.trim()) return formError("Enter where it should appear, such as /data.");
  runAction("disk-add", v.node, `Adding a disk to ${v.name}`, { ...guestBody(v), sizeGb, storage: $("#diskstore").value, mount: $("#diskmount")?.value.trim() ?? "" }, after);
}
function askRemoveDisk(slot) {
  const v = selected();
  const d = v.disks.find((x) => x.slot === slot);
  dialog(`<h3>Erase this disk?</h3><p>The ${d?.sizeGb} GB disk ${esc(slot)} on ${esc(v.name)} and everything on it is erased for good.</p>
    <label class="field restartname"><span>Type erase to confirm</span><input id="rname" data-word="erase" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-diskremovego="${esc(slot)}" disabled>Erase disk</button></div>`);
  $("#rname").focus();
}
function removeDisk(slot) {
  const v = selected();
  runAction("disk-remove", v.node, `Erasing a disk on ${v.name}`, { ...guestBody(v), disk: slot, confirm: "erase" }, after);
}
async function askAddNic() {
  const v = selected();
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  dialog(`<h3>Add a network card to ${esc(v.name)}</h3><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Network</span><select id="nicbridge">${bridgeOptions(v.node, plan.bridges)}</select></label>
    <label class="field"><span>VLAN, if it needs one</span><input id="nicvlan" inputmode="numeric" autocomplete="off"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-nicaddgo="1">Add card</button></div>`);
}
function addNic() {
  const v = selected();
  runAction("nic-add", v.node, `Adding a network card to ${v.name}`, { ...guestBody(v), bridge: $("#nicbridge").value, vlan: $("#nicvlan").value.trim() }, after);
}
/* A container's address (ADR 0024). A VM's address is set inside the VM, so only containers get this. */
const addrWords = (n) => (n.ip === "dhcp" ? "automatic address" : n.ip ? `${n.ip}${n.gw ? ` via ${n.gw}` : ""}` : "no IPv4 address");
function askAddress(slot) {
  const v = selected();
  const n = v.nics.find((x) => x.slot === slot);
  if (!n) return;
  const fixed = n.ip && n.ip !== "dhcp";
  dialog(`<h3>Change ${esc(v.name)}'s address</h3>
    <p>On ${esc(n.bridge)}${n.vlan ? `, VLAN ${esc(n.vlan)}` : ""}. Now: ${esc(addrWords(n))}.</p><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Address</span><select id="addrmode"><option value="fixed" ${fixed ? "selected" : ""}>Fixed: stays the same</option><option value="dhcp" ${fixed ? "" : "selected"}>Automatic: from your router</option></select></label>
    <div id="addrfixed" ${fixed ? "" : "hidden"}><div class="createrow">
      <label class="field"><span>Address and network size</span><input id="addrip" placeholder="192.168.1.30/24" value="${fixed ? esc(n.ip) : ""}" autocomplete="off" spellcheck="false"></label>
      <label class="field"><span>Gateway (your router)</span><input id="addrgw" placeholder="192.168.1.1" value="${esc(n.gw ?? "")}" autocomplete="off" spellcheck="false"></label></div>
      <p class="meta">Make sure nothing else on the network uses that address.</p></div>
    ${v.running ? `<p class="meta">${esc(v.name)} is running, so the change happens right away. Anything connected to its old address, like an SSH session, is cut off.${fixed ? "" : " It also keeps its old automatic address until it restarts, so restart it afterward."}</p>` : ""}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-addrgo="${esc(slot)}">Change address</button></div>`);
}
function changeAddress(slot) {
  const v = selected();
  const mode = $("#addrmode").value;
  const address = $("#addrip").value.trim();
  const gateway = $("#addrgw").value.trim();
  if (mode === "fixed" && !/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(address)) return formError("Type the address with its network size, like 192.168.1.30/24.");
  runAction("guest-address", v.node, `Changing ${v.name}'s address`, { ...guestBody(v), nic: slot, confirm: slot, mode, address, gateway }, after);
}
document.addEventListener("change", (e) => {
  if (e.target.id === "addrmode") $("#addrfixed").hidden = e.target.value !== "fixed";
});
function askRemoveNic(slot) {
  const v = selected();
  const n = v.nics.find((x) => x.slot === slot);
  confirmAction(
    `Remove this network card from ${v.name}?`,
    `It's connected to ${n?.bridge}. Anything using it loses that connection.`,
    "Remove card",
    () => runAction("nic-remove", v.node, `Removing a network card from ${v.name}`, { ...guestBody(v), nic: slot, confirm: slot }, after),
    true,
  );
}
async function askClone(id) {
  const v = S.data?.vms.find((g) => g.id === id);
  if (!v) return;
  if (v.type === "lxc" && v.running) return dialog(`<h3>Shut down ${esc(v.name)} first</h3><p>Proxmox can only copy a container while it's shut down.</p>${closeRow}`);
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  dialog(`<h3>${v.template ? `New guest from ${esc(v.name)}` : `Clone ${esc(v.name)}`}</h3><p>${v.template ? "This makes a separate guest from the template." : "This makes a complete separate copy."} ${v.running ? `${esc(v.name)} keeps running, with a brief pause as the copy starts.` : ""} The new one starts switched off, on ${esc(v.node)}.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>Name</span><input id="clonename" maxlength="63" value="${esc(v.template ? "" : `${v.name}-copy`)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field"><span>Keep its disks on</span><select id="clonestore">${storageOptions(plan, v.node)}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-clonego="${v.id}">${v.template ? "Create" : "Clone"}</button></div>`);
  $("#clonename").focus();
}
function cloneGuest(id) {
  const v = S.data.vms.find((g) => g.id === id);
  const name = $("#clonename").value.trim();
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(name)) return formError("A name uses letters, numbers, dots and dashes, and starts and ends with a letter or number.");
  if (S.data.vms.some((g) => g.name.toLowerCase() === name.toLowerCase())) return formError(`${name} already exists. Pick another name.`);
  runAction("guest-clone", v.node, `Making ${name}`, { ...guestBody(v), name, storage: $("#clonestore").value }, after);
}
function askTemplate(id) {
  const v = S.data?.vms.find((g) => g.id === id);
  if (!v) return;
  if (v.running) return dialog(`<h3>Shut ${esc(v.name)} down first</h3><p>A running guest can't become a template. Shut it down from its Overview, then make it a template.</p>${closeRow}`);
  dialog(`<h3>Make ${esc(v.name)} a template?</h3><p>A template is a master copy for making new guests. ${esc(v.name)} can't be started again after this, and that can't be undone. Clone it first if you want to keep using it.</p>
    <label class="field restartname"><span>Type template to confirm</span><input id="rname" data-word="template" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-templatego="${v.id}" disabled>Make template</button></div>`);
  $("#rname").focus();
}
function makeTemplate(id) {
  const v = S.data.vms.find((g) => g.id === id);
  runAction("guest-template", v.node, `Making ${v.name} a template`, { ...guestBody(v), confirm: "template" }, after);
}

/* Installer discs from this computer, and container templates */
function askUpload(server = S.createFor.server, stores = S.createPlan?.mediaStorages ?? [], after = null) {
  S.uploadTo = { server, after: after ?? (() => loadCreate(server, S.createFor.kind)) };
  if (!stores.length) return noPlaceFor("Nowhere to keep a disc", server, "iso");
  dialog(`<h3>Upload an installer disc</h3><p>The file goes straight to ${esc(server)}. Keep this page open until it finishes.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>Disc image (.iso)</span><input id="uploadfile" type="file" accept=".iso,.img"></label>
    <label class="field restartname"><span>Keep it on</span><select id="uploadstore">${stores.map((s) => poolOption(server, s)).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-uploadgo="1">Upload</button></div>`);
}
function startUpload() {
  const file = $("#uploadfile").files[0];
  if (!file) return formError("Choose a file first.");
  if (!/^[\w.-]+\.(iso|img)$/i.test(file.name)) return formError("That has to be an .iso or .img file, with no spaces in its name.");
  const { server, after } = S.uploadTo;
  const storage = $("#uploadstore").value;
  const xhr = new XMLHttpRequest();
  S.taskRunning = true;
  const show = (line) => dialog(`<h3>Uploading ${esc(file.name)}</h3><p>${esc(line)}</p><div class="meter"><i style="width:${S.uploadPct ?? 0}%"></i></div>`);
  S.uploadPct = 0;
  show("Starting.");
  xhr.upload.onprogress = (e) => {
    S.uploadPct = Math.round((e.loaded / e.total) * 100);
    show(S.uploadPct < 100 ? `${S.uploadPct}% sent.` : "Sent. Proxmox is saving it.");
  };
  const done = (title, line, bad) => {
    S.taskRunning = false;
    dialog(`<h3>${esc(title)}</h3><p class="${bad ? "loginerr" : ""}">${esc(line)}</p>${closeRow}`);
    // The step after an upload is for one that worked; a failed one only closes (#74).
    S.afterTask = bad ? null : after;
  };
  xhr.onload = () => {
    let body = {};
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      /* the status still says what happened */
    }
    if (xhr.status === 401) {
      S.taskRunning = false;
      closeDialog();
      return showLogin("You've been signed out. Sign in again to continue.");
    }
    if (xhr.status !== 200) return done("The upload failed", body.error || "BossMox couldn't finish that.", true);
    // The file has arrived, but Proxmox still has to save it: it's ready only when that task ends well (#53).
    if (!body.task) return done("Uploaded", `${file.name} is ready on ${server}.`, false);
    show("Sent. Proxmox is saving it.");
    followTask(server, body.task).then(
      (view) =>
        view.result === "failed"
          ? done("The upload failed", `Proxmox couldn't save ${file.name}: ${view.message || "it didn't say why"}.`, true)
          : done("Uploaded", `${file.name} is ready on ${server}.`, false),
      (err) => {
        // Signed out: the sign-in screen, not a window over it with a step that would run signed out (#74).
        if (err.message !== "signed out") return done("Not sure it saved", `${file.name} arrived, but BossMox lost sight of Proxmox saving it. Check Storage to see if it's there.`, true);
        S.taskRunning = false;
        S.afterTask = null;
        closeDialog();
        showLogin(`You were signed out while Proxmox was saving ${file.name}. Sign in again and check Storage to see if it's there.`);
      },
    );
  };
  xhr.onerror = () => done("The upload failed", "The connection dropped. Nothing was saved.", true);
  xhr.open("POST", `api/upload?server=${encodeURIComponent(server)}&storage=${encodeURIComponent(storage)}&filename=${encodeURIComponent(file.name)}`);
  xhr.setRequestHeader("X-BossMox", "1");
  xhr.setRequestHeader("Content-Type", "application/octet-stream");
  xhr.send(file);
}
async function askDownloadTemplate() {
  const { server } = S.createFor;
  const stores = S.createPlan?.mediaStorages ?? [];
  let list;
  try {
    list = (await signal(`api/templates?server=${encodeURIComponent(server)}`)).templates;
  } catch (err) {
    return failDialog("Couldn't list the templates", err);
  }
  if (!list.length) return dialog(`<h3>No templates listed</h3><p>${esc(server)} hasn't fetched the template list yet. Try again in a minute.</p>${closeRow}`);
  if (!stores.length) return noPlaceFor("Nowhere to keep a template", server, "vztmpl");
  dialog(`<h3>Download a template</h3><p>A template is a ready-made system for new containers. ${esc(server)} downloads it directly.</p>
    <label class="field restartname"><span>System</span><select id="tmplname">${list.map((t) => `<option value="${esc(t.template)}">${esc(t.template.replace(/\.tar\.\w+$/, ""))}</option>`).join("")}</select></label>
    <label class="field restartname"><span>Keep it on</span><select id="tmplstore">${stores.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-tmplgo="1">Download</button></div>`);
}
function downloadTemplate() {
  const { server, kind } = S.createFor;
  runAction("template-download", server, "Downloading the template", { storage: $("#tmplstore").value, template: $("#tmplname").value }, () => loadCreate(server, kind));
}

/* Creating and deleting VMs and containers */
function startCreate() {
  const server = S.data?.nodes.find((n) => n.online)?.name;
  if (!server) {
    $("#newbox").innerHTML = `<p class="empty">Waiting for a node to come online.</p>`;
    return;
  }
  loadCreate(server, "qemu");
}
async function loadCreate(server, kind) {
  const box = $("#newbox");
  if (!box) return;
  const kept = { name: $("#cname")?.value ?? "", cores: $("#ccores")?.value ?? "2", memory: $("#cmemory")?.value ?? "2", disk: $("#cdisk")?.value ?? "32" };
  try {
    S.createPlan = await signal(`api/create-plan?server=${encodeURIComponent(server)}&kind=${kind}`);
    S.createFor = { server, kind };
  } catch (err) {
    if (err.message !== "signed out") box.innerHTML = `<p class="empty">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>`;
    return;
  }
  const p = S.createPlan;
  const vm = kind === "qemu";
  const field = (label, html) => `<label class="field"><span>${label}</span>${html}</label>`;
  const nodes = S.data.nodes.filter((n) => n.online);
  box.innerHTML = `<p class="meta" style="margin-top:0">${vm ? "A virtual machine is a full computer with its own operating system." : "A container shares this node's Linux, so it's lighter and starts in seconds."}</p>
    <p class="loginerr" id="cerr" hidden></p>
    ${field("What to create", `<select id="ckind"><option value="qemu" ${vm ? "selected" : ""}>Virtual machine</option><option value="lxc" ${vm ? "" : "selected"}>Container</option></select>`)}
    ${nodes.length > 1 ? field("Node", `<select id="cserver">${nodes.map((n) => `<option ${n.name === server ? "selected" : ""}>${esc(n.name)}</option>`).join("")}</select>`) : `<input type="hidden" id="cserver" value="${esc(server)}">`}
    ${field("Name", `<input id="cname" maxlength="63" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(kept.name)}">`)}
    ${vm ? field("Operating system", `<select id="cos"><option value="linux">Linux</option><option value="windows">Windows</option><option value="other">Something else</option></select>`) : ""}
    ${field(vm ? "Install from" : "Template", `<select id="cinstaller">${vm ? `<option value="">Nothing yet, I'll add a disc later</option>` : ""}${p.installers.map((i) => `<option value="${esc(i.volid)}">${esc(i.label)}</option>`).join("")}</select>`)}
    ${!vm && !p.installers.length ? `<p class="meta">This node has no templates yet. Download one to make a container.</p>` : ""}
    ${vm ? `<p class="meta" style="margin:-8px 0 14px">${p.installers.length ? "" : "This node has no installer discs yet. "}<button class="linkbtn" data-discadd="1">Add a disc from a web address</button> or <button class="linkbtn" data-discupload="1">upload one</button></p>` : `<p class="meta" style="margin:-8px 0 14px"><button class="linkbtn" data-tmpladd="1">Download a template</button></p>`}
    ${vm ? "" : field("Password for root", `<input id="cpassword" type="password" autocomplete="new-password">`)}
    <div class="createrow">
      ${field(`Processor cores (${p.cores} here)`, `<input id="ccores" type="number" min="1" max="128" value="${esc(kept.cores)}">`)}
      ${field(`Memory in GB (${p.memoryGb} here)`, `<input id="cmemory" type="number" min="0.25" step="0.25" value="${esc(kept.memory)}">`)}
      ${field("Disk in GB", `<input id="cdisk" type="number" min="1" value="${esc(kept.disk)}">`)}
    </div>
    ${field("Keep its disk on", `<select id="cstorage">${p.storages.map((s) => poolOption(server, s)).join("")}</select>`)}
    ${p.storages.length ? "" : `<p class="loginerr">${esc(server)} has nowhere to keep ${vm ? "VM" : "container"} disks yet. <button class="linkbtn" data-openstore="1">Open Storage</button> and use Add storage.</p>`}
    ${field("Network", `<select id="cbridge">${bridgeOptions(server, p.bridges)}</select>`)}
    <label class="createcheck"><input id="cstart" type="checkbox"> Start it right away</label>
    <div class="row-end"><button class="btn primary" data-createnew="1">Create</button></div>`;
}
function createGuest() {
  const fail = (m) => {
    const e = $("#cerr");
    e.textContent = m;
    e.hidden = false;
    e.scrollIntoView({ block: "center" });
  };
  const kind = $("#ckind").value;
  const server = $("#cserver").value;
  const name = $("#cname").value.trim();
  const memoryMb = Math.round(Number($("#cmemory").value) * 1024);
  const taken = S.data.vms.find((v) => v.name.toLowerCase() === name.toLowerCase());
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(name)) return fail("A name uses letters, numbers, dots and dashes, and starts and ends with a letter or number.");
  if (taken) return fail(`${taken.name} already exists. Pick another name.`);
  if (!$("#cstorage").value || !$("#cbridge").value) return fail("This node needs a storage and a network first.");
  if (kind === "lxc" && !$("#cinstaller").value) return fail("Pick a template.");
  if (kind === "lxc" && $("#cpassword").value.length < 8) return fail("Give it a password of at least 8 characters.");
  const body = {
    kind,
    id: S.createPlan.nextId,
    name,
    cores: Number($("#ccores").value),
    memoryMb,
    diskGb: Number($("#cdisk").value),
    storage: $("#cstorage").value,
    bridge: $("#cbridge").value,
    installer: $("#cinstaller").value,
    os: $("#cos")?.value ?? "linux",
    start: $("#cstart").checked,
    password: $("#cpassword")?.value ?? "",
  };
  const id = Number(body.id);
  runAction("guest-create", server, `Creating ${name}`, body, async () => {
    await refresh();
    if (S.data?.vms.some((v) => v.id === id)) {
      S.sel = id;
      S.tab = "overview";
      S.filter = "all";
      S.vmNode = "";
      S.vmType = "all";
      S.q = "";
      wins.create?.remove();
      delete wins.create;
      openWin("vms");
      render("vms");
    } else if (wins.create) loadCreate(server, kind);
  });
}
async function askGuestDelete(id) {
  const v = S.data?.vms.find((g) => g.id === id);
  if (!v) return;
  if (v.running) return dialog(`<h3>Shut ${esc(v.name)} down first</h3><p>A running guest can't be deleted. Shut it down from its Overview, then delete it.</p>${closeRow}`);
  const clones = (S.data?.vms ?? []).filter((x) => x.id !== v.id && (x.refs ?? []).some((r) => r.includes(`base-${v.id}-disk-`))).map((x) => x.name);
  if (clones.length) {
    return dialog(
      `<h3>${esc(v.name)} can't be deleted yet</h3><p>${esc(clones.join(", "))} ${clones.length === 1 ? "was" : "were"} made from this template and still ${clones.length === 1 ? "needs" : "need"} it. Delete ${clones.length === 1 ? "that clone" : "those clones"} first.</p>${closeRow}`,
    );
  }
  // Asked fresh: what this says decides whether someone deletes their only copy.
  dialog(`<h3>Delete ${esc(v.name)}?</h3><p>Checking its backups.</p>`);
  let backups = null;
  try {
    const list = await signal("api/backups");
    backups = list.groups.find((g) => g.id === v.id)?.backups ?? [];
  } catch {
    /* said below */
  }
  const kept =
    backups === null
      ? "BossMox couldn't check its backups just now, so don't count on there being one."
      : backups.length
        ? `It has ${backups.length === 1 ? "1 backup" : `${backups.length} backups`}, the newest from ${when(backups[0].takenAt)}. ${backups.length === 1 ? "That stays" : "Those stay"}, so it can be restored.`
        : "It has no backups, so once it's deleted there's no getting it back.";
  dialog(`<h3>Delete ${esc(v.name)}?</h3><p>${esc(v.name)} and its disks are erased for good, and its snapshots go too. ${esc(kept)}</p>
    <label class="field restartname"><span>Type ${esc(v.name)} to confirm</span><input id="rname" data-word="${esc(v.name.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-guestdeletego="${v.id}" disabled>Delete ${esc(v.name)}</button></div>`);
  $("#rname").focus();
}
function guestDelete(id) {
  const v = S.data.vms.find((g) => g.id === id);
  runAction("guest-delete", v.node, `Deleting ${v.name}`, { ...guestBody(v), confirm: String(v.id) }, async () => {
    S.sel = null;
    await refresh();
  });
}

/* Backups */
async function loadBackups() {
  const run = S.loadRun;
  try {
    const list = await signal("api/backups");
    if (run !== S.loadRun) return;
    const changed = JSON.stringify(list) !== JSON.stringify(S.backups) || S.backupsError;
    S.backups = list;
    S.backupsError = "";
    if (changed) drawBackups();
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.backupsError = err.message || "BossMox lost contact with Proxmox.";
    drawBackups();
  }
}
const findBackup = (volid) => S.backups?.groups.flatMap((g) => g.backups.map((b) => ({ ...b, group: g }))).find((b) => b.volid === volid);
function backupsPane() {
  const b = S.backups;
  const live = S.data?.vms ?? [];
  const known = new Set(b.groups.map((g) => g.id));
  const missing = live.filter((v) => !known.has(v.id));
  const row = (x) =>
    `<div class="snap"><div>${esc(when(x.takenAt))}<small>${esc(x.size)} on ${esc(x.storage)}, ${esc(x.node)}${x.notes ? `, ${esc(x.notes)}` : ""}</small></div><div class="actions"><button class="btn" data-bkrestore="${esc(x.volid)}">Restore</button><button class="btn" data-bkdelete="${esc(x.volid)}" ${x.locked ? 'disabled title="This backup is protected"' : ""}>Delete</button></div></div>`;
  const group = (g) => `<details class="upgroup"><summary>${esc(g.name)} (${g.backups.length}), latest ${esc(when(g.backups[0]?.takenAt))}</summary>
    ${g.exists ? `<div class="actions bknow"><button class="btn" data-bknow="${g.id}">Back up now</button></div>` : ""}${g.backups.map(row).join("")}</details>`;
  const elsewhere = b.backupsElsewhere
    ? `<p class="meta bkelse">BossMox isn't checking backup schedules, because you back up your guests another way. Failed Proxmox backups are still reported. <button class="linkbtn" data-backupselsewhere="off">Check schedules again</button></p>`
    : "";
  return `${elsewhere}${protectBanner()}${b.unscheduled.length ? `<div class="advice"><div><b>${b.unscheduled.length} ${b.unscheduled.length === 1 ? "isn't" : "aren't"} on a backup schedule</b>${esc(b.unscheduled.join(", "))}</div><div class="actions"><button class="btn" data-jobadd="1">Add a schedule</button><button class="btn" data-backupselsewhere="on">We back up another way</button></div></div>` : ""}
    ${b.groups.map(group).join("")}
    ${missing.length ? `<h3 class="bkhead">No backups yet</h3>${missing.map((v) => `<div class="snap"><div>${esc(v.name)}<small>On ${esc(v.node)}</small></div><button class="btn" data-bknow="${v.id}">Back up now</button></div>`).join("")}` : ""}
    ${!b.groups.length && !missing.length ? `<p class="empty">There's nothing to back up yet.</p>` : ""}`;
}
/** A schedule that takes in every guest also takes in ones made later, which is why this is the one to have. */
const everythingCovered = () => S.backups.schedules.some((j) => j.what === "Everything" && j.on);
const protectBanner = () =>
  everythingCovered()
    ? ""
    : `<div class="advice"><div><b>Protect everything</b>Back up every guest each night, including new ones you add later.</div><button class="btn primary" data-protect="1">Set it up</button></div>`;
async function askProtect() {
  const server = onlineNodes()[0];
  if (!server) return;
  try {
    const plan = await signal(`api/reboot-plan?server=${encodeURIComponent(server)}`);
    if (!plan.backupStorages.length) {
      dialog(
        `<h3>Nowhere to save backups</h3><p>Add a NAS first, and pick Backups as one of the things it's for.</p><div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-openstore="1">Open Storage</button></div>`,
      );
      return;
    }
    S.protectOn = server;
    const best = [...plan.backupStorages].sort((a, b) => Number(b.shared) - Number(a.shared))[0];
    const on = (x) => poolOption(server, x, x.name === best.name);
    dialog(`<h3>Protect everything</h3><p>Every guest gets backed up each night, including new ones you add later. Proxmox runs this itself, so BossMox doesn't need to be running.</p>
      <p class="loginerr" id="formerr" hidden></p>
      <label class="field restartname"><span>Save to</span><select id="prstore" data-bkwarn="${esc(server)}">${plan.backupStorages.map(on).join("")}</select></label>
      ${backupWarnLine(server, best.name)}
      <div class="createrow"><label class="field"><span>What time</span><input id="prtime" type="time" value="02:00"></label><label class="field"><span>Nights to keep</span><input id="prkeep" type="number" min="1" max="99" value="7"></label></div>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-protectgo="1">Protect everything</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare that", err);
  }
}
function saveProtect() {
  const time = $("#prtime").value;
  const keep = Number($("#prkeep").value);
  if (!/^\d\d:\d\d$/.test(time)) return formError("Pick a time.");
  if (!Number.isInteger(keep) || keep < 1 || keep > 99) return formError("Keep between 1 and 99 nights.");
  runAction("schedule-add", S.protectOn, "Setting up nightly backups", { schedule: time, guests: "all", storage: $("#prstore").value, keep }, () => {
    S.bkTab = "schedules";
    return loadBackups();
  });
}
function schedulesPane() {
  const list = S.backups.schedules;
  return `<div class="row-end" style="margin:0 0 10px"><button class="btn primary" data-jobadd="1">Add a schedule</button></div>
    ${list.length ? list.map((j) => `<div class="snap"><div>${esc(j.when)}<small>${esc(j.what)} to ${esc(j.storage)}${j.keep ? `, keeps the last ${j.keep}` : ""}${j.on && j.nextRun ? `. Next run ${esc(when(j.nextRun))}` : j.on ? "" : ". Paused"}</small></div><div class="actions"><button class="btn" data-jobtoggle="${esc(j.id)}">${j.on ? "Pause" : "Resume"}</button><button class="btn" data-jobdelete="${esc(j.id)}">Delete</button></div></div>`).join("") : `<p class="empty">No schedules yet. Backups only happen when someone remembers to run them.</p>`}`;
}
function drawBackups() {
  const box = $("#bkbox");
  if (!box) return;
  if (!S.backups) {
    box.innerHTML = `<p class="empty">${esc(S.backupsError || "Looking for backups on every node.")}</p>`;
    return;
  }
  S.bkTab ??= "backups";
  const open = new Set([...box.querySelectorAll("details[open] summary")].map((e) => e.textContent));
  box.innerHTML = `<div class="tabs" role="tablist">${[
    ["backups", "Backups"],
    ["schedules", "Schedules"],
  ]
    .map(([k, l]) => `<button role="tab" aria-selected="${S.bkTab === k}" class="${S.bkTab === k ? "on" : ""}" data-bktab="${k}">${l}</button>`)
    .join("")}</div>
    <div class="tabpane">${S.backupsError ? `<p class="loginerr">${esc(S.backupsError)}</p>` : ""}${S.bkTab === "backups" ? backupsPane() : schedulesPane()}</div>`;
  box.querySelectorAll("details").forEach((e) => {
    if (open.has($("summary", e).textContent)) e.open = true;
  });
}
const failDialog = (title, err) => dialog(`<h3>${esc(title)}</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
async function askBackupNow(id) {
  const v = S.data?.vms.find((g) => g.id === id);
  if (!v) return;
  try {
    const plan = await signal(`api/reboot-plan?server=${encodeURIComponent(v.node)}`);
    if (!plan.backupStorages.length) return noPlaceFor("Nowhere to save a backup", v.node, "backup");
    dialog(`<h3>Back up ${esc(v.name)} now?</h3><p>${v.running ? `${esc(v.name)} keeps running, though it may feel slower until this finishes.` : `${esc(v.name)} is off, so this is quick.`}</p>
      <label class="field restartname"><span>Save to</span><select id="bkstore" data-bkwarn="${esc(v.node)}">${plan.backupStorages.map((s) => poolOption(v.node, s)).join("")}</select></label>${backupWarnLine(v.node, plan.backupStorages[0].name)}
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-bkgo="${v.id}">Back up ${esc(v.name)}</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare the backup", err);
  }
}
function backupNow(id) {
  const v = S.data.vms.find((g) => g.id === id);
  runAction("back-up-guests", v.node, `Backing up ${v.name}`, { guests: String(id), storage: $("#bkstore").value }, loadBackups);
}
async function askBackupRestore(volid) {
  const x = findBackup(volid);
  if (!x) return;
  try {
    const plan = await signal(`api/restore-plan?server=${encodeURIComponent(x.node)}&type=${x.type}`);
    if (!plan.storages.length) return noPlaceFor("Nowhere to restore to", x.node, x.type === "lxc" ? "rootdir" : "images");
    S.bkPlan = { x, plan };
    dialog(`<h3>Restore ${esc(x.group.name)}?</h3><p>From ${esc(when(x.takenAt))}, on ${esc(x.node)}. A copy sits alongside the original, switched off, and nothing is lost.</p>
      <label class="field restartname"><span>Put its disks on</span><select id="bkdisk">${plan.storages.map((s) => poolOption(x.node, s)).join("")}</select></label>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button>${x.group.exists ? `<button class="btn" data-bkreplace="1">Replace the original</button>` : ""}<button class="btn primary" data-bkcopy="1">${x.group.exists ? "Restore as a copy" : "Restore"}</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare the restore", err);
  }
}
function restoreCopy() {
  const { x, plan } = S.bkPlan;
  const name = x.group.exists ? `${x.group.name}-copy` : "";
  runAction("backup-restore", x.node, `Restoring ${x.group.name}`, { volid: x.volid, type: x.type, storage: $("#bkdisk").value, guest: String(plan.nextId), name }, async () => {
    await refresh();
    loadBackups();
  });
}
function askBackupReplace() {
  const { x } = S.bkPlan;
  const v = S.data?.vms.find((g) => g.id === x.group.id);
  const storage = $("#bkdisk").value;
  if (v?.running)
    return dialog(`<h3>Shut down ${esc(v.name)} first</h3><p>BossMox won't replace a guest while it's running. Shut it down in VMs and Containers, then come back to this backup.</p>${closeRow}`);
  S.bkPlan.storage = storage;
  S.bkPlan.node = v?.node ?? x.node;
  if (v && v.node !== x.node)
    return dialog(
      `<h3>This backup is on a different node</h3><p>${esc(v.name)} is on ${esc(v.node)}, and this backup is on ${esc(x.node)}. Move ${esc(v.name)} to ${esc(x.node)} first, or restore as a copy.</p>${closeRow}`,
    );
  dialog(`<h3>Replace ${esc(x.group.name)}?</h3><p>${esc(x.group.name)} is erased and rebuilt from ${esc(when(x.takenAt))}. Anything newer on it is gone for good, and its snapshots go too.</p>
    <label class="field restartname"><span>Type replace to confirm</span><input id="rname" data-word="replace" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-bkreplacego="1" disabled>Replace ${esc(x.group.name)}</button></div>`);
  $("#rname").focus();
}
function restoreReplace() {
  const { x, storage } = S.bkPlan;
  runAction("backup-restore", x.node, `Replacing ${x.group.name}`, { volid: x.volid, type: x.type, storage, guest: String(x.group.id), replace: true, confirm: "replace" }, async () => {
    await refresh();
    loadBackups();
  });
}
function askBackupDelete(volid) {
  const x = findBackup(volid);
  if (!x) return;
  confirmAction(
    `Delete this backup of ${x.group.name}?`,
    `The backup from ${when(x.takenAt)} on ${x.storage} is gone for good.`,
    "Delete backup",
    () => runAction("backup-delete", x.node, `Deleting backup of ${x.group.name}`, { volid, storage: x.storage, confirm: volid }, loadBackups),
    true,
  );
}
async function askSchedule() {
  const server = S.data?.nodes.find((n) => n.online)?.name;
  if (!server) return;
  try {
    const plan = await signal(`api/reboot-plan?server=${encodeURIComponent(server)}`);
    if (!plan.backupStorages.length) return noPlaceFor("Nowhere to save backups", server, "backup");
    const days = [
      ["", "Every day"],
      ["mon", "Mondays"],
      ["tue", "Tuesdays"],
      ["wed", "Wednesdays"],
      ["thu", "Thursdays"],
      ["fri", "Fridays"],
      ["sat", "Saturdays"],
      ["sun", "Sundays"],
    ];
    dialog(`<h3>Add a backup schedule</h3>
      <p class="loginerr" id="joberr" hidden></p>
      <label class="field restartname"><span>What to back up</span><select id="jobwhat"><option value="all">Everything</option>${S.data.vms.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join("")}</select></label>
      <label class="field restartname"><span>Which days</span><select id="jobday">${days.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
      <label class="field restartname"><span>What time, on the node's clock</span><input id="jobtime" type="time" value="02:00"></label>
      <label class="field restartname"><span>Save to</span><select id="jobstore" data-bkwarn="${esc(server)}">${plan.backupStorages.map((s) => poolOption(server, s)).join("")}</select></label>${backupWarnLine(server, plan.backupStorages[0].name)}
      <label class="field restartname"><span>How many backups to keep of each</span><input id="jobkeep" type="number" min="1" max="99" value="3"></label>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-jobsave="${esc(server)}">Add schedule</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare the schedule", err);
  }
}
function saveSchedule() {
  const time = $("#jobtime").value;
  const keep = Number($("#jobkeep").value);
  if (!time || !Number.isInteger(keep) || keep < 1 || keep > 99) {
    const err = $("#joberr");
    err.textContent = "Pick a time, and keep between 1 and 99 backups.";
    err.hidden = false;
    return;
  }
  const day = $("#jobday").value;
  const server = S.data.nodes.find((n) => n.online).name;
  runAction("schedule-add", server, "Adding the schedule", { schedule: day ? `${day} ${time}` : time, guests: $("#jobwhat").value, storage: $("#jobstore").value, keep }, () => {
    S.bkTab = "schedules";
    loadBackups();
  });
}
function toggleSchedule(id) {
  const j = S.backups.schedules.find((x) => x.id === id);
  const server = S.data?.nodes.find((n) => n.online)?.name;
  if (!j || !server) return;
  const word = j.on ? "Pause" : "Resume";
  confirmAction(`${word} this schedule?`, `${j.when}, ${j.what} to ${j.storage}.`, `${word} schedule`, () =>
    runAction("schedule-toggle", server, `${word} schedule`, { job: id, on: !j.on }, loadBackups),
  );
}
function askScheduleDelete(id) {
  const j = S.backups.schedules.find((x) => x.id === id);
  const server = S.data?.nodes.find((n) => n.online)?.name;
  if (!j || !server) return;
  confirmAction(
    "Delete this schedule?",
    `${j.when}, ${j.what} to ${j.storage}. Backups it already made stay.`,
    "Delete schedule",
    () => runAction("schedule-delete", server, "Deleting the schedule", { job: id, confirm: id }, loadBackups),
    true,
  );
}

/* Turning a VM or container on and off */
const POWER_WORDS = {
  start: { title: "Start", line: (v) => `${v.name} starts on ${v.node}.` },
  shutdown: { title: "Shut down", line: (v) => `This asks ${v.name} to shut down properly, which can take a minute. If it won't respond, use Force off.` },
  reboot: { title: "Restart", line: (v) => `This asks ${v.name} to restart properly. It's offline until it comes back.` },
  stop: { title: "Force off", line: (v) => `This cuts the power to ${v.name}, like pulling the plug. Anything it hasn't saved is lost. Use it only if Shut down doesn't work.` },
};
const guestBody = (v) => ({ guest: String(v.id), type: v.type });
function askPower(power, id = S.sel) {
  const v = S.data?.vms.find((g) => g.id === id);
  if (!v) return;
  const w = POWER_WORDS[power];
  const help =
    power === "shutdown" || power === "reboot"
      ? {
          guest: v.id,
          waiting: `Waiting for ${v.name} to respond. Some systems ignore this request. If it doesn't answer, Proxmox gives up, or you can force it off now.`,
          failed: `${v.name} didn't respond, so it's still running. Some systems ignore this request. Force off cuts the power, and anything unsaved is lost.`,
        }
      : null;
  confirmAction(
    `${w.title} ${v.name}?`,
    w.line(v),
    `${w.title} ${v.name}`,
    () => runAction("guest-power", v.node, `${w.title} ${v.name}`, { ...guestBody(v), power, confirm: String(v.id) }, () => refresh(), help),
    power === "stop",
  );
}

/* Snapshots */
/** Asked when the tab opens, so a person learns this before typing a name. */
async function checkSnapshots(v) {
  if (S.snapSupport?.[v.id] !== undefined) return;
  try {
    const { supported, fix } = await signal(`api/snapshot-support?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}`);
    S.snapSupport = { ...S.snapSupport, [v.id]: supported };
    S.snapFix = { ...S.snapFix, [v.id]: fix ?? [] };
    if (S.tab === "snapshots") renderDetail();
  } catch {
    /* Proxmox still refuses in plain view if this check couldn't run. */
  }
}
function askSnapshot() {
  const v = selected();
  if (!v) return;
  dialog(`<h3>Take a snapshot of ${esc(v.name)}?</h3><p>${v.running ? `${esc(v.name)} keeps running.` : ""} Disks are saved, but not what's in memory.</p>
    <p class="loginerr" id="snaperr" hidden></p>
    <label class="field restartname"><span>Name, such as before-update</span><input id="snapname" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field restartname"><span>Note, if you want one</span><input id="snapnote" maxlength="200" autocomplete="off"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-snapsave="1">Take snapshot</button></div>`);
  $("#snapname").focus();
}
function saveSnapshot() {
  const v = selected();
  const name = $("#snapname").value.trim();
  if (!/^[A-Za-z][\w-]{1,39}$/.test(name)) {
    const err = $("#snaperr");
    err.textContent = "Start with a letter, then use letters, numbers, dashes or underscores. At least two characters.";
    err.hidden = false;
    return;
  }
  if (v.snapshots.some((s) => s.name === name)) {
    const err = $("#snaperr");
    err.textContent = `${v.name} already has a snapshot called ${name}.`;
    err.hidden = false;
    return;
  }
  runAction("snapshot-take", v.node, `Taking snapshot ${name}`, { ...guestBody(v), snapshot: name, description: $("#snapnote").value.trim() }, () => refresh());
}
function askRestore(name) {
  const v = selected();
  if (!v) return;
  const s = v.snapshots.find((x) => x.name === name);
  dialog(`<h3>Go back to ${esc(name)}?</h3>
    <p>${esc(v.name)} changes back to how it was at ${esc(when(s?.takenAt))}. Anything that changed on it since then is lost.${v.running ? " It stops while this happens, then starts again." : ""}</p>
    <label class="field restartname"><span>Type restore to confirm</span><input id="rname" data-word="restore" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-snapback="${esc(name)}" disabled>Go back to ${esc(name)}</button></div>`);
  $("#rname").focus();
}
function doRestore(name) {
  const v = selected();
  runAction("snapshot-restore", v.node, `Going back to ${name}`, { ...guestBody(v), snapshot: name, confirm: "restore", start: v.running }, () => refresh());
}
function askDeleteSnapshot(name) {
  const v = selected();
  if (!v) return;
  confirmAction(
    `Delete snapshot ${name}?`,
    `You won't be able to go back to it. ${v.name} itself doesn't change.`,
    `Delete ${name}`,
    () => runAction("snapshot-delete", v.node, `Deleting snapshot ${name}`, { ...guestBody(v), snapshot: name, confirm: name }, () => refresh()),
    true,
  );
}

/* Moving a VM or container */
async function startMove(id) {
  const v = S.data?.vms.find((g) => g.id === id);
  if (!v) return;
  const fail = (m) => dialog(`<h3>Can't move ${esc(v.name)}</h3><p class="loginerr">${esc(m)}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`);
  let plan;
  try {
    plan = await signal(`api/move-plan?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}`);
  } catch (err) {
    return fail(err.message);
  }
  if (plan.localResources) return fail("It uses hardware attached to this node, such as a USB device, so it has to stay here.");
  if (!plan.targets.length)
    return fail(
      plan.blocked.length ? `No other node can take it. ${plan.blocked.map((b) => `${b.name} is missing ${b.storages.join(", ")}`).join(". ")}.` : "There's no other online node to move it to.",
    );
  S.move = { v };
  const words = plan.interrupts
    ? `${v.name} will shut down, move, and start again on the new node, so it will be offline for a short time.`
    : v.running
      ? `${v.name} keeps running while it moves.`
      : `${v.name} is off, so it will just be moved.`;
  dialog(`<h3>Move ${esc(v.name)}?</h3><p>${esc(words)} It's on ${esc(v.node)} now.${plan.localDisks ? " Its disks are copied too, which can take a while." : ""}</p>
    <label class="field restartname"><span>Move to</span><select id="mtarget">${plan.targets.map((n) => `<option>${esc(n)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-movego="1">Move ${esc(v.name)}</button></div>`);
}

function closeTerminal() {
  term?.socket?.close();
  term?.xterm?.dispose();
  term?.observer?.disconnect();
  term = null;
  if (wins.terminal) {
    wins.terminal.remove();
    delete wins.terminal;
  }
  renderTasks();
  loadServer();
}
async function openTerminal(server) {
  if (term && term.guest === null) return openWin("terminal");
  try {
    if (term) throw new Error("Close the open console first, then open the updater.");
    const res = await post("api/action/install-updates", { server });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(body.error);
    showTerminal(server, body.terminal, "Install updates", `Updating ${esc(server)}. Check the list, then type <b>Y</b> and press Enter to install.`);
  } catch (err) {
    dialog(
      `<h3>Couldn't start the install</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
    );
  }
}
function showTerminal(server, id, title, help, guest = null, typed = null) {
  const isConsole = guest !== null;
  const buttons = typeof guest === "number" ? `<div class="actions conacts" data-guest="${guest}"></div>` : "";
  APPS.terminal.title = title;
  {
    openWin("terminal");
    $(".wbody", wins.terminal).innerHTML =
      `<div class="termwrap">${isConsole ? `<div class="vnctools"><span>${help}</span>${buttons}</div>` : `<p class="termhelp">${help}</p>`}<div id="termbox"></div></div>`;
    const dark = { background: "#07161C", foreground: "#CFE6DF" };
    const xterm = new Terminal({ cursorBlink: true, fontFamily: "ui-monospace,Consolas,monospace", fontSize: 14, theme: dark, scrollback: 10000 });
    const fit = new FitAddon.FitAddon();
    xterm.loadAddon(fit);
    xterm.open($("#termbox"));
    fit.fit();
    const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal?id=${encodeURIComponent(id)}`, "binary");
    socket.binaryType = "arraybuffer";
    const utf8 = new TextEncoder();
    const resize = () => {
      fit.fit();
      if (socket.readyState === 1) socket.send(`1:${xterm.cols}:${xterm.rows}:`);
    };
    socket.onopen = () => {
      resize();
      xterm.focus();
      drawConsoleActions();
    };
    const decoder = new TextDecoder();
    let recent = "";
    let waiting = typed;
    if (typed)
      setTimeout(() => {
        if (!waiting || term?.socket !== socket) return;
        waiting = null;
        const h = $(".vnctools span", wins.terminal);
        if (h) h.textContent = "The prompt didn't appear, so nothing was typed. Paste the command from the update window and press Enter.";
      }, 20000);
    socket.onmessage = (e) => {
      const bytes = new Uint8Array(e.data);
      xterm.write(bytes);
      if (waiting) {
        recent = (recent + decoder.decode(bytes, { stream: true })).slice(-400);
        if (atPrompt(recent)) {
          socket.send(`0:${utf8.encode(waiting).length}:${waiting}`);
          waiting = null;
        }
      }
      if (term?.done || isConsole) return;
      // Proxmox prints this when the updater finishes, then leaves a root shell open.
      recent = (recent + decoder.decode(bytes)).slice(-200);
      if (/(^|\n)starting shell\r?\n/.test(recent) && term) {
        term.done = true;
        $(".termhelp").textContent = `The updater has finished on ${server}. Check the output, then close this window.`;
      }
    };
    socket.onclose = () => {
      if (term?.socket === socket) {
        term.done = true;
        xterm.write("\r\n\r\nThe session has ended. You can close this window.\r\n");
      }
      drawConsoleActions();
    };
    xterm.onData((d) => {
      if (socket.readyState === 1) socket.send(`0:${utf8.encode(d).length}:${d}`);
    });
    const observer = new ResizeObserver(resize);
    observer.observe($("#termbox"));
    const ping = setInterval(() => (socket.readyState === 1 ? socket.send("2") : clearInterval(ping)), 30000);
    term = { socket, xterm, observer, server, done: isConsole, guest };
    drawConsoleActions();
  }
}

/** True when a terminal's latest output ends at a shell prompt (root's # or a user's $), colours stripped. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape codes is the point.
const TERMINAL_CODES = [/\x1b\[[0-9;?]*[ -/]*[@-~]/g, /\x1b\][^\x07]*\x07/g];
const atPrompt = (text) => /[#$] ?$/.test(text.replace(TERMINAL_CODES[0], "").replace(TERMINAL_CODES[1], "").replace(/\r/g, ""));

/* Console: a container gets a terminal, and a VM shows its screen */
let vnc = null;
function closeVnc() {
  const old = vnc;
  vnc = null;
  S.vncUp = null;
  old?.disconnect();
}
/** The power buttons in a console window. They follow the guest, so they stay right if it changes from elsewhere. */
function drawConsoleActions() {
  document.querySelectorAll(".conacts").forEach((el) => {
    const id = Number(el.dataset.guest);
    const v = S.data?.vms.find((g) => g.id === id);
    if (!v) return;
    const screen = el.closest(".vncwrap") !== null;
    const up = screen ? S.vncUp === id : term?.socket?.readyState === 1;
    const button = (power, label) => `<button class="btn" data-power="${power}" data-guest="${id}">${label}</button>`;
    const html = `${up || !v.running ? "" : `<button class="btn primary" data-console="${id}">Reconnect</button>`}
      ${v.running ? button("shutdown", "Shut down") + button("reboot", "Restart") + button("stop", "Force off") : button("start", "Start")}
      ${screen && v.type === "qemu" ? `<button class="btn" data-bootmenu="${id}">Force BIOS</button>` : ""}
      ${screen && up ? `<button class="btn" data-vnccad="1">Send Ctrl+Alt+Del</button>` : ""}`;
    if (el.dataset.drawn !== html) {
      el.dataset.drawn = html;
      el.innerHTML = html;
    }
  });
}
function loadNoVnc() {
  if (window.NoVNC) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "vendor/novnc.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("BossMox couldn't load the console."));
    document.head.append(s);
  });
}
/** typed: a command to type at the node's prompt without pressing Enter, so the person still starts it (ADR 0020). */
async function openNodeConsole(server, typed = null, helpText = null, title = null) {
  if (term) return dialog(`<h3>A terminal is already open</h3><p>Close it first, then open this console.</p>${closeRow}`);
  try {
    const res = await post("api/action/node-console", { server });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(body.error);
    const help =
      helpText ??
      (typed
        ? `The BossMox update command is typed in for you. Press Enter to start it, then type y when it asks. Near the end BossMox restarts: this window closes, and you sign in again on the new version.`
        : `Console for ${esc(server)}. Anything you run here changes the node right away.`);
    showTerminal(server, body.terminal, title ?? (typed ? `Update BossMox on ${server}` : `Console: ${server}`), help, "node", typed);
  } catch (err) {
    dialog(`<h3>Couldn't open the console</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}
async function openConsole(id) {
  const v = S.data?.vms.find((g) => g.id === id);
  if (!v) return;
  if (v.type === "lxc" && term) {
    if (term.guest !== id) return dialog(`<h3>A terminal is already open</h3><p>Close it first, then open this console.</p>${closeRow}`);
    closeTerminal();
  }
  try {
    const res = await post("api/action/guest-console", { server: v.node, ...guestBody(v) });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(body.error);
    if (body.terminal) return showTerminal(v.node, body.terminal, `Console: ${v.name}`, `Console for ${esc(v.name)}. Log in with its own account.`, v.id);
    await loadNoVnc();
    closeVnc();
    if (wins.console) {
      wins.console.remove();
      delete wins.console;
    }
    APPS.console.title = `Console: ${v.name}`;
    openWin("console");
    $(".conacts", wins.console).dataset.guest = v.id;
    drawConsoleActions();
    const state = (t) => {
      if ($("#vncstate")) $("#vncstate").textContent = t;
    };
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal?id=${encodeURIComponent(body.screen)}`;
    const rfb = new NoVNC.default($("#vncbox"), url, { credentials: { password: body.password }, wsProtocols: ["binary"] });
    rfb.scaleViewport = true;
    rfb.addEventListener("connect", () => {
      if (vnc !== rfb) return;
      S.vncUp = v.id;
      state(`Connected to ${v.name}. Click the screen to type.`);
      drawConsoleActions();
      rfb.focus();
    });
    rfb.addEventListener("disconnect", () => {
      if (vnc !== rfb) return;
      S.vncUp = null;
      state(`The console for ${v.name} has closed.`);
      drawConsoleActions();
    });
    rfb.addEventListener("credentialsrequired", () => rfb.sendCredentials({ password: body.password }));
    vnc = rfb;
  } catch (err) {
    dialog(`<h3>Couldn't open the console</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}

/* Changing a VM or container's settings. The whole tab is the form, and only what changed gets sent. */
const CPU_COMMON = [
  ["", "Proxmox default (kvm64)"],
  ["x86-64-v2-AES", "x86-64-v2-AES: moves between most hardware"],
  ["x86-64-v3", "x86-64-v3: newer, still portable"],
  ["host", "host: fastest, but needs matching hardware to move"],
];
const OS_WORDS = [
  ["l26", "Linux"],
  ["win11", "Windows 11 or Server 2022 and later"],
  ["win10", "Windows 10 or Server 2016 and 2019"],
  ["win8", "Windows 8 or Server 2012"],
  ["win7", "Windows 7 or Server 2008 R2"],
  ["l24", "Older Linux (2.4)"],
  ["solaris", "Solaris"],
  ["other", "Something else"],
];
const MACHINE_WORDS = [
  ["", "i440fx (default)"],
  ["q35", "q35 (newer, needed for PCIe passthrough)"],
];
const CONTROLLER_WORDS = [
  ["virtio-scsi-single", "VirtIO SCSI single (best for Linux)"],
  ["virtio-scsi-pci", "VirtIO SCSI"],
  ["lsi", "LSI 53C895A (works without drivers)"],
  ["lsi53c810", "LSI 53C810"],
  ["megasas", "MegaRAID SAS"],
  ["pvscsi", "VMware PVSCSI"],
];
const DISPLAY_WORDS = [
  ["", "Default"],
  ["std", "Standard VGA"],
  ["virtio", "VirtIO GPU"],
  ["qxl", "SPICE (qxl)"],
  ["vmware", "VMware compatible"],
  ["serial0", "Serial console"],
  ["none", "None"],
];
const WAIT_WORDS = {
  memory: "Memory",
  cores: "Processor cores",
  sockets: "Sockets",
  cpu: "Processor type",
  balloon: "Memory it can shrink to",
  machine: "Machine type",
  scsihw: "Disk controller",
  vga: "Display",
  ostype: "Operating system",
  name: "Name",
  onboot: "Start at boot",
  swap: "Swap",
  agent: "Guest agent",
  tablet: "Tablet pointer",
  numa: "NUMA",
  cpulimit: "Processor limit",
  hostname: "Name",
  features: "Features",
  nameserver: "DNS servers",
  searchdomain: "Search domain",
  bios: "Starts with",
};
const pickOne = (id, choices, now) => {
  const list = choices.some(([k]) => k === now) ? choices : [...choices, [now, now]];
  return `<select data-set="${id}">${list.map(([k, l]) => `<option value="${esc(k)}" ${k === now ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
};
const setText = (id, label, now, extra = "") =>
  `<label class="field"><span>${label}</span><input data-set="${id}" value="${esc(now ?? "")}" autocomplete="off" autocapitalize="none" spellcheck="false" ${extra}></label>`;
const setNumber = (id, label, now, extra = "") => `<label class="field"><span>${label}</span><input data-set="${id}" type="number" value="${now ?? ""}" ${extra}></label>`;
const setGb = (id, label, mb, extra = "") =>
  `<label class="field"><span>${label}</span><input data-set="${id}" data-gb="1" type="number" min="0" step="0.25" value="${mb === null || mb === undefined ? "" : mb / 1024}" ${extra}></label>`;
const setCheck = (id, label, on) => `<label class="createcheck"><input data-set="${id}" type="checkbox" ${on ? "checked" : ""}> ${label}</label>`;
const setPick = (id, label, choices, now) => `<label class="field"><span>${label}</span>${pickOne(id, choices, now)}</label>`;
function settingsPane(v) {
  const s = v.settings;
  if (!s) return `<p class="meta">Proxmox didn't return this guest's settings.</p>`;
  // What the form shows. Refreshes update v.settings but don't redraw the form, so changes are counted against this copy:
  // otherwise a field nobody touched here would be saved back over a change made elsewhere meanwhile (#56).
  S.setBase = { id: v.id, settings: { ...s } };
  const cpu = [...CPU_COMMON, ...(S.cpuTypes ?? []).filter((c) => !CPU_COMMON.some(([k]) => k === c)).map((c) => [c, c])];
  const common = `<h3 class="sethead">General</h3>
    ${setText("name", "Name", s.name, 'maxlength="63"')}
    <label class="field"><span>Notes</span><textarea data-set="notes" rows="3" maxlength="8000">${esc(s.notes)}</textarea></label>
    <div class="createrow">${setText("tags", "Tags, separated by spaces", s.tags)}${setNumber("startOrder", "Start order, if it matters", s.startOrder, 'min="1" max="999"')}</div>
    ${setCheck("onboot", "Start when its node starts", s.onboot)}
    ${setCheck("protection", "Protect from being deleted", s.protection)}`;
  const body =
    v.type === "qemu"
      ? `${common}
    <h3 class="sethead">Processor</h3>
    <div class="createrow">${setNumber("cores", "Cores", s.cores, 'min="1" max="128"')}${setNumber("sockets", "Sockets", s.sockets, 'min="1" max="4"')}</div>
    ${setPick("cpu", "Type", cpu, s.cpu)}
    <div class="createrow">${setNumber("cpuLimit", "Limit in cores, blank for none", s.cpuLimit, 'min="0" max="128" step="0.25"')}</div>
    ${setCheck("numa", "NUMA, for VMs that span physical processors", s.numa)}
    <h3 class="sethead">Memory</h3>
    <div class="createrow">${setGb("memoryMb", "Memory in GB", s.memoryMb, 'min="0.25"')}${setGb("balloonMb", "Can shrink to, in GB. Blank to stay fixed", s.balloonMb)}</div>
    <h3 class="sethead">System</h3>
    ${setPick("ostype", "Operating system", OS_WORDS, s.ostype)}
    ${setPick(
      "bios",
      "Starts with",
      [
        ["seabios", "BIOS"],
        ["ovmf", "UEFI"],
      ],
      s.bios,
    )}
    ${setPick("machine", "Machine type", MACHINE_WORDS, s.machine)}
    ${setPick("scsihw", "Disk controller", CONTROLLER_WORDS, s.scsihw)}
    ${setPick("display", "Display", DISPLAY_WORDS, s.display)}
    ${setCheck("agent", "The guest agent is installed inside it", s.agent)}
    ${setCheck("tablet", "Tablet pointer, so the mouse tracks in the console", s.tablet)}
    ${setCheck("acpi", "ACPI, so shutting down works from outside", s.acpi)}
    ${setCheck("kvm", "Hardware virtualization", s.kvm)}`
      : `${common}
    <h3 class="sethead">Processor and memory</h3>
    <div class="createrow">${setNumber("cores", "Cores", s.cores, 'min="1" max="128"')}${setNumber("cpuLimit", "Limit in cores, blank for none", s.cpuLimit, 'min="0" max="128" step="0.25"')}</div>
    <div class="createrow">${setGb("memoryMb", "Memory in GB", s.memoryMb, 'min="0.25"')}${setGb("swapMb", "Swap in GB", s.swapMb)}</div>
    <h3 class="sethead">Network names</h3>
    <div class="createrow">${setText("dns", "DNS servers, blank to copy the node", s.dns)}${setText("searchDomain", "Search domain", s.searchDomain)}</div>
    <h3 class="sethead">Features</h3>
    ${setCheck("nesting", "Nesting, needed for Docker and some newer systems", s.nesting)}
    ${setCheck("keyctl", "Keyctl, also needed for Docker in an unprivileged container", s.keyctl)}
    ${setCheck("fuse", "FUSE file systems", s.fuse)}
    <p class="meta">System: ${esc(s.system || "unknown")}. ${s.unprivileged ? "Unprivileged" : "Privileged"} container. These can't be changed after it's made.</p>`;
  return `<form id="setform" autocomplete="off">${body}<div class="setbar"><button type="button" class="btn" id="setundo" data-setundo="1" disabled>Undo changes</button><button type="button" class="btn primary" id="setsave" data-setsave="1" disabled>Save changes</button></div></form>
    <details class="upgroup"><summary>Technical details</summary><div class="raw">${Object.entries(v.tech)
      .map(([k, val]) => `<span>${esc(k)}</span><code>${esc(val)}</code>`)
      .join("")}</div></details>`;
}
function settingsChanges(v) {
  const out = {};
  const shown = S.setBase?.id === v.id ? S.setBase.settings : v.settings;
  document.querySelectorAll("#setform [data-set]").forEach((el) => {
    const key = el.dataset.set;
    const now = shown[key];
    let value = el.value;
    if (el.type === "checkbox") value = el.checked;
    else if (el.dataset.gb) value = el.value === "" ? null : Math.round(Number(el.value) * 1024);
    else if (el.type === "number") value = el.value === "" ? null : Number(el.value);
    else if (key === "tags")
      value = el.value
        .split(/[\s,;]+/)
        .filter(Boolean)
        .join(" ");
    else if (el.tagName === "TEXTAREA" || key === "name") value = el.value.trimEnd();
    if ((value ?? "") !== (now ?? "")) out[key] = value;
  });
  return out;
}
function settingsTouched() {
  const v = selected();
  if (!v?.settings) return;
  const n = Object.keys(settingsChanges(v)).length;
  $("#setsave").disabled = !n;
  $("#setundo").disabled = !n;
  $("#setsave").textContent = n ? `Save ${n} ${n === 1 ? "change" : "changes"}` : "Save changes";
}
function saveSettings() {
  const v = selected();
  const changes = settingsChanges(v);
  const name = changes.name;
  const taken = name && S.data.vms.find((g) => g.id !== v.id && g.name.toLowerCase() === name.toLowerCase());
  const go = () =>
    runAction("guest-settings", v.node, `Saving ${name ?? v.name}`, { ...guestBody(v), changes }, async () => {
      await refresh();
      await loadWaiting(v);
      renderDetail();
    });
  if (taken) return dialog(`<h3>That name's taken</h3><p>${esc(taken.name)} already exists. Pick another name.</p>${closeRow}`);
  // Proxmox saves this happily, then refuses to start the guest, so it's said here instead.
  const wanted = (changes.cores ?? v.settings.cores) * (changes.sockets ?? v.settings.sockets ?? 1);
  const has = S.data.nodes.find((n) => n.name === v.node)?.cores ?? 0;
  if (has && wanted > has)
    return dialog(
      `<h3>That's more than ${esc(v.node)} has</h3><p>${wanted} processor cores were asked for, and ${esc(v.node)} has ${has}. Proxmox wouldn't be able to start ${esc(v.name)}.</p>${closeRow}`,
    );
  const risky = ["bios", "machine", "scsihw"].filter((k) => k in changes);
  if (risky.length && !v.template) {
    // Say exactly which setting changes, from what to what, so "change it back" is something the person can do (ADR 0044).
    const LISTS = {
      bios: [
        "Starts with",
        [
          ["seabios", "BIOS"],
          ["ovmf", "UEFI"],
        ],
      ],
      machine: ["Machine type", MACHINE_WORDS],
      scsihw: ["Disk controller", CONTROLLER_WORDS],
    };
    const word = (k, value) => (LISTS[k][1].find(([x]) => x === (value ?? "")) ?? [value, value || "the default"])[1];
    const what = risky.map((k) => `${LISTS[k][0]}: ${word(k, v.settings[k])} to ${word(k, changes[k])}`).join(". ");
    return confirmAction(
      `Change how ${v.name} starts?`,
      `${what}. An installed system can stop starting after this, because it was set up for the old one. If it does, change it back to ${risky.map((k) => word(k, v.settings[k])).join(" and ")}.`,
      "Save changes",
      go,
      true,
    );
  }
  go();
}
async function loadWaiting(v) {
  if (v.type === "lxc" && !v.running) return;
  try {
    const { waiting } = await signal(`api/guest-waiting?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}`);
    const had = JSON.stringify(S.waiting?.[v.id] ?? []);
    S.waiting = { ...S.waiting, [v.id]: waiting };
    if (S.sel === v.id && had !== JSON.stringify(waiting) && S.tab !== "settings") renderDetail();
    else if (S.sel === v.id) drawWaiting(v);
  } catch {
    /* the next look asks again */
  }
}
function waitingWords(v) {
  const list = S.waiting?.[v.id] ?? [];
  if (!list.length) return "";
  const said = [
    ...new Set(list.map((w) => (w.key === "memory" ? `Memory, ${Number(w.next) / 1024} GB` : w.key === "cores" ? `Processor cores, ${w.next}` : (WAIT_WORDS[w.key] ?? "A hardware change")))),
  ];
  return `<div class="advice"><div><b>Waiting for a restart</b>${esc(said.join(". "))}. ${v.running ? "These apply the next time it's shut down and started." : "These apply when it next starts."}</div></div>`;
}
function drawWaiting(v) {
  const box = $("#vmwaiting");
  if (box) box.innerHTML = waitingWords(v);
}
function forceBios(id) {
  const v = S.data.vms.find((g) => g.id === id);
  if (!v.running) return startToBootMenu(id);
  confirmAction(
    `Restart ${v.name} into its boot menu?`,
    "It restarts right away, like pressing the reset button. Anything unsaved inside it is lost.",
    "Restart now",
    async () => {
      const state = $("#vncstate");
      const was = state?.textContent;
      if (state) state.textContent = "Restarting to the boot menu.";
      try {
        const res = await post("api/action/guest-boot-menu", { server: v.node, ...guestBody(v), confirm: String(v.id) });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error);
      } catch (err) {
        failDialog(`${v.name} didn't restart`, err);
      }
      if (state?.isConnected) state.textContent = was;
    },
    true,
  );
}
/** Goes straight to the console, because the menu is why they pressed the button. */
async function startToBootMenu(id) {
  const v = S.data.vms.find((g) => g.id === id);
  dialog(`<h3>Starting ${esc(v.name)}</h3><p>BossMox is getting it to the boot menu, then opens the console.</p>`);
  try {
    const res = await post("api/action/guest-boot-menu", { server: v.node, ...guestBody(v), confirm: String(v.id) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    closeDialog();
    await refresh();
    renderDetail();
    openConsole(v.id);
  } catch (err) {
    failDialog(`${v.name} didn't start`, err);
  }
}
const discName = (disc) => (disc === "" ? "Empty" : disc === "cdrom" ? "The node's own disc drive" : disc.split("/").pop());
/** Every disc drive a VM has (ADR 0026). With none, the usual ide2 drive can still be given a disc. */
function discSection(v) {
  const drives = v.discDrives ?? [];
  if (!drives.length) return v.discLocked ? "" : `<div class="hwhead"><h3>Disc drive</h3><button class="btn" data-gdisc="ide2">Change disc</button></div><div class="snap"><div>Empty</div></div>`;
  return `<div class="hwhead"><h3>${drives.length > 1 ? "Disc drives" : "Disc drive"}</h3></div>${drives.map((d) => `<div class="snap"><div>${esc(discName(d.disc))}<small>${esc(d.slot)}</small></div><div class="actions"><button class="btn" data-gdisc="${esc(d.slot)}">Change disc</button></div></div>`).join("")}`;
}
async function askGuestDisc(slot = "ide2") {
  const v = selected();
  S.discSlot = slot;
  const now = (v.discDrives ?? []).find((d) => d.slot === slot)?.disc ?? v.disc;
  let discs;
  try {
    discs = (await planFor(v)).installers;
  } catch (err) {
    return failDialog("Couldn't list the discs", err);
  }
  const known = discs.some((d) => d.volid === now);
  dialog(`<h3>Change the disc in ${esc(v.name)}${(v.discDrives ?? []).length > 1 ? `, ${esc(slot)}` : ""}</h3>
    <label class="field restartname"><span>Installer disc</span><select id="gdisc"><option value="">No disc</option>${now && !known ? `<option value="${esc(now)}" selected>${esc(discName(now))}</option>` : ""}${discs.map((d) => `<option value="${esc(d.volid)}" ${d.volid === now ? "selected" : ""}>${esc(d.label)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-gdiscgo="1">Save</button></div>`);
}

/* Getting an installer disc onto a server from a web address */
function askDisc() {
  const server = $("#cserver").value;
  const stores = S.createPlan?.mediaStorages ?? [];
  if (!stores.length) return noPlaceFor("Nowhere to keep a disc", server, "iso");
  dialog(`<h3>Add an installer disc</h3><p>${esc(server)} downloads it directly, so this doesn't use your own connection. Paste the address of an .iso file.</p>
    <p class="loginerr" id="discerr" hidden></p>
    <label class="field restartname"><span>Web address</span><input id="discurl" type="url" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field restartname"><span>Keep it on</span><select id="discstore">${stores.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-discgo="1">Download</button></div>`);
  $("#discurl").focus();
}
function downloadDisc() {
  const url = $("#discurl").value.trim();
  const server = $("#cserver").value;
  if (!/^https:\/\/\S+\.iso$/i.test(url)) {
    const e = $("#discerr");
    e.textContent = "Use an address that starts with https and ends in .iso.";
    e.hidden = false;
    return;
  }
  const kind = $("#ckind").value;
  runAction("disc-download", server, "Downloading the disc", { url, storage: $("#discstore").value }, () => loadCreate(server, kind));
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

/* Events */
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  const d = t.dataset;
  if (d.open) return openWin(d.open);
  if (d.close === "terminal") {
    if (term && !term.done) {
      return confirmAction("Close this window?", "If updates are installing, closing may interrupt them. Close it only if the install has finished.", "Close anyway", closeTerminal);
    }
    return closeTerminal();
  }
  if (d.close === "console") closeVnc();
  if (d.close) {
    wins[d.close].remove();
    delete wins[d.close];
    return renderTasks();
  }
  if (d.min) {
    wins[d.min].classList.add("hidden");
    return renderTasks();
  }
  if (d.noticex) {
    const n = readNotices();
    saveNotices({ ...n, dismissed: [...n.dismissed, d.noticex] });
    return renderHealth();
  }
  if (d.noticetoggle) {
    const n = readNotices();
    saveNotices({ ...n, collapsed: !n.collapsed });
    return renderHealth();
  }
  if (d.urange) {
    S.usageRange = d.urange;
    if (wins.vms) renderDetail();
    if (wins.monitor) renderServerDetail();
    return;
  }
  if (d.lineup) {
    closeDeskMenu();
    saveIconSpots({});
    return layoutIcons();
  }
  if (d.noticerestore) {
    saveNotices({ ...readNotices(), dismissed: [], collapsed: false });
    return renderHealth();
  }
  if (d.server) {
    openWin("monitor");
    return pickServer(d.server);
  }
  if (d.dlg) {
    const run = d.dlg === "ok" ? S.pending : null;
    const after = S.taskRunning ? null : S.afterTask;
    S.pending = null;
    S.afterTask = null;
    closeDialog();
    if (run) run();
    else if (after) after();
    return;
  }
  if (d.restartserver) return openRunStart("restart", d.restartserver);
  // Shut down a node (ADR 0045): the same plan as a restart, and the node stays off.
  if (d.shutdownserver) return openRunStart("shutdown", d.shutdownserver);
  if (d.moveback) {
    closeDialog();
    return askMoveBack(d.moveback);
  }
  if (d.emptynode) return openEmptyNode(d.emptynode);
  if (d.maint) {
    const [on, server] = [d.maint.slice(0, d.maint.indexOf(":")), d.maint.slice(d.maint.indexOf(":") + 1)];
    return askMaintenance(server, on === "on");
  }
  if (d.maintgo) {
    const on = d.maintgo.startsWith("on:");
    const server = d.maintgo.slice(d.maintgo.indexOf(":") + 1);
    const confirm = $("#rname")?.value ?? "";
    return runAction(on ? "maintenance-on" : "maintenance-off", server, on ? `Putting ${server} in maintenance` : `Ending maintenance on ${server}`, { confirm }, () =>
      loadMoves().then(() => loadServer()),
    );
  }
  if (d.emptygo) {
    t.disabled = true;
    const server = d.emptygo;
    return startMoves("move-off", server)
      .then((id) => followMoves(id, `Emptying ${server}`))
      .catch((err) => dialog(`<h3>Nothing moved</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`));
  }
  if (d.taskleave || d.forceoff) {
    // Whatever is running carries on in Proxmox. BossMox just stops following it.
    S.taskToken++;
    S.taskRunning = false;
    S.afterTask = null;
    if (d.forceoff) return askPower("stop", +d.forceoff);
    closeDialog();
    return refresh();
  }
  if (d.guestdelete) return askGuestDelete(+d.guestdelete);
  if (d.guestdeletego) {
    t.disabled = true;
    return guestDelete(+d.guestdeletego);
  }
  if (d.createnew) return createGuest();
  if (d.console) return openConsole(+d.console);
  if (d.nodeconsole) return openNodeConsole(d.nodeconsole);
  if (d.vnccad) return vnc?.sendCtrlAltDel();
  if (d.bootmenu) return forceBios(+d.bootmenu);
  if (d.setsave) return saveSettings();
  if (d.setundo) return renderDetail();
  if (d.gdisc) return askGuestDisc(d.gdisc === "1" ? "ide2" : d.gdisc);
  if (d.gdiscgo) {
    const v = selected();
    return runAction("guest-disc", v.node, `Changing the disc in ${v.name}`, { ...guestBody(v), slot: S.discSlot ?? "ide2", disc: $("#gdisc").value }, after);
  }
  if (d.discadd) return askDisc();
  if (d.discgo) return downloadDisc();
  if (d.taskview) return viewTask(d.tasknode, d.taskview);
  if (d.tasklog) {
    S.tlNode = d.tasklog;
    openWin("tasklog");
    return drawTaskLog();
  }
  if (d.tlnode) {
    S.tlNode = d.tlnode;
    return drawTaskLog();
  }
  if (d.tlmore) return moreTasks();
  if (d.netserver) {
    S.netServer = d.netserver;
    return loadNetwork();
  }
  if (d.bktab) {
    S.bkTab = d.bktab;
    return drawBackups();
  }
  if (d.bknow) return askBackupNow(+d.bknow);
  if (d.bkgo) return backupNow(+d.bkgo);
  if (d.bkrestore) return askBackupRestore(d.bkrestore);
  if (d.bkcopy) return restoreCopy();
  if (d.bkreplace) return askBackupReplace();
  if (d.bkreplacego) {
    t.disabled = true;
    return restoreReplace();
  }
  if (d.bkdelete) return askBackupDelete(d.bkdelete);
  if (d.jobadd) return askSchedule();
  if (d.openstore) {
    closeDialog();
    return openWin("storage");
  }
  if (d.protect) return askProtect();
  if (d.protectgo) return saveProtect();
  if (d.stadd) return askAddShare();
  if (d.stscan) return scanShares();
  if (d.stsave) return saveShare();
  if (d.stedit) return askEditStorage(d.stedit);
  if (d.stuses) return saveUses();
  if (d.setupstart) return askSetup();
  if (d.setup) {
    if (d.setup === "share") return askAddShare(d.setupval);
    if (d.setup === "where") S.setup.where = d.setupval;
    if (d.setup === "purpose") {
      S.setup.name = $("#setupname")?.value.trim() || S.setup.name;
      if (!S.setup.named || Object.values(POOL_NAMES).includes(S.setup.name)) S.setup.name = POOL_NAMES[d.setupval];
      S.setup.purpose = d.setupval;
    }
    return drawSetup();
  }
  if (d.setupnext) return setupSummary();
  if (d.setupback) return drawSetup();
  if (d.setupgo) return setupGo();
  if (d.pooldel) return askPoolDelete(d.pooldel);
  if (d.pooldelgo) {
    const id = S.poolDelete;
    const node = S.poolDeleteNode;
    return runAction("pool-delete", node, `Deleting ${id}`, { storage: id, confirm: id }, async () => {
      await loadDisks(node);
      await afterStorage();
    });
  }
  if (d.checknow) {
    t.disabled = true;
    return (async () => {
      const res = await post("api/action/update-check-now", { server: onlineNodes()[0] });
      if (!res.ok) throw new Error((await res.json()).error);
      await refresh();
      S.healthAgain = true;
      if (wins.health) await loadHealthCheck();
      const avail = S.data?.update?.available;
      if (avail)
        return dialog(
          `<h3>BossMox ${esc(avail.version)} is available</h3><p>Updating keeps your settings and doesn't touch your guests.</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn primary" data-bmupdate="1">How to update</button></div>`,
        );
      if (wins.health) return;
      dialog(`<h3>BossMox is up to date</h3>${closeRow}`);
    })().catch((err) => dialog(`<h3>BossMox couldn't check</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`));
  }
  if (d.bmupdate) {
    const u = S.data?.update;
    if (!u?.available) return;
    // The update script looks for the BossMox VM on the node it runs on, so it has to run where that VM is.
    const home = S.data.vms.filter((v) => v.name === "bossmox");
    const first = home.length === 1 && onlineNodes().includes(home[0].node) ? home[0].node : null;
    const where = first ? `on ${esc(first)}, the node that holds the BossMox VM` : "on the node that holds the BossMox VM";
    return dialog(`<h3>Update to BossMox ${esc(u.available.version)}</h3>
      <p>Run this as root ${where}, in its console or over SSH. It downloads the new version, checks it, and restarts BossMox. Your settings stay, your guests aren't touched, and if the new version doesn't start, the old one comes back. Anyone signed in is signed out once.</p>
      <pre class="tasklog whole updcmd">${esc(u.command)}</pre>
      <p class="meta"><a href="${esc(u.available.url)}" target="_blank" rel="noopener noreferrer">What's new in ${esc(u.available.version)}</a></p>
      ${first ? `<p class="meta">Update now opens ${esc(first)}'s console here with the command typed in. Press Enter, then type y when it asks.</p>` : ""}
      <div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn ${first ? "" : "primary"}" data-copyupdate="1">Copy the command</button>${first ? `<button class="btn primary" data-updnow="${esc(first)}">Update now</button>` : ""}</div>`);
  }
  if (d.updnow) {
    const cmd = S.data?.update?.command;
    if (!cmd) return;
    closeDialog();
    return openNodeConsole(d.updnow, cmd);
  }
  if (d.copyupdate) {
    const cmd = S.data?.update?.command ?? "";
    // The clipboard needs a secure page and permission; when it says no, the command is selected for Ctrl+C.
    const select = () => {
      const r = document.createRange();
      r.selectNodeContents($("#dialog .updcmd"));
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      t.textContent = "Selected: press Ctrl+C";
    };
    if (!navigator.clipboard) return select();
    navigator.clipboard.writeText(cmd).then(() => (t.textContent = "Copied"), select);
    return;
  }
  if (d.updatecheck) {
    const on = d.updatecheck === "on";
    const after = async () => {
      await refresh();
      if (wins.health) {
        S.healthAgain = true;
        await loadHealthCheck();
      }
    };
    return on
      ? confirmAction(
          "Check for BossMox updates?",
          "Every 6 hours BossMox asks GitHub whether a newer version is out, and tells you if there is. It never installs anything by itself. GitHub sees this BossMox's internet address when it asks.",
          "Check for updates",
          () => runAction("preferences-set", onlineNodes()[0], "Saving", { updateCheck: true }, after),
        )
      : confirmAction(
          "Stop checking for updates?",
          "BossMox will stop asking GitHub for new versions, for everyone who uses it, so it won't tell you when one is out. You can turn the check back on in the health check.",
          "Stop checking",
          () => runAction("preferences-set", onlineNodes()[0], "Saving", { updateCheck: false }, after),
        );
  }
  if (d.backupselsewhere) {
    const on = d.backupselsewhere === "on";
    const after = async () => {
      await refresh();
      if (wins.backups) await loadBackups();
      if (wins.health) {
        S.healthAgain = true;
        await loadHealthCheck();
      }
    };
    return on
      ? confirmAction(
          "Stop warning about backup schedules?",
          "Use this if your guests are backed up by something Proxmox doesn't know about, such as Veeam, a script or another backup server. BossMox stops warning about guests without a Proxmox backup schedule, for everyone who uses it, in every browser. Failed Proxmox backups are still reported, and you can turn the warnings back on any time.",
          "Stop the warnings",
          () => runAction("preferences-set", onlineNodes()[0], "Saving", { backupsElsewhere: true }, after),
        )
      : confirmAction("Check backup schedules again?", "BossMox will warn again about any guest that isn't on a Proxmox backup schedule, for everyone who uses it.", "Check schedules again", () =>
          runAction("preferences-set", onlineNodes()[0], "Saving", { backupsElsewhere: false }, after),
        );
  }
  if (d.movefix) return moveFix();
  if (d.keepaddr) return confirmKeepAddress();
  if (d.hapolicy) {
    return confirmAction(
      "Have HA move its guests before a node restarts?",
      "Proxmox's HA shutdown policy changes to Migrate for the whole cluster. When a node shuts down or restarts, from Proxmox or by hand, the guests HA manages move to another node first, and come back after. A guest that can't move holds up the shutdown.",
      "Turn it on",
      () =>
        runAction("recommended-set", onlineNodes()[0], "Saving", { id: "ha-shutdown", on: true, choice: "" }, async () => {
          S.healthChecks = null;
          S.healthAgain = true;
          await loadHealthCheck();
        }),
    );
  }
  if (d.leftover) {
    S.leftoverKeep = new Set();
    return drawLeftover();
  }
  if (d.logo) return removeLeftover();
  if (d.mfnet) {
    S.moveFix.net = d.mfnet;
    const c = S.recommended?.find((x) => x.id === "move-network")?.choices?.find((x) => x.value === d.mfnet);
    // A network that also carries storage starts with the limit on.
    if (c?.storage) Object.assign(S.moveFix, { limitOn: true, speed: S.moveFix.speed === "50" ? "250" : S.moveFix.speed });
    return drawMoveFix();
  }
  if (d.mfgo) return applyMoveFix();
  if (d.setsw) {
    const s = S.recommended?.find((x) => x.id === d.setsw);
    if (!s) return;
    return askSetting(s.id, !s.on, S.setChoice[s.id] ?? s.choice ?? "");
  }
  if (d.setagain) {
    S.recommended = null;
    drawSettings();
    return loadSettings();
  }
  if (d.hcx) {
    hcSaveDismissed([...hcDismissed(), d.hcx]);
    return drawHealthCheck();
  }
  if (d.hcback) {
    hcSaveDismissed([]);
    return drawHealthCheck();
  }
  if (d.haswitch) return askHa(Number(d.haswitch));
  if (d.haoff) {
    const g = (S.haList ?? []).find((x) => x.id === Number(d.haoff));
    if (!g) return;
    return confirmAction(`Stop protecting ${g.name}?`, `HA won't restart ${g.name} on another node any more if ${g.node} fails. It keeps running where it is.`, "Stop protecting", () =>
      runAction("ha-unprotect", g.node, `Stop protecting ${g.name}`, { id: g.id }, () => loadSettings()),
    );
  }
  if (d.harecover) return askHaRecover(Number(d.harecover), d.hanode);
  if (d.haeject) {
    closeDialog();
    S.sel = Number(d.haeject);
    S.tab = "settings";
    return renderDetail();
  }
  if (d.alsetup) return openAlertsSetup();
  if (d.algo) return saveAlerts();
  if (d.altest) return sendAlertTest();
  if (d.alyes) return confirmAlerts(true);
  if (d.alno) return confirmAlerts(false);
  if (d.emconnect) return connectOutlook();
  if (d.emcancel) return cancelOutlook();
  if (d.aloff)
    return confirmAction(
      "Turn off alerts?",
      `BossMox removes the alert target and rule it added in Proxmox. Anything set up outside BossMox stays.${S.email?.account ? ` BossMox also forgets the Outlook sign-in for ${S.email.account}.` : ""}`,
      "Turn off",
      () => runAction("alerts-remove", onlineNodes()[0], "Turning off alerts", {}, () => loadSettings()),
    );
  if (d.tbsetup) return openTieBreakerSetup();
  if (d.tbgo) return startTieBreaker();
  if (d.tbwatch) return watchTieBreaker();
  if (d.tbconsole) return openTieBreakerConsole();
  if (d.tbverify) return verifyTieBreaker();
  if (d.tbcopy) {
    const text = (S.tieBreaker?.view?.lines ?? []).join("\n");
    navigator.clipboard?.writeText(text).then(
      () => {
        e.target.textContent = "Copied";
      },
      () => {
        e.target.textContent = "Select and copy";
      },
    );
    return;
  }
  if (d.hbsetup) return openHeartbeatSetup();
  if (d.hbgo) return startHeartbeat();
  if (d.hbwatch) return watchHeartbeat();
  if (d.hcagain) {
    S.healthChecks = null;
    S.healthAgain = true;
    drawHealthCheck();
    return loadHealthCheck();
  }
  if (d.hcupdates) {
    openWin("monitor");
    pickServer(d.hcupdates);
    S.serverTab = "updates";
    return renderServerDetail();
  }
  if (d.hcadd) {
    openWin("storage");
    return askSetup();
  }
  if (d.hcstore !== undefined) {
    if (d.hcstore) S.storeNode = d.hcstore;
    openWin("storage");
    return drawStore();
  }
  if (d.hcboot) {
    const ids = d.hcboot.split(",").map(Number);
    const names = ids.map((id) => S.data?.vms.find((v) => v.id === id)?.name).filter(Boolean);
    return confirmAction(
      `Start ${names.length === 1 ? names[0] : `${names.length} guests`} at boot?`,
      `${names.join(", ")} will start by themselves whenever ${names.length === 1 ? "its node" : "their nodes"} start, after a power cut or an update restart. Nothing changes while ${names.length === 1 ? "it's" : "they're"} running now.`,
      "Start at boot",
      () =>
        runAction("boot-on", onlineNodes()[0], "Saving", { guests: ids.join(",") }, async () => {
          await refresh();
          await loadHealthCheck();
        }),
    );
  }
  if (d.snapfix) {
    const v = S.data?.vms.find((g) => g.id === +d.snapfix);
    if (!v) return;
    return confirmAction(
      `Make snapshots work for ${v.name}?`,
      `BossMox converts ${v.name}'s disks to a format that can be snapshotted, on the same storage. It takes about a minute for every few GB, and ${v.name} stays shut down until it's done. Make a backup first if it holds anything you can't lose.`,
      "Convert its disks",
      () =>
        runAction("snapshot-fix", v.node, `Converting ${v.name}'s disks`, { ...guestBody(v), confirm: String(v.id) }, async () => {
          delete S.snapSupport[v.id];
          await refresh();
          await checkSnapshots(v);
          renderDetail();
        }),
    );
  }
  if (d.agenton) {
    const v = S.data?.vms.find((g) => g.id === +d.agenton);
    if (!v) return;
    return confirmAction(
      `Turn on the guest agent setting for ${v.name}?`,
      `It takes effect after ${v.name} is shut down and started again. The agent itself still has to be installed inside it.`,
      "Turn it on",
      () => runAction("guest-settings", v.node, `Saving ${v.name}`, { ...guestBody(v), changes: { agent: true } }, refresh),
    );
  }
  if (d.poolopen) {
    S.openPools ??= new Set();
    const key = `${S.storeNode}/${d.poolopen}`;
    if (S.openPools.has(key)) S.openPools.delete(key);
    else S.openPools.add(key);
    return drawStore();
  }
  if (d.itemdelete) return askItemDelete(d.itempool, d.itemdelete);
  if (d.itemupload) {
    const node = S.storeNode;
    return askUpload(node, [d.itemupload], () => loadStorageMap(node));
  }
  if (d.noplace && S.noPlace) {
    const { id, uses } = S.noPlace;
    return runAction("storage-edit", onlineNodes()[0], `Letting ${id} hold more`, { id, uses }, afterStorage);
  }
  if (d.stremove) return askRemoveStorage(d.stremove);
  if (d.stremovego) {
    t.disabled = true;
    return runAction("storage-remove", onlineNodes()[0], `Removing ${d.stremovego}`, { id: d.stremovego, confirm: d.stremovego }, afterStorage);
  }
  if (d.diskhealth) return showDiskHealth(d.diskhealth);
  if (d.diskwipe) return askWipe(d.diskwipe);
  if (d.diskwipego) {
    t.disabled = true;
    const node = S.storeNode;
    return runAction("disk-wipe", node, `Wiping ${S.editDisk}`, { disk: S.editDisk, confirm: "erase" }, async () => {
      await loadDisks(node);
      await loadStorageMap(node);
    });
  }
  if (d.diskmake) return askMakeStorage();
  if (d.mkgo) return makeStorage();
  if (d.jobsave) return saveSchedule();
  if (d.jobtoggle) return toggleSchedule(d.jobtoggle);
  if (d.jobdelete) return askScheduleDelete(d.jobdelete);
  if (d.power) return askPower(d.power, d.guest ? +d.guest : S.sel);
  if (d.diskgrow) return askGrow(d.diskgrow);
  if (d.growgo) return growDisk();
  if (d.diskadd) return askAddDisk();
  if (d.diskaddgo) return addDisk();
  if (d.diskremove) return askRemoveDisk(d.diskremove);
  if (d.diskremovego) {
    t.disabled = true;
    return removeDisk(d.diskremovego);
  }
  if (d.nicadd) return askAddNic();
  if (d.nicaddgo) return addNic();
  if (d.nicremove) return askRemoveNic(d.nicremove);
  if (d.addrchange) return askAddress(d.addrchange);
  if (d.addrgo) return changeAddress(d.addrgo);
  if (d.clone) return askClone(+d.clone);
  if (d.clonego) return cloneGuest(+d.clonego);
  if (d.maketemplate) return askTemplate(+d.maketemplate);
  if (d.templatego) {
    t.disabled = true;
    return makeTemplate(+d.templatego);
  }
  if (d.discupload) return askUpload();
  if (d.uploadgo) return startUpload();
  if (d.tmpladd) return askDownloadTemplate();
  if (d.tmplgo) return downloadTemplate();
  if (d.snaptake) return askSnapshot();
  if (d.snapsave) return saveSnapshot();
  if (d.snaprestore) return askRestore(d.snaprestore);
  if (d.snapback) {
    t.disabled = true;
    return doRestore(d.snapback);
  }
  if (d.snapdelete) return askDeleteSnapshot(d.snapdelete);
  if (d.move) return startMove(+d.move);
  if (d.movego) {
    const { v } = S.move;
    const target = $("#mtarget").value;
    S.move = null;
    return runAction("move-guest", v.node, `Moving ${v.name} to ${target}`, { guest: String(v.id), name: v.name, type: v.type, target, confirm: String(v.id) }, () => refresh());
  }
  if (d.rolling) return openRunStart("update");
  if (d.pvenote) return d.pvenote === "ended" ? openWin("health") : openRunStart("update");
  if (d.upgrade) return openUpgrade();
  if (d.help && d.helpat) return toggleHelp(d.helpat);
  if (d.helpdoc) return drawHelpApp(d.helpdoc);
  if (d.helpapp) {
    closeDialog();
    S.helpDoc = d.helpapp;
    openWin("help");
    return drawHelpApp(d.helpapp);
  }
  if (d.upgradecheck) return startUpgradeCheck();
  if (d.runupgrade) return openRunStart("upgrade");
  if (d.runupgradeone) return openRunStart("upgrade", "", d.runupgradeone);
  if (d.upfix === "lvm") return askLvmFix();
  if (d.uppin) return askPin(d.uppin);
  if (d.upsrcback) return askSourcesBack(d.upsrcback);
  // One path for upgrading a node (ADR 0044): a node a stopped run left switched is finished by a run of one node.
  if (d.upnode) return openRunStart("upgrade", "", d.upnode);
  if (d.upsrcbackgo) return runUpgradeFix("upgrade-sources-undo", d.upsrcbackgo, { confirm: $("#rname").value.trim() }, `Putting the old sources back on ${d.upsrcbackgo}`, false);
  if (d.uplvmgo) return runUpgradeFix("upgrade-fix-lvm", onlineNodes()[0], { confirm: $("#rname").value.trim() }, "Turning off autoactivation on every node", true);
  if (d.uppingo) return runUpgradeFix("upgrade-pin", d.uppingo, { confirm: $("#rname").value.trim() }, `Pinning port names on ${d.uppingo}`, false);
  if (d.runstart) {
    t.disabled = true;
    return startRun();
  }
  if (d.runagain) {
    const [, kind, server, only, keep] = d.runagain.split(":");
    return openRunStart(kind, server, only, keep ? Number(keep) : undefined);
  }
  if (d.runopen) return openRun();
  if (d.runclose) {
    S.runView = (S.runView ?? 0) + 1;
    return closeDialog();
  }
  // The move speed limit lives in Settings: the run window closes first, the run carries on (ADR 0045, A8).
  if (d.runsettings) {
    S.runView = (S.runView ?? 0) + 1;
    closeDialog();
    return openWin("settings");
  }
  if (d.runstop) {
    t.disabled = true;
    // Any node's name will do: while every node restarts there may be no online one (design review M6).
    return post("api/action/run-stop", { server: onlineNodes()[0] ?? S.data?.nodes?.[0]?.name ?? "" })
      .then(async (res) => (res.ok ? null : Promise.reject(new Error((await res.json()).error))))
      .catch((err) => dialog(`<h3>It didn't stop</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`));
  }
  if (d.movestop) {
    t.disabled = true;
    return stopMoves(d.movestop).catch((err) => dialog(`<h3>The moves didn't stop</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`));
  }
  if (d.backup) {
    const server = d.backup;
    const ids = (S.restart?.guests ?? []).map((v) => v.id).join(",");
    const storage = $("#rstore").value;
    return confirmAction(
      `Back up ${S.restart.guests.length} on ${server}?`,
      `This saves a copy to ${storage}. They stay running, though they may feel slower while it runs.`,
      `Back up to ${storage}`,
      () => runAction("back-up-guests", server, `Backing up ${server}`, { guests: ids, storage }, () => openRunStart(S.runStart?.kind === "shutdown" ? "shutdown" : "restart", server)),
    );
  }
  if (d.channel && d.channelserver) {
    const server = d.channelserver;
    const free = d.channel === "free";
    const line = free
      ? "Proxmox's free channel gets the same software as the paid one, sooner and with less testing. Proxmox suggests it for testing and non-production use, and a subscription for production. BossMox turns the paid sources off, without deleting them, and then checks for updates."
      : "This node has an active subscription, so it can use Proxmox's tested enterprise channel. BossMox turns the free sources off, without deleting them, and then checks for updates.";
    return confirmAction(`${CHANNEL_WORDS[d.channel]} on ${server}?`, line, CHANNEL_WORDS[d.channel], () =>
      runAction("update-channel", server, `Switching ${server} to the ${d.channel} channel`, { channel: d.channel }),
    );
  }
  if (d.channelall === "free") return freeChannelEverywhere();
  if (d.check) {
    const server = d.check;
    return confirmAction(`Check ${server} for updates?`, "This only looks for new updates. It doesn't install anything.", `Check ${server}`, () =>
      runAction("check-updates", server, `Checking ${server} for updates`),
    );
  }
  // Install updates on one node is a run of that node alone (ADR 0045): moves, install, restart if needed, guests home.
  if (d.install) return openRunStart("update", "", d.install);
  // Proxmox's updater window, only where the run can't be used (Rocky 2026-12-03: "keep it for those two cases").
  // The restart a one-node update left (ADR 0045): its own confirm, saying BossMox goes away with the node (R15).
  if (d.rebootnow) return confirmRestartNow(d.rebootnow);
  if (d.rebootgo) return runAction("restart-now", d.rebootgo, `Restarting ${d.rebootgo}`, { confirm: "reboot" }, () => refresh());
  if (d.startleft) {
    const server = d.startleft;
    const l = S.moves?.leftOff?.[server];
    if (!l) return;
    return confirmAction(
      `Start ${l.guests.length === 1 ? l.guests[0].name : `these ${l.guests.length} guests`}?`,
      `${l.guests.map((g) => g.name).join(", ")} on ${server}. Each is started and BossMox waits until Proxmox shows it running.`,
      "Start",
      () => runAction("start-left-off", server, "Starting", { confirm: server }, () => refresh()),
    );
  }
  if (d.updaterwin) {
    const server = d.updaterwin;
    return confirmAction(
      `Open Proxmox's updater on ${server}?`,
      "It opens the node's own console, where you log in at its prompt and install by hand. It installs only: it doesn't move any guests off the node, and it doesn't restart it. Anything that needs a restart waits until you restart the node yourself.",
      `Open the updater for ${server}`,
      () => openTerminal(server),
    );
  }
  if (d.servertab) {
    S.serverTab = d.servertab;
    return renderServerDetail();
  }
  if (d.vm) {
    S.sel = +d.vm;
    S.tab = "overview";
    S.filter = "all";
    // Shown in the list too, whatever node or type was picked. Not saved: the stored type is used again on the next page load.
    S.vmNode = "";
    S.vmType = "all";
    S.q = "";
    openWin("vms");
    return render("vms");
  }
  if (d.pick) {
    S.sel = +d.pick;
    S.tab = "overview";
    renderList();
    return renderDetail();
  }
  if (d.filter) {
    S.filter = d.filter;
    return refilter();
  }
  if (d.tab) {
    S.tab = d.tab;
    return renderDetail();
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "setupconfirm") $("#setupgo").disabled = e.target.value.trim().toLowerCase() !== "erase";
  if (e.target.id === "pooldelconfirm") $("#pooldelgo").disabled = e.target.value.trim() !== S.poolDelete;
  if (e.target.id === "setupname" && S.setup) {
    S.setup.name = e.target.value.trim();
    S.setup.named = true;
  }
});
document.addEventListener("change", (e) => {
  if (e.target.dataset?.lokeep !== undefined) {
    S.leftoverKeep ??= new Set();
    if (e.target.checked) S.leftoverKeep.delete(e.target.dataset.lokeep);
    else S.leftoverKeep.add(e.target.dataset.lokeep);
    return drawLeftover();
  }
  if (e.target.id === "mflimit" || e.target.id === "mfspeed") {
    if (e.target.id === "mflimit") S.moveFix.limitOn = e.target.checked;
    else S.moveFix.speed = e.target.value;
    return drawMoveFix();
  }
  if (e.target.dataset?.setpick) {
    const id = e.target.dataset.setpick;
    S.setChoice[id] = e.target.value;
    // Already on: a new pick is a change of its own, so it asks too. Off: it's what the switch will use.
    if (S.recommended?.find((x) => x.id === id)?.on) askSetting(id, true, e.target.value);
    return;
  }
  if (e.target.id === "vmnode") {
    S.vmNode = e.target.value;
    return refilter();
  }
  if (e.target.id === "vmtype" || e.target.id === "vmsort") {
    if (e.target.id === "vmtype") S.vmType = e.target.value;
    else S.vmSort = e.target.value;
    saveGuestListPref(e.target.id === "vmtype" ? "type" : "sort", e.target.value);
    return refilter();
  }
  if (e.target.id === "alkind") return openAlertsSetup(e.target.value);
  if (e.target.dataset?.keepagain) {
    // For this run only (ADR 0044): plan again with it, nothing saved, so nothing to ask first.
    const [, kind, server, only] = e.target.dataset.keepagain.split(":");
    const keepFreePct = Number(e.target.value);
    // Each guest's choice is only in the window, so it's kept and put back (#74).
    const picked = [...document.querySelectorAll("[data-vmchoice]")].map((x) => [x.dataset.vmchoice, x.value]);
    return openRunStart(kind, server, only, keepFreePct).then(() => {
      for (const [id, value] of picked) {
        const x = document.querySelector(`[data-vmchoice="${id}"]`);
        if (x) x.value = value;
      }
    });
  }
  if (e.target.dataset?.bkwarn) {
    const line = e.target.closest("#dialog")?.querySelector(".warnline");
    if (line) line.textContent = backupWarning(e.target.dataset.bkwarn, e.target.value);
  }
  if (e.target.dataset?.setupdisk && S.setup) {
    if (e.target.checked) S.setup.devices.add(e.target.dataset.setupdisk);
    else S.setup.devices.delete(e.target.dataset.setupdisk);
  }
  if (e.target.closest?.("#setform")) settingsTouched();
  if (e.target.id === "stnode") {
    S.storeNode = e.target.value;
    drawStore();
    loadDisks(S.storeNode);
    loadStorageMap(S.storeNode);
  }
  if (e.target.id === "sharekind") $("#smbfields").hidden = e.target.value !== "smb";
  if (e.target.id === "mkkind" || e.target.closest?.("#mkdisks")) drawMakeChoices();
  if (e.target.id === "tlshow") {
    S.tlShow = e.target.value;
    drawTaskLog();
  }
  if (e.target.id === "ckind" || e.target.id === "cserver") loadCreate($("#cserver").value, $("#ckind").value);
});
document.addEventListener("input", (e) => {
  if (e.target.id === "rname") {
    $("#rgo").disabled = e.target.value.trim().toLowerCase() !== (e.target.dataset.word ?? "reboot");
  }
  if (e.target.closest?.("#setform")) settingsTouched();
  if (e.target.id === "tlq") {
    S.tlQ = e.target.value;
    drawTaskLog();
  }
  if (e.target.id === "vmq") {
    S.q = e.target.value;
    refilter();
  }
});

/* Look picker: remembered per browser */
const LOOKS = [
  ["daylight", "Daylight"],
  ["dusk", "Dusk"],
  ["workbench", "Workbench"],
];
function setLook(k) {
  if (!["daylight", "dusk", "workbench"].includes(k)) k = "daylight";
  document.documentElement.dataset.look = k;
  try {
    localStorage.setItem("bossmox-look", k);
  } catch {
    /* still works, just not remembered */
  }
  $("#lookpick").value = k;
}
$("#looks").insertAdjacentHTML("beforeend", `<select id="lookpick" aria-label="Look">${LOOKS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>`);
$("#lookpick").addEventListener("change", (e) => setLook(e.target.value));

function tick() {
  $("#clock").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/* Signing in */
const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-BossMox": "1" }, body: JSON.stringify(body) });
let challenge = null;
let polling = null;

function showError(text) {
  const e = $("#loginerr");
  e.hidden = !text;
  e.textContent = text || "";
}
function setStep(two) {
  $("#stepone").hidden = two;
  $("#steptwo").hidden = !two;
  $("#lcode").required = two;
  $("#luser").required = !two;
  $("#lpass").required = !two;
  $("#lgo").textContent = two ? "Confirm" : "Sign in";
  $("#loginsub").textContent = two ? "Your account uses two-factor sign-in." : "BossMox uses your Proxmox login and permissions.";
  (two ? $("#lcode") : $("#luser")).focus();
}
async function showLogin(message) {
  clearInterval(polling);
  polling = null;
  S.data = null;
  S.sel = null;
  S.server = null;
  S.detail = null;
  S.detailError = "";
  S.details = {};
  S.nets = {};
  S.backups = null;
  S.backupsError = "";
  S.taskLog = null;
  S.storeList = null;
  S.diskData = {};
  S.waiting = {};
  S.scan = null;
  S.addresses = {};
  S.snapSupport = {};
  S.loadRun += 1;
  S.loadingAhead = false;
  S.loadedAhead = false;
  term?.socket?.close();
  term?.xterm?.dispose();
  term?.observer?.disconnect();
  term = null;
  S.taskRunning = false;
  S.watching = false;
  S.taskToken = (S.taskToken ?? 0) + 1;
  S.pending = S.afterTask = S.who = S.backups = S.snapSupport = null;
  $("#scrim").classList.remove("on");
  closeVnc();
  Object.keys(wins).forEach((k) => {
    wins[k].remove();
    delete wins[k];
  });
  renderTasks();
  challenge = null;
  $("#desk").hidden = true;
  $("#who").hidden = true;
  $("#version").hidden = true;
  $("#sponsor").hidden = true;
  $("#signout").hidden = true;
  $("#stale").hidden = true;
  $("#login").hidden = false;
  $("#lpass").value = "";
  $("#lcode").value = "";
  setStep(false);
  showError(message);
  $("#lgo").disabled = true;
  loadRealms(message);
}
async function loadRealms(message) {
  try {
    const res = await fetch("api/login-info");
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    const rank = (r) => (r.default ? 2 : r.realm === "pam" ? 1 : 0);
    const realms = [...body.realms].sort((a, b) => rank(b) - rank(a));
    $("#lrealm").innerHTML = realms.map((r) => `<option value="${esc(r.realm)}">${esc(r.comment || r.realm)}</option>`).join("");
    $("#lgo").disabled = false;
    showError(message);
  } catch {
    // Proxmox may be restarting, so keep trying while the sign-in screen is up.
    showError("Waiting for Proxmox. Sign-in will be ready when it answers.");
    setTimeout(() => {
      if (!$("#login").hidden) loadRealms(message);
    }, 3000);
  }
}
function showDesk() {
  $("#login").hidden = true;
  $("#desk").hidden = false;
  $("#signout").hidden = false;
  showError("");
  refresh();
  polling ??= setInterval(refresh, 10000);
}
$("#loginform").addEventListener("submit", async (e) => {
  e.preventDefault();
  const go = $("#lgo");
  go.disabled = true;
  showError("");
  try {
    const res = challenge
      ? await post("api/login/code", { challenge, code: $("#lcode").value })
      : await post("api/login", { username: $("#luser").value.trim(), realm: $("#lrealm").value, password: $("#lpass").value });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    $("#lpass").value = "";
    if (body.needsCode) {
      challenge = body.challenge;
      setStep(true);
    } else {
      challenge = null;
      showDesk();
    }
  } catch (err) {
    $("#lpass").value = "";
    $("#lcode").value = "";
    showError(err.message || "BossMox couldn't reach Proxmox.");
  } finally {
    go.disabled = false;
  }
});
$("#signout").addEventListener("click", async () => {
  try {
    await post("api/logout", {});
  } finally {
    showLogin();
  }
});

/* Live data */
async function refresh() {
  let error = "";
  // Sign-out bumps loadRun: an answer that arrives after it is dropped, so a slow refresh can't bring the desktop back
  // (#59). An answer is also dropped once a newer one has been shown, so an older answer can't replace it. Only a newer
  // answer that has arrived counts: when every read takes longer than the 10-second poll, each answer is still shown,
  // and a failure still raises "Showing old data" (#70).
  const gen = S.loadRun;
  S.refreshSeq = (S.refreshSeq ?? 0) + 1;
  const seq = S.refreshSeq;
  const late = () => gen !== S.loadRun || (S.shownSeq ?? 0) > seq;
  try {
    const res = await fetch("api/overview");
    const body = await res.json();
    if (late()) return;
    if (res.status === 401) {
      showLogin(S.data ? "You've been signed out. Sign in again to continue." : "");
      return;
    }
    if (!res.ok) throw new Error(body.error);
    S.shownSeq = seq;
    S.data = body;
    S.who = body.username;
    $("#who").textContent = body.username;
    $("#who").hidden = false;
    $("#version").textContent = body.version;
    $("#version").hidden = !body.version;
    $("#sponsor").hidden = false;
    $("#login").hidden = true;
    $("#desk").hidden = false;
    $("#signout").hidden = false;
    polling ??= setInterval(refresh, 10000);
    // A run going on the server shows on the desktop, in this browser or any other.
    const wasRunning = S.run?.running;
    const latest = (await signal("api/run").catch(() => ({ run: null }))).run;
    if (late()) return;
    S.run = latest;
    // Not over a window someone is using: it opens on the next refresh after that one closes (#57).
    if (S.run?.running && S.runView === undefined && !$("#scrim").classList.contains("on")) openRun();
    else if (wasRunning && !S.run?.running && S.runView === undefined) renderHealth();
    // The first guest the list shows, with the filter and sort this browser remembers (review 2026-11-18).
    if (S.sel === null) S.sel = shownGuest(shownList(), null);
    S.failed = false;
  } catch (err) {
    if (late()) return;
    error = err.message || "BossMox couldn't get an answer.";
    S.failed = error;
  }
  const stale = $("#stale");
  stale.hidden = !(error && S.data);
  stale.textContent = "Showing old data, lost contact with Proxmox";
  renderProxmoxNotice();
  renderHealth();
  // The Health check window's gauges follow the live numbers; the rest of it changes only on Check again.
  const hcGauges = $("#hcbox .overall");
  if (hcGauges && S.data?.cluster) hcGauges.outerHTML = overallBars(S.data.cluster, S.data.nodes.length);
  renderList();
  if (S.tab !== "settings") renderDetail();
  renderServers();
  drawConsoleActions();
  if (S.ticks++ % 3 === 0) loadAhead();
  drawStore();
}

const q = new URLSearchParams(location.search);
let saved = null;
try {
  saved = localStorage.getItem("bossmox-look");
} catch {
  /* use the default */
}
setLook(q.get("look") || saved || "daylight");
tick();
setInterval(tick, 20000);
refresh();
