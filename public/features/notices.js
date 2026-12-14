/* Notices on the desktop and in the header. */
import { $, esc } from "../core/dom.js";
import { onClick } from "../core/events.js";
import { cluster, onRefresh } from "../core/live.js";
import { emit } from "../core/bus.js";

/* Notices are one person's view, so this lives in the browser. The problem itself stays on the guest's own page. */
const NOTICES_KEY = "bossmox-notices";

/** Leaves out the changing part of a title, so a disk going from 91% to 92% full doesn't undo a dismissal. */
export const noticeKey = (i) => (i.vmId ? `${i.kind}:${i.vmId}` : `${i.kind}:${i.title.split(" is ")[0]}`);

export function readNotices() {
  try {
    const n = JSON.parse(localStorage.getItem(NOTICES_KEY) ?? "{}");
    return { collapsed: n.collapsed === true, dismissed: Array.isArray(n.dismissed) ? n.dismissed : [] };
  } catch {
    return { collapsed: false, dismissed: [] };
  }
}

export function saveNotices(value) {
  try {
    localStorage.setItem(NOTICES_KEY, JSON.stringify(value));
  } catch {
    /* the choice just won't be remembered */
  }
}

/*
 * The header's notice about Proxmox itself (ADR 0042): a version whose updates have stopped (red, opens Health
 * check) and nodes with updates waiting (amber, opens Update all nodes). In the middle of the bar, because it matters;
 * it can't be dismissed, and goes away once there's nothing to do.
 */
const updatesText = (u) => `Updates on ${u.nodes.length === 1 ? u.nodes[0] : `${u.nodes.length} nodes`}`;

export function proxmoxIssues() {
  const p = cluster()?.proxmox;
  if (!p) return [];
  return [
    ...(p.ended ? [{ kind: "pve-ended", title: `${p.ended.text}${p.ended.newer ? `: upgrade to Proxmox VE ${p.ended.newer}` : ""}`, detail: "" }] : []),
    ...(p.updates ? [{ kind: "pve-updates", title: `${updatesText(p.updates)} (${p.updates.total} waiting)`, detail: "" }] : []),
  ];
}

/*
 * A BossMox update, beside Proxmox's notice (0.3.6 patch 3, Rocky 2026-12-14: "most people won't look in the places -
 * especially if they have notices they want to ignore"). Not dismissable, like Proxmox's; it opens Update now.
 */
export function renderBossmoxNotice() {
  const el = $("#bmxnote");
  const avail = cluster()?.update?.available;
  el.hidden = !avail;
  if (!avail) return;
  el.title = `BossMox ${avail.version} is available. Updating keeps your settings and doesn't touch your guests.`;
  el.innerHTML = `<span class="pvedot" aria-hidden="true"></span><span class="pvetext">BossMox update</span>`;
  el.setAttribute("aria-label", el.title);
}

export function renderProxmoxNotice() {
  renderBossmoxNotice();
  const el = $("#pvenote");
  const p = cluster()?.proxmox;
  const parts = p ? [...(p.ended ? [`Proxmox VE ${p.ended.major} has ended`] : []), ...(p.updates ? [updatesText(p.updates)] : [])] : [];
  el.hidden = !parts.length;
  $("#bar").classList.toggle("noticed", parts.length > 0 || !$("#bmxnote").hidden);
  if (!parts.length) return;
  el.className = `pvenote ${p.ended ? "bad" : "warn"}`;
  el.dataset.pvenote = p.ended ? "ended" : "updates";
  el.title = [...(p.ended ? [`${p.ended.text}. It gets no security fixes.`] : []), ...(p.updates ? [`${p.updates.total} updates waiting on ${p.updates.nodes.join(", ")}.`] : [])].join(" ");
  el.innerHTML = `<span class="pvedot" aria-hidden="true"></span><span class="pvetext">${esc(parts.join(" · "))}</span>`;
  el.setAttribute("aria-label", el.title);
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("noticex", (d) => {
  if (d.noticex) {
    const n = readNotices();
    saveNotices({ ...n, dismissed: [...n.dismissed, d.noticex] });
    return emit("desktop-changed");
  }
});
onClick("noticetoggle", (d) => {
  if (d.noticetoggle) {
    const n = readNotices();
    saveNotices({ ...n, collapsed: !n.collapsed });
    return emit("desktop-changed");
  }
});
onClick("noticerestore", (d) => {
  if (d.noticerestore) {
    saveNotices({ ...readNotices(), dismissed: [], collapsed: false });
    return emit("desktop-changed");
  }
});

onRefresh(renderProxmoxNotice);
