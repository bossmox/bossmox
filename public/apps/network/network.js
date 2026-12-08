/* The Network window (read only). */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { onClick } from "../../core/events.js";
import { cluster, generation } from "../../core/live.js";
import { netOf, setNet } from "../../features/places.js";
import { isOpen, registerApp } from "../../core/windows.js";
import { onAhead } from "../../core/ahead.js";

/** What this module remembers while the page is open. */
const my = {};

/* Network, read only for now: a wrong change here can cut off the server, so editing needs its own design. */
export function drawNetwork(n) {
  const fact = (label, value) => (value ? `<dt>${label}</dt><dd>${esc(value)}</dd>` : "");
  const card = (
    i,
  ) => `<article class="netcard"><header><span class="dot ${i.active ? "running" : ""}"></span><b>${esc(i.name)}</b><small>${esc(i.kind)}${i.active ? "" : ", not connected"}</small></header>
    ${i.note ? `<p class="meta">${esc(i.note)}</p>` : ""}
    <dl class="plain">${fact("Address", i.address)}${fact("Gateway", i.gateway)}${fact("Uses", i.ports.join(", "))}${fact("Part of", i.partOf)}${i.kind === "Virtual switch" ? `<dt>Guests</dt><dd>${esc(i.guests.join(", ") || "None")}</dd>` : ""}</dl></article>`;
  $("#netdetail").innerHTML =
    `<div class="head"><div><h2>${esc(n.server)}</h2><div class="state">${n.dnsServers.length ? `Looks up names with ${esc(n.dnsServers.join(", "))}` : "No name server set"}${n.searchDomain ? `, in ${esc(n.searchDomain)}` : ""}</div></div></div>
    ${n.interfaces.map(card).join("") || `<p class="empty">This node didn't report any network connections.</p>`}
    <p class="meta">BossMox shows the network but can't change it yet. A wrong change here can cut off the node, so that's coming with a safety net.</p>`;
}

export async function loadNetwork() {
  const list = $("#netlist");
  if (!list) return;
  const nodes = cluster()?.nodes ?? [];
  my.netServer ??= nodes.find((n) => n.online)?.name;
  list.innerHTML = nodes
    .map(
      (n) =>
        `<button class="row ${n.name === my.netServer ? "on" : ""}" data-netserver="${esc(n.name)}"><span class="dot ${n.online ? "running" : "warn"}"></span><b>${esc(n.name)}</b><small>${n.online ? "Online" : "Offline"}</small></button>`,
    )
    .join("");
  const box = $("#netdetail");
  const asked = my.netServer;
  if (!asked) {
    box.innerHTML = `<p class="empty">Waiting for a node to come online.</p>`;
    return;
  }
  if (netOf(asked)) drawNetwork(netOf(asked));
  const run = generation();
  try {
    const n = await signal(`api/network?server=${encodeURIComponent(asked)}`);
    if (run !== generation() || asked !== my.netServer || !$("#netdetail")) return;
    const changed = JSON.stringify(n) !== JSON.stringify(netOf(asked));
    setNet(asked, n);
    if (changed) drawNetwork(n);
  } catch (err) {
    if (err.message !== "signed out" && $("#netdetail")) $("#netdetail").innerHTML = `<p class="empty">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>`;
  }
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("netserver", (d) => {
  if (d.netserver) {
    my.netServer = d.netserver;
    return loadNetwork();
  }
});

/* The window (ADR 0046). */
registerApp("network", {
  title: "Network",
  color: "#2F7A7E",
  w: 860,
  h: 580,
  glyph: '<circle cx="16" cy="6" r="3"/><circle cx="6" cy="25" r="3"/><circle cx="26" cy="25" r="3"/><path d="M16 9v8M16 17H6v5M16 17h10v5"/>',
  ahead: true,
  view: () => `<div class="vms"><aside><div id="netlist"></div></aside><div id="netdetail"></div></div>`,
  opened: loadNetwork,
});
onAhead(20, async ({ first, current }) => {
  if (!first && !isOpen("network")) return;
  for (const n of (cluster()?.nodes ?? []).filter((x) => x.online)) {
    if (!current()) return;
    const net = await signal(`api/network?server=${encodeURIComponent(n.name)}`).catch(() => null);
    if (!net || !current()) continue;
    const changed = JSON.stringify(net) !== JSON.stringify(netOf(n.name));
    setNet(n.name, net);
    if (changed && n.name === my.netServer && $("#netdetail")) drawNetwork(net);
  }
});
