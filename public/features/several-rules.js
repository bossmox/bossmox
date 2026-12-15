/*
 * Which guests an action on several would act on, and why the rest are skipped. The server keeps the same rules
 * (src/several.ts ACTIONS) and refuses if it would act on other guests than the dialog named; a test keeps the two equal.
 * No imports: the test loads this file on its own.
 */
const RULES = {
  start: (g) => (g.running ? "already running" : null),
  shutdown: (g) => (!g.running ? "already off" : g.paused ? "paused: resume it first" : null),
  reboot: (g) => (!g.running ? "not running" : g.paused ? "paused: resume it first" : null),
  suspend: (g) => (!g.running ? "not running" : g.paused ? "already paused" : null),
  hibernate: (g) => (!g.running ? "not running" : null),
  resume: (g) => (g.paused || g.hibernated ? null : "not paused or hibernated"),
};
const VM_ONLY = new Set(["suspend", "hibernate", "resume"]);

/** Why this guest would be skipped by the action, or null if it would be acted on. */
export function severalSkip(what, g) {
  if (g.template) return "a template";
  if (VM_ONLY.has(what) && g.type === "lxc") return "VMs only";
  return RULES[what]?.(g) ?? null;
}
