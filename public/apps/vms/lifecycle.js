/* VMs and Containers: on and off, snapshots, moving and deleting. */
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { when } from "../../core/format.js";
import { signal } from "../../core/api.js";
import { closeRow, confirmAction, dialog } from "../../core/dialog.js";
import { leaveTask, runAction } from "../../core/tasks.js";
import { cluster, refresh } from "../../core/live.js";
import { selected } from "./list.js";
import { renderDetail } from "./detail.js";
import { onClick } from "../../core/events.js";
import { my } from "./state.js";
import { guestBody } from "../../features/forms.js";

export async function askGuestDelete(id) {
  const v = cluster()?.vms.find((g) => g.id === id);
  if (!v) return;
  if (v.running)
    return dialog(
      `<h3>Shut ${esc(v.name)} down first</h3><p>A running guest can't be deleted. ${v.paused ? "Resume it and shut it down (or choose Power, then Force off) at the top of its page" : "Shut it down with Shut down at the top of its page"}, then delete it.</p>${closeRow}`,
    );
  const clones = (cluster()?.vms ?? []).filter((x) => x.id !== v.id && (x.refs ?? []).some((r) => r.includes(`base-${v.id}-disk-`))).map((x) => x.name);
  if (clones.length) {
    return dialog(
      `<h3>${esc(v.name)} can't be deleted yet</h3><p>${esc(clones.join(", "))} ${clones.length === 1 ? "was" : "were"} made from this template and still ${clones.length === 1 ? "needs" : "need"} it. Delete ${clones.length === 1 ? "that clone" : "those clones"} first.</p>${closeRow}`,
    );
  }
  // Asked fresh: what this says decides whether someone deletes their only copy.
  dialog(`<h3>Delete ${esc(v.name)}?</h3><p>Checking its backups.</p>`);
  let backups = null;
  try {
    const list = await signal("api/backups");
    backups = list.groups.find((g) => g.id === v.id)?.backups ?? [];
  } catch {
    /* said below */
  }
  const kept =
    backups === null
      ? "BossMox couldn't check its backups just now, so don't count on there being one."
      : backups.length
        ? `It has ${backups.length === 1 ? "1 backup" : `${backups.length} backups`}, the newest from ${when(backups[0].takenAt)}. ${backups.length === 1 ? "That stays" : "Those stay"}, so it can be restored.`
        : "It has no backups, so once it's deleted there's no getting it back.";
  dialog(`<h3>Delete ${esc(v.name)}?</h3><p>${esc(v.name)} and its disks are erased for good, and its snapshots go too. ${esc(kept)}</p>
    <label class="field restartname"><span>Type ${esc(v.name)} to confirm</span><input id="rname" data-word="${esc(v.name.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-guestdeletego="${v.id}" disabled>Delete ${esc(v.name)}</button></div>`);
  $("#rname").focus();
}

export function guestDelete(id) {
  const v = cluster().vms.find((g) => g.id === id);
  runAction("guest-delete", v.node, `Deleting ${v.name}`, { ...guestBody(v), confirm: String(v.id) }, async () => {
    my.sel = null;
    await refresh();
  });
}

/* Turning a VM or container on and off */
const POWER_WORDS = {
  start: { title: "Start", line: (v) => `${v.name} starts on ${v.node}.` },
  shutdown: { title: "Shut down", line: (v) => `This asks ${v.name} to shut down properly, which can take a minute. If it won't respond, use Force off.` },
  reboot: { title: "Restart", line: (v) => `This asks ${v.name} to restart properly. It's offline until it comes back.` },
  stop: { title: "Force off", line: (v) => `This cuts the power to ${v.name}, like pulling the plug. Anything it hasn't saved is lost. Use it only if Shut down doesn't work.` },
  suspend: {
    title: "Pause",
    line: (v) => `${v.name} stops where it is and stays in ${v.node}'s memory. Resume picks up at once. If ${v.node} restarts while it's paused, it's lost like a power cut.`,
  },
  hibernate: {
    title: "Hibernate",
    line: (v) =>
      `${v.name}'s memory is saved to storage and it powers off, freeing ${v.node}'s memory. Start picks up where it left off. It needs free storage about the size of its memory (${v.memTotalGb} GB).`,
  },
  resume: { title: "Resume", line: (v) => `${v.name} carries on from where it was paused.` },
};

export function askPower(power, id = my.sel) {
  const v = cluster()?.vms.find((g) => g.id === id);
  if (!v) return;
  // Starting a hibernated VM resumes it, so it's offered and worded as Resume.
  const w = power === "start" && v.hibernated ? { title: "Resume", line: (g) => `${g.name} starts from where it was hibernated, with everything it had open.` } : POWER_WORDS[power];
  const underHa = Boolean(v.ha && v.ha !== "ignored");
  // HA's own stop request ends at once, so there's nothing to wait on and no "didn't respond" to say (review 0.3.9 round 2).
  const help =
    (power === "shutdown" || power === "reboot") && !(underHa && power === "shutdown")
      ? {
          guest: v.id,
          waiting: `Waiting for ${v.name} to respond. Some systems ignore this request. If it doesn't answer, Proxmox gives up, or you can force it off now.`,
          failed: `${v.name} didn't respond, so it's still running. Some systems ignore this request. Force off cuts the power, and anything unsaved is lost.`,
        }
      : null;
  // On a guest HA keeps running, BossMox's Shut down goes through HA, so it stays off; a shutdown from inside doesn't (ADR 0057).
  const ha =
    (power === "shutdown" || power === "stop") && underHa
      ? ` ${v.name} is under HA: BossMox turns it off through HA, so HA keeps it off until it's started again. A shutdown from inside the guest doesn't tell HA, and HA starts it again.${
          power === "shutdown" ? " If it hasn't shut down within a minute, HA cuts its power; Turn off in its High availability section lets you pick a longer wait." : ""
        }`
      : "";
  confirmAction(
    `${w.title} ${v.name}?`,
    w.line(v) + ha,
    `${w.title} ${v.name}`,
    () => runAction("guest-power", v.node, `${w.title} ${v.name}`, { ...guestBody(v), power, confirm: String(v.id) }, () => refresh(), help),
    power === "stop",
  );
}

/* Snapshots */
/** Asked when the tab opens, so a person learns this before typing a name. */
export async function checkSnapshots(v) {
  if (my.snapSupport?.[v.id] !== undefined) return;
  try {
    const { supported, fix, move } = await signal(`api/snapshot-support?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}`);
    my.snapSupport = { ...my.snapSupport, [v.id]: supported };
    my.snapFix = { ...my.snapFix, [v.id]: fix ?? [] };
    my.snapMove = { ...my.snapMove, [v.id]: move ?? [] };
    if (my.tab === "snapshots") renderDetail();
  } catch {
    /* Proxmox still refuses in plain view if this check couldn't run. */
  }
}

export function askSnapshot() {
  const v = selected();
  if (!v) return;
  dialog(`<h3>Take a snapshot of ${esc(v.name)}?</h3><p>${v.running ? `${esc(v.name)} keeps running.` : ""} Disks are saved, but not what's in memory.</p>
    <p class="loginerr" id="snaperr" hidden></p>
    <label class="field restartname"><span>Name, such as before-update</span><input id="snapname" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field restartname"><span>Note, if you want one</span><input id="snapnote" maxlength="200" autocomplete="off"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-snapsave="1">Take snapshot</button></div>`);
  $("#snapname").focus();
}

export function saveSnapshot() {
  const v = selected();
  const name = $("#snapname").value.trim();
  if (!/^[A-Za-z][\w-]{1,39}$/.test(name)) {
    const err = $("#snaperr");
    err.textContent = "Start with a letter, then use letters, numbers, dashes or underscores. At least two characters.";
    err.hidden = false;
    return;
  }
  if (v.snapshots.some((s) => s.name === name)) {
    const err = $("#snaperr");
    err.textContent = `${v.name} already has a snapshot called ${name}.`;
    err.hidden = false;
    return;
  }
  runAction("snapshot-take", v.node, `Taking snapshot ${name}`, { ...guestBody(v), snapshot: name, description: $("#snapnote").value.trim() }, () => refresh());
}

export function askRestore(name) {
  const v = selected();
  if (!v) return;
  const s = v.snapshots.find((x) => x.name === name);
  dialog(`<h3>Go back to ${esc(name)}?</h3>
    <p>${esc(v.name)} changes back to how it was at ${esc(when(s?.takenAt))}. Anything that changed on it since then is lost.${v.running ? " It stops while this happens, then starts again." : ""}</p>
    <label class="field restartname"><span>Type restore to confirm</span><input id="rname" data-word="restore" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-snapback="${esc(name)}" disabled>Go back to ${esc(name)}</button></div>`);
  $("#rname").focus();
}

export function doRestore(name) {
  const v = selected();
  runAction("snapshot-restore", v.node, `Going back to ${name}`, { ...guestBody(v), snapshot: name, confirm: "restore", start: v.running }, () => refresh());
}

/* A snapshot's note (0.3.7): change it or clear it. */
export function askSnapNote(name) {
  const v = selected();
  const s = v?.snapshots.find((x) => x.name === name);
  if (!s) return;
  dialog(`<h3>Note on ${esc(name)}</h3><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Note</span><input id="snapnoteedit" maxlength="200" value="${esc(s.description ?? "")}" autocomplete="off"><small class="meta">Leave it empty to clear the note.</small></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-snapnotego="${esc(name)}" data-forguest="${v.id}">Save note</button></div>`);
}

export function askDeleteSnapshot(name) {
  const v = selected();
  if (!v) return;
  confirmAction(
    `Delete snapshot ${name}?`,
    `You won't be able to go back to it. ${v.name} itself doesn't change.`,
    `Delete ${name}`,
    () => runAction("snapshot-delete", v.node, `Deleting snapshot ${name}`, { ...guestBody(v), snapshot: name, confirm: name }, () => refresh()),
    true,
  );
}

/* Moving a VM or container */
export async function startMove(id) {
  const v = cluster()?.vms.find((g) => g.id === id);
  if (!v) return;
  const fail = (m) => dialog(`<h3>Can't move ${esc(v.name)}</h3><p class="loginerr">${esc(m)}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`);
  let plan;
  try {
    plan = await signal(`api/move-plan?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}`);
  } catch (err) {
    return fail(err.message);
  }
  if (plan.localResources) return fail("It uses hardware attached to this node, such as a USB device, so it has to stay here.");
  if (!plan.targets.length)
    return fail(
      plan.blocked.length ? `No other node can take it. ${plan.blocked.map((b) => `${b.name} is missing ${b.storages.join(", ")}`).join(". ")}.` : "There's no other online node to move it to.",
    );
  my.move = { v };
  const words = plan.interrupts
    ? `${v.name} will shut down, move, and start again on the new node, so it will be offline for a short time.`
    : v.running
      ? `${v.name} keeps running while it moves.`
      : `${v.name} is off, so it will just be moved.`;
  dialog(`<h3>Move ${esc(v.name)}?</h3><p class="helpline">${helpAppLink("moving-a-guest", "About moving VMs and containers")}</p><p>${esc(words)} It's on ${esc(v.node)} now.${plan.localDisks ? " Its disks are copied too, which can take a while." : ""}</p>
    <label class="field restartname"><span>Move to</span><select id="mtarget">${plan.targets.map((n) => `<option>${esc(n)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-movego="1">Move ${esc(v.name)}</button></div>`);
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("guestdelete", (d) => askGuestDelete(+d.guestdelete));
onClick("guestdeletego", (d, t) => {
  if (d.guestdeletego) {
    t.disabled = true;
    return guestDelete(+d.guestdeletego);
  }
});
onClick("snapfix", (d, _t) => {
  if (d.snapfix) {
    const v = cluster()?.vms.find((g) => g.id === +d.snapfix);
    if (!v) return;
    return confirmAction(
      `Make snapshots work for ${v.name}?`,
      `BossMox converts ${v.name}'s disks to a format that can be snapshotted, on the same storage. It takes about a minute for every few GB, and ${v.name} stays shut down until it's done. Make a backup first if it holds anything you can't lose.`,
      "Convert its disks",
      () =>
        runAction("snapshot-fix", v.node, `Converting ${v.name}'s disks`, { ...guestBody(v), confirm: String(v.id) }, async () => {
          delete my.snapSupport[v.id];
          await refresh();
          await checkSnapshots(v);
          renderDetail();
        }),
    );
  }
});
onClick("power", (d) => askPower(d.power, d.guest ? +d.guest : my.sel));
onClick("snaptake", () => askSnapshot());
onClick("snapsave", () => saveSnapshot());
onClick("snaprestore", (d) => askRestore(d.snaprestore));
onClick("snapback", (d, t) => {
  if (d.snapback) {
    t.disabled = true;
    return doRestore(d.snapback);
  }
});
onClick("snapdelete", (d) => askDeleteSnapshot(d.snapdelete));
onClick("snapnote", (d) => askSnapNote(d.snapnote));
onClick("snapnotego", (d) => {
  // The dialog's VM, if it's still the one selected (review 0.3.7).
  const v = selected();
  if (!v || String(v.id) !== d.forguest) return dialog(`<h3>That VM isn't selected any more</h3><p>Nothing was changed. Select it again, then try once more.</p>${closeRow}`);
  runAction("snapshot-notes", v.node, `Saving the note on ${d.snapnotego}`, { ...guestBody(v), snapshot: d.snapnotego, description: $("#snapnoteedit").value.trim() }, () => refresh());
});
onClick("move", (d) => startMove(+d.move));
onClick("movego", (d) => {
  if (d.movego) {
    const { v } = my.move;
    const target = $("#mtarget").value;
    my.move = null;
    return runAction("move-guest", v.node, `Moving ${v.name} to ${target}`, { guest: String(v.id), name: v.name, type: v.type, target, confirm: String(v.id) }, () => refresh());
  }
});
// Stop following the shutdown in the dialog and force the guest off instead.
onClick("forceoff", (d) => {
  leaveTask();
  return askPower("stop", +d.forceoff);
});
