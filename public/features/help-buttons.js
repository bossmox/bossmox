/* The ? beside an item and the help it opens. */
import { $, esc } from "../core/dom.js";
import { signal } from "../core/api.js";
import { S } from "../core/state.js";
import { upgradeBody } from "./upgrade.js";
import { helpHtml } from "./help-text.js";
import { onClick } from "../core/events.js";

/*
 * Help (ADR 0044). The articles come from the server once per page load, all together; the page never asks for a
 * file by name. A ? opens an article under its item in the same window (the upgrade window is a dialog, so a second
 * window behind it couldn't be used), and the Help app lists them all.
 */
export async function helpArticles() {
  if (!S.help) {
    try {
      S.help = (await signal("api/help")).articles ?? {};
      S.helpFailed = false;
    } catch (err) {
      if (err.message === "signed out") throw err;
      S.helpFailed = true;
      return {};
    }
  }
  return S.help;
}

export const helpTitle = (md) => /^# (.+)$/m.exec(md ?? "")?.[1] ?? "";

export function helpButton(key, at, title) {
  if (!key) return "";
  const open = S.helpOpen === at;
  return `<button class="helpq" data-help="${esc(key)}" data-helpat="${esc(at)}" aria-expanded="${open}" aria-label="${open ? "Hide" : "More about"}: ${esc(title)}">?</button>`;
}

export function helpBox(key) {
  const md = S.help?.[key];
  if (!S.help) return `<div class="helpbox"><p class="meta">${S.helpFailed ? "BossMox couldn't load the help. Press the ? again to try again." : "Loading."}</p></div>`;
  if (!md) return `<div class="helpbox"><p class="meta">This article isn't available in this copy of BossMox.</p></div>`;
  return `<div class="helpbox">${helpHtml(md)}<p class="meta"><button class="linkbtn" data-helpapp="${esc(key)}">Open in Help</button></p></div>`;
}

export async function toggleHelp(at) {
  S.helpOpen = S.helpOpen === at ? null : at;
  const redraw = () => {
    if (!$("#upbody") || !S.upgradeView) return;
    $("#upbody").innerHTML = upgradeBody(S.upgradeView);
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
