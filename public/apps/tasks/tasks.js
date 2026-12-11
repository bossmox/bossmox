/* The All tasks window. */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { closeRow, dialog } from "../../core/dialog.js";

import { NEXT, onChange, onClick, onInput } from "../../core/events.js";
import { isOpen, openWin, registerApp } from "../../core/windows.js";
import { cluster, generation } from "../../core/live.js";
import { onAhead } from "../../core/ahead.js";
import { taskRow } from "../../features/task-rows.js";
import { runCard } from "../../features/run-view.js";
import { onSignOut } from "../../core/bus.js";

/** What this module remembers while the page is open. */
const my = {};

export function drawTaskLog() {
  const list = $("#tlnodes");
  const rows = $("#tlrows");
  if (!list || !rows) return;
  const nodes = cluster()?.nodes ?? [];
  const on = my.tlNode ?? "all";
  const log = my.taskLog;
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
    rows.innerHTML = `<p class="empty">${esc(my.taskLogError || "Looking for tasks on every node.")}</p>`;
    return;
  }
  const q = (my.tlQ ?? "").toLowerCase();
  const shown = log.items.filter(
    (t) => (on === "all" || t.node === on) && (my.tlShow !== "problems" || t.result === "failed" || t.result === "warning") && `${t.what} ${t.target} ${t.who}`.toLowerCase().includes(q),
  );
  const paged = shown.slice(0, my.tlRows ?? 200);
  const missing = log.unreachable.filter((n) => on === "all" || n === on);
  // The run going or last finished, with a way back to its window (0.3.5 E).
  const run = on === "all" ? runCard() : runCard(on);
  rows.innerHTML = `${run}${missing.length ? `<p class="meta">Couldn't reach ${esc(missing.join(", "))}, so its tasks aren't here.</p>` : ""}
    ${paged.map(taskRow).join("") || `<p class="empty">No tasks match.</p>`}
    ${shown.length > paged.length || log.more ? `<p class="seeall"><button class="linkbtn" data-tlmore="1">Show more</button></p>` : ""}`;
}

export async function loadTaskLog() {
  const run = generation();
  try {
    const log = await signal(`api/tasks?limit=${my.tlLimit ?? 200}`);
    if (run !== generation()) return;
    const changed = JSON.stringify(log) !== JSON.stringify(my.taskLog);
    my.taskLog = log;
    my.taskLogError = "";
    if (changed) drawTaskLog();
  } catch (err) {
    if (err.message === "signed out" || run !== generation()) return;
    my.taskLogError = err.message || "BossMox lost contact with Proxmox.";
    if (!my.taskLog) drawTaskLog();
  }
}

export function moreTasks() {
  my.tlRows = (my.tlRows ?? 200) + 200;
  const log = my.taskLog;
  if (log?.more && my.tlRows > (my.tlLimit ?? 200)) {
    my.tlLimit = Math.min((my.tlLimit ?? 200) * 2, 2000);
    return loadTaskLog();
  }
  drawTaskLog();
}

export async function viewTask(node, upid) {
  const title = cluster()?.tasks.items.find((t) => t.upid === upid) ?? my.taskLog?.items.find((t) => t.upid === upid);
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

/* Buttons and fields this module answers (ADR 0046). */
onClick("taskview", (d) => viewTask(d.tasknode, d.taskview));
onClick("tasklog", (d) => {
  if (d.tasklog) {
    my.tlNode = d.tasklog;
    openWin("tasklog");
    return drawTaskLog();
  }
});
onClick("tlnode", (d) => {
  if (d.tlnode) {
    my.tlNode = d.tlnode;
    return drawTaskLog();
  }
});
onClick("tlmore", () => moreTasks());
onChange((e) => {
  if (e.target.id === "tlshow") {
    my.tlShow = e.target.value;
    drawTaskLog();
  }
  return NEXT;
});
onInput((e) => {
  if (e.target.id === "tlq") {
    my.tlQ = e.target.value;
    drawTaskLog();
  }
  return NEXT;
});

/* The window (ADR 0046). */
registerApp("tasklog", {
  title: "All tasks",
  color: "#3C6E9E",
  w: 860,
  h: 610,
  noIcon: true,
  ahead: true,
  view: () =>
    `<div class="vms"><aside><div id="tlnodes"></div></aside><div id="tlbox"><div class="tltools"><input class="search" id="tlq" type="search" placeholder="Find a task" aria-label="Find a task" value="${esc(my.tlQ ?? "")}"><select id="tlshow" aria-label="Which tasks"><option value="all">All tasks</option><option value="problems">Problems only</option></select></div><div id="tlrows"></div></div></div>`,
  opened: () => {
    $("#tlshow").value = my.tlShow ?? "all";
    drawTaskLog();
    loadTaskLog();
  },
});
onAhead(40, async ({ first }) => {
  if (first || isOpen("tasklog")) await loadTaskLog();
});
onSignOut(() => {
  my.taskLog = null;
});
