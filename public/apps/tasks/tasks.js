/* The All tasks window. */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { S } from "../../core/state.js";
import { closeRow, dialog } from "../../core/dialog.js";
import { taskRow } from "../desktop/side.js";
import { NEXT, onChange, onClick, onInput } from "../../core/events.js";
import { openWin } from "../../core/windows.js";

export function drawTaskLog() {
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

export async function loadTaskLog() {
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

export function moreTasks() {
  S.tlRows = (S.tlRows ?? 200) + 200;
  const log = S.taskLog;
  if (log?.more && S.tlRows > (S.tlLimit ?? 200)) {
    S.tlLimit = Math.min((S.tlLimit ?? 200) * 2, 2000);
    return loadTaskLog();
  }
  drawTaskLog();
}

export async function viewTask(node, upid) {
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

/* Buttons and fields this module answers (ADR 0046). */
onClick("taskview", (d) => viewTask(d.tasknode, d.taskview));
onClick("tasklog", (d) => {
  if (d.tasklog) {
    S.tlNode = d.tasklog;
    openWin("tasklog");
    return drawTaskLog();
  }
});
onClick("tlnode", (d) => {
  if (d.tlnode) {
    S.tlNode = d.tlnode;
    return drawTaskLog();
  }
});
onClick("tlmore", () => moreTasks());
onChange((e) => {
  if (e.target.id === "tlshow") {
    S.tlShow = e.target.value;
    drawTaskLog();
  }
  return NEXT;
});
onInput((e) => {
  if (e.target.id === "tlq") {
    S.tlQ = e.target.value;
    drawTaskLog();
  }
  return NEXT;
});
