/* The Network window (read only). */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { S } from "../../core/state.js";
import { onClick } from "../../core/events.js";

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
  const nodes = S.data?.nodes ?? [];
  S.netServer ??= nodes.find((n) => n.online)?.name;
  list.innerHTML = nodes
    .map(
      (n) =>
        `<button class="row ${n.name === S.netServer ? "on" : ""}" data-netserver="${esc(n.name)}"><span class="dot ${n.online ? "running" : "warn"}"></span><b>${esc(n.name)}</b><small>${n.online ? "Online" : "Offline"}</small></button>`,
    )
    .join("");
  const box = $("#netdetail");
  const asked = S.netServer;
  if (!asked) {
    box.innerHTML = `<p class="empty">Waiting for a node to come online.</p>`;
    return;
  }
  if (S.nets[asked]) drawNetwork(S.nets[asked]);
  const run = S.loadRun;
  try {
    const n = await signal(`api/network?server=${encodeURIComponent(asked)}`);
    if (run !== S.loadRun || asked !== S.netServer || !$("#netdetail")) return;
    const changed = JSON.stringify(n) !== JSON.stringify(S.nets[asked]);
    S.nets[asked] = n;
    if (changed) drawNetwork(n);
  } catch (err) {
    if (err.message !== "signed out" && $("#netdetail")) $("#netdetail").innerHTML = `<p class="empty">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>`;
  }
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("netserver", (d) => {
  if (d.netserver) {
    S.netServer = d.netserver;
    return loadNetwork();
  }
});
