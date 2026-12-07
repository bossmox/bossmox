/* Clicks, changes and typing anywhere on the page (pass 1 of ADR 0046: each app takes its own in pass 2). */
import { $, esc } from "./dom.js";
import { post } from "./api.js";
import { S, wins } from "./state.js";
import { openWin, render, renderTasks } from "./windows.js";
import { closeDialog, closeRow, confirmAction, confirmKeepAddress, dialog } from "./dialog.js";
import { runAction } from "./tasks.js";
import { onlineNodes, refresh } from "./live.js";
import { askMaintenance, askMoveBack, confirmRestartNow, followMoves, loadMoves, openEmptyNode, startMoves, stopMoves } from "../features/runs.js";
import { openRun, openRunStart, startRun } from "../features/run-view.js";
import { askLvmFix, askPin, askSourcesBack, openUpgrade, runUpgradeFix, startUpgradeCheck } from "../features/upgrade.js";
import { toggleHelp } from "../features/help-buttons.js";
import { readNotices, saveNotices } from "../features/notices.js";
import { backupWarning } from "../features/forms.js";
import { closeDeskMenu, layoutIcons, saveIconSpots } from "../apps/desktop/icons.js";
import { renderHealth } from "../apps/desktop/side.js";
import { drawTaskLog, moreTasks, viewTask } from "../apps/tasks/tasks.js";
import { drawHealthCheck, hcDismissed, hcSaveDismissed, loadHealthCheck } from "../apps/health/health.js";
import { applyMoveFix, drawLeftover, drawMoveFix, moveFix, removeLeftover } from "../apps/health/fixes.js";
import { askSetting, drawSettings, loadSettings } from "../apps/settings/settings.js";
import { cancelOutlook, confirmAlerts, connectOutlook, openAlertsSetup, saveAlerts, sendAlertTest } from "../apps/settings/alerts.js";
import { openHeartbeatSetup, openTieBreakerConsole, openTieBreakerSetup, startHeartbeat, startTieBreaker, verifyTieBreaker, watchHeartbeat, watchTieBreaker } from "../apps/settings/cluster.js";
import { refilter, renderList, selected } from "../apps/vms/list.js";
import { renderDetail } from "../apps/vms/detail.js";
import { askHa, askHaRecover } from "../apps/vms/ha.js";
import {
  addDisk,
  addNic,
  after,
  askAddDisk,
  askAddNic,
  askAddress,
  askClone,
  askGrow,
  askRemoveDisk,
  askRemoveNic,
  askTemplate,
  changeAddress,
  cloneGuest,
  growDisk,
  makeTemplate,
  removeDisk,
} from "../apps/vms/hardware.js";
import { askDeleteSnapshot, askGuestDelete, askPower, askRestore, askSnapshot, checkSnapshots, doRestore, guestBody, guestDelete, saveSnapshot, startMove } from "../apps/vms/lifecycle.js";
import { askGuestDisc, forceBios, saveSettings, settingsTouched } from "../apps/vms/settings.js";
import { CHANNEL_WORDS, freeChannelEverywhere, loadServer, pickServer, renderServerDetail } from "../apps/nodes/nodes.js";
import { POOL_NAMES, askItemDelete, askPoolDelete, askSetup, drawSetup, setupGo, setupSummary } from "../apps/storage/storage.js";
import {
  afterStorage,
  askAddShare,
  askEditStorage,
  askMakeStorage,
  askRemoveStorage,
  askWipe,
  drawMakeChoices,
  drawStore,
  loadDisks,
  loadStorageMap,
  makeStorage,
  saveShare,
  saveUses,
  scanShares,
  showDiskHealth,
} from "../apps/storage/pools.js";
import { loadNetwork } from "../apps/network/network.js";
import { createGuest, loadCreate } from "../apps/create/create.js";
import { askDisc, askDownloadTemplate, downloadDisc, downloadTemplate } from "../apps/create/discs.js";
import {
  askBackupDelete,
  askBackupNow,
  askBackupReplace,
  askBackupRestore,
  askProtect,
  askSchedule,
  askScheduleDelete,
  backupNow,
  drawBackups,
  loadBackups,
  restoreCopy,
  restoreReplace,
  saveProtect,
  saveSchedule,
  toggleSchedule,
} from "../apps/backups/backups.js";
import { closeTerminal, openTerminal, term } from "../apps/console/terminal.js";
import { closeVnc, openConsole, openNodeConsole, vnc } from "../apps/console/console.js";
import { drawHelpApp } from "../apps/help/help.js";
import { saveGuestListPref } from "../features/guest-list.js";
import { askUpload, startUpload } from "../features/discs.js";

document.addEventListener("change", (e) => {
  if (e.target.id === "addrmode") $("#addrfixed").hidden = e.target.value !== "fixed";
});

/* Events */
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  const d = t.dataset;
  if (d.open) return openWin(d.open);
  if (d.close === "terminal") {
    if (term && !term.done) {
      return confirmAction("Close this window?", "If updates are installing, closing may interrupt them. Close it only if the install has finished.", "Close anyway", closeTerminal);
    }
    return closeTerminal();
  }
  if (d.close === "console") closeVnc();
  if (d.close) {
    wins[d.close].remove();
    delete wins[d.close];
    return renderTasks();
  }
  if (d.min) {
    wins[d.min].classList.add("hidden");
    return renderTasks();
  }
  if (d.noticex) {
    const n = readNotices();
    saveNotices({ ...n, dismissed: [...n.dismissed, d.noticex] });
    return renderHealth();
  }
  if (d.noticetoggle) {
    const n = readNotices();
    saveNotices({ ...n, collapsed: !n.collapsed });
    return renderHealth();
  }
  if (d.urange) {
    S.usageRange = d.urange;
    if (wins.vms) renderDetail();
    if (wins.monitor) renderServerDetail();
    return;
  }
  if (d.lineup) {
    closeDeskMenu();
    saveIconSpots({});
    return layoutIcons();
  }
  if (d.noticerestore) {
    saveNotices({ ...readNotices(), dismissed: [], collapsed: false });
    return renderHealth();
  }
  if (d.server) {
    openWin("monitor");
    return pickServer(d.server);
  }
  if (d.dlg) {
    const run = d.dlg === "ok" ? S.pending : null;
    const after = S.taskRunning ? null : S.afterTask;
    S.pending = null;
    S.afterTask = null;
    closeDialog();
    if (run) run();
    else if (after) after();
    return;
  }
  if (d.restartserver) return openRunStart("restart", d.restartserver);
  // Shut down a node (ADR 0045): the same plan as a restart, and the node stays off.
  if (d.shutdownserver) return openRunStart("shutdown", d.shutdownserver);
  if (d.moveback) {
    closeDialog();
    return askMoveBack(d.moveback);
  }
  if (d.emptynode) return openEmptyNode(d.emptynode);
  if (d.maint) {
    const [on, server] = [d.maint.slice(0, d.maint.indexOf(":")), d.maint.slice(d.maint.indexOf(":") + 1)];
    return askMaintenance(server, on === "on");
  }
  if (d.maintgo) {
    const on = d.maintgo.startsWith("on:");
    const server = d.maintgo.slice(d.maintgo.indexOf(":") + 1);
    const confirm = $("#rname")?.value ?? "";
    return runAction(on ? "maintenance-on" : "maintenance-off", server, on ? `Putting ${server} in maintenance` : `Ending maintenance on ${server}`, { confirm }, () =>
      loadMoves().then(() => loadServer()),
    );
  }
  if (d.emptygo) {
    t.disabled = true;
    const server = d.emptygo;
    return startMoves("move-off", server)
      .then((id) => followMoves(id, `Emptying ${server}`))
      .catch((err) => dialog(`<h3>Nothing moved</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`));
  }
  if (d.taskleave || d.forceoff) {
    // Whatever is running carries on in Proxmox. BossMox just stops following it.
    S.taskToken++;
    S.taskRunning = false;
    S.afterTask = null;
    if (d.forceoff) return askPower("stop", +d.forceoff);
    closeDialog();
    return refresh();
  }
  if (d.guestdelete) return askGuestDelete(+d.guestdelete);
  if (d.guestdeletego) {
    t.disabled = true;
    return guestDelete(+d.guestdeletego);
  }
  if (d.createnew) return createGuest();
  if (d.console) return openConsole(+d.console);
  if (d.nodeconsole) return openNodeConsole(d.nodeconsole);
  if (d.vnccad) return vnc?.sendCtrlAltDel();
  if (d.bootmenu) return forceBios(+d.bootmenu);
  if (d.setsave) return saveSettings();
  if (d.setundo) return renderDetail();
  if (d.gdisc) return askGuestDisc(d.gdisc === "1" ? "ide2" : d.gdisc);
  if (d.gdiscgo) {
    const v = selected();
    return runAction("guest-disc", v.node, `Changing the disc in ${v.name}`, { ...guestBody(v), slot: S.discSlot ?? "ide2", disc: $("#gdisc").value }, after);
  }
  if (d.discadd) return askDisc();
  if (d.discgo) return downloadDisc();
  if (d.taskview) return viewTask(d.tasknode, d.taskview);
  if (d.tasklog) {
    S.tlNode = d.tasklog;
    openWin("tasklog");
    return drawTaskLog();
  }
  if (d.tlnode) {
    S.tlNode = d.tlnode;
    return drawTaskLog();
  }
  if (d.tlmore) return moreTasks();
  if (d.netserver) {
    S.netServer = d.netserver;
    return loadNetwork();
  }
  if (d.bktab) {
    S.bkTab = d.bktab;
    return drawBackups();
  }
  if (d.bknow) return askBackupNow(+d.bknow);
  if (d.bkgo) return backupNow(+d.bkgo);
  if (d.bkrestore) return askBackupRestore(d.bkrestore);
  if (d.bkcopy) return restoreCopy();
  if (d.bkreplace) return askBackupReplace();
  if (d.bkreplacego) {
    t.disabled = true;
    return restoreReplace();
  }
  if (d.bkdelete) return askBackupDelete(d.bkdelete);
  if (d.jobadd) return askSchedule();
  if (d.openstore) {
    closeDialog();
    return openWin("storage");
  }
  if (d.protect) return askProtect();
  if (d.protectgo) return saveProtect();
  if (d.stadd) return askAddShare();
  if (d.stscan) return scanShares();
  if (d.stsave) return saveShare();
  if (d.stedit) return askEditStorage(d.stedit);
  if (d.stuses) return saveUses();
  if (d.setupstart) return askSetup();
  if (d.setup) {
    if (d.setup === "share") return askAddShare(d.setupval);
    if (d.setup === "where") S.setup.where = d.setupval;
    if (d.setup === "purpose") {
      S.setup.name = $("#setupname")?.value.trim() || S.setup.name;
      if (!S.setup.named || Object.values(POOL_NAMES).includes(S.setup.name)) S.setup.name = POOL_NAMES[d.setupval];
      S.setup.purpose = d.setupval;
    }
    return drawSetup();
  }
  if (d.setupnext) return setupSummary();
  if (d.setupback) return drawSetup();
  if (d.setupgo) return setupGo();
  if (d.pooldel) return askPoolDelete(d.pooldel);
  if (d.pooldelgo) {
    const id = S.poolDelete;
    const node = S.poolDeleteNode;
    return runAction("pool-delete", node, `Deleting ${id}`, { storage: id, confirm: id }, async () => {
      await loadDisks(node);
      await afterStorage();
    });
  }
  if (d.checknow) {
    t.disabled = true;
    return (async () => {
      const res = await post("api/action/update-check-now", { server: onlineNodes()[0] });
      if (!res.ok) throw new Error((await res.json()).error);
      await refresh();
      S.healthAgain = true;
      if (wins.health) await loadHealthCheck();
      const avail = S.data?.update?.available;
      if (avail)
        return dialog(
          `<h3>BossMox ${esc(avail.version)} is available</h3><p>Updating keeps your settings and doesn't touch your guests.</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn primary" data-bmupdate="1">How to update</button></div>`,
        );
      if (wins.health) return;
      dialog(`<h3>BossMox is up to date</h3>${closeRow}`);
    })().catch((err) => dialog(`<h3>BossMox couldn't check</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`));
  }
  if (d.bmupdate) {
    const u = S.data?.update;
    if (!u?.available) return;
    // The update script looks for the BossMox VM on the node it runs on, so it has to run where that VM is.
    const home = S.data.vms.filter((v) => v.name === "bossmox");
    const first = home.length === 1 && onlineNodes().includes(home[0].node) ? home[0].node : null;
    const where = first ? `on ${esc(first)}, the node that holds the BossMox VM` : "on the node that holds the BossMox VM";
    return dialog(`<h3>Update to BossMox ${esc(u.available.version)}</h3>
      <p>Run this as root ${where}, in its console or over SSH. It downloads the new version, checks it, and restarts BossMox. Your settings stay, your guests aren't touched, and if the new version doesn't start, the old one comes back. Anyone signed in is signed out once.</p>
      <pre class="tasklog whole updcmd">${esc(u.command)}</pre>
      <p class="meta"><a href="${esc(u.available.url)}" target="_blank" rel="noopener noreferrer">What's new in ${esc(u.available.version)}</a></p>
      ${first ? `<p class="meta">Update now opens ${esc(first)}'s console here with the command typed in. Press Enter, then type y when it asks.</p>` : ""}
      <div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn ${first ? "" : "primary"}" data-copyupdate="1">Copy the command</button>${first ? `<button class="btn primary" data-updnow="${esc(first)}">Update now</button>` : ""}</div>`);
  }
  if (d.updnow) {
    const cmd = S.data?.update?.command;
    if (!cmd) return;
    closeDialog();
    return openNodeConsole(d.updnow, cmd);
  }
  if (d.copyupdate) {
    const cmd = S.data?.update?.command ?? "";
    // The clipboard needs a secure page and permission; when it says no, the command is selected for Ctrl+C.
    const select = () => {
      const r = document.createRange();
      r.selectNodeContents($("#dialog .updcmd"));
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      t.textContent = "Selected: press Ctrl+C";
    };
    if (!navigator.clipboard) return select();
    navigator.clipboard.writeText(cmd).then(() => (t.textContent = "Copied"), select);
    return;
  }
  if (d.updatecheck) {
    const on = d.updatecheck === "on";
    const after = async () => {
      await refresh();
      if (wins.health) {
        S.healthAgain = true;
        await loadHealthCheck();
      }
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
  if (d.backupselsewhere) {
    const on = d.backupselsewhere === "on";
    const after = async () => {
      await refresh();
      if (wins.backups) await loadBackups();
      if (wins.health) {
        S.healthAgain = true;
        await loadHealthCheck();
      }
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
  if (d.movefix) return moveFix();
  if (d.keepaddr) return confirmKeepAddress();
  if (d.hapolicy) {
    return confirmAction(
      "Have HA move its guests before a node restarts?",
      "Proxmox's HA shutdown policy changes to Migrate for the whole cluster. When a node shuts down or restarts, from Proxmox or by hand, the guests HA manages move to another node first, and come back after. A guest that can't move holds up the shutdown.",
      "Turn it on",
      () =>
        runAction("recommended-set", onlineNodes()[0], "Saving", { id: "ha-shutdown", on: true, choice: "" }, async () => {
          S.healthChecks = null;
          S.healthAgain = true;
          await loadHealthCheck();
        }),
    );
  }
  if (d.leftover) {
    S.leftoverKeep = new Set();
    return drawLeftover();
  }
  if (d.logo) return removeLeftover();
  if (d.mfnet) {
    S.moveFix.net = d.mfnet;
    const c = S.recommended?.find((x) => x.id === "move-network")?.choices?.find((x) => x.value === d.mfnet);
    // A network that also carries storage starts with the limit on.
    if (c?.storage) Object.assign(S.moveFix, { limitOn: true, speed: S.moveFix.speed === "50" ? "250" : S.moveFix.speed });
    return drawMoveFix();
  }
  if (d.mfgo) return applyMoveFix();
  if (d.setsw) {
    const s = S.recommended?.find((x) => x.id === d.setsw);
    if (!s) return;
    return askSetting(s.id, !s.on, S.setChoice[s.id] ?? s.choice ?? "");
  }
  if (d.setagain) {
    S.recommended = null;
    drawSettings();
    return loadSettings();
  }
  if (d.hcx) {
    hcSaveDismissed([...hcDismissed(), d.hcx]);
    return drawHealthCheck();
  }
  if (d.hcback) {
    hcSaveDismissed([]);
    return drawHealthCheck();
  }
  if (d.haswitch) return askHa(Number(d.haswitch));
  if (d.haoff) {
    const g = (S.haList ?? []).find((x) => x.id === Number(d.haoff));
    if (!g) return;
    return confirmAction(`Stop protecting ${g.name}?`, `HA won't restart ${g.name} on another node any more if ${g.node} fails. It keeps running where it is.`, "Stop protecting", () =>
      runAction("ha-unprotect", g.node, `Stop protecting ${g.name}`, { id: g.id }, () => loadSettings()),
    );
  }
  if (d.harecover) return askHaRecover(Number(d.harecover), d.hanode);
  if (d.haeject) {
    closeDialog();
    S.sel = Number(d.haeject);
    S.tab = "settings";
    return renderDetail();
  }
  if (d.alsetup) return openAlertsSetup();
  if (d.algo) return saveAlerts();
  if (d.altest) return sendAlertTest();
  if (d.alyes) return confirmAlerts(true);
  if (d.alno) return confirmAlerts(false);
  if (d.emconnect) return connectOutlook();
  if (d.emcancel) return cancelOutlook();
  if (d.aloff)
    return confirmAction(
      "Turn off alerts?",
      `BossMox removes the alert target and rule it added in Proxmox. Anything set up outside BossMox stays.${S.email?.account ? ` BossMox also forgets the Outlook sign-in for ${S.email.account}.` : ""}`,
      "Turn off",
      () => runAction("alerts-remove", onlineNodes()[0], "Turning off alerts", {}, () => loadSettings()),
    );
  if (d.tbsetup) return openTieBreakerSetup();
  if (d.tbgo) return startTieBreaker();
  if (d.tbwatch) return watchTieBreaker();
  if (d.tbconsole) return openTieBreakerConsole();
  if (d.tbverify) return verifyTieBreaker();
  if (d.tbcopy) {
    const text = (S.tieBreaker?.view?.lines ?? []).join("\n");
    navigator.clipboard?.writeText(text).then(
      () => {
        e.target.textContent = "Copied";
      },
      () => {
        e.target.textContent = "Select and copy";
      },
    );
    return;
  }
  if (d.hbsetup) return openHeartbeatSetup();
  if (d.hbgo) return startHeartbeat();
  if (d.hbwatch) return watchHeartbeat();
  if (d.hcagain) {
    S.healthChecks = null;
    S.healthAgain = true;
    drawHealthCheck();
    return loadHealthCheck();
  }
  if (d.hcupdates) {
    openWin("monitor");
    pickServer(d.hcupdates);
    S.serverTab = "updates";
    return renderServerDetail();
  }
  if (d.hcadd) {
    openWin("storage");
    return askSetup();
  }
  if (d.hcstore !== undefined) {
    if (d.hcstore) S.storeNode = d.hcstore;
    openWin("storage");
    return drawStore();
  }
  if (d.hcboot) {
    const ids = d.hcboot.split(",").map(Number);
    const names = ids.map((id) => S.data?.vms.find((v) => v.id === id)?.name).filter(Boolean);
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
  if (d.snapfix) {
    const v = S.data?.vms.find((g) => g.id === +d.snapfix);
    if (!v) return;
    return confirmAction(
      `Make snapshots work for ${v.name}?`,
      `BossMox converts ${v.name}'s disks to a format that can be snapshotted, on the same storage. It takes about a minute for every few GB, and ${v.name} stays shut down until it's done. Make a backup first if it holds anything you can't lose.`,
      "Convert its disks",
      () =>
        runAction("snapshot-fix", v.node, `Converting ${v.name}'s disks`, { ...guestBody(v), confirm: String(v.id) }, async () => {
          delete S.snapSupport[v.id];
          await refresh();
          await checkSnapshots(v);
          renderDetail();
        }),
    );
  }
  if (d.agenton) {
    const v = S.data?.vms.find((g) => g.id === +d.agenton);
    if (!v) return;
    return confirmAction(
      `Turn on the guest agent setting for ${v.name}?`,
      `It takes effect after ${v.name} is shut down and started again. The agent itself still has to be installed inside it.`,
      "Turn it on",
      () => runAction("guest-settings", v.node, `Saving ${v.name}`, { ...guestBody(v), changes: { agent: true } }, refresh),
    );
  }
  if (d.poolopen) {
    S.openPools ??= new Set();
    const key = `${S.storeNode}/${d.poolopen}`;
    if (S.openPools.has(key)) S.openPools.delete(key);
    else S.openPools.add(key);
    return drawStore();
  }
  if (d.itemdelete) return askItemDelete(d.itempool, d.itemdelete);
  if (d.itemupload) {
    const node = S.storeNode;
    return askUpload(node, [d.itemupload], () => loadStorageMap(node));
  }
  if (d.noplace && S.noPlace) {
    const { id, uses } = S.noPlace;
    return runAction("storage-edit", onlineNodes()[0], `Letting ${id} hold more`, { id, uses }, afterStorage);
  }
  if (d.stremove) return askRemoveStorage(d.stremove);
  if (d.stremovego) {
    t.disabled = true;
    return runAction("storage-remove", onlineNodes()[0], `Removing ${d.stremovego}`, { id: d.stremovego, confirm: d.stremovego }, afterStorage);
  }
  if (d.diskhealth) return showDiskHealth(d.diskhealth);
  if (d.diskwipe) return askWipe(d.diskwipe);
  if (d.diskwipego) {
    t.disabled = true;
    const node = S.storeNode;
    return runAction("disk-wipe", node, `Wiping ${S.editDisk}`, { disk: S.editDisk, confirm: "erase" }, async () => {
      await loadDisks(node);
      await loadStorageMap(node);
    });
  }
  if (d.diskmake) return askMakeStorage();
  if (d.mkgo) return makeStorage();
  if (d.jobsave) return saveSchedule();
  if (d.jobtoggle) return toggleSchedule(d.jobtoggle);
  if (d.jobdelete) return askScheduleDelete(d.jobdelete);
  if (d.power) return askPower(d.power, d.guest ? +d.guest : S.sel);
  if (d.diskgrow) return askGrow(d.diskgrow);
  if (d.growgo) return growDisk();
  if (d.diskadd) return askAddDisk();
  if (d.diskaddgo) return addDisk();
  if (d.diskremove) return askRemoveDisk(d.diskremove);
  if (d.diskremovego) {
    t.disabled = true;
    return removeDisk(d.diskremovego);
  }
  if (d.nicadd) return askAddNic();
  if (d.nicaddgo) return addNic();
  if (d.nicremove) return askRemoveNic(d.nicremove);
  if (d.addrchange) return askAddress(d.addrchange);
  if (d.addrgo) return changeAddress(d.addrgo);
  if (d.clone) return askClone(+d.clone);
  if (d.clonego) return cloneGuest(+d.clonego);
  if (d.maketemplate) return askTemplate(+d.maketemplate);
  if (d.templatego) {
    t.disabled = true;
    return makeTemplate(+d.templatego);
  }
  if (d.discupload) return askUpload(S.createFor.server, S.createPlan?.mediaStorages ?? [], () => loadCreate(S.createFor.server, S.createFor.kind));
  if (d.uploadgo) return startUpload();
  if (d.tmpladd) return askDownloadTemplate();
  if (d.tmplgo) return downloadTemplate();
  if (d.snaptake) return askSnapshot();
  if (d.snapsave) return saveSnapshot();
  if (d.snaprestore) return askRestore(d.snaprestore);
  if (d.snapback) {
    t.disabled = true;
    return doRestore(d.snapback);
  }
  if (d.snapdelete) return askDeleteSnapshot(d.snapdelete);
  if (d.move) return startMove(+d.move);
  if (d.movego) {
    const { v } = S.move;
    const target = $("#mtarget").value;
    S.move = null;
    return runAction("move-guest", v.node, `Moving ${v.name} to ${target}`, { guest: String(v.id), name: v.name, type: v.type, target, confirm: String(v.id) }, () => refresh());
  }
  if (d.rolling) return openRunStart("update");
  if (d.pvenote) return d.pvenote === "ended" ? openWin("health") : openRunStart("update");
  if (d.upgrade) return openUpgrade();
  if (d.help && d.helpat) return toggleHelp(d.helpat);
  if (d.helpdoc) return drawHelpApp(d.helpdoc);
  if (d.helpapp) {
    closeDialog();
    S.helpDoc = d.helpapp;
    openWin("help");
    return drawHelpApp(d.helpapp);
  }
  if (d.upgradecheck) return startUpgradeCheck();
  if (d.runupgrade) return openRunStart("upgrade");
  if (d.runupgradeone) return openRunStart("upgrade", "", d.runupgradeone);
  if (d.upfix === "lvm") return askLvmFix();
  if (d.uppin) return askPin(d.uppin);
  if (d.upsrcback) return askSourcesBack(d.upsrcback);
  // One path for upgrading a node (ADR 0044): a node a stopped run left switched is finished by a run of one node.
  if (d.upnode) return openRunStart("upgrade", "", d.upnode);
  if (d.upsrcbackgo) return runUpgradeFix("upgrade-sources-undo", d.upsrcbackgo, { confirm: $("#rname").value.trim() }, `Putting the old sources back on ${d.upsrcbackgo}`, false);
  if (d.uplvmgo) return runUpgradeFix("upgrade-fix-lvm", onlineNodes()[0], { confirm: $("#rname").value.trim() }, "Turning off autoactivation on every node", true);
  if (d.uppingo) return runUpgradeFix("upgrade-pin", d.uppingo, { confirm: $("#rname").value.trim() }, `Pinning port names on ${d.uppingo}`, false);
  if (d.runstart) {
    t.disabled = true;
    return startRun();
  }
  if (d.runagain) {
    const [, kind, server, only, keep] = d.runagain.split(":");
    return openRunStart(kind, server, only, keep ? Number(keep) : undefined);
  }
  if (d.runopen) return openRun();
  if (d.runclose) {
    S.runView = (S.runView ?? 0) + 1;
    return closeDialog();
  }
  // The move speed limit lives in Settings: the run window closes first, the run carries on (ADR 0045, A8).
  if (d.runsettings) {
    S.runView = (S.runView ?? 0) + 1;
    closeDialog();
    return openWin("settings");
  }
  if (d.runstop) {
    t.disabled = true;
    // Any node's name will do: while every node restarts there may be no online one (design review M6).
    return post("api/action/run-stop", { server: onlineNodes()[0] ?? S.data?.nodes?.[0]?.name ?? "" })
      .then(async (res) => (res.ok ? null : Promise.reject(new Error((await res.json()).error))))
      .catch((err) => dialog(`<h3>It didn't stop</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`));
  }
  if (d.movestop) {
    t.disabled = true;
    return stopMoves(d.movestop).catch((err) => dialog(`<h3>The moves didn't stop</h3><p class="loginerr">${esc(err.message)}</p>${closeRow}`));
  }
  if (d.backup) {
    const server = d.backup;
    const ids = (S.restart?.guests ?? []).map((v) => v.id).join(",");
    const storage = $("#rstore").value;
    return confirmAction(
      `Back up ${S.restart.guests.length} on ${server}?`,
      `This saves a copy to ${storage}. They stay running, though they may feel slower while it runs.`,
      `Back up to ${storage}`,
      () => runAction("back-up-guests", server, `Backing up ${server}`, { guests: ids, storage }, () => openRunStart(S.runStart?.kind === "shutdown" ? "shutdown" : "restart", server)),
    );
  }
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
  if (d.channelall === "free") return freeChannelEverywhere();
  if (d.check) {
    const server = d.check;
    return confirmAction(`Check ${server} for updates?`, "This only looks for new updates. It doesn't install anything.", `Check ${server}`, () =>
      runAction("check-updates", server, `Checking ${server} for updates`),
    );
  }
  // Install updates on one node is a run of that node alone (ADR 0045): moves, install, restart if needed, guests home.
  if (d.install) return openRunStart("update", "", d.install);
  // Proxmox's updater window, only where the run can't be used (Rocky 2026-12-03: "keep it for those two cases").
  // The restart a one-node update left (ADR 0045): its own confirm, saying BossMox goes away with the node (R15).
  if (d.rebootnow) return confirmRestartNow(d.rebootnow);
  if (d.rebootgo) return runAction("restart-now", d.rebootgo, `Restarting ${d.rebootgo}`, { confirm: "reboot" }, () => refresh());
  if (d.startleft) {
    const server = d.startleft;
    const l = S.moves?.leftOff?.[server];
    if (!l) return;
    return confirmAction(
      `Start ${l.guests.length === 1 ? l.guests[0].name : `these ${l.guests.length} guests`}?`,
      `${l.guests.map((g) => g.name).join(", ")} on ${server}. Each is started and BossMox waits until Proxmox shows it running.`,
      "Start",
      () => runAction("start-left-off", server, "Starting", { confirm: server }, () => refresh()),
    );
  }
  if (d.updaterwin) {
    const server = d.updaterwin;
    return confirmAction(
      `Open Proxmox's updater on ${server}?`,
      "It opens the node's own console, where you log in at its prompt and install by hand. It installs only: it doesn't move any guests off the node, and it doesn't restart it. Anything that needs a restart waits until you restart the node yourself.",
      `Open the updater for ${server}`,
      () => openTerminal(server),
    );
  }
  if (d.servertab) {
    S.serverTab = d.servertab;
    return renderServerDetail();
  }
  if (d.vm) {
    S.sel = +d.vm;
    S.tab = "overview";
    S.filter = "all";
    // Shown in the list too, whatever node or type was picked. Not saved: the stored type is used again on the next page load.
    S.vmNode = "";
    S.vmType = "all";
    S.q = "";
    openWin("vms");
    return render("vms");
  }
  if (d.pick) {
    S.sel = +d.pick;
    S.tab = "overview";
    renderList();
    return renderDetail();
  }
  if (d.filter) {
    S.filter = d.filter;
    return refilter();
  }
  if (d.tab) {
    S.tab = d.tab;
    return renderDetail();
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "setupconfirm") $("#setupgo").disabled = e.target.value.trim().toLowerCase() !== "erase";
  if (e.target.id === "pooldelconfirm") $("#pooldelgo").disabled = e.target.value.trim() !== S.poolDelete;
  if (e.target.id === "setupname" && S.setup) {
    S.setup.name = e.target.value.trim();
    S.setup.named = true;
  }
});

document.addEventListener("change", (e) => {
  if (e.target.dataset?.lokeep !== undefined) {
    S.leftoverKeep ??= new Set();
    if (e.target.checked) S.leftoverKeep.delete(e.target.dataset.lokeep);
    else S.leftoverKeep.add(e.target.dataset.lokeep);
    return drawLeftover();
  }
  if (e.target.id === "mflimit" || e.target.id === "mfspeed") {
    if (e.target.id === "mflimit") S.moveFix.limitOn = e.target.checked;
    else S.moveFix.speed = e.target.value;
    return drawMoveFix();
  }
  if (e.target.dataset?.setpick) {
    const id = e.target.dataset.setpick;
    S.setChoice[id] = e.target.value;
    // Already on: a new pick is a change of its own, so it asks too. Off: it's what the switch will use.
    if (S.recommended?.find((x) => x.id === id)?.on) askSetting(id, true, e.target.value);
    return;
  }
  if (e.target.id === "vmnode") {
    S.vmNode = e.target.value;
    return refilter();
  }
  if (e.target.id === "vmtype" || e.target.id === "vmsort") {
    if (e.target.id === "vmtype") S.vmType = e.target.value;
    else S.vmSort = e.target.value;
    saveGuestListPref(e.target.id === "vmtype" ? "type" : "sort", e.target.value);
    return refilter();
  }
  if (e.target.id === "alkind") return openAlertsSetup(e.target.value);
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
  if (e.target.dataset?.bkwarn) {
    const line = e.target.closest("#dialog")?.querySelector(".warnline");
    if (line) line.textContent = backupWarning(e.target.dataset.bkwarn, e.target.value);
  }
  if (e.target.dataset?.setupdisk && S.setup) {
    if (e.target.checked) S.setup.devices.add(e.target.dataset.setupdisk);
    else S.setup.devices.delete(e.target.dataset.setupdisk);
  }
  if (e.target.closest?.("#setform")) settingsTouched();
  if (e.target.id === "stnode") {
    S.storeNode = e.target.value;
    drawStore();
    loadDisks(S.storeNode);
    loadStorageMap(S.storeNode);
  }
  if (e.target.id === "sharekind") $("#smbfields").hidden = e.target.value !== "smb";
  if (e.target.id === "mkkind" || e.target.closest?.("#mkdisks")) drawMakeChoices();
  if (e.target.id === "tlshow") {
    S.tlShow = e.target.value;
    drawTaskLog();
  }
  if (e.target.id === "ckind" || e.target.id === "cserver") loadCreate($("#cserver").value, $("#ckind").value);
});

document.addEventListener("input", (e) => {
  if (e.target.id === "rname") {
    $("#rgo").disabled = e.target.value.trim().toLowerCase() !== (e.target.dataset.word ?? "reboot");
  }
  if (e.target.closest?.("#setform")) settingsTouched();
  if (e.target.id === "tlq") {
    S.tlQ = e.target.value;
    drawTaskLog();
  }
  if (e.target.id === "vmq") {
    S.q = e.target.value;
    refilter();
  }
});
