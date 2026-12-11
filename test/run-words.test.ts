import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// What a finished run says about guests that didn't come home (ADR 0051, 0.3.5 review).
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
type V = { name: string; state: string; on?: string; note?: string; elsewhere?: boolean };
type R = { error?: string | null; nodes: { note?: string | null; phase: string; vms: V[] }[] };
const page = (await import(pathToFileURL(path.join(PUBLIC, "features", "run-words.js")).href)) as {
  stillAway(r: R): V[];
  somethingLeft(r: R): boolean;
  stayLine(v: V): string;
};

const run = (vms: V[], note: string | null = null): R => ({ error: null, nodes: [{ note, phase: "done", vms }] });

test("run words: a guest whose home is another node now isn't away from this run", () => {
  const r = run([
    { name: "web", state: "stayed", on: "n2", elsewhere: true },
    { name: "db", state: "home" },
  ]);
  assert.deepEqual(page.stillAway(r), []);
  assert.equal(page.somethingLeft(r), false, "a clean done, as the server says");
});

test("run words: a guest left away is something to look at, not 'Everything that was planned is done'", () => {
  const r = run([{ name: "db", state: "stayed", on: "n2", note: "HA still holds n1 in maintenance, so nothing can move onto it yet" }], "Done, but not home yet: db.");
  assert.equal(page.stillAway(r).length, 1);
  assert.equal(page.somethingLeft(r), true);
  assert.equal(page.somethingLeft({ error: "BossMox restarted", nodes: [] }), true);
});

test("run words: with no note (a limited viewer) no reason is made up", () => {
  assert.equal(page.stayLine({ name: "db", state: "stayed", on: "n2" }), "db stays on n2, running.");
  assert.equal(page.stayLine({ name: "db", state: "stayed", note: "its home had no room." }), "db stays on another node, running: its home had no room.");
});

test("run words: a node shut down as asked, with nothing moved, is the plan done", () => {
  const off = { error: null, nodes: [{ note: "n1 is off.", phase: "done", shutdown: true, vms: [{ name: "db", state: "off" }] }] } as unknown as R;
  assert.equal(page.somethingLeft(off), false);
  const moved = { error: null, nodes: [{ note: "n1 is off. The guests that moved stay where they went.", phase: "done", shutdown: true, vms: [{ name: "db", state: "moved" }] }] } as unknown as R;
  assert.equal(page.somethingLeft(moved), true, "guests left on other nodes are worth a look");
});
