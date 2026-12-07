/* Storage: the storage map, shares, making and removing storage. */
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { S } from "../../core/state.js";
import { closeRow, dialog, failDialog, formError } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { onlineNodes, refresh } from "../../core/live.js";
import { renderHealth } from "../desktop/side.js";
import { USE_WORDS, diskLine, poolBlock } from "./storage.js";
import { askUpload } from "../../features/discs.js";
import { NEXT, onChange, onClick } from "../../core/events.js";
import { openWin } from "../../core/windows.js";

function mapPane() {
  const nodes = onlineNodes();
  S.storeNode = nodes.includes(S.storeNode) ? S.storeNode : nodes[0];
  const m = S.storeMaps?.[S.storeNode];
  const pick =
    nodes.length > 1
      ? `<label class="field stnode"><span>Node</span><select id="stnode">${nodes.map((n) => `<option ${n === S.storeNode ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>`
      : `<div></div>`;
  const top = `<div class="sttop">${pick}<div class="actions"><button class="btn primary" data-setupstart="1">Add storage</button></div></div>`;
  if (!m) return `${top}<p class="empty">${esc(S.mapError || "Looking at this node's disks and storage.")}</p>`;
  const section = (heading, body) => `<h3 class="sthd">${heading}</h3>${body}`;
  return `${top}
    ${m.groups
      .map(
        (g) =>
          `<section class="stgroup">${g.disks.length > 1 ? `<p class="stmany">${g.disks.length} disks working together</p>` : ""}${g.disks.map(diskLine).join("")}${g.disks.some((d) => d.system) && g.pools.length > 1 ? `<small class="stnote">Proxmox itself lives here too. A fresh install splits this disk into a folder for files and a pool for guests' disks. That's normal, and both stay.</small>` : ""}${g.pools
            .map((p) =>
              poolBlock(
                p,
                g.disks.some((d) => d.system),
              ),
            )
            .join("")}</section>`,
      )
      .join("")}
    ${m.empty.length ? section("Empty disks", `<section class="stgroup">${m.empty.map(diskLine).join("")}<small class="stnote">Nothing is on these yet. Add storage turns them into a pool.</small></section>`) : ""}
    ${m.otherDisks.length ? section("Disks used by something else", `<section class="stgroup">${m.otherDisks.map(diskLine).join("")}</section>`) : ""}
    ${m.unplaced.length ? section("On this node, disk not identified", `<section class="stgroup">${m.unplaced.map(poolBlock).join("")}</section>`) : ""}
    ${m.network.length ? section("Network storage", `<section class="stgroup">${m.network.map(poolBlock).join("")}</section>`) : ""}`;
}

export async function loadStorageMap(node) {
  if (!node) return;
  const run = S.loadRun;
  try {
    const { map } = await signal(`api/storage-map?server=${encodeURIComponent(node)}`);
    if (run !== S.loadRun) return;
    S.storeMaps = { ...S.storeMaps, [node]: map };
    S.mapError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.mapError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawStore();
}

export function drawStore() {
  const box = $("#stbox");
  if (!box) return;
  const html = mapPane();
  if (html === box.dataset.drawn) return;
  box.innerHTML = html;
  box.dataset.drawn = html;
}

export async function loadStorage() {
  const run = S.loadRun;
  try {
    const { list } = await signal("api/storage-list");
    if (run !== S.loadRun) return;
    S.storeList = list;
    S.storeError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.storeError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawStore();
  if ($("#stbox")) await loadStorageMap(S.storeNode ?? onlineNodes()[0]);
}

export async function loadDisks(node) {
  const run = S.loadRun;
  try {
    const { disks } = await signal(`api/disks?server=${encodeURIComponent(node)}`);
    if (run !== S.loadRun) return;
    S.diskData = { ...S.diskData, [node]: disks };
    drawStore();
    renderHealth();
  } catch {
    /* the next pass asks again, and the tab says it's still looking */
  }
}

export const afterStorage = async () => {
  await refresh();
  await loadStorage();
};

export function askAddShare(kind = "") {
  S.scan = null;
  dialog(`<h3>Add ${kind === "smb" ? "an SMB share" : kind === "nfs" ? "an NFS share" : "network storage"}</h3><p>BossMox looks at what the NAS shares, so you can pick from a list.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname" ${kind ? "hidden" : ""}><span>Type</span><select id="sharekind"><option value="nfs" ${kind === "smb" ? "" : "selected"}>NFS</option><option value="smb" ${kind === "smb" ? "selected" : ""}>SMB (Windows sharing)</option></select></label>
    <label class="field restartname"><span>NAS address</span><input id="sharehost" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="192.168.1.20"></label>
    <div id="smbfields" hidden><div class="createrow"><label class="field"><span>Username</span><input id="shareuser" autocomplete="off" autocapitalize="none" spellcheck="false"></label><label class="field"><span>Password</span><input id="sharepass" type="password" autocomplete="new-password"></label></div></div>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-stscan="1">Look for shares</button></div>`);
  $("#smbfields").hidden = kind !== "smb";
  $("#sharehost").focus();
}

export async function scanShares() {
  const kind = $("#sharekind").value;
  const host = $("#sharehost").value.trim();
  const username = $("#shareuser").value.trim();
  const password = $("#sharepass").value;
  if (!host) return formError("Enter the NAS address.");
  const server = onlineNodes()[0];
  if (!server) return formError("No node is online to look from.");
  const go = $("[data-stscan]");
  go.disabled = true;
  go.textContent = "Looking";
  try {
    const res = await post("api/storage-scan", { server, kind, host, username, password });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error);
    if (!out.shares) throw new Error(`${server} couldn't reach ${host}${kind === "smb" ? ", or that sign-in was refused" : ""}.`);
    if (!out.shares.length) throw new Error(`${host} isn't sharing anything with this node.`);
    S.scan = { server, kind, host, username, password, shares: out.shares };
    const suggest = (out.shares[0].split("/").filter(Boolean).pop() ?? "nas").replace(/[^A-Za-z0-9-]/g, "-");
    dialog(`<h3>Add ${esc(host)}</h3><p class="loginerr" id="formerr" hidden></p>
      <label class="field restartname"><span>Shared folder</span><select id="sharepath">${out.shares.map((x) => `<option>${esc(x)}</option>`).join("")}</select></label>
      <label class="field restartname"><span>Name in BossMox</span><input id="shareid" maxlength="64" value="${esc(`nas-${suggest}`)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <fieldset class="uses"><legend>What it's for</legend>${["backup", "iso", "vztmpl", "images", "rootdir"].map((u) => `<label class="createcheck"><input type="checkbox" value="${u}" ${u === "backup" || u === "iso" ? "checked" : ""}> ${USE_WORDS[u]}</label>`).join("")}</fieldset>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-stsave="1">Test and add</button></div>`);
  } catch (err) {
    go.disabled = false;
    go.textContent = "Look for shares";
    if (err.message !== "signed out") formError(err.message || "BossMox lost contact with Proxmox.");
  }
}

const pickedUses = () => [...document.querySelectorAll(".uses input:checked")].map((c) => c.value);

export function saveShare() {
  const c = S.scan;
  const id = $("#shareid").value.trim();
  const uses = pickedUses();
  if (!uses.length) return formError("Pick at least one thing to keep there.");
  if (S.storeList?.some((s) => s.id.toLowerCase() === id.toLowerCase())) return formError(`${id} already exists. Pick another name.`);
  runAction("storage-add", c.server, `Testing and adding ${id}`, { kind: c.kind, id, host: c.host, path: $("#sharepath").value, username: c.username, password: c.password, uses }, afterStorage);
  S.scan = null;
}

export function askEditStorage(id) {
  const s = S.storeList.find((x) => x.id === id);
  S.editStore = id;
  dialog(`<h3>What's ${esc(id)} for?</h3><p class="loginerr" id="formerr" hidden></p>
    <fieldset class="uses"><legend>Keep on it</legend>${s.usesAllowed.map((u) => `<label class="createcheck"><input type="checkbox" value="${u}" ${s.uses.includes(u) ? "checked" : ""}> ${USE_WORDS[u]}</label>`).join("")}</fieldset>
    <p class="meta">Turning something off doesn't delete what's already there.</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-stuses="1">Save</button></div>`);
}

export function saveUses() {
  const uses = pickedUses();
  if (!uses.length) return formError("Pick at least one thing to keep there.");
  runAction("storage-edit", onlineNodes()[0], `Changing ${S.editStore}`, { id: S.editStore, uses }, afterStorage);
}

export function askRemoveStorage(id) {
  dialog(`<h3>Remove ${esc(id)}?</h3><p>BossMox and Proxmox stop using it. Nothing on it is erased, so you can add it back later.</p>
    <label class="field restartname"><span>Type ${esc(id)} to confirm</span><input id="rname" data-word="${esc(id.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-stremovego="${esc(id)}" disabled>Remove</button></div>`);
  $("#rname").focus();
}

export async function showDiskHealth(path) {
  const node = S.storeNode;
  const d = S.diskData?.[node]?.find((x) => x.path === path);
  dialog(`<h3>${esc(path)} on ${esc(node)}</h3><p>Asking the disk.</p>${closeRow}`);
  try {
    const r = await signal(`api/disk-smart?server=${encodeURIComponent(node)}&disk=${encodeURIComponent(path)}`);
    const rows = (r.attributes ?? []).map((a) => `${a.name ?? a.id}: ${a.raw ?? a.value ?? ""}`);
    const body = rows.length ? rows.join("\n") : (r.text ?? "");
    dialog(`<h3>${esc(path)} on ${esc(node)}</h3><p class="${d?.failing ? "loginerr" : ""}">${d?.failing ? "This disk reports a problem. Move what's on it and replace it." : (r.health ?? "UNKNOWN") === "UNKNOWN" ? "This disk doesn't report its health. Virtual disks and some USB drives can't." : "This disk reports that it's healthy."}</p>
      ${body.trim() ? `<pre class="tasklog whole">${esc(body)}</pre>` : ""}${closeRow}`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't ask that disk", err);
  }
}

export function askWipe(path) {
  const node = S.storeNode;
  const d = S.diskData[node].find((x) => x.path === path);
  S.editDisk = path;
  dialog(`<h3>Wipe ${esc(path)} on ${esc(node)}?</h3><p>Everything on this ${Number(d.sizeGb)} GB disk is erased for good. It holds ${esc(d.used)} now.</p>
    <label class="field restartname"><span>Type erase to confirm</span><input id="rname" data-word="erase" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-diskwipego="1" disabled>Wipe disk</button></div>`);
  $("#rname").focus();
}

export function askMakeStorage() {
  const free = S.diskData[S.storeNode].filter((d) => d.free);
  dialog(`<h3>Make storage on ${esc(S.storeNode)}</h3><p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>Type</span><select id="mkkind"><option value="zfs">ZFS: copies, checks and snapshots</option><option value="lvmthin">LVM-thin: simple, with snapshots</option><option value="directory">Folder: holds anything, including backups</option></select></label>
    <label class="field restartname"><span>Name</span><input id="mkname" maxlength="31" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="fast"></label>
    <fieldset class="uses" id="mkdisks"><legend>Disks</legend>${free.map((d) => `<label class="createcheck"><input type="checkbox" value="${esc(d.path)}"> ${esc(d.path)}, ${Number(d.sizeGb)} GB${d.model ? ` ${esc(d.model)}` : ""}</label>`).join("")}</fieldset>
    <div id="mkraidwrap"></div><div id="mkfswrap" hidden><label class="field restartname"><span>Format</span><select id="mkfs"><option>ext4</option><option>xfs</option></select></label></div>
    <label class="field restartname"><span>Everything on these disks is erased. Type erase to confirm</span><input id="rname" data-word="erase" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-mkgo="1" disabled>Make storage</button></div>`);
  drawMakeChoices();
}

const pickedDisks = () => [...document.querySelectorAll("#mkdisks input:checked")].map((c) => c.value);

/** Only offers layouts the number of picked disks can actually do. */
export function drawMakeChoices() {
  const kind = $("#mkkind").value;
  const n = pickedDisks().length;
  $("#mkfswrap").hidden = kind !== "directory";
  const was = $("#mkraid")?.value;
  const options = [
    ["single", "One disk, no copies", n === 1],
    ["mirror", "Mirror: survives losing all but one disk", n >= 2],
    ["raidz", "RAIDZ: survives losing 1 disk", n >= 3],
    ["raidz2", "RAIDZ2: survives losing 2 disks", n >= 4],
    ["raid10", "Striped mirrors: fast, survives 1 per pair", n >= 4 && n % 2 === 0],
  ].filter((o) => o[2]);
  $("#mkraidwrap").innerHTML =
    kind === "zfs" && options.length
      ? `<label class="field restartname"><span>How the disks work together</span><select id="mkraid">${options.map(([k, l]) => `<option value="${k}" ${k === was ? "selected" : ""}>${l}</option>`).join("")}</select></label>`
      : "";
}

export function makeStorage() {
  const kind = $("#mkkind").value;
  const devices = pickedDisks();
  const name = $("#mkname").value.trim();
  if (!name) return formError("Enter a name.");
  if (!devices.length) return formError("Pick a disk.");
  if (kind !== "zfs" && devices.length !== 1) return formError("This type uses one disk.");
  const node = S.storeNode;
  runAction("disk-storage", node, `Making ${name} on ${node}`, { kind, name, devices, raid: $("#mkraid")?.value ?? "", filesystem: $("#mkfs").value, confirm: "erase" }, async () => {
    await loadDisks(node);
    await afterStorage();
  });
}

export function diskIssues() {
  return Object.entries(S.diskData ?? {}).flatMap(([node, disks]) => disks.filter((d) => d.failing).map((d) => ({ kind: "disk-health", title: `${d.path} on ${node} is failing`, detail: "" })));
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("stadd", () => askAddShare());
onClick("stscan", () => scanShares());
onClick("stsave", () => saveShare());
onClick("stedit", (d) => askEditStorage(d.stedit));
onClick("stuses", () => saveUses());
onClick(
  "hcstore",
  (d) => {
    if (d.hcstore !== undefined) {
      if (d.hcstore) S.storeNode = d.hcstore;
      openWin("storage");
      return drawStore();
    }
  },
  { empty: true },
);
onClick("poolopen", (d) => {
  if (d.poolopen) {
    S.openPools ??= new Set();
    const key = `${S.storeNode}/${d.poolopen}`;
    if (S.openPools.has(key)) S.openPools.delete(key);
    else S.openPools.add(key);
    return drawStore();
  }
});
onClick("itemupload", (d) => {
  if (d.itemupload) {
    const node = S.storeNode;
    return askUpload(node, [d.itemupload], () => loadStorageMap(node));
  }
});
onClick("noplace", (d) => {
  if (d.noplace && S.noPlace) {
    const { id, uses } = S.noPlace;
    return runAction("storage-edit", onlineNodes()[0], `Letting ${id} hold more`, { id, uses }, afterStorage);
  }
});
onClick("stremove", (d) => askRemoveStorage(d.stremove));
onClick("stremovego", (d, t) => {
  if (d.stremovego) {
    t.disabled = true;
    return runAction("storage-remove", onlineNodes()[0], `Removing ${d.stremovego}`, { id: d.stremovego, confirm: d.stremovego }, afterStorage);
  }
});
onClick("diskhealth", (d) => showDiskHealth(d.diskhealth));
onClick("diskwipe", (d) => askWipe(d.diskwipe));
onClick("diskwipego", (d, t) => {
  if (d.diskwipego) {
    t.disabled = true;
    const node = S.storeNode;
    return runAction("disk-wipe", node, `Wiping ${S.editDisk}`, { disk: S.editDisk, confirm: "erase" }, async () => {
      await loadDisks(node);
      await loadStorageMap(node);
    });
  }
});
onClick("diskmake", () => askMakeStorage());
onClick("mkgo", () => makeStorage());
onChange((e) => {
  if (e.target.id === "stnode") {
    S.storeNode = e.target.value;
    drawStore();
    loadDisks(S.storeNode);
    loadStorageMap(S.storeNode);
  }
  return NEXT;
});
onChange((e) => {
  if (e.target.id === "sharekind") $("#smbfields").hidden = e.target.value !== "smb";
  return NEXT;
});
onChange((e) => {
  if (e.target.id === "mkkind" || e.target.closest?.("#mkdisks")) drawMakeChoices();
  return NEXT;
});
