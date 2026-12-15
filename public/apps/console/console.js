/* A guest's or node's console. */
import { $, esc } from "../../core/dom.js";
import { post } from "../../core/api.js";
import { closeWindow, openWin, registerApp, setTitle, windowOf } from "../../core/windows.js";
import { closeRow, dialog } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";

import { closeTerminal, openTerm, showTerminal } from "./terminal.js";
import { onClick } from "../../core/events.js";
import { cluster, onRefresh } from "../../core/live.js";
import { guestBody } from "../../features/forms.js";
import { onSignOut } from "../../core/bus.js";

/** What this module remembers while the page is open. */
const my = {};

/* Console: a container gets a terminal, and a VM shows its screen */
let vnc = null;

export function closeVnc() {
  const old = vnc;
  vnc = null;
  my.vncUp = null;
  old?.disconnect();
}

/** The power buttons in a console window. They follow the guest, so they stay right if it changes from elsewhere. */
export function drawConsoleActions() {
  document.querySelectorAll(".conacts").forEach((el) => {
    const id = Number(el.dataset.guest);
    const v = cluster()?.vms.find((g) => g.id === id);
    if (!v) return;
    const screen = el.closest(".vncwrap") !== null;
    const up = screen ? my.vncUp === id : openTerm()?.socket?.readyState === 1;
    const button = (power, label) => `<button class="btn" data-power="${power}" data-guest="${id}">${label}</button>`;
    const html = `${up || !v.running ? "" : `<button class="btn primary" data-console="${id}" data-serial="${esc(!screen && my.serial?.id === id ? my.serial.port : "")}">Reconnect</button>`}
      ${v.running ? button("shutdown", "Shut down") + button("reboot", "Restart") + button("stop", "Force off") : button("start", "Start")}
      ${screen && v.type === "qemu" ? `<button class="btn" data-bootmenu="${id}">Force BIOS</button>` : ""}
      ${screen && up ? `<button class="btn" data-vnccad="1">Send Ctrl+Alt+Del</button>` : ""}`;
    if (el.dataset.drawn !== html) {
      el.dataset.drawn = html;
      el.innerHTML = html;
    }
  });
}

function loadNoVnc() {
  if (window.NoVNC) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "vendor/novnc.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("BossMox couldn't load the console."));
    document.head.append(s);
  });
}

/** typed: a command to type at the node's prompt without pressing Enter, so the person still starts it (ADR 0020). */
export async function openNodeConsole(server, typed = null, helpText = null, title = null) {
  if (openTerm()) return dialog(`<h3>A terminal is already open</h3><p>Close it first, then open this console.</p>${closeRow}`);
  try {
    const res = await post("api/action/node-console", { server });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(body.error);
    const help =
      helpText ??
      (typed
        ? `The BossMox update command is typed in for you. Press Enter to start it, then type y when it asks. Near the end BossMox restarts: this window closes, and you sign in again on the new version.`
        : `Console for ${esc(server)}. Anything you run here changes the node right away.`);
    showTerminal(server, body.terminal, title ?? (typed ? `Update BossMox on ${server}` : `Console: ${server}`), help, "node", typed);
  } catch (err) {
    dialog(`<h3>Couldn't open the console</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}

export async function openConsole(id, serial = "") {
  const v = cluster()?.vms.find((g) => g.id === id);
  if (!v) return;
  // A container's console and a VM's serial port are text terminals; one is open at a time.
  if ((v.type === "lxc" || serial) && openTerm()) {
    if (openTerm().guest !== id) return dialog(`<h3>A terminal is already open</h3><p>Close it first, then open this console.</p>${closeRow}`);
    closeTerminal();
  }
  try {
    const res = await post("api/action/guest-console", { server: v.node, ...guestBody(v), ...(serial ? { serial } : {}) });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(body.error);
    if (body.terminal) {
      // Which port the text terminal is on, set once it really opened (round 1).
      my.serial = serial ? { id, port: serial } : null;
      return showTerminal(
        v.node,
        body.terminal,
        `Console: ${v.name}${serial ? `, ${serial}` : ""}`,
        `${serial ? `Serial console ${esc(serial)}` : "Console"} for ${esc(v.name)}. Log in with its own account.${serial ? " Press Enter if nothing shows." : ""}`,
        v.id,
      );
    }
    await loadNoVnc();
    closeVnc();
    closeWindow("console");
    setTitle("console", `Console: ${v.name}`);
    openWin("console");
    $(".conacts", windowOf("console")).dataset.guest = v.id;
    drawConsoleActions();
    const state = (t) => {
      if ($("#vncstate")) $("#vncstate").textContent = t;
    };
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal?id=${encodeURIComponent(body.screen)}`;
    const rfb = new NoVNC.default($("#vncbox"), url, { credentials: { password: body.password }, wsProtocols: ["binary"] });
    rfb.scaleViewport = true;
    rfb.addEventListener("connect", () => {
      if (vnc !== rfb) return;
      my.vncUp = v.id;
      state(`Connected to ${v.name}. Click the screen to type.`);
      drawConsoleActions();
      rfb.focus();
    });
    rfb.addEventListener("disconnect", () => {
      if (vnc !== rfb) return;
      my.vncUp = null;
      state(`The console for ${v.name} has closed.`);
      drawConsoleActions();
    });
    rfb.addEventListener("credentialsrequired", () => rfb.sendCredentials({ password: body.password }));
    vnc = rfb;
  } catch (err) {
    dialog(`<h3>Couldn't open the console</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("console", (d) => openConsole(+d.console, d.serial ?? ""));
onClick("nodeconsole", (d) => openNodeConsole(d.nodeconsole));
onClick("vnccad", () => vnc?.sendCtrlAltDel());

/* The window (ADR 0046). Other pieces open it with show("console", { guest }) or show("console", { node, typed, help, title }). */
registerApp("console", {
  title: "Console",
  color: "#20262A",
  w: 980,
  h: 680,
  noIcon: true,
  view: () => `<div class="vncwrap"><div class="vnctools"><span id="vncstate">Connecting.</span><div class="actions conacts"></div></div><div id="vncbox"></div></div>`,
  close: () => {
    closeVnc();
    return false;
  },
  show: (w) => (w.guest !== undefined ? openConsole(w.guest, w.serial ?? "") : openNodeConsole(w.node, w.typed ?? null, w.help ?? null, w.title ?? null)),
});
onRefresh(drawConsoleActions);
onSignOut(closeVnc);
