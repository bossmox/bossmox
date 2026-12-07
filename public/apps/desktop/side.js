/* The desktop's side panel: health summary and recent tasks. */
import { $, esc } from "../../core/dom.js";
import { ago, count, when } from "../../core/format.js";
import { S } from "../../core/state.js";
import { runLine } from "../../features/run-view.js";
import { noticeKey, proxmoxIssues, readNotices, saveNotices } from "../../features/notices.js";
import { diskIssues } from "../storage/pools.js";

export function overallBars(c, nodeCount) {
  // Whole numbers from 10 GB up, so the amount fits on one line under a gauge.
  const size = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} TB` : n >= 10 ? `${Math.round(n)} GB` : `${Math.round(n * 10) / 10} GB`);
  // A half-circle gauge each. The arc turns the look's warning colour from 80% and its alert colour from 95%.
  const gauge = (label, value, pct) => {
    const p = Math.max(0, Math.min(Math.round(pct), 100));
    const level = p >= 95 ? "bad" : p >= 80 ? "warn" : "";
    return `<div class="gauge ${level}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="${label}, ${p}%, ${value}">
      <svg viewBox="0 0 100 56" aria-hidden="true"><path class="track" d="M8 50 A42 42 0 0 1 92 50" pathLength="100"/><path class="fill" d="M8 50 A42 42 0 0 1 92 50" pathLength="100" stroke-dasharray="${p} 100"/></svg>
      <b>${p}%</b><span>${label}</span><small>${value}</small></div>`;
  };
  return `<div class="overall" aria-label="${nodeCount === 1 ? "This node" : "Whole cluster"}">
    ${gauge("Processor", `${c.cores} cores`, c.cpuPct)}
    ${gauge("Memory", `${size(c.memUsedGb)} of ${size(c.memTotalGb)}`, c.memPct)}
    ${gauge("Storage", `${size(c.diskUsedGb)} of ${size(c.diskTotalGb)}`, c.diskPct)}
  </div>`;
}

function renderTaskFeed() {
  const box = $("#taskfeed");
  const feed = S.data?.tasks;
  box.hidden = !feed;
  if (!feed) return;
  const dot = { running: "busy", ok: "running", warning: "warn", failed: "warn" };
  const word = { running: "Running", ok: "Finished", warning: "Finished with warnings", failed: "Failed" };
  const row = (t) =>
    `<button class="taskrow ${t.result === "failed" ? "bad" : ""}" data-taskview="${esc(t.upid)}" data-tasknode="${esc(t.node)}"><span class="dot ${dot[t.result]}"></span><span><b>${esc(t.what)}${t.target ? `: ${esc(t.target)}` : ""}</b><small>${word[t.result]} on ${esc(t.node)}, ${esc(ago(t.result === "running" ? t.startedAt : (t.endedAt ?? t.startedAt)))}</small></span></button>`;
  box.innerHTML = `<h2>Tasks</h2><p class="sub">${feed.running ? `${feed.running} running now` : "Nothing running now"}</p>
    ${feed.items.length ? `<div class="taskrows">${feed.items.map(row).join("")}</div>` : `<p class="meta">Nothing has run recently.</p>`}
    <p class="seeall"><button class="linkbtn" data-tasklog="all">See all tasks</button></p>`;
}

/* Every task on every node. The list arrives whole, so choosing a node or typing in the search box is instant. */
export const taskRow = (t) => {
  const dot = { running: "busy", ok: "running", warning: "warn", failed: "warn" };
  const word = { running: "Running", ok: "Finished", warning: "Finished with warnings", failed: "Failed" };
  return `<button class="taskrow ${t.result === "failed" ? "bad" : ""}" data-taskview="${esc(t.upid)}" data-tasknode="${esc(t.node)}"><span class="dot ${dot[t.result]}"></span><span><b>${esc(t.what)}${t.target ? `: ${esc(t.target)}` : ""}</b><small>${esc(word[t.result])} on ${esc(t.node)}, ${esc(when(t.startedAt))}${t.who ? `, by ${esc(t.who)}` : ""}</small></span></button>`;
};

export function renderHealth() {
  renderTaskFeed();
  const h = $("#health");
  if (!S.data) {
    h.innerHTML = S.failed ? `<h1>Can't reach Proxmox</h1><p class="sub">${esc(S.failed)}</p><p class="meta">Trying again every 10 seconds.</p>` : `<h1>Connecting to Proxmox</h1>`;
    return;
  }
  const { nodes, vms, storage } = S.data;
  const avail = S.data.update?.available;
  const issues = [...(avail ? [{ kind: "bossmox-update", title: `BossMox ${avail.version} is available`, detail: "" }] : []), ...proxmoxIssues(), ...S.data.issues, ...diskIssues()];
  const up = nodes.filter((n) => n.online).length;
  const guests = vms.filter((v) => !v.template);
  const run = guests.filter((v) => v.running).length;
  const free = storage.reduce((sum, s) => sum + s.freeGb, 0);
  const freeText = free >= 1024 ? `${(free / 1024).toFixed(1)} TB` : `${Math.round(free)} GB`;
  const notes = readNotices();
  const keys = issues.map(noticeKey);
  const kept = notes.dismissed.filter((k) => keys.includes(k));
  // A problem that clears is forgotten, so it shows again if it ever comes back.
  if (kept.length !== notes.dismissed.length) saveNotices({ ...notes, dismissed: kept });
  const shown = issues.filter((i) => !kept.includes(noticeKey(i)));
  const heading = shown.length ? `${count(shown.length)} worth a look` : issues.length ? "Nothing new worth a look" : "Everything looks good";
  const controls = [
    `<button class="linkbtn" data-open="health">Open the health check</button>`,
    shown.length ? `<button class="linkbtn" data-noticetoggle="1" aria-expanded="${!notes.collapsed}">${notes.collapsed ? "Show notices" : "Hide notices"}</button>` : "",
    kept.length ? `<button class="linkbtn" data-noticerestore="1">Bring back ${kept.length} dismissed</button>` : "",
  ]
    .filter(Boolean)
    .join("");
  h.innerHTML = `
    <h1>${heading}</h1>
    <p class="sub">${up} of ${nodes.length} ${nodes.length === 1 ? "node" : "nodes"} online. ${run} of ${guests.length} ${guests.length === 1 ? "VM or container" : "VMs and containers"} running, and ${freeText} free.</p>
    ${overallBars(S.data.cluster, nodes.length)}
    ${runLine()}
    <div class="rack">${nodes
      .map((n) => {
        const on = vms.filter((v) => v.node === n.name);
        return `<button class="ru" data-server="${esc(n.name)}"><span>${esc(n.name)}</span>
        <span class="leds">${on.map((v) => `<i class="${!v.running ? "off" : v.issues.length ? "w" : ""}"></i>`).join("")}</span>
        <small>${n.online ? `${n.cpuPct}% busy` : "Offline"}</small></button>`;
      })
      .join("")}</div>
    ${shown.length && !notes.collapsed ? `<div class="look-items">${shown.map((i) => `<div class="look-row"><button class="look-item" ${i.vmId ? `data-vm="${i.vmId}"` : i.kind === "bossmox-update" ? 'data-bmupdate="1"' : i.kind === "pve-ended" ? 'data-open="health"' : i.kind === "pve-updates" ? 'data-rolling="1"' : 'data-open="storage"'}><span class="dot warn"></span><span>${esc(i.title)}</span></button><button class="look-x" data-noticex="${esc(noticeKey(i))}" aria-label="Dismiss ${esc(i.title)}" title="Dismiss">&times;</button></div>`).join("")}</div>` : ""}
    ${controls ? `<div class="look-controls">${controls}</div>` : ""}`;
}
