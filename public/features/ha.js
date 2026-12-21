/* High availability on a guest and in the HA app (ADR 0057): the badge, the buttons, their dialogs, and the notice. */
import { $, esc } from "../core/dom.js";
import { signal } from "../core/api.js";
import { closeRow, confirmAction, dialog, formError, setPending } from "../core/dialog.js";
import { runAction } from "../core/tasks.js";
import { cluster, generation, onlineNodes, refresh } from "../core/live.js";
import { onClick } from "../core/events.js";
import { emit, onSignOut } from "../core/bus.js";
import { when } from "../core/format.js";
import { guestBody } from "./forms.js";

/** HA's state as a few words for the badge. Proxmox reports a guest set to disabled as stopped. */
const BADGE = {
  started: "kept running",
  stopped: "kept off",
  ignored: "paused",
  disabled: "off",
  error: "gave up",
  fence: "recovering",
  recovery: "recovering",
  migrate: "moving",
  relocate: "moving",
  request_start_balance: "moving",
  freeze: "waiting for its node",
  request_stop: "turning off",
  starting: "starting",
  queued: "starting",
};

export const haBadge = (state) =>
  state ? `<span class="habadge${state === "ignored" ? " paused" : state === "error" || state === "fence" ? " bad" : ""}" title="High availability">HA: ${esc(BADGE[state] ?? state)}</span>` : "";

/** What HA does for a guest in this state, in a sentence or two. */
export function haExplain(v) {
  if (v.ha === "ignored")
    return `HA is leaving ${v.name} alone: it can be shut down any way, from inside too, and stays as it is. HA won't start it on another node if ${v.node} fails until HA is resumed.`;
  if (v.ha === "stopped") return `HA keeps ${v.name} off until it's turned on here. If ${v.node} fails, HA keeps it off on another node.`;
  if (v.ha === "error") return `HA tried to start ${v.name} more times than its limits allow and gave up. Health check has the fix.`;
  return `If ${v.node} fails, HA starts ${v.name} on another node. HA also starts it again whenever it goes off without HA being told, which is what a shutdown from inside the guest does. To switch it off, use Turn off here.`;
}

/** The buttons for one HA guest: the same on the guest's page and in the High availability app. */
export function haButtons(v) {
  const id = `data-haguest="${v.id}"`;
  if (v.ha === "ignored") return `<button class="btn primary" data-hapause="0" ${id}>Resume HA</button><button class="btn" data-hadrop="1" ${id}>Stop protecting</button>`;
  if (v.ha === "error") return `<button class="btn primary" data-open="health">Open Health check</button><button class="btn" data-hadrop="1" ${id}>Stop protecting</button>`;
  const many = (cluster()?.nodes.length ?? 0) > 1;
  return `${v.running ? `<button class="btn" data-haturn="off" ${id}>Turn off</button>` : `<button class="btn primary" data-haturn="on" ${id}>Turn on</button>`}<button class="btn" data-hapause="1" ${id}>Pause HA</button>${many ? `<button class="btn" data-hago="1" ${id}>Move</button>` : ""}<button class="btn" data-haset="1" ${id}>Limits</button><button class="btn" data-hadrop="1" ${id}>Stop protecting</button>`;
}

/**
 * For anything that only takes effect after a restart: a guest HA keeps running comes straight back if it's shut down
 * from inside, which applies the change but not on the person's schedule (Rocky, 2026-12-21).
 */
export function haRestartNote(v, withButtons = true) {
  if (!v?.ha || v.ha === "ignored" || v.ha === "stopped") return "";
  const buttons = withButtons
    ? `<span class="habtns"><button class="btn" data-haturn="off" data-haguest="${v.id}">Turn off</button><button class="btn" data-hapause="1" data-haguest="${v.id}">Pause HA</button></span>`
    : "";
  return `<span class="haline">${esc(v.name)} is under HA: shut down from inside, HA starts it again on its own. To keep it off while you work on it, use Turn off or Pause HA.${buttons}</span>`;
}

const guestOf = (id) => cluster()?.vms.find((g) => g.id === Number(id));
const changed = () => {
  // What it shows next is read again, not the minute-old notice from before the change.
  notices.clear();
  refresh();
  emit("ha-changed");
};

/* The latest start HA made that nobody asked for, per guest, kept a minute (ADR 0057). */
const notices = new Map();
const TURN_OFF = "To switch it off and keep it off, use Turn off; to work on it, Pause HA.";
const NOTICE_WORDS = {
  restarted: (e, v) =>
    `HA started ${v.name} again ${when(e.at)}, on ${e.node}. It had gone off without HA being told, which is what a shutdown from inside the guest does (or its node losing power for a moment), and HA keeps it running. ${TURN_OFF}`,
  "unasked-start": (e, v) =>
    `HA started ${v.name} ${when(e.at)}, on ${e.node}, with nobody asking. That's what HA does when a guest it keeps running goes off without HA being told, as a shutdown from inside the guest does, and right after a guest is protected or its HA setting is turned on. ${TURN_OFF}`,
  recovered: (e, v) => `HA started ${v.name} on ${e.node} ${when(e.at)}, after ${e.from} stopped answering.`,
  "start-failed": (e, v) => `HA tried to start ${v.name} on ${e.node} ${when(e.at)} and it failed: ${e.problem}`,
};
/** Events that mean the notice's start was dealt with after it: someone asked HA, or HA's setting changed. */
const SETTLED = new Set(["asked-start", "asked-stop", "asked-move", "started", "stopped", "hand-start", "hand-stop"]);

export function haNotice(v) {
  // Paused or kept off: HA isn't starting it, so a start it made earlier isn't news (review 0.3.9 A).
  if (!v.ha || v.ha === "ignored" || v.ha === "stopped") return "";
  const n = notices.get(v.id);
  const events = n?.events ?? [];
  // A stop that failed left it running: it doesn't settle what came before (round 2 L6).
  const at = events.findIndex((e) => NOTICE_WORDS[e.kind] || (SETTLED.has(e.kind) && !e.problem));
  const e = events[at];
  if (!e || !NOTICE_WORDS[e.kind]) return "";
  // A failed start that HA's next try got past isn't news on a guest that's running now.
  if (e.kind === "start-failed" && v.running) return "";
  const gaps = [...(n.unreachable ?? []), ...(n.cut ?? [])];
  const gap =
    gaps.length && (e.kind === "restarted" || e.kind === "unasked-start")
      ? ` BossMox couldn't read every task from ${gaps.join(", ")}, so this may also be HA bringing it back after a node failed.`
      : "";
  return `<div class="advice"><div><b>${e.kind === "start-failed" ? "HA couldn't start it" : e.kind === "restarted" ? "HA started it again" : "HA started it"}</b>${esc(NOTICE_WORDS[e.kind](e, v) + gap)}</div></div>`;
}

/** Reads the guest's last day from HA's point of view, then redraws the box it was asked for, if it's still this guest's. */
export async function loadHaNotice(v, box) {
  const n = notices.get(v.id);
  if (n && Date.now() - n.at < 60000) return;
  notices.set(v.id, { ...n, at: Date.now(), events: n?.events ?? [] });
  const run = generation();
  try {
    const h = await signal(`api/ha-history?id=${v.id}`);
    if (run !== generation()) return;
    notices.set(v.id, { at: Date.now(), events: h.events, unreachable: h.unreachable, cut: h.cut });
    const el = $(box);
    if (el && el.dataset.forguest === String(v.id)) el.innerHTML = haNotice(guestOf(v.id) ?? v);
  } catch {
    // The notice is extra: without it the panel still says what HA does.
  }
}

/* The dialogs. */

/** Turn off's "Wait up to" choices in minutes; the server takes only these (review 0.3.9 G; Rocky: default 10). */
const WAITS = [
  [1, "1 minute (HA's own default)"],
  [3, "3 minutes"],
  [10, "10 minutes"],
  [30, "30 minutes"],
];

function askTurn(on, v) {
  if (on)
    return confirmAction(`Turn on ${v.name}?`, `HA starts ${v.name} and keeps it running from now on.`, "Turn on", () =>
      runAction("guest-power", v.node, `Turning on ${v.name}`, { ...guestBody(v), power: "start", confirm: String(v.id) }, changed),
    );
  // HA's shutdown cuts the power once its wait is up (lab 2026-12-21: "terminating now with SIGTERM" at 60 s), so the
  // wait is a choice, and the words say what happens after it.
  setPending(() => runAction("guest-power", v.node, `Turning off ${v.name}`, { ...guestBody(v), power: "shutdown", wait: Number($("#hawait").value), confirm: String(v.id) }, changed));
  dialog(`<h3>Turn off ${esc(v.name)}?</h3><p>HA asks ${esc(v.name)} to shut down properly and keeps it off until it's turned on again. This is the way to switch off a guest HA looks after: a shutdown from inside it doesn't tell HA, so HA starts it again.</p>
    <label class="field"><span>Wait up to</span><select id="hawait">${WAITS.map(([m, label]) => `<option value="${m}" ${m === 10 ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>
    <p class="meta">If ${esc(v.name)} hasn't shut down by then, HA cuts its power, and anything unsaved is lost. A Windows guest installing updates as it shuts down can need the longer waits.</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-dlg="ok">Turn off</button></div>`);
}

function askPause(on, v) {
  if (on)
    return confirmAction(
      `Pause HA for ${v.name}?`,
      `HA leaves ${v.name} alone until HA is resumed: it can be shut down any way, from inside too, have its hardware changed and be started again, and HA won't step in. While it's paused, HA won't start ${v.name} on another node if ${v.node} fails.`,
      "Pause HA",
      () => runAction("ha-pause", v.node, `Pausing HA for ${v.name}`, { id: v.id, on: true }, changed),
    );
  confirmAction(
    `Resume HA for ${v.name}?`,
    `HA looks after ${v.name} again, as it is now: ${v.running ? "running, so HA keeps it running" : "off, so HA keeps it off until it's turned on"}.`,
    "Resume HA",
    () => runAction("ha-pause", v.node, `Resuming HA for ${v.name}`, { id: v.id, on: false }, changed),
  );
}

function askMove(v) {
  const to = onlineNodes().filter((n) => n !== v.node);
  if (!to.length) return dialog(`<h3>Nowhere to move ${esc(v.name)}</h3><p>No other node is online.</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`);
  const live = v.type === "qemu" && v.running;
  setPending(() =>
    runAction("ha-move", v.node, `Moving ${v.name}`, { id: v.id, node: $("#hagoto").value, how: live && $("#hagohow").value === "migrate" ? "migrate" : "relocate", confirm: String(v.id) }, changed),
  );
  const off =
    v.type === "lxc" && v.running
      ? "A container is shut down here and started there."
      : v.ha === "stopped"
        ? "It's off, so it's moved and stays off."
        : "It's off now; HA keeps it running, so HA starts it there.";
  dialog(`<h3>Move ${esc(v.name)} with HA</h3><p>HA moves it and keeps looking after it on the node you pick. A rule that keeps it on ${esc(v.node)} can stop HA moving it there.</p>
    <label class="field"><span>Move it to</span><select id="hagoto">${to.map((n) => `<option>${esc(n)}</option>`).join("")}</select></label>
    ${live ? `<label class="field"><span>How</span><select id="hagohow"><option value="migrate">While it runs (no downtime)</option><option value="relocate">Shut it down here, start it there</option></select></label>` : `<p class="meta">${esc(off)}</p>`}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-dlg="ok">Move</button></div>`);
}

async function askLimits(v) {
  dialog(`<h3>${esc(v.name)}'s HA limits</h3><p>Reading them from Proxmox.</p>`);
  let g;
  try {
    g = (await signal("api/ha-status")).guests.find((x) => x.id === v.id);
  } catch (err) {
    if (err.message === "signed out") return;
    return dialog(
      `<h3>Couldn't read them</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
    );
  }
  if (!g) return dialog(`<h3>${esc(v.name)} isn't in HA any more</h3><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`);
  const tick = (key, on, label, help) => (on === null ? "" : `<label class="check"><input type="checkbox" id="ha${key}" ${on ? "checked" : ""}> ${esc(label)}<small>${esc(help)}</small></label>`);
  limitsFor = { v, g };
  dialog(`<h3>${esc(v.name)}'s HA limits</h3><p>What HA does when ${esc(v.name)} fails to start: try again on the same node, then try other nodes. Past both, HA gives up and Health check offers the fix.</p>
    <label class="field"><span>Restarts on the same node</span><input id="hamr" type="number" min="0" max="100" value="${Number(g.maxRestart)}"></label>
    <label class="field"><span>Moves to another node</span><input id="hamrl" type="number" min="0" max="100" value="${Number(g.maxRelocate)}"></label>
    ${tick("fb", g.failback, "Go back to the preferred node", "When a node its rule prefers more comes back, HA moves it there.")}
    ${tick("ar", g.autoRebalance, "Let HA move it to balance load", "HA may move it to a less busy node.")}
    <label class="field"><span>Notes</span><input id="hanote" maxlength="4096" value="${esc(g.comment)}"></label>
    <p class="loginerr" id="formerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-halimsave="1">Save</button></div>`);
}

/** The guest the limits dialog is for, and what Proxmox had when it opened. */
let limitsFor = null;
function saveLimits() {
  if (!limitsFor) return;
  const { v, g } = limitsFor;
  const values = { maxRestart: Number($("#hamr").value), maxRelocate: Number($("#hamrl").value), comment: $("#hanote").value };
  if (g.failback !== null) values.failback = $("#hafb").checked;
  if (g.autoRebalance !== null) values.autoRebalance = $("#haar").checked;
  for (const [k, label] of [
    ["maxRestart", "Restarts on the same node"],
    ["maxRelocate", "Moves to another node"],
  ])
    if ($(`#${k === "maxRestart" ? "hamr" : "hamrl"}`).value === "" || !Number.isInteger(values[k]) || values[k] < 0 || values[k] > 100) return formError(`${label} is a whole number from 0 to 100.`);
  limitsFor = null;
  return runAction("ha-settings", v.node, `Saving ${v.name}'s HA limits`, { id: v.id, values }, changed);
}

/** Names the rules the guest leaves with it: Proxmox takes it out of each, and deletes a rule left with no guest (review 0.3.9 N). */
let dropAsk = 0;
async function askDrop(v) {
  // A dialog first, so nothing else can be clicked while its rules are read (review 0.3.9 round 2). Only the newest ask,
  // still open, goes on: a Close, or Stop protecting on another guest, drops this one's answer.
  dialog(`<h3>Stop protecting ${esc(v.name)}?</h3><p>Reading its HA rules from Proxmox.</p>${closeRow}`);
  const mine = ++dropAsk;
  const run = generation();
  let leaves = "";
  let rules = [];
  try {
    const s = await signal("api/ha-status");
    // Proxmox 8's groups stay when emptied; only Proxmox 9's rules are deleted.
    rules = s.rules ? (s.guests.find((x) => x.id === v.id)?.rules ?? []) : [];
    if (rules.length) leaves = ` It also comes out of ${rules.length === 1 ? "the rule" : "the rules"} ${rules.join(", ")}; a rule left with no guest in it is deleted.`;
  } catch (err) {
    if (err.message === "signed out") return;
    leaves = " BossMox couldn't read its HA rules: it also comes out of any rule it's in, and a rule left with no guest in it is deleted.";
  }
  if (run !== generation() || mine !== dropAsk || !$("#scrim").classList.contains("on")) return;
  confirmAction(
    `Stop protecting ${v.name}?`,
    `HA won't look after ${v.name} any more: it won't start it on another node if ${v.node} fails. It stays as it is now.${leaves}`,
    "Stop protecting",
    () => runAction("ha-unprotect", v.node, `Stop protecting ${v.name}`, { id: v.id }, changed),
    leaves !== "",
  );
}

/* Buttons this module answers (ADR 0046). */
const guestFor = (d) => guestOf(d.haguest);
onClick("haturn", (d) => {
  const v = guestFor(d);
  if (v) return askTurn(d.haturn === "on", v);
});
onClick("hapause", (d) => {
  const v = guestFor(d);
  if (v) return askPause(d.hapause === "1", v);
});
onClick("hago", (d) => {
  const v = guestFor(d);
  if (v) return askMove(v);
});
onClick("haset", (d) => {
  const v = guestFor(d);
  if (v) return askLimits(v);
});
onClick("hadrop", (d) => {
  const v = guestFor(d);
  if (v) return askDrop(v);
});
onClick("halimsave", () => saveLimits());

// Nothing of one person's HA view stays for the next one on this browser (review 0.3.9 K).
onSignOut(() => {
  notices.clear();
  limitsFor = null;
});
