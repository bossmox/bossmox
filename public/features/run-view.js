/* The run window: the plan before it starts and the progress while it runs. */
import { helpAppLink } from "./help-link.js";
import { $, esc } from "../core/dom.js";
import { wait } from "../core/format.js";
import { post, signal } from "../core/api.js";
import { closeDialog, closeRow, confirmAction, dialog } from "../core/dialog.js";
import { followTask, runAction, setTaskRunning } from "../core/tasks.js";
import { cluster, currentRun, onNewData, onlineNodes, refresh, setCurrentRun } from "../core/live.js";
import { PHASE_WORDS, awayWords, keepFree, keepFreeField, knownMoves, loadMoves, moveMeter, runMoving, vmDot, vmWords } from "./runs.js";
import { setServerNow, waitMeter } from "./wait-bar.js";
import { somethingLeft, stayLine, stillAway } from "./run-words.js";
import { backupWarnLine, poolOption } from "./forms.js";
import { updateListToggle } from "./update-list.js";
import { openWin } from "../core/windows.js";
import { NEXT, onChange, onClick } from "../core/events.js";
import { emit } from "../core/bus.js";

/** What this module remembers while the page is open. */
const my = {};

/** Opens the start window: what will happen to each running VM, with a choice for each. */
export async function openRunStart(kind, server = "", only = "", keep = undefined) {
  // A run going already: show it, the one thing these buttons can lead to now (0.3.5 E: the top bar's "Updates on 2
  // nodes" said "Couldn't prepare it: A run is going").
  if (currentRun()?.running) return openRun();
  setTaskRunning(true);
  try {
    if (kind === "update") {
      const names = only ? [only] : onlineNodes();
      dialog(`<h3>Checking ${only ? esc(only) : "every node"} for updates</h3><p>This looks for new updates. It doesn't install anything.</p>`);
      await Promise.all(
        names.map(async (n) => {
          const res = await post("api/action/check-updates", { server: n });
          const body = await res.json();
          if (!res.ok) throw new Error(body.error);
          // A failed check leaves that node's list stale. The plan reads Proxmox's task list and leaves it out, named (#55, #73).
          await followTask(n, body.task);
        }),
      );
    } else if (kind === "upgrade") dialog(`<h3>Planning the upgrade</h3><p>Reading each node's version and what runs on it.</p>`);
    else dialog(`<h3>Planning the ${kind === "shutdown" ? "shutdown" : "restart"} of ${esc(server)}</h3><p>Reading what runs there and where it can go.</p>`);
    const [plan, reboot] = await Promise.all([
      signal(
        `api/run-plan?kind=${kind}${kind === "restart" || kind === "shutdown" ? `&server=${encodeURIComponent(server)}` : ""}${only ? `&only=${encodeURIComponent(only)}` : ""}${keep !== undefined ? `&keep=${keep}` : ""}`,
      ),
      kind === "restart" || kind === "shutdown" ? signal(`api/reboot-plan?server=${encodeURIComponent(server)}`).catch(() => null) : null,
    ]);
    setTaskRunning(false);
    drawRunStart(kind, server, plan, reboot, only, keep);
  } catch (err) {
    setTaskRunning(false);
    if (err.message === "signed out") return closeDialog();
    dialog(`<h3>Couldn't prepare it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}

function drawRunStart(kind, server, plan, reboot, only = "", keep = undefined) {
  my.runStart = { kind, server, plan, reboot, only, keep };
  const again = `run:${kind}:${server}:${only}`;
  const busy = reboot?.busy?.length ? [`Wait for this to finish first: ${reboot.busy.join(", ")}.`] : [];
  const blocked = [...plan.blocked, ...busy];
  if (blocked.length)
    return dialog(
      `<h3>Not ready</h3>${blocked.map((b) => `<p class="loginerr">${esc(b)}</p>`).join("")}${kind === "update" && only ? `<p class="meta">Proxmox's updater window still works for ${esc(only)}: it installs only, without moving guests or restarting.</p>` : ""}<div class="row-end"><button class="btn" data-dlg="cancel">Close</button>${kind === "update" && only ? `<button class="btn" data-updaterwin="${esc(only)}">Proxmox's updater window</button>` : ""}<button class="btn" data-runagain="${esc(again)}">Check again</button></div>`,
    );
  const skipped = (plan.notChecked ?? [])
    .map(
      (n) =>
        `<p class="loginerr">Left out: ${esc(n.name)}. Its check for updates failed (${esc(n.why)}), so BossMox doesn't know what it needs. If its update channel needs a subscription it doesn't have, Health check can switch it to the free one.</p>`,
    )
    .join("");
  // The last run's result, from where it was started (0.3.5 E).
  const last = kind === "update" || kind === "upgrade" ? runCard(only) : runCard(server);
  if (!plan.nodes.length && kind === "upgrade") return dialog(`<h3>Every node is on the new version</h3><p>Nothing is left to upgrade.</p>${last}${closeRow}`);
  if (!plan.nodes.length && only) return dialog(`<h3>Nothing to install on ${esc(only)}</h3><p>It's up to date.</p>${last}${closeRow}`);
  if (!plan.nodes.length)
    return dialog(
      skipped ? `<h3>Nothing to install on the nodes that were checked</h3>${skipped}${last}${closeRow}` : `<h3>Every node is up to date</h3><p>Nothing is waiting to install.</p>${last}${closeRow}`,
    );
  const to = plan.nodes[0]?.upgrade?.to;
  const restarts = plan.nodes.filter((n) => n.restart);
  const pick = (v) => {
    // Its own HA rule prefers this node: Proxmox won't move it by hand, so HA moves it at the restart (0.3.6 patch 3).
    const haTo = v.haTo?.length ? v.haTo.join(" or ") : v.to;
    const moveWords = v.byHa ? `HA moves it${haTo ? ` to ${esc(haTo)}` : ""} at the restart` : `Move${v.to ? ` to ${esc(v.to)}` : ""}`;
    if (v.self) return `<span class="state">BossMox itself: ${v.byHa ? moveWords : `moves${v.to ? ` to ${esc(v.to)}` : ""}`}</span>`;
    const opts = [
      v.canMove ? `<option value="move" ${v.choice === "move" ? "selected" : ""}>${moveWords}</option>` : "",
      v.discSlots.length ? `<option value="eject">Eject its disc, move, put it back after</option>` : "",
      `<option value="shutdown" ${v.choice === "shutdown" ? "selected" : ""}>${kind === "shutdown" ? "Shut down, stays off with the node" : "Shut down, start again after"}</option>`,
    ].join("");
    return `<select data-vmchoice="${v.id}" aria-label="What to do with ${esc(v.name)}">${opts}</select>`;
  };
  const row = (v) => `<div class="snap"><div>${esc(v.name)}${!v.canMove && !v.self ? `<small>${esc(v.why)}</small>` : ""}</div>${pick(v)}</div>`;
  const nodeBlock = (n) =>
    `<div class="restartlist"><div class="snap"><div><b>${esc(n.name)}</b>${kind === "update" ? `<small>${n.updates} ${n.updates === 1 ? "update" : "updates"}${n.version ? `, version ${esc(n.version)}` : ""}</small>` : kind === "upgrade" ? `<small>${n.upgrade?.finishing ? `Packages on Proxmox VE ${esc(n.version ?? "")} already, not restarted yet: BossMox finishes it` : `Proxmox VE ${esc(n.version ?? "")} to ${esc(String(n.upgrade?.to ?? ""))}`}</small>` : ""}</div><span class="state">${kind === "shutdown" ? (n.vms.length ? "Shuts down" : "Shuts down, nothing running") : kind === "upgrade" ? (n.vms.length ? "Upgrades and restarts" : "Upgrades and restarts, nothing running") : n.restartLater ? "Installs, then you restart it" : n.restart ? (n.vms.length ? "Restarts" : "Restarts, nothing running") : "No restart needed"}</span></div>${kind === "update" ? updateListToggle(n) : ""}${n.restartLater ? `<p class="meta">BossMox runs on ${esc(n.name)}, the only node, so nothing can move off it. BossMox installs the updates and leaves its guests running. It then offers Restart now as a separate step, when it suits you: everything on the node stops while it restarts, BossMox included, for about two minutes.</p>` : ""}${n.vms.map(row).join("")}</div>`;
  const how =
    kind === "upgrade"
      ? `${plan.nodes.length === 1 ? `BossMox upgrades ${esc(plan.nodes[0].name)} on its own.` : "BossMox upgrades one node at a time, in this order."} For each node it moves or shuts down each running VM and container as chosen below, switches the node's update sources, runs Proxmox's checker, installs Proxmox VE ${esc(String(to ?? ""))}, checks again, pins the port names and restarts it. Once it's back on the new version, it starts what it shut down and brings the rest home. Guests never move from a node on the new version to one on the old. Each node takes 10 to 30 minutes. Stop lets the node under way finish its upgrade and start what it shut down, then ends the run. Guests it moved stay where they are: Move everything back on a node's Overview brings them home. It runs on the BossMox server: you can close this window, and follow it from any browser.`
      : kind === "update" && only
        ? `BossMox updates ${esc(only)} on its own. If it needs a restart, BossMox first moves or shuts down each running VM and container as chosen below, then installs, restarts, starts what it shut down and brings the rest home. Config files you've changed keep your version. It runs on the BossMox server: you can close this window, and follow it from any browser.`
        : kind === "update"
          ? "BossMox updates one node at a time, in this order. For a node that restarts, it moves or shuts down each running VM and container as chosen below, installs, restarts, starts what it shut down and brings the rest home. Config files you've changed keep your version. It runs on the BossMox server: you can close this window, and follow it from any browser."
          : kind === "shutdown"
            ? `BossMox moves or shuts down each running VM and container as chosen below, then shuts ${esc(server)} down and waits until the cluster lists it as off. It stays off: nothing comes back by itself. What was shut down stays off with it, and what moved stays where it went until you choose Move everything back on its Overview, once it's on again. It runs on the BossMox server: you can close this window, and follow it from any browser.`
            : "BossMox moves or shuts down each running VM and container as chosen below, restarts the node, then starts what it shut down and brings the rest home. It runs on the BossMox server: you can close this window, and follow it from any browser.";
  // One node is confirmed with its name, like every other action on one object (ADR 0044).
  const word = only ? only.toLowerCase() : kind === "shutdown" ? server.toLowerCase() : kind === "restart" ? "reboot" : "confirm";
  dialog(`<h3>${kind === "upgrade" ? `Upgrade ${plan.nodes.length === 1 ? esc(plan.nodes[0].name) : `${plan.nodes.length} nodes`} to Proxmox VE ${esc(String(to ?? ""))}?` : kind === "update" ? `Update ${plan.nodes.length === 1 ? esc(plan.nodes[0].name) : `${skipped ? "" : "all "}${plan.nodes.length} nodes`}?` : kind === "shutdown" ? `Shut down ${esc(server)}?` : `Restart ${esc(server)}?`}</h3>
    <p>${how}</p><p class="helpline">${helpAppLink(kind === "restart" || kind === "shutdown" ? "restart-a-node" : kind === "upgrade" ? "upgrade-checker" : "update-all-nodes", "How this works")}</p>${skipped}${last}
    ${restarts.some((n) => n.vms.length) ? `<p class="meta">${plan.moveBatch > 1 ? `Moves run up to ${plan.moveBatch} at a time.` : plan.moveShared ? "Moves run one at a time: they share the cluster heartbeat's only network. Health check says how to give them their own." : "Moves run one at a time."}</p>` : ""}
    ${plan.nodes.map(nodeBlock).join("")}
    ${restarts.some((n) => n.vms.length) ? keepFreeField(again, keep ?? keepFree()) : ""}
    ${kind !== "restart" && kind !== "shutdown" && !plan.keepsMajority && restarts.length ? `<div class="advice" style="margin-top:12px"><div><b>This cluster has only ${plan.votes} votes</b>Everything keeps running, but nothing can be started, stopped or changed while a node restarts.</div></div>` : ""}
    ${(kind === "restart" || kind === "shutdown") && reboot?.backupStorages?.length && restarts[0]?.vms.length ? `<div class="restartbackup"><select id="rstore" aria-label="Backup storage" data-bkwarn="${esc(server)}">${reboot.backupStorages.map((s) => poolOption(server, s)).join("")}</select><button class="btn" data-backup="${esc(server)}">Back up first</button></div>${backupWarnLine(server, reboot.backupStorages[0].name)}` : ""}
    ${
      plan.needsRoot
        ? `<div class="advice"><div><b>Installing needs root@pam</b>Proxmox gives every other account a login prompt on the node's console, so BossMox can't install with your sign-in. Type root@pam's password to use it for this run only: BossMox trades it for a root sign-in at once and keeps that in memory until the run ends. The password itself isn't kept or saved.${only ? ` Or use Proxmox's updater window instead: it installs only, without moving guests or restarting.` : ""}<label class="field"><span>root@pam's password</span><input id="rootpw" type="password" autocomplete="new-password"></label><p class="loginerr" id="rootpwerr" hidden>Type root@pam's password first${only ? ", or use Proxmox's updater window" : ""}.</p></div>${only ? `<button class="btn" data-updaterwin="${esc(only)}">Proxmox's updater window</button>` : ""}</div>`
        : ""
    }
    <label class="field restartname"><span>Type ${esc(only || word)} to start</span><input id="rname" data-word="${esc(word)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-runstart="1" disabled>${kind === "upgrade" ? "Start upgrading" : kind === "update" ? "Start updating" : kind === "shutdown" ? `Shut down ${esc(server)}` : `Restart ${esc(server)}`}</button></div>`);
  my.restart = { server, guests: restarts.flatMap((n) => n.vms) };
  $("#rname").focus();
}

export async function startRun() {
  const { kind, server, only, keep } = my.runStart ?? {};
  if (!kind) return;
  const choices = Object.fromEntries([...document.querySelectorAll("[data-vmchoice]")].map((s) => [s.dataset.vmchoice, s.value]));
  const confirm = $("#rname").value;
  // Root's password for this run (ADR 0045, R13): read once, sent once, never kept in the page's state.
  const rootField = $("#rootpw");
  const rootPassword = rootField ? rootField.value : "";
  if (rootField && !rootPassword) {
    $("#rootpwerr").hidden = false;
    return rootField.focus();
  }
  if (rootField) rootField.value = "";
  dialog(`<h3>Starting</h3><p>${Object.values(choices).includes("eject") ? "Taking the chosen discs out, then checking" : "Checking"} the plan once more.</p>`);
  try {
    const res = await post("api/action/run-start", {
      server: kind === "restart" || kind === "shutdown" ? server : onlineNodes()[0],
      kind,
      choices,
      confirm,
      ...(only ? { only } : {}),
      ...(keep !== undefined && keep !== keepFree() ? { keepFreePct: keep } : {}),
      ...(rootPassword ? { rootPassword } : {}),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    openRun();
  } catch (err) {
    dialog(
      `<h3>It didn't start</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn" data-runagain="run:${esc(kind)}:${esc(server)}:${esc(only ?? "")}">Check again</button></div>`,
    );
  }
}

/** Follows the run in a window until it's closed. The run itself doesn't care whether anyone is watching. */
export async function openRun() {
  my.runView = (my.runView ?? 0) + 1;
  const me = my.runView;
  // Once per window: the cluster's own move speed limit, if this account may read it (ADR 0045, A8).
  my.moveLimit = await signal("api/move-limit")
    .then((r) => r.mb ?? null)
    .catch(() => null);
  for (;;) {
    try {
      const latest = await signal("api/run");
      setServerNow(latest.now);
      setCurrentRun(latest.run);
      // An upgrade run's node under way: its steps and package count come from the upgrade's own view (ADR 0044).
      my.upgradeLive = currentRun()?.kind === "upgrade" && currentRun().running ? await signal("api/upgrade").catch(() => null) : null;
      // A guest moving in the run: its percent is on the move job.
      if (currentRun()?.running && currentRun().nodes.some((n) => n.vms.some((v) => v.state === "moving"))) await loadMoves().catch(() => null);
    } catch (err) {
      if (err.message === "signed out") return;
    }
    if (me !== my.runView) return;
    drawRun(currentRun());
    emit("desktop-changed");
    if (!currentRun()?.running) {
      await refresh();
      await loadMoves().catch(() => {});
      // Drawn again with the move record, so what's still away shows (ADR 0045, A7).
      if (me === my.runView && currentRun()) drawRun(currentRun());
      return;
    }
    await wait(3000);
  }
}

/**
 * The steps of one node's upgrade with check marks (ADR 0044: "step X of X with check marks"), and while the packages
 * install, how many are set up and how long since the node last reported. Numbers only, from the server.
 */
const UP_STEPS = [
  ["checking", "Proxmox's checker"],
  ["upgrading", "Installing the new version"],
  ["rechecking", "Checking the new packages"],
  ["pinning", "Pinning the port names"],
  ["restarting", "Restarting"],
  ["verifying", "Checking it came back on the new version"],
];

export function upSteps(job, node = "") {
  if (!job) return "";
  const steps = job.finishing ? UP_STEPS.slice(2) : UP_STEPS;
  const at = job.phase === "done" ? steps.length : steps.findIndex(([k]) => k === job.phase);
  const failed = job.phase === "failed";
  const p = job.progress;
  const quiet = p ? Math.max(0, Math.round(p.quietSeconds + (Date.now() - p.at) / 1000)) : 0;
  const packages =
    p && job.phase === "upgrading"
      ? `<small>${Number(p.total) ? `${Math.min(Number(p.done), Number(p.total))} of about ${Number(p.total)} packages set up` : "Downloading and unpacking"}. Last activity ${quiet < 90 ? `${quiet} ${quiet === 1 ? "second" : "seconds"}` : `${Math.round(quiet / 60)} minutes`} ago.</small>`
      : "";
  const row = ([, words], i) => {
    const state = failed ? "" : i < at ? "done" : i === at ? "now" : "";
    const mark = state === "done" ? "✓" : state === "now" ? "•" : "";
    // The restart's wait, as a bar under its step (ADR 0051).
    const bar = state === "now" && job.wait ? waitMeter(job.wait, node) : "";
    return `<li class="upstep ${state}"><span class="upmark" aria-hidden="true">${mark}</span>${esc(words)}${state === "now" ? `<span class="visually-hidden"> (now)</span>${packages}${bar}` : ""}</li>`;
  };
  const counter = !failed && at >= 0 && at < steps.length ? `<small>Step ${at + 1} of ${steps.length}</small>` : "";
  return `${counter}<ol class="upsteps">${steps.map(row).join("")}</ol>`;
}

/** What Stop will do from where the run is now (design review M9): built from the step, not one fixed sentence. */
function stopWords(run) {
  const n = run.nodes[run.current];
  if (!n) return "Stop was pressed. Nothing new starts.";
  const step = (PHASE_WORDS[n.phase] ?? n.phase).toLowerCase();
  if (n.phase === "waiting" || n.phase === "checking") return `Stop was pressed: the run stops before ${n.name} is touched.`;
  if (n.phase === "upgrading") return `Stop was pressed: ${n.name} finishes its upgrade, restart included, then the run stops. Nothing else starts.`;
  return `Stop was pressed: ${n.name} finishes ${step}, then the run stops. Guests that were moved stay where they are; Move everything back brings them home.`;
}

function drawRun(run) {
  if (!run) return dialog(`<h3>Nothing is running</h3>${closeRow}`);
  const to = run.nodes[0]?.upgrade?.to;
  const what =
    run.kind === "upgrade"
      ? `Upgrading ${run.nodes.length === 1 ? run.nodes[0].name : `${run.nodes.length} nodes`} to Proxmox VE ${to ?? ""}`
      : run.kind === "update"
        ? run.nodes.length === 1
          ? `Updating ${run.nodes[0].name}`
          : `Updating ${run.nodes.length} nodes`
        : run.kind === "shutdown"
          ? `Shutting down ${run.nodes[0]?.name ?? ""}`
          : `Restarting ${run.nodes[0]?.name ?? ""}`;
  const title = run.running
    ? what
    : run.error
      ? `${what}: stopped`
      : run.kind === "upgrade"
        ? `Upgraded to Proxmox VE ${to ?? ""}`
        : run.kind === "update"
          ? "Updated"
          : run.kind === "shutdown"
            ? `${run.nodes[0]?.name ?? ""} is off`
            : `${run.nodes[0]?.name ?? ""} restarted`;
  const kept = run.nodes.flatMap((n) => n.keptConfig.map((f) => `${n.name}: ${f}`));
  const stayed = stillAway(run);
  // A node a Stop left partway reads as stopped, not as the step it was in.
  const halted = (n, i) => !run.running && i === run.current && !["done", "failed", "waiting"].includes(n.phase);
  const nodeBlock = (
    n,
    i,
  ) => `<div class="restartlist"><div class="snap"><div><b>${esc(n.name)}</b>${n.upgrade?.version && n.upgrade?.kernel ? `<small>Now on Proxmox VE ${esc(n.upgrade.version)}, kernel ${esc(n.upgrade.kernel)}</small>` : ""}${n.note ? `<small>${esc(n.note)}</small>` : ""}</div><span class="state"><span class="dot ${n.phase === "done" ? "running" : n.phase === "failed" || halted(n, i) ? "warn" : i === run.current && run.running ? "busy" : ""}"></span>${esc(halted(n, i) ? `Stopped after ${(PHASE_WORDS[n.phase] ?? n.phase).toLowerCase()}` : (PHASE_WORDS[n.phase] ?? n.phase))}</span></div>
    ${run.kind === "upgrade" && run.running && i === run.current && n.phase === "upgrading" ? `<div class="snap"><div>${upSteps(my.upgradeLive?.upgrades?.[n.name], n.name)}</div></div>` : ""}
    ${run.running && n.wait ? `<div class="snap"><div>${waitMeter(n.wait, n.name)}</div></div>` : ""}
    ${!run.running && n.restartLater && n.phase === "done" && !n.restartAsked ? `<div class="row-end"><button class="btn danger" data-rebootnow="${esc(n.name)}">Restart ${esc(n.name)} now</button></div>` : ""}
    ${n.restart ? n.vms.map((v) => `<div class="snap"><div>${esc(v.name)}${v.note && !["failed", "stayed"].includes(v.state) ? `<small>${esc(v.note)}</small>` : ""}${v.state === "moving" ? moveMeter(runMoving(v.id)) : ""}</div><span class="state"><span class="dot ${vmDot(v)}"></span>${esc(vmWords(v, run.running))}</span></div>`).join("") : ""}</div>`;
  dialog(`<h3>${esc(title)}</h3>
    ${!run.running && stayed.length ? `<p class="helpline">${helpAppLink("move-everything-back", "When guests stay away")}</p>` : ""}
    ${run.error ? `<p class="loginerr">${esc(run.error)}</p>` : run.running ? `<p>Started by ${esc(run.by)}. It runs on the BossMox server, so this window can be closed; open it again from the desktop.</p>` : `<p>${somethingLeft(run) ? "Finished, with something to look at below." : "Everything that was planned is done."}</p>`}
    ${run.running && run.stop ? `<p class="okline" role="status">${esc(stopWords(run))}</p>` : ""}
    ${run.running && my.moveLimit ? `<div class="advice"><div>Moves are limited to ${esc(String(my.moveLimit))} MB/s in this cluster's settings, so each one takes longer.</div><button class="btn" data-runsettings="1">Change it</button></div>` : ""}
    ${run.running && run.nodes.length > 1 ? `<p class="meta">${run.current < 0 ? "A node you can't see is being worked on." : `Node ${Math.min(run.current + 1, run.nodes.length)} of ${run.nodes.length}.`} ${run.nodes.filter((n) => n.phase === "done").length} done.</p>` : ""}
    ${run.nodes.map(nodeBlock).join("")}
    ${stayed.map((v) => `<p class="meta">${esc(stayLine(v))}</p>`).join("")}
    ${stayed.length ? `<p class="meta">Move everything back on a node's Overview tries again later.</p>` : ""}
    ${!run.running ? stillAwayBlocks() : ""}
    ${kept.length ? `<p class="meta">Config files you'd changed kept your version. The new one from the update sits beside each as .dpkg-dist: ${esc(kept.join(", "))}.</p>` : ""}
    <div class="row-end">${run.running && !run.stop ? `<button class="btn" data-runstop="1">Stop after this step</button>` : run.running ? `<button class="btn" disabled>Stopping after this step</button>` : ""}${!run.running && run.kind !== "restart" && run.kind !== "shutdown" && run.nodes.some((n) => n.phase === "waiting") ? `<button class="btn primary" data-runagain="run:${esc(run.kind)}::${esc(run.only ?? (run.kind === "upgrade" && run.nodes.length === 1 ? run.nodes[0].name : ""))}:${run.keepFreePct ?? ""}">Start again with the nodes not done</button>` : ""}<button class="btn" data-runclose="1">Close</button></div>`);
}

/**
 * After a run: every guest BossMox still has recorded as away, by home node, with Move everything back (ADR 0045, A7).
 * From the move record the server already cut to what this viewer may see.
 */
function stillAwayBlocks() {
  return Object.entries(knownMoves()?.away ?? {})
    .filter(([, a]) => a?.guests?.length)
    .map(([home, a]) => `<div class="advice"><div><b>Still away from ${esc(home)}</b>${esc(awayWords(a))}</div><button class="btn" data-moveback="${esc(home)}">Move everything back</button></div>`)
    .join("");
}

const runKindWords = (r) => (r.kind === "upgrade" ? "Upgrading Proxmox VE" : r.kind === "update" ? "Updating nodes" : r.kind === "shutdown" ? "Shutting down a node" : "Restarting a node");

/** A line on the desktop while a run is going, for any browser. It opens the run's window (0.3.5 E). */
export function runLine() {
  const r = currentRun();
  if (!r?.running) return "";
  const n = r.nodes[r.current];
  return `<div class="look-items"><div class="look-row"><button class="look-item runopen" data-runopen="1"><span class="dot busy"></span><span>${esc(runKindWords(r))}${n ? `: ${esc(n.name)}, ${esc((PHASE_WORDS[n.phase] ?? n.phase).toLowerCase())}` : ""}</span><span class="look-go">Show progress</span></button></div></div>`;
}

/**
 * The run, going or last finished, as a card with a button to its window (0.3.5 E, Rocky 2026-12-10: "if you close
 * the update nodes window, there's no way to get it back"). With `node`, only a run that included that node. The
 * finished one stays until the next run starts, as runs.json keeps it.
 */
export function runCard(node = "") {
  const r = currentRun();
  // An account that can see none of the run's nodes gets no card (0.3.5 review: "Last run: Restart of ").
  if (!r?.nodes?.length || (node && !r.nodes.some((n) => n.name === node))) return "";
  if (r.running) {
    const n = r.nodes[r.current];
    return `<div class="advice runcard"><div><b>${esc(runKindWords(r))}</b>${n ? `${esc(n.name)}: ${esc((PHASE_WORDS[n.phase] ?? n.phase).toLowerCase())}.` : "Under way."}</div><button class="btn primary" data-runopen="1">Show progress</button></div>`;
  }
  const what = r.kind === "upgrade" ? "Upgrade" : r.kind === "update" ? "Update" : r.kind === "shutdown" ? "Shutdown" : "Restart";
  const when = r.finishedAt ? new Date(r.finishedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
  const left = somethingLeft(r);
  return `<div class="advice runcard${left ? "" : " ok"}"><div><b>Last run: ${esc(what)} of ${esc(r.nodes.map((n) => n.name).join(", "))}</b>${r.error ? "It stopped before finishing." : left ? "Finished, with something to look at." : "Finished."}${when ? ` ${esc(when)}.` : ""}</div><button class="btn" data-runopen="1">Show result</button></div>`;
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("restartserver", (d) => openRunStart("restart", d.restartserver));
onClick("shutdownserver", (d) => {
  // Shut down a node (ADR 0045): the same plan as a restart, and the node stays off.
  if (d.shutdownserver) return openRunStart("shutdown", d.shutdownserver);
});
onClick("rolling", () => openRunStart("update"));
onClick("pvenote", (d) => (d.pvenote === "ended" ? openWin("health") : openRunStart("update")));
onClick("runupgrade", () => openRunStart("upgrade"));
onClick("runupgradeone", (d) => openRunStart("upgrade", "", d.runupgradeone));
onClick("upnode", (d) => {
  // One path for upgrading a node (ADR 0044): a node a stopped run left switched is finished by a run of one node.
  if (d.upnode) return openRunStart("upgrade", "", d.upnode);
});
onClick("runstart", (d, t) => {
  if (d.runstart) {
    t.disabled = true;
    return startRun();
  }
});
onClick("runagain", (d) => {
  if (d.runagain) {
    const [, kind, server, only, keep] = d.runagain.split(":");
    return openRunStart(kind, server, only, keep ? Number(keep) : undefined);
  }
});
onClick("runopen", () => openRun());
onClick("runclose", (d) => {
  if (d.runclose) {
    my.runView = (my.runView ?? 0) + 1;
    return closeDialog();
  }
});
onClick("runsettings", (d) => {
  // The move speed limit lives in Settings: the run window closes first, the run carries on (ADR 0045, A8).
  if (d.runsettings) {
    my.runView = (my.runView ?? 0) + 1;
    closeDialog();
    return openWin("settings");
  }
});
onClick("runstop", (d, t) => {
  if (d.runstop) {
    t.disabled = true;
    // Any node's name will do: while every node restarts there may be no online one (design review M6).
    return post("api/action/run-stop", { server: onlineNodes()[0] ?? cluster()?.nodes?.[0]?.name ?? "" })
      .then(async (res) => (res.ok ? null : Promise.reject(new Error((await res.json()).error))))
      .catch((err) => dialog(`<h3>It didn't stop</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`));
  }
});
onClick("backup", (d) => {
  if (d.backup) {
    const server = d.backup;
    const ids = (my.restart?.guests ?? []).map((v) => v.id).join(",");
    const storage = $("#rstore").value;
    return confirmAction(
      `Back up ${my.restart.guests.length} on ${server}?`,
      `This saves a copy to ${storage}. They stay running, though they may feel slower while it runs.`,
      `Back up to ${storage}`,
      () => runAction("back-up-guests", server, `Backing up ${server}`, { guests: ids, storage }, () => openRunStart(my.runStart?.kind === "shutdown" ? "shutdown" : "restart", server)),
    );
  }
});
onClick("install", (d) => {
  // Install updates on one node is a run of that node alone (ADR 0045): moves, install, restart if needed, guests home.
  if (d.install) return openRunStart("update", "", d.install);
});
onChange((e) => {
  if (e.target.dataset?.keepagain) {
    // For this run only (ADR 0044): plan again with it, nothing saved, so nothing to ask first.
    const [, kind, server, only] = e.target.dataset.keepagain.split(":");
    const keepFreePct = Number(e.target.value);
    // Each guest's choice is only in the window, so it's kept and put back (#74).
    const picked = [...document.querySelectorAll("[data-vmchoice]")].map((x) => [x.dataset.vmchoice, x.value]);
    return openRunStart(kind, server, only, keepFreePct).then(() => {
      for (const [id, value] of picked) {
        const x = document.querySelector(`[data-vmchoice="${id}"]`);
        if (x) x.value = value;
      }
    });
  }
  return NEXT;
});

// A run going on the server shows on the desktop, in this browser or any other. Not over a window someone is using:
// it opens on the next refresh after that one closes (#57).
onNewData(({ wasRunning }) => {
  const run = currentRun();
  // Not over a console on a page of its own (review 0.3.10 H).
  if (run?.running && my.runView === undefined && !$("#scrim").classList.contains("on") && !document.body.classList.contains("alone")) openRun();
  else if (wasRunning && !run?.running && my.runView === undefined) emit("desktop-changed");
});
