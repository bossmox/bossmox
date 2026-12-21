/* High availability on a guest and in the HA app (ADR 0057): the badge, the buttons, their dialogs, and the notice. */
import { $, esc } from "../core/dom.js";
import { signal } from "../core/api.js";
import { confirmAction, dialog, formError, setPending } from "../core/dialog.js";
import { runAction } from "../core/tasks.js";
import { cluster, onlineNodes, refresh } from "../core/live.js";
import { onClick } from "../core/events.js";
import { emit } from "../core/bus.js";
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
  refresh();
  emit("ha-changed");
};

/* The latest start HA made that nobody asked for, per guest, kept a minute (ADR 0057). */
const notices = new Map();
const NOTICE_WORDS = {
  restarted: (e, v) =>
    `HA started ${v.name} again ${when(e.at)}, on ${e.node}. It had gone off without HA being told, which is what a shutdown from inside the guest does, and HA keeps it running. To switch it off and keep it off, use Turn off; to work on it, Pause HA.`,
  recovered: (e, v) => `HA started ${v.name} on ${e.node} ${when(e.at)}, after ${e.from} stopped answering.`,
  "start-failed": (e, v) => `HA tried to start ${v.name} on ${e.node} ${when(e.at)} and it failed: ${e.problem}`,
};

export function haNotice(v) {
  const n = notices.get(v.id);
  const e = n?.events?.[0];
  if (!e || !NOTICE_WORDS[e.kind]) return "";
  return `<div class="advice"><div><b>${e.kind === "start-failed" ? "HA couldn't start it" : "HA started it again"}</b>${esc(NOTICE_WORDS[e.kind](e, v))}</div></div>`;
}

/** Reads the guest's last day from HA's point of view, then redraws the box it was asked for. */
export async function loadHaNotice(v, box) {
  const n = notices.get(v.id);
  if (n && Date.now() - n.at < 60000) return;
  notices.set(v.id, { at: Date.now(), events: n?.events ?? [] });
  try {
    const h = await signal(`api/ha-history?id=${v.id}`);
    notices.set(v.id, { at: Date.now(), events: h.events });
    const el = $(box);
    if (el) el.innerHTML = haNotice(v);
  } catch {
    // The notice is extra: without it the panel still says what HA does.
  }
}

/* The dialogs. */

function askTurn(on, v) {
  const help = on
    ? null
    : {
        guest: v.id,
        waiting: `Waiting for ${v.name} to respond. Some systems ignore this request. If it doesn't answer, Proxmox gives up, or you can force it off now.`,
        failed: `${v.name} didn't respond, so it's still running. Some systems ignore this request. Force off cuts the power, and anything unsaved is lost.`,
      };
  confirmAction(
    on ? `Turn on ${v.name}?` : `Turn off ${v.name}?`,
    on
      ? `HA starts ${v.name} and keeps it running from now on.`
      : `HA shuts ${v.name} down properly and keeps it off until it's turned on again. This is the way to switch off a guest HA looks after: a shutdown from inside it doesn't tell HA, so HA starts it again.`,
    on ? "Turn on" : "Turn off",
    () => runAction("guest-power", v.node, `${on ? "Turning on" : "Turning off"} ${v.name}`, { ...guestBody(v), power: on ? "start" : "shutdown", confirm: String(v.id) }, changed, help),
  );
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
  setPending(() => runAction("ha-move", v.node, `Moving ${v.name}`, { id: v.id, node: $("#hagoto").value, how: live && $("#hagohow").value === "migrate" ? "migrate" : "relocate" }, changed));
  dialog(`<h3>Move ${esc(v.name)} with HA</h3><p>HA moves it and keeps looking after it on the node you pick. A rule that keeps it on ${esc(v.node)} can stop HA moving it there.</p>
    <label class="field"><span>Move it to</span><select id="hagoto">${to.map((n) => `<option>${esc(n)}</option>`).join("")}</select></label>
    ${live ? `<label class="field"><span>How</span><select id="hagohow"><option value="migrate">While it runs (no downtime)</option><option value="relocate">Shut it down here, start it there</option></select></label>` : `<p class="meta">${v.type === "lxc" && v.running ? "A container is shut down here and started there." : "It's off, so it's moved and stays off."}</p>`}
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

function askDrop(v) {
  confirmAction(`Stop protecting ${v.name}?`, `HA won't look after ${v.name} any more: it won't start it on another node if ${v.node} fails. It stays as it is now.`, "Stop protecting", () =>
    runAction("ha-unprotect", v.node, `Stop protecting ${v.name}`, { id: v.id }, changed),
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
