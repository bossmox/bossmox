/* Running an action and following its Proxmox task in the dialog. */
import { $, esc } from "./dom.js";
import { wait } from "./format.js";
import { post, signal } from "./api.js";
import { closeDialog, dialog } from "./dialog.js";
import { showLogin } from "./session.js";
import { emit, onSignOut } from "./bus.js";
import { onClick } from "./events.js";
import { refresh } from "./live.js";

let running = false;
let afterTask = null;
let started = 0;
let helpFor = null;
let token = 0;

/** While a task is followed in the dialog, the dialog can't be closed by anything else. */
export const isTaskRunning = () => running;
export const setTaskRunning = (on) => {
  running = on;
};
/** What runs when the dialog closes after a task that finished well. */
export const setAfterTask = (fn) => {
  afterTask = fn;
};
/** The after-task step, once: none while a task is still running. */
export function takeAfterTask() {
  const a = running ? null : afterTask;
  afterTask = null;
  return a;
}

function drawTask(title, view, error) {
  const help = helpFor;
  const going = !error && !view?.finished;
  const slow = going && Date.now() - started > 10000;
  const noAnswer = help && view?.result === "failed" && /timeout/i.test(view.message ?? "");
  const words =
    error ||
    (noAnswer
      ? help.failed
      : slow
        ? (help?.waiting ?? "This is taking a while. It carries on in Proxmox even if you stop watching.")
        : going
          ? "Working on it."
          : { ok: "Finished.", warning: "Finished with warnings.", failed: `It failed. ${view.message}` }[view.result]);
  const force = help && (slow || noAnswer) ? `<button class="btn danger" data-forceoff="${help.guest}">Force off</button>` : "";
  dialog(`<h3>${esc(title)}</h3><p class="${error || view?.result === "failed" ? "loginerr" : ""}">${esc(words)}</p>
    ${view?.lines?.length ? `<pre class="tasklog">${esc(view.lines.join("\n"))}</pre>` : ""}
    <div class="row-end">${slow ? `<button class="btn" data-taskleave="1">Stop watching</button>` : `<button class="btn" data-dlg="cancel" ${going ? "disabled" : ""}>Close</button>`}${force}</div>`);
  const log = $("#dialog .tasklog");
  if (log) log.scrollTop = log.scrollHeight;
}

export async function runAction(action, server, title, extra = {}, after = null, guestHelp = null) {
  running = true;
  afterTask = after;
  started = Date.now();
  helpFor = guestHelp;
  token += 1;
  const me = token;
  drawTask(title);
  try {
    const res = await post(`api/action/${action}`, { server, ...extra });
    const body = await res.json();
    if (res.status === 401) {
      running = false;
      closeDialog();
      return showLogin("You've been signed out. Sign in again to continue.");
    }
    if (!res.ok) throw new Error(body.error);
    if (!body.task) {
      running = false;
      return drawTask(title, { finished: true, result: "ok", lines: [] });
    }
    const url = `api/task?server=${encodeURIComponent(server)}&task=${encodeURIComponent(body.task)}`;
    let view;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      view = await signal(url);
      if (me !== token) return;
      drawTask(title, view);
      if (view.finished) break;
    }
    running = false;
    // What runs after success (clearing a deleted guest, re-checking a fix) mustn't run when Close ends a failure (#59).
    if (view.result === "failed") afterTask = null;
    emit("task-finished");
  } catch (err) {
    if (me !== token) return;
    running = false;
    afterTask = null;
    drawTask(title, null, err.message || "BossMox lost contact with Proxmox.");
  }
}

export async function followTask(server, task) {
  for (;;) {
    await wait(1000);
    const view = await signal(`api/task?server=${encodeURIComponent(server)}&task=${encodeURIComponent(task)}`);
    if (view.finished) return view;
  }
}

/** Stops following the task in the dialog. Whatever is running carries on in Proxmox. */
export function leaveTask() {
  token += 1;
  running = false;
  afterTask = null;
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("taskleave", () => {
  leaveTask();
  closeDialog();
  return refresh();
});

onSignOut(() => {
  running = false;
  token += 1;
  afterTask = null;
});
