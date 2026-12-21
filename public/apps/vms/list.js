/* VMs and Containers: the list. */
import { haBadge } from "../../features/ha.js";
import { helpAppLink } from "../../features/help-link.js";
import { $, esc } from "../../core/dom.js";
import { loadAddress, renderDetail } from "./detail.js";
import { GUEST_SORTS, GUEST_TYPES, guestList, guestTypeWord, saveGuestListPref, shownGuest } from "../../features/guest-list.js";
import { NEXT, onChange, onClick, onInput } from "../../core/events.js";
import { isOpen, openWin, registerApp, render } from "../../core/windows.js";
import { my } from "./state.js";
import { cluster, onNewData, onRefresh, onlineNodes } from "../../core/live.js";
import { onAhead } from "../../core/ahead.js";
import { loadCpuTypes, loadWaiting } from "./settings.js";
import { checkSnapshots } from "./lifecycle.js";
import { listen, onSignOut } from "../../core/bus.js";
import { askSeveral, loadSeveral, SEVERAL_WORDS, severalLine } from "../../features/several.js";

/* VMs and Containers */
export const selected = () => cluster()?.vms.find((v) => v.id === my.sel) ?? null;

// A small screen for a VM, a box for a container, drawn like the app glyphs.
const TYPE_GLYPH = {
  qemu: '<rect x="4" y="6" width="24" height="16" rx="2"/><path d="M11 27h10M16 22v5"/>',
  lxc: '<path d="M16 4l11 6v12l-11 6-11-6V10z"/><path d="M5 10l11 6 11-6M16 16v12"/>',
};

// Named in the list, where the icon is the only sign of the type; hidden where the word is printed beside it.
export const typeIcon = (v, named = true) =>
  `<svg class="gtype" viewBox="0 0 32 32" ${named ? `role="img" aria-label="${guestTypeWord(v)}"><title>${guestTypeWord(v)}</title>` : 'aria-hidden="true">'}${TYPE_GLYPH[v.type] ?? TYPE_GLYPH.qemu}</svg>`;

export const dotClass = (v) => (v.issues.length ? "warn" : v.running ? "running" : "");

export const stateWord = (v) => `${v.template ? "Template" : v.paused ? "Paused" : v.running ? "Running" : v.hibernated ? "Hibernated" : "Shut down"} on ${v.node}`;

export function vmsShell() {
  return `<div class="vms"><aside>
    <div class="tools"><div class="pair wide"><input class="search" id="vmq" type="search" placeholder="Find a VM or container" aria-label="Find a VM or container" value="${esc(my.q)}">
    <select class="search" id="vmsort" aria-label="Sort by">${GUEST_SORTS.map(([k, l]) => `<option value="${k}" ${k === my.vmSort ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="pair"><select class="search" id="vmnode" aria-label="Show VMs and containers on"></select>
    <select class="search" id="vmtype" aria-label="Show which type">${GUEST_TYPES.map(([k, l]) => `<option value="${k}" ${k === my.vmType ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="segrow"><div class="seg" id="seg"></div><button class="btn small" data-vmselect="1" id="vmselect">${my.picking ? "Done" : "Select"}</button></div></div>
    <div id="severalline">${severalLine()}</div>
    <div id="vmlist"></div><div id="vmbar"></div></aside><div id="vmdetail"></div></div>`;
}

export const shownList = () => guestList(cluster()?.vms ?? [], { q: my.q, node: my.vmNode, state: my.filter, type: my.vmType, sort: my.vmSort });

/**
 * After a filter, sort or search change, or when the window opens: if the guest in the detail pane is no longer in
 * the list, the pane moves to the first guest the list shows, so its buttons never act on a hidden guest. Not on the
 * timed refresh, which leaves a Settings form alone while someone is editing it.
 */
export function refilter() {
  const keep = shownGuest(shownList(), my.sel);
  const moved = keep !== my.sel;
  if (moved) {
    my.sel = keep;
    my.tab = "overview";
  }
  renderList();
  if (moved) renderDetail();
}

export function renderList() {
  if (!$("#vmlist")) return;
  $("#seg").innerHTML = [
    ["all", "All"],
    ["running", "Running"],
    ["look", "Needs a look"],
  ]
    .map(([k, l]) => `<button class="${my.filter === k ? "on" : ""}" data-filter="${k}">${l}</button>`)
    .join("");
  if (!cluster()) {
    $("#vmlist").innerHTML = `<p class="empty">Waiting for Proxmox.</p>`;
    return;
  }
  // Only nodes that exist now; one that left the cluster drops back to every node.
  const names = cluster().nodes.map((n) => n.name);
  if (my.vmNode && !names.includes(my.vmNode)) my.vmNode = "";
  $("#vmnode").innerHTML = `<option value="">Every node</option>${names.map((n) => `<option value="${esc(n)}" ${n === my.vmNode ? "selected" : ""}>On ${esc(n)}</option>`).join("")}`;
  const list = shownList();
  const what = { all: "VMs or containers", qemu: "VMs", lxc: "containers" }[my.vmType];
  const picked = my.picked ?? new Set();
  $("#vmlist").innerHTML = list.length
    ? list
        .map((v) =>
          my.picking
            ? `<button class="row guest pickrow ${picked.has(v.id) && !v.template ? "picked" : ""}" ${v.template ? 'disabled title="Templates are left out"' : `data-pickone="${v.id}"`} aria-pressed="${picked.has(v.id)}">
      <span class="tick" aria-hidden="true"></span><b>${esc(v.name)}</b>${typeIcon(v)}<small>${esc(stateWord(v))}${v.ha ? ` ${haBadge(v.ha)}` : ""}</small></button>`
            : `<button class="row guest ${v.id === my.sel ? "on" : ""}" data-pick="${v.id}">
      <span class="dot ${dotClass(v)}"></span><b>${esc(v.name)}</b>${typeIcon(v)}<small>${esc(stateWord(v))}${v.ha ? ` ${haBadge(v.ha)}` : ""}</small></button>`,
        )
        .join("")
    : `<p class="empty">No ${what} match${my.vmNode ? ` on ${esc(my.vmNode)}` : ""}. Try a different word or filter.</p>`;
  drawPickBar(list);
}

/* Several at once (ADR 0055): Select turns the list into tick boxes, and the bar acts on every ticked guest. */
function drawPickBar(list) {
  document.querySelector(".vms")?.classList.toggle("picking", Boolean(my.picking));
  const bar = $("#vmbar");
  const button = $("#vmselect");
  if (button) button.textContent = my.picking ? "Done" : "Select";
  if (!bar) return;
  if (!my.picking) {
    bar.innerHTML = "";
    return;
  }
  const n = pickedGuests().length;
  // Templates can't be ticked, so they don't count towards "all shown".
  const tickable = list.filter((v) => !v.template);
  const allShown = tickable.length > 0 && tickable.every((v) => my.picked?.has(v.id));
  bar.innerHTML = `<div class="pickbar"><span>${n ? `${n} selected` : "Tick the guests to act on"} ${helpAppLink("several-at-once")}</span><button class="btn small" data-pickall="${allShown ? "none" : "all"}">${allShown ? "Clear" : "All shown"}</button>
    <div class="pickacts">${Object.entries(SEVERAL_WORDS)
      .map(([k, w]) => `<button class="btn small" data-several="${k}" ${n ? "" : "disabled"}>${w.verb}</button>`)
      .join("")}</div></div>`;
}
const pickedGuests = () => (cluster()?.vms ?? []).filter((v) => my.picked?.has(v.id) && !v.template);

/* Buttons and fields this module answers (ADR 0046). */
onClick("vmselect", () => {
  my.picking = !my.picking;
  my.picked = new Set();
  renderList();
});
onClick("pickone", (d) => {
  const id = +d.pickone;
  my.picked ??= new Set();
  if (my.picked.has(id)) my.picked.delete(id);
  else my.picked.add(id);
  renderList();
});
onClick("pickall", (d) => {
  my.picked = new Set(
    d.pickall === "all"
      ? shownList()
          .filter((v) => !v.template)
          .map((v) => v.id)
      : [],
  );
  renderList();
});
onClick("several", (d) => {
  const guests = pickedGuests();
  if (guests.length) askSeveral(d.several, guests, guests[0].node);
});
listen("several-changed", () => {
  const line = $("#severalline");
  if (line) line.innerHTML = severalLine();
});
onClick("vm", (d) => {
  if (d.vm) {
    my.sel = +d.vm;
    my.tab = "overview";
    my.filter = "all";
    // Shown in the list too, whatever node or type was picked. Not saved: the stored type is used again on the next page load.
    my.vmNode = "";
    my.vmType = "all";
    my.q = "";
    openWin("vms");
    return render("vms");
  }
});
onClick("pick", (d) => {
  if (d.pick) {
    my.sel = +d.pick;
    my.tab = "overview";
    renderList();
    return renderDetail();
  }
});
onClick("filter", (d) => {
  if (d.filter) {
    my.filter = d.filter;
    return refilter();
  }
});
onChange((e) => {
  if (e.target.id === "vmnode") {
    my.vmNode = e.target.value;
    return refilter();
  }
  return NEXT;
});
onChange((e) => {
  if (e.target.id === "vmtype" || e.target.id === "vmsort") {
    if (e.target.id === "vmtype") my.vmType = e.target.value;
    else my.vmSort = e.target.value;
    saveGuestListPref(e.target.id === "vmtype" ? "type" : "sort", e.target.value);
    return refilter();
  }
  return NEXT;
});
onInput((e) => {
  if (e.target.id === "vmq") {
    my.q = e.target.value;
    refilter();
  }
  return NEXT;
});

/* The window (ADR 0046). show("vms", id) opens it on that guest, with the list cleared to show it. */
registerApp("vms", {
  title: "VMs and Containers",
  color: "#0E7EA6",
  w: 920,
  h: 610,
  glyph: '<rect x="4" y="5" width="24" height="16" rx="2"/><path d="M11 27h10M16 21v6"/><path d="M12 13l3 3 5-6"/>',
  tools: `<button class="btn tbarbtn" data-open="create">Create</button>`,
  ahead: true,
  view: vmsShell,
  opened: () => {
    const keep = cluster() ? shownGuest(shownList(), my.sel) : my.sel;
    if (keep !== my.sel) {
      my.sel = keep;
      my.tab = "overview";
    }
    renderList();
    renderDetail();
  },
  show: (id) => {
    my.sel = id;
    my.tab = "overview";
    my.filter = "all";
    my.vmNode = "";
    my.vmType = "all";
    my.q = "";
    openWin("vms");
    render("vms");
  },
});
onNewData(() => {
  // The first guest the list shows, with the filter and sort this browser remembers (review 2026-11-18).
  if (my.sel === null) my.sel = shownGuest(shownList(), null);
});
onRefresh(() => {
  renderList();
  if (my.tab !== "settings") renderDetail();
});
onAhead(30, async ({ first }) => {
  if (first) await Promise.all([loadCpuTypes(onlineNodes()[0]), loadSeveral()]);
});
onAhead(90, async ({ first, current }) => {
  if (!first && !isOpen("vms")) return;
  for (const v of cluster()?.vms ?? []) {
    if (!current()) return;
    if (v.running) await loadAddress(v);
    if (!v.template) await loadWaiting(v);
    if (!v.template) await checkSnapshots(v);
  }
});
listen("usage-range", () => {
  if (isOpen("vms")) renderDetail();
});
onSignOut(() => {
  my.sel = null;
  // Replication read in the last 30 s and what dialogs showed belong to the person who signed out (round 1).
  my.repl = null;
  my.replShown = null;
  my.busShown = null;
  my.fwShown = null;
  my.devShown = null;
  my.eraseShown = null;
  my.picking = false;
  my.picked = new Set();
  my.waiting = {};
  my.addresses = {};
  my.snapSupport = null;
});
