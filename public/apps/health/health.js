/* The Health check window. */
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";

import { closeRow, confirmAction, dialog } from "../../core/dialog.js";
import { onClick } from "../../core/events.js";
import { runAction } from "../../core/tasks.js";
import { cluster, generation, onRefresh, onlineNodes, refresh } from "../../core/live.js";
import { my } from "./state.js";
import { listen } from "../../core/bus.js";
import { isOpen, registerApp } from "../../core/windows.js";
import "./fixes.js";
import { overallBars } from "../../features/gauges.js";

/* Health check (ADR 0017): every check, the passes included, each problem with its fix. */
const HC_ORDER = { bad: 0, warn: 1, tip: 2, ok: 3, off: 4 };

const HC_WORDS = { bad: "Needs attention", warn: "Worth a look", tip: "Best practice", ok: "Looks good", off: "Turned off" };

/*
 * Best-practice items can be dismissed in this browser (ADR 0035). The key includes the detail, so one whose situation
 * changes shows again.
 */
const HC_DISMISSED = "bossmox-hc-dismissed";

const hcKey = (c) => `${c.id}:${c.detail}`;

export function hcDismissed() {
  try {
    const list = JSON.parse(localStorage.getItem(HC_DISMISSED) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function hcSaveDismissed(list) {
  try {
    localStorage.setItem(HC_DISMISSED, JSON.stringify(list));
  } catch {
    /* kept for this page only */
  }
}

function healthFix(f) {
  if (!f) return "";
  const b = (attrs) => `<button class="btn" ${attrs}>${esc(f.label)}</button>`;
  switch (f.kind) {
    case "channel":
      return b(`data-channel="${esc(f.channel)}" data-channelserver="${esc(f.node)}"`);
    case "updates":
      return b(`data-hcupdates="${esc(f.node)}"`);
    case "protect":
      return b(`data-protect="1"`);
    case "add-storage":
      return b(`data-hcadd="1"`);
    case "open-storage":
      return b(`data-hcstore="${esc(f.node ?? "")}"`);
    case "tasks":
      return b(`data-tasklog="${esc(f.node)}"`);
    case "boot-on":
      return b(`data-hcboot="${esc(f.vmids.join(","))}"`);
    case "open-vm":
      return b(`data-vm="${f.vmids[0]}"`);
    case "backups-elsewhere":
      return b(`data-backupselsewhere="off"`);
    case "bossmox-update":
      return b(`data-bmupdate="1"`);
    case "update-check":
      return b(`data-updatecheck="${cluster()?.update?.on === false ? "on" : "off"}"`);
    case "check-now":
      return b(`data-checknow="1"`);
    case "settings":
      return b(`data-open="settings"`);
    case "upgrade":
      return b(`data-upgrade="1"`);
    case "move-network":
      return b(`data-movefix="1"`);
    case "ha-policy":
      return b(`data-hapolicy="1"`);
    case "keep-address":
      return b(`data-keepaddr="1"`);
    case "leftover":
      return b(`data-leftover="1"`);
    case "ha-recover":
      return b(`data-harecover="${f.vmids[0]}" data-hanode="${esc(f.node)}"`);
    case "node-list":
      return b(`data-nodelist="${esc(f.node)}"`);
    case "node-list-drop":
      return b(`data-nodedrop="${esc(f.address)}"`);
    case "remove-finish":
      return b(`data-rmwatch="1"`);
    case "shutdown-watch":
      return b(`data-sdwatch="1"`);
    case "ha-arm":
      return b(`data-haarm="1"`);
    default:
      return "";
  }
}

export function drawHealthCheck() {
  const box = $("#hcbox");
  if (!box) return;
  const checks = my.healthChecks;
  if (!checks) {
    box.innerHTML = `<p class="empty">${esc(my.healthError || "Checking everything. This takes a few seconds.")}</p>`;
    return;
  }
  const bad = checks.filter((c) => c.status === "bad").length;
  const warn = checks.filter((c) => c.status === "warn").length;
  const head = bad ? `${bad === 1 ? "One thing needs" : `${bad} things need`} attention` : warn ? `${warn === 1 ? "One thing is" : `${warn} things are`} worth a look` : "Everything looks good";
  const gone = hcDismissed();
  const hidden = checks.filter((c) => c.status === "tip" && gone.includes(hcKey(c)));
  // A dismissed key that no longer matches anything is forgotten, so it shows if it ever comes back.
  const live = gone.filter((k) => checks.some((c) => hcKey(c) === k));
  if (live.length !== gone.length) hcSaveDismissed(live);
  const shown = checks.filter((c) => !hidden.includes(c));
  const groups = ["Nodes", "Backups", "Storage", "Guests", "BossMox"]
    .map((g) => [g, shown.filter((c) => c.group === g).sort((a, b) => HC_ORDER[a.status] - HC_ORDER[b.status])])
    .filter(([, l]) => l.length);
  box.innerHTML = `<div class="sttop"><div><h2 class="hchead">${esc(head)}</h2><p class="meta" style="margin:2px 0 0">${checks.length} checks, ${checks.filter((c) => c.status === "ok").length} passed${checks.some((c) => c.status === "off") ? `, ${checks.filter((c) => c.status === "off").length} turned off` : ""}.${hidden.length ? ` <button class="linkbtn" data-hcback="1">Bring back ${hidden.length} dismissed</button>` : ""}</p></div><div class="actions">${helpAppLink("health-check")}<button class="btn" data-hcagain="1">Check again</button></div></div>
    ${cluster()?.cluster ? overallBars(cluster().cluster, cluster().nodes.length) : ""}
    ${groups
      .map(
        ([g, list]) =>
          `<h3 class="sthd">${esc(g)}</h3><div class="stgroup hcgroup">${list
            .map(
              (c) => `<div class="hcrow ${c.status}"><span class="dot ${c.status === "ok" ? "running" : c.status === "off" ? "" : c.status === "tip" ? "tip" : "warn"}" aria-hidden="true"></span>
      <div class="hctext"><b>${esc(c.title)}</b><span class="sr">${HC_WORDS[c.status]}.</span>${c.detail ? `<small>${esc(c.detail)}</small>` : ""}</div><div class="actions">${c.status === "ok" && c.fix?.kind !== "check-now" ? "" : healthFix(c.fix)}${c.id === "scheduled" && c.status === "warn" ? `<button class="btn" data-backupselsewhere="on">We back up another way</button>` : ""}${c.id === "bossmox-version" && (c.status === "ok" || c.fix?.kind === "bossmox-update") ? `<button class="btn" data-updatecheck="off">Stop checking</button>` : ""}${c.status === "tip" ? `<button class="look-x" data-hcx="${esc(hcKey(c))}" aria-label="Dismiss ${esc(c.title)}" title="Dismiss">&times;</button>` : ""}</div></div>`,
            )
            .join("")}</div>`,
      )
      .join("")}`;
}

export async function loadHealthCheck() {
  const run = generation();
  try {
    const { checks } = await signal(`api/health${my.healthAgain ? "?again=1" : ""}`);
    my.healthAgain = false;
    if (run !== generation()) return;
    my.healthChecks = checks;
    my.healthError = "";
  } catch (err) {
    if (err.message === "signed out" || run !== generation()) return;
    my.healthError = err.message || "BossMox lost contact with Proxmox.";
  }
  drawHealthCheck();
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("checknow", (d, t) => {
  if (d.checknow) {
    t.disabled = true;
    return (async () => {
      const res = await post("api/action/update-check-now", { server: onlineNodes()[0] });
      if (!res.ok) throw new Error((await res.json()).error);
      await refresh();
      my.healthAgain = true;
      if (isOpen("health")) await loadHealthCheck();
      const avail = cluster()?.update?.available;
      if (avail)
        return dialog(
          `<h3>BossMox ${esc(avail.version)} is available</h3><p>Updating keeps your settings and doesn't touch your guests.</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn primary" data-bmupdate="1">How to update</button></div>`,
        );
      if (isOpen("health")) return;
      dialog(`<h3>BossMox is up to date</h3>${closeRow}`);
    })().catch((err) => dialog(`<h3>BossMox couldn't check</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`));
  }
});
onClick("hapolicy", (d, _t) => {
  if (d.hapolicy) {
    return confirmAction(
      "Have HA move its guests before a node restarts?",
      "Proxmox's HA shutdown policy changes to Migrate for the whole cluster. When a node shuts down or restarts, from Proxmox or by hand, the guests HA manages move to another node first, and come back after. A guest that can't move holds up the shutdown. HA also keeps a restarted node in maintenance for a few seconds after it's back, so BossMox's update and restart runs wait for HA to let it go before bringing guests home.",
      "Turn it on",
      () =>
        runAction("recommended-set", onlineNodes()[0], "Saving", { id: "ha-shutdown", on: true, choice: "" }, async () => {
          my.healthChecks = null;
          my.healthAgain = true;
          await loadHealthCheck();
        }),
    );
  }
});
onClick("hcx", (d) => {
  if (d.hcx) {
    hcSaveDismissed([...hcDismissed(), d.hcx]);
    return drawHealthCheck();
  }
});
onClick("hcback", (d) => {
  if (d.hcback) {
    hcSaveDismissed([]);
    return drawHealthCheck();
  }
});
onClick("hcagain", (d) => {
  if (d.hcagain) {
    my.healthChecks = null;
    my.healthAgain = true;
    drawHealthCheck();
    return loadHealthCheck();
  }
});
onClick("hcboot", (d) => {
  if (d.hcboot) {
    const ids = d.hcboot.split(",").map(Number);
    const names = ids.map((id) => cluster()?.vms.find((v) => v.id === id)?.name).filter(Boolean);
    return confirmAction(
      `Start ${names.length === 1 ? names[0] : `${names.length} guests`} at boot?`,
      `${names.join(", ")} will start by themselves whenever ${names.length === 1 ? "its node" : "their nodes"} start, after a power cut or an update restart. Nothing changes while ${names.length === 1 ? "it's" : "they're"} running now.`,
      "Start at boot",
      () =>
        runAction("boot-on", onlineNodes()[0], "Saving", { guests: ids.join(",") }, async () => {
          await refresh();
          await loadHealthCheck();
        }),
    );
  }
});

/* The window (ADR 0046). */
registerApp("health", {
  title: "Health check",
  color: "#178A5F",
  w: 760,
  h: 640,
  glyph: '<path d="M16 27s-10-6-10-13a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 7-10 13-10 13z"/><path d="M9 16h4l2-4 3 7 2-3h3"/>',
  view: () => `<div id="hcbox" class="bkbox"></div>`,
  opened: () => {
    drawHealthCheck();
    loadHealthCheck();
  },
});
// The window's gauges follow the live numbers; the rest of it changes only on Check again.
onRefresh(() => {
  const gauges = $("#hcbox .overall");
  const c = cluster();
  if (gauges && c?.cluster) gauges.outerHTML = overallBars(c.cluster, c.nodes.length);
});
/**
 * Something elsewhere changed what the check finds: drop the last result (drop), read past the server's cache next
 * time (again), draw the window again (draw), and load it now (load).
 */
listen("health-changed", async ({ drop = false, again = false, draw = false, load = false } = {}) => {
  if (drop) my.healthChecks = null;
  if (again) my.healthAgain = true;
  if (draw) drawHealthCheck();
  if (load) await loadHealthCheck();
});
