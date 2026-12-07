/* VMs and Containers: high availability. */
import { esc } from "../../core/dom.js";
import { signal } from "../../core/api.js";
import { S } from "../../core/state.js";
import { closeDialog, closeRow, confirmAction, dialog } from "../../core/dialog.js";
import { runAction } from "../../core/tasks.js";
import { refresh } from "../../core/live.js";
import { drawHealthCheck, loadHealthCheck } from "../health/health.js";
import { renderDetail } from "./detail.js";
import { onClick } from "../../core/events.js";

/* Keep this guest running (ADR 0036): Proxmox HA for one guest. */
export const HA_WORDS = {
  started: "Protected and running",
  stopped: "Protected, kept off",
  error: "HA gave up on it: Health check has the fix",
  fence: "Its node failed; HA is fencing it",
  recovery: "HA is starting it on another node",
  migrate: "HA is moving it",
  relocate: "HA is moving it",
  disabled: "Protected, but HA is set to leave it off",
  freeze: "Paused while its node restarts",
  request_stop: "HA is stopping it",
  ignored: "HA is ignoring it for now",
};

export function haRow(v) {
  const on = Boolean(v.ha);
  const words = on ? (HA_WORDS[v.ha] ?? `HA state: ${v.ha}`) : "Off. Turn it on and HA starts it on another node if this one fails.";
  return `<div class="setrow harow"><div class="hctext"><b>Keep this guest running</b><small>${esc(words)}</small></div>
    <button class="sw" role="switch" aria-checked="${on}" aria-label="Keep ${esc(v.name)} running" data-haswitch="${v.id}"><i></i></button></div>`;
}

export async function askHa(id) {
  const v = S.data?.vms.find((x) => x.id === id);
  if (!v) return;
  if (v.ha) {
    return confirmAction(`Stop protecting ${v.name}?`, `HA won't restart ${v.name} on another node any more if ${v.node} fails. It keeps running where it is.`, "Stop protecting", () =>
      runAction("ha-unprotect", v.node, `Stop protecting ${v.name}`, { id }, () => refresh()),
    );
  }
  dialog(`<h3>Checking ${esc(v.name)}</h3><p>Seeing whether HA can look after it.</p>`);
  let c;
  try {
    c = await signal(`api/ha?id=${id}`);
  } catch (err) {
    if (err.message === "signed out") return;
    return dialog(`<h3>Couldn't check it</h3><p class="loginerr">${esc(err.message || "BossMox lost contact with Proxmox.")}</p>${closeRow}`);
  }
  if (c.problems.length) {
    const eject = c.problems.some((p) => p.fix === "eject");
    return dialog(
      `<h3>HA can't keep ${esc(c.name)} running yet</h3>${c.problems.map((p) => `<p class="loginerr">${esc(p.text)}</p>`).join("")}<div class="row-end"><button class="btn" data-dlg="cancel">Close</button>${eject ? `<button class="btn primary" data-haeject="${id}">Change the disc</button>` : ""}</div>`,
    );
  }
  const fencing = c.firstTime
    ? `<div class="advice hafence"><div><b>This turns on fencing for the whole cluster</b>From now on, a node that loses touch with the others for about a minute restarts itself, and HA starts its protected guests on another node. That's right when a node has really failed. It's wrong when the node was fine and only its heartbeat network was busy or had a hiccup: then guests that were running fine get restarted.${c.warnings.map((w) => `<span class="haline ${c.safe ? "ok" : ""}">${esc(w)}</span>`).join("")}</div></div>`
    : "";
  S.pending = () => runAction("ha-protect", c.node, `Protecting ${c.name}`, { id }, () => refresh());
  dialog(`<h3>Keep ${esc(c.name)} running?</h3>
    <p>If ${esc(c.node)} fails, HA starts ${esc(c.name)} on another node.${c.running ? "" : ` It's off now, so HA starts it as soon as it's protected.`}</p>
    ${fencing}
    <div class="row-end"><button class="btn" data-dlg="cancel">Cancel</button><button class="btn primary" data-dlg="ok">Keep it running</button></div>`);
}

/** What each of Proxmox's lock names means, in plain words (the list from Proxmox's own code, 2026-11-19). */
const LOCK_WORDS = {
  backup: "a backup was taking it",
  create: "it was being created",
  destroyed: "it was being deleted",
  disk: "a disk was being changed",
  fstrim: "its disk was being trimmed",
  migrate: "it was being moved to another node",
  mounted: "its disk was mounted for maintenance",
  rollback: "a snapshot was being rolled back",
  snapshot: "a snapshot was being taken",
  "snapshot-delete": "a snapshot was being deleted",
  clone: "it was being copied",
  suspending: "it was being suspended",
  suspended: "it's suspended",
};

export async function askHaRecover(id, node) {
  const v = S.data?.vms.find((x) => x.id === id);
  const name = v?.name ?? `Guest ${id}`;
  // The lock seen here is the one confirmed: a different one by the time it's cleared is refused (ADR 0044).
  const lock = v?.lock ?? "";
  const held = lock
    ? `${name} is locked: ${LOCK_WORDS[lock] ?? `"${lock}"`}. BossMox clears the lock only if no Proxmox task, backup, or BossMox move or run is still using ${name}; then `
    : "BossMox ";
  confirmAction(`Bring ${name} back under HA?`, `${held}it sets ${name} to disabled under HA and starts it again.`, "Bring it back", () =>
    runAction("ha-recover", node, `Bringing ${name} back`, { id, lock }, () => {
      // Read fresh, past the health cache, so the item that was fixed goes.
      S.healthChecks = null;
      S.healthAgain = true;
      drawHealthCheck();
      loadHealthCheck();
      refresh();
    }),
  );
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("haswitch", (d) => askHa(Number(d.haswitch)));
onClick("harecover", (d) => askHaRecover(Number(d.harecover), d.hanode));
onClick("haeject", (d) => {
  if (d.haeject) {
    closeDialog();
    S.sel = Number(d.haeject);
    S.tab = "settings";
    return renderDetail();
  }
});
