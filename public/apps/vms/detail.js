/* VMs and Containers: one guest's page. */
import { haBadge, loadHaNotice } from "../../features/ha.js";
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { when } from "../../core/format.js";
import { signal } from "../../core/api.js";
import { loadUsage, usagePane } from "../../features/usage.js";
import { dotClass, selected, stateWord, typeIcon } from "./list.js";
import { haRow } from "./ha.js";
import { addrWords } from "./hardware.js";
import { deviceSections, spiceDisplay } from "./devices.js";
import { replicationSection } from "./replication.js";
import { checkSnapshots } from "./lifecycle.js";
import { discSection, loadAdvanced, loadCpuTypes, loadWaiting, settingsPane, waitingWords } from "./settings.js";
import { guestTypeWord } from "../../features/guest-list.js";
import { cluster, refresh } from "../../core/live.js";
import { onClick } from "../../core/events.js";
import { confirmAction } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { my } from "./state.js";
import { guestBody } from "../../features/forms.js";
import { closeMenu, divider, entry, keepMenus, menu } from "../../core/menu.js";

export function renderDetail() {
  const box = $("#vmdetail");
  if (!box) return;
  const v = selected();
  if (!v) {
    box.innerHTML = `<p class="empty">${cluster()?.vms.length ? "Pick a VM or container to see its details." : "There are no VMs or containers yet."}</p>`;
    closeMenu();
    return;
  }
  box.innerHTML = `
    <div class="head"><div><h2>${esc(v.name)}</h2>
      <div class="state">${typeIcon(v, false)}${guestTypeWord(v)}</div>
      <div class="state"><span class="dot ${dotClass(v)}"></span>${esc(stateWord(v))}${haBadge(v.ha)}</div></div>
      <div class="actions">${headActions(v)}</div></div>
    <div id="vmwaiting">${waitingWords(v)}</div>
    <div class="tabs" role="tablist">${[["overview", "Overview"], ["hardware", "Hardware"], ...(v.template ? [] : [["snapshots", "Snapshots"]]), ["settings", "Settings"]].map(([k, l]) => `<button role="tab" aria-selected="${my.tab === k}" class="${my.tab === k ? "on" : ""}" data-tab="${k}">${l}</button>`).join("")}</div>
    <div class="tabpane">${TAB[my.tab](v)}</div>`;
  keepMenus();
  if (my.tab === "snapshots") checkSnapshots(v);
  if (my.tab === "overview" && v.running) loadAddress(v);
  if (my.tab === "overview") loadUsage();
  if (my.tab === "overview" && v.ha) loadHaNotice(v, "#hanotice");
  // A TPM or EFI disk added on Hardware waits for a restart too: the box above says so, with HA's buttons (review 0.3.9 O).
  if (my.tab === "hardware" && v.running) loadWaiting(v);
  if (my.tab === "settings") {
    loadCpuTypes(v.node);
    loadAdvanced(v.type);
    loadWaiting(v);
  }
}

/**
 * The header's buttons (0.3.11): at most four, the rest in menus. Every entry is the button it was before, with the same
 * data-<key>, so it runs the same code and the server's checks are unchanged.
 */
export function headActions(v, nodes = cluster()?.nodes.length ?? 0) {
  const id = v.id;
  const vm = v.type === "qemu";
  // A menu's id carries the guest's, so the memory of an open menu never follows the person to another guest.
  const m = (name) => `${name}-${id}`;
  const btn = (label, attrs, primary = false) => `<button class="btn${primary ? " primary" : ""}" ${attrs}>${label}</button>`;
  const consoleBtn =
    vm && !v.paused && spiceDisplay(v)
      ? menu(m("vmconsole"), "Console", [entry("Console", { console: id }), entry("SPICE viewer", { spice: id })])
      : `<button class="btn" data-console="${id}">Console</button>`;
  const forceOff = entry("Force off", { power: "stop" }, { danger: true });
  const more = [];
  if (!v.template) more.push(entry("Clone", { clone: id }));
  if (nodes > 1 && !v.template) more.push(entry("Move", { move: id }));
  if (vm && !v.template)
    more.push(
      v.running
        ? entry("Boot menu", {}, { why: "The machine has to be powered off to access this menu." })
        : v.hibernated
          ? entry("Boot menu", {}, { why: "Starting a hibernated VM resumes it, so there is no menu. Resume it and shut it down first." })
          : entry("Boot menu", { bootmenu: id }),
    );
  if (!v.template) more.push(entry("Make template", { maketemplate: id }));
  more.push(...(more.length ? [divider] : []), entry("Delete", { guestdelete: id }, { danger: true }));
  const moreMenu = menu(m("vmmore"), "More", more);
  if (v.template) return `<button class="btn primary" data-clone="${id}">New from template</button>${moreMenu}`;
  if (v.paused) return `<button class="btn primary" data-power="resume">Resume</button><button class="btn" data-console="${id}">Console</button>${menu(m("vmpower"), "Power", [forceOff])}${moreMenu}`;
  if (v.running)
    return (
      consoleBtn +
      `<button class="btn" data-power="shutdown">Shut down</button>` +
      menu(m("vmpower"), "Power", [entry("Restart", { power: "reboot" }), ...(vm ? [entry("Pause", { power: "suspend" }), entry("Hibernate", { power: "hibernate" })] : []), divider, forceOff]) +
      moreMenu
    );
  return `<button class="btn primary" data-power="start">${v.hibernated ? "Resume" : "Start"}</button>${moreMenu}`;
}

const TAB = {
  overview: (v) => `
    ${v.issues.map((i) => `<div class="advice"><div><b>${esc(i.title)}</b>${esc(i.detail)}</div></div>`).join("")}
    <div class="facts">
      <div class="fact"><label>Processor</label><b>${v.cpuPct}% busy</b><div class="meter"><i style="width:${Math.min(v.cpuPct, 100)}%"></i></div></div>
      <div class="fact"><label>Memory</label><b>${v.memUsedGb} of ${v.memTotalGb} GB</b><div class="meter"><i style="width:${v.memTotalGb ? Math.min((v.memUsedGb / v.memTotalGb) * 100, 100) : 0}%"></i></div></div>
      <div class="fact"><label>Disk size</label><b>${v.diskGb} GB</b></div>
    </div>
    <dl class="plain">
      <dt>Type</dt><dd>${esc(v.kind)}</dd>
      <dt>Operating system</dt><dd>${esc(v.os)}</dd>
      <dt>Processor cores</dt><dd>${v.cores}</dd>
      ${v.running ? `<dt>Address</dt><dd id="vmaddr">${esc(addressWords(v))}</dd>` : ""}
      ${v.running && v.type === "qemu" ? `<div class="agentrows" id="vmagent">${agentHelp(v)}</div>` : ""}
      <dt>Starts at boot</dt><dd>${v.startsAtBoot ? "Yes" : "No"}</dd>
      <dt>Snapshots</dt><dd>${v.snapshots.length || "None"}</dd>
    </dl>
    ${v.template || (cluster()?.nodes.length ?? 0) < 2 ? "" : haRow(v)}
    ${v.template ? "" : usagePane(`guest:${v.node}:${v.type}:${v.id}`)}`,
  hardware: (v) => {
    const lock = v.template ? "" : "1";
    const disk = (d) =>
      `<div class="snap"><div>${d.boot ? "Boot disk" : d.mount ? esc(d.mount) : "Disk"}<small>${Number(d.sizeGb)} GB on ${esc(d.storage)}, ${esc(d.slot)}</small></div>${lock ? `<div class="actions">${v.type === "qemu" ? `<button class="btn" data-devopts="disk" data-slot="${esc(d.slot)}">Options</button>` : ""}<button class="btn" data-diskgrow="${esc(d.slot)}">Grow</button>${d.storage.startsWith("/") ? "" : `<button class="btn" data-diskmove="${esc(d.slot)}">Move</button>`}${v.type === "qemu" ? `<button class="btn" data-diskbus="${esc(d.slot)}">Change bus</button>` : ""}${d.boot ? "" : `${v.type === "qemu" ? `<button class="btn" data-diskdetach="${esc(d.slot)}">Detach</button>` : ""}<button class="btn" data-diskremove="${esc(d.slot)}">Remove</button>`}</div>` : ""}</div>`;
    const nic = (n) =>
      `<div class="snap"><div>${esc(n.bridge || "Not connected")}${n.vlan ? `, VLAN ${esc(n.vlan)}` : ""}<small>${v.type === "lxc" ? `${esc(addrWords(n))}, ` : ""}${esc(n.model)}, ${esc(n.mac)}</small></div><div class="actions">${lock && v.type === "qemu" ? `<button class="btn" data-devopts="nic" data-slot="${esc(n.slot)}">Change</button>` : ""}${lock && v.type === "lxc" ? `<button class="btn" data-addrchange="${esc(n.slot)}">Change address</button>` : ""}${lock && v.nics.length > 1 ? `<button class="btn" data-nicremove="${esc(n.slot)}">Remove</button>` : ""}</div></div>`;
    return `${v.configLoaded ? "" : `<p class="meta">Proxmox didn't return this guest's settings.</p>`}
      <div class="hwhead"><h3>Disks</h3>${lock ? `<button class="btn" data-diskadd="1">Add a disk</button>` : ""}</div>${v.disks.map(disk).join("") || `<p class="empty">No disks.</p>`}
      ${v.type === "qemu" ? discSection(v, lock) : ""}
      <div class="hwhead"><h3>Network</h3>${lock ? `<button class="btn" data-nicadd="1">Add a network card</button>` : ""}</div>${v.nics.map(nic).join("") || `<p class="empty">Not connected to a network.</p>`}
      ${
        v.type === "qemu"
          ? `<div class="hwhead"><h3>Passed-through devices ${helpAppLink("usb-and-pci-devices")}</h3>${lock ? `<span class="actions"><button class="btn" data-devadd="usb">Add a USB device</button><button class="btn" data-devadd="pci">Add a PCI device</button></span>` : ""}</div>${
              (v.passthrough ?? [])
                .map(
                  (d) =>
                    `<div class="snap"><div>${esc(d.mapping ?? (d.bus === "usb" ? "USB device" : "PCI device"))}<small>${d.mapping ? `${d.bus === "usb" ? "USB" : "PCI"}, named in Settings` : `${esc(d.raw)}: set straight on the node, so this VM can't move`}, ${esc(d.slot)}</small></div>${lock ? `<div class="actions"><button class="btn" data-devremove="${esc(d.slot)}">Remove</button></div>` : ""}</div>`,
                )
                .join("") || `<p class="empty">None.</p>`
            }`
          : ""
      }
      ${v.type === "qemu" ? cloudInitSection(v, lock) : ""}
      ${v.type === "qemu" && v.bootOrder ? bootSection(v, lock) : ""}
      ${v.type === "qemu" ? deviceSections(v, lock) : ""}
      ${v.running && lock ? `<p class="meta">It's running. Added disks usually appear right away, but some changes wait until it's shut down and started.</p>` : ""}`;
  },
  snapshots: (
    v,
  ) => `<div class="head"><p class="meta" style="margin-top:0">A snapshot saves ${esc(v.name)} as it is now, so you can go back to it later. It isn't a backup: it lives on the same disk.</p>
      ${my.snapSupport?.[v.id] === false ? "" : `<div class="actions"><button class="btn primary" data-snaptake="1">Take a snapshot</button></div>`}</div>
    ${my.snapSupport?.[v.id] === false ? snapshotAdvice(v) : ""}
    ${
      v.snapshots.length
        ? v.snapshots
            .map(
              (s) =>
                `<div class="snap"><div>${esc(s.name)}<small>${esc(s.description ? `${s.description}, ${when(s.takenAt)}` : when(s.takenAt))}</small></div><div class="actions"><button class="btn" data-snaprestore="${esc(s.name)}">Go back to this</button><button class="btn" data-snapnote="${esc(s.name)}">Note</button><button class="btn" data-snapdelete="${esc(s.name)}">Delete</button></div></div>`,
            )
            .join("")
        : my.snapSupport?.[v.id] === false
          ? ""
          : `<p class="empty">This ${v.type === "lxc" ? "container" : "VM"} has no snapshots yet.</p>`
    }
    ${replicationSection(v)}`,
  settings: (v) => settingsPane(v),
};

/** Redrawn only when it changes, so an opened explanation doesn't snap shut on the next address check. */
function drawAgentHelp(v) {
  const box = $("#vmagent");
  const html = agentHelp(v);
  if (box && box.dataset.drawn !== html) {
    box.innerHTML = html;
    box.dataset.drawn = html;
  }
}

function agentHelp(v) {
  const a = my.addresses?.[v.id];
  if (a?.known && a.inside) return insideHtml(v, a.inside);
  if (!a || a.known) return "";
  return `<dd class="agenthelp">${agentSetup(v)}</dd>`;
}

function agentSetup(v) {
  return `<details class="agentmore"><summary>How to set that up</summary><small>The guest agent is a small program inside the VM that tells Proxmox its address and lets it shut down cleanly. To install it: on Debian or Ubuntu, <code>apt install qemu-guest-agent</code>; on Windows, the guest tools on the virtio-win disc. ${v.agent ? "Its setting is already on here, so once it's installed it should show up within a minute." : `Its setting is off here too. Turning it on takes effect after ${esc(v.name)} is shut down and started again.`}</small>${v.agent ? "" : `<button class="linkbtn" data-agenton="${v.id}">Turn on the guest agent setting</button>`}</details>`;
}

function snapshotAdvice(v) {
  const fix = my.snapFix?.[v.id] ?? [];
  if (!fix.length) {
    // Storage on this node that can take snapshots is offered for each disk that's on storage that can't (ADR 0049).
    const move = (my.snapMove?.[v.id] ?? []).filter((slot) => v.disks.some((d) => d.slot === slot));
    const buttons = move.map((slot) => `<button class="btn" data-diskmove="${esc(slot)}" data-diskonly="snapshots">Move ${move.length > 1 ? esc(slot) : "it"}</button>`).join("");
    return `<div class="advice"><div><b>Snapshots aren't available for ${esc(v.name)}</b>The storage holding its disk can't take them. Backups still work.${move.length ? " Moving the disk to storage that can take them makes snapshots work." : ""}</div>${buttons}</div>`;
  }
  return `<div class="advice"><div><b>Snapshots aren't available for ${esc(v.name)} yet</b>Its disks are kept in a format that can't be snapshotted. BossMox can convert them where they are, which takes about a minute for every few GB. ${v.running ? "Shut it down first." : ""}</div><button class="btn" data-snapfix="${v.id}" ${v.running ? "disabled" : ""}>Make snapshots work</button></div>`;
}

/* Boot order (0.3.7): what the VM tries to start from, in order. */
export const bootWords = (v, slot) => {
  const d = v.bootOrder.devices.find((x) => x.slot === slot);
  const what = { disk: "disk", disc: "disc drive", network: "network card (PXE)", device: "passed-through device" }[d?.kind] ?? "device";
  return `${slot}, ${what}`;
};
function bootSection(v, lock) {
  const b = v.bootOrder;
  const list = b.order === null ? "Proxmox's old default: the first disk, then a disc, then the network" : b.order.length ? b.order.map((s) => bootWords(v, s)).join(", then ") : "Nothing is ticked";
  return `<div class="hwhead"><h3>Starts from ${helpAppLink("boot-order")}</h3>${lock ? `<button class="btn" data-bootedit="1">Change the order</button>` : ""}</div><div class="snap"><div>${esc(list)}<small>Tried in this order each time ${esc(v.name)} starts. To start from something else just once, choose More, then Boot menu.</small></div></div>`;
}

/* Cloud-init (0.3.7): what the VM's cloud-init drive hands the system inside on its next start. */
const ciAddress = (c) => (c.mode === "dhcp" ? "automatic" : c.mode === "fixed" ? `${c.address}${c.gateway ? ` via ${c.gateway}` : ""}` : "not set");
function cloudInitSection(v, lock) {
  const ci = v.cloudinit ?? { drive: null };
  if (!ci.drive)
    return `<div class="hwhead"><h3>Cloud-init ${helpAppLink("cloud-init")}</h3>${lock ? `<button class="btn" data-ciadd="1">Add a cloud-init drive</button>` : ""}</div><p class="empty">None. Cloud images, such as Ubuntu or Debian cloud images, read their account, SSH keys and address from one on each start.</p>`;
  const keys = ci.keys ? ci.keys.split("\n").filter(Boolean).length : 0;
  return `<div class="hwhead"><h3>Cloud-init ${helpAppLink("cloud-init")}</h3>${lock ? `<span class="actions"><button class="btn" data-cidump="user">What it sends</button><button class="btn" data-ciedit="1">Change setup</button><button class="btn" data-ciremove="1">Remove drive</button></span>` : ""}</div>
    <dl class="plain cilist">
      <dt>Account</dt><dd>${esc(ci.user || "The image's own default")}${ci.password ? ", password set" : ""}</dd>
      <dt>SSH keys</dt><dd>${keys ? `${keys} key${keys === 1 ? "" : "s"}` : "None"}</dd>
      ${ci.cards.map((c) => `<dt>Address, ${esc(c.slot)}</dt><dd>${esc(ciAddress(c))}</dd>`).join("")}
      <dt>DNS</dt><dd>${esc(ci.dns || "From the node")}${ci.search ? `, search ${esc(ci.search)}` : ""}</dd>
      <dt>Drive</dt><dd>${esc(ci.drive)}</dd>
    </dl>
    <p class="meta">Changes reach the system inside the next time ${esc(v.name)} starts.</p>`;
}

/* What the guest agent says about the inside of the VM (0.3.7), with what it can do for you. */
function insideHtml(v, inside) {
  const disks = inside.disks.map((d) => `${esc(d.mount)}: ${d.usedGb} of ${d.totalGb} GB used`).join("<br>");
  return `${inside.os ? `<dt>System inside</dt><dd>${esc(inside.os)}</dd>` : ""}${inside.host ? `<dt>Its own name</dt><dd>${esc(inside.host)}</dd>` : ""}${disks ? `<dt>Space inside</dt><dd>${disks}</dd>` : ""}
    <dt>Guest agent</dt><dd><span class="agentacts">${helpAppLink("guest-agent")}<button class="btn small" data-agentpw="1">Reset a password</button><button class="btn small" data-agenttrim="1">Free unused space</button></span></dd>`;
}

/* A guest's address, asked for only while its Overview is showing */
function addressWords(v) {
  const a = my.addresses?.[v.id];
  if (!a) return "Checking";
  if (a.list.length) return a.list.join(", ");
  if (v.type === "qemu" && !a.known) return "Unknown until the guest agent is running inside it";
  return "None yet";
}

export async function loadAddress(v) {
  const got = my.addresses?.[v.id];
  // What the agent says about the inside is asked for only for the VM whose Overview is open (review 0.3.7): the
  // look-ahead over every running VM asks for addresses alone.
  const inside = my.sel === v.id && v.type === "qemu" && my.tab === "overview";
  if (got && Date.now() - got.at < 20000 && (!inside || got.asked || !got.known)) return;
  my.addresses = { ...my.addresses, [v.id]: { list: got?.list ?? [], known: got?.known ?? true, inside: got?.inside, asked: inside, at: Date.now() } };
  if (v.type === "qemu" && !v.agent) {
    my.addresses[v.id].known = false;
    if (my.sel === v.id && $("#vmaddr")) $("#vmaddr").textContent = addressWords(v);
    if (my.sel === v.id) drawAgentHelp(v);
    return;
  }
  try {
    const r = await signal(`api/guest-addresses?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}${inside ? "&inside=1" : ""}`);
    // Read again: another answer may have landed meanwhile.
    const cur = my.addresses[v.id];
    my.addresses[v.id] = { list: r.addresses, known: r.known, inside: r.inside ?? cur?.inside, asked: inside, at: Date.now() };
    if (my.sel === v.id && $("#vmaddr")) $("#vmaddr").textContent = addressWords(v);
    if (my.sel === v.id) drawAgentHelp(v);
  } catch {
    /* the next look asks again */
  }
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("agenton", (d) => {
  if (d.agenton) {
    const v = cluster()?.vms.find((g) => g.id === +d.agenton);
    if (!v) return;
    return confirmAction(
      `Turn on the guest agent setting for ${v.name}?`,
      `It takes effect after ${v.name} is shut down and started again. The agent itself still has to be installed inside it.`,
      "Turn it on",
      () => runAction("guest-settings", v.node, `Saving ${v.name}`, { ...guestBody(v), changes: { agent: true } }, refresh),
    );
  }
});
onClick("tab", (d) => {
  if (d.tab) {
    my.tab = d.tab;
    return renderDetail();
  }
});
