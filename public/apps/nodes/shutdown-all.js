/*
 * Nodes → Shut down everything (ADR 0050). Two screens: what it will do (read fresh: BossMox's own preparation, HA
 * guests, other guests, HA turned off, the nodes in order with BossMox's last), confirmed with the cluster's name;
 * then the steps as they're done. When the power's back, the same view (and Health check) offers Start them again.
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

/** What this module remembers while the page is open: the plan being read, and the shutdown last seen. */
const my = { plan: null, watch: 0, seen: null };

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

const names = (list) => list.map((g) => esc(g.name)).join(", ");
const when = (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export async function openShutdownAll() {
  try {
    const now = await signal("api/shutdown");
    if (now.job && (now.job.running || now.job.result === "off" || now.job.result === "stopped")) return watchShutdownAll();
  } catch (err) {
    if (err.message === "signed out") return;
  }
  my.plan = null;
  dialog(`<h3>Shut down everything?</h3><p>Checking every node and guest in the cluster.</p>`);
  try {
    const plan = await send("shutdown-plan", {});
    if (!plan) return;
    my.plan = plan;
  } catch (err) {
    return dialog(`<h3>The cluster can't be shut down from here now</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`);
  }
  drawPlan();
}

function drawPlan() {
  const p = my.plan;
  const s = p.self;
  const others = p.guests.filter((g) => g.id !== s?.id);
  const ha = others.filter((g) => g.ha === "started" || g.ha === "enabled");
  const plain = others.filter((g) => g.running && !g.ha);
  const boot = others.filter((g) => g.boot && !g.ha);
  const first = p.nodes.filter((n) => n !== p.last);
  const parts = [];
  if (s && (s.ha || s.disks.length))
    parts.push(
      `<p>First, BossMox gets ready to start again on its own:</p><ul class="hblist">${s.ha ? `<li>${esc(s.name)} comes out of HA${s.rules.length ? ` and its HA rules` : ""}. It's put back after.</li>` : ""}${
        s.disks.length ? `<li>Its disks move to ${esc(s.storage)} on ${esc(s.node)}, so it starts without the shared storage. They move back after.</li>` : ""
      }</ul>`,
    );
  if (ha.length) parts.push(`<p>HA stops ${names(ha)}.</p>`);
  if (plain.length) parts.push(`<p>Shut down: ${names(plain)}. Each gets 3 minutes to shut down cleanly, then it's forced off.</p>`);
  if (!ha.length && !plain.length) parts.push(`<p>No other guests are running.</p>`);
  if (p.disarm) parts.push(`<p>HA is turned off for the whole cluster, so no node resets itself as the others go.</p>`);
  parts.push(
    p.last
      ? `<p>${first.length ? `Then ${esc(first.join(", "))} shut${first.length === 1 ? "s" : ""} down, and ${esc(p.last)} last` : `Then ${esc(p.last)} shuts down`}: Proxmox shuts BossMox down first, so this page goes quiet.</p>`
      : `<p>Then ${esc(p.nodes.join(", "))} shut down. BossMox doesn't run in this cluster, so it stays up.</p>`,
  );
  if (p.off.length) parts.push(`<p class="meta">Already off: ${esc(p.off.join(", "))}.</p>`);
  if (boot.length)
    parts.push(
      `<p class="meta">${names(boot)} ${boot.length === 1 ? "has" : "have"} Start at boot, so ${boot.length === 1 ? "it turns" : "they turn"} on by ${boot.length === 1 ? "itself" : "themselves"} once ${boot.length === 1 ? "its" : "their"} node and storage are back.</p>`,
    );
  dialog(`<h3>Shut down everything in ${esc(p.cluster)}</h3><p class="helpline">${helpAppLink("shut-down-everything", "How shutting everything down works")}</p>
    ${parts.join("")}
    <p class="meta">When the power's back, BossMox starts once most nodes are up. Health check then offers Start them again: HA back on, BossMox back where it was, and what was running started.</p>
    <label class="field restartname"><span>Type ${esc(p.cluster)} to confirm</span><input id="sdname" autocomplete="off" spellcheck="false"></label>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" data-sdgo="1">Shut everything down</button></div>`);
  $("#sdname").focus();
}

async function go() {
  const p = my.plan;
  const confirm = $("#sdname")?.value.trim() ?? "";
  if (confirm.toLowerCase() !== p.cluster.toLowerCase()) return formError(`Type ${p.cluster} to confirm.`);
  try {
    await send("shutdown-start", { token: p.token, confirm });
  } catch (err) {
    return formError(err.message);
  }
  watchShutdownAll();
}

async function act(action) {
  // Finish is confirmed with the cluster's name (review 0.3.4 F M3); the server checks it too.
  const body = {};
  if (action === "shutdown-finish") {
    const name = my.seen?.plan?.cluster ?? "";
    body.confirm = $("#sdfinname")?.value.trim() ?? "";
    if (body.confirm.toLowerCase() !== name.toLowerCase()) return formError(`Type ${name} to finish shutting down.`);
  }
  try {
    await send(action, body);
  } catch (err) {
    return dialog(`<h3>It didn't start</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`);
  }
  watchShutdownAll();
}

/** BossMox is going down with its node: the page can't hear from it again until the power's back. */
const goingDown = (j) =>
  dialog(
    `<h3>Everything is shutting down</h3><p>BossMox is going down with ${esc(j.plan?.last ?? "its node")}. It's back when the power is on and most nodes are up: Health check then offers Start them again.</p>${closeRow}`,
  );

/** Follows the shutdown or Start them again, one line per step, until it ends. */
export async function watchShutdownAll() {
  setTaskRunning(true);
  my.watch += 1;
  const me = my.watch;
  let sawRunning = false;
  for (;;) {
    let r;
    try {
      r = await signal("api/shutdown");
      setServerNow(r.now);
    } catch (err) {
      setTaskRunning(false);
      if (err.message === "signed out") return;
      // Losing BossMox after the other nodes went is the expected end, not an error.
      // Only once the nodes are going: before that, a lost connection is just that (review 0.3.4 G L1).
      if (my.seen?.phase === "shutdown" && my.seen.steps?.some((s) => (s.key === "last" || s.key === "nodes") && (s.state === "doing" || s.state === "ok"))) return goingDown(my.seen);
      return dialog(
        `<h3>Lost sight of it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")} It carries on; open Shut down everything again to see how it ended.</p>${closeRow}`,
      );
    }
    if (me !== my.watch) return;
    const j = r.job;
    if (!j) {
      setTaskRunning(false);
      return dialog(`<h3>Nothing to show</h3><p>The cluster hasn't been shut down from BossMox.</p>${closeRow}`);
    }
    my.seen = j;
    if (!j.steps) {
      // Not root@pam: what's going on, without the cluster's guests (R11).
      setTaskRunning(false);
      return dialog(
        `<h3>${j.running ? (j.phase === "restore" ? "The cluster is starting again" : "The cluster is shutting down") : j.result === "off" ? "The cluster was shut down" : "Shut down everything"}</h3><p>Started by ${esc(j.by)} on ${esc(when(j.startedAt))}. Only root@pam can ${j.result === "started" ? "see the details" : "start it again or finish it"}.</p>${closeRow}`,
      );
    }
    const list = j.phase === "restore" ? (j.restore ?? []) : j.steps;
    const steps = list
      .filter((s) => s.state !== "todo" || !j.running)
      .map(stepRow)
      .join("");
    const notes = j.notes?.length ? `<ul class="hblist">${j.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : "";
    if (j.running) {
      sawRunning = true;
      dialog(`<h3>${j.phase === "restore" ? "Starting everything again" : "Shutting everything down"}</h3><div class="hbsteps" aria-live="polite">${steps || "<p>Starting.</p>"}</div>`);
      await new Promise((res) => setTimeout(res, 1500));
      continue;
    }
    setTaskRunning(false);
    my.plan = null;
    // Watched to the end from here: BossMox's own node is going now, so Start them again can't be offered yet.
    if (j.result === "off" && j.plan.last && sawRunning) return goingDown(j);
    const restore = `<button class="btn primary" data-sdrestore="1" ${r.waiting ? "disabled" : ""}>Start them again</button>`;
    const wait = r.waiting ? `<p class="meta">${esc(r.waiting)}</p>` : "";
    const running = j.plan.guests.filter((g) => g.running).length;
    if (j.result === "off")
      dialog(`<h3>The cluster was shut down</h3><p>By ${esc(j.by)} on ${esc(when(j.startedAt))}. ${running} guest${running === 1 ? " was" : "s were"} running.</p>
        <div class="hbsteps">${steps}</div>${notes}
        <p>Start them again turns HA back on, puts BossMox back where it was and starts what was running.</p>${wait}
        <div class="row-end"><button class="btn" data-dlg="cancel">Close</button>${restore}</div>`);
    else if (j.result === "stopped")
      dialog(`<h3>${j.phase === "restore" ? "Starting everything again stopped part way" : "Shutting everything down stopped part way"}</h3>
        <div class="hbsteps">${steps}</div><p class="loginerr">${esc(j.error ?? "")}</p>${notes}${wait}
        ${j.phase === "shutdown" ? `<label class="field restartname"><span>To finish shutting down, type ${esc(j.plan.cluster)}</span><input id="sdfinname" autocomplete="off" spellcheck="false"></label><p id="formerr" class="loginerr" hidden></p>` : ""}
        <div class="row-end"><button class="btn" data-dlg="cancel">Close</button>${j.phase === "shutdown" ? `<button class="btn danger" data-sdfinish="1">Finish shutting down</button>` : ""}${restore}</div>`);
    else dialog(`<h3>Everything is back</h3><div class="hbsteps">${steps}</div>${notes}${closeRow}`);
    await refresh();
    emit("health-changed", { drop: true });
    return;
  }
}

/* Buttons this module answers (ADR 0046). */
onClick("shutall", () => openShutdownAll());
onClick("sdgo", () => go());
onClick("sdfinish", () => act("shutdown-finish"));
onClick("sdrestore", () => act("shutdown-restore"));
listen("shutdown-watch", () => watchShutdownAll());
onSignOut(() => {
  my.plan = null;
  my.seen = null;
  my.watch += 1;
});
