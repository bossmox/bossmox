/* The Help window: topics down the side with their articles under them, a search across every article (ADR 0052). */
import { $, esc } from "../../core/dom.js";
import { helpArticles, helpTitle, helpTopics } from "../../features/help-buttons.js";
import { helpHtml, searchHelp } from "../../features/help-text.js";
import { NEXT, onClick, onInput } from "../../core/events.js";
import { openWin, registerApp } from "../../core/windows.js";
import { goingTo, showArticleTopic } from "../../features/help-open.js";
import { closeDialog } from "../../core/dialog.js";

/** What this module remembers while the page is open. */
const my = { open: new Set() };

/** The side: the search results while something is typed, otherwise the topics with the open ones' articles. */
function drawList(articles, topics) {
  const box = $("#helplist");
  if (!box) return;
  const q = my.q ?? "";
  if (q.trim()) {
    const hits = searchHelp(articles, topics, q);
    box.innerHTML = hits.length
      ? `<p class="meta" role="status">${hits.length} ${hits.length === 1 ? "article" : "articles"}</p>${hits.map((h) => `<button class="row helphit ${h.key === my.helpDoc ? "on" : ""}" data-helpdoc="${esc(h.key)}"><b>${esc(h.title)}</b><small>${esc(h.topic)}</small><small class="helpsnip">${esc(h.snippet)}</small></button>`).join("")}`
      : `<p class="meta" role="status">No article mentions that.</p>`;
    return;
  }
  if (!topics.length) {
    box.innerHTML = `<p class="meta">No articles in this copy of BossMox.</p>`;
    return;
  }
  box.innerHTML = topics
    .map((t) => {
      const open = my.open.has(t.id);
      return `<div class="helptopic"><button class="helptopichd" data-helptopic="${esc(t.id)}" aria-expanded="${open}"><span class="helpchev" aria-hidden="true"></span><b>${esc(t.title)}</b><small>${t.keys.length}</small></button>${
        open
          ? `<div class="helparts">${t.keys.map((k) => `<button class="row ${k === my.helpDoc ? "on" : ""}" data-helpdoc="${esc(k)}" ${k === my.helpDoc ? 'aria-current="page"' : ""}>${esc(helpTitle(articles[k]))}</button>`).join("")}</div>`
          : ""
      }</div>`;
    })
    .join("");
}

export async function drawHelpApp(key = my.helpDoc) {
  let articles;
  try {
    articles = await helpArticles();
  } catch {
    return;
  }
  const doc = $("#helpdoc");
  if (!doc || !$("#helplist")) return;
  const topics = helpTopics();
  const keys = topics.flatMap((t) => t.keys);
  my.helpDoc = keys.includes(key) ? key : keys[0];
  const topic = topics.find((t) => t.keys.includes(my.helpDoc));
  // The article's own topic opens when you go to it, and can still be collapsed after.
  showArticleTopic(my, topic?.id, my.helpDoc);
  drawList(articles, topics);
  if (!my.helpDoc) {
    doc.innerHTML = "";
    return;
  }
  const at = topic ? topic.keys.indexOf(my.helpDoc) : -1;
  const next = topic && at >= 0 ? topic.keys[at + 1] : undefined;
  doc.innerHTML = `${topic ? `<p class="helpcrumb">${esc(topic.title)}${topic.keys.length > 1 ? ` · ${at + 1} of ${topic.keys.length}` : ""}</p>` : ""}${helpHtml(articles[my.helpDoc])}${
    next ? `<div class="helpnext"><span class="meta">Next in ${esc(topic.title)}</span><button class="btn" data-helpdoc="${esc(next)}">${esc(helpTitle(articles[next]))} ›</button></div>` : ""
  }`;
  doc.scrollTop = 0;
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("helpdoc", (d) => {
  goingTo(my);
  drawHelpApp(d.helpdoc);
});
onClick("helptopic", (d) => {
  if (my.open.has(d.helptopic)) my.open.delete(d.helptopic);
  else my.open.add(d.helptopic);
  drawHelpApp();
});
onClick("helpapp", (d) => {
  if (d.helpapp) {
    closeDialog();
    goingTo(my);
    my.helpDoc = d.helpapp;
    my.q = "";
    if ($("#helpq")) $("#helpq").value = "";
    openWin("help");
    return drawHelpApp(d.helpapp);
  }
});
onInput((e) => {
  if (e.target.id !== "helpq") return NEXT;
  my.q = e.target.value;
  drawHelpApp();
});

/* The window (ADR 0046). */
registerApp("help", {
  title: "Help",
  color: "#3C6E9E",
  w: 880,
  h: 640,
  glyph: '<circle cx="16" cy="16" r="11"/><path d="M12.5 12.5a3.5 3.5 0 1 1 5 3.2c-1 .5-1.5 1.3-1.5 2.3v1"/><circle cx="16" cy="23" r=".6"/>',
  view: () =>
    `<div class="vms helpapp"><aside><input class="search" id="helpq" type="search" placeholder="Search help" aria-label="Search help" value="${esc(my.q ?? "")}"><nav id="helplist" aria-label="Help topics"></nav></aside><div id="helpdoc" class="helpdoc" tabindex="-1"></div></div>`,
  opened: drawHelpApp,
});
