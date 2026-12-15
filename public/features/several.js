/* Several at once (ADR 0055): one power action on many guests, a line for each. Used by VMs and Nodes. */
import { esc } from "../core/dom.js";
import { post, signal } from "../core/api.js";
import { closeRow, confirmAction, dialog, failDialog } from "../core/dialog.js";
import { onClick } from "../core/events.js";
import { refresh } from "../core/live.js";
import { emit, onSignOut } from "../core/bus.js";
import { severalSkip } from "./several-rules.js";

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
// Bumped on sign-out: a look that was already out when someone signed out doesn't put their job back on the page.
let gen = 0;
onSignOut(() => {
  job = null;
  following = false;
  gen++;
  emit("several-changed");
});

/** The last job this person started, as the server last said. */
export const severalJob = () => job;

/**
 * Asks once, naming the guests it will act on and how many, then starts. `guests` are the guests as the page has them
 * (running, paused, type...); `server` is any online node. The ones the action would skip are counted, not named.
 */
export function askSeveral(what, guests, server) {
  const w = SEVERAL_WORDS[what];
  if (!w || !guests.length) return;
  const acting = guests.filter((g) => !severalSkip(what, g));
  const skipped = guests.length - acting.length;
  const noun = (n) => `${n} ${n === 1 ? "guest" : "guests"}`;
  if (!acting.length) {
    const why = severalSkip(what, guests[0]);
    dialog(
      `<h3>Nothing to ${esc(w.verb.toLowerCase())}</h3><p>${skipped === 1 ? `That guest doesn't need it now: ${esc(why ?? "")}.` : "None of those guests need it now."}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
    );
    return;
  }
  const names =
    acting
      .slice(0, 8)
      .map((g) => g.name)
      .join(", ") + (acting.length > 8 ? ` and ${acting.length - 8} more` : "");
  const skip = skipped ? ` ${skipped === 1 ? "1 guest is skipped: it doesn't need it now" : `${skipped} guests are skipped: they don't need it now`}.` : "";
  const count = noun(acting.length);
  confirmAction(
    `${w.verb} ${count}?`,
    `${names}. ${LINES[what]}${skip}`,
    `${w.verb} ${count}`,
    () =>
      startSeveral(
        what,
        guests,
        acting.map((g) => g.id),
        server,
      ),
    what === "hibernate" || what === "shutdown",
  );
}

async function startSeveral(what, guests, acting, server) {
  const mine = gen;
  try {
    // The guests the dialog said it would act on: the server refuses if it would act on any other set now.
    const res = await post("api/action/several-start", { server, what, guests: guests.map((g) => g.id), confirm: acting });
    const body = await res.json();
    // Signed out while it was being sent: the answer belongs to someone who isn't here any more.
    if (mine !== gen) return;
    if (!res.ok) throw new Error(body.error);
    job = body.task;
    showSeveral();
    follow();
  } catch (err) {
    if (mine !== gen) return;
    failDialog(`Couldn't ${SEVERAL_WORDS[what].verb.toLowerCase()} them`, err);
  }
}

async function follow() {
  if (following) return;
  following = true;
  const mine = gen;
  try {
    while (job && job.finished === null) {
      await new Promise((r) => setTimeout(r, 2000));
      // Checked before asking too: asking after a sign-out would get a 401 and reset the sign-in box.
      if (mine !== gen) return;
      const seen = (await signal("api/several")).job;
      if (mine !== gen) return;
      job = seen;
      if ($open()) showSeveral();
      emit("several-changed");
    }
    await refresh();
  } catch {
    /* the next look picks it up again */
  } finally {
    // A look left over from before a sign-out doesn't free the next person's.
    if (mine === gen) following = false;
  }
}
const $open = () => Boolean(document.querySelector("#severallist"));

/** The job's dialog: every guest, its node, and what happened. Closing it doesn't stop anything. */
export function showSeveral() {
  if (!job) return;
  const w = SEVERAL_WORDS[job.action];
  const n = (s) => job.guests.filter((g) => g.state === s).length;
  const head =
    job.finished === null
      ? `${w.doing} ${job.guests.length} ${job.guests.length === 1 ? "guest" : "guests"}`
      : `${w.verb}: ${n("done")} done${n("failed") ? `, ${n("failed")} didn't work` : ""}${n("skipped") ? `, ${n("skipped")} skipped` : ""}`;
  dialog(
    `<h3>${esc(head)}</h3><ul class="severallist" id="severallist">${job.guests
      .map((g) => `<li class="${g.state}"><b>${esc(g.name)}</b><small>${esc(g.node || "")}</small><span>${esc(STATE[g.state] ?? g.state)}${g.why ? `: ${esc(g.why)}` : ""}</span></li>`)
      .join("")}</ul>${job.finished === null ? `<p class="meta">You can close this. It carries on, and the VMs window shows the way back.</p>` : ""}${closeRow}`,
  );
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
    const mine = gen;
    const seen = (await signal("api/several")).job;
    if (mine !== gen) return;
    job = seen;
    if (job && job.finished === null) follow();
  } catch {
    /* nothing to show */
  }
}

/* Buttons this module answers (ADR 0046). */
onClick("severalshow", () => showSeveral());
