/* Frame 1 (ADR 0055): a list of named Proxmox things, drawn from the server's description of the type. */
import { helpAppLink } from "./help-link.js";
import { $, esc } from "../core/dom.js";
import { post, signal } from "../core/api.js";
import { closeRow, confirmAction, dialog, formError } from "../core/dialog.js";
import { NEXT, onChange, onClick } from "../core/events.js";
import { cluster } from "../core/live.js";

const loaded = {};
const loadedAt = {};
const devices = {};
/** Drawn again on every Settings refresh; read from Proxmox at most this often. */
const FRESH_MS = 30 * 1000;

/** A section for one type: its items, Add, and Change / Delete on each. Draws into #obj-<kind> once loaded. */
export function objectSection(kind, title, intro) {
  if (!loaded[kind] || Date.now() - (loadedAt[kind] ?? 0) > FRESH_MS) queueMicrotask(() => loadObjects(kind));
  return `<h3 class="sthd">${esc(title)}</h3><p class="meta">${esc(intro)} ${helpAppLink("usb-and-pci-devices")}</p><div class="stgroup objlist" id="obj-${esc(kind)}">${listHtml(kind)}</div>`;
}

async function loadObjects(kind) {
  loadedAt[kind] = Date.now();
  try {
    loaded[kind] = await signal(`api/objects?kind=${encodeURIComponent(kind)}`);
  } catch (err) {
    loaded[kind] = { error: err.message };
  }
  const box = $(`#obj-${kind}`);
  if (box) box.innerHTML = listHtml(kind);
}

const summary = (item) =>
  Array.isArray(item.map)
    ? item.map.map((m) => `${m.node}${m.path ? ` ${m.path}` : ""}${m.id ? ` (${m.id})` : ""}`).join(", ")
    : "";

function listHtml(kind) {
  const t = loaded[kind];
  if (!t) return `<p class="meta">Reading them from Proxmox…</p>`;
  if (t.error) return `<p class="meta">${esc(t.error)}</p>`;
  const rows = t.items.length
    ? t.items
        .map(
          (item) => `<div class="setrow"><div class="hctext"><b>${esc(item.id)}</b><small>${esc(item.description ?? "")}</small><small>${esc(summary(item))}</small></div>
      <div class="objacts"><button class="btn small" data-objedit="${esc(kind)}:${esc(item.id)}">Change</button><button class="btn small" data-objdel="${esc(kind)}:${esc(item.id)}">Delete</button></div></div>`,
        )
        .join("")
    : `<p class="meta">None yet.</p>`;
  return `${rows}<div class="row-end"><button class="btn" data-objadd="${esc(kind)}">Add a ${esc(t.noun)}</button></div>`;
}

/* The add or change dialog. A list of per-node entries gets a row per node, with that node's devices to pick from. */
function fieldHtml(f, value, adding) {
  if (f.name === "id" && !adding) return "";
  if (f.list && f.type === "parts") {
    const rows = (value ?? []).length ? value : [{}];
    return `<fieldset class="advparts objmap" data-objlist="${esc(f.name)}"><legend>${esc(f.label)}</legend><p class="meta">${esc(f.help)}</p>
      <div class="objrows">${rows.map((r) => entryHtml(f, r)).join("")}</div>
      <button type="button" class="btn small" data-objrow="${esc(f.name)}">Add another node</button></fieldset>`;
  }
  if (f.type === "boolean")
    return `<label class="createcheck"><input type="checkbox" data-objf="${esc(f.name)}" ${value === 1 || value === "1" || value === true ? "checked" : ""}> ${esc(f.label)}</label>`;
  return `<label class="field"><span>${esc(f.label)}</span><input data-objf="${esc(f.name)}" value="${esc(value ?? "")}" autocomplete="off" spellcheck="false"><small class="meta">${esc(f.help)}</small></label>`;
}

function entryHtml(f, r) {
  const nodes = (cluster()?.nodes ?? []).map((n) => n.name);
  const others = f.parts.filter((p) => p.name !== "node");
  return `<div class="objrow createrow" data-objentry="1">
    <label class="field"><span>Node</span><select data-part="node" data-pickfrom="${esc(f.pickFrom ?? "")}"><option value="">Pick a node</option>${nodes.map((n) => `<option ${n === r.node ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
    ${f.pickFrom ? `<label class="field"><span>Device</span><select data-devpick="1"><option value="">${r.node ? "Pick a device, or type it below" : "Pick a node first"}</option></select></label>` : ""}
    ${others.map((p) => `<label class="field"><span>${esc(p.label ?? p.name)}</span><input data-part="${esc(p.name)}" value="${esc(r[p.name] ?? "")}" title="${esc(p.help)}" autocomplete="off" spellcheck="false"></label>`).join("")}
  </div>`;
}

function openForm(kind, id) {
  const t = loaded[kind];
  if (!t) return;
  const item = id ? t.items.find((i) => i.id === id) : null;
  dialog(`<h3>${item ? `Change ${esc(item.id)}` : `Add a ${esc(t.noun)}`}</h3><form id="objform" data-kind="${esc(kind)}" data-id="${esc(id ?? "")}">${t.form.map((f) => fieldHtml(f, item?.[f.name], !item)).join("")}
    <p class="loginerr" id="formerr" hidden></p></form>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-objsave="1">${item ? "Save" : "Add"}</button></div>`);
  document.querySelectorAll("#objform [data-pickfrom]").forEach((s) => {
    if (s.value) loadDevices(s);
  });
}

async function loadDevices(select) {
  const node = select.value;
  const bus = select.dataset.pickfrom;
  const pick = select.closest("[data-objentry]")?.querySelector("[data-devpick]");
  if (!bus || !pick) return;
  if (!node) {
    pick.innerHTML = `<option value="">Pick a node first</option>`;
    return;
  }
  const key = `${bus}:${node}`;
  try {
    devices[key] ??= (await signal(`api/node-devices?server=${encodeURIComponent(node)}&bus=${bus}`)).devices;
  } catch {
    devices[key] = [];
  }
  const list = devices[key];
  pick.innerHTML = `<option value="">${list.length ? "Pick a device, or type it below" : `None found on ${esc(node)}: type it below`}</option>${list
    .map((d, i) => `<option value="${i}">${esc(d.label)} (${esc(d.path ?? d.id)})</option>`)
    .join("")}`;
}

function readForm() {
  const form = $("#objform");
  const values = {};
  form.querySelectorAll("[data-objf]").forEach((el) => {
    values[el.dataset.objf] = el.type === "checkbox" ? el.checked : el.value.trim();
  });
  form.querySelectorAll("[data-objlist]").forEach((set) => {
    values[set.dataset.objlist] = [...set.querySelectorAll("[data-objentry]")]
      .map((row) => {
        const entry = {};
        row.querySelectorAll("[data-part]").forEach((el) => {
          if (el.value.trim()) entry[el.dataset.part] = el.value.trim();
        });
        return entry;
      })
      .filter((e) => Object.keys(e).length);
  });
  return values;
}

async function save() {
  const form = $("#objform");
  const kind = form.dataset.kind;
  const id = form.dataset.id;
  const values = readForm();
  // A change sends only what's different; an emptied field goes back to Proxmox's default.
  if (id) {
    const was = loaded[kind].items.find((i) => i.id === id) ?? {};
    for (const k of Object.keys(values)) if (JSON.stringify(values[k]) === JSON.stringify(was[k] ?? (Array.isArray(values[k]) ? [] : ""))) delete values[k];
  }
  const res = await post(`api/action/${id ? "object-edit" : "object-add"}`, { server: cluster()?.nodes[0]?.name, kind, ...(id ? { id } : {}), values });
  const body = await res.json();
  if (!res.ok) return formError(body.error);
  dialog(`<h3>${id ? "Saved" : "Added"}</h3><p>${esc(id || values.id)} is ${id ? "changed" : "ready to use"}.</p>${closeRow}`);
  loadObjects(kind);
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("objadd", (d) => openForm(d.objadd));
onClick("objedit", (d) => {
  const at = d.objedit.indexOf(":");
  openForm(d.objedit.slice(0, at), d.objedit.slice(at + 1));
});
onClick("objdel", (d) => {
  const at = d.objdel.indexOf(":");
  const kind = d.objdel.slice(0, at);
  const id = d.objdel.slice(at + 1);
  confirmAction(
    `Delete ${id}?`,
    `VMs that use ${id} can't start with it until it's added again. The devices themselves aren't touched.`,
    `Delete ${id}`,
    async () => {
      const res = await post("api/action/object-delete", { server: cluster()?.nodes[0]?.name, kind, id, confirm: id });
      const body = await res.json();
      if (!res.ok) return dialog(`<h3>Couldn't delete ${esc(id)}</h3><p class="loginerr">${esc(body.error)}</p>${closeRow}`);
      loadObjects(kind);
    },
    true,
  );
});
onClick("objrow", (d) => {
  const set = document.querySelector(`[data-objlist="${CSS.escape(d.objrow)}"] .objrows`);
  const kind = $("#objform")?.dataset.kind;
  const f = loaded[kind]?.form.find((x) => x.name === d.objrow);
  if (set && f) set.insertAdjacentHTML("beforeend", entryHtml(f, {}));
});
onClick("objsave", () => save());
onChange((e) => {
  if (e.target.dataset?.pickfrom !== undefined && e.target.closest?.("#objform")) {
    loadDevices(e.target);
    return;
  }
  if (e.target.dataset?.devpick && e.target.closest?.("#objform")) {
    // Picking a device fills in what Proxmox needs to find it again.
    const row = e.target.closest("[data-objentry]");
    const node = row.querySelector("[data-part=node]");
    const d = devices[`${node.dataset.pickfrom}:${node.value}`]?.[Number(e.target.value)];
    if (d) for (const k of ["id", "path", "iommugroup"]) if (row.querySelector(`[data-part="${k}"]`) && d[k] !== undefined) row.querySelector(`[data-part="${k}"]`).value = d[k];
    return;
  }
  return NEXT;
});
