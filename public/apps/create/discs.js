/* Installer discs and container templates. */
import { $, esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { closeRow, dialog, failDialog } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { noPlaceFor } from "../../features/forms.js";
import { loadCreate } from "./create.js";
import { onClick } from "../../core/events.js";
import { askUpload } from "../../features/discs.js";
import { my } from "./state.js";

export async function askDownloadTemplate() {
  const { server } = my.createFor;
  const stores = my.createPlan?.mediaStorages ?? [];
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
  const { server, kind } = my.createFor;
  runAction("template-download", server, "Downloading the template", { storage: $("#tmplstore").value, template: $("#tmplname").value }, () => loadCreate(server, kind));
}

/* Getting an installer disc onto a server from a web address */
export function askDisc() {
  const server = $("#cserver").value;
  const stores = my.createPlan?.mediaStorages ?? [];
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

/* Buttons and fields this module answers (ADR 0046). */
onClick("discadd", () => askDisc());
onClick("discgo", () => downloadDisc());
onClick("discupload", () => askUpload(my.createFor.server, my.createPlan?.mediaStorages ?? [], () => loadCreate(my.createFor.server, my.createFor.kind)));
onClick("tmpladd", () => askDownloadTemplate());
onClick("tmplgo", () => downloadTemplate());
