/* One Proxmox task as a row: in All tasks and on the desktop. */
import { when } from "../core/format.js";
import { esc } from "../core/dom.js";

/* Every task on every node. The list arrives whole, so choosing a node or typing in the search box is instant. */
export const taskRow = (t) => {
  const dot = { running: "busy", ok: "running", warning: "warn", failed: "warn" };
  const word = { running: "Running", ok: "Finished", warning: "Finished with warnings", failed: "Failed" };
  return `<button class="taskrow ${t.result === "failed" ? "bad" : ""}" data-taskview="${esc(t.upid)}" data-tasknode="${esc(t.node)}"><span class="dot ${dot[t.result]}"></span><span><b>${esc(t.what)}${t.target ? `: ${esc(t.target)}` : ""}</b><small>${esc(word[t.result])} on ${esc(t.node)}, ${esc(when(t.startedAt))}${t.who ? `, by ${esc(t.who)}` : ""}</small></span></button>`;
};
