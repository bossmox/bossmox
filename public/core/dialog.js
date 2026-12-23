/* The one dialog: asking, confirming by name, closing. */
import { $, esc } from "./dom.js";
import { NEXT, onClick, onInput } from "./events.js";

import { isTaskRunning, takeAfterTask } from "./tasks.js";
import { onSignOut } from "./bus.js";

/* Confirmations and following a task */
/*
 * While the dialog is up, everything behind it is inert: the keyboard can't reach the guest list or a window and change
 * what the dialog is about (review 0.3.7). Watching the scrim covers every way it opens and closes.
 */
new MutationObserver(() => {
  const on = $("#scrim").classList.contains("on");
  for (const el of document.body.children) if (el.id !== "scrim" && el.tagName !== "SCRIPT") el.inert = on;
}).observe($("#scrim"), { attributes: true, attributeFilter: ["class"] });

/*
 * A held key doesn't answer the dialog (0.3.11, noted in its review). The dialog puts the keyboard on its last button,
 * often OK or Force off, and a key held down keeps sending presses: an Enter that chose a menu entry would go on to
 * press OK before the person had read the question. A repeated Enter or Space on the dialog's buttons does nothing; a
 * fresh press still does. Text fields are left alone, so holding Space still types spaces.
 */
document.addEventListener(
  "keydown",
  (e) => {
    const held = e.repeat && (e.key === "Enter" || e.key === " ");
    if (held && e.target.tagName === "BUTTON" && e.target.closest("#dialog") && $("#scrim").classList.contains("on")) e.preventDefault();
  },
  true,
);

export const dialog = (html) => {
  $("#dialog").innerHTML = html;
  $("#scrim").classList.add("on");
  const last = [...document.querySelectorAll("#dialog button")].pop();
  last?.focus();
};

let pending = null;
/** What the dialog's OK button does, for dialogs drawn without confirmAction. */
export const setPending = (fn) => {
  pending = fn;
};

export const closeDialog = () => {
  if (isTaskRunning()) return;
  $("#scrim").classList.remove("on");
};

export function confirmAction(title, line, label, run, danger = false) {
  pending = run;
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

/* Buttons and fields this module answers (ADR 0046). */
onClick("dlg", (d) => {
  const run = d.dlg === "ok" ? pending : null;
  const after = takeAfterTask();
  pending = null;
  closeDialog();
  if (run) run();
  else if (after) after();
});
// The confirm-by-name field: the button wakes up when the right word is typed.
onInput((e) => {
  if (e.target.id === "rname") {
    $("#rgo").disabled = e.target.value.trim().toLowerCase() !== (e.target.dataset.word ?? "reboot");
  }
  return NEXT;
});

onSignOut(() => {
  pending = null;
});
