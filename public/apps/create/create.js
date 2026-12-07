/* The Create window. */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { S, wins } from "../../core/state.js";
import { openWin, render } from "../../core/windows.js";
import { runAction } from "../../core/tasks.js";
import { refresh } from "../../core/live.js";
import { bridgeOptions, poolOption } from "../../features/forms.js";
import { NEXT, onChange, onClick } from "../../core/events.js";

/* Creating and deleting VMs and containers */
export function startCreate() {
  const server = S.data?.nodes.find((n) => n.online)?.name;
  if (!server) {
    $("#newbox").innerHTML = `<p class="empty">Waiting for a node to come online.</p>`;
    return;
  }
  loadCreate(server, "qemu");
}

export async function loadCreate(server, kind) {
  const box = $("#newbox");
  if (!box) return;
  const kept = { name: $("#cname")?.value ?? "", cores: $("#ccores")?.value ?? "2", memory: $("#cmemory")?.value ?? "2", disk: $("#cdisk")?.value ?? "32" };
  try {
    S.createPlan = await signal(`api/create-plan?server=${encodeURIComponent(server)}&kind=${kind}`);
    S.createFor = { server, kind };
  } catch (err) {
    if (err.message !== "signed out") box.innerHTML = `<p class="empty">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>`;
    return;
  }
  const p = S.createPlan;
  const vm = kind === "qemu";
  const field = (label, html) => `<label class="field"><span>${label}</span>${html}</label>`;
  const nodes = S.data.nodes.filter((n) => n.online);
  box.innerHTML = `<p class="meta" style="margin-top:0">${vm ? "A virtual machine is a full computer with its own operating system." : "A container shares this node's Linux, so it's lighter and starts in seconds."}</p>
    <p class="loginerr" id="cerr" hidden></p>
    ${field("What to create", `<select id="ckind"><option value="qemu" ${vm ? "selected" : ""}>Virtual machine</option><option value="lxc" ${vm ? "" : "selected"}>Container</option></select>`)}
    ${nodes.length > 1 ? field("Node", `<select id="cserver">${nodes.map((n) => `<option ${n.name === server ? "selected" : ""}>${esc(n.name)}</option>`).join("")}</select>`) : `<input type="hidden" id="cserver" value="${esc(server)}">`}
    ${field("Name", `<input id="cname" maxlength="63" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(kept.name)}">`)}
    ${vm ? field("Operating system", `<select id="cos"><option value="linux">Linux</option><option value="windows">Windows</option><option value="other">Something else</option></select>`) : ""}
    ${field(vm ? "Install from" : "Template", `<select id="cinstaller">${vm ? `<option value="">Nothing yet, I'll add a disc later</option>` : ""}${p.installers.map((i) => `<option value="${esc(i.volid)}">${esc(i.label)}</option>`).join("")}</select>`)}
    ${!vm && !p.installers.length ? `<p class="meta">This node has no templates yet. Download one to make a container.</p>` : ""}
    ${vm ? `<p class="meta" style="margin:-8px 0 14px">${p.installers.length ? "" : "This node has no installer discs yet. "}<button class="linkbtn" data-discadd="1">Add a disc from a web address</button> or <button class="linkbtn" data-discupload="1">upload one</button></p>` : `<p class="meta" style="margin:-8px 0 14px"><button class="linkbtn" data-tmpladd="1">Download a template</button></p>`}
    ${vm ? "" : field("Password for root", `<input id="cpassword" type="password" autocomplete="new-password">`)}
    <div class="createrow">
      ${field(`Processor cores (${p.cores} here)`, `<input id="ccores" type="number" min="1" max="128" value="${esc(kept.cores)}">`)}
      ${field(`Memory in GB (${p.memoryGb} here)`, `<input id="cmemory" type="number" min="0.25" step="0.25" value="${esc(kept.memory)}">`)}
      ${field("Disk in GB", `<input id="cdisk" type="number" min="1" value="${esc(kept.disk)}">`)}
    </div>
    ${field("Keep its disk on", `<select id="cstorage">${p.storages.map((s) => poolOption(server, s)).join("")}</select>`)}
    ${p.storages.length ? "" : `<p class="loginerr">${esc(server)} has nowhere to keep ${vm ? "VM" : "container"} disks yet. <button class="linkbtn" data-openstore="1">Open Storage</button> and use Add storage.</p>`}
    ${field("Network", `<select id="cbridge">${bridgeOptions(server, p.bridges)}</select>`)}
    <label class="createcheck"><input id="cstart" type="checkbox"> Start it right away</label>
    <div class="row-end"><button class="btn primary" data-createnew="1">Create</button></div>`;
}

export function createGuest() {
  const fail = (m) => {
    const e = $("#cerr");
    e.textContent = m;
    e.hidden = false;
    e.scrollIntoView({ block: "center" });
  };
  const kind = $("#ckind").value;
  const server = $("#cserver").value;
  const name = $("#cname").value.trim();
  const memoryMb = Math.round(Number($("#cmemory").value) * 1024);
  const taken = S.data.vms.find((v) => v.name.toLowerCase() === name.toLowerCase());
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(name)) return fail("A name uses letters, numbers, dots and dashes, and starts and ends with a letter or number.");
  if (taken) return fail(`${taken.name} already exists. Pick another name.`);
  if (!$("#cstorage").value || !$("#cbridge").value) return fail("This node needs a storage and a network first.");
  if (kind === "lxc" && !$("#cinstaller").value) return fail("Pick a template.");
  if (kind === "lxc" && $("#cpassword").value.length < 8) return fail("Give it a password of at least 8 characters.");
  const body = {
    kind,
    id: S.createPlan.nextId,
    name,
    cores: Number($("#ccores").value),
    memoryMb,
    diskGb: Number($("#cdisk").value),
    storage: $("#cstorage").value,
    bridge: $("#cbridge").value,
    installer: $("#cinstaller").value,
    os: $("#cos")?.value ?? "linux",
    start: $("#cstart").checked,
    password: $("#cpassword")?.value ?? "",
  };
  const id = Number(body.id);
  runAction("guest-create", server, `Creating ${name}`, body, async () => {
    await refresh();
    if (S.data?.vms.some((v) => v.id === id)) {
      S.sel = id;
      S.tab = "overview";
      S.filter = "all";
      S.vmNode = "";
      S.vmType = "all";
      S.q = "";
      wins.create?.remove();
      delete wins.create;
      openWin("vms");
      render("vms");
    } else if (wins.create) loadCreate(server, kind);
  });
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("createnew", () => createGuest());
onChange((e) => {
  if (e.target.id === "ckind" || e.target.id === "cserver") loadCreate($("#cserver").value, $("#ckind").value);
  return NEXT;
});
