/* Proxmox upgrades: the check, its fixes and the upgrade itself. */
import { $, esc } from "../core/dom.js";
import { post, signal } from "../core/api.js";
import { closeRow, dialog } from "../core/dialog.js";
import { showLogin } from "../core/session.js";
import { currentRun, onlineNodes } from "../core/live.js";
import { upSteps } from "./run-view.js";
import { setServerNow } from "./wait-bar.js";
import { helpBox, helpButton, helpIsOpen } from "./help-buttons.js";
import { onClick } from "../core/events.js";

/** What this module remembers while the page is open. */
const my = {};

/*
 * Getting ready to upgrade Proxmox (ADR 0042): Proxmox's own checker on every node, read and explained, beside
 * BossMox's own checks. Nothing is changed on the nodes.
 */
const UP_HANDLING = {
  blocks: ["bad", "Fix first"],
  fix: ["warn", "BossMox can fix this"],
  bossmox: ["ok", "BossMox takes care of it"],
  advice: ["off", "Good to know"],
};

export const upgrading = (u) => Object.values(u?.upgrades ?? {}).some((j) => !j.finishedAt);

/** What a node runs now: an upgrade since the check (one node, or a cluster run) beats what the check read. */
function nowOn(n, up, checkedAt) {
  // Only an upgrade that ended after the check is newer than what the check read: an old run's record stays on disk.
  const since = (at) => (at ?? Number.POSITIVE_INFINITY) > (checkedAt ?? 0);
  const ran = since(currentRun()?.finishedAt) && currentRun()?.nodes?.find((x) => x.name === n.node && x.phase === "done" && x.upgrade?.version);
  return (up?.phase === "done" && since(up.finishedAt) && up.version) || ran?.upgrade?.version || n.version;
}

/** Upgrade this node (ADR 0044): offered when the cluster is ready, nothing else runs, and this node isn't on the new version. */
function canUpgradeOne(u, n, up, src) {
  if (!u.ready || u.running || upgrading(u) || currentRun()?.running || src?.backup) return false;
  const major = Number.parseInt(nowOn(n, up, u.checkedAt) ?? "", 10);
  return Number.isFinite(major) && major < Number(u.to);
}

export function upgradeBody(u) {
  if (!u.checkedAt && !u.running) return `<p>BossMox runs Proxmox's own upgrade checker on every node, one at a time, and explains what it finds. It only reads: nothing on the nodes changes.</p>`;
  if (u.running) return `<p>Running Proxmox's checker on each node. This takes about a minute per node.</p>`;
  const verdict = u.ready
    ? `<p class="okline">Nothing stands in the way of upgrading to Proxmox VE ${esc(String(u.to))}.</p>`
    : `<p class="loginerr">${u.blocking === 1 ? "One thing has" : `${u.blocking} things have`} to be fixed before upgrading${u.to ? ` to Proxmox VE ${esc(String(u.to))}` : ""}.</p>`;
  const nodeBlock = (n) => {
    const counts = n.counts
      ? `${n.counts.passed} passed, ${n.counts.warnings} ${n.counts.warnings === 1 ? "warning" : "warnings"}, ${n.counts.failures} ${n.counts.failures === 1 ? "failure" : "failures"}`
      : "";
    const items = n.items
      .map((i, idx) => {
        const [tone, words] = UP_HANDLING[i.handling] ?? UP_HANDLING.advice;
        const at = `${n.node}:${idx}`;
        return `<div class="snap"><div><span class="dot ${tone}"></span><b>${esc(i.title)}</b> <span class="rec${tone === "ok" ? " ok" : ""}">${esc(words)}</span>${helpButton(i.help, at, i.title)}${i.detail ? `<small>${esc(i.detail)}</small>` : ""}${helpIsOpen(at) ? helpBox(i.help) : ""}${i.fixId === "lvm-autoactivation" ? `<div class="actions"><button class="btn" data-upfix="lvm">Turn it off</button></div>` : ""}${i.original && i.original !== i.title ? `<details class="hbdetails"><summary>Proxmox's words</summary><pre class="meta">${esc(i.original)}</pre></details>` : ""}</div></div>`;
      })
      .join("");
    const pin = u.fixes?.pins?.[n.node];
    const pinWords = !pin
      ? "Before this node restarts for the upgrade, BossMox pins its port names, so a new kernel can't rename them."
      : !pin.ok
        ? `Pinning didn't work: ${pin.error}`
        : pin.already
          ? "Every port already has a fixed name, so a new kernel can't rename them."
          : `Pinned: ${pin.renames.map((r) => `${r.from} becomes ${r.to}`).join(", ")}, at the next restart.${pin.kept?.length ? ` ${pin.kept.map((k) => k.name).join(", ")} ${pin.kept.length === 1 ? "keeps its name" : "keep their names"}: another file already fixes ${pin.kept.length === 1 ? "it" : "them"}.` : ""}`;
    const up = u.upgrades?.[n.node];
    const upWords = up
      ? up.phase === "done"
        ? `<div class="snap"><div><span class="dot ok"></span><b>Upgraded to Proxmox VE ${esc(up.version ?? String(up.to))}</b><small>Running kernel ${esc(up.kernel ?? "unknown")}.${up.keptConfig?.length ? ` These config files had been changed, so they were kept, with the new version beside each as .dpkg-dist: ${esc(up.keptConfig.join(", "))}.` : ""}${up.freeChannel?.turnedOff?.length ? ` It stays on the free update channel: BossMox turned off the paid source the upgrade added (${esc(up.freeChannel.turnedOff.join(", "))}).` : ""}${up.freeChannel?.note ? ` ${esc(up.freeChannel.note)}` : ""}</small></div></div>`
        : up.phase === "failed"
          ? `<div class="snap"><div><span class="dot bad"></span><b>The upgrade stopped</b><small>${esc(up.error ?? "")}</small></div></div>`
          : `<div class="snap"><div><span class="dot warn"></span><b>Upgrading to Proxmox VE ${esc(String(up.to))}</b><small>You can close this window; the upgrade carries on.</small>${upSteps(up, n.node)}</div></div>`
      : "";
    const src = u.sources?.[n.node];
    const srcErr = src?.error ? `<p class="loginerr">${esc(src.error)}</p>` : "";
    const srcBack = src?.backup && !src.switchedAt ? `<div class="actions"><button class="btn" data-upsrcback="${esc(n.node)}">Put the old sources back</button></div>` : "";
    const srcWords = upWords
      ? `${upWords}${up?.phase === "failed" && src?.backup ? `${srcErr}<div class="actions"><button class="btn" data-upsrcback="${esc(n.node)}">Put the old sources back</button></div>` : ""}`
      : src?.backup && !src.switchedAt
        ? `${srcErr}${srcBack}`
        : src?.backup
          ? `<div class="snap"><div><span class="dot warn"></span><b>Update sources switched to the next release</b><small>Normal updates are held for this node until it's upgraded or the old sources are back.${src.others?.length ? ` Left as they were: ${esc(src.others.map((o) => o.uri).join(", "))}.` : ""}</small></div><div class="actions"><button class="btn primary" data-upnode="${esc(n.node)}">Upgrade to Proxmox VE ${esc(String(u.to ?? ""))}</button><button class="btn" data-upsrcback="${esc(n.node)}">Put the old sources back</button></div></div>${srcErr}`
          : src?.error
            ? `<p class="loginerr">${esc(src.error)}</p>`
            : "";
    return `<div class="restartlist"><div class="snap"><div><b>${esc(n.node)}</b><small>${nowOn(n, up, u.checkedAt) ? `Proxmox VE ${esc(nowOn(n, up, u.checkedAt))}` : "Version unknown"}${counts ? `. Checker: ${esc(counts)}` : ""}</small><small>${esc(pinWords)}${helpButton("upgrade-port-names", `${n.node}:pin`, "Pinning the port names")}</small></div>${!pin?.ok || canUpgradeOne(u, n, up, src) ? `<div class="actions">${canUpgradeOne(u, n, up, src) ? `<button class="btn" data-runupgradeone="${esc(n.node)}">Upgrade this node</button>` : ""}${!pin?.ok ? `<button class="btn" data-uppin="${esc(n.node)}">Pin port names now</button>` : ""}</div>` : ""}</div>${helpIsOpen(`${n.node}:pin`) ? helpBox("upgrade-port-names") : ""}${n.error ? `<p class="loginerr">${esc(n.error)}</p>` : ""}${srcWords}${items || (n.error ? "" : `<p class="meta">Nothing to look at on this node.</p>`)}</div>`;
  };
  const lvm = u.fixes?.lvm;
  const lvmWords = lvm
    ? `<details class="hbdetails" ${lvm.every((r) => r.ok) ? "" : "open"}><summary>${lvm.every((r) => r.ok) ? "Autoactivation was turned off" : "Turning off autoactivation didn't finish"}</summary><pre class="meta">${esc(lvm.map((r) => `${r.node}\n${r.lines.join("\n")}`).join("\n\n"))}</pre></details>`
    : "";
  return `${verdict}${lvmWords}${u.nodes.map(nodeBlock).join("")}<p class="meta">Checked ${esc(new Date(u.checkedAt).toLocaleString())}.</p>`;
}

export async function openUpgrade() {
  let u;
  try {
    u = await signal("api/upgrade");
    setServerNow(u.now);
  } catch (err) {
    if (err.message === "signed out") return;
    return dialog(`<h3>Upgrade Proxmox</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  drawUpgrade(u);
  if (u.running || upgrading(u)) followUpgradeCheck();
}

function drawUpgrade(u) {
  my.upgradeView = u;
  dialog(`<h3>Get ready to upgrade${u.to ? ` to Proxmox VE ${esc(String(u.to))}` : " Proxmox"}</h3>
    <div id="upbody">${upgradeBody(u)}</div>
    <div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn${u.ready ? "" : " primary"}" data-upgradecheck="1" ${u.running ? "disabled" : ""}>${u.checkedAt ? "Check again" : "Run the checker"}</button>${u.ready && !u.running && !currentRun()?.running ? `<button class="btn primary" data-runupgrade="1">Upgrade all nodes</button>` : ""}</div>`);
}

export async function startUpgradeCheck() {
  try {
    const res = await post("api/action/upgrade-check", { server: onlineNodes()[0] });
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) return dialog(`<h3>The checker didn't start</h3><p class="loginerr">${esc((await res.json()).error)}</p>${closeRow}`);
  } catch (err) {
    return dialog(`<h3>The checker didn't start</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  drawUpgrade({ running: true, nodes: [], checkedAt: null, to: null });
  followUpgradeCheck();
}

export function askLvmFix() {
  dialog(`<h3>Turn off autoactivation for existing disks?</h3>
    <p>BossMox runs Proxmox's own command on every node, one at a time: <code>pve-lvm-disable-autoactivation</code>. It changes one setting on each existing VM disk, so a node only opens a disk when a guest there needs it. Disks on shared storage are changed once. It creates no disks and moves no data; running VMs and HA aren't affected.</p>
    <p class="meta">Proxmox strongly recommends this for LVM storage shared between nodes. Proxmox VE 9 makes new disks this way.</p>
    <label class="field restartname"><span>Type confirm to turn it off on every node</span><input id="rname" data-word="confirm" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" id="rgo" data-uplvmgo="1" disabled>Turn it off</button></div>`);
  $("#rname").focus();
}

export function askPin(node) {
  dialog(`<h3>Pin the port names on ${esc(node)}?</h3>
    <p>BossMox runs Proxmox's <code>pve-network-interface-pinning</code> on ${esc(node)}. Each network port gets a fixed name (nic0, nic1 and so on), and the network settings, firewall and SDN settings are changed to match. Nothing changes until ${esc(node)} restarts.</p>
    <p class="meta">BossMox does this anyway before it restarts a node for the upgrade. Doing it now means the restart after the next update already uses the new names, and you can see the result before upgrading.</p>
    <label class="field restartname"><span>Type ${esc(node)} to confirm</span><input id="rname" data-word="${esc(node.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" id="rgo" data-uppingo="${esc(node)}" disabled>Pin port names</button></div>`);
  $("#rname").focus();
}

export function askSourcesBack(node) {
  dialog(`<h3>Put the old update sources back on ${esc(node)}?</h3>
    <p>BossMox restores the copy of ${esc(node)}'s sources it saved before switching them, and refreshes the package lists. Nothing is installed or removed.</p>
    <label class="field restartname"><span>Type ${esc(node)} to confirm</span><input id="rname" data-word="${esc(node.toLowerCase())}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" id="rgo" data-upsrcbackgo="${esc(node)}" disabled>Put them back</button></div>`);
  $("#rname").focus();
}

export async function runUpgradeFix(action, node, body, words, checkAfter) {
  dialog(`<h3>${esc(words)}</h3><p>This can take a minute.</p>`);
  try {
    const res = await post(`api/action/${action}`, { server: node, ...body });
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error((await res.json()).error);
  } catch (err) {
    return dialog(
      `<h3>That didn't finish</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><div class="row-end"><button class="btn primary" data-upgrade="1">Back</button></div>`,
    );
  }
  if (checkAfter) return startUpgradeCheck();
  openUpgrade();
}

async function followUpgradeCheck() {
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    if (!$("#upbody")) return;
    const u = await signal("api/upgrade").catch(() => null);
    if (!u || !$("#upbody")) return;
    setServerNow(u.now);
    if (upgrading(u)) {
      $("#upbody").innerHTML = upgradeBody(u);
      continue;
    }
    if (!u.running) return drawUpgrade(u);
  }
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("upgrade", () => openUpgrade());
onClick("upgradecheck", () => startUpgradeCheck());
onClick("upfix", (d) => {
  if (d.upfix === "lvm") return askLvmFix();
});
onClick("uppin", (d) => askPin(d.uppin));
onClick("upsrcback", (d) => askSourcesBack(d.upsrcback));
onClick("upsrcbackgo", (d) => runUpgradeFix("upgrade-sources-undo", d.upsrcbackgo, { confirm: $("#rname").value.trim() }, `Putting the old sources back on ${d.upsrcbackgo}`, false));
onClick("uplvmgo", () => runUpgradeFix("upgrade-fix-lvm", onlineNodes()[0], { confirm: $("#rname").value.trim() }, "Turning off autoactivation on every node", true));
onClick("uppingo", (d) => runUpgradeFix("upgrade-pin", d.uppingo, { confirm: $("#rname").value.trim() }, `Pinning port names on ${d.uppingo}`, false));

/** The upgrade check the dialog shows, so a ? can draw it again. */
export const upgradeShown = () => my.upgradeView;
