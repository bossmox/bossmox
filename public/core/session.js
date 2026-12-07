/* Signing in and out. */
import { $, esc } from "./dom.js";
import { post } from "./api.js";
import { S, wins } from "./state.js";
import { renderTasks } from "./windows.js";
import { refresh, startPolling, stopPolling } from "./live.js";
import { dropTerminal } from "../apps/terminal/terminal.js";
import { closeVnc } from "../apps/console/console.js";

let challenge = null;

function showError(text) {
  const e = $("#loginerr");
  e.hidden = !text;
  e.textContent = text || "";
}

function setStep(two) {
  $("#stepone").hidden = two;
  $("#steptwo").hidden = !two;
  $("#lcode").required = two;
  $("#luser").required = !two;
  $("#lpass").required = !two;
  $("#lgo").textContent = two ? "Confirm" : "Sign in";
  $("#loginsub").textContent = two ? "Your account uses two-factor sign-in." : "BossMox uses your Proxmox login and permissions.";
  (two ? $("#lcode") : $("#luser")).focus();
}

export async function showLogin(message) {
  stopPolling();
  S.data = null;
  S.sel = null;
  S.server = null;
  S.detail = null;
  S.detailError = "";
  S.details = {};
  S.nets = {};
  S.backups = null;
  S.backupsError = "";
  S.taskLog = null;
  S.storeList = null;
  S.diskData = {};
  S.waiting = {};
  S.scan = null;
  S.addresses = {};
  S.snapSupport = {};
  S.loadRun += 1;
  S.loadingAhead = false;
  S.loadedAhead = false;
  dropTerminal();
  S.taskRunning = false;
  S.watching = false;
  S.taskToken = (S.taskToken ?? 0) + 1;
  S.pending = S.afterTask = S.who = S.backups = S.snapSupport = null;
  $("#scrim").classList.remove("on");
  closeVnc();
  Object.keys(wins).forEach((k) => {
    wins[k].remove();
    delete wins[k];
  });
  renderTasks();
  challenge = null;
  $("#desk").hidden = true;
  $("#who").hidden = true;
  $("#version").hidden = true;
  $("#sponsor").hidden = true;
  $("#signout").hidden = true;
  $("#stale").hidden = true;
  $("#login").hidden = false;
  $("#lpass").value = "";
  $("#lcode").value = "";
  setStep(false);
  showError(message);
  $("#lgo").disabled = true;
  loadRealms(message);
}

async function loadRealms(message) {
  try {
    const res = await fetch("api/login-info");
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    const rank = (r) => (r.default ? 2 : r.realm === "pam" ? 1 : 0);
    const realms = [...body.realms].sort((a, b) => rank(b) - rank(a));
    $("#lrealm").innerHTML = realms.map((r) => `<option value="${esc(r.realm)}">${esc(r.comment || r.realm)}</option>`).join("");
    $("#lgo").disabled = false;
    showError(message);
  } catch {
    // Proxmox may be restarting, so keep trying while the sign-in screen is up.
    showError("Waiting for Proxmox. Sign-in will be ready when it answers.");
    setTimeout(() => {
      if (!$("#login").hidden) loadRealms(message);
    }, 3000);
  }
}

function showDesk() {
  $("#login").hidden = true;
  $("#desk").hidden = false;
  $("#signout").hidden = false;
  showError("");
  refresh();
  startPolling();
}

$("#loginform").addEventListener("submit", async (e) => {
  e.preventDefault();
  const go = $("#lgo");
  go.disabled = true;
  showError("");
  try {
    const res = challenge
      ? await post("api/login/code", { challenge, code: $("#lcode").value })
      : await post("api/login", { username: $("#luser").value.trim(), realm: $("#lrealm").value, password: $("#lpass").value });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    $("#lpass").value = "";
    if (body.needsCode) {
      challenge = body.challenge;
      setStep(true);
    } else {
      challenge = null;
      showDesk();
    }
  } catch (err) {
    $("#lpass").value = "";
    $("#lcode").value = "";
    showError(err.message || "BossMox couldn't reach Proxmox.");
  } finally {
    go.disabled = false;
  }
});

$("#signout").addEventListener("click", async () => {
  try {
    await post("api/logout", {});
  } finally {
    showLogin();
  }
});
