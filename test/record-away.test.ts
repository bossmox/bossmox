import assert from "node:assert/strict";
import { test } from "node:test";
import { type MoveRecord, recordAway } from "../src/moves.js";

const db = { id: 102, name: "db", type: "qemu" as const };
const rec = (away: MoveRecord["away"]): MoveRecord => ({ away, job: null }) as MoveRecord;
const entry = (to: string) => ({ by: "a", at: 1, guests: [{ id: 102, name: "db", type: "qemu" as const, to, at: 1 }] });

test("a guest moved by hand since BossMox parked it lives where it is: its old entry doesn't take over", () => {
  // BossMox parked db on node1 (away from node3); someone then moved it to node2. Emptying node2 must remember node2.
  const r = rec({ n3: entry("n1") });
  recordAway(r, "n2", "a", db, "n3");
  assert.deepEqual(Object.keys(r.away), ["n2"]);
  assert.equal(r.away.n2?.guests[0]?.to, "n3");
});

test("still where BossMox left it: its home stays the old node; landing there brings it home", () => {
  const r = rec({ n3: entry("n2") });
  recordAway(r, "n2", "a", db, "n1");
  assert.deepEqual(Object.keys(r.away), ["n3"]);
  assert.equal(r.away.n3?.guests[0]?.to, "n1");
  const back = rec({ n3: entry("n2") });
  recordAway(back, "n2", "a", db, "n3");
  assert.deepEqual(back.away, {});
});

test("a first move off a node writes it down", () => {
  const r = rec({});
  recordAway(r, "n2", "a", db, "n3");
  assert.equal(r.away.n2?.guests[0]?.to, "n3");
});
