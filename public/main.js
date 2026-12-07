/* Starts the page (ADR 0046): the only file that lists every app. */
// Modules that set up listeners when loaded, in the order the page has always set them up.
import "./apps/desktop/icons.js";
import "./features/usage.js";
import "./core/events.js";
import { setLook, tick } from "./apps/desktop/look.js";
import "./core/session.js";
import { refresh } from "./core/live.js";

const q = new URLSearchParams(location.search);
let saved = null;
try {
  saved = localStorage.getItem("bossmox-look");
} catch {
  /* use the default */
}
setLook(q.get("look") || saved || "daylight");
tick();
setInterval(tick, 20000);
refresh();
