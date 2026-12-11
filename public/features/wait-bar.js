/**
 * Waits drawn as bars (ADR 0051). Kept free of the page's state so it's tested on its own.
 */
import { esc } from "../core/dom.js";

/** The server's clock minus this browser's, from the last run read, so a wait's time so far is the server's. */
let skew = 0;
export const setServerNow = (now) => {
  if (Number.isFinite(now)) skew = now - Date.now();
};

const minutes = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
};
const WAIT_WORDS = {
  restart: (n) => `Restarting ${n}`,
  ha: (n) => `Waiting for HA to let ${n} back`,
  shutdown: (n) => `Waiting for ${n} to switch off`,
};

/**
 * A wait as a bar (ADR 0051, Rocky 2026-12-11: "any timers need a visual representation - or a percentage graph so
 * people know what to expect"): the time so far against how long it usually takes. Past that, the bar stays full and
 * moves, and the words say it's taking longer than usual and how long BossMox waits, so it never reads as stuck.
 */
export function waitMeter(w, node) {
  const label = WAIT_WORDS[w?.what];
  if (!label || !(Number(w.expectMs) > 0) || !(Number(w.limitMs) > 0)) return "";
  const gone = Math.max(0, Date.now() + skew - Number(w.since));
  const over = gone > w.expectMs;
  const pct = over ? 100 : Math.round((gone / w.expectMs) * 100);
  const words = over
    ? `${minutes(gone)} so far, longer than the usual ${minutes(w.expectMs)}. BossMox waits up to ${minutes(w.limitMs)}.`
    : `${minutes(gone)} of about ${minutes(w.expectMs)}. BossMox waits up to ${minutes(w.limitMs)}.`;
  return `<div class="waitbar${over ? " over" : ""}"><div class="waithead"><span>${esc(label(node))}</span><b>${over ? "Longer than usual" : `${pct}%`}</b></div><div class="meter" role="progressbar" aria-label="${esc(label(node))}" ${over ? "" : `aria-valuenow="${pct}" `}aria-valuemin="0" aria-valuemax="100" aria-valuetext="${esc(words)}"><i style="width:${pct}%"></i></div><small>${esc(words)}</small></div>`;
}
