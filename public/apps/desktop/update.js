/* Buttons and fields this module answers (ADR 0046). */
import { $, esc } from "../../core/dom.js";
import { onlineNodes } from "../../core/live.js";
import { closeDialog, dialog } from "../../core/dialog.js";
import { S } from "../../core/state.js";
import { onClick } from "../../core/events.js";
import { openNodeConsole } from "../console/console.js";
onClick("bmupdate", (d, _t) => {
  if (d.bmupdate) {
    const u = S.data?.update;
    if (!u?.available) return;
    // The update script looks for the BossMox VM on the node it runs on, so it has to run where that VM is.
    const home = S.data.vms.filter((v) => v.name === "bossmox");
    const first = home.length === 1 && onlineNodes().includes(home[0].node) ? home[0].node : null;
    const where = first ? `on ${esc(first)}, the node that holds the BossMox VM` : "on the node that holds the BossMox VM";
    return dialog(`<h3>Update to BossMox ${esc(u.available.version)}</h3>
      <p>Run this as root ${where}, in its console or over SSH. It downloads the new version, checks it, and restarts BossMox. Your settings stay, your guests aren't touched, and if the new version doesn't start, the old one comes back. Anyone signed in is signed out once.</p>
      <pre class="tasklog whole updcmd">${esc(u.command)}</pre>
      <p class="meta"><a href="${esc(u.available.url)}" target="_blank" rel="noopener noreferrer">What's new in ${esc(u.available.version)}</a></p>
      ${first ? `<p class="meta">Update now opens ${esc(first)}'s console here with the command typed in. Press Enter, then type y when it asks.</p>` : ""}
      <div class="row-end"><button class="btn" data-dlg="cancel">Close</button><button class="btn ${first ? "" : "primary"}" data-copyupdate="1">Copy the command</button>${first ? `<button class="btn primary" data-updnow="${esc(first)}">Update now</button>` : ""}</div>`);
  }
});
onClick("updnow", (d) => {
  if (d.updnow) {
    const cmd = S.data?.update?.command;
    if (!cmd) return;
    closeDialog();
    return openNodeConsole(d.updnow, cmd);
  }
});
onClick("copyupdate", (d, t) => {
  if (d.copyupdate) {
    const cmd = S.data?.update?.command ?? "";
    // The clipboard needs a secure page and permission; when it says no, the command is selected for Ctrl+C.
    const select = () => {
      const r = document.createRange();
      r.selectNodeContents($("#dialog .updcmd"));
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      t.textContent = "Selected: press Ctrl+C";
    };
    if (!navigator.clipboard) return select();
    navigator.clipboard.writeText(cmd).then(() => (t.textContent = "Copied"), select);
    return;
  }
});
