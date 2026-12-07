/* Running an action and following its Proxmox task in the dialog. */
import { $, esc } from "./dom.js";
import { wait } from "./format.js";
import { post, signal } from "./api.js";
import { S } from "./state.js";
import { closeDialog, dialog } from "./dialog.js";
import { showLogin } from "./session.js";
import { loadServer } from "../apps/nodes/nodes.js";
import { onClick } from "./events.js";
import { refresh } from "./live.js";

function drawTask(title, view, error) {
  const running = !error && !view?.finished;
  const slow = running && Date.now() - S.taskStarted > 10000;
  const help = S.taskHelp;
  const noAnswer = help && view?.result === "failed" && /timeout/i.test(view.message ?? "");
  const words =
    error ||
    (noAnswer
      ? help.failed
      : slow
        ? (help?.waiting ?? "This is taking a while. It carries on in Proxmox even if you stop watching.")
        : running
          ? "Working on it."
          : { ok: "Finished.", warning: "Finished with warnings.", failed: `It failed. ${view.message}` }[view.result]);
  const force = help && (slow || noAnswer) ? `<button class="btn danger" data-forceoff="${help.guest}">Force off</button>` : "";
  dialog(`<h3>${esc(title)}</h3><p class="${error || view?.result === "failed" ? "loginerr" : ""}">${esc(words)}</p>
    ${view?.lines?.length ? `<pre class="tasklog">${esc(view.lines.join("\n"))}</pre>` : ""}
    <div class="row-end">${slow ? `<button class="btn" data-taskleave="1">Stop watching</button>` : `<button class="btn" data-dlg="cancel" ${running ? "disabled" : ""}>Close</button>`}${force}</div>`);
  const log = $("#dialog .tasklog");
  if (log) log.scrollTop = log.scrollHeight;
}

export async function runAction(action, server, title, extra = {}, after = null, help = null) {
  S.taskRunning = true;
  S.afterTask = after;
  S.taskStarted = Date.now();
  S.taskHelp = help;
  S.taskToken = (S.taskToken ?? 0) + 1;
  const me = S.taskToken;
  drawTask(title);
  try {
    const res = await post(`api/action/${action}`, { server, ...extra });
    const body = await res.json();
    if (res.status === 401) {
      S.taskRunning = false;
      closeDialog();
      return showLogin("You've been signed out. Sign in again to continue.");
    }
    if (!res.ok) throw new Error(body.error);
    if (!body.task) {
      S.taskRunning = false;
      return drawTask(title, { finished: true, result: "ok", lines: [] });
    }
    const url = `api/task?server=${encodeURIComponent(server)}&task=${encodeURIComponent(body.task)}`;
    let view;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      view = await signal(url);
      if (me !== S.taskToken) return;
      drawTask(title, view);
      if (view.finished) break;
    }
    S.taskRunning = false;
    // What runs after success (clearing a deleted guest, re-checking a fix) mustn't run when Close ends a failure (#59).
    if (view.result === "failed") S.afterTask = null;
    loadServer();
  } catch (err) {
    if (me !== S.taskToken) return;
    S.taskRunning = false;
    S.afterTask = null;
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
  S.taskToken++;
  S.taskRunning = false;
  S.afterTask = null;
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("taskleave", () => {
  leaveTask();
  closeDialog();
  return refresh();
});
