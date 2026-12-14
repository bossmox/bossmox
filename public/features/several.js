/* Several at once (ADR 0055): one power action on many guests, a line for each. Used by VMs and Nodes. */
import { esc } from "../core/dom.js";
import { post, signal } from "../core/api.js";
import { closeRow, confirmAction, dialog, failDialog } from "../core/dialog.js";
import { onClick } from "../core/events.js";
import { refresh } from "../core/live.js";
import { emit } from "../core/bus.js";

export const SEVERAL_WORDS = {
  start: { verb: "Start", doing: "Starting" },
  shutdown: { verb: "Shut down", doing: "Shutting down" },
  reboot: { verb: "Restart", doing: "Restarting" },
  suspend: { verb: "Pause", doing: "Pausing" },
  hibernate: { verb: "Hibernate", doing: "Hibernating" },
  resume: { verb: "Resume", doing: "Resuming" },
};
const LINES = {
  start: "Guests already running are left as they are.",
  shutdown: "Each is asked to shut down properly. One that doesn't answer in 5 minutes is left running, and listed.",
  reboot: "Each is asked to restart properly, and is offline until it's back.",
  suspend: "Each VM stays in its node's memory, and Resume picks up at once. If a node restarts, its paused VMs are lost like a power cut. Containers are skipped.",
  hibernate: "Each VM's memory is saved to storage and it powers off; Resume picks up where it left off. Containers are skipped.",
  resume: "Paused and hibernated VMs carry on from where they were.",
};
const STATE = { waiting: "Waiting", doing: "Working", done: "Done", failed: "Didn't work", skipped: "Skipped" };

let job = null;
let following = false;

/** The last job this person started, as the server last said. */
export const severalJob = () => job;

/** Asks once, naming the guests and how many, then starts. `guests` are {id, name}; `server` is any online node. */
export function askSeveral(what, guests, server) {
  const w = SEVERAL_WORDS[what];
  if (!w || !guests.length) return;
  const names = guests.slice(0, 8).map((g) => g.name).join(", ") + (guests.length > 8 ? ` and ${guests.length - 8} more` : "");
  const count = `${guests.length} ${guests.length === 1 ? "guest" : "guests"}`;
  confirmAction(`${w.verb} ${count}?`, `${names}. ${LINES[what]}`, `${w.verb} ${count}`, () => startSeveral(what, guests, server), what === "hibernate" || what === "shutdown");
}

async function startSeveral(what, guests, server) {
  try {
    const res = await post("api/action/several-start", { server, what, guests: guests.map((g) => g.id), confirm: guests.length });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    job = body.task;
    showSeveral();
    follow();
  } catch (err) {
    failDialog(`Couldn't ${SEVERAL_WORDS[what].verb.toLowerCase()} them`, err);
  }
}

async function follow() {
  if (following) return;
  following = true;
  try {
    while (job && job.finished === null) {
      await new Promise((r) => setTimeout(r, 2000));
      job = (await signal("api/several")).job;
      if ($open()) showSeveral();
      emit("several-changed");
    }
    await refresh();
  } catch {
    /* the next look picks it up again */
  } finally {
    following = false;
  }
}
const $open = () => Boolean(document.querySelector("#severallist"));

/** The job's dialog: every guest, its node, and what happened. Closing it doesn't stop anything. */
export function showSeveral() {
  if (!job) return;
  const w = SEVERAL_WORDS[job.action];
  const n = (s) => job.guests.filter((g) => g.state === s).length;
  const head = job.finished === null ? `${w.doing} ${job.guests.length} ${job.guests.length === 1 ? "guest" : "guests"}` : `${w.verb}: ${n("done")} done${n("failed") ? `, ${n("failed")} didn't work` : ""}${n("skipped") ? `, ${n("skipped")} skipped` : ""}`;
  dialog(`<h3>${esc(head)}</h3><ul class="severallist" id="severallist">${job.guests
    .map((g) => `<li class="${g.state}"><b>${esc(g.name)}</b><small>${esc(g.node || "")}</small><span>${esc(STATE[g.state] ?? g.state)}${g.why ? `: ${esc(g.why)}` : ""}</span></li>`)
    .join("")}</ul>${job.finished === null ? `<p class="meta">You can close this. It carries on, and the VMs window shows the way back.</p>` : ""}${closeRow}`);
}

/** One line for the VMs window while a job is going or just finished, with the way back to it. */
export function severalLine() {
  if (!job) return "";
  const w = SEVERAL_WORDS[job.action];
  const done = job.guests.filter((g) => g.state !== "waiting" && g.state !== "doing").length;
  return `<button class="severalline" data-severalshow="1">${esc(job.finished === null ? `${w.doing}: ${done} of ${job.guests.length}` : `${w.verb}: finished`)} <u>Show</u></button>`;
}

/** After a page reload, picks up a job the server still has. */
export async function loadSeveral() {
  try {
    job = (await signal("api/several")).job;
    if (job && job.finished === null) follow();
  } catch {
    /* nothing to show */
  }
}

/* Buttons this module answers (ADR 0046). */
onClick("severalshow", () => showSeveral());
