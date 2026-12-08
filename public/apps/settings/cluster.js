/* Settings: heartbeat link and tie-breaker. */
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { closeDialog, closeRow, confirmAction, dialog, formError } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";
import { onlineNodes } from "../../core/live.js";
import { loadSettings } from "./settings.js";

import { onClick } from "../../core/events.js";
import { runAction, setAfterTask, setTaskRunning } from "../../core/tasks.js";
import { my } from "./state.js";
import { show } from "../../core/windows.js";
import { emit } from "../../core/bus.js";
import { HA_WORDS } from "../../features/forms.js";

/* Redundancy (ADR 0035): a backup network for the cluster heartbeat, set up here when every node has a second port. */
const HB_WHY =
  "The nodes check on each other over one network. If it has trouble, they lose touch, and HA can restart a node to protect its guests. A second network on its own port keeps them in touch.";

export function redundancySection() {
  const v = my.heartbeat?.view;
  if (!v || v.state === "single") return "";
  const guests = my.haList ?? [];
  const haRows = `<div class="setrow"><div class="hctext"><b>Guests HA keeps running</b><small>${guests.length ? "If a node fails, HA starts these on another node. Turn it on for a guest from its page." : "None yet. Turn it on for a guest from its page, under Keep this guest running."}</small>${guests.map((g) => `<div class="snap"><div>${esc(g.name)}<small>On ${esc(g.node)}. ${esc(HA_WORDS[g.state] ?? g.state)}</small></div><div class="actions"><button class="btn" data-haoff="${g.id}">Stop protecting</button></div></div>`).join("")}</div></div>`;
  const job = my.heartbeat.job;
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
  const t = my.tieBreaker;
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

export function openTieBreakerSetup() {
  const v = my.tieBreaker?.view;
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

export async function startTieBreaker() {
  const v = my.tieBreaker?.view;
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

export async function watchTieBreaker() {
  setTaskRunning(true);
  my.tbWatch = (my.tbWatch ?? 0) + 1;
  const me = my.tbWatch;
  for (;;) {
    let t;
    try {
      t = await signal("api/tiebreaker");
    } catch (err) {
      setTaskRunning(false);
      if (err.message === "signed out") return;
      return dialog(`<h3>Lost sight of it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
    }
    if (me !== my.tbWatch) return;
    const j = t.job;
    const steps = (j?.steps ?? [])
      .map((s) => `<div class="hbstep"><span class="dot ${s.state === "ok" ? "running" : s.state === "failed" ? "warn" : "busy"}" aria-hidden="true"></span><span>${esc(s.text)}</span></div>`)
      .join("");
    const done = j && !j.running;
    my.tieBreaker = t;
    if (done && j.result === "ready") {
      setTaskRunning(false);
      return dialog(`<h3>The nodes are ready</h3><div class="hbsteps">${steps}</div>
        <p><b>3. In ${esc(j.node)}'s console</b>, the command <code>pvecm qdevice setup ${esc(j.address)}</code> is typed in for you. Press Enter, type <b>yes</b> if it asks about the vote machine's key, then type the vote machine's root password. When it finishes, come back to Settings and press Check the vote.</p>
        <div class="row-end"><button class="btn" data-dlg="cancel">Later</button><button class="btn primary" data-tbconsole="1">Open the console</button></div>`);
    }
    dialog(
      `<h3>${done ? "It stopped" : "Preparing the tie-breaker"}</h3><div class="hbsteps" aria-live="polite">${steps || "<p>Starting.</p>"}</div>${done && j.error ? `<p class="loginerr">${esc(j.error)}</p>` : ""}${done ? closeRow : ""}`,
    );
    if (done) {
      setTaskRunning(false);
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

export function openTieBreakerConsole() {
  const j = my.tieBreaker?.job;
  if (!j) return;
  closeDialog();
  show("console", {
    node: j.node,
    typed: `pvecm qdevice setup ${j.address}`,
    help: `The tie-breaker setup is typed in. Press Enter, type yes if it asks about the vote machine's key, then the vote machine's root password. Then close this and press Check the vote in Settings.`,
    title: `Tie-breaker: ${j.node}`,
  });
}

export async function verifyTieBreaker() {
  dialog(`<h3>Checking the vote</h3><p>Reading the cluster's votes on a node.</p>`);
  try {
    const r = await signal("api/tiebreaker?verify=1");
    const after = my.tieBreaker?.view?.after;
    dialog(
      r.voting
        ? `<h3>The tie-breaker is voting</h3><p>The cluster has ${r.total} votes, so it keeps its majority when one node is down.</p>${after ? `<p class="meta">Password sign-in for root on the vote machine can go again. As root there, run:</p><pre class="tblines">${esc(after)}</pre>` : ""}${closeRow}`
        : `<h3>Not voting yet</h3><p class="loginerr">The cluster has ${r.total ?? "?"} votes and no tie-breaker vote. If the setup in the console didn't finish, run it again there; if it did, give it a minute and check again.</p>${closeRow}`,
    );
    setAfterTask(() => loadSettings());
  } catch (err) {
    if (err.message === "signed out") return;
    dialog(`<h3>Couldn't check</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}

export function openHeartbeatSetup() {
  const v = my.heartbeat?.view;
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

export async function startHeartbeat() {
  const v = my.heartbeat?.view;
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
export async function watchHeartbeat() {
  setTaskRunning(true);
  my.hbWatch = (my.hbWatch ?? 0) + 1;
  const me = my.hbWatch;
  for (;;) {
    let h;
    try {
      h = await signal("api/heartbeat");
    } catch (err) {
      setTaskRunning(false);
      if (err.message === "signed out") return;
      return dialog(
        `<h3>Lost sight of it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")} The change carries on; open Settings again to see how it ended.</p>${closeRow}`,
      );
    }
    if (me !== my.hbWatch) return;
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
      setTaskRunning(false);
      my.heartbeat = h;
      setAfterTask(() => {
        emit("health-changed", { drop: true });
        loadSettings();
      });
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("haoff", (d, _t) => {
  if (d.haoff) {
    const g = (my.haList ?? []).find((x) => x.id === Number(d.haoff));
    if (!g) return;
    return confirmAction(`Stop protecting ${g.name}?`, `HA won't restart ${g.name} on another node any more if ${g.node} fails. It keeps running where it is.`, "Stop protecting", () =>
      runAction("ha-unprotect", g.node, `Stop protecting ${g.name}`, { id: g.id }, () => loadSettings()),
    );
  }
});
onClick("tbsetup", () => openTieBreakerSetup());
onClick("tbgo", () => startTieBreaker());
onClick("tbwatch", () => watchTieBreaker());
onClick("tbconsole", () => openTieBreakerConsole());
onClick("tbverify", () => verifyTieBreaker());
onClick("tbcopy", (d, _t, e) => {
  if (d.tbcopy) {
    const text = (my.tieBreaker?.view?.lines ?? []).join("\n");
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
});
onClick("hbsetup", () => openHeartbeatSetup());
onClick("hbgo", () => startHeartbeat());
onClick("hbwatch", () => watchHeartbeat());
