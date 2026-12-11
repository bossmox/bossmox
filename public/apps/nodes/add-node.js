/*
 * Nodes → Add a node (ADR 0047), done from the person's own computer. Three screens: the new node's address, then
 * its certificate and root password (step 1, checked by BossMox), then what it will have and the cluster's root
 * password (step 2, the join). Password boxes are emptied as soon as they're read.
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
import { emit, onSignOut } from "../../core/bus.js";

/** What this module remembers while the page is open: the node being added, never a password. */
const my = { seen: null, checked: null, watch: 0 };

const LAN = "Only do this on a network you control: BossMox checks the new node by its root password, and someone already on that network could pose as it.";

/** Sends one step; the reply's `task` carries what the next screen shows. */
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

export async function openAddNode() {
  // A join already going: show it rather than start another.
  try {
    const now = await signal("api/add-node");
    if (now.job?.running) return watchAddNode();
  } catch (err) {
    if (err.message === "signed out") return;
  }
  my.seen = null;
  my.checked = null;
  dialog(`<h3>Add a node</h3><p class="helpline">${helpAppLink("add-a-node", "How adding a node works")}</p>
    <p>Install Proxmox VE on the new machine first, the same major version as this cluster. Give it its own name, set its root password and note its address. Then come back here: everything else is done from this screen.</p>
    <label class="field"><span>The new node's address</span><input id="anaddr" autocomplete="off" spellcheck="false" placeholder="192.168.1.20"></label>
    <p class="meta">${esc(LAN)}</p>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-anlook="1">Next</button></div>`);
  $("#anaddr").focus();
}

async function look() {
  const address = $("#anaddr")?.value.trim() ?? "";
  if (!address) return formError("Type the new node's address.");
  try {
    const seen = await send("add-node-look", { address });
    if (!seen) return;
    my.seen = seen;
  } catch (err) {
    return formError(err.message);
  }
  drawStep1();
}

function drawStep1() {
  const s = my.seen;
  dialog(`<h3>Step 1 of 2: the new node</h3>
    <p>${esc(s.address)} answered${s.name ? ` as <b>${esc(s.name)}</b>` : ""}. Type the root password you set when you installed it. BossMox signs in with it and checks the node is fresh: not in a cluster, no guests, a name no node here has, and this cluster's version of Proxmox VE.</p>
    <details class="hbdetails"><summary>Its certificate</summary><p class="meta">Fingerprint ${esc(s.fingerprint)}. To compare, open the new node's own Proxmox page: the node, then System, then Certificates, pve-ssl.pem.</p></details>
    <label class="field"><span>The new node's root password</span><input id="annodepw" type="password" autocomplete="new-password"></label>
    <p class="meta">If root on the new node signs in with a one-time code, turn that off until it has joined.</p>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-ancheck="1">Check it</button></div>`);
  $("#annodepw").focus();
}

async function check() {
  const box = $("#annodepw");
  const nodePassword = box?.value ?? "";
  if (box) box.value = "";
  if (!nodePassword) return formError("Type the new node's root password.");
  try {
    const checked = await send("add-node-check", { address: my.seen.address, fingerprint: my.seen.fingerprint, nodePassword });
    if (!checked) return;
    my.checked = checked;
  } catch (err) {
    return formError(err.message);
  }
  drawStep2();
}

function drawStep2() {
  const c = my.checked;
  const links = c.links.map((l) => `<li>Heartbeat link ${l.link}: ${esc(l.address)}, on ${esc(l.network)}</li>`).join("");
  dialog(`<h3>Step 2 of 2: join ${esc(c.node)}</h3>
    <p>${esc(c.node)} is fresh and ready. It joins with these addresses:</p>
    <ul class="hblist">${links}</ul>
    ${
      c.unseen.length
        ? `<p>${esc(c.node)} won't see ${esc(c.unseen.join(", "))}: ${c.unseen.length === 1 ? "that storage is" : "those storages are"} limited to named nodes. Add ${esc(c.node)} to ${c.unseen.length === 1 ? "it" : "them"} in Storage if it needs ${c.unseen.length === 1 ? "it" : "them"}.</p>`
        : ""
    }
    <p>Proxmox joins a node with the cluster's root password, so BossMox hands it to ${esc(c.node)} for the join and forgets it straight after. ${esc(LAN)}</p>
    <label class="field"><span>The cluster's root password</span><input id="anclusterpw" type="password" autocomplete="new-password"></label>
    <label class="field restartname"><span>Type ${esc(c.node)} to confirm</span><input id="anname" autocomplete="off" spellcheck="false"></label>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-anjoin="1">Join ${esc(c.node)}</button></div>`);
  $("#anclusterpw").focus();
}

async function join() {
  const c = my.checked;
  const box = $("#anclusterpw");
  const clusterPassword = box?.value ?? "";
  if (box) box.value = "";
  const confirm = $("#anname")?.value.trim() ?? "";
  if (confirm.toLowerCase() !== c.node.toLowerCase()) return formError(`Type ${c.node} to confirm.`);
  if (!clusterPassword) return formError("Type the cluster's root password.");
  try {
    await send("add-node-join", { token: c.token, clusterPassword, confirm });
  } catch (err) {
    return formError(err.message);
  }
  watchAddNode();
}

/** Follows the join and the node list, one line per step, until it ends. */
export async function watchAddNode() {
  setTaskRunning(true);
  my.watch += 1;
  const me = my.watch;
  for (;;) {
    let r;
    try {
      r = await signal("api/add-node");
      setServerNow(r.now);
    } catch (err) {
      setTaskRunning(false);
      if (err.message === "signed out") return;
      return dialog(
        `<h3>Lost sight of it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")} The join carries on; open Add a node again to see how it ended.</p>${closeRow}`,
      );
    }
    if (me !== my.watch) return;
    const j = r.job;
    const steps = (j?.steps ?? [])
      .map(stepRow)
      .join("");
    const done = !j?.running;
    const head = !done ? `Adding ${j.node}` : j?.result === "listed" ? `${j.node} is part of the cluster` : j?.result === "joined" ? `${j.node} joined, one thing left` : "It stopped";
    dialog(`<h3>${esc(head)}</h3><div class="hbsteps" aria-live="polite">${steps || "<p>Starting.</p>"}</div>${done ? closeRow : ""}`);
    if (done) {
      setTaskRunning(false);
      my.seen = null;
      my.checked = null;
      await refresh();
      emit("health-changed", { drop: true });
      return;
    }
    await new Promise((res) => setTimeout(res, 1500));
  }
}

/* Buttons this module answers (ADR 0046). */
onClick("addnode", () => openAddNode());
onClick("anlook", () => look());
onClick("ancheck", () => check());
onClick("anjoin", () => join());
onSignOut(() => {
  my.seen = null;
  my.checked = null;
  my.watch += 1;
});
