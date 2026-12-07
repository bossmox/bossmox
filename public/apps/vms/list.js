/* VMs and Containers: the list. */
import { $, esc } from "../../core/dom.js";
import { S } from "../../core/state.js";
import { renderDetail } from "./detail.js";
import { GUEST_SORTS, GUEST_TYPES, guestList, guestTypeWord, saveGuestListPref, shownGuest } from "../../features/guest-list.js";
import { NEXT, onChange, onClick, onInput } from "../../core/events.js";
import { openWin, render } from "../../core/windows.js";

/* VMs and Containers */
export const selected = () => S.data?.vms.find((v) => v.id === S.sel) ?? null;

// A small screen for a VM, a box for a container, drawn like the app glyphs.
const TYPE_GLYPH = {
  qemu: '<rect x="4" y="6" width="24" height="16" rx="2"/><path d="M11 27h10M16 22v5"/>',
  lxc: '<path d="M16 4l11 6v12l-11 6-11-6V10z"/><path d="M5 10l11 6 11-6M16 16v12"/>',
};

// Named in the list, where the icon is the only sign of the type; hidden where the word is printed beside it.
export const typeIcon = (v, named = true) =>
  `<svg class="gtype" viewBox="0 0 32 32" ${named ? `role="img" aria-label="${guestTypeWord(v)}"><title>${guestTypeWord(v)}</title>` : 'aria-hidden="true">'}${TYPE_GLYPH[v.type] ?? TYPE_GLYPH.qemu}</svg>`;

export const dotClass = (v) => (v.issues.length ? "warn" : v.running ? "running" : "");

export const stateWord = (v) => `${v.template ? "Template" : v.paused ? "Paused" : v.running ? "Running" : "Shut down"} on ${v.node}`;

export function vmsShell() {
  return `<div class="vms"><aside>
    <div class="tools"><div class="pair wide"><input class="search" id="vmq" type="search" placeholder="Find a VM or container" aria-label="Find a VM or container" value="${esc(S.q)}">
    <select class="search" id="vmsort" aria-label="Sort by">${GUEST_SORTS.map(([k, l]) => `<option value="${k}" ${k === S.vmSort ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="pair"><select class="search" id="vmnode" aria-label="Show VMs and containers on"></select>
    <select class="search" id="vmtype" aria-label="Show which type">${GUEST_TYPES.map(([k, l]) => `<option value="${k}" ${k === S.vmType ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="seg" id="seg"></div></div>
    <div id="vmlist"></div></aside><div id="vmdetail"></div></div>`;
}

export const shownList = () => guestList(S.data?.vms ?? [], { q: S.q, node: S.vmNode, state: S.filter, type: S.vmType, sort: S.vmSort });

/**
 * After a filter, sort or search change, or when the window opens: if the guest in the detail pane is no longer in
 * the list, the pane moves to the first guest the list shows, so its buttons never act on a hidden guest. Not on the
 * timed refresh, which leaves a Settings form alone while someone is editing it.
 */
export function refilter() {
  const keep = shownGuest(shownList(), S.sel);
  const moved = keep !== S.sel;
  if (moved) {
    S.sel = keep;
    S.tab = "overview";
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
    .map(([k, l]) => `<button class="${S.filter === k ? "on" : ""}" data-filter="${k}">${l}</button>`)
    .join("");
  if (!S.data) {
    $("#vmlist").innerHTML = `<p class="empty">Waiting for Proxmox.</p>`;
    return;
  }
  // Only nodes that exist now; one that left the cluster drops back to every node.
  const names = S.data.nodes.map((n) => n.name);
  if (S.vmNode && !names.includes(S.vmNode)) S.vmNode = "";
  $("#vmnode").innerHTML = `<option value="">Every node</option>${names.map((n) => `<option value="${esc(n)}" ${n === S.vmNode ? "selected" : ""}>On ${esc(n)}</option>`).join("")}`;
  const list = shownList();
  const what = { all: "VMs or containers", qemu: "VMs", lxc: "containers" }[S.vmType];
  $("#vmlist").innerHTML = list.length
    ? list
        .map(
          (v) => `<button class="row guest ${v.id === S.sel ? "on" : ""}" data-pick="${v.id}">
      <span class="dot ${dotClass(v)}"></span><b>${esc(v.name)}</b>${typeIcon(v)}<small>${esc(stateWord(v))}</small></button>`,
        )
        .join("")
    : `<p class="empty">No ${what} match${S.vmNode ? ` on ${esc(S.vmNode)}` : ""}. Try a different word or filter.</p>`;
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("vm", (d) => {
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
});
onClick("pick", (d) => {
  if (d.pick) {
    S.sel = +d.pick;
    S.tab = "overview";
    renderList();
    return renderDetail();
  }
});
onClick("filter", (d) => {
  if (d.filter) {
    S.filter = d.filter;
    return refilter();
  }
});
onChange((e) => {
  if (e.target.id === "vmnode") {
    S.vmNode = e.target.value;
    return refilter();
  }
  return NEXT;
});
onChange((e) => {
  if (e.target.id === "vmtype" || e.target.id === "vmsort") {
    if (e.target.id === "vmtype") S.vmType = e.target.value;
    else S.vmSort = e.target.value;
    saveGuestListPref(e.target.id === "vmtype" ? "type" : "sort", e.target.value);
    return refilter();
  }
  return NEXT;
});
onInput((e) => {
  if (e.target.id === "vmq") {
    S.q = e.target.value;
    refilter();
  }
  return NEXT;
});
