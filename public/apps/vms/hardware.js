/* VMs and Containers: disks, network cards, address, clone and template. */
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { closeRow, confirmAction, dialog, failDialog, formError } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { cluster, refresh } from "../../core/live.js";
import { bridgeOptions, guestBody, planFor, poolOption, storageOptions } from "../../features/forms.js";
import { selected } from "./list.js";
import { bootWords, renderDetail } from "./detail.js";

import { NEXT, onChange, onClick } from "../../core/events.js";
import { signal } from "../../core/api.js";
import { my } from "./state.js";

/**
 * After an action: fresh data, and the tab drawn again, unless the Settings form has changes not saved yet, which a
 * redraw would throw away (a dialog opened from inside it, like Processor flags; review 0.3.8).
 */
export const after = () =>
  refresh().then(() => {
    if ($("#setundo") && !$("#setundo").disabled) return;
    renderDetail();
  });

export function askGrow(slot) {
  const v = selected();
  my.editDisk = slot;
  dialog(`<h3>Grow this disk</h3><p>It's ${v.disks.find((d) => d.slot === slot)?.sizeGb} GB now. A disk can only grow, and the system inside ${esc(v.name)} may need telling about the new space.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>GB to add</span><input id="growby" type="number" min="1" value="8"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-growgo="1">Grow disk</button></div>`);
  $("#growby").focus();
}

export function growDisk() {
  const v = selected();
  const addGb = Number($("#growby").value);
  if (!Number.isInteger(addGb) || addGb < 1) return formError("Enter a whole number of GB.");
  runAction("disk-grow", v.node, `Growing a disk on ${v.name}`, { ...guestBody(v), disk: my.editDisk, addGb }, after);
}

export async function askAddDisk() {
  const v = selected();
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  dialog(`<h3>Add a disk to ${esc(v.name)}</h3><p class="loginerr" id="formerr" hidden></p>
    <div class="createrow"><label class="field"><span>Size in GB</span><input id="disksize" type="number" min="1" value="32"></label></div>
    <label class="field"><span>Keep it on</span><select id="diskstore">${storageOptions(plan, v.node)}</select></label>
    ${v.type === "lxc" ? `<label class="field"><span>Where it appears</span><input id="diskmount" placeholder="/data" autocomplete="off" autocapitalize="none" spellcheck="false"></label>` : ""}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-diskaddgo="1">Add disk</button></div>`);
}

export function addDisk() {
  const v = selected();
  const sizeGb = Number($("#disksize").value);
  if (!Number.isInteger(sizeGb) || sizeGb < 1) return formError("Enter a whole number of GB.");
  if (v.type === "lxc" && !$("#diskmount").value.trim()) return formError("Enter where it should appear, such as /data.");
  runAction("disk-add", v.node, `Adding a disk to ${v.name}`, { ...guestBody(v), sizeGb, storage: $("#diskstore").value, mount: $("#diskmount")?.value.trim() ?? "" }, after);
}

const MOVE_FOR = {
  snapshots: { keep: (s) => s.snapshots, none: "This node has no other storage that can take snapshots of it." },
  shared: { keep: (s) => s.shared, none: "This node has no storage that every node shares, with room for it." },
};

/** Move a disk to other storage (ADR 0049). `only` narrows the list for the Snapshots and HA offers. */
export async function askMoveDisk(slot, only = "") {
  const v = selected();
  const d = v?.disks.find((x) => x.slot === slot);
  if (!v || !d) return;
  const title = `<h3>Move ${d.boot ? "the boot disk" : `disk ${esc(slot)}`} of ${esc(v.name)}</h3><p class="helpline">${helpAppLink("move-a-disk", "About moving disks")}</p>`;
  if (v.type === "lxc" && v.running) return dialog(`${title}<p>Shut ${esc(v.name)} down first. Proxmox can't move a running container's disk.</p>${closeRow}`);
  if (v.snapshots.length)
    return dialog(
      `${title}<p>${esc(v.name)} has snapshots, and Proxmox can't move a disk that has them. Delete the snapshots first, or back it up and restore it to the other storage.</p>${closeRow}`,
    );
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  const rule = MOVE_FOR[only];
  const places = plan.storages.filter((s) => s.name !== d.storage && s.freeGb >= d.sizeGb && (!rule || rule.keep(s)));
  if (!places.length) return dialog(`${title}<p>${rule ? rule.none : `${esc(v.node)} has no other storage with room for this ${Number(d.sizeGb)} GB disk.`}</p>${closeRow}`);
  my.editDisk = slot;
  const option = (s) => poolOption(v.node, s).replace("</option>", `${s.shared ? ", every node shares it" : ""}</option>`);
  dialog(`${title}<p>It's ${Number(d.sizeGb)} GB on ${esc(d.storage)}. It's copied to the storage you pick, then the old copy is removed.${v.running ? ` ${esc(v.name)} keeps running while it moves.` : ""}</p>
    ${v.ha && places.some((s) => !s.shared) ? `<p class="meta">${esc(v.name)} is in HA. On storage only ${esc(v.node)} has, HA can't bring it back on another node if ${esc(v.node)} fails: pick one every node shares to keep it protected.</p>` : ""}
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Move it to</span><select id="movestore">${places.map(option).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-diskmovego="1">Move disk</button></div>`);
}

export function moveDisk() {
  const v = selected();
  const storage = $("#movestore")?.value;
  if (!v || !storage) return formError("Pick a storage.");
  // Snapshots and HA asked their storage question before; after the move it's asked again.
  if (my.snapSupport) delete my.snapSupport[v.id];
  runAction("disk-move", v.node, `Moving a disk of ${v.name} to ${storage}`, { ...guestBody(v), disk: my.editDisk, storage }, after);
}

export function askRemoveDisk(slot) {
  const v = selected();
  const d = v.disks.find((x) => x.slot === slot);
  // The disk as shown: if another lands in that slot before Erase is pressed, nothing is erased (review 0.3.8 round 1).
  my.eraseShown = { slot, shown: v.raw?.[slot] ?? "" };
  dialog(`<h3>Erase this disk?</h3><p>The ${d?.sizeGb} GB disk ${esc(slot)} on ${esc(v.name)} and everything on it is erased for good.</p>
    <label class="field restartname"><span>Type erase to confirm</span><input id="rname" data-word="erase" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-diskremovego="${esc(slot)}" disabled>Erase disk</button></div>`);
  $("#rname").focus();
}

export function removeDisk(slot) {
  const v = selected();
  runAction("disk-remove", v.node, `Erasing a disk on ${v.name}`, { ...guestBody(v), disk: slot, confirm: "erase", shown: my.eraseShown?.slot === slot ? my.eraseShown.shown : "" }, after);
}

export async function askAddNic() {
  const v = selected();
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  dialog(`<h3>Add a network card to ${esc(v.name)}</h3><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Network</span><select id="nicbridge">${bridgeOptions(v.node, plan.bridges)}</select></label>
    <label class="field"><span>VLAN, if it needs one</span><input id="nicvlan" inputmode="numeric" autocomplete="off"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-nicaddgo="1">Add card</button></div>`);
}

export function addNic() {
  const v = selected();
  runAction("nic-add", v.node, `Adding a network card to ${v.name}`, { ...guestBody(v), bridge: $("#nicbridge").value, vlan: $("#nicvlan").value.trim() }, after);
}

/* A container's address (ADR 0024). A VM's address is set inside the VM, so only containers get this. */
export const addrWords = (n) => (n.ip === "dhcp" ? "automatic address" : n.ip ? `${n.ip}${n.gw ? ` via ${n.gw}` : ""}` : "no IPv4 address");

export function askAddress(slot) {
  const v = selected();
  const n = v.nics.find((x) => x.slot === slot);
  if (!n) return;
  const fixed = n.ip && n.ip !== "dhcp";
  dialog(`<h3>Change ${esc(v.name)}'s address</h3>
    <p>On ${esc(n.bridge)}${n.vlan ? `, VLAN ${esc(n.vlan)}` : ""}. Now: ${esc(addrWords(n))}.</p><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Address</span><select id="addrmode"><option value="fixed" ${fixed ? "selected" : ""}>Fixed: stays the same</option><option value="dhcp" ${fixed ? "" : "selected"}>Automatic: from your router</option></select></label>
    <div id="addrfixed" ${fixed ? "" : "hidden"}><div class="createrow">
      <label class="field"><span>Address and network size</span><input id="addrip" placeholder="192.168.1.30/24" value="${fixed ? esc(n.ip) : ""}" autocomplete="off" spellcheck="false"></label>
      <label class="field"><span>Gateway (your router)</span><input id="addrgw" placeholder="192.168.1.1" value="${esc(n.gw ?? "")}" autocomplete="off" spellcheck="false"></label></div>
      <p class="meta">Make sure nothing else on the network uses that address.</p></div>
    ${v.running ? `<p class="meta">${esc(v.name)} is running, so the change happens right away. Anything connected to its old address, like an SSH session, is cut off.${fixed ? "" : " It also keeps its old automatic address until it restarts, so restart it afterward."}</p>` : ""}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-addrgo="${esc(slot)}">Change address</button></div>`);
}

export function changeAddress(slot) {
  const v = selected();
  const mode = $("#addrmode").value;
  const address = $("#addrip").value.trim();
  const gateway = $("#addrgw").value.trim();
  if (mode === "fixed" && !/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(address)) return formError("Type the address with its network size, like 192.168.1.30/24.");
  runAction("guest-address", v.node, `Changing ${v.name}'s address`, { ...guestBody(v), nic: slot, confirm: slot, mode, address, gateway }, after);
}

export function askRemoveNic(slot) {
  const v = selected();
  const n = v.nics.find((x) => x.slot === slot);
  confirmAction(
    `Remove this network card from ${v.name}?`,
    `It's connected to ${n?.bridge}. Anything using it loses that connection.`,
    "Remove card",
    () => runAction("nic-remove", v.node, `Removing a network card from ${v.name}`, { ...guestBody(v), nic: slot, confirm: slot }, after),
    true,
  );
}

/* Passed-through devices (0.3.7): by the cluster's mappings, so the VM can still move between nodes that have them. */
export async function askDevice(bus) {
  const v = selected();
  const word = bus === "usb" ? "USB" : "PCI";
  let items = [];
  try {
    items = (await signal(`api/objects?kind=${bus}-mapping`)).items;
  } catch (err) {
    return failDialog(`Couldn't read the ${word} devices`, err);
  }
  const usable = items.filter((m) => (m.map ?? []).some((e) => e.node === v.node));
  if (!items.length)
    return dialog(`<h3>No ${word} devices named yet</h3><p>Name the device once in Settings, under ${word} devices for VMs, with where it's plugged in on each node. Then add it here.</p>${closeRow}`);
  dialog(`<h3>Add a ${word} device to ${esc(v.name)}</h3><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Device</span><select id="devmap">${items
      .map((m) => `<option value="${esc(m.id)}">${esc(m.id)}${m.description ? `: ${esc(m.description)}` : ""}${usable.includes(m) ? "" : ` (not on ${esc(v.node)})`}</option>`)
      .join("")}</select></label>
    <p class="meta">${v.running ? `${esc(v.name)} is running: ${bus === "usb" ? "a USB device usually appears at once" : "a PCI device appears after it's shut down and started"}. ` : ""}A VM with a device only moves to nodes that have the same device mapped.${bus === "pci" ? " PCI devices also stop live moves." : ""}</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-devaddgo="${bus}" data-forguest="${v.id}">Add device</button></div>`);
}

export function askRemoveDevice(slot) {
  const v = selected();
  const d = v.passthrough.find((x) => x.slot === slot);
  if (!d) return;
  confirmAction(
    `Remove ${d.mapping ?? slot} from ${v.name}?`,
    `The device stays plugged into the node and named in Settings; ${v.name} just stops using it${v.running ? " (for a PCI device, once it's shut down and started)" : ""}.`,
    "Remove device",
    () => runAction("device-remove", v.node, `Removing ${d.mapping ?? slot} from ${v.name}`, { ...guestBody(v), slot, confirm: d.raw }, after),
    true,
  );
}

export async function askClone(id) {
  const v = cluster()?.vms.find((g) => g.id === id);
  if (!v) return;
  if (v.type === "lxc" && v.running) return dialog(`<h3>Shut down ${esc(v.name)} first</h3><p>Proxmox can only copy a container while it's shut down.</p>${closeRow}`);
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  dialog(`<h3>${v.template ? `New guest from ${esc(v.name)}` : `Clone ${esc(v.name)}`}</h3><p>${v.template ? "This makes a separate guest from the template." : "This makes a complete separate copy."} ${v.running ? `${esc(v.name)} keeps running, with a brief pause as the copy starts.` : ""} The new one starts switched off, on ${esc(v.node)}.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>Name</span><input id="clonename" maxlength="63" value="${esc(v.template ? "" : `${v.name}-copy`)}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field"><span>Keep its disks on</span><select id="clonestore">${storageOptions(plan, v.node)}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-clonego="${v.id}">${v.template ? "Create" : "Clone"}</button></div>`);
  $("#clonename").focus();
}

export function cloneGuest(id) {
  const v = cluster().vms.find((g) => g.id === id);
  const name = $("#clonename").value.trim();
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(name)) return formError("A name uses letters, numbers, dots and dashes, and starts and ends with a letter or number.");
  if (cluster().vms.some((g) => g.name.toLowerCase() === name.toLowerCase())) return formError(`${name} already exists. Pick another name.`);
  runAction("guest-clone", v.node, `Making ${name}`, { ...guestBody(v), name, storage: $("#clonestore").value }, after);
}

export function askTemplate(id) {
  const v = cluster()?.vms.find((g) => g.id === id);
  if (!v) return;
  if (v.running)
    return dialog(
      `<h3>Shut ${esc(v.name)} down first</h3><p>A running guest can't become a template. ${v.paused ? "Resume it and shut it down (or choose Power, then Force off) at the top of its page" : "Shut it down with Shut down at the top of its page"}, then make it a template.</p>${closeRow}`,
    );
  dialog(`<h3>Make ${esc(v.name)} a template?</h3><p>A template is a master copy for making new guests. ${esc(v.name)} can't be started again after this, and that can't be undone. Clone it first if you want to keep using it.</p>
    <label class="field restartname"><span>Type template to confirm</span><input id="rname" data-word="template" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" id="rgo" data-templatego="${v.id}" disabled>Make template</button></div>`);
  $("#rname").focus();
}

export function makeTemplate(id) {
  const v = cluster().vms.find((g) => g.id === id);
  runAction("guest-template", v.node, `Making ${v.name} a template`, { ...guestBody(v), confirm: "template" }, after);
}

/* Buttons and fields this module answers (ADR 0046). */
onChange((e) => {
  if (e.target.id === "addrmode") $("#addrfixed").hidden = e.target.value !== "fixed";
  return NEXT;
});
onClick("diskgrow", (d) => askGrow(d.diskgrow));
onClick("growgo", () => growDisk());
onClick("diskadd", () => askAddDisk());
onClick("diskaddgo", () => addDisk());
onClick("diskmove", (d) => askMoveDisk(d.diskmove, d.diskonly ?? ""));
onClick("diskmovego", () => moveDisk());
onClick("diskremove", (d) => askRemoveDisk(d.diskremove));
onClick("diskremovego", (d, t) => {
  if (d.diskremovego) {
    t.disabled = true;
    return removeDisk(d.diskremovego);
  }
});
onClick("nicadd", () => askAddNic());
onClick("nicaddgo", () => addNic());
onClick("nicremove", (d) => askRemoveNic(d.nicremove));
onClick("addrchange", (d) => askAddress(d.addrchange));
onClick("addrgo", (d) => changeAddress(d.addrgo));
onClick("clone", (d) => askClone(+d.clone));
onClick("clonego", (d) => cloneGuest(+d.clonego));
onClick("maketemplate", (d) => askTemplate(+d.maketemplate));
onClick("templatego", (d, t) => {
  if (d.templatego) {
    t.disabled = true;
    return makeTemplate(+d.templatego);
  }
});
onClick("devadd", (d) => askDevice(d.devadd));
/**
 * The VM a dialog was drawn for, if it's still the one selected. A dialog's button carries its VM's ID, so a change of
 * selection behind it can't send the dialog's values to another VM (review 0.3.7).
 */
function guestFor(d) {
  const v = selected();
  if (v && String(v.id) === d.forguest) return v;
  dialog(`<h3>That VM isn't selected any more</h3><p>Nothing was changed. Select it again, then try once more.</p>${closeRow}`);
  return null;
}

onClick("devaddgo", (d) => {
  const v = guestFor(d);
  if (!v) return;
  const mapping = $("#devmap")?.value;
  if (mapping) runAction("device-add", v.node, `Adding ${mapping} to ${v.name}`, { ...guestBody(v), bus: d.devaddgo, mapping }, after);
});
onClick("devremove", (d) => askRemoveDevice(d.devremove));

/* Guest agent (0.3.7): reset a password inside the VM, and hand unused disk space back to the storage. */
function askAgentPassword() {
  const v = selected();
  dialog(`<h3>Reset a password inside ${esc(v.name)}</h3><p>The guest agent sets it for an account that already exists in ${esc(v.name)}, such as root or Administrator. Nobody needs to be signed in.</p><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Account</span><input id="agentuser" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field"><span>New password</span><input id="agentpw1" type="password" autocomplete="new-password"></label>
    <label class="field"><span>The same password again</span><input id="agentpw2" type="password" autocomplete="new-password"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-agentpwgo="1" data-forguest="${v.id}">Reset password</button></div>`);
  $("#agentuser").focus();
}

function agentPassword(d) {
  const v = guestFor(d);
  if (!v) return;
  const username = $("#agentuser").value.trim();
  const password = $("#agentpw1").value;
  if (!username) return formError("Type the account's name.");
  if (password !== $("#agentpw2").value) return formError("The two passwords don't match.");
  if (password.length < 5) return formError("Use at least 5 characters.");
  runAction("guest-password", v.node, `Resetting ${username}'s password in ${v.name}`, { ...guestBody(v), username, password, confirm: String(v.id) }, after);
}

function askTrim() {
  const v = selected();
  confirmAction(
    `Free unused space in ${v.name}?`,
    `${v.name} tells its storage which parts of its disks it no longer uses, so thin storage can take them back. It keeps running; on a big disk this can take a few minutes. Disks need the discard option on for it to help.`,
    "Free space",
    () => runAction("guest-trim", v.node, `Freeing unused space in ${v.name}`, guestBody(v), after),
  );
}

onClick("agentpw", () => askAgentPassword());
onClick("agentpwgo", (d) => agentPassword(d));
onClick("agenttrim", () => askTrim());

/* Cloud-init (0.3.7): add the drive, change what it hands the VM, remove it. */
async function askCloudInitAdd() {
  const v = selected();
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  dialog(`<h3>Add a cloud-init drive to ${esc(v.name)}</h3><p>A small drive Proxmox writes the account, SSH keys and address on. Cloud images read it on each start. It doesn't change anything until you set it up.</p><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Keep it on</span><select id="cistore">${storageOptions(plan, v.node)}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-ciaddgo="1" data-forguest="${v.id}">Add drive</button></div>`);
}

function askCloudInitEdit() {
  const v = selected();
  ciShown = structuredClone(v.cloudinit);
  const ci = v.cloudinit;
  const card = (c) => `<div class="createrow cicard" data-cicard="${esc(c.slot)}">
      <label class="field"><span>${esc(c.slot)}</span><select data-cimode><option value="dhcp" ${c.mode === "dhcp" ? "selected" : ""}>Automatic (DHCP)</option><option value="fixed" ${c.mode === "fixed" ? "selected" : ""}>Fixed address</option><option value="none" ${c.mode === "none" ? "selected" : ""}>Not set</option></select></label>
      <label class="field"><span>Address</span><input data-ciaddr ${c.mode === "fixed" ? "" : "disabled"} value="${esc(c.address)}" placeholder="192.168.1.30/24" autocomplete="off" spellcheck="false"></label>
      <label class="field"><span>Gateway</span><input data-cigw ${c.mode === "fixed" ? "" : "disabled"} value="${esc(c.gateway)}" placeholder="192.168.1.1" autocomplete="off" spellcheck="false"></label></div>`;
  dialog(`<h3>Cloud-init setup for ${esc(v.name)}</h3><p class="loginerr" id="formerr" hidden></p>
    <div class="createrow"><label class="field"><span>Account</span><input id="ciuser" value="${esc(ci.user)}" placeholder="The image's default" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field"><span>Password</span><input id="cipw" type="password" autocomplete="new-password" placeholder="${ci.password ? "Set; empty keeps it" : "Not set"}"></label></div>
    <label class="field"><span>SSH public keys, one per line</span><textarea id="cikeys" rows="4" spellcheck="false" placeholder="ssh-ed25519 AAAA… you@laptop">${esc(ci.keys)}</textarea></label>
    ${ci.cards.map(card).join("") || `<p class="meta">${esc(v.name)} has no network card, so there's no address to set.</p>`}
    <div class="createrow"><label class="field"><span>DNS servers</span><input id="cidns" value="${esc(ci.dns)}" placeholder="From the node" autocomplete="off" spellcheck="false"></label>
    <label class="field"><span>Search domain</span><input id="cisearch" value="${esc(ci.search)}" autocomplete="off" spellcheck="false"></label></div>
    <label class="createcheck"><input type="checkbox" id="ciupgrade" ${ci.upgrade ? "checked" : ""}> Install updates on the first start</label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-cieditgo="1" data-forguest="${v.id}">Save setup</button></div>`);
}

// The setup the edit dialog was drawn from: changes are what differs from what the person saw, so a change made
// elsewhere meanwhile isn't sent back as theirs (review 0.3.7).
let ciShown = null;

function cloudInitEdit(d) {
  const v = guestFor(d);
  if (!v) return;
  const ci = ciShown ?? v.cloudinit;
  const changes = {};
  const user = $("#ciuser").value.trim();
  if (user !== ci.user) changes.user = user;
  if ($("#cipw").value) changes.password = $("#cipw").value;
  const keys = $("#cikeys").value.trim();
  // Keys stored with Windows line ends aren't a change just because the box shows them with plain ones.
  if (keys !== ci.keys.replace(/\r\n?/g, "\n").trim()) changes.keys = keys;
  const dns = $("#cidns").value.trim();
  if (dns !== ci.dns) changes.dns = dns;
  const search = $("#cisearch").value.trim();
  if (search !== ci.search) changes.search = search;
  if ($("#ciupgrade").checked !== ci.upgrade) changes.upgrade = $("#ciupgrade").checked;
  const cards = {};
  for (const row of document.querySelectorAll("[data-cicard]")) {
    const was = ci.cards.find((c) => c.slot === row.dataset.cicard);
    const now = { mode: row.querySelector("[data-cimode]").value, address: row.querySelector("[data-ciaddr]").value.trim(), gateway: row.querySelector("[data-cigw]").value.trim() };
    const same = was && was.mode === now.mode && (now.mode !== "fixed" || (was.address === now.address && was.gateway === now.gateway));
    if (!same) cards[row.dataset.cicard] = now;
  }
  if (Object.keys(cards).length) changes.cards = cards;
  if (!Object.keys(changes).length) return formError("Nothing changed.");
  runAction("cloudinit-set", v.node, `Saving the cloud-init setup for ${v.name}`, { ...guestBody(v), changes }, after);
}

function askCloudInitRemove() {
  const v = selected();
  confirmAction(
    `Remove the cloud-init drive from ${v.name}?`,
    `${v.name} keeps the account, keys and address it already has. Its cloud-init setup in Proxmox stays too, ready if a drive is added again.`,
    "Remove drive",
    () => runAction("cloudinit-remove", v.node, `Removing the cloud-init drive from ${v.name}`, { ...guestBody(v), confirm: v.cloudinit.drive }, after),
    true,
  );
}

onClick("ciadd", () => askCloudInitAdd());
onClick("ciaddgo", (d) => {
  const v = guestFor(d);
  if (!v) return;
  runAction("cloudinit-add", v.node, `Adding a cloud-init drive to ${v.name}`, { ...guestBody(v), storage: $("#cistore").value }, after);
});
onClick("ciedit", () => askCloudInitEdit());
onClick("cidump", (d) => showCloudInitDump(d.cidump));

/** What Proxmox hands cloud-init: the account, the network and the machine's own name, as the system inside reads it. */
async function showCloudInitDump(part) {
  const v = selected();
  if (!v) return;
  const tabs = [
    ["user", "Account and keys"],
    ["network", "Network"],
    ["meta", "Name and ID"],
  ];
  try {
    const { text } = await signal(`api/cloudinit-dump?server=${encodeURIComponent(v.node)}&guest=${v.id}&part=${encodeURIComponent(part)}`);
    dialog(
      `<h3>What cloud-init gets, ${esc(v.name)}</h3><div class="tabs" role="tablist">${tabs
        .map(([k, l]) => `<button role="tab" class="${k === part ? "on" : ""}" aria-selected="${k === part}" data-cidump="${k}">${l}</button>`)
        .join("")}</div><pre class="tasklog">${esc(text || "Empty.")}</pre><p class="meta">Built by Proxmox from the setup above. Passwords aren't shown.</p>${closeRow}`,
    );
  } catch (err) {
    failDialog("Couldn't read what cloud-init gets", err);
  }
}
onClick("cieditgo", (d) => cloudInitEdit(d));
onClick("ciremove", () => askCloudInitRemove());
// An address and gateway only mean something for a fixed address.
onChange((e) => {
  if (e.target.dataset?.cimode === undefined) return NEXT;
  const row = e.target.closest("[data-cicard]");
  for (const el of row.querySelectorAll("[data-ciaddr],[data-cigw]")) el.disabled = e.target.value !== "fixed";
});

/* Boot order (0.3.7): tick what it may start from and put it in order. */
function askBootOrder() {
  const v = selected();
  const b = v.bootOrder;
  const ticked = b.order ?? [];
  const rows = [...ticked, ...b.devices.map((d) => d.slot).filter((s) => !ticked.includes(s))];
  dialog(`<h3>What ${esc(v.name)} starts from</h3><p>It tries the ticked ones from the top down and starts from the first that works.</p><p class="loginerr" id="formerr" hidden></p>
    <div class="bootlist" id="bootlist">${rows.map((s) => bootRow(v, s, ticked.includes(s))).join("")}</div>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-bootgo="1" data-forguest="${v.id}">Save order</button></div>`);
}
const bootRow = (v, slot, on) =>
  `<div class="bootrow" data-bootslot="${esc(slot)}"><label class="createcheck"><input type="checkbox" ${on ? "checked" : ""}> ${esc(bootWords(v, slot))}</label>
    <span class="bootmove"><button class="btn small" data-bootup="${esc(slot)}" aria-label="Move ${esc(slot)} up">↑</button><button class="btn small" data-bootdown="${esc(slot)}" aria-label="Move ${esc(slot)} down">↓</button></span></div>`;

function moveBoot(slot, by) {
  const row = document.querySelector(`[data-bootslot="${CSS.escape(slot)}"]`);
  const other = by < 0 ? row?.previousElementSibling : row?.nextElementSibling;
  if (!row || !other) return;
  if (by < 0) other.before(row);
  else other.after(row);
  row.querySelector(`[data-boot${by < 0 ? "up" : "down"}]`)?.focus();
}

function saveBootOrder(d) {
  const v = guestFor(d);
  if (!v) return;
  const order = [...document.querySelectorAll("#bootlist [data-bootslot]")].filter((r) => r.querySelector("input").checked).map((r) => r.dataset.bootslot);
  if (!order.length) return formError("Tick at least one thing to start from.");
  runAction("boot-order", v.node, `Saving what ${v.name} starts from`, { ...guestBody(v), order }, after);
}

onClick("bootedit", () => askBootOrder());
onClick("bootup", (d) => moveBoot(d.bootup, -1));
onClick("bootdown", (d) => moveBoot(d.bootdown, 1));
onClick("bootgo", (d) => saveBootOrder(d));
