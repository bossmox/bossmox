/* The Help window. */
import { $, esc } from "../../core/dom.js";
import { helpArticles, helpTitle } from "../../features/help-buttons.js";
import { helpHtml } from "../../features/help-text.js";
import { onClick } from "../../core/events.js";
import { openWin, registerApp } from "../../core/windows.js";
import { closeDialog } from "../../core/dialog.js";

/** What this module remembers while the page is open. */
const my = {};

export async function drawHelpApp(key = my.helpDoc) {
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
  my.helpDoc = keys.includes(key) ? key : keys[0];
  list.innerHTML = keys.length
    ? `<p class="meta">Upgrading Proxmox</p>${keys.map((k) => `<button class="row ${k === my.helpDoc ? "on" : ""}" data-helpdoc="${esc(k)}"><b>${esc(helpTitle(articles[k]))}</b></button>`).join("")}`
    : `<p class="meta">No articles in this copy of BossMox.</p>`;
  doc.innerHTML = my.helpDoc ? helpHtml(articles[my.helpDoc]) : "";
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("helpdoc", (d) => drawHelpApp(d.helpdoc));
onClick("helpapp", (d) => {
  if (d.helpapp) {
    closeDialog();
    my.helpDoc = d.helpapp;
    openWin("help");
    return drawHelpApp(d.helpapp);
  }
});

/* The window (ADR 0046). */
registerApp("help", {
  title: "Help",
  color: "#3C6E9E",
  w: 820,
  h: 620,
  glyph: '<circle cx="16" cy="16" r="11"/><path d="M12.5 12.5a3.5 3.5 0 1 1 5 3.2c-1 .5-1.5 1.3-1.5 2.3v1"/><circle cx="16" cy="23" r=".6"/>',
  view: () => `<div class="vms"><aside><div id="helplist"></div></aside><div id="helpdoc" class="helpdoc"></div></div>`,
  opened: drawHelpApp,
});
