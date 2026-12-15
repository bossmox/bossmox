/* The Settings window. */
import { objectSection } from "../../features/object-list.js";
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { speedField, speedValid } from "../../features/speed-field.js";
import { signal } from "../../core/api.js";
import { confirmAction } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { cluster, generation, onlineNodes, refresh } from "../../core/live.js";
import { alertsSection } from "./alerts.js";
import { redundancySection } from "./cluster.js";
import { NEXT, onChange, onClick } from "../../core/events.js";
import { my } from "./state.js";
import { emit, listen } from "../../core/bus.js";
import { isOpen, registerApp } from "../../core/windows.js";

/*
 * Settings (ADR 0029). Recommended settings are Proxmox's own cluster options, read fresh each time, each a switch
 * with what it does and why. A flip asks first and names the change.
 */
export function drawSettings() {
  const box = $("#setbox");
  if (!box) return;
  const list = my.recommended;
  if (!list) {
    box.innerHTML = `<p class="empty">${esc(my.recommendedError || "Reading the cluster's settings.")}</p>`;
    return;
  }
  const leaning = list.filter((s) => s.recommend !== null);
  const matching = leaning.filter((s) => s.on === s.recommend).length;
  const advice = (s) => (s.recommend === null ? "" : s.on === s.recommend ? `<span class="rec ok">As recommended</span>` : `<span class="rec">Recommended ${s.recommend ? "on" : "off"}</span>`);
  const pick = (s) =>
    // The move speed limit takes any speed, typed or picked (0.3.5 C).
    s.id === "move-limit"
      ? speedField(
          my.setChoice[s.id] ?? s.choice,
          s.choices.map((c) => c.value),
          { input: `class="setspeed" data-setpick="${esc(s.id)}"`, preset: "setspeed", label: `${s.title}, in MB/s`, disabled: !s.can, current: s.on ? s.choice : undefined },
        )
      : s.choices?.length > 1 || (s.choices?.length && !s.on)
        ? `<select class="setpick" data-setpick="${esc(s.id)}" aria-label="${esc(s.title)}: choice" ${s.can ? "" : "disabled"}>${s.choices.map((c) => `<option value="${esc(c.value)}" ${c.value === (my.setChoice[s.id] ?? s.choice) ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select>`
        : "";
  const locked = (s) => !s.can || (s.onlyOn && s.on);
  box.innerHTML = `<div class="sttop"><div><h2 class="hchead">Recommended settings</h2><p class="meta" style="margin:2px 0 0">${matching} of ${leaning.length} set the way BossMox recommends. These are Proxmox's own settings, so they apply however you manage the cluster.</p></div><div class="actions">${helpAppLink("settings")}<button class="btn" data-setagain="1">Read again</button></div></div>
    <div class="stgroup">${list
      .map(
        (s) => `<div class="setrow">
      <div class="hctext"><b>${esc(s.title)}</b>${advice(s)}<small>${esc(s.detail)}</small>${s.why && !s.can ? `<small class="setwhy">${esc(s.why)}</small>` : ""}${pick(s)}</div>
      <button class="sw" role="switch" aria-checked="${s.on}" aria-label="${esc(s.title)}" data-setsw="${esc(s.id)}" ${locked(s) ? "disabled" : ""}><i></i></button></div>`,
      )
      .join("")}</div>
    ${alertsSection()}
    ${redundancySection()}
    ${objectSection("usb-mapping", "USB devices for VMs", "Name a USB device once, with where it's plugged in on each node. Then add it to a VM from the VM's Hardware tab, and the VM can still move between those nodes.")}
    ${objectSection("pci-mapping", "PCI devices for VMs", "The same for graphics cards and other PCI devices. The node needs IOMMU turned on in its firmware and boot settings.")}
    ${objectSection("dir-mapping", "Shared folders for VMs", "Name a folder on the nodes once. Then share it with a VM from the VM's Hardware tab; the system inside mounts it with virtiofs.", "vm-hardware")}
    ${objectSection("cpu-model", "Processor types of your own", "A processor type with the flags you choose, made once and picked by any VM in Processor type: one named fleet shows as custom-fleet. Useful to give every VM the same processor across nodes of different ages.", "vm-hardware")}
    ${supportSection()}`;
}

/* Supporting BossMox (#40): one quiet line in Settings, never a pop-up. Same words as the README. */
function supportSection() {
  return `<h3 class="sthd">Supporting BossMox</h3><div class="stgroup"><div class="setrow"><div class="hctext"><b>Free and open source</b><small>If BossMox helps you, you can support Rocky's work on it through GitHub Sponsors. Sponsorships go to Rocky personally.</small></div><div class="actions"><a class="btn" href="https://github.com/sponsors/twogunrock" target="_blank" rel="noopener noreferrer">Sponsor on GitHub</a></div></div></div>`;
}

export async function loadSettings() {
  const run = generation();
  try {
    const [{ settings }, heartbeat, ha, tb, alerts, email] = await Promise.all([
      signal("api/recommended"),
      signal("api/heartbeat").catch(() => null),
      signal("api/ha").catch(() => null),
      signal("api/tiebreaker").catch(() => null),
      signal("api/alerts").catch(() => null),
      signal("api/email").catch(() => null),
    ]);
    if (run !== generation()) return;
    my.recommended = settings;
    my.heartbeat = heartbeat;
    my.haList = ha?.guests ?? null;
    my.tieBreaker = tb;
    my.alerts = alerts;
    my.email = email;
    my.recommendedError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== generation()) return;
    my.recommendedError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawSettings();
}

/** What flipping a switch (or changing its pick while on) will do, in words, before anything changes. */
export function askSetting(id, on, choice) {
  const s = my.recommended?.find((x) => x.id === id);
  if (!s) return;
  const after = async () => {
    my.setChoice = {};
    emit("health-changed", { drop: true });
    await loadSettings();
    if (isOpen("health")) emit("health-changed", { load: true });
  };
  const save = (extra) => () => runAction(id === "boot" ? "boot-on" : "recommended-set", onlineNodes()[0], "Saving", extra, after);
  if (id === "boot") {
    const names =
      cluster()
        ?.vms.filter((v) => s.guests.includes(v.id))
        .map((v) => v.name) ?? [];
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

/* Buttons and fields this module answers (ADR 0046). */
onClick("updatecheck", (d, _t) => {
  if (d.updatecheck) {
    const on = d.updatecheck === "on";
    const after = async () => {
      await refresh();
      if (isOpen("health")) await emit("health-changed", { again: true, load: true });
    };
    return on
      ? confirmAction(
          "Check for BossMox updates?",
          "Every 6 hours BossMox asks GitHub whether a newer version is out, and tells you if there is. It never installs anything by itself. GitHub sees this BossMox's internet address when it asks.",
          "Check for updates",
          () => runAction("preferences-set", onlineNodes()[0], "Saving", { updateCheck: true }, after),
        )
      : confirmAction(
          "Stop checking for updates?",
          "BossMox will stop asking GitHub for new versions, for everyone who uses it, so it won't tell you when one is out. You can turn the check back on in the health check.",
          "Stop checking",
          () => runAction("preferences-set", onlineNodes()[0], "Saving", { updateCheck: false }, after),
        );
  }
});
onClick("backupselsewhere", (d, _t) => {
  if (d.backupselsewhere) {
    const on = d.backupselsewhere === "on";
    const after = async () => {
      await refresh();
      if (isOpen("backups")) await emit("backups-changed");
      if (isOpen("health")) await emit("health-changed", { again: true, load: true });
    };
    return on
      ? confirmAction(
          "Stop warning about backup schedules?",
          "Use this if your guests are backed up by something Proxmox doesn't know about, such as Veeam, a script or another backup server. BossMox stops warning about guests without a Proxmox backup schedule, for everyone who uses it, in every browser. Failed Proxmox backups are still reported, and you can turn the warnings back on any time.",
          "Stop the warnings",
          () => runAction("preferences-set", onlineNodes()[0], "Saving", { backupsElsewhere: true }, after),
        )
      : confirmAction("Check backup schedules again?", "BossMox will warn again about any guest that isn't on a Proxmox backup schedule, for everyone who uses it.", "Check schedules again", () =>
          runAction("preferences-set", onlineNodes()[0], "Saving", { backupsElsewhere: false }, after),
        );
  }
});
onClick("setsw", (d) => {
  if (d.setsw) {
    const s = my.recommended?.find((x) => x.id === d.setsw);
    if (!s) return;
    const choice = my.setChoice[s.id] ?? s.choice ?? "";
    // Turning the limit on with a speed the server won't take: the box already says why.
    if (s.id === "move-limit" && !s.on && !speedValid(choice)) return $(".setspeed")?.focus();
    return askSetting(s.id, !s.on, choice);
  }
});
onClick("setspeed", (d) => {
  // On: the pick is asked about at once, and kept nowhere, so a Cancel leaves the box on what's set (0.3.5 review).
  if (my.recommended?.find((x) => x.id === "move-limit")?.on) {
    delete my.setChoice["move-limit"];
    drawSettings();
    return askSetting("move-limit", true, d.setspeed);
  }
  my.setChoice["move-limit"] = d.setspeed;
  drawSettings();
});
onClick("setagain", (d) => {
  if (d.setagain) {
    my.recommended = null;
    drawSettings();
    return loadSettings();
  }
});
onChange((e) => {
  if (e.target.dataset?.setpick) {
    const id = e.target.dataset.setpick;
    const on = my.recommended?.find((x) => x.id === id)?.on;
    // A speed the server won't take stays in the box, so it can say why.
    if (id === "move-limit" && !speedValid(e.target.value)) {
      my.setChoice[id] = e.target.value;
      return drawSettings();
    }
    // Already on: a new pick is a change of its own, so it asks, and is kept nowhere: a Cancel leaves what's set (0.3.5
    // review). Off: it's what the switch will use.
    if (on) {
      delete my.setChoice[id];
      // The box goes back to what's set under the question, so a Cancel leaves it showing that (0.3.5 review round 2).
      drawSettings();
      return askSetting(id, true, e.target.value);
    }
    my.setChoice[id] = e.target.value;
    if (id === "move-limit") drawSettings();
    return;
  }
  return NEXT;
});

/* The window (ADR 0046). */
registerApp("settings", {
  title: "Settings",
  color: "#56636E",
  w: 720,
  h: 620,
  glyph: '<path d="M5 9h4M15 9h12M5 16h12M23 16h4M5 23h2M13 23h14"/><circle cx="12" cy="9" r="3"/><circle cx="20" cy="16" r="3"/><circle cx="10" cy="23" r="3"/>',
  view: () => `<div id="setbox" class="bkbox"></div>`,
  opened: () => {
    my.recommended = null;
    drawSettings();
    loadSettings();
  },
});
listen("settings-changed", () => {
  if (isOpen("settings")) drawSettings();
});
