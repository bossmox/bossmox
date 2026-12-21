/*
 * VMs, every VM tool (0.3.8): change a disk, network card, the display, the processor's flags or SMBIOS in place
 * (ADR 0056); detach, attach and move disks between buses; disc drives; the EFI disk, TPM, serial ports and shared
 * folders.
 */
import { haRestartNote } from "../../features/ha.js";
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { closeRow, confirmAction, dialog, failDialog, formError } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";
import { runAction } from "../../core/tasks.js";
import { bridgeOptions, guestBody, planFor, storageOptions } from "../../features/forms.js";
import { onClick } from "../../core/events.js";
import { show } from "../../core/windows.js";
import { selected } from "./list.js";
import { after } from "./hardware.js";
import { DISPLAY_WORDS } from "./settings.js";
import { my } from "./state.js";

/** The display in words: its type, then video memory and clipboard where they're set. */
function displayWords(vga) {
  const p = unpackValue("display", vga);
  const type = (DISPLAY_WORDS.find(([k]) => k === (p.type ?? "")) ?? [p.type, p.type])[1];
  const more = [p.memory && `${p.memory} MB video memory`, p.clipboard && `clipboard ${p.clipboard === "vnc" ? "shared" : p.clipboard}`].filter(Boolean);
  return [type || "Default", ...more].join(", ");
}

/** A SPICE display is qxl, qxl2, qxl3 or qxl4 (src/spice.ts says the same). */
export const spiceDisplay = (v) =>
  String(v.raw?.vga ?? "")
    .split(",")
    .some((p) => /^(type=)?qxl[2-4]?$/.test(p));

/**
 * A SPICE viewer file for the VM. It carries a one-time ticket good for about 30 seconds, so it's fetched when asked
 * for and handed straight to the browser as a download, which the viewer (virt-viewer, remote-viewer) opens.
 */
async function openSpice(id) {
  const v = selected();
  if (!v || v.id !== Number(id)) return;
  try {
    const res = await post("api/action/guest-spice", { server: v.node, ...guestBody(v) });
    // Signed out: the sign-in screen, as the console does (review 0.3.8).
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    const body = await res.json().catch(() => ({ error: "BossMox didn't answer properly. Try again." }));
    if (!res.ok) return dialog(`<h3>Couldn't open SPICE</h3><p class="loginerr">${esc(body.error)}</p>${closeRow}`);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body.file], { type: "application/x-virt-viewer" }));
    a.download = `${v.name}.vv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    dialog(
      `<h3>SPICE file downloaded</h3><p>Open ${esc(v.name)}.vv within 30 seconds with a SPICE viewer: virt-viewer on Linux and Windows, or Remote Viewer. This computer has to reach ${esc(v.node)} on port 3128.</p>${closeRow}`,
    );
  } catch (err) {
    failDialog("Couldn't open SPICE", err);
  }
}

/**
 * A slot's value as Proxmox has it: disks, cards and the display are in `raw`, everything under Other devices in
 * `others` (review 0.3.8 round 1: Remove and Erase there sent nothing and were always refused).
 */
const slotValue = (v, slot) => v.raw?.[slot] ?? (v.others ?? []).find((o) => o.slot === slot)?.value ?? "";

/** The VM a dialog was drawn for, if it's still the one selected (review 0.3.7). */
function guestFor(d) {
  const v = selected();
  if (v && String(v.id) === d.forguest) return v;
  dialog(`<h3>That VM isn't selected any more</h3><p>Nothing was changed. Select it again, then try once more.</p>${closeRow}`);
  return null;
}

const KEYLESS = { disk: "file", nic: "model", display: "type", cpu: "cputype", smbios: "" };

/** A packed value as its parts. A card's `virtio=BC:24:..` is its model and MAC. */
export function unpackValue(kind, value) {
  const out = {};
  // SMBIOS text is stored base64 when base64=1 is set; the form shows what it says.
  const coded =
    kind === "smbios" &&
    String(value ?? "")
      .split(",")
      .includes("base64=1");
  const decode = (s) => {
    try {
      return new TextDecoder().decode(Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0)));
    } catch {
      return s;
    }
  };
  String(value ?? "")
    .split(",")
    .filter(Boolean)
    .forEach((piece, i) => {
      const at = piece.indexOf("=");
      if (kind === "nic" && i === 0 && at > 0 && /^[0-9A-Fa-f:]{17}$/.test(piece.slice(at + 1))) {
        out.model = piece.slice(0, at);
        out.macaddr = piece.slice(at + 1);
      } else if (at < 0) {
        if (KEYLESS[kind]) out[KEYLESS[kind]] = piece;
      } else out[piece.slice(0, at)] = coded && !["uuid", "base64"].includes(piece.slice(0, at)) ? decode(piece.slice(at + 1)) : piece.slice(at + 1);
    });
  return out;
}

/* Processor flags a VM may set (Proxmox's own list for VMs); each is on, off or left to the CPU type. */
const VM_FLAGS = [
  ["nested-virt", "Nested virtualization (run VMs inside this VM)"],
  ["aes", "AES instructions (faster encryption)"],
  ["pcid", "PCID (Meltdown fix speed-up)"],
  ["spec-ctrl", "spec-ctrl (Spectre fix)"],
  ["ssbd", "ssbd (Spectre v4 fix, Intel)"],
  ["ibpb", "ibpb (Spectre fix, AMD)"],
  ["virt-ssbd", "virt-ssbd (Spectre v4 fix, AMD)"],
  ["amd-ssbd", "amd-ssbd (Spectre v4 fix, AMD)"],
  ["amd-no-ssb", "amd-no-ssb (AMD, not affected by Spectre v4)"],
  ["md-clear", "md-clear (MDS fix, Intel)"],
  ["pdpe1gb", "pdpe1gb (1 GB memory pages)"],
  ["hv-tlbflush", "hv-tlbflush (Windows speed-up)"],
  ["hv-evmcs", "hv-evmcs (Hyper-V inside Windows, Intel)"],
];

function flagsInputs(now) {
  const set = Object.fromEntries(
    String(now ?? "")
      .split(";")
      .filter(Boolean)
      .map((f) => [f.slice(1), f[0]]),
  );
  return `<div class="flaglist">${VM_FLAGS.map(
    ([name, words]) =>
      `<label class="field"><span>${esc(words)}</span><select data-flag="${esc(name)}"><option value="">As the processor type has it</option><option value="+" ${set[name] === "+" ? "selected" : ""}>On</option><option value="-" ${set[name] === "-" ? "selected" : ""}>Off</option></select></label>`,
  ).join("")}</div>`;
}

function partInput(p, now, kind, v, plan) {
  const value = now ?? "";
  const attrs = `data-devpart="${esc(p.name)}" title="${esc(p.help)}"`;
  const dflt =
    p.default === undefined || p.default === null || p.default === ""
      ? "Proxmox default"
      : `Proxmox default (${p.type === "boolean" ? ([1, "1", true].includes(p.default) ? "on" : "off") : esc(String(p.default))})`;
  if (kind === "nic" && p.name === "bridge" && plan)
    return `<select ${attrs}>${value ? "" : '<option value="" selected>No bridge (as it is now)</option>'}${[...new Set([...(value ? [value] : []), ...plan.bridges])].map((b) => bridgeOptions(v.node, [b]).replace("<option ", `<option ${b === value ? "selected " : ""}`)).join("")}</select>`;
  if (p.type === "boolean")
    return `<select ${attrs}><option value="">${dflt}</option><option value="1" ${value === "1" ? "selected" : ""}>On</option><option value="0" ${value === "0" ? "selected" : ""}>Off</option></select>`;
  if (p.choices)
    // The keyless part (a display's type) gets a blank too when it isn't set, so the form never claims a type the VM
    // doesn't have (review 0.3.8). Once set it can only be changed, not emptied.
    return `<select ${attrs}>${p.name === KEYLESS[kind] && value ? "" : `<option value="">${dflt}</option>`}${[...p.choices, ...(value && !p.choices.includes(value) ? [value] : [])].map((c) => `<option value="${esc(c)}" ${c === value ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>`;
  const num = p.type === "integer" || p.type === "number";
  return `<input ${attrs} ${num ? `type="number" ${p.min !== undefined ? `min="${p.min}"` : ""} ${p.max !== undefined ? `max="${p.max}"` : ""} ${p.type === "number" ? 'step="any"' : ""}` : 'autocomplete="off" spellcheck="false"'} value="${esc(value)}" placeholder="${p.default !== undefined && p.default !== null ? esc(String(p.default)) : ""}">`;
}

const TITLES = { disk: (s) => `Disk ${s}`, nic: (s) => `Network card ${s}`, display: () => "Display", cpu: () => "Processor flags", smbios: () => "System information (SMBIOS)" };

/** One device's options, drawn from Proxmox's schema; only what the person changed is sent. */
export async function askOptions(kind, slot) {
  const v = selected();
  let parts, plan;
  try {
    my.devForms ??= {};
    const key = `${kind}:${slot.replace(/\d+$/, "")}`;
    my.devForms[key] ??= (await signal(`api/device-form?kind=${encodeURIComponent(kind)}&slot=${encodeURIComponent(slot)}`)).parts;
    parts = my.devForms[key];
    if (kind === "nic") plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't load the options", err);
  }
  const shown = v.raw?.[slot] ?? "";
  const now = unpackValue(kind, shown);
  my.devShown = { kind, slot, shown, now };
  const field = (p) =>
    p.name === "flags"
      ? `<fieldset class="advparts"><legend>${esc(p.words)}</legend>${flagsInputs(now.flags)}</fieldset>`
      : `<label class="field"><span>${esc(p.words)}</span>${partInput(p, now[p.name], kind, v, plan)}</label>`;
  // A disk's speed limits and its less common options fold away, open when any is set.
  const limit = (p) => /^(mbps|iops)/.test(p.name);
  const rare = (p) => ["aio", "detect_zeroes", "werror", "rerror"].includes(p.name);
  const fold = (title, list, cls) =>
    list.length ? `<details class="upgroup" ${list.some((p) => now[p.name]) ? "open" : ""}><summary>${title}</summary><div class="${cls}">${list.map(field).join("")}</div></details>` : "";
  const fields = `${parts
    .filter((p) => !limit(p) && !rare(p))
    .map(field)
    .join("")}${fold("Speed limits", parts.filter(limit), "createrow")}${fold("Less common", parts.filter(rare), "")}`;
  const note =
    kind === "disk"
      ? "Most changes wait until the VM is shut down and started again. Write cache and speed limits can be risky on storage without power protection."
      : kind === "nic"
        ? "A new model or MAC looks like a new card to the system inside: it may need its address set again."
        : kind === "cpu"
          ? "Takes effect the next time the VM starts. A flag the node's processor doesn't have stops the VM from starting."
          : kind === "smbios"
            ? "What the system inside reads as its maker, model and serial number. Some software checks these. The VM's UUID stays as it is. Takes effect the next time the VM starts."
            : "Takes effect the next time the VM starts.";
  dialog(`<h3>${esc(TITLES[kind](slot))} of ${esc(v.name)}</h3><p class="meta">${esc(note)}</p><p class="loginerr" id="formerr" hidden></p>
    <form id="devform" class="devform" autocomplete="off">${fields}</form>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-devoptsgo="1" data-forguest="${v.id}">Save</button></div>`);
}

const drawnValue = (el) => (el.tagName === "SELECT" ? (([...el.options].find((o) => o.defaultSelected) ?? el.options[0])?.value ?? "") : el.defaultValue);

function saveOptions(d) {
  const v = guestFor(d);
  if (!v) return;
  const { kind, slot, shown } = my.devShown;
  const changes = {};
  const unreadable = [...document.querySelectorAll("#devform input[type=number]")].find((el) => el.validity.badInput);
  if (unreadable) return formError("One of the numbers isn't a number. Fix it or clear it.");
  document.querySelectorAll("#devform [data-devpart]").forEach((el) => {
    if (el.value !== drawnValue(el)) changes[el.dataset.devpart] = el.value;
  });
  const flags = [...document.querySelectorAll("#devform [data-flag]")];
  if (flags.some((el) => el.value !== drawnValue(el)))
    changes.flags = flags
      .filter((el) => el.value)
      .map((el) => `${el.value}${el.dataset.flag}`)
      .join(";");
  if (!Object.keys(changes).length) return formError("Nothing changed.");
  runAction("device-change", v.node, `Changing ${TITLES[kind](slot).toLowerCase()} of ${v.name}`, { ...guestBody(v), kind, slot, shown, changes }, after);
}

/* Detach, attach and change bus. */
function askDetach(slot) {
  const v = selected();
  // What the page showed goes with the request: if the slot holds another disk by then, nothing happens (review 0.3.8).
  const shown = v.raw?.[slot] ?? "";
  confirmAction(
    `Detach ${slot} from ${v.name}?`,
    `The disk is kept, as an unused disk of ${v.name}, with its data. Attach it again from Unused disks below. Its options (cache and so on) aren't kept.`,
    "Detach",
    () => runAction("disk-detach", v.node, `Detaching ${slot} from ${v.name}`, { ...guestBody(v), disk: slot, confirm: slot, shown }, after),
  );
}

const BUS_WORDS = [
  ["scsi", "SCSI: the usual one, fast with the VirtIO SCSI controller"],
  ["virtio", "VirtIO block: fast, an older choice"],
  ["sata", "SATA: works without extra drivers"],
  ["ide", "IDE: oldest; for systems with nothing else"],
];

function askAttach(unused, volume) {
  const v = selected();
  dialog(`<h3>Attach ${esc(volume.split(":").pop())} to ${esc(v.name)}</h3><p>It goes on the first free slot of the kind you pick.</p>
    <label class="field"><span>Attach it as</span><select id="attachbus">${BUS_WORDS.map(([b, w]) => `<option value="${b}">${esc(w)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-attachgo="${esc(unused)}" data-volume="${esc(volume)}" data-forguest="${v.id}">Attach</button></div>`);
}

async function askBus(slot) {
  const v = selected();
  if (v.running) return dialog(`<h3>Shut ${esc(v.name)} down first</h3><p>A disk can't change bus while the VM runs.</p>${closeRow}`);
  const now = slot.replace(/\d+$/, "");
  const boot = v.disks.find((d) => d.slot === slot)?.boot;
  // The value as the dialog is drawn: a refresh while it's open doesn't change what the server checks (review 0.3.8).
  const shown = v.raw?.[slot] ?? "";
  const buses = BUS_WORDS.filter(([b]) => b !== now);
  let drops;
  try {
    drops = await Promise.all(buses.map(([b]) => signal(`api/bus-drops?bus=${b}&value=${encodeURIComponent(shown)}`).then((r) => r.words ?? r.dropped ?? [])));
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  my.busShown = { slot, shown };
  dialog(`<h3>Change the bus of ${esc(slot)}</h3><p>The disk keeps its data and its place in what ${esc(v.name)} starts from. Options the new bus doesn't have are dropped: each choice below says which.</p>
    ${boot ? `<p class="setwarn">This is the disk ${esc(v.name)} starts from. A system installed on ${esc(now)} may not start from another bus until its drivers are installed: Windows needs the VirtIO drivers before moving to SCSI or VirtIO.</p>` : ""}
    <label class="field"><span>Move it to</span><select id="busto">${buses
      .map(([b, w], i) => `<option value="${b}">${esc(w)}${drops[i].length ? `. Drops: ${esc(drops[i].join(", "))}` : ""}</option>`)
      .join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-busgo="${esc(slot)}" data-forguest="${v.id}">Change bus</button></div>`);
}

/* Disc drives. */
function askDiscDrive() {
  const v = selected();
  dialog(`<h3>Add a disc drive to ${esc(v.name)}</h3><p>It starts empty. Put a disc in with Change disc.</p>
    <label class="field"><span>On</span><select id="discbus"><option value="ide">IDE (works everywhere)</option><option value="sata">SATA</option><option value="scsi">SCSI</option></select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-discaddgo="1" data-forguest="${v.id}">Add disc drive</button></div>`);
}

/* The EFI disk, TPM, serial ports, shared folders, and what else the VM has. */
const OTHER_WORDS = {
  efidisk0: () => ["EFI disk", "Where UEFI keeps its settings and boot entries"],
  tpmstate0: () => ["TPM", "Windows 11 and BitLocker keep their keys here"],
  audio0: (x) => ["Sound", x],
  watchdog: (x) => ["Watchdog", `${x}. Change it under Settings, Advanced`],
  rng0: (x) => ["Random number source", `${x}. Change it under Settings, Advanced`],
  ivshmem: (x) => ["Shared memory", x],
};
function otherRow(v, d, lock) {
  const serial = /^serial\d$/.test(d.slot);
  const folder = /^virtiofs\d$/.test(d.slot);
  const [title, line] = serial
    ? [`Serial port ${d.slot.slice(6)}`, d.value === "socket" ? "A console BossMox can open" : `${d.value}, on the node itself`]
    : folder
      ? ((id) => [`Shared folder ${id}`, `Mount it inside with: mount -t virtiofs ${id} /mnt/${id}`])(d.value.split(",")[0].replace(/^dirid=/, ""))
      : /^parallel/.test(d.slot)
        ? [`Parallel port ${d.slot.slice(8)}`, d.value]
        : (OTHER_WORDS[d.slot]?.(d.value) ?? [d.slot, d.value]);
  const buttons = [
    serial && d.value === "socket" && v.running ? `<button class="btn" data-serialcon="${esc(d.slot)}">Open console</button>` : "",
    lock && (d.slot === "efidisk0" || d.slot === "tpmstate0") ? `<button class="btn" data-fwremove="${esc(d.slot)}">Erase</button>` : "",
    lock && serial ? `<button class="btn" data-serialremove="${esc(d.slot)}">Remove</button>` : "",
    lock && folder ? `<button class="btn" data-folderremove="${esc(d.slot)}">Remove</button>` : "",
  ].join("");
  return `<div class="snap"><div>${esc(title)}<small>${esc(line)}</small></div><div class="actions">${buttons}</div></div>`;
}

/** The Hardware tab's sections for everything 0.3.8 added: unused disks, other devices, display. */
export function deviceSections(v, lock) {
  const others = v.others ?? [];
  const has = (s) => others.some((d) => d.slot === s);
  const unused = v.leftover ?? [];
  const add = lock
    ? `<span class="actions">${has("efidisk0") ? "" : `<button class="btn" data-fwadd="efi">Add an EFI disk</button>`}${has("tpmstate0") ? "" : `<button class="btn" data-fwadd="tpm">Add a TPM</button>`}<button class="btn" data-serialadd="1">Add a serial port</button><button class="btn" data-folderadd="1">Share a folder</button></span>`
    : "";
  return `${
    unused.length
      ? `<div class="hwhead"><h3>Unused disks</h3></div>${unused
          .map(
            (d) =>
              `<div class="snap"><div>${esc(d.volume.split(":").pop())}<small>Detached, kept on ${esc(d.volume.split(":")[0])}, ${esc(d.slot)}</small></div>${lock ? `<div class="actions"><button class="btn" data-attach="${esc(d.slot)}" data-volume="${esc(d.volume)}">Attach</button><button class="btn" data-unusederase="${esc(d.slot)}" data-volume="${esc(d.volume)}">Erase</button></div>` : ""}</div>`,
          )
          .join("")}`
      : ""
  }
    <div class="hwhead"><h3>Other devices ${helpAppLink("vm-hardware")}</h3>${add}</div>
    <div class="snap"><div>Display<small>${esc(displayWords(v.raw?.vga))}</small></div>${lock ? `<div class="actions"><button class="btn" data-devopts="display" data-slot="vga">Options</button></div>` : ""}</div>
    ${others.map((d) => otherRow(v, d, lock)).join("")}`;
}

async function askFirmware(what) {
  const v = selected();
  let plan;
  try {
    plan = await planFor(v);
  } catch (err) {
    return failDialog("Couldn't prepare that", err);
  }
  const efi = what === "efi";
  dialog(`<h3>Add ${efi ? "an EFI disk" : "a TPM"} to ${esc(v.name)}</h3><p>${efi ? "UEFI keeps its settings and boot entries on it, with Microsoft's Secure Boot keys enrolled, as Create does. Without one a UEFI VM forgets its settings each time it stops." : "A TPM 2.0, which Windows 11 needs, kept on a small disk of its own."} It takes effect the next time ${esc(v.name)} starts.</p>
    ${v.running && haRestartNote(v, false) ? `<p class="meta">${haRestartNote(v, false)}</p>` : ""}
    <label class="field"><span>Keep it on</span><select id="fwstore">${storageOptions(plan, v.node)}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-fwaddgo="${what}" data-forguest="${v.id}">Add</button></div>`);
}

function askFirmwareRemove(slot) {
  const v = selected();
  const efi = slot === "efidisk0";
  // On a running VM Proxmox only queues the removal and keeps the volume (review 0.3.8).
  if (v.running) return dialog(`<h3>Shut ${esc(v.name)} down first</h3><p>${efi ? "The EFI disk" : "The TPM"} can only be erased while the VM is off.</p>${closeRow}`);
  my.fwShown = { slot, shown: slotValue(v, slot) };
  dialog(`<h3>Erase ${esc(v.name)}'s ${efi ? "EFI disk" : "TPM"}?</h3><p>${
    efi
      ? "UEFI's settings and boot entries are lost. A system installed with UEFI may not start until its boot entry is made again."
      : "Everything kept in the TPM is lost. Windows with BitLocker will ask for its recovery key, and Windows Hello PINs stop working."
  }</p><p class="loginerr" id="formerr" hidden></p>
    <label class="field"><span>Type erase to confirm</span><input id="fwconfirm" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn danger" data-fwremovego="${esc(slot)}" data-forguest="${v.id}">Erase</button></div>`);
  $("#fwconfirm").focus();
}

async function askFolder() {
  const v = selected();
  let list;
  try {
    list = (await signal("api/objects?kind=dir-mapping")).items ?? [];
  } catch (err) {
    return failDialog("Couldn't list the shared folders", err);
  }
  if (!list.length) return dialog(`<h3>No shared folders named yet</h3><p>Name a folder first, in Settings, Shared folders for VMs. Then share it here.</p>${closeRow}`);
  dialog(`<h3>Share a folder with ${esc(v.name)}</h3><p>The system inside needs virtiofs: Linux has it; Windows needs the VirtIO drivers and WinFsp. It appears the next time ${esc(v.name)} starts.</p>
    <label class="field"><span>Folder</span><select id="folderid">${list.map((m) => `<option value="${esc(m.id)}">${esc(m.id)}${m.description ? `, ${esc(m.description)}` : ""}</option>`).join("")}</select></label>
    <label class="field"><span>Cache</span><select id="foldercache"><option value="">Proxmox default (auto)</option><option value="always">Always: fastest, for a folder only this VM changes</option><option value="metadata">Metadata only</option><option value="never">Never: for a folder others change too</option></select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-folderaddgo="1" data-forguest="${v.id}">Share</button></div>`);
}

/* Buttons this module answers (ADR 0046). */
onClick("devopts", (d) => askOptions(d.devopts, d.slot));
onClick("spice", (d) => openSpice(d.spice));
onClick("devoptsgo", (d) => saveOptions(d));
onClick("diskdetach", (d) => askDetach(d.diskdetach));
onClick("diskbus", (d) => askBus(d.diskbus));
onClick("busgo", (d) => {
  const v = guestFor(d);
  if (v && my.busShown?.slot === d.busgo)
    runAction("disk-bus", v.node, `Moving ${d.busgo} of ${v.name} to another bus`, { ...guestBody(v), disk: d.busgo, bus: $("#busto").value, shown: my.busShown.shown }, after);
});
onClick("attach", (d) => askAttach(d.attach, d.volume));
onClick("attachgo", (d) => {
  const v = guestFor(d);
  if (v) runAction("disk-attach", v.node, `Attaching a disk to ${v.name}`, { ...guestBody(v), unused: d.attachgo, bus: $("#attachbus").value, confirm: d.volume }, after);
});
onClick("unusederase", (d) => {
  const v = selected();
  confirmAction(
    `Erase ${d.volume.split(":").pop()}?`,
    `The detached disk and everything on it are deleted for good. ${v.name} itself isn't touched.`,
    "Erase",
    () => runAction("leftover-remove", v.node, `Erasing a detached disk of ${v.name}`, { ...guestBody(v), slot: d.unusederase, confirm: d.volume }, after),
    true,
  );
});
onClick("discdriveadd", () => askDiscDrive());
onClick("discaddgo", (d) => {
  const v = guestFor(d);
  if (v) runAction("disc-drive-add", v.node, `Adding a disc drive to ${v.name}`, { ...guestBody(v), bus: $("#discbus").value }, after);
});
onClick("discdriveremove", (d) => {
  const v = selected();
  const shown = v.raw?.[d.discdriveremove] ?? "";
  confirmAction(`Remove disc drive ${d.discdriveremove}?`, `The drive goes from ${v.name}. The disc file in it stays where it is.`, "Remove", () =>
    runAction("disc-drive-remove", v.node, `Removing a disc drive from ${v.name}`, { ...guestBody(v), slot: d.discdriveremove, confirm: d.discdriveremove, shown }, after),
  );
});
onClick("fwadd", (d) => askFirmware(d.fwadd));
onClick("fwaddgo", (d) => {
  const v = guestFor(d);
  if (v) runAction("firmware-add", v.node, `Adding ${d.fwaddgo === "efi" ? "an EFI disk" : "a TPM"} to ${v.name}`, { ...guestBody(v), what: d.fwaddgo, storage: $("#fwstore").value }, after);
});
onClick("fwremove", (d) => askFirmwareRemove(d.fwremove));
onClick("fwremovego", (d) => {
  const v = guestFor(d);
  if (!v) return;
  if ($("#fwconfirm").value.trim() !== "erase") return formError("Type erase to confirm.");
  if (my.fwShown?.slot !== d.fwremovego) return;
  runAction(
    "firmware-remove",
    v.node,
    `Erasing ${d.fwremovego === "efidisk0" ? "the EFI disk" : "the TPM"} of ${v.name}`,
    { ...guestBody(v), slot: d.fwremovego, confirm: "erase", shown: my.fwShown.shown },
    after,
  );
});
onClick("serialadd", () => {
  const v = selected();
  confirmAction(
    `Add a serial port to ${v.name}?`,
    `BossMox can open a text console on it, which a system set up for a serial console uses (most Linux cloud images are). It appears the next time ${v.name} starts.`,
    "Add",
    () => runAction("serial-add", v.node, `Adding a serial port to ${v.name}`, guestBody(v), after),
  );
});
onClick("serialremove", (d) => {
  const v = selected();
  const shown = slotValue(v, d.serialremove);
  confirmAction(`Remove serial port ${d.serialremove.slice(6)} from ${v.name}?`, `A system using it as its console loses that console the next time it starts.`, "Remove", () =>
    runAction("serial-remove", v.node, `Removing a serial port from ${v.name}`, { ...guestBody(v), slot: d.serialremove, confirm: d.serialremove, shown }, after),
  );
});
onClick("serialcon", (d) => show("console", { guest: selected().id, serial: d.serialcon }));
onClick("folderadd", () => askFolder());
onClick("folderaddgo", (d) => {
  const v = guestFor(d);
  if (!v) return;
  const folder = { dirid: $("#folderid").value, ...($("#foldercache").value ? { cache: $("#foldercache").value } : {}) };
  runAction("folder-add", v.node, `Sharing ${folder.dirid} with ${v.name}`, { ...guestBody(v), folder }, after);
});
onClick("folderremove", (d) => {
  const v = selected();
  const shown = slotValue(v, d.folderremove);
  const name = shown.split(",")[0].replace(/^dirid=/, "");
  confirmAction(`Stop sharing ${name} with ${v.name}?`, "The folder and its files stay where they are on the nodes. The VM no longer sees it after its next start.", "Stop sharing", () =>
    runAction("folder-remove", v.node, `Removing a shared folder from ${v.name}`, { ...guestBody(v), slot: d.folderremove, confirm: d.folderremove, shown }, after),
  );
});
