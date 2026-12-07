/* Getting an installer disc or a container template onto a node: upload from this computer (Create and Storage both offer it). */
import { $, esc } from "../core/dom.js";
import { closeDialog, closeRow, dialog, formError } from "../core/dialog.js";
import { showLogin } from "../core/session.js";
import { followTask, setAfterTask, setTaskRunning } from "../core/tasks.js";
import { noPlaceFor, poolOption } from "./forms.js";
import { onClick } from "../core/events.js";

/** What this module remembers while the page is open. */
const my = {};

/* Installer discs from this computer, and container templates */
export function askUpload(server, stores, after) {
  my.uploadTo = { server, after };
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
  const { server, after } = my.uploadTo;
  const storage = $("#uploadstore").value;
  const xhr = new XMLHttpRequest();
  setTaskRunning(true);
  const show = (line) => dialog(`<h3>Uploading ${esc(file.name)}</h3><p>${esc(line)}</p><div class="meter"><i style="width:${my.uploadPct ?? 0}%"></i></div>`);
  my.uploadPct = 0;
  show("Starting.");
  xhr.upload.onprogress = (e) => {
    my.uploadPct = Math.round((e.loaded / e.total) * 100);
    show(my.uploadPct < 100 ? `${my.uploadPct}% sent.` : "Sent. Proxmox is saving it.");
  };
  const done = (title, line, bad) => {
    setTaskRunning(false);
    dialog(`<h3>${esc(title)}</h3><p class="${bad ? "loginerr" : ""}">${esc(line)}</p>${closeRow}`);
    // The step after an upload is for one that worked; a failed one only closes (#74).
    setAfterTask(bad ? null : after);
  };
  xhr.onload = () => {
    let body = {};
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      /* the status still says what happened */
    }
    if (xhr.status === 401) {
      setTaskRunning(false);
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
        setTaskRunning(false);
        setAfterTask(null);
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

/* Buttons and fields this module answers (ADR 0046). */
onClick("uploadgo", () => startUpload());
