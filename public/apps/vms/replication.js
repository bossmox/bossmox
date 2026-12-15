/*
 * VMs, replication (0.3.8): copy a VM's disks to another node on a schedule, so it can start there with little lost.
 * Shown on the Snapshots tab, next to the other ways of keeping a copy.
 */
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { ago, when } from "../../core/format.js";
import { signal } from "../../core/api.js";
import { closeRow, confirmAction, dialog, failDialog, formError } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { guestBody } from "../../features/forms.js";
import { onClick } from "../../core/events.js";
import { selected } from "./list.js";
import { my } from "./state.js";

const scheduleWord = (s) => (my.repl?.schedules ?? []).find(([k]) => k === s)?.[1]?.toLowerCase() ?? `on the schedule ${s}`;

/** The section's frame; what's in it comes from Proxmox each time the tab is drawn. */
export function replicationSection(v) {
  if (v.type !== "qemu" || v.template) return "";
  queueMicrotask(() => loadReplication(v));
  return `<div class="hwhead"><h3>Replication ${helpAppLink("replication")}</h3><span class="actions" id="vmrepladd"></span></div><div id="vmrepl"><p class="meta">Looking…</p></div>`;
}

async function loadReplication(v) {
  try {
    const r = await signal(`api/replication?server=${encodeURIComponent(v.node)}&guest=${v.id}`);
    if (selected()?.id !== v.id) return;
    my.repl = { ...r, guest: v.id };
    drawReplication(v);
  } catch (err) {
    const box = $("#vmrepl");
    if (box) box.innerHTML = `<p class="loginerr">${esc(err.message || "BossMox couldn't read replication.")}</p>`;
  }
}

function jobLine(j) {
  if (j.removing) return "Being removed, with its copy on the other node.";
  if (j.error) return `The last copy failed${j.failCount > 1 ? ` (${j.failCount} times in a row)` : ""}: ${j.error}`;
  const last = j.lastSync ? `Last copied ${ago(j.lastSync)}${j.duration !== undefined ? `, in ${Math.max(1, Math.round(j.duration))} s` : ""}.` : "Not copied yet.";
  const next = j.disabled ? " Paused." : j.nextSync ? ` Next at ${when(j.nextSync)}.` : "";
  return `${last}${next}`;
}

function drawReplication(v) {
  const box = $("#vmrepl");
  const add = $("#vmrepladd");
  if (!box || !my.repl) return;
  const r = my.repl;
  if (add) add.innerHTML = r.ready && r.targets.length ? `<button class="btn" data-repladd="1">Copy to another node</button>` : "";
  const intro = `<p class="meta">Proxmox copies ${esc(v.name)}'s disks to another node on a schedule. If this node is lost, it can start there with at most one schedule's worth of changes missing. HA uses the copy when it moves the VM.</p>`;
  const advice = r.noDisks
    ? `<p class="meta">It has no disks to copy.</p>`
    : !r.ready
      ? `<div class="advice"><div><b>Replication needs ZFS</b>Every disk has to be on ZFS storage that the other node has too. ${esc(r.notZfs.join(", "))} ${r.notZfs.length === 1 ? "isn't" : "aren't"} ZFS. Move those disks from the Hardware tab first.</div></div>`
      : !r.targets.length
        ? `<p class="meta">No other node has the same ZFS storage, so there's nowhere to copy to.</p>`
        : "";
  const rows = r.jobs
    .map(
      (j) =>
        `<div class="snap"><div>Copied to ${esc(j.target)} ${esc(scheduleWord(j.schedule))}${j.rate ? `, up to ${esc(j.rate)} MB/s` : ""}<small${j.error ? ' class="loginerr"' : ""}>${esc(jobLine(j))}</small>${j.comment ? `<small>${esc(j.comment)}</small>` : ""}</div>
      ${j.removing ? "" : `<div class="actions"><button class="btn" data-replnow="${esc(j.id)}">Copy now</button><button class="btn" data-repledit="${esc(j.id)}">Change</button><button class="btn" data-repllog="${esc(j.id)}">Log</button><button class="btn" data-repldel="${esc(j.id)}">Remove</button></div>`}</div>`,
    )
    .join("");
  box.innerHTML = `${intro}${advice}${rows || (r.ready ? `<p class="empty">It isn't copied anywhere yet.</p>` : "")}`;
}

const after = () => loadReplication(selected());

function scheduleOptions(now) {
  return (my.repl?.schedules ?? []).map(([k, l]) => `<option value="${esc(k)}" ${k === now ? "selected" : ""}>${esc(l)}</option>`).join("");
}

/** The add and change dialog. A change shows the job as it is and sends only what's different. */
function askJob(id) {
  const v = selected();
  const r = my.repl;
  if (!v || !r || r.guest !== v.id) return;
  const job = id ? r.jobs.find((j) => j.id === id) : null;
  if (id && !job) return;
  my.replShown = job;
  dialog(`<h3>${job ? `Change the copy to ${esc(job.target)}` : `Copy ${esc(v.name)} to another node`}</h3>
    <p class="meta">${job ? "" : "The first copy sends the whole disk; after that only what changed is sent. "}A copy that's running finishes before a change applies.</p><p class="loginerr" id="formerr" hidden></p>
    ${job ? "" : `<label class="field"><span>Copy to</span><select id="repltarget">${r.targets.map((n) => `<option>${esc(n)}</option>`).join("")}</select></label>`}
    <label class="field"><span>How often</span><select id="replsched">${scheduleOptions(job?.schedule ?? "*/15")}</select></label>
    <label class="field"><span>Speed limit, MB/s. Blank for none</span><input id="replrate" type="number" min="1" max="10000" step="any" value="${esc(job?.rate ?? "")}"></label>
    <label class="field"><span>Notes</span><input id="replnote" maxlength="200" autocomplete="off" value="${esc(job?.comment ?? "")}"></label>
    ${job ? `<label class="createcheck"><input type="checkbox" id="replpause" ${job.disabled ? "checked" : ""}> Paused: no copies until it's turned back on</label>` : ""}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-replgo="${esc(id ?? "new")}" data-forguest="${v.id}">${job ? "Save" : "Start copying"}</button></div>`);
}

function saveJob(d) {
  const v = selected();
  if (!v || String(v.id) !== d.forguest) return formError("That VM isn't selected any more. Nothing was changed.");
  const rate = $("#replrate").value.trim();
  const comment = $("#replnote").value.trim();
  const schedule = $("#replsched").value;
  if (d.replgo === "new")
    return runAction("replication-add", v.node, `Setting up a copy of ${v.name} to ${$("#repltarget").value}`, { ...guestBody(v), target: $("#repltarget").value, schedule, rate, comment }, after);
  const was = my.replShown;
  const changes = {};
  if (schedule !== was.schedule) changes.schedule = schedule;
  if (rate !== String(was.rate ?? "")) changes.rate = rate;
  if (comment !== was.comment) changes.comment = comment;
  if ($("#replpause").checked !== was.disabled) changes.disable = $("#replpause").checked;
  if (!Object.keys(changes).length) return formError("Nothing changed.");
  runAction("replication-edit", v.node, `Changing the copy of ${v.name} to ${was.target}`, { ...guestBody(v), job: was.id, ...changes }, after);
}

async function showLog(id) {
  const v = selected();
  if (!v) return;
  try {
    const { lines } = await signal(`api/replication-log?server=${encodeURIComponent(v.node)}&job=${encodeURIComponent(id)}`);
    dialog(`<h3>Replication log, ${esc(id)}</h3><pre class="tasklog">${esc(lines.join("\n") || "Nothing logged yet.")}</pre>${closeRow}`);
  } catch (err) {
    failDialog("Couldn't read the log", err);
  }
}

/* Buttons this module answers (ADR 0046). */
onClick("repladd", () => askJob(null));
onClick("repledit", (d) => askJob(d.repledit));
onClick("replgo", (d) => saveJob(d));
onClick("repllog", (d) => showLog(d.repllog));
onClick("replnow", (d) => {
  const v = selected();
  const job = my.repl?.jobs.find((j) => j.id === d.replnow);
  if (v && job) runAction("replication-now", v.node, `Copying ${v.name} to ${job.target} now`, { ...guestBody(v), job: job.id }, after);
});
onClick("repldel", (d) => {
  const v = selected();
  const job = my.repl?.jobs.find((j) => j.id === d.repldel);
  if (!v || !job) return;
  confirmAction(
    `Stop copying ${v.name} to ${job.target}?`,
    `The copy on ${job.target} is deleted at the job's next run. ${v.name} itself isn't touched. HA can't use ${job.target}'s copy after this.`,
    "Remove the copy",
    () => runAction("replication-remove", v.node, `Removing the copy of ${v.name} on ${job.target}`, { ...guestBody(v), job: job.id, confirm: job.id }, after),
    true,
  );
});
