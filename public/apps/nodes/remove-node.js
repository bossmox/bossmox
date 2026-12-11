/*
 * Nodes → Remove from the cluster (ADR 0048), offered only on a node that's offline. Two screens: what Remove will do
 * (read fresh from the cluster: guests moved and where, guests lost with the node, HA rules, storages), confirmed with
 * the node's name; then the steps as they're done. A removal that stopped part way is finished from here or Health.
 */
import { helpAppLink } from "../../features/help-link.js";
import { setServerNow, stepRow } from "../../features/wait-bar.js";
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { closeRow, dialog, formError } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";
import { onlineNodes, refresh } from "../../core/live.js";
import { onClick } from "../../core/events.js";
import { setTaskRunning } from "../../core/tasks.js";
import { emit, listen, onSignOut } from "../../core/bus.js";

/** What this module remembers while the page is open: the plan being read. */
const my = { plan: null, watch: 0 };

async function send(action, body) {
  const res = await post(`api/action/${action}`, { server: onlineNodes()[0], ...body });
  if (res.status === 401) {
    showLogin("You've been signed out. Sign in again to continue.");
    return null;
  }
  const out = await res.json();
  if (!res.ok) throw new Error(out.error || "BossMox couldn't do that.");
  return out.task;
}

const plural = (n, one, many) => (n === 1 ? one : many);

export async function openRemoveNode(node) {
  try {
    const now = await signal("api/remove-node");
    if (now.job?.running || now.job?.result === "stopped") return watchRemoveNode();
  } catch (err) {
    if (err.message === "signed out") return;
  }
  my.plan = null;
  dialog(`<h3>Remove ${esc(node)}?</h3><p>Checking what's left on ${esc(node)} and what in the cluster names it.</p>`);
  try {
    const plan = await send("remove-node-plan", { node });
    if (!plan) return;
    my.plan = plan;
  } catch (err) {
    return dialog(`<h3>${esc(node)} can't be removed now</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`);
  }
  drawPlan();
}

function drawPlan() {
  const p = my.plan;
  const moving = p.guests.filter((g) => g.fate === "move");
  const replica = p.guests.filter((g) => g.fate === "replica");
  const lost = p.guests.filter((g) => g.fate === "lost");
  const select = (g) =>
    g.targets.length > 1
      ? `<select data-rmto="${g.id}" aria-label="Where ${esc(g.name)} goes">${g.targets.map((t) => `<option value="${esc(t)}" ${t === g.to ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`
      : esc(g.to);
  // A guest HA froze on the node goes back in HA once moved (lab 2026-12-09). One HA would start goes back stopped:
  // the gone node was never fenced (review 0.3.4 h H1). No state means started.
  const starts = (g) => ["started", "enabled", undefined].includes(g.ha.ha.state);
  const haNote = (g) => (!g.ha ? "" : g.fate === "lost" ? ", taken out of HA" : starts(g) ? ", then back in HA stopped: start it once it's safe" : ", then back in HA as it was");
  const frozen = p.guests.filter((g) => g.ha);
  const parts = [];
  if (frozen.length) {
    const back = frozen.filter((g) => g.fate !== "lost");
    const out = frozen.filter((g) => g.fate === "lost");
    parts.push(
      `<p class="meta">HA froze ${frozen.map((g) => esc(g.name)).join(", ")} on ${esc(p.node)} and doesn't bring ${plural(frozen.length, "it", "them")} back from a node that's gone.${back.length ? ` BossMox takes ${back.map((g) => esc(g.name)).join(", ")} out of HA to move, then puts the HA settings and rules back.` : ""}${out.length ? ` ${out.map((g) => esc(g.name)).join(", ")} ${plural(out.length, "stays", "stay")} out of HA: the HA settings are kept with the other settings.` : ""}</p>`,
    );
  }
  if (moving.length)
    parts.push(`<p>${plural(moving.length, "This guest's disks are", "These guests' disks are")} on storage other nodes see, so ${plural(moving.length, "it moves", "they move")} over, stopped:</p>
      <ul class="hblist">${moving.map((g) => `<li>${esc(g.name)} (${g.id}) to ${select(g)}${haNote(g)}</li>`).join("")}</ul>
      <p class="meta">Start ${plural(moving.length, "it", "them")} only once ${esc(p.node)} is unplugged or powered off. Nothing fences ${esc(p.node)} for them: if it's only cut off, two copies could write the same disk.</p>`);
  if (replica.length)
    parts.push(`<p>Coming back from ${plural(replica.length, "its replica", "their replicas")}, stopped, as of the last replication:</p>
      <ul class="hblist">${replica.map((g) => `<li>${esc(g.name)} (${g.id}) on ${esc(g.to)}, ${esc(g.why)}${haNote(g)}</li>`).join("")}</ul>`);
  if (lost.length)
    parts.push(`<p>Lost with ${esc(p.node)}: ${plural(lost.length, "this guest had a disk", "these guests had disks")} on its own storage.</p>
      <ul class="hblist">${lost.map((g) => `<li>${esc(g.name)} (${g.id}), on ${esc(g.why)}${haNote(g)}</li>`).join("")}</ul>
      <p class="meta">BossMox keeps ${plural(lost.length, "its settings", "their settings")} in its records. Restore ${plural(lost.length, "it", "them")} from a backup in Backups.</p>`);
  if (!p.guests.length) parts.push(`<p>No guests are left on ${esc(p.node)}.</p>`);
  const other = [
    ...p.rules.map((r) => (r.nodes ? `HA ${r.kind} ${r.id} loses ${p.node}` : `HA rule ${r.id} is removed: it only had ${p.node}`)),
    ...p.storages.map((s) => (s.nodes ? `Storage ${s.id} loses ${p.node}` : `Storage ${s.id} is removed: it was only on ${p.node} (its definition, nothing else)`)),
    ...p.replication.map((id) => `Replication job ${id} is removed`),
  ];
  if (other.length) parts.push(`<p>Also:</p><ul class="hblist">${other.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
  dialog(`<h3>Remove ${esc(p.node)} from the cluster</h3><p class="helpline">${helpAppLink("remove-a-node", "How removing a node works")}</p>
    <p>${esc(p.node)} is offline${p.address ? ` and nothing answers at ${esc(p.address)}` : ""}. Removing it is for good: reinstall it before it goes back on this network.</p>
    ${parts.join("")}
    <label class="field restartname"><span>Type ${esc(p.node)} to confirm</span><input id="rmname" autocomplete="off" spellcheck="false"></label>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" data-rmgo="1">Remove ${esc(p.node)}</button></div>`);
  $("#rmname").focus();
}

async function go() {
  const p = my.plan;
  const confirm = $("#rmname")?.value.trim() ?? "";
  if (confirm.toLowerCase() !== p.node.toLowerCase()) return formError(`Type ${p.node} to confirm.`);
  const to = {};
  for (const s of document.querySelectorAll("#dialog [data-rmto]")) to[s.dataset.rmto] = s.value;
  try {
    await send("remove-node-start", { token: p.token, confirm, to });
  } catch (err) {
    return formError(err.message);
  }
  watchRemoveNode();
}

/** Finish, or Discard for a node that came back: both confirmed with the node's name (review 0.3.4 F H1, F L7). */
async function finish(action) {
  const node = my.stopped ?? "";
  const confirm = $("#rmfinname")?.value.trim() ?? "";
  if (confirm.toLowerCase() !== node.toLowerCase()) return formError(`Type ${node} to confirm.`);
  try {
    await send(action, { confirm });
  } catch (err) {
    return formError(err.message);
  }
  watchRemoveNode();
}

/** Follows the removal, one line per step, until it ends. */
export async function watchRemoveNode() {
  setTaskRunning(true);
  my.watch += 1;
  const me = my.watch;
  for (;;) {
    let r;
    try {
      r = await signal("api/remove-node");
      setServerNow(r.now);
    } catch (err) {
      setTaskRunning(false);
      if (err.message === "signed out") return;
      return dialog(
        `<h3>Lost sight of it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")} The removal carries on; open it again from the node or Health check to see how it ended.</p>${closeRow}`,
      );
    }
    if (me !== my.watch) return;
    const j = r.job;
    if (!j) {
      setTaskRunning(false);
      return dialog(`<h3>Nothing to show</h3><p>No removal has been started.</p>${closeRow}`);
    }
    const steps = (j.steps ?? [])
      .filter((s) => s.state !== "todo" || !j.running)
      .map(stepRow)
      .join("");
    const done = !j.running;
    const head = !done
      ? `Removing ${j.node}`
      : j.result === "removed"
        ? `${j.node} is out of the cluster`
        : j.result === "discarded"
          ? `Removing ${j.node} was set aside`
          : `Removing ${j.node} stopped part way`;
    // Discard only while the node is still a member: once it's out, the removal can only be finished.
    const canDiscard = !(j.steps ?? []).some((s) => s.key === "node" && s.state === "ok");
    my.stopped = j.node;
    // Other accounts get no steps: they see the state, and that root@pam carries it on (review 0.3.4 round 2).
    const end = done
      ? j.result === "stopped" && !j.steps
        ? `<p class="meta">Only root@pam can finish it or set it aside.</p>${closeRow}`
        : j.result === "stopped"
          ? `<p class="loginerr">${esc(j.error ?? "")}</p>
          <p class="meta">Finish checks again that ${esc(j.node)} is gone.${canDiscard ? ` If ${esc(j.node)} is back to stay, Discard sets this removal aside; what was done stays done, except that guests taken out of HA go back in. A guest whose settings already moved to another node stays there: don't start it while ${esc(j.node)} runs, or two copies could write the same disk.` : ""}</p>
          <label class="field restartname"><span>Type ${esc(j.node)} to confirm</span><input id="rmfinname" autocomplete="off" spellcheck="false"></label><p id="formerr" class="loginerr" hidden></p>
          <div class="row-end"><button class="btn" data-dlg="cancel">Close</button>${canDiscard ? `<button class="btn" data-rmdiscard="1">Discard</button>` : ""}<button class="btn danger" data-rmfinish="1">Finish</button></div>`
          : closeRow
      : "";
    dialog(`<h3>${esc(head)}</h3><div class="hbsteps" aria-live="polite">${steps || (j.steps ? "<p>Starting.</p>" : "")}</div>${end}`);
    if (done) {
      setTaskRunning(false);
      my.plan = null;
      await refresh();
      emit("health-changed", { drop: true });
      return;
    }
    await new Promise((res) => setTimeout(res, 1500));
  }
}

/* Buttons this module answers (ADR 0046). */
onClick("rmnode", (d) => openRemoveNode(d.rmnode));
onClick("rmgo", () => go());
onClick("rmfinish", () => finish("remove-node-finish"));
onClick("rmdiscard", () => finish("remove-node-discard"));
listen("remove-node-watch", () => watchRemoveNode());
onSignOut(() => {
  my.plan = null;
  my.watch += 1;
});
