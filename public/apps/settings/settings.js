/* The Settings window. */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { S, wins } from "../../core/state.js";
import { confirmAction } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { onlineNodes } from "../../core/live.js";
import { loadHealthCheck } from "../health/health.js";
import { alertsSection } from "./alerts.js";
import { redundancySection } from "./cluster.js";

/*
 * Settings (ADR 0029). Recommended settings are Proxmox's own cluster options, read fresh each time, each a switch
 * with what it does and why. A flip asks first and names the change.
 */
export function drawSettings() {
  const box = $("#setbox");
  if (!box) return;
  const list = S.recommended;
  if (!list) {
    box.innerHTML = `<p class="empty">${esc(S.recommendedError || "Reading the cluster's settings.")}</p>`;
    return;
  }
  const leaning = list.filter((s) => s.recommend !== null);
  const matching = leaning.filter((s) => s.on === s.recommend).length;
  const advice = (s) => (s.recommend === null ? "" : s.on === s.recommend ? `<span class="rec ok">As recommended</span>` : `<span class="rec">Recommended ${s.recommend ? "on" : "off"}</span>`);
  const pick = (s) =>
    s.choices?.length > 1 || (s.choices?.length && !s.on)
      ? `<select class="setpick" data-setpick="${esc(s.id)}" aria-label="${esc(s.title)}: choice" ${s.can ? "" : "disabled"}>${s.choices.map((c) => `<option value="${esc(c.value)}" ${c.value === (S.setChoice[s.id] ?? s.choice) ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select>`
      : "";
  const locked = (s) => !s.can || (s.onlyOn && s.on);
  box.innerHTML = `<div class="sttop"><div><h2 class="hchead">Recommended settings</h2><p class="meta" style="margin:2px 0 0">${matching} of ${leaning.length} set the way BossMox recommends. These are Proxmox's own settings, so they apply however you manage the cluster.</p></div><div class="actions"><button class="btn" data-setagain="1">Read again</button></div></div>
    <div class="stgroup">${list
      .map(
        (s) => `<div class="setrow">
      <div class="hctext"><b>${esc(s.title)}</b>${advice(s)}<small>${esc(s.detail)}</small>${s.why && !s.can ? `<small class="setwhy">${esc(s.why)}</small>` : ""}${pick(s)}</div>
      <button class="sw" role="switch" aria-checked="${s.on}" aria-label="${esc(s.title)}" data-setsw="${esc(s.id)}" ${locked(s) ? "disabled" : ""}><i></i></button></div>`,
      )
      .join("")}</div>
    ${alertsSection()}
    ${redundancySection()}
    ${supportSection()}`;
}

/* Supporting BossMox (#40): one quiet line in Settings, never a pop-up. Same words as the README. */
function supportSection() {
  return `<h3 class="sthd">Supporting BossMox</h3><div class="stgroup"><div class="setrow"><div class="hctext"><b>Free and open source</b><small>If BossMox helps you, you can support Rocky's work on it through GitHub Sponsors. Sponsorships go to Rocky personally.</small></div><div class="actions"><a class="btn" href="https://github.com/sponsors/twogunrock" target="_blank" rel="noopener noreferrer">Sponsor on GitHub</a></div></div></div>`;
}

export async function loadSettings() {
  const run = S.loadRun;
  try {
    const [{ settings }, heartbeat, ha, tb, alerts, email] = await Promise.all([
      signal("api/recommended"),
      signal("api/heartbeat").catch(() => null),
      signal("api/ha").catch(() => null),
      signal("api/tiebreaker").catch(() => null),
      signal("api/alerts").catch(() => null),
      signal("api/email").catch(() => null),
    ]);
    if (run !== S.loadRun) return;
    S.recommended = settings;
    S.heartbeat = heartbeat;
    S.haList = ha?.guests ?? null;
    S.tieBreaker = tb;
    S.alerts = alerts;
    S.email = email;
    S.recommendedError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== S.loadRun) return;
    S.recommendedError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawSettings();
}

/** What flipping a switch (or changing its pick while on) will do, in words, before anything changes. */
export function askSetting(id, on, choice) {
  const s = S.recommended?.find((x) => x.id === id);
  if (!s) return;
  const after = async () => {
    S.setChoice = {};
    S.healthChecks = null;
    await loadSettings();
    if (wins.health) loadHealthCheck();
  };
  const save = (extra) => () => runAction(id === "boot" ? "boot-on" : "recommended-set", onlineNodes()[0], "Saving", extra, after);
  if (id === "boot") {
    const names = S.data?.vms.filter((v) => s.guests.includes(v.id)).map((v) => v.name) ?? [];
    return confirmAction(
      `Start ${names.length === 1 ? names[0] : `${names.length} guests`} at boot?`,
      `${names.join(", ")} will start by themselves whenever ${names.length === 1 ? "its node" : "their nodes"} start. Nothing changes while ${names.length === 1 ? "it's" : "they're"} running now.`,
      "Start at boot",
      save({ guests: s.guests.join(",") }),
    );
  }
  const words = {
    "move-network": on
      ? [
          `Move VMs and containers over ${choice}?`,
          `Proxmox's Migration setting changes to ${choice} for the whole cluster. Moves started after this, from BossMox or Proxmox, use that network, and BossMox moves up to 3 at a time. Moves already running finish where they are.`,
          `Use ${choice}`,
        ]
      : [
          "Move VMs and containers over the heartbeat's network again?",
          "Proxmox's Migration setting is cleared, so moves go back to the network the cluster heartbeat uses, and BossMox moves one at a time.",
          "Clear it",
        ],
    "move-limit": on
      ? [
          `Limit moves to ${choice} MB/s?`,
          `Every move in the cluster, from BossMox or Proxmox, runs at ${choice} MB/s or less. Bigger VMs and containers take longer to move.`,
          `Limit to ${choice} MB/s`,
        ]
      : ["Remove the move speed limit?", "Moves run as fast as their network allows.", "Remove the limit"],
    "ha-shutdown": on
      ? [
          "Have HA move its guests before a node shuts down?",
          "Proxmox's HA shutdown policy changes to Migrate for the whole cluster. When a node shuts down or restarts, the guests HA manages move to another node first, and come back after.",
          "Turn it on",
        ]
      : ["Go back to Proxmox's default shutdown policy?", "When a node restarts, the guests HA manages stop and wait for it to come back.", "Go back"],
  }[id];
  confirmAction(words[0], words[1], words[2], save({ id, on, choice }), !on && s.recommend === true);
}
