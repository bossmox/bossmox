/* The Backups window. */
import { $, esc } from "../../core/dom.js";
import { when } from "../../core/format.js";
import { signal } from "../../core/api.js";
import { closeRow, confirmAction, dialog, failDialog, formError } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { cluster, generation, onlineNodes, refresh } from "../../core/live.js";
import { backupWarnLine, noPlaceFor, poolOption } from "../../features/forms.js";
import { onClick } from "../../core/events.js";

import { listen, onSignOut } from "../../core/bus.js";
import { isOpen, registerApp } from "../../core/windows.js";
import { onAhead } from "../../core/ahead.js";

/** What this module remembers while the page is open. */
const my = {};

/* Backups */
export async function loadBackups() {
  const run = generation();
  try {
    const list = await signal("api/backups");
    if (run !== generation()) return;
    const changed = JSON.stringify(list) !== JSON.stringify(my.backups) || my.backupsError;
    my.backups = list;
    my.backupsError = "";
    if (changed) drawBackups();
  } catch (err) {
    if (err.message === "signed out" || run !== generation()) return;
    my.backupsError = err.message || "BossMox lost contact with Proxmox.";
    drawBackups();
  }
}

const findBackup = (volid) => my.backups?.groups.flatMap((g) => g.backups.map((b) => ({ ...b, group: g }))).find((b) => b.volid === volid);

function backupsPane() {
  const b = my.backups;
  const live = cluster()?.vms ?? [];
  const known = new Set(b.groups.map((g) => g.id));
  const missing = live.filter((v) => !known.has(v.id));
  const row = (x) =>
    `<div class="snap"><div>${esc(when(x.takenAt))}<small>${esc(x.size)} on ${esc(x.storage)}, ${esc(x.node)}${x.notes ? `, ${esc(x.notes)}` : ""}</small></div><div class="actions"><button class="btn" data-bkrestore="${esc(x.volid)}">Restore</button><button class="btn" data-bkdelete="${esc(x.volid)}" ${x.locked ? 'disabled title="This backup is protected"' : ""}>Delete</button></div></div>`;
  const group = (g) => `<details class="upgroup"><summary>${esc(g.name)} (${g.backups.length}), latest ${esc(when(g.backups[0]?.takenAt))}</summary>
    ${g.exists ? `<div class="actions bknow"><button class="btn" data-bknow="${g.id}">Back up now</button></div>` : ""}${g.backups.map(row).join("")}</details>`;
  const elsewhere = b.backupsElsewhere
    ? `<p class="meta bkelse">BossMox isn't checking backup schedules, because you back up your guests another way. Failed Proxmox backups are still reported. <button class="linkbtn" data-backupselsewhere="off">Check schedules again</button></p>`
    : "";
  return `${elsewhere}${protectBanner()}${b.unscheduled.length ? `<div class="advice"><div><b>${b.unscheduled.length} ${b.unscheduled.length === 1 ? "isn't" : "aren't"} on a backup schedule</b>${esc(b.unscheduled.join(", "))}</div><div class="actions"><button class="btn" data-jobadd="1">Add a schedule</button><button class="btn" data-backupselsewhere="on">We back up another way</button></div></div>` : ""}
    ${b.groups.map(group).join("")}
    ${missing.length ? `<h3 class="bkhead">No backups yet</h3>${missing.map((v) => `<div class="snap"><div>${esc(v.name)}<small>On ${esc(v.node)}</small></div><button class="btn" data-bknow="${v.id}">Back up now</button></div>`).join("")}` : ""}
    ${!b.groups.length && !missing.length ? `<p class="empty">There's nothing to back up yet.</p>` : ""}`;
}

/** A schedule that takes in every guest also takes in ones made later, which is why this is the one to have. */
const everythingCovered = () => my.backups.schedules.some((j) => j.what === "Everything" && j.on);

const protectBanner = () =>
  everythingCovered()
    ? ""
    : `<div class="advice"><div><b>Protect everything</b>Back up every guest each night, including new ones you add later.</div><button class="btn primary" data-protect="1">Set it up</button></div>`;

export async function askProtect() {
  const server = onlineNodes()[0];
  if (!server) return;
  try {
    const plan = await signal(`api/reboot-plan?server=${encodeURIComponent(server)}`);
    if (!plan.backupStorages.length) {
      dialog(
        `<h3>Nowhere to save backups</h3><p>Add a NAS first, and pick Backups as one of the things it's for.</p><div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-openstore="1">Open Storage</button></div>`,
      );
      return;
    }
    my.protectOn = server;
    const best = [...plan.backupStorages].sort((a, b) => Number(b.shared) - Number(a.shared))[0];
    const on = (x) => poolOption(server, x, x.name === best.name);
    dialog(`<h3>Protect everything</h3><p>Every guest gets backed up each night, including new ones you add later. Proxmox runs this itself, so BossMox doesn't need to be running.</p>
      <p class="loginerr" id="formerr" hidden></p>
      <label class="field restartname"><span>Save to</span><select id="prstore" data-bkwarn="${esc(server)}">${plan.backupStorages.map(on).join("")}</select></label>
      ${backupWarnLine(server, best.name)}
      <div class="createrow"><label class="field"><span>What time</span><input id="prtime" type="time" value="02:00"></label><label class="field"><span>Nights to keep</span><input id="prkeep" type="number" min="1" max="99" value="7"></label></div>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-protectgo="1">Protect everything</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare that", err);
  }
}

export function saveProtect() {
  const time = $("#prtime").value;
  const keep = Number($("#prkeep").value);
  if (!/^\d\d:\d\d$/.test(time)) return formError("Pick a time.");
  if (!Number.isInteger(keep) || keep < 1 || keep > 99) return formError("Keep between 1 and 99 nights.");
  runAction("schedule-add", my.protectOn, "Setting up nightly backups", { schedule: time, guests: "all", storage: $("#prstore").value, keep }, () => {
    my.bkTab = "schedules";
    return loadBackups();
  });
}

function schedulesPane() {
  const list = my.backups.schedules;
  return `<div class="row-end" style="margin:0 0 10px"><button class="btn primary" data-jobadd="1">Add a schedule</button></div>
    ${list.length ? list.map((j) => `<div class="snap"><div>${esc(j.when)}<small>${esc(j.what)} to ${esc(j.storage)}${j.keep ? `, keeps the last ${j.keep}` : ""}${j.on && j.nextRun ? `. Next run ${esc(when(j.nextRun))}` : j.on ? "" : ". Paused"}</small></div><div class="actions"><button class="btn" data-jobtoggle="${esc(j.id)}">${j.on ? "Pause" : "Resume"}</button><button class="btn" data-jobdelete="${esc(j.id)}">Delete</button></div></div>`).join("") : `<p class="empty">No schedules yet. Backups only happen when someone remembers to run them.</p>`}`;
}

export function drawBackups() {
  const box = $("#bkbox");
  if (!box) return;
  if (!my.backups) {
    box.innerHTML = `<p class="empty">${esc(my.backupsError || "Looking for backups on every node.")}</p>`;
    return;
  }
  my.bkTab ??= "backups";
  const open = new Set([...box.querySelectorAll("details[open] summary")].map((e) => e.textContent));
  box.innerHTML = `<div class="tabs" role="tablist">${[
    ["backups", "Backups"],
    ["schedules", "Schedules"],
  ]
    .map(([k, l]) => `<button role="tab" aria-selected="${my.bkTab === k}" class="${my.bkTab === k ? "on" : ""}" data-bktab="${k}">${l}</button>`)
    .join("")}</div>
    <div class="tabpane">${my.backupsError ? `<p class="loginerr">${esc(my.backupsError)}</p>` : ""}${my.bkTab === "backups" ? backupsPane() : schedulesPane()}</div>`;
  box.querySelectorAll("details").forEach((e) => {
    if (open.has($("summary", e).textContent)) e.open = true;
  });
}

export async function askBackupNow(id) {
  const v = cluster()?.vms.find((g) => g.id === id);
  if (!v) return;
  try {
    const plan = await signal(`api/reboot-plan?server=${encodeURIComponent(v.node)}`);
    if (!plan.backupStorages.length) return noPlaceFor("Nowhere to save a backup", v.node, "backup");
    dialog(`<h3>Back up ${esc(v.name)} now?</h3><p>${v.running ? `${esc(v.name)} keeps running, though it may feel slower until this finishes.` : `${esc(v.name)} is off, so this is quick.`}</p>
      <label class="field restartname"><span>Save to</span><select id="bkstore" data-bkwarn="${esc(v.node)}">${plan.backupStorages.map((s) => poolOption(v.node, s)).join("")}</select></label>${backupWarnLine(v.node, plan.backupStorages[0].name)}
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-bkgo="${v.id}">Back up ${esc(v.name)}</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare the backup", err);
  }
}

export function backupNow(id) {
  const v = cluster().vms.find((g) => g.id === id);
  runAction("back-up-guests", v.node, `Backing up ${v.name}`, { guests: String(id), storage: $("#bkstore").value }, loadBackups);
}

export async function askBackupRestore(volid) {
  const x = findBackup(volid);
  if (!x) return;
  try {
    const plan = await signal(`api/restore-plan?server=${encodeURIComponent(x.node)}&type=${x.type}`);
    if (!plan.storages.length) return noPlaceFor("Nowhere to restore to", x.node, x.type === "lxc" ? "rootdir" : "images");
    my.bkPlan = { x, plan };
    dialog(`<h3>Restore ${esc(x.group.name)}?</h3><p>From ${esc(when(x.takenAt))}, on ${esc(x.node)}. A copy sits alongside the original, switched off, and nothing is lost.</p>
      ${x.group.exists ? `<p class="meta">The copy gets new network cards but the same IP settings. If ${esc(x.group.name)} has a fixed address, give the copy its own before starting both: ${x.type === "lxc" ? "Change address" : "its cloud-init setup, or inside the system"}, on its Hardware tab.</p>` : ""}
      <label class="field restartname"><span>Put its disks on</span><select id="bkdisk">${plan.storages.map((s) => poolOption(x.node, s)).join("")}</select></label>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button>${x.group.exists ? `<button class="btn" data-bkreplace="1">Replace the original</button>` : ""}<button class="btn primary" data-bkcopy="1">${x.group.exists ? "Restore as a copy" : "Restore"}</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare the restore", err);
  }
}

export function restoreCopy() {
  const { x, plan } = my.bkPlan;
  const name = x.group.exists ? `${x.group.name}-copy` : "";
  runAction("backup-restore", x.node, `Restoring ${x.group.name}`, { volid: x.volid, type: x.type, storage: $("#bkdisk").value, guest: String(plan.nextId), name }, async () => {
    await refresh();
    loadBackups();
  });
}

export function askBackupReplace() {
  const { x } = my.bkPlan;
  const v = cluster()?.vms.find((g) => g.id === x.group.id);
  const storage = $("#bkdisk").value;
  if (v?.running)
    return dialog(`<h3>Shut down ${esc(v.name)} first</h3><p>BossMox won't replace a guest while it's running. Shut it down in VMs and Containers, then come back to this backup.</p>${closeRow}`);
  my.bkPlan.storage = storage;
  my.bkPlan.node = v?.node ?? x.node;
  if (v && v.node !== x.node)
    return dialog(
      `<h3>This backup is on a different node</h3><p>${esc(v.name)} is on ${esc(v.node)}, and this backup is on ${esc(x.node)}. Move ${esc(v.name)} to ${esc(x.node)} first, or restore as a copy.</p>${closeRow}`,
    );
  dialog(`<h3>Replace ${esc(x.group.name)}?</h3><p>${esc(x.group.name)} is erased and rebuilt from ${esc(when(x.takenAt))}. Anything newer on it is gone for good, and its snapshots go too.</p>
    <label class="field restartname"><span>Type replace to confirm</span><input id="rname" data-word="replace" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-bkreplacego="1" disabled>Replace ${esc(x.group.name)}</button></div>`);
  $("#rname").focus();
}

export function restoreReplace() {
  const { x, storage } = my.bkPlan;
  runAction("backup-restore", x.node, `Replacing ${x.group.name}`, { volid: x.volid, type: x.type, storage, guest: String(x.group.id), replace: true, confirm: "replace" }, async () => {
    await refresh();
    loadBackups();
  });
}

export function askBackupDelete(volid) {
  const x = findBackup(volid);
  if (!x) return;
  confirmAction(
    `Delete this backup of ${x.group.name}?`,
    `The backup from ${when(x.takenAt)} on ${x.storage} is gone for good.`,
    "Delete backup",
    () => runAction("backup-delete", x.node, `Deleting backup of ${x.group.name}`, { volid, storage: x.storage, confirm: volid }, loadBackups),
    true,
  );
}

export async function askSchedule() {
  const server = cluster()?.nodes.find((n) => n.online)?.name;
  if (!server) return;
  try {
    const plan = await signal(`api/reboot-plan?server=${encodeURIComponent(server)}`);
    if (!plan.backupStorages.length) return noPlaceFor("Nowhere to save backups", server, "backup");
    const days = [
      ["", "Every day"],
      ["mon", "Mondays"],
      ["tue", "Tuesdays"],
      ["wed", "Wednesdays"],
      ["thu", "Thursdays"],
      ["fri", "Fridays"],
      ["sat", "Saturdays"],
      ["sun", "Sundays"],
    ];
    dialog(`<h3>Add a backup schedule</h3>
      <p class="loginerr" id="joberr" hidden></p>
      <label class="field restartname"><span>What to back up</span><select id="jobwhat"><option value="all">Everything</option>${cluster()
        .vms.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`)
        .join("")}</select></label>
      <label class="field restartname"><span>Which days</span><select id="jobday">${days.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
      <label class="field restartname"><span>What time, on the node's clock</span><input id="jobtime" type="time" value="02:00"></label>
      <label class="field restartname"><span>Save to</span><select id="jobstore" data-bkwarn="${esc(server)}">${plan.backupStorages.map((s) => poolOption(server, s)).join("")}</select></label>${backupWarnLine(server, plan.backupStorages[0].name)}
      <label class="field restartname"><span>How many backups to keep of each</span><input id="jobkeep" type="number" min="1" max="99" value="3"></label>
      <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-jobsave="${esc(server)}">Add schedule</button></div>`);
  } catch (err) {
    if (err.message !== "signed out") failDialog("Couldn't prepare the schedule", err);
  }
}

export function saveSchedule() {
  const time = $("#jobtime").value;
  const keep = Number($("#jobkeep").value);
  if (!time || !Number.isInteger(keep) || keep < 1 || keep > 99) {
    const err = $("#joberr");
    err.textContent = "Pick a time, and keep between 1 and 99 backups.";
    err.hidden = false;
    return;
  }
  const day = $("#jobday").value;
  const server = cluster().nodes.find((n) => n.online).name;
  runAction("schedule-add", server, "Adding the schedule", { schedule: day ? `${day} ${time}` : time, guests: $("#jobwhat").value, storage: $("#jobstore").value, keep }, () => {
    my.bkTab = "schedules";
    loadBackups();
  });
}

export function toggleSchedule(id) {
  const j = my.backups.schedules.find((x) => x.id === id);
  const server = cluster()?.nodes.find((n) => n.online)?.name;
  if (!j || !server) return;
  const word = j.on ? "Pause" : "Resume";
  confirmAction(`${word} this schedule?`, `${j.when}, ${j.what} to ${j.storage}.`, `${word} schedule`, () =>
    runAction("schedule-toggle", server, `${word} schedule`, { job: id, on: !j.on }, loadBackups),
  );
}

export function askScheduleDelete(id) {
  const j = my.backups.schedules.find((x) => x.id === id);
  const server = cluster()?.nodes.find((n) => n.online)?.name;
  if (!j || !server) return;
  confirmAction(
    "Delete this schedule?",
    `${j.when}, ${j.what} to ${j.storage}. Backups it already made stay.`,
    "Delete schedule",
    () => runAction("schedule-delete", server, "Deleting the schedule", { job: id, confirm: id }, loadBackups),
    true,
  );
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("bktab", (d) => {
  if (d.bktab) {
    my.bkTab = d.bktab;
    return drawBackups();
  }
});
onClick("bknow", (d) => askBackupNow(+d.bknow));
onClick("bkgo", (d) => backupNow(+d.bkgo));
onClick("bkrestore", (d) => askBackupRestore(d.bkrestore));
onClick("bkcopy", () => restoreCopy());
onClick("bkreplace", () => askBackupReplace());
onClick("bkreplacego", (d, t) => {
  if (d.bkreplacego) {
    t.disabled = true;
    return restoreReplace();
  }
});
onClick("bkdelete", (d) => askBackupDelete(d.bkdelete));
onClick("jobadd", () => askSchedule());
onClick("protect", () => askProtect());
onClick("protectgo", () => saveProtect());
onClick("jobsave", () => saveSchedule());
onClick("jobtoggle", (d) => toggleSchedule(d.jobtoggle));
onClick("jobdelete", (d) => askScheduleDelete(d.jobdelete));

/* The window (ADR 0046). */
registerApp("backups", {
  title: "Backups",
  color: "#C43838",
  w: 860,
  h: 610,
  glyph: '<path d="M5 16a11 11 0 1 0 4-8.5L5 11V5"/><path d="M16 10v7l5 3"/>',
  ahead: true,
  view: () => `<div id="bkbox" class="bkbox"></div>`,
  opened: () => {
    drawBackups();
    loadBackups();
  },
});
// Backups mean asking every storage on every node, so this one runs a third as often.
onAhead(80, async ({ first, rounds }) => {
  if (first || (isOpen("backups") && rounds % 3 === 0)) await loadBackups();
});
listen("backups-changed", () => loadBackups());
onSignOut(() => {
  my.backups = null;
  my.backupsError = "";
});
