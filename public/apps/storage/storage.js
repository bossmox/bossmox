/* The Storage window: disks and pools. */
import { $, esc } from "../../core/dom.js";
import { sizeWords } from "../../core/format.js";
import { closeDialog, closeRow, confirmAction, dialog } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { cluster, guestName, onRefresh, onlineNodes } from "../../core/live.js";
import { afterStorage, askAddShare, drawStore, loadDisks, loadStorage, loadStorageMap } from "./pools.js";
import { NEXT, onChange, onClick, onInput } from "../../core/events.js";
import { isOpen, openWin, registerApp } from "../../core/windows.js";
import { my } from "./state.js";
import { disksOf, storeList, storeMap } from "../../features/places.js";
import { onAhead } from "../../core/ahead.js";

import { USE_WORDS } from "../../features/forms.js";
import { onSignOut } from "../../core/bus.js";

export function storeView() {
  return `<div id="stbox" class="stbox"></div>`;
}

export function diskLine(d) {
  const facts = [d.kind, sizeWords(d.sizeGb)];
  const known = disksOf(my.storeNode)?.find((x) => x.path === d.path);
  const wipe = known?.canWipe;
  // The server's reason, when it gives one, for not offering a drive.
  const blocked = d.blocked || known?.blocked || "";
  return `<div class="stdisk"><div><b>${esc(d.model || d.path)}</b>${d.system ? `<span class="sttag">System disk</span>` : ""}
      <small>${esc(facts.join(", "))}${d.model ? `, ${esc(d.path)}` : ""}${d.wearLeft === null ? "" : `, ${Number(d.wearLeft)}% life left`}</small>
      ${d.givenTo ? `<small>Given to ${esc(d.givenTo)} directly. It reads and writes this drive itself, so BossMox won't touch it.</small>` : blocked ? `<small>${esc(blocked)}</small>` : d.otherUses.length ? `<small>Also has ${esc(d.otherUses.join(", "))}, which isn't Proxmox storage.</small>` : ""}</div>
    <div class="actions"><button class="linkbtn healthbtn ${d.failing ? "bad" : ""}" data-diskhealth="${esc(d.path)}"><span class="dot ${d.failing ? "warn" : d.health === "UNKNOWN" ? "" : "running"}"></span>${d.failing ? "Failing" : d.health === "UNKNOWN" ? "Health unknown" : "Healthy"}</button>${wipe ? `<button class="btn" data-diskwipe="${esc(d.path)}">Wipe</button>` : ""}</div></div>`;
}

export function poolBlock(p, onSystem = false) {
  const pct = p.totalGb ? Math.min(100, Math.round((p.usedGb / p.totalGb) * 100)) : 0;
  const who = (g) => (cluster()?.vms.some((v) => v.id === g.vmid) ? guestName(g.vmid) : `Left over from guest ${g.vmid}`);
  const guest = (g) =>
    g.usedGb !== null && g.usedGb < g.gb
      ? g.usedGb < 0.1
        ? `${who(g)} (${sizeWords(g.gb)} disk, nearly empty)`
        : `${who(g)} ${sizeWords(g.usedGb)} of a ${sizeWords(g.gb)} disk`
      : p.thin
        ? `${who(g)} (${sizeWords(g.gb)} disk)`
        : `${who(g)} ${sizeWords(g.gb)}`;
  const using = [...p.guests.map(guest), ...p.files.filter((f) => f.gb >= 0.1).map((f) => `${f.label} ${sizeWords(f.gb)}`), ...(p.otherGb ? [`${p.otherLabel} ${sizeWords(p.otherGb)}`] : [])];
  const facts = [
    p.layout,
    p.thin ? "Disks here take space only as they fill." : "",
    p.overGivenGb ? `The disks given out here add up to ${sizeWords(p.overGivenGb)}, more than the pool holds. If they all fill up, guests on it stop.` : "",
    p.snapshots,
    p.otherNodes,
  ].filter(Boolean);
  const holds = p.uses.map((u) => USE_WORDS[u]).filter(Boolean);
  const listed = storeList()?.some((s) => s.id === p.id);
  const open = my.openPools?.has(`${my.storeNode}/${p.id}`);
  return `<div class="stpool ${p.overGivenGb ? "warnpool" : ""}">
    <div class="sthead"><div><b>${esc(p.id)}</b> <span class="inl">${esc(p.title)}</span></div>
      ${listed ? `<div class="actions"><button class="btn" data-stedit="${esc(p.id)}">Change use</button>${p.shared || !p.disks.length ? `<button class="btn" data-stremove="${esc(p.id)}">Remove</button>` : onSystem ? "" : `<button class="btn" data-pooldel="${esc(p.id)}">Delete</button>`}</div>` : ""}</div>
    ${p.active ? `<small>${sizeWords(p.usedGb)} used of ${sizeWords(p.totalGb)}, ${sizeWords(p.freeGb)} free</small><div class="meter"><i style="width:${pct}%"></i></div>` : `<p class="loginerr">This node can't reach it right now.</p>`}
    ${using.length ? `<small>Using it: ${esc(using.join(", "))}</small>` : ""}
    <small>Holds ${esc(
      holds
        .join(", ")
        .toLowerCase()
        .replace(/\bvm\b/g, "VM") || "nothing yet",
    )}.</small>
    ${facts.map((f) => `<small>${esc(f)}</small>`).join("")}
    ${p.details ? `<small class="stdetails">${esc(p.details)}</small>` : ""}
    ${p.active ? `<div><button class="linkbtn" data-poolopen="${esc(p.id)}" aria-expanded="${open ? "true" : "false"}">${open ? "Hide what's on it" : "What's on it"}</button></div>${open ? poolItemsList(p) : ""}` : ""}</div>`;
}

const ITEM_WORDS = { disk: "Disks", disc: "Installer discs", template: "Container templates", backup: "Backups", import: "Imports", snippet: "Snippets", other: "Other" };

function poolItemsList(p) {
  const holdsDiscs = p.uses.includes("iso");
  const groups = Object.keys(ITEM_WORDS)
    .map((k) => [k, p.items.filter((i) => i.kind === k)])
    .filter(([, list]) => list.length);
  const row = (i) => {
    const what = i.kind === "disk" ? (i.leftover ? "Left over from a guest that no longer exists" : `${i.owner || guestName(i.vmid)}'s disk`) : "";
    const size = i.usedGb !== null && i.usedGb < i.gb ? `${sizeWords(i.usedGb)} of ${sizeWords(i.gb)}` : sizeWords(i.gb);
    const button =
      i.kind === "backup"
        ? `<button class="btn" data-open="backups">Open Backups</button>`
        : i.canDelete
          ? `<button class="btn ${i.leftover ? "danger" : ""}" data-itemdelete="${esc(i.volid)}" data-itempool="${esc(p.id)}">Delete</button>`
          : "";
    return `<div class="snap"><div>${esc(i.name)}<small>${esc([what, size].filter(Boolean).join(", "))}${!i.canDelete && i.kind !== "backup" && i.kind !== "disk" ? `. ${esc(i.whyNot)}` : ""}</small></div><div class="actions">${button}</div></div>`;
  };
  return `<div class="stitems">
    ${groups.map(([k, list]) => `<p class="stitemhd">${ITEM_WORDS[k]} (${list.length})</p>${list.map(row).join("")}`).join("") || `<p class="meta">Nothing Proxmox keeps track of is on it.</p>`}
    ${p.otherGb ? `<p class="meta">${esc(p.otherLabel)} take ${sizeWords(p.otherGb)}. Proxmox only lists what it keeps track of, so those can't be shown here.</p>` : ""}
    ${holdsDiscs ? `<div class="row-end"><button class="btn" data-itemupload="${esc(p.id)}">Upload an installer disc</button></div>` : ""}</div>`;
}

/* Guided Add storage (ADR 0015): plain questions, BossMox picks the type, the server says what will happen. */
const PURPOSES = [
  ["vms", "VMs and containers", "Their disks, with snapshots."],
  ["files", "Backups and installer discs", "Backups, ISOs and container templates."],
  ["both", "Both", "One drive for everything. Fine to start with; backups are safer on a different drive from the guests."],
];

export const POOL_NAMES = { vms: "vmpool", files: "backups", both: "storage" };

export function askSetup() {
  my.setup = { where: "", devices: new Set(), purpose: "vms", name: POOL_NAMES.vms, named: false };
  drawSetup();
}

export function drawSetup(problem = "") {
  const st = my.setup;
  const node = my.storeNode;
  const drives = (disksOf(node) ?? []).filter((d) => d.free || d.canWipe);
  const blocked = (disksOf(node) ?? []).find((d) => d.blocked)?.blocked ?? "";
  const choice = (key, value, title, line, on, disabled = false) =>
    `<button class="choice ${on ? "on" : ""}" role="radio" aria-checked="${on}" data-setup="${key}" data-setupval="${value}" ${disabled ? "disabled" : ""}><b>${esc(title)}</b><small>${esc(line)}</small></button>`;
  const where = `<p class="stq">Where is it?</p><div class="choices" role="radiogroup" aria-label="Where is it">
    ${choice("where", "drive", "A drive in this computer", drives.length ? `${drives.length} on ${node} can be used.` : blocked || `${node} has no drive that can be used. Every drive already holds something.`, st.where === "drive", !drives.length)}
    ${choice("where", "nas", "A NAS or file server", "Storage over the network. Every node can use it.", st.where === "nas")}</div>`;
  // iSCSI is on the way (Rocky, 2026-11-09): shown so people know, greyed out until it's built and tested.
  const nasPart =
    st.where !== "nas"
      ? ""
      : `<p class="stq">How does it share?</p><div class="choices" role="radiogroup" aria-label="How it shares" style="grid-template-columns:1fr">
    ${choice("share", "nfs", "NFS", "Shared folders, the usual choice for Linux and most NAS boxes.", false)}
    ${choice("share", "smb", "SMB", "Windows file sharing. Needs a username and password.", false)}
    <button class="choice" role="radio" aria-checked="false" aria-disabled="true" disabled><b>iSCSI</b><small>A disk on the NAS, used as if it were inside the node.</small><span class="soon">Coming soon</span></button></div>`;
  const drivePart =
    st.where !== "drive"
      ? ""
      : `
    <p class="stq">Which ${drives.length > 1 ? "drives" : "drive"}?</p><fieldset class="uses"><legend class="sr">Drives</legend>${drives.map((d) => `<label class="createcheck"><input type="checkbox" data-setupdisk="${esc(d.path)}" ${st.devices.has(d.path) ? "checked" : ""}> ${esc(d.model || d.path)}, ${sizeWords(d.sizeGb)}${d.model ? ` <small class="inl">${esc(d.path)}</small>` : ""} <small class="inl">${d.free ? "empty" : `has old data (${esc(d.used)})`}</small></label>`).join("")}</fieldset>
    <p class="stq">What's it for?</p><div class="choices" role="radiogroup" aria-label="What it's for" style="grid-template-columns:1fr">${PURPOSES.map(([k, t, l]) => choice("purpose", k, t, l, st.purpose === k)).join("")}</div>
    <label class="field restartname"><span>Name</span><input id="setupname" maxlength="31" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(st.name)}"></label>
    ${(disksOf(node) ?? []).some((d) => d.free) ? `<p class="meta"><button class="linkbtn" data-diskmake="1">Choose the type myself</button></p>` : ""}`;
  dialog(`<h3>Add storage to ${esc(node)}</h3>${problem ? `<p class="loginerr">${esc(problem)}</p>` : ""}${where}${nasPart}${drivePart}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button>${st.where === "drive" ? `<button class="btn primary" data-setupnext="1">Continue</button>` : ""}</div>`);
}

export async function setupSummary() {
  const st = my.setup;
  st.name = $("#setupname")?.value.trim() ?? st.name;
  if (!st.devices.size) return drawSetup("Pick a drive.");
  const node = my.storeNode;
  const q = new URLSearchParams({ server: node, devices: [...st.devices].join(","), purpose: st.purpose, name: st.name });
  const res = await fetch(`api/setup-plan?${q}`);
  const plan = await res.json().catch(() => ({}));
  if (!res.ok) return drawSetup(plan.error || "BossMox couldn't work that out.");
  dialog(`<h3>Make ${esc(st.name)}?</h3><p>${esc(plan.summary)}</p>
    <label class="field restartname"><span>Type erase to go ahead</span><input id="setupconfirm" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-setupback="1">Back</button><button class="btn danger" id="setupgo" data-setupgo="1" disabled>Erase and make ${esc(st.name)}</button></div>`);
}

export function setupGo() {
  const st = my.setup;
  const node = my.storeNode;
  runAction("storage-setup", node, `Making ${st.name} on ${node}. This can take a minute.`, { devices: [...st.devices], purpose: st.purpose, name: st.name, confirm: "erase" }, async () => {
    await loadDisks(node);
    await afterStorage();
  });
}

/* Deleting a pool on a local drive: explained when it can't be done, typed name when it can. */
export function askPoolDelete(id) {
  const m = storeMap(my.storeNode);
  const g = m?.groups.find((x) => x.pools.some((p) => p.id === id));
  const p = g?.pools.find((x) => x.id === id);
  if (!p) return;
  const node = my.storeNode;
  const users = (cluster()?.vms ?? []).filter((v) => v.usesStorage.includes(id)).map((v) => v.name);
  const why = g.disks.some((d) => d.system)
    ? `${id} is on the system disk, alongside Proxmox itself, so BossMox won't delete it. A fresh install splits the system disk into a folder (local) and a pool for guests (local-lvm). That's normal, and both are useful.`
    : users.length
      ? `${users.join(", ")} still ${users.length === 1 ? "uses" : "use"} it. Move or remove ${users.length === 1 ? "that" : "those"} first.`
      : p.items.length
        ? `There's still something on it. Open What's on it, and delete or move ${p.items.length === 1 ? "it" : "them"} first.`
        : "";
  if (why) return dialog(`<h3>${esc(id)} can't be deleted${g.disks.some((d) => d.system) ? "" : " yet"}</h3><p>${esc(why)}</p>${closeRow}`);
  const drives = g.disks.map((d) => (d.model ? `${d.model} (${d.path})` : d.path)).join(" and ");
  my.poolDelete = id;
  dialog(`<h3>Delete ${esc(id)}?</h3><p>This erases ${esc(id)} from ${esc(drives)}. The ${g.disks.length === 1 ? "drive becomes" : "drives become"} empty, ready to use for something else. It can't be undone.</p>
    <label class="field restartname"><span>Type ${esc(id)} to go ahead</span><input id="pooldelconfirm" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="pooldelgo" data-pooldelgo="1" disabled>Delete ${esc(id)}</button></div>`);
  my.poolDeleteNode = node;
}

export function askItemDelete(pool, volid) {
  const i =
    storeMap(my.storeNode) &&
    [...storeMap(my.storeNode).groups.flatMap((g) => g.pools), ...storeMap(my.storeNode).unplaced, ...storeMap(my.storeNode).network].find((p) => p.id === pool)?.items.find((x) => x.volid === volid);
  if (!i) return;
  const node = my.storeNode;
  const line = i.leftover
    ? `This disk is left over from guest ${i.vmid}, which no longer exists, and nothing uses it. Deleting it frees ${sizeWords(i.usedGb ?? i.gb)} on ${pool}. It can't be undone.`
    : `This deletes ${i.name} from ${pool}, freeing ${sizeWords(i.gb)}. It can't be undone.`;
  confirmAction(
    `Delete ${i.name}?`,
    line,
    `Delete ${i.name}`,
    () => runAction("content-delete", node, `Deleting ${i.name}`, { storage: pool, volid, confirm: volid }, () => loadStorageMap(node)),
    true,
  );
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("openstore", (d) => {
  if (d.openstore) {
    closeDialog();
    return openWin("storage");
  }
});
onClick("setupstart", () => askSetup());
onClick("setup", (d) => {
  if (d.setup) {
    if (d.setup === "share") return askAddShare(d.setupval);
    if (d.setup === "where") my.setup.where = d.setupval;
    if (d.setup === "purpose") {
      my.setup.name = $("#setupname")?.value.trim() || my.setup.name;
      if (!my.setup.named || Object.values(POOL_NAMES).includes(my.setup.name)) my.setup.name = POOL_NAMES[d.setupval];
      my.setup.purpose = d.setupval;
    }
    return drawSetup();
  }
});
onClick("setupnext", () => setupSummary());
onClick("setupback", () => drawSetup());
onClick("setupgo", () => setupGo());
onClick("pooldel", (d) => askPoolDelete(d.pooldel));
onClick("pooldelgo", (d) => {
  if (d.pooldelgo) {
    const id = my.poolDelete;
    const node = my.poolDeleteNode;
    return runAction("pool-delete", node, `Deleting ${id}`, { storage: id, confirm: id }, async () => {
      await loadDisks(node);
      await afterStorage();
    });
  }
});
onClick("hcadd", (d) => {
  if (d.hcadd) {
    openWin("storage");
    return askSetup();
  }
});
onClick("itemdelete", (d) => askItemDelete(d.itempool, d.itemdelete));
onInput((e) => {
  if (e.target.id === "setupconfirm") $("#setupgo").disabled = e.target.value.trim().toLowerCase() !== "erase";
  return NEXT;
});
onInput((e) => {
  if (e.target.id === "pooldelconfirm") $("#pooldelgo").disabled = e.target.value.trim() !== my.poolDelete;
  return NEXT;
});
onInput((e) => {
  if (e.target.id === "setupname" && my.setup) {
    my.setup.name = e.target.value.trim();
    my.setup.named = true;
  }
  return NEXT;
});
onChange((e) => {
  if (e.target.dataset?.setupdisk && my.setup) {
    if (e.target.checked) my.setup.devices.add(e.target.dataset.setupdisk);
    else my.setup.devices.delete(e.target.dataset.setupdisk);
  }
  return NEXT;
});

/* The window (ADR 0046). */
registerApp("storage", {
  title: "Storage",
  color: "#B9680A",
  w: 760,
  h: 610,
  glyph: '<ellipse cx="16" cy="8" rx="11" ry="4"/><path d="M5 8v16c0 2 5 4 11 4s11-2 11-4V8M5 16c0 2 5 4 11 4s11-2 11-4"/>',
  ahead: true,
  view: storeView,
  opened: () => {
    drawStore();
    loadStorage();
  },
});
onRefresh(drawStore);
onAhead(50, async ({ first }) => {
  if (first || isOpen("storage")) await loadStorage();
});
onAhead(60, async ({ first, rounds, current }) => {
  if (!first && rounds % 10 !== 0) return;
  for (const node of onlineNodes()) {
    if (!current()) return;
    if (!isOpen("storage") || node !== my.storeNode) await loadStorageMap(node);
  }
});
// Disks answer slowly and rarely change, but a failing one should still reach the desktop.
onAhead(70, async ({ first, rounds, current }) => {
  if (!first && !isOpen("storage") && rounds % 10 !== 0) return;
  for (const node of onlineNodes()) {
    if (!current()) return;
    await loadDisks(node);
  }
});
onSignOut(() => {
  my.scan = null;
});
