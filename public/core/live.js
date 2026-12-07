/* The live picture of the cluster, refreshed every 10 seconds. */
import { $ } from "./dom.js";
import { signal } from "./api.js";
import { S } from "./state.js";
import { loadAhead } from "./ahead.js";
import { showLogin } from "./session.js";
import { openRun } from "../features/run-view.js";
import { renderProxmoxNotice } from "../features/notices.js";
import { overallBars, renderHealth } from "../apps/desktop/side.js";
import { renderList, shownList } from "../apps/vms/list.js";
import { renderDetail } from "../apps/vms/detail.js";
import { renderServers } from "../apps/nodes/nodes.js";
import { drawStore } from "../apps/storage/pools.js";
import { drawConsoleActions } from "../apps/console/console.js";
import { shownGuest } from "../features/guest-list.js";

export const onlineNodes = () => (S.data?.nodes ?? []).filter((n) => n.online).map((n) => n.name);

/* Storage as disks and pools (ADR 0014): one view, shaped like a disk manager, with every action on it. */
export const guestName = (vmid) => S.data?.vms.find((v) => v.id === vmid)?.name ?? `Guest ${vmid}`;

let polling = null;
/** Refreshes every 10 seconds from sign-in until sign-out. */
export function startPolling() {
  polling ??= setInterval(refresh, 10000);
}
export function stopPolling() {
  clearInterval(polling);
  polling = null;
}

/* Live data */
export async function refresh() {
  let error = "";
  // Sign-out bumps loadRun: an answer that arrives after it is dropped, so a slow refresh can't bring the desktop back
  // (#59). An answer is also dropped once a newer one has been shown, so an older answer can't replace it. Only a newer
  // answer that has arrived counts: when every read takes longer than the 10-second poll, each answer is still shown,
  // and a failure still raises "Showing old data" (#70).
  const gen = S.loadRun;
  S.refreshSeq = (S.refreshSeq ?? 0) + 1;
  const seq = S.refreshSeq;
  const late = () => gen !== S.loadRun || (S.shownSeq ?? 0) > seq;
  try {
    const res = await fetch("api/overview");
    const body = await res.json();
    if (late()) return;
    if (res.status === 401) {
      showLogin(S.data ? "You've been signed out. Sign in again to continue." : "");
      return;
    }
    if (!res.ok) throw new Error(body.error);
    S.shownSeq = seq;
    S.data = body;
    S.who = body.username;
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
    const wasRunning = S.run?.running;
    const latest = (await signal("api/run").catch(() => ({ run: null }))).run;
    if (late()) return;
    S.run = latest;
    // Not over a window someone is using: it opens on the next refresh after that one closes (#57).
    if (S.run?.running && S.runView === undefined && !$("#scrim").classList.contains("on")) openRun();
    else if (wasRunning && !S.run?.running && S.runView === undefined) renderHealth();
    // The first guest the list shows, with the filter and sort this browser remembers (review 2026-11-18).
    if (S.sel === null) S.sel = shownGuest(shownList(), null);
    S.failed = false;
  } catch (err) {
    if (late()) return;
    error = err.message || "BossMox couldn't get an answer.";
    S.failed = error;
  }
  const stale = $("#stale");
  stale.hidden = !(error && S.data);
  stale.textContent = "Showing old data, lost contact with Proxmox";
  renderProxmoxNotice();
  renderHealth();
  // The Health check window's gauges follow the live numbers; the rest of it changes only on Check again.
  const hcGauges = $("#hcbox .overall");
  if (hcGauges && S.data?.cluster) hcGauges.outerHTML = overallBars(S.data.cluster, S.data.nodes.length);
  renderList();
  if (S.tab !== "settings") renderDetail();
  renderServers();
  drawConsoleActions();
  if (S.ticks++ % 3 === 0) loadAhead();
  drawStore();
}
