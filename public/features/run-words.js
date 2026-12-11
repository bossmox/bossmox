/*
 * What a finished run says about guests that didn't come home (ADR 0051, 0.3.5 review). Kept free of the page's
 * state so it's tested on its own. A guest whose home is another node by now ("elsewhere") isn't waiting on any
 * node of this run: its own node's Move everything back is where it goes home, so it isn't counted here.
 */

/** Guests of the run still away from the node they came from. */
export const stillAway = (run) => run.nodes.flatMap((n) => n.vms.filter((v) => v.state === "stayed" && !v.elsewhere));

/**
 * Whether a finished run left something to look at: an error, a node's note, a failed node or guest, a guest away. A
 * node shut down as asked, with nothing moved off it, says only that it's off: that's the plan done (0.3.5 review).
 */
const plainOff = (n) => n.shutdown && n.phase === "done" && !n.vms.some((v) => v.state === "moved");
export const somethingLeft = (run) =>
  Boolean(run.error) ||
  run.nodes.some((n) => (n.note && !plainOff(n)) || n.phase === "failed" || n.vms.some((v) => v.state === "failed" || (v.state === "stayed" && !v.elsewhere)));

/**
 * One line per guest still away, as plain text (the caller escapes it). Without its note (limited viewers don't get
 * notes: they can name a node they can't see) no reason is given, rather than a guessed one.
 */
export const stayLine = (v) => `${v.name} stays on ${v.on ?? "another node"}, running${v.note ? `: ${String(v.note).replace(/\.$/, "")}` : ""}.`;
