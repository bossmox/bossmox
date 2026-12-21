/* VMs and Containers: the Settings tab. */
import { haRestartNote } from "../../features/ha.js";
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { closeDialog, closeRow, confirmAction, dialog, failDialog } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { cluster, refresh } from "../../core/live.js";
import { guestBody, planFor } from "../../features/forms.js";
import { selected } from "./list.js";
import { renderDetail } from "./detail.js";

import { NEXT, onChange, onClick, onInput } from "../../core/events.js";
import { after } from "./hardware.js";
import { my } from "./state.js";
import { show } from "../../core/windows.js";

/**
 * Keeps every node and guest loaded ahead of time, so switching between them shows the page at once.
 * One request at a time, so a big cluster doesn't get hit with all of them together, and only while
 * the window that shows them is open. The first run, at sign-in, covers windows that aren't open yet.
 */
export async function loadCpuTypes(node) {
  // Asked each time the Settings tab opens, so a processor type just made in Settings (0.3.8) is offered.
  // Repeats within a few seconds (one render asking twice) aren't sent.
  if (!node || (my.cpuTypes && Date.now() - (my.cpuTypesAt ?? 0) < 5_000)) return;
  my.cpuTypesAt = Date.now();
  try {
    my.cpuTypes = (await signal(`api/cpu-types?server=${encodeURIComponent(node)}`)).types;
    // An open Processor type list gains the new ones in place, so nothing being typed is lost.
    const pick = document.querySelector("[data-set=cpu]");
    if (pick)
      for (const t of my.cpuTypes)
        if (![...pick.options].some((o) => o.value === t)) {
          const o = document.createElement("option");
          o.value = t;
          o.textContent = t;
          pick.append(o);
        }
  } catch {
    /* the common types are still offered */
  }
}

/** Every other Proxmox option for one kind of guest, from Proxmox's schema (ADR 0055). Loaded once per kind. */
export async function loadAdvanced(type) {
  my.advFields ??= {};
  if (my.advFields[type]) return;
  try {
    my.advFields[type] = (await signal(`api/guest-advanced?type=${type === "lxc" ? "lxc" : "qemu"}`)).fields;
  } catch {
    return;
  }
  const v = selected();
  const box = $("#advbody");
  if (box && v?.type === type) box.innerHTML = advancedInputs(v);
}

// Proxmox writes a boolean's default as 0/1, "0"/"1" or true/false, and some fields list a default of null (none).
const advDefault = (f) =>
  f.default === undefined || f.default === null || f.default === "" ? "Proxmox default" : `Proxmox default (${f.type === "boolean" ? ([1, "1", true].includes(f.default) ? "on" : "off") : f.default})`;
function advInput(f, now, attrs) {
  const value = now ?? "";
  if (f.type === "boolean")
    return `<select ${attrs}><option value="">${esc(advDefault(f))}</option><option value="1" ${value === "1" ? "selected" : ""}>On</option><option value="0" ${value === "0" ? "selected" : ""}>Off</option></select>`;
  if (f.choices)
    // A value Proxmox has that the pinned list doesn't is shown as it is, so the form doesn't blank it.
    return `<select ${attrs}><option value="">${esc(advDefault(f))}</option>${[...f.choices, ...(value && !f.choices.includes(value) ? [value] : [])].map((c) => `<option value="${esc(c)}" ${c === value ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>`;
  const num = f.type === "integer" || f.type === "number";
  return `<input ${attrs} ${num ? `type="number" ${f.min !== undefined ? `min="${f.min}"` : ""} ${f.max !== undefined ? `max="${f.max}"` : ""} ${f.type === "number" ? 'step="any"' : ""}` : 'autocomplete="off" spellcheck="false"'} value="${esc(value)}" placeholder="${esc(advDefault(f))}">`;
}

/** The Advanced fields, each with Proxmox's own help line. Packed ones show each part. */
function advancedInputs(v) {
  const fields = my.advFields?.[v.type];
  if (!fields) return `<p class="meta">Loading Proxmox's options…</p>`;
  const now = my.setBase?.id === v.id ? my.setBase.advanced : (v.advanced ?? {});
  return fields
    .map((f) =>
      f.type === "parts"
        ? `<fieldset class="advparts"><legend>${esc(f.name)}</legend><p class="meta">${esc(f.help)}</p><div class="createrow">${f.parts
            .map((p) => `<label class="field"><span>${esc(p.name)}</span>${advInput(p, now[f.name]?.[p.name], `data-adv="${esc(f.name)}" data-part="${esc(p.name)}" title="${esc(p.help)}"`)}</label>`)
            .join("")}</div></fieldset>`
        : `<label class="field"><span>${esc(f.name)}</span>${advInput(f, now[f.name], `data-adv="${esc(f.name)}"`)}<small class="meta">${esc(f.help)}</small></label>`,
    )
    .join("");
}

/**
 * What changed under Advanced: a value, an object of parts, or "" to go back to Proxmox's default. A control counts as
 * changed only when the person changed it from what was drawn, so a value the form can't show isn't rewritten by an
 * unrelated save (review 0.3.7).
 */
// A select drawn with no option marked shows its first one, so that is what it was drawn with.
const drawnValue = (el) => (el.tagName === "SELECT" ? (([...el.options].find((o) => o.defaultSelected) ?? el.options[0])?.value ?? "") : el.defaultValue);
const touched = (el) => el.value !== drawnValue(el);
function advancedChanges() {
  const out = {};
  const parts = {};
  const changedParts = new Set();
  document.querySelectorAll("#setform [data-adv]").forEach((el) => {
    const name = el.dataset.adv;
    if (el.dataset.part) {
      parts[name] ??= {};
      if (el.value !== "") parts[name][el.dataset.part] = el.value;
      if (touched(el)) changedParts.add(name);
    } else if (touched(el)) out[name] = el.value;
  });
  for (const name of changedParts) out[name] = Object.keys(parts[name]).length ? parts[name] : "";
  return out;
}

/* Changing a VM or container's settings. The whole tab is the form, and only what changed gets sent. */
const CPU_COMMON = [
  ["", "Proxmox default (kvm64)"],
  ["x86-64-v2-AES", "x86-64-v2-AES: moves between most hardware"],
  ["x86-64-v3", "x86-64-v3: newer, still portable"],
  ["host", "host: fastest, but needs matching hardware to move"],
];

const OS_WORDS = [
  ["l26", "Linux"],
  ["win11", "Windows 11 or Server 2022 and later"],
  ["win10", "Windows 10 or Server 2016 and 2019"],
  ["win8", "Windows 8 or Server 2012"],
  ["win7", "Windows 7 or Server 2008 R2"],
  ["l24", "Older Linux (2.4)"],
  ["solaris", "Solaris"],
  ["other", "Something else"],
];

const MACHINE_WORDS = [
  ["", "i440fx (default)"],
  ["q35", "q35 (newer, needed for PCIe passthrough)"],
];

const CONTROLLER_WORDS = [
  ["virtio-scsi-single", "VirtIO SCSI single (best for Linux)"],
  ["virtio-scsi-pci", "VirtIO SCSI"],
  ["lsi", "LSI 53C895A (works without drivers)"],
  ["lsi53c810", "LSI 53C810"],
  ["megasas", "MegaRAID SAS"],
  ["pvscsi", "VMware PVSCSI"],
];

export const DISPLAY_WORDS = [
  ["", "Default"],
  ["std", "Standard VGA"],
  ["virtio", "VirtIO GPU"],
  ["qxl", "SPICE (qxl)"],
  ["vmware", "VMware compatible"],
  ["serial0", "Serial console"],
  ["none", "None"],
];

const WAIT_WORDS = {
  memory: "Memory",
  cores: "Processor cores",
  sockets: "Sockets",
  cpu: "Processor type",
  balloon: "Memory it can shrink to",
  machine: "Machine type",
  scsihw: "Disk controller",
  vga: "Display",
  ostype: "Operating system",
  name: "Name",
  onboot: "Start at boot",
  swap: "Swap",
  agent: "Guest agent",
  tablet: "Tablet pointer",
  numa: "NUMA",
  cpulimit: "Processor limit",
  hostname: "Name",
  features: "Features",
  nameserver: "DNS servers",
  searchdomain: "Search domain",
  bios: "Starts with",
  // Added on a running VM, they wait for the next start too (0.3.9 lab: "A hardware change" said nothing).
  tpmstate0: "A TPM",
  efidisk0: "An EFI disk",
};

const pickOne = (id, choices, now) => {
  const list = choices.some(([k]) => k === now) ? choices : [...choices, [now, now]];
  return `<select data-set="${id}">${list.map(([k, l]) => `<option value="${esc(k)}" ${k === now ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
};

const setText = (id, label, now, extra = "") =>
  `<label class="field"><span>${label}</span><input data-set="${id}" value="${esc(now ?? "")}" autocomplete="off" autocapitalize="none" spellcheck="false" ${extra}></label>`;

const setNumber = (id, label, now, extra = "") => `<label class="field"><span>${label}</span><input data-set="${id}" type="number" value="${now ?? ""}" ${extra}></label>`;

const setGb = (id, label, mb, extra = "") =>
  `<label class="field"><span>${label}</span><input data-set="${id}" data-gb="1" type="number" min="0" step="0.25" value="${mb === null || mb === undefined ? "" : mb / 1024}" ${extra}></label>`;

const setCheck = (id, label, on) => `<label class="createcheck"><input data-set="${id}" type="checkbox" ${on ? "checked" : ""}> ${label}</label>`;

const setPick = (id, label, choices, now) => `<label class="field"><span>${label}</span>${pickOne(id, choices, now)}</label>`;

export function settingsPane(v) {
  const s = v.settings;
  if (!s) return `<p class="meta">Proxmox didn't return this guest's settings.</p>`;
  // What the form shows. Refreshes update v.settings but don't redraw the form, so changes are counted against this copy:
  // otherwise a field nobody touched here would be saved back over a change made elsewhere meanwhile (#56).
  my.setBase = { id: v.id, settings: { ...s }, advanced: structuredClone(v.advanced ?? {}) };
  const cpu = [...CPU_COMMON, ...(my.cpuTypes ?? []).filter((c) => !CPU_COMMON.some(([k]) => k === c)).map((c) => [c, c])];
  const common = `<h3 class="sethead">General</h3>
    ${setText("name", "Name", s.name, 'maxlength="63"')}
    <label class="field"><span>Notes</span><textarea data-set="notes" rows="3" maxlength="8000">${esc(s.notes)}</textarea></label>
    <div class="createrow">${setText("tags", "Tags, separated by spaces", s.tags)}${setNumber("startOrder", "Start order, if it matters", s.startOrder, 'min="1" max="999"')}</div>
    ${setCheck("onboot", "Start when its node starts", s.onboot)}
    ${setCheck("protection", "Protect from being deleted", s.protection)}`;
  const body =
    v.type === "qemu"
      ? `${common}
    <h3 class="sethead">Processor</h3>
    <div class="createrow">${setNumber("cores", "Cores", s.cores, 'min="1" max="128"')}${setNumber("sockets", "Sockets", s.sockets, 'min="1" max="4"')}</div>
    <p class="meta">Sockets: leave at 1 unless software inside is licensed per socket. Cores are what make it faster.</p>
    ${setPick("cpu", "Type", cpu, s.cpu)}
    <div class="setbtnrow"><button type="button" class="btn" data-devopts="cpu" data-slot="cpu">Processor flags</button><span class="meta">Nested virtualization, AES and the Spectre fixes, each on, off or as the type has it.</span></div>
    <div class="createrow">${setNumber("cpuLimit", "Limit in cores, blank for none", s.cpuLimit, 'min="0" max="128" step="0.25"')}</div>
    ${setCheck("numa", "NUMA: only for a big VM on a node with more than one physical processor", s.numa)}
    <h3 class="sethead">Memory</h3>
    <div class="createrow">${setGb("memoryMb", "Memory in GB", s.memoryMb, 'min="0.25"')}${setGb("balloonMb", "Can shrink to, in GB. Blank to stay fixed", s.balloonMb)}</div>
    <h3 class="sethead">System</h3>
    ${setPick("ostype", "Operating system", OS_WORDS, s.ostype)}
    <p class="setwarn">Starts with, Machine type and Disk controller have to match how the system inside was installed. Changing them on a VM that's already set up can stop it starting, Windows especially. Change them before installing, or with the drivers ready.</p>
    ${setPick(
      "bios",
      "Starts with",
      [
        ["seabios", "BIOS"],
        ["ovmf", "UEFI"],
      ],
      s.bios,
    )}
    ${setPick("machine", "Machine type", MACHINE_WORDS, s.machine)}
    ${setPick("scsihw", "Disk controller", CONTROLLER_WORDS, s.scsihw)}
    <div class="setbtnrow"><button type="button" class="btn" data-devopts="smbios" data-slot="smbios1">System information (SMBIOS)</button><span class="meta">The maker, model and serial number the system inside sees.</span></div>
    ${setPick("display", "Display", DISPLAY_WORDS, s.display)}
    ${setCheck("agent", "The guest agent is installed inside it", s.agent)}
    ${setCheck("tablet", "Tablet pointer, so the mouse tracks in the console", s.tablet)}
    ${setCheck("acpi", "ACPI, so Shut down works from BossMox. Leave on", s.acpi)}
    ${setCheck("kvm", "Hardware virtualization. Leave on: without it the VM runs many times slower", s.kvm)}`
      : `${common}
    <h3 class="sethead">Processor and memory</h3>
    <div class="createrow">${setNumber("cores", "Cores", s.cores, 'min="1" max="128"')}${setNumber("cpuLimit", "Limit in cores, blank for none", s.cpuLimit, 'min="0" max="128" step="0.25"')}</div>
    <div class="createrow">${setGb("memoryMb", "Memory in GB", s.memoryMb, 'min="0.25"')}${setGb("swapMb", "Swap in GB", s.swapMb)}</div>
    <h3 class="sethead">Network names</h3>
    <div class="createrow">${setText("dns", "DNS servers, blank to copy the node", s.dns)}${setText("searchDomain", "Search domain", s.searchDomain)}</div>
    <h3 class="sethead">Features</h3>
    ${setCheck("nesting", "Nesting, needed for Docker and some newer systems", s.nesting)}
    ${setCheck("keyctl", "Keyctl, also needed for Docker in an unprivileged container", s.keyctl)}
    ${setCheck("fuse", "FUSE file systems", s.fuse)}
    <p class="meta">System: ${esc(s.system || "unknown")}. ${s.unprivileged ? "Unprivileged" : "Privileged"} container. These can't be changed after it's made.</p>
    <p class="meta">${s.unprivileged ? "Unprivileged: root inside it is an ordinary user on the node, the safer kind." : "Privileged: root inside it is the node's real root. A few things need it, like some network file shares, but a break-in reaches the node."}</p>`;
  const advanced = `<details class="upgroup advgroup"><summary>Advanced: every other Proxmox option</summary><p class="meta">Proxmox's own names and help. Blank means Proxmox's default. ${helpAppLink("advanced-settings")}</p><div id="advbody">${advancedInputs(v)}</div></details>`;
  return `<form id="setform" autocomplete="off">${body}${advanced}<div class="setbar"><button type="button" class="btn" id="setundo" data-setundo="1" disabled>Undo changes</button><button type="button" class="btn primary" id="setsave" data-setsave="1" disabled>Save changes</button></div></form>
    <details class="upgroup"><summary>Technical details</summary><div class="raw">${Object.entries(v.tech)
      .map(([k, val]) => `<span>${esc(k)}</span><code>${esc(val)}</code>`)
      .join("")}</div></details>`;
}

function settingsChanges(v) {
  const out = {};
  const shown = my.setBase?.id === v.id ? my.setBase.settings : v.settings;
  document.querySelectorAll("#setform [data-set]").forEach((el) => {
    const key = el.dataset.set;
    const now = shown[key];
    let value = el.value;
    if (el.type === "checkbox") value = el.checked;
    else if (el.dataset.gb) value = el.value === "" ? null : Math.round(Number(el.value) * 1024);
    else if (el.type === "number") value = el.value === "" ? null : Number(el.value);
    else if (key === "tags")
      value = el.value
        .split(/[\s,;]+/)
        .filter(Boolean)
        .join(" ");
    else if (el.tagName === "TEXTAREA" || key === "name") value = el.value.trimEnd();
    if ((value ?? "") !== (now ?? "")) out[key] = value;
  });
  return out;
}

export function settingsTouched() {
  const v = selected();
  if (!v?.settings) return;
  const n = Object.keys(settingsChanges(v)).length + Object.keys(advancedChanges(v)).length;
  $("#setsave").disabled = !n;
  $("#setundo").disabled = !n;
  $("#setsave").textContent = n ? `Save ${n} ${n === 1 ? "change" : "changes"}` : "Save changes";
}

export function saveSettings() {
  const v = selected();
  const changes = settingsChanges(v);
  const advanced = advancedChanges(v);
  const name = changes.name;
  const taken = name && cluster().vms.find((g) => g.id !== v.id && g.name.toLowerCase() === name.toLowerCase());
  const go = () =>
    runAction("guest-settings", v.node, `Saving ${name ?? v.name}`, { ...guestBody(v), changes, advanced }, async () => {
      await refresh();
      await loadWaiting(v);
      renderDetail();
    });
  if (taken) return dialog(`<h3>That name's taken</h3><p>${esc(taken.name)} already exists. Pick another name.</p>${closeRow}`);
  // Proxmox saves this happily, then refuses to start the guest, so it's said here instead.
  const wanted = (changes.cores ?? v.settings.cores) * (changes.sockets ?? v.settings.sockets ?? 1);
  const has = cluster().nodes.find((n) => n.name === v.node)?.cores ?? 0;
  if (has && wanted > has)
    return dialog(
      `<h3>That's more than ${esc(v.node)} has</h3><p>${wanted} processor cores were asked for, and ${esc(v.node)} has ${has}. Proxmox wouldn't be able to start ${esc(v.name)}.</p>${closeRow}`,
    );
  const risky = ["bios", "machine", "scsihw"].filter((k) => k in changes);
  if (risky.length && !v.template) {
    // Say exactly which setting changes, from what to what, so "change it back" is something the person can do (ADR 0044).
    const LISTS = {
      bios: [
        "Starts with",
        [
          ["seabios", "BIOS"],
          ["ovmf", "UEFI"],
        ],
      ],
      machine: ["Machine type", MACHINE_WORDS],
      scsihw: ["Disk controller", CONTROLLER_WORDS],
    };
    const word = (k, value) => (LISTS[k][1].find(([x]) => x === (value ?? "")) ?? [value, value || "the default"])[1];
    const what = risky.map((k) => `${LISTS[k][0]}: ${word(k, v.settings[k])} to ${word(k, changes[k])}`).join(". ");
    return confirmAction(
      `Change how ${v.name} starts?`,
      `${what}. An installed system can stop starting after this, because it was set up for the old one. If it does, change it back to ${risky.map((k) => word(k, v.settings[k])).join(" and ")}.`,
      "Save changes",
      go,
      true,
    );
  }
  go();
}

export async function loadWaiting(v) {
  if (v.type === "lxc" && !v.running) return;
  try {
    const { waiting } = await signal(`api/guest-waiting?server=${encodeURIComponent(v.node)}&guest=${v.id}&type=${v.type}`);
    const had = JSON.stringify(my.waiting?.[v.id] ?? []);
    my.waiting = { ...my.waiting, [v.id]: waiting };
    if (my.sel === v.id && had !== JSON.stringify(waiting) && my.tab !== "settings") renderDetail();
    else if (my.sel === v.id) drawWaiting(v);
  } catch {
    /* the next look asks again */
  }
}

export function waitingWords(v) {
  const list = my.waiting?.[v.id] ?? [];
  if (!list.length) return "";
  const said = [
    ...new Set(list.map((w) => (w.key === "memory" ? `Memory, ${Number(w.next) / 1024} GB` : w.key === "cores" ? `Processor cores, ${w.next}` : (WAIT_WORDS[w.key] ?? "A hardware change")))),
  ];
  return `<div class="advice"><div><b>Waiting for a restart</b>${esc(said.join(". "))}. ${v.running ? "These apply the next time it's shut down and started." : "These apply when it next starts."}${v.running ? haRestartNote(v) : ""}</div></div>`;
}

function drawWaiting(v) {
  const box = $("#vmwaiting");
  if (box) box.innerHTML = waitingWords(v);
}

export function forceBios(id) {
  const v = cluster().vms.find((g) => g.id === id);
  if (!v.running) return startToBootMenu(id);
  confirmAction(
    `Restart ${v.name} into its boot menu?`,
    "It restarts right away, like pressing the reset button. Anything unsaved inside it is lost.",
    "Restart now",
    async () => {
      const state = $("#vncstate");
      const was = state?.textContent;
      if (state) state.textContent = "Restarting to the boot menu.";
      try {
        const res = await post("api/action/guest-boot-menu", { server: v.node, ...guestBody(v), confirm: String(v.id) });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error);
      } catch (err) {
        failDialog(`${v.name} didn't restart`, err);
      }
      if (state?.isConnected) state.textContent = was;
    },
    true,
  );
}

/** Goes straight to the console, because the menu is why they pressed the button. */
async function startToBootMenu(id) {
  const v = cluster().vms.find((g) => g.id === id);
  dialog(`<h3>Starting ${esc(v.name)}</h3><p>BossMox is getting it to the boot menu, then opens the console.</p>`);
  try {
    const res = await post("api/action/guest-boot-menu", { server: v.node, ...guestBody(v), confirm: String(v.id) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    closeDialog();
    await refresh();
    renderDetail();
    show("console", { guest: v.id });
  } catch (err) {
    failDialog(`${v.name} didn't start`, err);
  }
}

const discName = (disc) => (disc === "" ? "Empty" : disc === "cdrom" ? "The node's own disc drive" : disc.split("/").pop());

/** Every disc drive a VM has (ADR 0026). With none, the usual ide2 drive can still be given a disc. */
export function discSection(v, lock = "1") {
  const drives = v.discDrives ?? [];
  // A template's drives can't change (review 0.3.8): no buttons.
  const add = lock ? `<button class="btn" data-discdriveadd="1">Add a disc drive</button>` : "";
  if (!drives.length)
    return `<div class="hwhead"><h3>Disc drive</h3><span class="actions">${v.discLocked || !lock ? "" : `<button class="btn" data-gdisc="ide2">Change disc</button>`}${add}</span></div><div class="snap"><div>${v.discLocked ? "None" : "Empty"}</div></div>`;
  return `<div class="hwhead"><h3>${drives.length > 1 ? "Disc drives" : "Disc drive"}</h3>${add}</div>${drives
    .map(
      (d) =>
        `<div class="snap"><div>${esc(discName(d.disc))}<small>${esc(d.slot)}</small></div>${lock ? `<div class="actions"><button class="btn" data-gdisc="${esc(d.slot)}">Change disc</button><button class="btn" data-discdriveremove="${esc(d.slot)}">Remove</button></div>` : ""}</div>`,
    )
    .join("")}`;
}

export async function askGuestDisc(slot = "ide2") {
  const v = selected();
  my.discSlot = slot;
  const now = (v.discDrives ?? []).find((d) => d.slot === slot)?.disc ?? v.disc;
  let discs;
  try {
    discs = (await planFor(v)).installers;
  } catch (err) {
    return failDialog("Couldn't list the discs", err);
  }
  const known = discs.some((d) => d.volid === now);
  dialog(`<h3>Change the disc in ${esc(v.name)}${(v.discDrives ?? []).length > 1 ? `, ${esc(slot)}` : ""}</h3>
    <label class="field restartname"><span>Installer disc</span><select id="gdisc"><option value="">No disc</option>${now && !known ? `<option value="${esc(now)}" selected>${esc(discName(now))}</option>` : ""}${discs.map((d) => `<option value="${esc(d.volid)}" ${d.volid === now ? "selected" : ""}>${esc(d.label)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-gdiscgo="1">Save</button></div>`);
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("bootmenu", (d) => forceBios(+d.bootmenu));
onClick("setsave", () => saveSettings());
onClick("setundo", () => renderDetail());
onClick("gdisc", (d) => askGuestDisc(d.gdisc === "1" ? "ide2" : d.gdisc));
onClick("gdiscgo", (d) => {
  if (d.gdiscgo) {
    const v = selected();
    return runAction("guest-disc", v.node, `Changing the disc in ${v.name}`, { ...guestBody(v), slot: my.discSlot ?? "ide2", disc: $("#gdisc").value }, after);
  }
});
onChange((e) => {
  if (e.target.closest?.("#setform")) settingsTouched();
  return NEXT;
});
onInput((e) => {
  if (e.target.closest?.("#setform")) settingsTouched();
  return NEXT;
});
