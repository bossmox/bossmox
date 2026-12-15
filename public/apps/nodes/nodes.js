/* The Nodes window. */
import { $, esc } from "../../core/dom.js";
import { updateGroups } from "../../features/update-list.js";
import { when } from "../../core/format.js";
import { post, signal } from "../../core/api.js";
import { closeDialog, closeRow, confirmAction, dialog } from "../../core/dialog.js";
import { followTask, runAction } from "../../core/tasks.js";
import { showLogin } from "../../core/session.js";
import { cluster, generation, onRefresh, onlineNodes, refresh } from "../../core/live.js";
import { awayWords, downLine, knownMoves, leftOffLine, loadMoves, movedGuests } from "../../features/runs.js";
import { runCard } from "../../features/run-view.js";
import { loadUsage, usagePane } from "../../features/usage.js";
import { onClick } from "../../core/events.js";
import { isOpen, openWin, registerApp, show } from "../../core/windows.js";
import { onAhead } from "../../core/ahead.js";
import { listen, onSignOut } from "../../core/bus.js";
import { askSeveral, SEVERAL_WORDS } from "../../features/several.js";

/** What this module remembers while the page is open. */
const my = { detail: null, detailError: "", details: {}, server: null, serverTab: "overview" };

/* Servers and Storage */
export function monView() {
  return `<div class="vms"><aside><div id="srvlist"></div></aside><div id="srvdetail"></div></div>`;
}

export async function loadServer(name = my.server) {
  if (!name) return;
  const run = generation();
  try {
    const [body] = await Promise.all([signal(`api/server?name=${encodeURIComponent(name)}`), loadMoves()]);
    if (run !== generation()) return;
    my.details[name] = body;
    if (name !== my.server) return;
    const changed = JSON.stringify(body) !== JSON.stringify(my.detail);
    my.detail = body;
    my.detailError = "";
    if (changed) renderServerDetail();
  } catch (err) {
    if (run !== generation() || name !== my.server) return;
    my.detailError = err.message || "BossMox couldn't get this node's details.";
    if (!my.detail) renderServerDetail();
  }
}

export function pickServer(name) {
  if (name !== my.server) {
    my.server = name;
    my.detail = my.details[name] ?? null;
    my.detailError = "";
  }
  my.serverTab = "overview";
  renderServers();
  renderServerDetail();
  loadServer();
}

/**
 * The free channel on every node that needs it (ADR 0044). Each node is asked for the same advice its own page shows,
 * so a node with a subscription, or already on the free channel, is never offered; then one switch after another.
 */
export async function freeChannelEverywhere() {
  dialog(`<h3>Checking every node's update channel</h3><p>This only reads.</p>`);
  let need;
  let unread = [];
  try {
    // A node that can't be read is named, never quietly left out (rule R10).
    const all = await Promise.all(
      onlineNodes().map((n) =>
        signal(`api/server?name=${encodeURIComponent(n)}`).then(
          (d) => ({ n, offer: d.channel?.offer ?? null }),
          (err) => {
            if (err.message === "signed out") throw err;
            return { n, offer: null, unread: true };
          },
        ),
      ),
    );
    need = all.filter((x) => x.offer === "free").map((x) => x.n);
    unread = [...all.filter((x) => x.unread).map((x) => x.n), ...(cluster()?.nodes ?? []).filter((x) => !x.online).map((x) => x.name)];
  } catch (err) {
    if (err.message === "signed out") return closeDialog();
    return dialog(`<h3>Couldn't read every node</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  if (!need.length) return dialog(`<h3>Nothing to switch</h3><p>No node needs the free channel.</p>${closeRow}`);
  confirmAction(
    `Use the free channel on ${need.length === 1 ? need[0] : `${need.length} nodes`}?`,
    `${need.join(", ")}. Proxmox's free channel gets the same software as the paid one, sooner and with less testing. On each, BossMox turns the paid sources off without deleting them, then checks for updates. Nodes with a subscription aren't listed.`,
    "Use the free channel",
    () => switchChannels(need, unread),
  );
}

async function switchChannels(nodes, unread = []) {
  const done = [];
  const checkFailed = [];
  for (const n of nodes) {
    dialog(`<h3>Switching ${esc(n)} to the free channel</h3><p>${done.length} of ${nodes.length} done.</p>`);
    try {
      const res = await post("api/action/update-channel", { server: n, channel: "free" });
      if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      const check = body.task ? await followTask(n, body.task) : null;
      done.push(n);
      if (check && check.result === "failed") checkFailed.push(n);
    } catch (err) {
      return dialog(
        `<h3>${esc(n)} wasn't switched</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><p>${done.length ? `Switched: ${esc(done.join(", "))}.` : "Nothing was switched."} The rest weren't touched.</p>${closeRow}`,
      );
    }
  }
  await refresh();
  if (my.server) loadServer();
  dialog(
    `<h3>On the free channel</h3><p>${esc(done.join(", "))}.</p>${checkFailed.length ? `<p class="loginerr">The check for updates after switching failed on ${esc(checkFailed.join(", "))}. Open that node's Updates tab to see why.</p>` : ""}${unread.length ? `<p class="meta">Not checked, BossMox couldn't read ${esc(unread.join(", "))}.</p>` : ""}${closeRow}`,
  );
}

export function renderServers() {
  const list = $("#srvlist");
  if (!list) return;
  if (!cluster()) {
    list.innerHTML = `<p class="empty">Waiting for Proxmox.</p>`;
    return;
  }
  if (!my.server && cluster().nodes[0]) {
    pickServer(cluster().nodes[0].name);
    return;
  }
  // A one-node install gets the same guided update (ADR 0044); it used to find it only through the header's notice.
  const rolling = `<button class="btn rollbtn" data-rolling="1">${cluster().nodes.length > 1 ? "Update all nodes" : `Update ${esc(cluster().nodes[0]?.name ?? "")}`}</button>`;
  const rows = cluster()
    .nodes.map(
      (n) => `<button class="row ${n.name === my.server ? "on" : ""}" data-server="${esc(n.name)}">
    <span class="dot ${n.online ? "running" : "warn"}"></span><b>${esc(n.name)}</b><small>${n.online ? `${n.cpuPct}% busy, ${n.memPct}% memory` : "Offline"}</small></button>`,
    )
    .join("");
  // Add a node (ADR 0047): root@pam only, and a cluster only; the server checks both and says why.
  const add = `<button class="btn rollbtn" data-addnode="1">Add a node</button>`;
  // Shut down everything (ADR 0050): root@pam only; the server checks and says why. It also opens Start them again.
  const off = `<button class="btn rollbtn" data-shutall="1">Shut down everything</button>`;
  list.innerHTML = rows + rolling + add + off;
  if (my.serverTab === "overview") renderServerDetail();
}

export const CHANNEL_WORDS = { free: "Use the free channel", enterprise: "Use the enterprise channel" };

const channelButton = (d) =>
  d.channel?.offer
    ? `<button class="btn" data-channel="${d.channel.offer}" data-channelserver="${esc(d.name)}">${CHANNEL_WORDS[d.channel.offer]}</button>${
        // Every option (ADR 0044): the same switch for every node that needs it, not one confirm per node.
        d.channel.offer === "free" && (cluster()?.nodes?.length ?? 0) > 1 ? `<button class="btn" data-channelall="free">On every node</button>` : ""
      }`
    : "";

const noAccess = (what, perm) => `<p class="empty">Your Proxmox account can't see ${what}. It needs ${perm} on this node.</p>`;

const SERVER_TAB = {
  overview: (d, node) => {
    const on = cluster()?.vms.filter((v) => v.node === d.name) ?? [];
    const a = d.summary;
    return `
    ${(() => {
      const m = movedGuests(d.name);
      return m
        ? `<div class="advice"><div><b>${m.guests.length} moved off this node${m.at ? `, ${esc(new Date(m.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}` : ""}</b>${esc(awayWords(m))}</div><button class="btn" data-moveback="${esc(d.name)}">Move everything back</button></div>`
        : "";
    })()}
    ${runCard(d.name)}
    ${d.channel && !d.channel.ok ? `<div class="advice"><div><b>${esc(d.channel.headline)}</b>${esc(d.channel.note)}</div>${channelButton(d)}</div>` : ""}
    ${d.updates?.total ? `<div class="advice"><div><b>${d.updates.total} ${d.updates.total === 1 ? "update is" : "updates are"} waiting</b>${d.updates.rebootNeeded ? "This includes a new kernel, so the node will need a restart." : "No restart should be needed."}</div><button class="btn" data-servertab="updates">See updates</button></div>` : ""}
    ${
      a
        ? `<div class="facts">
      <div class="fact"><label>Processor</label><b>${node?.cpuPct ?? 0}% busy</b><div class="meter"><i style="width:${Math.min(node?.cpuPct ?? 0, 100)}%"></i></div></div>
      <div class="fact"><label>Memory</label><b>${a.memUsedGb} of ${a.memTotalGb} GB</b><div class="meter"><i style="width:${a.memTotalGb ? (a.memUsedGb / a.memTotalGb) * 100 : 0}%"></i></div></div>
      <div class="fact"><label>System disk</label><b>${a.diskUsedGb} of ${a.diskTotalGb} GB</b><div class="meter"><i style="width:${a.diskTotalGb ? (a.diskUsedGb / a.diskTotalGb) * 100 : 0}%"></i></div></div>
    </div>
    <dl class="plain">
      <dt>Proxmox version</dt><dd>${esc(a.proxmoxVersion)}</dd>
      <dt>Kernel</dt><dd>${esc(a.kernel)}</dd>
      <dt>Running for</dt><dd>${esc(a.uptime)}</dd>
      <dt>Processor</dt><dd>${esc(a.processor)}, ${a.cpus} threads</dd>
      ${d.channel ? `<dt>Update channel</dt><dd>${esc(d.channel.name)}</dd>` : ""}
    </dl>
    ${usagePane(`node:${d.name}`)}`
        : noAccess("this node's status", "Sys.Audit")
    }
    <article class="server" style="margin-top:20px"><header><span>Running here</span><small>${on.filter((v) => v.running).length} of ${on.length}</small></header>
      <div class="bays">${on.map((v) => `<button class="bay ${v.running ? "" : "stopped"} ${v.issues.length ? "warn" : ""}" data-vm="${v.id}"><i></i>${esc(v.name)}</button>`).join("")}<span class="spare"></span></div></article>`;
  },
  updates: (d) => {
    if (!d.updates) return noAccess("waiting updates", "Sys.Modify");
    return `
    <div class="head"><div>${d.channel ? `<p class="meta" style="margin-top:0">Update channel: ${esc(d.channel.name)}. ${esc(d.channel.note)}</p>` : ""}</div>
      <div class="actions">${channelButton(d)}<button class="btn" data-check="${esc(d.name)}">Check for updates</button>${d.updates.total ? `<button class="btn primary" data-install="${esc(d.name)}">Install updates</button>` : ""}</div></div>
    ${
      d.updates.total
        ? `<p style="margin-top:10px"><b>${d.updates.total} waiting.</b> ${d.updates.rebootNeeded ? "The new kernel means a restart afterward." : "No restart should be needed."}</p>
      ${updateGroups(d.updates)}
      <p class="meta">This list is from the node's last check for updates.</p>`
        : `<p class="empty">This node is up to date as of its last check for updates.</p>`
    }`;
  },
  services: (d) => {
    if (!d.services) return noAccess("services", "Sys.Audit");
    const off = d.services.filter((v) => v.enabled && !v.running);
    return `${off.length ? `<div class="advice"><div><b>${off.length} ${off.length === 1 ? "service should be running but isn't" : "services should be running but aren't"}</b>${off.map((v) => esc(v.name)).join(", ")}</div></div>` : ""}
    ${d.services.map((v) => `<div class="snap"><div>${esc(v.name)}</div><span class="state"><span class="dot ${v.running ? "running" : v.enabled ? "warn" : ""}"></span>${v.running ? "Running" : v.enabled ? "Stopped" : "Off"}</span></div>`).join("")}`;
  },
  activity: (d) => {
    if (!d.tasks) return noAccess("recent activity", "Sys.Audit");
    if (!d.tasks.length) return `<p class="empty">No recent activity on this node.</p>`;
    const words = { running: "Running", ok: "Finished", warning: "Finished with warnings", failed: "Failed" };
    const dots = { running: "busy", ok: "running", warning: "warn", failed: "warn" };
    return `<p class="seeall" style="margin:0 0 8px"><button class="linkbtn" data-tasklog="${esc(my.server)}">See all tasks on this node</button></p>${d.tasks.map((t) => `<button class="snap tasksnap" data-taskview="${esc(t.upid)}" data-tasknode="${esc(my.server)}"><div>${esc(t.what)}${t.target ? ` on ${esc(t.target)}` : ""}<small>${esc(when(t.startedAt))}, by ${esc(t.who)}</small></div><span class="state"><span class="dot ${dots[t.result]}"></span>${words[t.result]}</span></button>`).join("")}`;
  },
};

export function renderServerDetail() {
  const box = $("#srvdetail");
  if (!box) return;
  if (!my.server) {
    box.innerHTML = `<p class="empty">Pick a node to see its details.</p>`;
    return;
  }
  const node = cluster()?.nodes.find((n) => n.name === my.server);
  const d = my.detail;
  const body = d ? SERVER_TAB[my.serverTab](d, node) : my.detailError ? `<p class="empty">${esc(my.detailError)}</p>` : `<p class="empty">Loading this node's details.</p>`;
  const top = box.scrollTop;
  box.innerHTML = `
    <div class="head"><div><h2>${esc(my.server)}</h2>
      <div class="state"><span class="dot ${node?.online ? "running" : "warn"}"></span>${node?.online ? "Online" : "Offline"}${d?.summary ? `, running for ${esc(d.summary.uptime)}` : ""}</div></div>
      <div class="actions"><button class="btn" data-nodeconsole="${esc(my.server)}" ${node?.online ? "" : "disabled"}>Console</button><button class="btn" data-emptynode="${esc(my.server)}" ${node?.online ? "" : "disabled"}>Empty this node</button><button class="btn" data-nodeguests="${esc(my.server)}" ${node?.online ? "" : "disabled"}>All its guests</button><button class="btn danger" data-restartserver="${esc(my.server)}">Restart</button><button class="btn danger" data-shutdownserver="${esc(my.server)}" ${node?.online ? "" : "disabled"}>Shut down</button>${knownMoves()?.down?.[my.server]?.why === "maintenance" ? `<button class="btn" data-maint="off:${esc(my.server)}">End maintenance</button>` : `<button class="btn" data-maint="on:${esc(my.server)}" ${node?.online ? "" : "disabled"}>Maintenance</button>`}${node && !node.online ? `<button class="btn danger" data-rmnode="${esc(my.server)}">Remove from the cluster</button>` : ""}</div></div>
    ${downLine(my.server)}${leftOffLine(my.server)}
    <div class="tabs" role="tablist">${[
      ["overview", "Overview"],
      ["updates", d?.updates?.total ? `Updates (${d.updates.total})` : "Updates"],
      ["services", "Services"],
      ["activity", "Activity"],
    ]
      .map(([k, l]) => `<button role="tab" aria-selected="${my.serverTab === k}" class="${my.serverTab === k ? "on" : ""}" data-servertab="${k}">${l}</button>`)
      .join("")}</div>
    <div class="tabpane">${body}</div>`;
  box.scrollTop = top;
  if (my.serverTab === "overview") loadUsage();
}

/* Buttons and fields this module answers (ADR 0046). */
/* All of one node's guests at once (ADR 0055), in their start order. */
onClick("nodeguests", (d) => {
  const guests = (cluster()?.vms ?? []).filter((v) => v.node === d.nodeguests && !v.template);
  if (!guests.length) return dialog(`<h3>No guests on ${esc(d.nodeguests)}</h3><p>There's nothing on this node to start or stop.</p>${closeRow}`);
  dialog(`<h3>${guests.length === 1 ? "The 1 guest" : `All ${guests.length} guests`} on ${esc(d.nodeguests)}</h3><p>Pick what to do with every one of them. They go in their start order, and each is listed as it's done.</p>
    <div class="pickacts">${Object.entries(SEVERAL_WORDS)
      .map(([k, w]) => `<button class="btn" data-nodeguestsdo="${k}:${esc(d.nodeguests)}">${w.verb} all</button>`)
      .join("")}</div>${closeRow}`);
});
onClick("nodeguestsdo", (d) => {
  const at = d.nodeguestsdo.indexOf(":");
  const what = d.nodeguestsdo.slice(0, at);
  const node = d.nodeguestsdo.slice(at + 1);
  askSeveral(
    what,
    (cluster()?.vms ?? []).filter((v) => v.node === node && !v.template),
    node,
  );
});
onClick("server", (d) => {
  if (d.server) {
    openWin("monitor");
    return pickServer(d.server);
  }
});
onClick("hcupdates", (d) => {
  if (d.hcupdates) {
    openWin("monitor");
    pickServer(d.hcupdates);
    my.serverTab = "updates";
    return renderServerDetail();
  }
});
onClick("channel", (d) => {
  if (d.channel && d.channelserver) {
    const server = d.channelserver;
    const free = d.channel === "free";
    const line = free
      ? "Proxmox's free channel gets the same software as the paid one, sooner and with less testing. Proxmox suggests it for testing and non-production use, and a subscription for production. BossMox turns the paid sources off, without deleting them, and then checks for updates."
      : "This node has an active subscription, so it can use Proxmox's tested enterprise channel. BossMox turns the free sources off, without deleting them, and then checks for updates.";
    return confirmAction(`${CHANNEL_WORDS[d.channel]} on ${server}?`, line, CHANNEL_WORDS[d.channel], () =>
      runAction("update-channel", server, `Switching ${server} to the ${d.channel} channel`, { channel: d.channel }),
    );
  }
});
onClick("channelall", (d) => {
  if (d.channelall === "free") return freeChannelEverywhere();
});
onClick("check", (d, _t) => {
  if (d.check) {
    const server = d.check;
    return confirmAction(`Check ${server} for updates?`, "This only looks for new updates. It doesn't install anything.", `Check ${server}`, () =>
      runAction("check-updates", server, `Checking ${server} for updates`),
    );
  }
});
onClick("updaterwin", (d, _t) => {
  if (d.updaterwin) {
    const server = d.updaterwin;
    return confirmAction(
      `Open Proxmox's updater on ${server}?`,
      "It opens the node's own console, where you log in at its prompt and install by hand. It installs only: it doesn't move any guests off the node, and it doesn't restart it. Anything that needs a restart waits until you restart the node yourself.",
      `Open the updater for ${server}`,
      () => show("terminal", server),
    );
  }
});
onClick("servertab", (d) => {
  if (d.servertab) {
    my.serverTab = d.servertab;
    return renderServerDetail();
  }
});

/* The window (ADR 0046). */
registerApp("monitor", {
  title: "Nodes",
  color: "#7A5AC8",
  w: 900,
  h: 620,
  glyph: '<path d="M4 17h6l3-9 5 16 3-7h7"/>',
  ahead: true,
  view: monView,
  opened: renderServers,
});
onRefresh(renderServers);
onAhead(10, async ({ first, current }) => {
  if (!first && !isOpen("monitor")) return;
  for (const n of cluster().nodes.filter((x) => x.online)) {
    if (!current()) return;
    await loadServer(n.name);
  }
});
// A task, a terminal or a run may have changed the node on show.
listen("node-changed", () => loadServer());
listen("moves-changed", renderServerDetail);
listen("usage-range", () => {
  if (isOpen("monitor")) renderServerDetail();
});
onSignOut(() => {
  my.server = null;
  my.detail = null;
  my.detailError = "";
  my.details = {};
});
