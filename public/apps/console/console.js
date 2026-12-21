/* A guest's or node's console. */
import { $, esc } from "../../core/dom.js";
import { post } from "../../core/api.js";
import { closeWindow, openWin, registerApp, renderTasks, setTitle, windowOf } from "../../core/windows.js";
import { closeRow, dialog } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";

import { closeTerminal, openTerm, showTerminal } from "./terminal.js";
import { onClick } from "../../core/events.js";
import { cluster, forgetLive, onNewData, onRefresh, refresh, stopPolling } from "../../core/live.js";
import { guestBody } from "../../features/forms.js";
import { onSignOut } from "../../core/bus.js";

/** What this module remembers while the page is open. */
const my = {};

/**
 * A console on a page of its own (0.3.10, ADR 0058): ?console=<guest number>, with &serial=serialN for a VM's serial
 * port, or ?shell=<node>. Only those shapes; anything else is the normal desktop. The server checks them again.
 */
export function aloneTarget(search) {
  const q = new URLSearchParams(search);
  const id = q.get("console");
  const shell = q.get("shell");
  if (id !== null && /^[1-9]\d{2,8}$/.test(id)) {
    const serial = q.get("serial") ?? "";
    return /^(serial[0-3])?$/.test(serial) ? { guest: Number(id), serial } : null;
  }
  if (shell !== null && /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(shell)) return { node: shell };
  return null;
}

/** The address of a console's own page, from where this page is. */
export function aloneUrl(target) {
  const q = new URLSearchParams(target.node ? { shell: target.node } : { console: String(target.guest), ...(target.serial ? { serial: target.serial } : {}) });
  return `${location.pathname}?${q}`;
}

const alone = aloneTarget(location.search);
if (alone) document.body.classList.add("alone");

/** A line over the whole console page when there's no console: closed, or it didn't open (with Try again). */
function aloneNote(text, retry = false) {
  document.querySelector("#alonegone")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<div id="alonegone"><p>${esc(text)}</p>${retry ? `<button class="btn primary" data-aloneretry="1">Try again</button>` : ""}</div>`);
  // Under an open dialog it's out of reach of the keyboard too; the dialog's lock lifts it on close (round 1).
  const note = document.querySelector("#alonegone");
  if (note && document.querySelector("#scrim")?.classList.contains("on")) note.inert = true;
}

/** On its own page: open the console once the cluster is known (again after a sign-in), and close the tab with it. */
async function openAlone() {
  if (!alone || my.aloneOpen) return;
  my.aloneOpen = true;
  my.signedOut = false;
  const v = alone.node ? null : cluster()?.vms.find((g) => g.id === alone.guest);
  if (alone.node) {
    document.title = `Console: ${alone.node} · BossMox`;
    await openNodeConsole(alone.node);
  } else if (!v) dialog(`<h3>Guest ${alone.guest} isn't here</h3><p>BossMox can't find guest ${alone.guest} in this cluster, or your account can't see it.</p>${closeRow}`);
  else {
    document.title = `Console: ${v.name} · BossMox`;
    await openConsole(v.id, alone.serial);
  }
  // It didn't open (guest off, node down, no permission): say so under the reason, with a way to try again (review 0.3.10 D).
  if (!my.signedOut && !document.querySelector("#windows .win")) aloneNote("The console didn't open.", true);
}
/** Whether the console's page closes its tab now: the person closed the console, not a sign-out, and nothing is open. */
export const closesTab = (s) => s.aloneOpen && !s.signedOut && !s.hasWindow;
if (alone) {
  onNewData(openAlone);
  new MutationObserver(() => {
    const hasWindow = Boolean(document.querySelector("#windows .win"));
    if (hasWindow) document.querySelector("#alonegone")?.remove();
    if (!closesTab({ ...my, hasWindow })) return;
    // The person closed the console: close the tab, or say so where a browser won't let a page close itself. A closed
    // console's page stops asking BossMox for news (review 0.3.10 E).
    // forgetLive drops an answer already on its way, which would start polling again (round 1).
    stopPolling();
    forgetLive();
    window.close();
    aloneNote("The console is closed. You can close this tab.");
  }).observe(document.querySelector("#windows"), { childList: true });
}
onClick("aloneretry", () => {
  document.querySelector("#alonegone")?.remove();
  my.aloneOpen = false;
  return openAlone();
});

/** Which window a console moving to its own tab leaves: the one its button is in (review 0.3.10 C). */
export const windowLeft = (target, inScreen) => (!target.node && inScreen ? "console" : "terminal");

/** Moves a console to its own tab: the tab opens it, and the window here closes. */
function openInTab(target, inScreen) {
  const tab = window.open(aloneUrl(target), "_blank");
  if (!tab) return dialog(`<h3>The new tab was blocked</h3><p>Your browser blocked BossMox from opening a tab. Allow pop-ups for this address, then try again.</p>${closeRow}`);
  tab.opener = null;
  if (windowLeft(target, inScreen) === "terminal") closeTerminal();
  else {
    closeVnc();
    closeWindow("console");
    renderTasks();
  }
}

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
      ${screen && up ? `<button class="btn" data-vnccad="1">Send Ctrl+Alt+Del</button>` : ""}
      ${alone || !up ? "" : `<button class="btn" data-newtab="${id}" data-serial="${esc(!screen && my.serial?.id === id ? my.serial.port : "")}">Open in new tab</button>`}`;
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
  // A container's console and a VM's serial port are text terminals; one is open at a time. Reconnect replaces the old
  // one only once the new one is ready, in one step, so its own page never sees an empty desktop (review 0.3.10 A).
  if ((v.type === "lxc" || serial) && openTerm() && openTerm().guest !== id) return dialog(`<h3>A terminal is already open</h3><p>Close it first, then open this console.</p>${closeRow}`);
  try {
    const res = await post("api/action/guest-console", { server: v.node, ...guestBody(v), ...(serial ? { serial } : {}) });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(body.error);
    if (body.terminal) {
      // Which port the text terminal is on, set once it really opened (round 1).
      my.serial = serial ? { id, port: serial } : null;
      if (openTerm()) closeTerminal();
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
      // Signed out elsewhere cuts the connection first: check now, so a 401 closes the window (review 0.3.10 E).
      refresh();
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
onClick("newtab", (d, t) => openInTab(d.newtab.startsWith("node:") ? { node: d.newtab.slice(5) } : { guest: Number(d.newtab), serial: d.serial ?? "" }, t.closest(".vncwrap") !== null));

/* The window (ADR 0046). Other pieces open it with show("console", { guest }) or show("console", { node, typed, help, title }). */
registerApp("console", {
  title: "Console",
  color: "#20262A",
  w: 980,
  h: 680,
  noIcon: true,
  resizable: true,
  view: () => `<div class="vncwrap"><div class="vnctools"><span id="vncstate">Connecting.</span><div class="actions conacts"></div></div><div id="vncbox"></div></div>`,
  close: () => {
    closeVnc();
    return false;
  },
  show: (w) => (w.guest !== undefined ? openConsole(w.guest, w.serial ?? "") : openNodeConsole(w.node, w.typed ?? null, w.help ?? null, w.title ?? null)),
});
onRefresh(drawConsoleActions);
onSignOut(() => {
  closeVnc();
  // Signed out on its own page: the windows close, but the tab stays for the sign-in and opens the console again. The
  // "didn't open" note goes, so it can't cover the sign-in (round 1).
  document.querySelector("#alonegone")?.remove();
  my.signedOut = true;
  my.aloneOpen = false;
});
