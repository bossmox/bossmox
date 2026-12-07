/* The one dialog: asking, confirming by name, closing. */
import { $, esc } from "./dom.js";
import { S } from "./state.js";

/* Confirmations and following a task */
export const dialog = (html) => {
  $("#dialog").innerHTML = html;
  $("#scrim").classList.add("on");
  const last = [...document.querySelectorAll("#dialog button")].pop();
  last?.focus();
};

export const closeDialog = () => {
  if (S.taskRunning) return;
  $("#scrim").classList.remove("on");
};

export function confirmAction(title, line, label, run, danger = false) {
  S.pending = run;
  dialog(
    `<h3>${esc(title)}</h3><p>${esc(line)}</p><div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn ${danger ? "danger" : "primary"}" data-dlg="ok">${esc(label)}</button></div>`,
  );
}

export const closeRow = `<div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`;

export const formError = (text) => {
  const e = $("#formerr");
  e.textContent = text;
  e.hidden = false;
};

export const failDialog = (title, err) => dialog(`<h3>${esc(title)}</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
