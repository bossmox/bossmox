/*
 * The live picture of the cluster, refreshed every 10 seconds (ADR 0046). Apps read it through cluster(), redraw what
 * follows it from onRefresh, and act on a new answer from onNewData.
 */
import { $ } from "./dom.js";
import { signal } from "./api.js";
import { loadAhead } from "./ahead.js";
import { showLogin } from "./session.js";

let data = null;
let generationNo = 0;
let failed = false;
let run = null;
let refreshSeq = 0;
let shownSeq = 0;
let ticks = 0;
const fresh = [];
const redraw = [];

export const cluster = () => data;
/** Changes at sign-out: work started before it compares and drops what arrives after. */
export const generation = () => generationNo;
/** The last refresh's error, or false. */
export const liveFailed = () => failed;
/** The run going on the server, in this browser or another, as of the last answer. */
export const currentRun = () => run;
export const setCurrentRun = (r) => {
  run = r;
};
/** After each new answer, before anything is drawn: fn({ wasRunning }). */
export const onNewData = (fn) => fresh.push(fn);
/** After every refresh, answered or not: each app redraws what follows the live numbers. */
export const onRefresh = (fn) => redraw.push(fn);
/** Sign-out: forget the picture, and drop any answer still on its way. */
export function forgetLive() {
  data = null;
  generationNo += 1;
}

export const onlineNodes = () => (data?.nodes ?? []).filter((n) => n.online).map((n) => n.name);

export const guestName = (vmid) => data?.vms.find((v) => v.id === vmid)?.name ?? `Guest ${vmid}`;

let polling = null;
/** Refreshes every 10 seconds from sign-in until sign-out. */
export function startPolling() {
  polling ??= setInterval(refresh, 10000);
}
export function stopPolling() {
  clearInterval(polling);
  polling = null;
}

export async function refresh() {
  let error = "";
  // Sign-out bumps loadRun: an answer that arrives after it is dropped, so a slow refresh can't bring the desktop back
  // (#59). An answer is also dropped once a newer one has been shown, so an older answer can't replace it. Only a newer
  // answer that has arrived counts: when every read takes longer than the 10-second poll, each answer is still shown,
  // and a failure still raises "Showing old data" (#70).
  const gen = generationNo;
  refreshSeq += 1;
  const seq = refreshSeq;
  const late = () => gen !== generationNo || shownSeq > seq;
  try {
    const res = await fetch("api/overview");
    const body = await res.json();
    if (late()) return;
    if (res.status === 401) {
      showLogin(data ? "You've been signed out. Sign in again to continue." : "");
      return;
    }
    if (!res.ok) throw new Error(body.error);
    shownSeq = seq;
    data = body;
    $("#who").textContent = body.username;
    $("#who").hidden = false;
    $("#version").textContent = body.version;
    $("#version").hidden = !body.version;
    $("#sponsor").hidden = false;
    $("#login").hidden = true;
    $("#desk").hidden = false;
    $("#signout").hidden = false;
    startPolling();
    // A run going on the server shows on the desktop, in this browser or any other.
    const wasRunning = run?.running;
    const latest = (await signal("api/run").catch(() => ({ run: null }))).run;
    if (late()) return;
    run = latest;
    for (const fn of fresh) fn({ wasRunning });
    failed = false;
  } catch (err) {
    if (late()) return;
    error = err.message || "BossMox couldn't get an answer.";
    failed = error;
  }
  const stale = $("#stale");
  stale.hidden = !(error && data);
  stale.textContent = "Showing old data, lost contact with Proxmox";
  for (const fn of redraw) fn();
  if (ticks++ % 3 === 0) loadAhead();
}
