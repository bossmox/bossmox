/*
 * Clicks, changes and typing anywhere on the page (ADR 0046). Each module claims the button keys (data-<key>) it answers
 * and adds handlers for the fields it owns; nothing here knows which app does what. A button carrying a key is a message
 * to the module that claimed it, wherever the button sits: data-vm="101" in the Health check opens that guest in VMs and
 * Containers, without the Health check knowing how.
 */

const clicks = new Map();
const allowEmpty = new Set();
const changes = [];
const inputs = [];

/** Returned by a change or input handler that didn't take the event, so the next handler gets it. */
export const NEXT = Symbol("next");

/**
 * Claims data-<key> on buttons. A key belongs to one module: a second claim is a mistake, and fails as the page loads
 * (and in test/front-end-walls.test.ts). A key whose value is empty is skipped unless the claim says { empty: true }.
 */
export function onClick(key, fn, { empty = false } = {}) {
  if (clicks.has(key)) throw new Error(`data-${key} is claimed twice`);
  clicks.set(key, fn);
  if (empty) allowEmpty.add(key);
}
/** Handlers for a field's change or typing run in the order they were added, until one doesn't return NEXT. */
export const onChange = (fn) => changes.push(fn);
export const onInput = (fn) => inputs.push(fn);

document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  const d = t.dataset;
  for (const key of Object.keys(d)) {
    const fn = clicks.get(key);
    if (fn && (d[key] !== "" || allowEmpty.has(key))) return fn(d, t, e);
  }
});
const each = (list) => (e) => {
  for (const fn of list) if (fn(e) !== NEXT) return;
};
document.addEventListener("change", each(changes));
document.addEventListener("input", each(inputs));
