/* The High availability app (ADR 0057): HA's status, every protected guest, the rules, and what HA did lately. */
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { showLogin } from "../../core/session.js";
import { closeDialog, closeRow, confirmAction, dialog } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { cluster, generation, onlineNodes, refresh } from "../../core/live.js";
import { NEXT, onChange, onClick } from "../../core/events.js";
import { isOpen, registerApp } from "../../core/windows.js";
import { onAhead } from "../../core/ahead.js";
import { emit, listen, onSignOut } from "../../core/bus.js";
import { when } from "../../core/format.js";
import { HA_WORDS } from "../../features/forms.js";
import { haBadge, haButtons } from "../../features/ha.js";
import { helpAppLink } from "../../features/help-link.js";
import { rulesPane } from "./rules.js";
import { my } from "./state.js";

const TABS = [
  ["guests", "Guests"],
  ["status", "Status"],
  ["rules", "Rules"],
  ["history", "What HA did"],
];

/** Proxmox's four shutdown policies, in plain words (Proxmox's HA documentation, "Shutdown Policy"). */
export const POLICY_WORDS = {
  conditional: [
    "Depends on the kind of shutdown (Proxmox's default)",
    "A restart leaves guests on the node, waiting for it to come back; a shutdown starts them on another node once the node is gone.",
  ],
  freeze: ["Wait for the node", "Guests stay on the node and wait for it to come back, however it went down."],
  failover: ["Start them elsewhere", "Once the node is down, HA starts its guests on another node."],
  migrate: ["Move them first", "Before the node goes down, HA moves its guests to other nodes, and brings them back after."],
};

const NODE_WORDS = {
  active: "Looking after guests",
  idle: "Nothing to look after on this node",
  maintenance: "In maintenance: HA moves its guests away",
  dead: "Not answering",
  unknown: "State unknown",
};

const FENCING_WORDS = {
  armed: "Armed: a node that loses touch with the others restarts itself, and HA starts its guests elsewhere.",
  standby: "Standing by: nothing to protect yet.",
  disarmed: "Turned off for the whole cluster. Health check can turn it back on.",
  disarming: "Being turned off for the whole cluster.",
};

const EVENT_WORDS = {
  restarted: (e) => `HA started it again on ${e.node}. It had gone off without HA being told, which is what a shutdown from inside the guest does (or its node losing power for a moment).`,
  "hand-start": (e) => `${e.who} started it themselves, not through HA.`,
  "hand-stop": (e) => `${e.who} turned it off themselves, not through HA.`,
  "unasked-start": (e) =>
    `HA started it on ${e.node} with nobody asking: it had gone off without HA being told (as a shutdown from inside does), or it had just been protected or its HA setting turned on.`,
  started: (e) => `HA started it on ${e.node}: its HA setting was changed to keep it running.`,
  recovered: (e) => `HA started it on ${e.node} after ${e.from} stopped answering.`,
  "start-failed": (e) => `HA tried to start it on ${e.node} and it failed: ${e.problem}`,
  moved: (e) =>
    e.problem
      ? `HA tried to move it from ${e.node} and it failed: ${e.problem}`
      : `HA moved it from ${e.node}${e.to ? ` to ${e.to}` : ""}: asked for with Move, or on its own for a rule, a node shutting down, or to balance load.`,
  stopped: (e) =>
    e.problem
      ? `HA tried to turn it off on ${e.node} and it failed, so it's still running: ${e.problem}`
      : `HA turned it off on ${e.node}: its HA setting was changed to keep it off, or its node was shutting down.`,
  "asked-start": (e) => `${e.who} turned it on.`,
  "asked-stop": (e) => `${e.who} turned it off.`,
  "asked-move": (e) => `${e.who} moved it.`,
};

/** The guest as the shared buttons want it: live data, with HA's state from the app's own read. */
function liveGuest(g) {
  const v = cluster()?.vms.find((x) => x.id === g.id);
  return { ...(v ?? { id: g.id, name: g.name, node: g.node, type: g.type, running: g.running }), ha: g.state || g.request };
}

function guestsPane(s) {
  const top = `<div class="setbtnrow"><p class="meta">HA starts these on another node if theirs fails, and keeps each one as it's set: running, off, or left alone while paused.</p><button class="btn primary" data-haprotect="1">Protect guests</button></div>`;
  if (!s.guests.length) return `${top}<p class="empty">No guests are protected yet. Protect guests picks them; each is checked first.</p>`;
  return `${top}${s.guests
    .map((g) => {
      const v = liveGuest(g);
      return `<div class="snap"><div><b>${esc(g.name)}</b> ${haBadge(v.ha)}<small>On ${esc(g.node)}. ${esc(HA_WORDS[g.state] ?? g.state)}. ${v.running ? "Running" : "Off"} now. If it fails to start: ${g.maxRestart} ${g.maxRestart === 1 ? "restart" : "restarts"}, then ${g.maxRelocate} ${g.maxRelocate === 1 ? "move" : "moves"}.${g.rules.length ? ` ${s.rules ? "Rules" : "Group"}: ${esc(g.rules.join(", "))}.` : ""}${g.comment ? ` ${esc(g.comment)}` : ""}</small></div><div class="actions">${haButtons(v)}</div></div>`;
    })
    .join("")}`;
}

function statusPane(s) {
  const policies = Object.entries(POLICY_WORDS);
  return `<div class="facts">
      <div class="fact"><label>Majority (quorum)</label><b>${s.quorum ? "Yes" : "No: HA can't start, stop or move anything"}</b></div>
      <div class="fact"><label>HA's manager</label><b>${s.manager ? `${esc(s.manager.node)}${s.manager.alive ? "" : ", not answering"}` : "None yet"}</b></div>
      <div class="fact"><label>Guests protected</label><b>${s.guests.length}</b></div>
    </div>
    <p class="meta">${esc(FENCING_WORDS[s.fencing] ?? (s.fencing ? `Watchdogs: ${s.fencing}.` : ""))}</p>
    <h3 class="sthd">Each node</h3>
    ${s.nodes.map((n) => `<div class="snap"><div><b><span class="dot ${n.state === "dead" ? "bad" : n.state === "maintenance" ? "warn" : "running"}"></span>${esc(n.name)}</b><small>${esc(NODE_WORDS[n.state] ?? n.state)}</small></div></div>`).join("") || `<p class="empty">No node has reported to HA yet.</p>`}
    <h3 class="sthd">When a node shuts down or restarts</h3>
    <p class="meta">What HA does with that node's guests when it's shut down or restarted outside BossMox. BossMox's own restarts move guests first either way.</p>
    ${s.policy === null ? `<p class="loginerr">BossMox couldn't read the cluster's options, so which of these is set isn't shown.</p>` : ""}
    ${policies.map(([k, [title, line]]) => `<label class="check hapolicy"><input type="radio" name="hapolicy" value="${k}" ${(my.policyPick ?? s.policy) === k ? "checked" : ""}><span><b>${esc(title)}</b><small>${esc(line)}</small></span></label>`).join("")}
    <div class="row-end"><button class="btn primary" data-hapolicysave="1">Save</button></div>`;
}

function historyPane() {
  const h = my.history;
  if (!h) return `<p class="empty">${esc(my.historyError || "Reading every node's tasks from the last 7 days.")}</p>`;
  const missing = `${h.unreachable.length ? `<p class="meta">Couldn't reach ${esc(h.unreachable.join(", "))}, so what HA did there isn't here.</p>` : ""}${
    h.cut?.length ? `<p class="meta">${esc(h.cut.join(", "))} had more tasks than BossMox reads at once, so the oldest there may be missing.</p>` : ""
  }`;
  if (!h.events.length) return `${missing}<p class="empty">Nothing in the last 7 days.</p>`;
  return `${missing}${h.events
    .map(
      (e) =>
        `<div class="snap haevent ${e.kind.startsWith("asked") || e.kind.startsWith("hand") ? "" : "own"}"><div><b>${esc(e.name)}</b><small>${esc(when(e.at))}. ${esc(EVENT_WORDS[e.kind]?.(e) ?? e.kind)}</small></div><div class="actions"><button class="btn" data-taskview="${esc(e.upid)}" data-tasknode="${esc(e.node)}">Log</button></div></div>`,
    )
    .join("")}`;
}

export function drawHa() {
  const box = $("#habox");
  if (!box) return;
  const s = my.status;
  const tab = my.tab ?? "guests";
  const tabs = `<div class="tabs" role="tablist">${TABS.map(([k, l]) => `<button role="tab" aria-selected="${tab === k}" class="${tab === k ? "on" : ""}" data-hatab="${k}">${l}</button>`).join("")}</div>`;
  if (!s) {
    box.innerHTML = `${tabs}<p class="${my.error ? "loginerr" : "empty"}">${esc(my.error || "Reading HA's status from Proxmox.")}</p>`;
    return;
  }
  const pane = { guests: guestsPane, status: statusPane, rules: rulesPane, history: historyPane }[tab](s);
  box.innerHTML = `${tabs}${my.error ? `<p class="loginerr">${esc(my.error)}</p>` : ""}<div class="tabpane">${pane}</div><p class="meta">${helpAppLink("ha-basics", "How HA works")}</p>`;
}

export async function loadHa() {
  const run = generation();
  try {
    const s = await signal("api/ha-status");
    if (run !== generation()) return;
    const changed = JSON.stringify(s) !== JSON.stringify(my.status) || my.error;
    my.status = s;
    my.error = "";
    if (changed) drawHa();
  } catch (err) {
    if (err.message === "signed out" || run !== generation()) return;
    my.error = err.message || "BossMox lost contact with Proxmox.";
    drawHa();
  }
}

async function loadHistory() {
  const run = generation();
  try {
    const h = await signal("api/ha-history");
    if (run !== generation()) return;
    my.history = h;
    my.historyError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== generation()) return;
    my.historyError = err.message || "BossMox lost contact with Proxmox.";
  }
  if ((my.tab ?? "guests") === "history") drawHa();
}

/* Protect several at once: each is checked as one would be; what's refused says why. */
function askProtect() {
  const s = my.status;
  const inHa = new Set((s?.guests ?? []).map((g) => g.id));
  const can = (cluster()?.vms ?? []).filter((v) => !v.template && !inHa.has(v.id)).sort((a, b) => a.name.localeCompare(b.name));
  if (!can.length) return dialog(`<h3>Every guest is protected</h3><p>There's nothing left to add.</p>${closeRow}`);
  const first = !s?.guests.length
    ? `<div class="advice hafence"><div><b>This turns on fencing for the whole cluster</b>From now on, a node that loses touch with the others for about a minute restarts itself, and HA starts its protected guests on another node. That's right when a node has really failed. It's wrong when the node was fine and only its heartbeat network was busy: Health check says whether yours has a backup network.</div></div>`
    : "";
  dialog(`<h3>Protect guests with HA</h3><p>Pick the guests HA should keep running. Each one is checked first: its disks must be on storage every node shares, and it needs somewhere to go.</p>${first}
    <div class="hapick">${can.map((v) => `<label class="check"><input type="checkbox" value="${v.id}"> ${esc(v.name)} <small>${v.type === "lxc" ? "Container" : "VM"} on ${esc(v.node)}${v.running ? "" : ". Off now: HA starts it once it's protected"}</small></label>`).join("")}</div>
    <p class="loginerr" id="formerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-haprotectgo="1">Protect</button></div>`);
}

async function protectPicked() {
  const ids = [...document.querySelectorAll(".hapick input:checked")].map((i) => Number(i.value));
  if (!ids.length) {
    const e = $("#formerr");
    e.textContent = "Pick at least one guest.";
    e.hidden = false;
    return;
  }
  const server = onlineNodes()[0];
  dialog(`<h3>Protecting ${ids.length === 1 ? "1 guest" : `${ids.length} guests`}</h3><p>Checking each one, then handing it to HA.</p>`);
  try {
    const res = await post("api/action/ha-protect-many", { server, ids });
    if (res.status === 401) {
      closeDialog();
      return showLogin("You've been signed out. Sign in again to continue.");
    }
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    const { done, refused } = body.task;
    dialog(`<h3>${done.length ? `HA protects ${done.length === 1 ? "1 more guest" : `${done.length} more guests`}` : "Nothing was protected"}</h3>
      ${done.length ? `<p>${esc(done.join(", "))}.</p>` : ""}
      ${refused.map((r) => `<p class="loginerr"><b>${esc(r.name)}:</b> ${esc(r.why)}</p>`).join("")}${closeRow}`);
  } catch (err) {
    dialog(`<h3>Couldn't protect them</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  refresh();
  loadHa();
}

function savePolicy() {
  const picked = document.querySelector('input[name="hapolicy"]:checked')?.value;
  if (!picked || picked === my.status?.policy) {
    my.policyPick = null;
    return dialog(`<h3>Nothing to change</h3><p>${picked ? "That's already what HA does." : "Pick one of the choices first."}</p>${closeRow}`);
  }
  const [title] = POLICY_WORDS[picked];
  confirmAction(`Change what HA does when a node shuts down?`, `From now on: ${title.toLowerCase()}. ${POLICY_WORDS[picked][1]}`, "Change it", () =>
    runAction("ha-policy", onlineNodes()[0], "Changing HA's shutdown policy", { policy: picked }, () => {
      my.policyPick = null;
      loadHa();
      // Health check and Settings read the same cluster option.
      emit("health-changed", { drop: true, load: isOpen("health") });
      emit("settings-changed");
    }),
  );
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("hatab", (d) => {
  my.tab = d.hatab;
  if (d.hatab === "history") loadHistory();
  drawHa();
});
onClick("haprotect", () => askProtect());
onClick("haprotectgo", () => protectPicked());
onClick("hapolicysave", () => savePolicy());
// A choice picked but not saved yet survives the redraws HA's status brings (review 0.3.9 T).
onChange((e) => {
  if (e.target.name !== "hapolicy") return NEXT;
  my.policyPick = e.target.value;
});
listen("ha-changed", () => {
  if (isOpen("ha")) {
    loadHa();
    if (my.tab === "history") loadHistory();
  }
});

/* The window (ADR 0046). */
registerApp("ha", {
  title: "High availability",
  color: "#B4532A",
  w: 820,
  h: 640,
  ahead: true,
  glyph: '<path d="M16 4l10 4v7c0 6.5-4.3 11-10 13-5.7-2-10-6.5-10-13V8z"/><path d="M11 16.5l3.5 3.5 6.5-7"/>',
  view: () => `<div id="habox" class="bkbox"></div>`,
  opened: () => {
    my.policyPick = null;
    drawHa();
    loadHa();
    if (my.tab === "history") loadHistory();
  },
});
onAhead(45, async ({ first }) => {
  if (first || isOpen("ha")) await loadHa();
});
onSignOut(() => {
  my.status = null;
  my.history = null;
  my.error = "";
  my.historyError = "";
  my.policyPick = null;
});
