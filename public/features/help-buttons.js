/* The ? beside an item and the help it opens. */
import { $, esc } from "../core/dom.js";
import { signal } from "../core/api.js";
import { upgradeBody, upgradeShown } from "./upgrade.js";
import { helpHtml } from "./help-text.js";
import { onClick } from "../core/events.js";

/** What this module remembers while the page is open. */
const my = {};

/*
 * Help (ADR 0044). The articles come from the server once per page load, all together; the page never asks for a
 * file by name. A ? opens an article under its item in the same window (the upgrade window is a dialog, so a second
 * window behind it couldn't be used), and the Help app lists them all.
 */
export async function helpArticles() {
  if (!my.help) {
    try {
      const body = await signal("api/help");
      my.help = body.articles ?? {};
      my.topics = body.topics ?? [];
      my.helpFailed = false;
    } catch (err) {
      if (err.message === "signed out") throw err;
      my.helpFailed = true;
      return {};
    }
  }
  return my.help;
}

export const helpTitle = (md) => /^# (.+)$/m.exec(md ?? "")?.[1] ?? "";

/** The topics and their articles in reading order, as the server's table has them (ADR 0052). Loaded with the articles. */
export const helpTopics = () => my.topics ?? [];

export function helpButton(key, at, title) {
  if (!key) return "";
  const open = my.helpOpen === at;
  return `<button class="helpq" data-help="${esc(key)}" data-helpat="${esc(at)}" aria-expanded="${open}" aria-label="${open ? "Hide" : "More about"}: ${esc(title)}">?</button>`;
}

export function helpBox(key) {
  const md = my.help?.[key];
  if (!my.help) return `<div class="helpbox"><p class="meta">${my.helpFailed ? "BossMox couldn't load the help. Press the ? again to try again." : "Loading."}</p></div>`;
  if (!md) return `<div class="helpbox"><p class="meta">This article isn't available in this copy of BossMox.</p></div>`;
  return `<div class="helpbox">${helpHtml(md)}<p class="meta"><button class="linkbtn" data-helpapp="${esc(key)}">Open in Help</button></p></div>`;
}

export async function toggleHelp(at) {
  my.helpOpen = my.helpOpen === at ? null : at;
  const redraw = () => {
    if (!$("#upbody") || !upgradeShown()) return;
    $("#upbody").innerHTML = upgradeBody(upgradeShown());
    document.querySelector(`#upbody [data-helpat="${CSS.escape(at)}"]`)?.focus();
  };
  redraw();
  try {
    await helpArticles();
  } catch {
    return;
  }
  redraw();
}

/* Buttons and fields this module answers (ADR 0046). */
onClick("help", (d) => {
  if (d.help && d.helpat) return toggleHelp(d.helpat);
});

/** Whether the ? at this spot has its article open. */
export const helpIsOpen = (at) => my.helpOpen === at;
