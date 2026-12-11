/* Fixes offered by the Health check: move a guest's settings, remove leftovers. */
import { helpAppLink } from "../../features/help-link.js";
import { speedField, speedValid } from "../../features/speed-field.js";
import { esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { closeRow, confirmAction, dialog } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";
import { onlineNodes } from "../../core/live.js";
import { drawHealthCheck, loadHealthCheck } from "./health.js";
import { runAction } from "../../core/tasks.js";
import { NEXT, onChange, onClick } from "../../core/events.js";
import { my } from "./state.js";
import { isOpen } from "../../core/windows.js";
import { emit } from "../../core/bus.js";

/*
 * Fix this, for moves on the heartbeat's only network (ADR 0030). One screen: which network moves should use, and a
 * speed limit when that network also carries storage. It says exactly what changes before anything does.
 */
export async function moveFix() {
  my.moveFix = { loading: true };
  drawMoveFix();
  try {
    const { settings } = await signal("api/recommended");
    my.recommended = settings;
  } catch (err) {
    if (err.message === "signed out") return;
    my.moveFix = { error: err.message || "BossMox lost contact with Proxmox." };
    return drawMoveFix();
  }
  const net = my.recommended.find((x) => x.id === "move-network");
  const limit = my.recommended.find((x) => x.id === "move-limit");
  const pick = net?.choices?.[0];
  my.moveFix = {
    net: net?.on ? null : (net?.choice ?? null),
    limitOn: !!(limit?.on || pick?.storage || !net?.choices?.length),
    speed: limit?.on ? limit.choice : pick?.storage ? "250" : (limit?.choice ?? "50"),
  };
  drawMoveFix();
}

export function drawMoveFix() {
  const f = my.moveFix;
  const close = (label = "Cancel") => `<div class="row-end"><button class="btn" data-dlg="cancel">${label}</button></div>`;
  const head = `<h3>Give moves their own network</h3><p class="helpline">${helpAppLink("move-network", "About the move network and the speed limit")}</p>`;
  if (f.loading) return dialog(`${head}<p>Reading the cluster's networks.</p>${close()}`);
  if (f.error) return dialog(`${head}<p class="loginerr">${esc(f.error)}</p>${close("Close")}`);
  if (f.done) return dialog(`<h3>Done</h3><p>${esc(f.done)}</p>${close("Close")}`);
  const net = my.recommended.find((x) => x.id === "move-network");
  const limit = my.recommended.find((x) => x.id === "move-limit");
  if (!net || net.on) return dialog(`${head}<p>Moves already have a network of their own, so there's nothing to fix.</p>${close("Close")}`);
  if (!limit?.can && limit?.why) return dialog(`${head}<p>${esc(limit.why)}</p>${close("Close")}`);
  const presets = (limit?.choices ?? []).map((c) => c.value);
  const limitRow = (line) =>
    `<label class="mfline"><input type="checkbox" id="mflimit" ${f.limitOn ? "checked" : ""}> <span>Limit moves to</span></label>${speedField(f.speed, presets, { input: 'id="mfspeed"', preset: "mfpreset", label: "Move speed limit, in MB/s", current: limit?.on ? limit.choice : undefined, disabled: !f.limitOn })}<p class="meta">${esc(line)}</p>`;
  // A typed speed the server won't take holds the change back, and the box says why.
  // A limit Proxmox already has, left as it is, never holds the network change back (0.3.5 review).
  const unchanged = limit?.on && String(f.speed) === String(limit.choice);
  const speedOk = !f.limitOn || speedValid(f.speed) || unchanged;
  const limitChange = f.limitOn && speedOk && (!limit?.on || limit.choice !== f.speed);
  if (!net.choices?.length) {
    // No second network yet: say what it takes, and offer the limit in the meantime.
    return dialog(`${head}<p>Moves run on the only network the nodes use to check on each other. BossMox can't give moves another one yet, because the nodes don't share a second network.</p>
      <ol class="mfsteps"><li>Give each node a second network port, connected to its own switch or VLAN. A 10 Gb port is best.</li><li>In Proxmox, give every node an address on that network: the node, then System, then Network, then the port, with the same network for all of them.</li><li>Come back to Health check and use Fix this again. BossMox will offer that network.</li></ol>
      <p class="stq">Until then</p>${limitRow("A limit leaves the heartbeat room while moves share its network. 50 MB/s keeps about half of a 1 Gb port free.")}
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-mfgo="1" ${limitChange ? "" : "disabled"}>Set the limit</button></div>`);
  }
  const chosen = net.choices.find((c) => c.value === f.net) ?? net.choices[0];
  const changes = [`Proxmox's Migration network becomes ${chosen.value}`];
  if (limitChange) changes.push(`moves are limited to ${f.speed} MB/s`);
  if (!f.limitOn && limit?.on) changes.push("the move speed limit is removed");
  dialog(`${head}<p>Moves run on the only network the nodes use to check on each other, so heavy moves can make them lose touch. ${net.choices.length === 1 ? "This network reaches" : "These networks reach"} every node and ${net.choices.length === 1 ? "leaves" : "leave"} the heartbeat alone:</p>
    <div class="choices" role="radiogroup" aria-label="Network for moves" style="grid-template-columns:1fr">${net.choices.map((c) => `<button class="choice ${c === chosen ? "on" : ""}" role="radio" aria-checked="${c === chosen}" data-mfnet="${esc(c.value)}"><b>${esc(c.value)}</b><small>${c.storage ? `Also carries ${esc(c.storage.join(", "))}, so a speed limit keeps moves from crowding the disks.` : "Nothing else BossMox knows of uses it."}</small></button>`).join("")}</div>
    ${limitRow(chosen.storage ? "250 MB/s is about 2 Gbps: most of a 10 Gb link stays free for the disks, and a 16 GB VM still moves in about a minute." : "Not needed on a network of its own. It only makes moves slower.")}
    <p><b>What changes:</b> ${esc(changes.join(", and "))}. This is for the whole cluster, from BossMox and Proxmox alike. BossMox then moves up to 3 at a time. Moves already running finish where they are.</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-mfgo="1" ${speedOk ? "" : "disabled"}>Make the change</button></div>`);
}

export async function applyMoveFix() {
  const f = my.moveFix;
  const net = my.recommended.find((x) => x.id === "move-network");
  const limit = my.recommended.find((x) => x.id === "move-limit");
  // Left as Proxmox has it, a limit outside 1-10,000 isn't sent at all, so it doesn't hold the change back.
  if (f.limitOn && !speedValid(f.speed) && !(limit?.on && String(f.speed) === String(limit.choice))) return drawMoveFix();
  const steps = [];
  if (net?.choices?.length && !net.on) steps.push({ id: "move-network", on: true, choice: f.net ?? net.choices[0].value });
  if (f.limitOn && (!limit?.on || limit.choice !== f.speed)) steps.push({ id: "move-limit", on: true, choice: f.speed });
  if (!f.limitOn && limit?.on && net?.choices?.length) steps.push({ id: "move-limit", on: false, choice: "" });
  my.moveFix = { loading: true };
  dialog(`<h3>Saving</h3><p>Changing Proxmox's settings.</p>`);
  try {
    for (const step of steps) {
      const res = await post("api/action/recommended-set", { server: onlineNodes()[0], ...step });
      const body = await res.json();
      if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
      if (!res.ok) throw new Error(body.error);
    }
    // Read back from Proxmox, so the result says what is set, not what was asked.
    const { settings } = await signal("api/recommended");
    my.recommended = settings;
    const n = settings.find((x) => x.id === "move-network");
    const l = settings.find((x) => x.id === "move-limit");
    my.moveFix = {
      done: `${n?.on ? `Moves now run on ${n.choice}, apart from the heartbeat, up to 3 at a time.` : "Moves still share the heartbeat's network."} ${l?.on ? `They're limited to ${l.choice} MB/s.` : "There's no speed limit."} Settings shows these and can change them.`,
    };
  } catch (err) {
    my.moveFix = { error: `${err.message || "BossMox lost contact with Proxmox."} Anything before that step was saved, and Settings shows what's set now.` };
  }
  drawMoveFix();
  my.healthChecks = null;
  if (isOpen("health")) loadHealthCheck();
  emit("settings-changed");
}

/*
 * Leftover disks (ADR 0031): each one named with its guest and size, all ticked, and removed one by one. A removal
 * deletes the disk file for good, so the button is red and says how many.
 */
export function drawLeftover() {
  const disks = my.healthChecks?.find((c) => c.id === "leftover")?.fix?.disks ?? [];
  // Removal works from this list, not the health check's latest: a disk found after the window opened is never removed unseen (#59).
  my.leftoverShown = [...disks];
  const keep = my.leftoverKeep ?? new Set();
  const picked = disks.filter((d) => !keep.has(d.volume));
  dialog(`<h3>Remove leftover disks?</h3><p>These disks are detached from their guests and nothing uses them. Removing one deletes its file from storage for good. The guests themselves aren't touched.</p>
    <div class="lolist">${disks.map((d) => `<label class="mfline"><input type="checkbox" data-lokeep="${esc(d.volume)}" ${keep.has(d.volume) ? "" : "checked"}> <span><b>${esc(d.guest)}</b>: ${esc(d.volume)}${d.sizeGb !== null ? ` (${Math.round(d.sizeGb)} GB)` : ""}</span></label>`).join("")}</div>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" data-logo="1" ${picked.length ? "" : "disabled"}>Remove ${picked.length === 1 ? "1 disk" : `${picked.length} disks`}</button></div>`);
}

export async function removeLeftover() {
  const disks = (my.leftoverShown ?? []).filter((d) => !(my.leftoverKeep ?? new Set()).has(d.volume));
  const done = [];
  dialog(`<h3>Removing</h3><p>Removing ${disks.length === 1 ? "1 disk" : `${disks.length} disks`}.</p>`);
  let problem = "";
  for (const d of disks) {
    try {
      const res = await post("api/action/leftover-remove", { server: d.node, guest: String(d.vmid), type: d.type, slot: d.slot, confirm: d.volume });
      const body = await res.json();
      if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
      if (!res.ok) throw new Error(body.error);
      done.push(d);
    } catch (err) {
      problem = `${d.volume} wasn't removed: ${err.message || "BossMox lost contact with Proxmox."}`;
      break;
    }
  }
  const freed = Math.round(done.reduce((a, d) => a + (d.sizeGb ?? 0), 0));
  dialog(
    `<h3>${problem ? "Stopped" : "Done"}</h3><p>${esc(`${done.length === 1 ? "1 disk" : `${done.length} disks`} removed${freed ? `, ${freed} GB freed` : ""}.`)}</p>${problem ? `<p class="loginerr">${esc(problem)}</p>` : ""}<div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
  );
  my.leftoverKeep = new Set();
  my.healthChecks = null;
  my.healthAgain = true;
  drawHealthCheck();
  loadHealthCheck();
}

// #35: the confirm shows exactly what the server read and will write, the VM it changes, and how to undo it.
export async function confirmKeepAddress() {
  const a = await signal("api/own-address")
    .then((r) => r.address)
    .catch(() => null);
  if (a?.state !== "fix")
    return dialog(
      `<h3>Keep this address</h3><p>BossMox couldn't read its own address or its VM just now. Try again in a moment.</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
    );
  return confirmAction(
    "Keep this address?",
    `BossMox will keep ${a.address}, gateway ${a.gateway}${a.dns?.length ? `, DNS ${a.dns.join(" and ")}` : ""}. This is saved in the cloud-init settings of VM ${a.vm.id} (${a.vm.name}) on ${a.vm.node}. Nothing changes now: it applies the next time that VM starts. Reserving the address in your router as well is the safe choice: if it's inside the router's DHCP range, the router could hand it to another device. On that start the VM also gets a new SSH host key, because cloud-init treats new settings as a new machine; if you SSH to it, your computer will warn that the key changed. To undo it, in Proxmox open VM ${a.vm.id}'s Cloud-Init tab, set IP Config back to DHCP and choose Regenerate Image.`,
    "Keep this address",
    () =>
      runAction("keep-address", onlineNodes()[0], "Saving", { confirm: String(a.vm.id) }, async () => {
        my.healthChecks = null;
        my.healthAgain = true;
        await loadHealthCheck();
      }),
  );
}

async function addToNodeList(n) {
  dialog(`<h3>Adding ${esc(n)}</h3><p>Checking its certificate. This can take a minute.</p>`);
  try {
    const res = await post("api/action/node-list-add", { server: onlineNodes()[0], node: n, confirm: n });
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    const body = await res.json();
    if (!res.ok) return dialog(`<h3>${esc(n)} wasn't added</h3><p class="loginerr">${esc(body.error)}</p>${closeRow}`);
    dialog(`<h3>${esc(n)} is in BossMox's node list</h3>${body.task?.note ? `<p>${esc(body.task.note)}</p>` : ""}${closeRow}`);
    emit("health-changed", { drop: true });
  } catch (err) {
    dialog(`<h3>${esc(n)} wasn't added</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}

async function dropFromNodeList(a) {
  try {
    const res = await post("api/action/node-list-drop", { server: onlineNodes()[0], address: a, confirm: a });
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    const body = await res.json();
    if (!res.ok) return dialog(`<h3>${esc(a)} is still in the list</h3><p class="loginerr">${esc(body.error)}</p>${closeRow}`);
    dialog(`<h3>${esc(a)} is out of BossMox's node list</h3>${body.task?.note ? `<p>${esc(body.task.note)}</p>` : ""}${closeRow}`);
    emit("health-changed", { drop: true });
  } catch (err) {
    dialog(`<h3>${esc(a)} is still in the list</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("movefix", () => moveFix());
onClick("keepaddr", () => confirmKeepAddress());
onClick("leftover", (d) => {
  if (d.leftover) {
    my.leftoverKeep = new Set();
    return drawLeftover();
  }
});
onClick("logo", () => removeLeftover());
// A cluster node BossMox's node list doesn't have (ADR 0047): checked against the cluster's certificate first.
onClick("nodelist", (d) => {
  if (d.nodelist) {
    const n = d.nodelist;
    return confirmAction(
      `Add ${n} to BossMox's node list?`,
      `BossMox first checks ${n}'s certificate against the cluster's own. Then, when the nodes it already lists are down, it can reach Proxmox through ${n}.`,
      `Add ${n}`,
      () => addToNodeList(n),
    );
  }
});
onClick("nodedrop", (d) => {
  if (d.nodedrop) {
    const a = d.nodedrop;
    return confirmAction(`Take ${a} out of BossMox's node list?`, `No cluster node uses ${a} and nothing answers there. BossMox stops trying it.`, `Take ${a} out`, () => dropFromNodeList(a));
  }
});
// Removing a node that stopped part way: Nodes' Remove window shows where it stopped, with Finish.
onClick("rmwatch", () => emit("remove-node-watch"));
onClick("sdwatch", () => emit("shutdown-watch"));
// HA turned off for the whole cluster with nothing to put it back (review 0.3.4 F L12).
onClick("haarm", () =>
  confirmAction(
    "Turn HA back on for the whole cluster?",
    "HA starts watching every node again: a guest under HA is restarted or moved if its node fails. A node that went down while HA was off isn't counted as failed: HA leaves its guests frozen there. If it's gone for good, Remove from the cluster moves them. Guests that Shut down everything stopped stay stopped until Start them again.",
    "Turn HA back on",
    async () => {
      try {
        const res = await post("api/action/ha-arm", { server: onlineNodes()[0], confirm: "arm" });
        if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
        const body = await res.json();
        if (!res.ok) return dialog(`<h3>HA is still off</h3><p class="loginerr">${esc(body.error)}</p>${closeRow}`);
        dialog(`<h3>HA is turning back on</h3><p>It takes about half a minute. Health check shows it once it's on.</p>${closeRow}`);
        emit("health-changed", { drop: true });
      } catch (err) {
        dialog(`<h3>HA is still off</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
      }
    },
  ),
);
onClick("mfnet", (d) => {
  if (d.mfnet) {
    my.moveFix.net = d.mfnet;
    const c = my.recommended?.find((x) => x.id === "move-network")?.choices?.find((x) => x.value === d.mfnet);
    // A network that also carries storage starts with the limit on.
    if (c?.storage) Object.assign(my.moveFix, { limitOn: true, speed: my.moveFix.speed === "50" ? "250" : my.moveFix.speed });
    return drawMoveFix();
  }
});
onClick("mfgo", () => applyMoveFix());
onChange((e) => {
  if (e.target.dataset?.lokeep !== undefined) {
    my.leftoverKeep ??= new Set();
    if (e.target.checked) my.leftoverKeep.delete(e.target.dataset.lokeep);
    else my.leftoverKeep.add(e.target.dataset.lokeep);
    return drawLeftover();
  }
  return NEXT;
});
onClick("mfpreset", (d) => {
  my.moveFix.speed = d.mfpreset;
  drawMoveFix();
});
onChange((e) => {
  if (e.target.id === "mflimit" || e.target.id === "mfspeed") {
    if (e.target.id === "mflimit") my.moveFix.limitOn = e.target.checked;
    else my.moveFix.speed = e.target.value;
    return drawMoveFix();
  }
  return NEXT;
});
