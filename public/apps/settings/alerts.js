/* Settings: alerts and email. */
import { $, esc } from "../../core/dom.js";
import { post, signal } from "../../core/api.js";
import { closeDialog, closeRow, confirmAction, dialog, formError } from "../../core/dialog.js";
import { showLogin } from "../../core/session.js";
import { onlineNodes } from "../../core/live.js";
import { loadSettings } from "./settings.js";
import { NEXT, onChange, onClick } from "../../core/events.js";
import { runAction, setAfterTask } from "../../core/tasks.js";
import { my } from "./state.js";
import { emit } from "../../core/bus.js";

/* Alerts (ADR 0038): Proxmox's own notifications, sent to a phone or a chat. Secrets go to Proxmox and are kept nowhere here. */
const AL_NAMES = { ntfy: "ntfy (phone push)", email: "Email (Outlook)", discord: "Discord", slack: "Slack", teams: "Microsoft Teams", gotify: "Gotify" };

const AL_HELP = {
  ntfy: "Free phone push. Install the ntfy app, subscribe to a topic name only you know, and type the same name here. Use your own ntfy server if you have one.",
  discord: "In the Discord channel: Edit channel, Integrations, Webhooks, New webhook, Copy webhook URL. Paste it here.",
  slack: "In Slack: create an incoming webhook for the channel (Slack's Incoming Webhooks app) and paste its link here.",
  teams: 'In the Teams channel: Workflows, "Post to a channel when a webhook request is received", then copy the link it gives and paste it here.',
  gotify: "Your Gotify server's address and an app token from its Apps page.",
  email:
    "Sends from an Outlook.com, Hotmail or Microsoft 365 account you sign in with. BossMox can send as that account and can't read its mail. A Microsoft 365 work account needs its admin to approve BossMox once.",
};

export function alertsSection() {
  const a = my.alerts;
  if (!a) return "";
  let detail;
  let tag;
  let action = "";
  if (a.kind) {
    tag = a.confirmed ? `<span class="rec ok">Set up</span>` : `<span class="rec">Not checked yet</span>`;
    const what = ["failures and warnings", ...(a.updates ? ["new updates"] : []), ...(a.allBackups ? ["every backup"] : [])];
    const said = what.length > 1 ? `${what.slice(0, -1).join(", ")} and ${what.at(-1)}` : what[0];
    const to = a.kind === "email" && my.email?.account ? `${my.email.to.join(", ")}, from ${my.email.account}` : `${AL_NAMES[a.kind]}${a.where ? ` (${a.where})` : ""}`;
    detail = `${a.kind === "email" ? "BossMox emails" : "Proxmox sends"} ${said} to ${to}.${a.confirmed ? "" : " Send a test, and say whether it came."}`;
    if (a.canChange) action = `<button class="btn" data-altest="1">Send a test</button><button class="btn" data-alsetup="1">Change</button><button class="btn" data-aloff="1">Turn off</button>`;
  } else if (a.others.length) {
    tag = `<span class="rec ok">Set up</span>`;
    detail = `Proxmox sends alerts through ${a.others.join(", ")}, set up outside BossMox.`;
  } else {
    tag = `<span class="rec">Best practice</span>`;
    detail = "Right now a fenced node, a failed backup or a failed replication tells no one. Proxmox can send them to your phone or a chat channel, even when BossMox is down.";
    if (a.canChange) action = `<button class="btn primary" data-alsetup="1">Set up</button>`;
  }
  if (!a.canChange) detail += " Changing alerts needs the Mapping.Modify permission on /mapping/notifications in Proxmox.";
  return `<h3 class="sthd">Alerts</h3><div class="stgroup"><div class="setrow"><div class="hctext"><b>When something fails</b>${tag}<small>${esc(detail)}</small></div><div class="actions">${action}</div></div></div>`;
}

export function openAlertsSetup(kind = null) {
  const a = my.alerts;
  if (!a) return;
  const k = kind ?? a.kind ?? "ntfy";
  const changing = a.kind === k;
  const keepNote = changing ? `<p class="meta">Leave this empty to keep the one Proxmox has. To send somewhere new, paste it again.</p>` : "";
  const fields =
    k === "ntfy"
      ? `<label class="field restartname"><span>Topic</span><input id="altopic" autocomplete="off" spellcheck="false" placeholder="a name only you know"></label>
       <label class="field restartname"><span>ntfy server (optional)</span><input id="alserver" autocomplete="off" spellcheck="false" placeholder="https://ntfy.sh"></label>
       <label class="field restartname"><span>Access token (optional)</span><input id="altoken" type="password" autocomplete="off"></label>`
      : k === "gotify"
        ? `<label class="field restartname"><span>Gotify address</span><input id="alserver" autocomplete="off" spellcheck="false" placeholder="https://push.example.org"></label>
       <label class="field restartname"><span>App token</span><input id="altoken" type="password" autocomplete="off"></label>`
        : k === "email"
          ? emailFields()
          : `<label class="field restartname"><span>Webhook link</span><input id="allink" type="password" autocomplete="off" spellcheck="false"></label>`;
  dialog(`<h3>${changing ? "Change alerts" : "Send Proxmox's alerts somewhere"}</h3>
    <p>${k === "email" ? "Proxmox hands these to BossMox, which emails them. While BossMox is down they don't arrive: for alerts that do, pick one of the others." : "Proxmox itself sends these, so they arrive even when BossMox is down."}</p>
    <label class="field restartname"><span>Send them to</span><select id="alkind">${Object.entries(AL_NAMES)
      .map(([v, l]) => `<option value="${v}" ${v === k ? "selected" : ""}>${esc(l)}</option>`)
      .join("")}</select></label>
    <p class="meta">${esc(AL_HELP[k])}</p>
    ${fields}
    ${k === "email" ? "" : keepNote}
    <p class="meta">${k === "email" ? "Saving gives each node BossMox's certificate, so Proxmox can reach BossMox over HTTPS. It can vouch for BossMox's own address and nothing else. Sign in as root@pam to do it. BossMox keeps the Outlook sign-in encrypted." : `${a.viaProxy ? "BossMox runs behind your own proxy here: what you type is encrypted to that proxy, and the step from it to BossMox is yours to secure. " : "What you type goes to Proxmox encrypted. "}Proxmox keeps it in its own private settings to send the alerts; BossMox doesn't keep it anywhere.`}</p>
    <label class="check"><input type="checkbox" checked disabled> Failures and warnings: fenced nodes, failed backups, failed replication</label>
    <label class="check"><input type="checkbox" id="alupdates" ${a.kind ? (a.updates ? "checked" : "") : "checked"}> New updates are available</label>
    <label class="check"><input type="checkbox" id="albackups" ${a.allBackups ? "checked" : ""}> Every backup, including the ones that worked</label>
    <p id="formerr" class="loginerr" hidden></p>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-algo="1">Save and send a test</button></div>`);
}

export async function saveAlerts() {
  const v = (id) => $(id)?.value?.trim() ?? "";
  const body = {
    server: onlineNodes()[0],
    kind: $("#alkind").value,
    alertServer: v("#alserver"),
    topic: v("#altopic"),
    link: v("#allink"),
    token: v("#altoken"),
    updates: $("#alupdates").checked,
    allBackups: $("#albackups").checked,
  };
  if (body.kind === "email") {
    if (!my.email?.account) return formError("Connect an Outlook account first.");
    const to = v("#alto");
    if (to !== my.email.to.join(", ")) {
      const r = await post("api/action/email-recipients", { server: body.server, to });
      if (!r.ok) return formError((await r.json()).error);
    }
    const go = document.querySelector("[data-algo]");
    if (go) {
      go.disabled = true;
      go.textContent = "Setting up the nodes";
    }
  }
  try {
    const res = await post("api/action/alerts-save", body);
    const out = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) return formError(out.error);
  } catch (err) {
    return formError(err.message || "BossMox lost contact with Proxmox.");
  }
  sendAlertTest();
}

export async function sendAlertTest() {
  dialog(`<h3>Sending a test</h3><p>Proxmox is sending a test alert.</p>`);
  try {
    const res = await post("api/action/alerts-test", { server: onlineNodes()[0] });
    const out = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(out.error);
  } catch (err) {
    setAfterTask(() => loadSettings());
    return dialog(
      `<h3>The test didn't send</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p><p class="meta">${my.alerts?.kind === "email" ? "Check Health check for a node without BossMox's certificate, and that the Outlook account is still connected." : "Check the link or token, and that the node can reach the service."}</p>${closeRow}`,
    );
  }
  dialog(`<h3>Did the test arrive?</h3><p>Proxmox sent a test alert. It should show up within a minute.</p>
    <div class="row-end"><button class="btn" data-alno="1">It didn't</button><button class="btn primary" data-alyes="1">It arrived</button></div>`);
}

export async function confirmAlerts(arrived) {
  if (!arrived) {
    setAfterTask(() => loadSettings());
    return dialog(
      `<h3>It didn't arrive</h3><p>${my.alerts?.kind === "email" ? "Look in the junk folder first: a first email from a new sender often lands there. Then check the addresses under Change." : "Usual causes: a typo in the link, topic or token; the ntfy app subscribed to a different topic; or the nodes can't reach the service (a firewall, or no internet). Change fixes the first two."}</p>${closeRow}`,
    );
  }
  try {
    const res = await post("api/action/alerts-confirm", { server: onlineNodes()[0] });
    if (!res.ok) throw new Error((await res.json()).error);
  } catch (err) {
    return dialog(`<h3>That wasn't saved</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  emit("health-changed", { drop: true, again: true });
  closeDialog();
  loadSettings();
}

/* Email through Outlook (ADR 0040): connect by code, then the addresses alerts go to. */
function emailFields() {
  const m = my.email;
  if (!m?.ready) return `<p class="loginerr">This BossMox install needs updating before it can send email.</p>`;
  if (!m.account) return `<p>No account is connected yet.</p><div class="actions"><button class="btn primary" data-emconnect="1">Connect an Outlook account</button></div>`;
  return `<p class="meta">Sends from <b>${esc(m.account)}</b>. <button class="btn" data-emconnect="1">Use another account</button></p>
    <label class="field restartname"><span>Send to</span><input id="alto" autocomplete="off" spellcheck="false" value="${esc(m.to.join(", "))}"></label>
    <p class="meta">Up to 10 addresses, separated by commas.</p>`;
}

export async function connectOutlook() {
  dialog(`<h3>Connecting Outlook</h3><p>Asking Microsoft for a sign-in code.</p>`);
  try {
    const res = await post("api/action/email-start", { server: onlineNodes()[0] });
    const out = await res.json();
    if (res.status === 401) return showLogin("You've been signed out. Sign in again to continue.");
    if (!res.ok) throw new Error(out.error);
  } catch (err) {
    setAfterTask(() => loadSettings());
    return dialog(`<h3>Microsoft didn't start the sign-in</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Microsoft.")}</p>${closeRow}`);
  }
  waitForOutlook();
}

async function waitForOutlook() {
  my.emailWait = (my.emailWait ?? 0) + 1;
  const run = my.emailWait;
  for (;;) {
    const m = await signal("api/email").catch(() => null);
    if (run !== my.emailWait) return;
    if (m) my.email = m;
    const s = m?.signIn;
    if (m?.account && !s) return openAlertsSetup("email");
    if (s?.error) {
      setAfterTask(() => loadSettings());
      return dialog(`<h3>The sign-in didn't finish</h3><p class="loginerr">${esc(s.error)}</p>${closeRow}`);
    }
    if (s?.code && !$("#emcode"))
      dialog(`<h3>Sign in to Outlook</h3>
        <p>On any device, open <a href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">${esc(s.link.replace(/^https:\/\//, ""))}</a> and enter this code:</p>
        <p class="emcode" id="emcode">${esc(s.code)}</p>
        <p class="meta">Sign in with the account alerts should come from, and approve BossMox. It asks to send mail as you and to stay signed in; it can't read your mail. This window moves on by itself.</p>
        <div class="row-end"><button class="btn" data-emcancel="1">Cancel</button></div>`);
    await new Promise((r) => setTimeout(r, 3000));
    if (run !== my.emailWait || !$("#emcode")) return;
  }
}

export async function cancelOutlook() {
  my.emailWait = (my.emailWait ?? 0) + 1;
  await post("api/action/email-cancel", { server: onlineNodes()[0] }).catch(() => null);
  closeDialog();
  loadSettings();
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("alsetup", () => openAlertsSetup());
onClick("algo", () => saveAlerts());
onClick("altest", () => sendAlertTest());
onClick("alyes", () => confirmAlerts(true));
onClick("alno", () => confirmAlerts(false));
onClick("emconnect", () => connectOutlook());
onClick("emcancel", () => cancelOutlook());
onClick("aloff", (d) => {
  if (d.aloff)
    return confirmAction(
      "Turn off alerts?",
      `BossMox removes the alert target and rule it added in Proxmox. Anything set up outside BossMox stays.${my.email?.account ? ` BossMox also forgets the Outlook sign-in for ${my.email.account}.` : ""}`,
      "Turn off",
      () => runAction("alerts-remove", onlineNodes()[0], "Turning off alerts", {}, () => loadSettings()),
    );
});
onChange((e) => {
  if (e.target.id === "alkind") return openAlertsSetup(e.target.value);
  return NEXT;
});
