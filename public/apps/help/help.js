/* The Help window. */
import { $, esc } from "../../core/dom.js";
import { S } from "../../core/state.js";
import { helpArticles, helpTitle } from "../../features/help-buttons.js";
import { helpHtml } from "../../features/help-text.js";
import { onClick } from "../../core/events.js";
import { openWin } from "../../core/windows.js";
import { closeDialog } from "../../core/dialog.js";

export async function drawHelpApp(key = S.helpDoc) {
  let articles;
  try {
    articles = await helpArticles();
  } catch {
    return;
  }
  const list = $("#helplist");
  const doc = $("#helpdoc");
  if (!list || !doc) return;
  const keys = Object.keys(articles).sort((a, b) => helpTitle(articles[a]).localeCompare(helpTitle(articles[b])));
  S.helpDoc = keys.includes(key) ? key : keys[0];
  list.innerHTML = keys.length
    ? `<p class="meta">Upgrading Proxmox</p>${keys.map((k) => `<button class="row ${k === S.helpDoc ? "on" : ""}" data-helpdoc="${esc(k)}"><b>${esc(helpTitle(articles[k]))}</b></button>`).join("")}`
    : `<p class="meta">No articles in this copy of BossMox.</p>`;
  doc.innerHTML = S.helpDoc ? helpHtml(articles[S.helpDoc]) : "";
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("helpdoc", (d) => drawHelpApp(d.helpdoc));
onClick("helpapp", (d) => {
  if (d.helpapp) {
    closeDialog();
    S.helpDoc = d.helpapp;
    openWin("help");
    return drawHelpApp(d.helpapp);
  }
});
