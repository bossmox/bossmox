/* A Help link in a feature's window (ADR 0052): opens its article in the Help app, which answers data-helpapp. */
import { esc } from "../core/dom.js";

export const helpAppLink = (key, label = "Help") => `<button class="linkbtn helplink" data-helpapp="${esc(key)}"><span aria-hidden="true">?</span> ${esc(label)}</button>`;
