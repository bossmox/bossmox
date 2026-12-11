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
export function waitMeter(w, node = "") {
  const label = w?.what === "step" ? (w.label ?? "") : WAIT_WORDS[w?.what]?.(node);
  // No bar rather than "NaN so far" for a wait without a usable start (0.3.5 review).
  if (label === undefined || !(Number(w.expectMs) > 0) || !(Number(w.limitMs) > 0) || typeof w.since !== "number" || !Number.isFinite(w.since)) return "";
  const gone = Math.max(0, Date.now() + skew - Number(w.since));
  // Nobody knows how long it usually takes: the bar counts to the most BossMox waits.
  const known = w.expectMs < w.limitMs;
  const over = gone > w.expectMs;
  const pct = over ? 100 : Math.round((gone / w.expectMs) * 100);
  const words = !known
    ? `${minutes(gone)} so far. BossMox waits up to ${minutes(w.limitMs)}.`
    : over
      ? `${minutes(gone)} so far, longer than the usual ${minutes(w.expectMs)}. BossMox waits up to ${minutes(w.limitMs)}.`
      : `${minutes(gone)} of about ${minutes(w.expectMs)}. BossMox waits up to ${minutes(w.limitMs)}.`;
  const name = label || "Time so far";
  return `<div class="waitbar${over ? " over" : ""}"><div class="waithead"><span>${esc(label)}</span><b>${over ? (known ? "Longer than usual" : "Still waiting") : `${pct}%`}</b></div><div class="meter" role="progressbar" aria-label="${esc(name)}" ${over ? "" : `aria-valuenow="${pct}" `}aria-valuemin="0" aria-valuemax="100" aria-valuetext="${esc(words)}"><i style="width:${pct}%"></i></div><small>${esc(words)}</small></div>`;
}

/** One step of a longer job (Add a node, Remove a node, the backup link, the tie-breaker, Shut down everything), with its wait's bar while it runs. */
export function stepRow(s) {
  const dot = s.state === "ok" ? "running" : s.state === "failed" ? "warn" : s.state === "todo" ? "" : "busy";
  return `<div class="hbstep"><span class="dot ${dot}" aria-hidden="true"></span><div class="hbtext">${esc(s.text)}${s.state === "doing" && s.wait ? waitMeter(s.wait) : ""}</div></div>`;
}
