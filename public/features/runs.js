/* Moves and runs (restart, update, empty a node): starting, following, stopping. */
import { $, esc } from "../core/dom.js";
import { wait } from "../core/format.js";
import { post, signal } from "../core/api.js";
import { closeDialog, closeRow, confirmAction, dialog } from "../core/dialog.js";
import { cluster, currentRun, refresh } from "../core/live.js";
import { onClick } from "../core/events.js";
import { runAction } from "../core/tasks.js";
import { emit } from "../core/bus.js";

/** What this module remembers while the page is open. */
const my = {};

/*
 * Guests moved off a node (ADR 0025). The record and the moves live on the BossMox server, so every browser sees
 * the same, and closing this page doesn't strand a move half done.
 */
export async function loadMoves() {
  try {
    my.moves = await signal("api/moves");
  } catch (err) {
    if (err.message === "signed out") throw err;
  }
  return my.moves;
}

export function movedGuests(server) {
  const a = my.moves?.away?.[server];
  return a?.guests?.length ? a : null;
}

export const awayWords = (a) => a.guests.map((g) => `${g.name} (on ${g.to})`).join(", ");

/** Starts moving guests off a node or home to it. Returns the job's id. */
export async function startMoves(action, server) {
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

export const keepFree = () => cluster()?.preferences?.keepFreePct ?? 10;

const KEEP_CHOICES = [5, 10, 15, 20, 25, 30];

/**
 * The room to keep on each node for this run only (ADR 0044): changing it plans again with it and saves nothing; the
 * setting for every run is in Settings. `again` redraws the window it's in.
 */
export const keepFreeField = (again, current = keepFree()) =>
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
export async function followMoves(id, title) {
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
        emit("moves-changed");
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
export function leftOffLine(server) {
  const l = my.moves?.leftOff?.[server];
  if (!l?.guests?.length) return "";
  const n = l.guests.length;
  return `<div class="advice"><div><b>${n === 1 ? "1 guest" : `${n} guests`} left off when ${esc(server)} ${l.why === "restart" ? "restarted" : "shut down"}</b>${esc(l.guests.map((g) => g.name).join(", "))}: ${n === 1 ? "it doesn't" : "they don't"} start by ${n === 1 ? "itself" : "themselves"}.</div><button class="btn" data-startleft="${esc(server)}">Start ${n === 1 ? "it" : "them"}</button></div>`;
}

/** Restart now after a one-node update (ADR 0045, review 0.3.3 N M4): names what won't come back by itself first. */
export async function confirmRestartNow(server) {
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
export function downLine(server) {
  const d = my.moves?.down?.[server];
  if (!d) return "";
  const who = d.by ? ` by ${esc(d.by)}` : "";
  const when = d.at ? `, ${esc(new Date(d.at).toLocaleString())}` : "";
  return d.why === "maintenance"
    ? `<div class="advice"><div><b>In maintenance${who}${when}</b>Proxmox's HA keeps its guests off this node. Runs on the other nodes go on without it while the cluster keeps its majority.</div></div>`
    : `<div class="advice"><div><b>Shut down on purpose${who}${when}</b>Runs on the other nodes go on without it while the cluster keeps its majority.</div></div>`;
}

/** Mark a node down for maintenance, or end it (ADR 0045). Confirmed with the node's name. */
export function askMaintenance(server, on) {
  const word = server.toLowerCase();
  const how = on
    ? `Proxmox's HA maintenance mode moves the guests HA looks after off ${esc(server)} by itself, and keeps them off until maintenance ends. Guests HA doesn't look after have to be off it first: Empty this node moves them. Runs on the other nodes go on without it while the cluster keeps its majority. Only root@pam can do this, because Proxmox only takes it from a root console.`
    : `HA brings back the guests it moved off ${esc(server)} by itself. Guests that Empty this node moved come back with Move everything back.`;
  dialog(`<h3>${on ? `Put ${esc(server)} in maintenance?` : `End maintenance on ${esc(server)}?`}</h3><p>${how}</p>
    <label class="field restartname"><span>Type ${esc(word)} to confirm</span><input id="rname" data-word="${esc(word)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-maintgo="${on ? "on" : "off"}:${esc(server)}" disabled>${on ? "Start maintenance" : "End maintenance"}</button></div>`);
  $("#rname").focus();
}

export async function openEmptyNode(server) {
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

export function askMoveBack(server) {
  const m = movedGuests(server);
  if (!m) return;
  confirmAction(
    `Move ${m.guests.length} back to ${server}?`,
    `${awayWords(m)} will move back to ${server}. BossMox checks that ${server} has room before each one.`,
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

export async function stopMoves(server) {
  const res = await post("api/action/move-stop", { server });
  if (!res.ok) throw new Error((await res.json()).error);
}

/*
 * Restart and Update all nodes (ADR 0027). The page asks what to do with each running VM, then the BossMox server
 * runs it. This page, or any other, only follows: closing it changes nothing.
 */
export const PHASE_WORDS = {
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
export function moveMeter(g) {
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
export const runMoving = (id) => (my.moves?.job?.running ? my.moves.job.guests.find((x) => x.id === id && x.state === "moving") : null);

/** A guest's move percent from the move job, when it's the one moving (ADR 0044). */
function movingPercent(id) {
  const g = my.moves?.job?.running ? my.moves.job.guests.find((x) => x.id === id && x.state === "moving") : null;
  return Number.isFinite(g?.percent) ? `, ${g.percent}%` : "";
}

export function vmWords(v, running = true) {
  return (
    {
      // Left to HA (0.3.6 patch 3): it stays here until the restart, when HA moves it.
      waiting: !running ? (v.choice === "shutdown" ? "Not shut down" : "Not moved") : v.choice === "shutdown" ? "Will shut down" : v.byHa ? "HA moves it at the restart" : "Will move",
      moving: `Moving${movingPercent(v.id)}`,
      moved: `On ${v.on ?? "another node"}`,
      stopping: "Shutting down",
      off: currentRun()?.kind === "shutdown" ? "Off" : "Off for the restart",
      starting: "Starting",
      started: "Running again",
      home: "Back home",
      // Its home is another node now: not left behind, so it says where it is and why it isn't coming here (0.3.5 review).
      stayed: v.elsewhere ? `On ${v.on ?? "another node"}; another node is its home now` : `Stayed on ${v.on ?? "another node"}`,
      failed: v.note ? `Problem: ${v.note}` : "Problem",
    }[v.state] ?? v.state
  );
}

export const vmDot = (v) =>
  ["home", "started", "moved"].includes(v.state)
    ? "running"
    : v.state === "failed" || (v.state === "stayed" && !v.elsewhere)
      ? "warn"
      : v.state === "stayed"
        ? "running"
        : v.state === "waiting" || v.state === "off"
          ? ""
          : "busy";

/* Buttons and fields this module answers (ADR 0046). */
onClick("moveback", (d) => {
  if (d.moveback) {
    closeDialog();
    return askMoveBack(d.moveback);
  }
});
onClick("emptynode", (d) => openEmptyNode(d.emptynode));
onClick("maint", (d) => {
  if (d.maint) {
    const [on, server] = [d.maint.slice(0, d.maint.indexOf(":")), d.maint.slice(d.maint.indexOf(":") + 1)];
    return askMaintenance(server, on === "on");
  }
});
onClick("maintgo", (d) => {
  if (d.maintgo) {
    const on = d.maintgo.startsWith("on:");
    const server = d.maintgo.slice(d.maintgo.indexOf(":") + 1);
    const confirm = $("#rname")?.value ?? "";
    return runAction(on ? "maintenance-on" : "maintenance-off", server, on ? `Putting ${server} in maintenance` : `Ending maintenance on ${server}`, { confirm }, () =>
      loadMoves().then(() => emit("node-changed")),
    );
  }
});
onClick("emptygo", (d, t) => {
  if (d.emptygo) {
    t.disabled = true;
    const server = d.emptygo;
    return startMoves("move-off", server)
      .then((id) => followMoves(id, `Emptying ${server}`))
      .catch((err) => dialog(`<h3>Nothing moved</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`));
  }
});
onClick("movestop", (d, t) => {
  if (d.movestop) {
    t.disabled = true;
    return stopMoves(d.movestop).catch((err) => dialog(`<h3>The moves didn't stop</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`));
  }
});
onClick("rebootnow", (d, _t) => {
  // Proxmox's updater window, only where the run can't be used (Rocky 2026-12-03: "keep it for those two cases").
  // The restart a one-node update left (ADR 0045): its own confirm, saying BossMox goes away with the node (R15).
  if (d.rebootnow) return confirmRestartNow(d.rebootnow);
});
onClick("rebootgo", (d) => runAction("restart-now", d.rebootgo, `Restarting ${d.rebootgo}`, { confirm: "reboot" }, () => refresh()));
onClick("startleft", (d) => {
  if (d.startleft) {
    const server = d.startleft;
    const l = my.moves?.leftOff?.[server];
    if (!l) return;
    return confirmAction(
      `Start ${l.guests.length === 1 ? l.guests[0].name : `these ${l.guests.length} guests`}?`,
      `${l.guests.map((g) => g.name).join(", ")} on ${server}. Each is started and BossMox waits until Proxmox shows it running.`,
      "Start",
      () => runAction("start-left-off", server, "Starting", { confirm: server }, () => refresh()),
    );
  }
});

/** The moves as last loaded. */
export const knownMoves = () => my.moves;
