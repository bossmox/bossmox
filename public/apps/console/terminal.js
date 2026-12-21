/* The update terminal. */
import { $, esc } from "../../core/dom.js";
import { post } from "../../core/api.js";
import { closeWindow, isOpen, openWin, registerApp, renderTasks, setTitle, windowOf } from "../../core/windows.js";
import { confirmAction, dialog } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";
import { drawConsoleActions } from "../console/console.js";
import { emit, onSignOut } from "../../core/bus.js";
import { refresh } from "../../core/live.js";

/* Update terminal */
let term = null;
/** The terminal window's connection, or null when none is open. */
export const openTerm = () => term;

/** Closes the terminal's connection and screen; the window itself is the caller's. */
export function dropTerminal() {
  term?.socket?.close();
  term?.xterm?.dispose();
  term?.observer?.disconnect();
  term = null;
}

export function closeTerminal() {
  dropTerminal();
  if (isOpen("terminal")) {
    closeWindow("terminal");
  }
  renderTasks();
  emit("node-changed");
}

export async function openTerminal(server) {
  if (term && term.guest === null) return openWin("terminal");
  try {
    if (term) throw new Error("Close the open console first, then open the updater.");
    const res = await post("api/action/install-updates", { server });
    const body = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(body.error);
    showTerminal(server, body.terminal, "Install updates", `Updating ${esc(server)}. Check the list, then type <b>Y</b> and press Enter to install.`);
  } catch (err) {
    dialog(
      `<h3>Couldn't start the install</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
    );
  }
}

export function showTerminal(server, id, title, help, guest = null, typed = null) {
  const isConsole = guest !== null;
  // A node's shell can move to its own tab too (0.3.10); the update terminal, which types its command, can't.
  const buttons =
    typeof guest === "number"
      ? `<div class="actions conacts" data-guest="${guest}"></div>`
      : guest === "node" && !typed
        ? `<div class="actions"><button class="btn" data-newtab="node:${esc(server)}" hidden>Open in new tab</button></div>`
        : "";
  setTitle("terminal", title);
  {
    openWin("terminal");
    $(".wbody", windowOf("terminal")).innerHTML =
      `<div class="termwrap">${isConsole ? `<div class="vnctools"><span>${help}</span>${buttons}</div>` : `<p class="termhelp">${help}</p>`}<div id="termbox"></div></div>`;
    const dark = { background: "#07161C", foreground: "#CFE6DF" };
    const xterm = new Terminal({ cursorBlink: true, fontFamily: "ui-monospace,Consolas,monospace", fontSize: 14, theme: dark, scrollback: 10000 });
    const fit = new FitAddon.FitAddon();
    xterm.loadAddon(fit);
    xterm.open($("#termbox"));
    fit.fit();
    const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal?id=${encodeURIComponent(id)}`, "binary");
    socket.binaryType = "arraybuffer";
    const utf8 = new TextEncoder();
    const resize = () => {
      fit.fit();
      if (socket.readyState === 1) socket.send(`1:${xterm.cols}:${xterm.rows}:`);
    };
    // A node's shell offers its own tab only while connected (review 0.3.10 D, round 1).
    const tabButton = (on) => {
      const b = windowOf("terminal")?.querySelector(`[data-newtab="node:${CSS.escape(server)}"]`);
      if (b) b.hidden = !on;
    };
    socket.onopen = () => {
      tabButton(socket === term?.socket);
      resize();
      xterm.focus();
      drawConsoleActions();
    };
    const decoder = new TextDecoder();
    let recent = "";
    let waiting = typed;
    if (typed)
      setTimeout(() => {
        if (!waiting || term?.socket !== socket) return;
        waiting = null;
        const h = $(".vnctools span", windowOf("terminal"));
        if (h) h.textContent = "The prompt didn't appear, so nothing was typed. Paste the command from the update window and press Enter.";
      }, 20000);
    socket.onmessage = (e) => {
      const bytes = new Uint8Array(e.data);
      xterm.write(bytes);
      if (waiting) {
        recent = (recent + decoder.decode(bytes, { stream: true })).slice(-400);
        if (atPrompt(recent)) {
          socket.send(`0:${utf8.encode(waiting).length}:${waiting}`);
          waiting = null;
        }
      }
      if (term?.done || isConsole) return;
      // Proxmox prints this when the updater finishes, then leaves a root shell open.
      recent = (recent + decoder.decode(bytes)).slice(-200);
      if (/(^|\n)starting shell\r?\n/.test(recent) && term) {
        term.done = true;
        $(".termhelp").textContent = `The updater has finished on ${server}. Check the output, then close this window.`;
      }
    };
    socket.onclose = () => {
      if (term?.socket === socket) {
        term.done = true;
        xterm.write("\r\n\r\nThe session has ended. You can close this window.\r\n");
        // Signed out elsewhere cuts the connection first: check now, so a 401 closes the window (review 0.3.10 E).
        if (isConsole) refresh();
        tabButton(false);
      }
      drawConsoleActions();
    };
    xterm.onData((d) => {
      if (socket.readyState === 1) socket.send(`0:${utf8.encode(d).length}:${d}`);
    });
    // Refit on the next frame: refitting inside the observer's own call changes the box it watches, and the browser
    // reports a loop on every step of a window resize (0.3.10).
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe($("#termbox"));
    const ping = setInterval(() => (socket.readyState === 1 ? socket.send("2") : clearInterval(ping)), 30000);
    term = { socket, xterm, observer, server, done: isConsole, guest };
    drawConsoleActions();
  }
}

/** True when a terminal's latest output ends at a shell prompt (root's # or a user's $), colours stripped. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape codes is the point.
const TERMINAL_CODES = [/\x1b\[[0-9;?]*[ -/]*[@-~]/g, /\x1b\][^\x07]*\x07/g];

const atPrompt = (text) => /[#$] ?$/.test(text.replace(TERMINAL_CODES[0], "").replace(TERMINAL_CODES[1], "").replace(/\r/g, ""));

/* The window (ADR 0046). Other pieces open it with show("terminal", node). */
registerApp("terminal", {
  title: "Install updates",
  color: "#20262A",
  w: 860,
  h: 560,
  noIcon: true,
  resizable: true,
  view: () => "",
  close: () => {
    if (term && !term.done) confirmAction("Close this window?", "If updates are installing, closing may interrupt them. Close it only if the install has finished.", "Close anyway", closeTerminal);
    else closeTerminal();
    return true;
  },
  show: (server) => openTerminal(server),
});
onSignOut(dropTerminal);
