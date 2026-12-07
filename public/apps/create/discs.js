/* Installer discs and container templates. */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { S } from "../../core/state.js";
import { closeDialog, closeRow, dialog, failDialog, formError } from "../../core/dialog.js";
import { followTask, runAction } from "../../core/tasks.js";
import { showLogin } from "../../core/session.js";
import { noPlaceFor, poolOption } from "../../features/forms.js";
import { loadCreate } from "./create.js";

/* Installer discs from this computer, and container templates */
export function askUpload(server = S.createFor.server, stores = S.createPlan?.mediaStorages ?? [], after = null) {
  S.uploadTo = { server, after: after ?? (() => loadCreate(server, S.createFor.kind)) };
  if (!stores.length) return noPlaceFor("Nowhere to keep a disc", server, "iso");
  dialog(`<h3>Upload an installer disc</h3><p>The file goes straight to ${esc(server)}. Keep this page open until it finishes.</p>
    <p class="loginerr" id="formerr" hidden></p>
    <label class="field restartname"><span>Disc image (.iso)</span><input id="uploadfile" type="file" accept=".iso,.img"></label>
    <label class="field restartname"><span>Keep it on</span><select id="uploadstore">${stores.map((s) => poolOption(server, s)).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-uploadgo="1">Upload</button></div>`);
}

export function startUpload() {
  const file = $("#uploadfile").files[0];
  if (!file) return formError("Choose a file first.");
  if (!/^[\w.-]+\.(iso|img)$/i.test(file.name)) return formError("That has to be an .iso or .img file, with no spaces in its name.");
  const { server, after } = S.uploadTo;
  const storage = $("#uploadstore").value;
  const xhr = new XMLHttpRequest();
  S.taskRunning = true;
  const show = (line) => dialog(`<h3>Uploading ${esc(file.name)}</h3><p>${esc(line)}</p><div class="meter"><i style="width:${S.uploadPct ?? 0}%"></i></div>`);
  S.uploadPct = 0;
  show("Starting.");
  xhr.upload.onprogress = (e) => {
    S.uploadPct = Math.round((e.loaded / e.total) * 100);
    show(S.uploadPct < 100 ? `${S.uploadPct}% sent.` : "Sent. Proxmox is saving it.");
  };
  const done = (title, line, bad) => {
    S.taskRunning = false;
    dialog(`<h3>${esc(title)}</h3><p class="${bad ? "loginerr" : ""}">${esc(line)}</p>${closeRow}`);
    // The step after an upload is for one that worked; a failed one only closes (#74).
    S.afterTask = bad ? null : after;
  };
  xhr.onload = () => {
    let body = {};
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      /* the status still says what happened */
    }
    if (xhr.status === 401) {
      S.taskRunning = false;
      closeDialog();
      return showLogin("You've been signed out. Sign in again to continue.");
    }
    if (xhr.status !== 200) return done("The upload failed", body.error || "BossMox couldn't finish that.", true);
    // The file has arrived, but Proxmox still has to save it: it's ready only when that task ends well (#53).
    if (!body.task) return done("Uploaded", `${file.name} is ready on ${server}.`, false);
    show("Sent. Proxmox is saving it.");
    followTask(server, body.task).then(
      (view) =>
        view.result === "failed"
          ? done("The upload failed", `Proxmox couldn't save ${file.name}: ${view.message || "it didn't say why"}.`, true)
          : done("Uploaded", `${file.name} is ready on ${server}.`, false),
      (err) => {
        // Signed out: the sign-in screen, not a window over it with a step that would run signed out (#74).
        if (err.message !== "signed out") return done("Not sure it saved", `${file.name} arrived, but BossMox lost sight of Proxmox saving it. Check Storage to see if it's there.`, true);
        S.taskRunning = false;
        S.afterTask = null;
        closeDialog();
        showLogin(`You were signed out while Proxmox was saving ${file.name}. Sign in again and check Storage to see if it's there.`);
      },
    );
  };
  xhr.onerror = () => done("The upload failed", "The connection dropped. Nothing was saved.", true);
  xhr.open("POST", `api/upload?server=${encodeURIComponent(server)}&storage=${encodeURIComponent(storage)}&filename=${encodeURIComponent(file.name)}`);
  xhr.setRequestHeader("X-BossMox", "1");
  xhr.setRequestHeader("Content-Type", "application/octet-stream");
  xhr.send(file);
}

export async function askDownloadTemplate() {
  const { server } = S.createFor;
  const stores = S.createPlan?.mediaStorages ?? [];
  let list;
  try {
    list = (await signal(`api/templates?server=${encodeURIComponent(server)}`)).templates;
  } catch (err) {
    return failDialog("Couldn't list the templates", err);
  }
  if (!list.length) return dialog(`<h3>No templates listed</h3><p>${esc(server)} hasn't fetched the template list yet. Try again in a minute.</p>${closeRow}`);
  if (!stores.length) return noPlaceFor("Nowhere to keep a template", server, "vztmpl");
  dialog(`<h3>Download a template</h3><p>A template is a ready-made system for new containers. ${esc(server)} downloads it directly.</p>
    <label class="field restartname"><span>System</span><select id="tmplname">${list.map((t) => `<option value="${esc(t.template)}">${esc(t.template.replace(/\.tar\.\w+$/, ""))}</option>`).join("")}</select></label>
    <label class="field restartname"><span>Keep it on</span><select id="tmplstore">${stores.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-tmplgo="1">Download</button></div>`);
}

export function downloadTemplate() {
  const { server, kind } = S.createFor;
  runAction("template-download", server, "Downloading the template", { storage: $("#tmplstore").value, template: $("#tmplname").value }, () => loadCreate(server, kind));
}

/* Getting an installer disc onto a server from a web address */
export function askDisc() {
  const server = $("#cserver").value;
  const stores = S.createPlan?.mediaStorages ?? [];
  if (!stores.length) return noPlaceFor("Nowhere to keep a disc", server, "iso");
  dialog(`<h3>Add an installer disc</h3><p>${esc(server)} downloads it directly, so this doesn't use your own connection. Paste the address of an .iso file.</p>
    <p class="loginerr" id="discerr" hidden></p>
    <label class="field restartname"><span>Web address</span><input id="discurl" type="url" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label class="field restartname"><span>Keep it on</span><select id="discstore">${stores.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-discgo="1">Download</button></div>`);
  $("#discurl").focus();
}

export function downloadDisc() {
  const url = $("#discurl").value.trim();
  const server = $("#cserver").value;
  if (!/^https:\/\/\S+\.iso$/i.test(url)) {
    const e = $("#discerr");
    e.textContent = "Use an address that starts with https and ends in .iso.";
    e.hidden = false;
    return;
  }
  const kind = $("#ckind").value;
  runAction("disc-download", server, "Downloading the disc", { url, storage: $("#discstore").value }, () => loadCreate(server, kind));
}
