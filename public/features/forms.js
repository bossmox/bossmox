/* Pickers used by several forms: storage pools, bridges, backup warnings. */
import { esc } from "../core/dom.js";
import { signal } from "../core/api.js";
import { dialog } from "../core/dialog.js";
import { NEXT, onChange } from "../core/events.js";
import { netOf, storeList, storeMap } from "./places.js";

/**
 * Nothing on the node can hold this. Say so, and offer the fix instead of stopping (ADR 0014): a storage that
 * could hold it gets a button to start doing so, otherwise the way to add one.
 */
let noPlace = null;
/** The storage noPlaceFor last offered to open up for a use, or null. */
export const offeredPlace = () => noPlace;

export function noPlaceFor(title, server, use) {
  const words = USE_WORDS[use].toLowerCase().replace(/\bvm\b/g, "VM");
  const could = (storeList() ?? []).filter((x) => !x.disabled && x.usesAllowed.includes(use) && !x.uses.includes(use) && (!x.nodes.length || x.nodes.includes(server)));
  const pick = could[0];
  noPlace = pick ? { id: pick.id, uses: [...pick.uses, use] } : null;
  dialog(`<h3>${esc(title)}</h3><p>${esc(server)} has no storage set up for ${esc(words)}.${pick ? ` ${esc(pick.id)} can hold them too, without changing anything already on it.` : " Add a NAS, or make storage on an empty disk, and pick this as one of the things it's for."}</p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button>${pick ? `<button class="btn primary" data-noplace="1">Let ${esc(pick.id)} hold ${esc(words)}</button>` : `<button class="btn primary" data-openstore="1">Open Storage</button>`}</div>`);
}

/* Hardware */
export const planFor = (v) => signal(`api/create-plan?server=${encodeURIComponent(v.node)}&kind=${v.type}`);

/** Where a storage is and what it can't do, in a few words, from the storage map. Empty until the map has loaded. */
function poolWords(node, id) {
  const m = storeMap(node);
  if (!m) return "";
  for (const g of m.groups) {
    const p = g.pools.find((x) => x.id === id);
    if (p)
      return `${g.disks.some((d) => d.system) ? "on the system disk" : `on ${g.disks.map((d) => (d.model ? `${d.model} (${d.path})` : d.path)).join(" + ")}`}${p.snapshots.startsWith("Snapshots don't") ? ", no snapshots" : ""}`;
  }
  const n = m.network.find((x) => x.id === id);
  return n ? `${n.title.toLowerCase()}${n.details ? ` at ${n.details}` : ""}` : "";
}

export const poolOption = (node, s, selected = false) => {
  const words = poolWords(node, s.name ?? s);
  const free = s.freeGb === undefined ? "" : `, ${s.freeGb} GB free`;
  return `<option value="${esc(s.name ?? s)}" ${selected ? "selected" : ""}>${esc(s.name ?? s)}${words ? `, ${esc(words)}` : ""}${free}</option>`;
};

export const storageOptions = (plan, node = plan.server) => plan.storages.map((s) => poolOption(node, s)).join("");

/** A backup on the same computer as the guests goes down with it. Said under every place a backup is saved. */
export function backupWarning(node, id) {
  const m = storeMap(node);
  if (!m || m.network.some((p) => p.id === id)) return "";
  const g = m.groups.find((x) => x.pools.some((p) => p.id === id));
  if (!g) return "";
  return g.disks.some((d) => d.system)
    ? "This is the system disk, the same drive Proxmox runs from. If that drive fails, these backups go with it. A NAS, or at least another drive, is much safer."
    : "This drive is in the same computer as the guests. If the computer fails or is stolen, the backups go with it. A NAS is safer.";
}

export const backupWarnLine = (node, id) => `<p class="meta warnline" data-bkwarnfor="${esc(node)}">${esc(backupWarning(node, id))}</p>`;

/** A network as a person sees it: the node's own network, a port it's plugged into, or guests only. */
function bridgeWords(node, name) {
  const i = netOf(node)?.interfaces?.find((x) => x.name === name);
  if (!i) return name;
  if (i.gateway) return `${name}, the network the node itself is on`;
  if (i.ports?.length) return `${name}, connected to ${i.ports.join(" and ")}`;
  return `${name}, guests only: no network port, so they can only reach each other`;
}

export const bridgeOptions = (node, list) => list.map((b) => `<option value="${esc(b)}">${esc(bridgeWords(node, b))}</option>`).join("");

/* Buttons and fields this module answers (ADR 0046). */
onChange((e) => {
  if (e.target.dataset?.bkwarn) {
    const line = e.target.closest("#dialog")?.querySelector(".warnline");
    if (line) line.textContent = backupWarning(e.target.dataset.bkwarn, e.target.value);
  }
  return NEXT;
});

export const guestBody = (v) => ({ guest: String(v.id), type: v.type });

export const USE_WORDS = { images: "VM disks", rootdir: "Container disks", backup: "Backups", iso: "Installer discs", vztmpl: "Container templates" };

/* Keep this guest running (ADR 0036): Proxmox HA for one guest. */
export const HA_WORDS = {
  started: "Protected and running",
  stopped: "Protected, kept off",
  error: "HA gave up on it: Health check has the fix",
  fence: "Its node failed; HA is fencing it",
  recovery: "HA is starting it on another node",
  migrate: "HA is moving it",
  relocate: "HA is moving it",
  disabled: "Protected, but HA is set to leave it off",
  freeze: "Waiting for its node to come back",
  request_stop: "HA is stopping it",
  ignored: "HA is ignoring it for now",
};
