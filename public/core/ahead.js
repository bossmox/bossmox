/*
 * Loading what each window shows before it's opened, so switching shows the page at once (ADR 0046). Each app adds its
 * step; steps run one after another, one request at a time, so a big cluster isn't hit with all of them together. The
 * first round, at sign-in, covers windows that aren't open yet; later rounds only what's open.
 */
import { cluster, generation } from "./live.js";
import { onSignOut } from "./bus.js";

const steps = [];
let loading = false;
let loaded = false;
let rounds = 0;

/**
 * step({ first, rounds, current }) runs in each round, lower order first: current() turns false at sign-out, and the
 * step stops there.
 */
export function onAhead(order, step) {
  steps.push({ order, step });
  steps.sort((a, b) => a.order - b.order);
}

export async function loadAhead() {
  if (loading || !cluster()) return;
  loading = true;
  const gen = generation();
  const first = !loaded;
  loaded = true;
  rounds += 1;
  const ctx = { first, rounds, current: () => gen === generation() };
  try {
    for (const { step } of steps) {
      if (!ctx.current()) return;
      await step(ctx);
    }
  } finally {
    loading = false;
  }
}

onSignOut(() => {
  loading = false;
  loaded = false;
});
