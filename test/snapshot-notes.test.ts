import assert from "node:assert/strict";
import { test } from "node:test";
import { guestActions } from "../src/actions/guests.js";
import type { Session } from "../src/auth.js";

const puts: [string, unknown][] = [];
const ctx = {
  pve: { put: async (p: string, _w: unknown, f: unknown) => void puts.push([p, f]) },
  guestPath: (_n: string, b: Record<string, unknown>) => ({ id: String(b.guest), path: `/nodes/n1/${b.type}/${b.guest}` }),
  kindOf: (b: Record<string, unknown>) => b.type,
  snapshotName: (b: Record<string, unknown>) => String(b.snapshot),
} as never;
const who = { username: "admin@pve" } as Session;

test("a snapshot note is set, cleared when empty, and a bad one is refused rather than dropped", async () => {
  const notes = guestActions(ctx)["snapshot-notes"];
  assert.ok(notes);
  await notes("n1", who, { type: "qemu", guest: "101", snapshot: "before", description: "  Before the update " });
  await notes("n1", who, { type: "lxc", guest: "102", snapshot: "before", description: "" });
  assert.deepEqual(puts, [
    ["/nodes/n1/qemu/101/snapshot/before/config", { description: "Before the update" }],
    ["/nodes/n1/lxc/102/snapshot/before/config", { description: "" }],
  ]);
  await assert.rejects(async () => notes("n1", who, { type: "qemu", guest: "101", snapshot: "before", description: "x".repeat(9000) }), /too long/);
  await assert.rejects(async () => notes("n1", who, { type: "qemu", guest: "101", snapshot: "before", description: "a\u0000b" }), /characters/);
  await assert.rejects(async () => notes("n1", who, { type: "qemu", guest: "101", snapshot: "before", description: 5 }), /isn't valid/);
  assert.equal(puts.length, 2);
});
