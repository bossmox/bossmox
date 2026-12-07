/* The one dialog: asking, confirming by name, closing. */
import { $, esc } from "./dom.js";
import { signal } from "./api.js";
import { S } from "./state.js";
import { runAction } from "./tasks.js";
import { onlineNodes } from "./live.js";
import { loadHealthCheck } from "../apps/health/health.js";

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

// #35: the confirm shows exactly what the server read and will write, the VM it changes, and how to undo it.
export async function confirmKeepAddress() {
  const a = await signal("api/own-address")
    .then((r) => r.address)
    .catch(() => null);
  if (a?.state !== "fix")
    return dialog(
      `<h3>Keep this address</h3><p>BossMox couldn't read its own address or its VM just now. Try again in a moment.</p><div class="row-end"><button class="btn" data-dlg="cancel">Close</button></div>`,
    );
  return confirmAction(
    "Keep this address?",
    `BossMox will keep ${a.address}, gateway ${a.gateway}${a.dns?.length ? `, DNS ${a.dns.join(" and ")}` : ""}. This is saved in the cloud-init settings of VM ${a.vm.id} (${a.vm.name}) on ${a.vm.node}. Nothing changes now: it applies the next time that VM starts. Reserving the address in your router as well is the safe choice: if it's inside the router's DHCP range, the router could hand it to another device. On that start the VM also gets a new SSH host key, because cloud-init treats new settings as a new machine; if you SSH to it, your computer will warn that the key changed. To undo it, in Proxmox open VM ${a.vm.id}'s Cloud-Init tab, set IP Config back to DHCP and choose Regenerate Image.`,
    "Keep this address",
    () =>
      runAction("keep-address", onlineNodes()[0], "Saving", { confirm: String(a.vm.id) }, async () => {
        S.healthChecks = null;
        S.healthAgain = true;
        await loadHealthCheck();
      }),
  );
}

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
