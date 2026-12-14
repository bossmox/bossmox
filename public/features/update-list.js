import { esc } from "../core/dom.js";

/**
 * A node's waiting updates in groups, as its Updates tab shows them: kernel and Proxmox open, the rest shut. Shared by
 * the Updates tab and the Update window, so both list the same thing (0.3.6 patch 2).
 */
export function updateGroups(list) {
  const group = (title, items, open) =>
    items?.length
      ? `<details class="upgroup" ${open ? "open" : ""}><summary>${title} (${items.length})</summary>
      ${items.map((u) => `<div class="snap"><div>${esc(u.name)}<small>${esc(u.title)}</small></div><code class="ver">${esc(u.from)} to ${esc(u.to)}</code></div>`).join("")}</details>`
      : "";
  return `${group("Kernel", list.kernel, true)}${group("Proxmox", list.proxmox, true)}${group("Everything else", list.other, false)}`;
}

/** The Update window's line under a node: its updates, shut until opened. Nothing when the plan carries no list. */
export function updateListToggle(n) {
  if (!n.list || !n.updates) return "";
  return `<details class="uplist"><summary>See the ${n.updates} ${n.updates === 1 ? "update" : "updates"}</summary>${updateGroups(n.list)}</details>`;
}
