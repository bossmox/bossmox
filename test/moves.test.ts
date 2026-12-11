import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { awaySince, jobFor, onlyBusy, readMoves, runMoveHome, runMoveOff, stillAway, writeMoves, type MoveDeps, type MoveRecord } from "../src/moves.js";
import type { Move, MovePlan } from "../src/placement.js";

/** A pretend cluster: guests sit on nodes, a move's task finishes on the next check and the guest arrives. */
function cluster(start: Record<number, string>, opts: { plan?: (from: string, ids: number[], only?: string) => MovePlan; failId?: number; aliveFor?: number } = {}) {
  const where = new Map(Object.entries(start).map(([id, n]) => [Number(id), n]));
  const tasks = new Map<string, { move: Move; ok: boolean }>();
  const saves: MoveRecord[] = [];
  const started: string[] = [];
  let checks = 0;
  const names: Record<number, string> = { 1: "a", 2: "b", 3: "c" };
  const deps: MoveDeps = {
    plan: async (from, ids, only) =>
      opts.plan?.(from, ids, only) ?? {
        moves: ids.filter((id) => where.get(id) === from).map((id) => ({ id, name: names[id] ?? String(id), type: "qemu", target: only ?? (id % 2 ? "n2" : "n3") })),
        problems: [],
      },
    migrate: async (move, from) => {
      const upid = `UPID:${from}:${move.id}`;
      started.push(`${move.name}->${move.target}`);
      tasks.set(upid, { move, ok: move.id !== opts.failId });
      return upid;
    },
    task: async (_node, upid) => {
      const t = tasks.get(upid);
      if (t?.ok) where.set(t.move.id, t.move.target);
      return { finished: true, ok: Boolean(t?.ok), error: "migration aborted" };
    },
    where: async () => new Map(where),
    stopped: () => (opts.aliveFor === undefined || checks++ < opts.aliveFor ? null : "root@pam signed out."),
    wait: async () => {},
    save: (r) => saves.push(structuredClone(r)),
  };
  return { deps, where, saves, started };
}
const moves = (...m: [number, string, string][]): Move[] => m.map(([id, name, target]) => ({ id, name, type: "qemu", target }));

test("moving off records each guest's home and where it went, one at a time", async () => {
  const c = cluster({ 1: "n1", 2: "n1" });
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"], [2, "b", "n3"]), 1);
  assert.deepEqual(c.started, ["a->n2", "b->n3"]);
  assert.deepEqual(
    record.away.n1?.guests.map(({ at, ...g }) => g),
    [
      { id: 1, name: "a", type: "qemu", to: "n2" },
      { id: 2, name: "b", type: "qemu", to: "n3" },
    ],
  );
  assert.ok(
    record.away.n1?.guests.every((g) => typeof g.at === "number"),
    "each guest has its own time",
  );
  assert.equal(record.job?.running, false);
  assert.equal(record.job?.error, null);
  // The first finished move is on disk before the second one starts.
  assert.ok(c.saves.some((s) => s.away.n1?.guests.length === 1 && s.job?.guests[1]?.state === "waiting"));
});

test("a failed move stops the job, keeps what already moved, and says why", async () => {
  const c = cluster({ 1: "n1", 2: "n1", 3: "n1" }, { failId: 2 });
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"], [2, "b", "n3"], [3, "c", "n2"]), 1);
  assert.deepEqual(c.started, ["a->n2", "b->n3"], "c never started");
  assert.deepEqual(
    record.away.n1?.guests.map((g) => g.name),
    ["a"],
  );
  assert.match(record.job?.error ?? "", /couldn't move b: migration aborted/);
  assert.deepEqual(
    record.job?.guests.map((g) => g.state),
    ["done", "failed", "waiting"],
  );
});

test("each move is planned again first, and a node that filled up stops the job", async () => {
  let calls = 0;
  const c = cluster(
    { 1: "n1", 2: "n1" },
    {
      plan: (_from, ids) =>
        ++calls === 2
          ? { moves: [], problems: ["b has nowhere to go: n2 would have 1 GB of memory left."] }
          : { moves: ids.map((id) => ({ id, name: "a", type: "qemu", target: "n2" })), problems: [] },
    },
  );
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"], [2, "b", "n2"]), 1);
  assert.deepEqual(c.started, ["a->n2"]);
  assert.match(record.job?.error ?? "", /room changed while moving: b has nowhere to go/);
});

test("a short blip while watching a move is waited out", async () => {
  const c = cluster({ 1: "n1" });
  let fails = 2;
  const task = c.deps.task;
  c.deps.task = async (node, upid) => {
    if (fails-- > 0) throw new Error("connection reset");
    return task(node, upid);
  };
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"]));
  assert.equal(record.job?.error, null);
  assert.equal(record.away.n1?.guests[0]?.to, "n2");
});

test("signing out stops the job before the next move", async () => {
  const c = cluster({ 1: "n1", 2: "n1" }, { aliveFor: 1 });
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"], [2, "b", "n3"]), 1);
  assert.deepEqual(c.started, ["a->n2"]);
  assert.match(record.job?.error ?? "", /stopped before the next move: root@pam signed out/);
});

test("moving home sends back only what's still where BossMox left it, then clears the node", async () => {
  // b was moved by someone else to n4 after BossMox put it on n3: it stays there and drops off the record.
  const c = cluster({ 1: "n2", 2: "n4" });
  const record: MoveRecord = {
    away: {
      n1: {
        by: "root@pam",
        at: 1,
        guests: [
          { id: 1, name: "a", type: "qemu", to: "n2" },
          { id: 2, name: "b", type: "qemu", to: "n3" },
        ],
      },
    },
    job: null,
  };
  assert.deepEqual(
    stillAway(record, "n1", c.where).map((g) => g.name),
    ["a"],
  );
  await runMoveHome(record, c.deps, "n1", "root@pam");
  assert.deepEqual(c.started, ["a->n1"]);
  assert.equal(c.where.get(1), "n1");
  assert.equal(record.away.n1, undefined);
  assert.equal(record.job?.error, null);
});

test("moving home brings back what fits and leaves the rest where it is, still recorded", async () => {
  // a doesn't fit at home; b does. b still goes home, and the job isn't a failure.
  const c = cluster(
    { 1: "n2", 2: "n3" },
    {
      plan: (_from, ids, only) =>
        ids[0] === 1
          ? { moves: [], problems: ["a (8 GB memory) has nowhere to go: n1 would have 2 GB of memory left."] }
          : { moves: [{ id: 2, name: "b", type: "qemu", target: only ?? "n1" }], problems: [] },
    },
  );
  const record: MoveRecord = {
    away: {
      n1: {
        by: "root@pam",
        at: 1,
        guests: [
          { id: 1, name: "a", type: "qemu", to: "n2" },
          { id: 2, name: "b", type: "qemu", to: "n3" },
        ],
      },
    },
    job: null,
  };
  await runMoveHome(record, c.deps, "n1", "root@pam");
  assert.deepEqual(c.started, ["b->n1"]);
  assert.deepEqual(
    record.away.n1?.guests.map((g) => g.name),
    ["a"],
  );
  assert.equal(record.job?.error, null);
  assert.deepEqual(
    record.job?.guests.map((g) => `${g.name}:${g.state}`),
    ["a:stayed", "b:done"],
  );
  assert.match(record.job?.guests[0]?.note ?? "", /nowhere to go/);
});

test("a guest moved again while away keeps its real home", async () => {
  // a lives on n1, stayed on n2 after n1's update; now n2 is emptied and a goes to n3. Its home is still n1.
  const c = cluster({ 1: "n2", 2: "n2" }, { plan: (_from, ids) => ({ moves: ids.map((id) => ({ id, name: id === 1 ? "a" : "b", type: "qemu", target: "n3" })), problems: [] }) });
  const record: MoveRecord = { away: { n1: { by: "root@pam", at: 1, guests: [{ id: 1, name: "a", type: "qemu", to: "n2" }] } }, job: null };
  await runMoveOff(record, c.deps, "n2", "root@pam", moves([1, "a", "n3"], [2, "b", "n3"]));
  assert.deepEqual(record.away.n1?.guests, [{ id: 1, name: "a", type: "qemu", to: "n3" }]);
  assert.deepEqual(
    record.away.n2?.guests.map((g) => g.name),
    ["b"],
  );
});

test("the record survives on disk, and a job cut off by a BossMox restart reads as stopped", () => {
  const dir = mkdtempSync(join(process.cwd(), "moves-test-"));
  try {
    const file = join(dir, "moves.json");
    writeMoves(file, {
      away: { n1: { by: "root@pam", at: 1, guests: [{ id: 1, name: "a", type: "qemu", to: "n2" }] } },
      job: {
        kind: "off",
        node: "n1",
        by: "root@pam",
        startedAt: 1,
        finishedAt: null,
        running: true,
        error: null,
        guests: [
          { id: 1, name: "a", target: "n2", state: "done" },
          { id: 2, name: "b", target: "n3", state: "moving" },
        ],
      },
    });
    const back = readMoves(file);
    assert.equal(back.away.n1?.guests[0]?.to, "n2");
    assert.equal(back.job?.running, false);
    assert.match(back.job?.error ?? "", /restarted/);
    assert.deepEqual(
      back.job?.guests.map((g) => g.state),
      ["done", "failed"],
    );
    // A guest already away from another home, caught moving on: it keeps its one home, now pointing where it went (N L7).
    writeMoves(file, {
      away: { n0: { by: "root@pam", at: 1, guests: [{ id: 7, name: "g", type: "qemu", to: "n1" }] } },
      job: { kind: "off", node: "n1", by: "root@pam", startedAt: 1, finishedAt: null, running: true, error: null, guests: [{ id: 7, name: "g", target: "n2", state: "moving" }] },
    });
    const once = readMoves(file);
    assert.deepEqual(
      once.away.n0?.guests.map((g) => g.to),
      ["n2"],
    );
    assert.equal(once.away.n1, undefined, "not a second home");
    writeFileSync(file, "not json");
    assert.deepEqual(readMoves(file), { away: {}, job: null });
    assert.deepEqual(readMoves(join(dir, "missing.json")), { away: {}, job: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("moves run three at a time, each batch planned together, and a failure lets the batch finish before stopping", async () => {
  const order: string[] = [];
  const c = cluster({ 1: "n1", 2: "n1", 3: "n1", 4: "n1", 5: "n1" }, { failId: 2 });
  const migrate = c.deps.migrate;
  let inFlight = 0,
    most = 0;
  c.deps.migrate = async (m, from) => {
    inFlight++;
    most = Math.max(most, inFlight);
    order.push(`start ${m.id}`);
    return migrate(m, from);
  };
  const task = c.deps.task;
  c.deps.task = async (n, u) => {
    const r = await task(n, u);
    inFlight--;
    return r;
  };
  let plans = 0;
  const plan = c.deps.plan;
  c.deps.plan = async (...a) => {
    plans++;
    return plan(...a);
  };
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"], [2, "b", "n3"], [3, "c", "n2"], [4, "d", "n3"], [5, "e", "n2"]));
  assert.equal(most, 3, "three at once, never more");
  assert.equal(plans, 1, "the first batch failed, so no second plan");
  assert.deepEqual(order, ["start 1", "start 2", "start 3"]);
  assert.deepEqual(
    record.job?.guests.map((g) => g.state),
    ["done", "failed", "done", "waiting", "waiting"],
    "the rest of the batch still finished",
  );
  assert.deepEqual(
    record.away.n1?.guests.map((g) => g.id),
    [1, 3],
  );
  assert.match(record.job?.error ?? "", /couldn't move b/);
});

test("coming home in batches counts the batch's memory and processor against home (#59)", async () => {
  const seen: Record<string, { mem: number; cpu: number }>[] = [];
  const c = cluster(
    { 1: "n2", 2: "n2", 3: "n3" },
    { plan: (_from, ids, only) => ({ moves: [{ id: ids[0] as number, name: String(ids[0]), type: "qemu", target: only ?? "n1", mem: 4, cpu: 0.5 }], problems: [] }) },
  );
  const plan = c.deps.plan;
  c.deps.plan = async (from, ids, only, pending) => {
    seen.push({ ...(pending ?? {}) });
    return plan(from, ids, only, pending);
  };
  const record: MoveRecord = {
    away: {
      n1: {
        by: "root@pam",
        at: 1,
        guests: [
          { id: 1, name: "a", type: "qemu", to: "n2" },
          { id: 2, name: "b", type: "qemu", to: "n2" },
          { id: 3, name: "c", type: "qemu", to: "n3" },
        ],
      },
    },
    job: null,
  };
  await runMoveHome(record, c.deps, "n1", "root@pam");
  assert.deepEqual(seen, [{}, { n1: { mem: 4, cpu: 0.5 } }, { n1: { mem: 8, cpu: 1 } }], "each guest is planned with the batch so far counted on home");
  assert.equal(record.away.n1, undefined);
  assert.deepEqual(
    record.job?.guests.map((g) => g.state),
    ["done", "done", "done"],
  );
});

test("a guest turned away only because home is busy is tried again, and comes home once there's room", async () => {
  // As on the lab 2026-11-12: a and b come home first, the just-booted node gets busier, and c is refused for
  // processor alone. Retried later, it fits. A memory refusal isn't retried.
  let cTries = 0;
  const busy = "c (0.5 GB memory) has nowhere to go: n1 would be 92% busy, over 90%.";
  const c = cluster(
    { 1: "n2", 2: "n2", 3: "n3", 4: "n3" },
    {
      plan: (_from, ids, only) => {
        const id = ids[0];
        if (id === 3 && ++cTries === 1) return { moves: [], problems: [busy], unplaced: [{ id: 3, why: busy, busyOnly: true }] };
        if (id === 4) return { moves: [], problems: ["d (8 GB memory) has nowhere to go: n1 would have 1 GB of memory left."], unplaced: [{ id: 4, why: "d has nowhere to go" }] };
        return { moves: [{ id: id as number, name: "x", type: "qemu", target: only ?? "n1" }], problems: [] };
      },
    },
  );
  const guests = [
    [1, "a", "n2"],
    [2, "b", "n2"],
    [3, "c", "n3"],
    [4, "d", "n3"],
  ].map(([id, name, to]) => ({ id: id as number, name: name as string, type: "qemu" as const, to: to as string }));
  const record: MoveRecord = { away: { n1: { by: "root@pam", at: 1, guests } }, job: null };
  await runMoveHome(record, c.deps, "n1", "root@pam", 3, 60_000);
  assert.equal(cTries, 2, "c was asked again");
  assert.deepEqual(
    record.job?.guests.map((g) => `${g.name}:${g.state}`),
    ["a:done", "b:done", "c:done", "d:stayed"],
  );
  assert.deepEqual(
    record.away.n1?.guests.map((g) => g.name),
    ["d"],
  );
  // Without patience (Move everything back, pressed by a person), a busy refusal stays put at once.
  cTries = 0;
  const again: MoveRecord = { away: { n1: { by: "root@pam", at: 1, guests: [guests[2]!] } }, job: null };
  c.where.set(3, "n3");
  await runMoveHome(again, c.deps, "n1", "root@pam");
  assert.equal(cTries, 1);
  assert.equal(again.job?.guests[0]?.state, "stayed");
});

test("a refusal is only 'busy' when the planner marks processor as the whole reason", () => {
  assert.equal(onlyBusy({ moves: [], problems: ["x"], unplaced: [{ id: 1, why: "x", busyOnly: true }] }), true);
  assert.equal(
    onlyBusy({
      moves: [],
      problems: ["x", "y"],
      unplaced: [
        { id: 1, why: "x", busyOnly: true },
        { id: 2, why: "y" },
      ],
    }),
    false,
  );
  assert.equal(onlyBusy({ moves: [], problems: [] }), false);
});

test("a move job shows only the viewer's own guests, and nothing on a node they can't see (review S6)", () => {
  const job = {
    kind: "off" as const,
    node: "n1",
    by: "root@pam",
    startedAt: 1,
    finishedAt: null,
    running: true,
    error: "secret-vm failed",
    guests: [
      { id: 100, name: "mine", target: "n2", state: "moving" as const },
      { id: 200, name: "secret-vm", target: "n2", state: "failed" as const },
    ],
  };
  const seen = jobFor(job, { full: false, nodes: new Set(["n1"]), guests: new Set([100]) })!;
  assert.deepEqual(
    seen.guests.map((g) => g.name),
    ["mine"],
  );
  assert.equal(JSON.stringify(seen).includes("secret-vm") || JSON.stringify(seen).includes("root@pam"), false);
  assert.equal(jobFor(job, { full: false, nodes: new Set(["n9"]), guests: new Set() }), null);
  assert.deepEqual(jobFor(job, { full: true, nodes: new Set(), guests: new Set() }), job);
  // Only listed fields leave the server, for everyone (review 0.3.3, R11).
  const extra = { ...job, guests: [{ ...job.guests[0], leakedField: "x", progress: { sent: 1, speed: 2 } }] } as never;
  const full = jobFor(extra, { full: true, nodes: new Set(), guests: new Set() })!;
  assert.equal(JSON.stringify(full).includes("leakedField"), false);
  assert.deepEqual(full.guests[0]?.progress, { sent: 1, speed: 2 });
  // A target node or a note naming hidden nodes and storage doesn't reach someone who can't see them (review 0.3.3 G M2).
  const noted = { ...job, guests: [{ ...job.guests[0], target: "n-hidden", note: "n-hidden has 2 GB free on hidden-pool" }] } as never;
  const limited = jobFor(noted, { full: false, nodes: new Set(["n1"]), guests: new Set([100]) })!;
  assert.equal(JSON.stringify(limited).includes("hidden"), false);
  assert.equal(
    jobFor({ ...job, guests: [{ ...job.guests[0]!, target: "n1" }] }, { full: false, nodes: new Set(["n1"]), guests: new Set([100]) })?.guests[0]?.target,
    "n1",
    "a target they can see stays",
  );
});

test("a move BossMox lost sight of but Proxmox finished is recorded where it went, so it can come home (#50)", async () => {
  const c = cluster({ 1: "n1", 2: "n1" });
  // Proxmox started a's move, then the answer was lost: BossMox sees an error, but a ends up on n2.
  c.deps.migrate = async (move) => {
    if (move.id === 1) {
      c.where.set(1, move.target);
      throw new Error("socket hang up");
    }
    c.where.set(move.id, move.target);
    return `UPID:n1:${move.id}`;
  };
  c.deps.task = async () => ({ finished: true, ok: true, error: "" });
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"], [2, "b", "n3"]), 1);
  assert.equal(record.job?.error, null, "nothing actually failed");
  assert.deepEqual(
    record.job?.guests.map((g) => g.state),
    ["done", "done"],
  );
  assert.match(record.job?.guests[0]?.note ?? "", /lost sight of the move, but it finished on n2/);
  assert.deepEqual(
    record.away.n1?.guests.map((g) => `${g.name}->${g.to}`),
    ["a->n2", "b->n3"],
    "both can be sent home",
  );
});

test("a move that errored and left the guest where it was is still a failure (#50)", async () => {
  const c = cluster({ 1: "n1" });
  c.deps.migrate = async () => {
    throw new Error("migration refused");
  };
  const record: MoveRecord = { away: {}, job: null };
  await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"]));
  assert.equal(record.job?.guests[0]?.state, "failed");
  assert.match(record.job?.error ?? "", /migration refused/);
  assert.equal(record.away.n1, undefined);
});

test("moving a guest back onto its own home clears it from the away record (#50)", async () => {
  // a lives on n1 and is away on n2. n2 is now being emptied, and a goes back to n1.
  const c = cluster({ 1: "n2" }, { plan: (_from, ids) => ({ moves: ids.map((id) => ({ id, name: "a", type: "qemu", target: "n1" })), problems: [] }) });
  const record: MoveRecord = { away: { n1: { by: "root@pam", at: 1, guests: [{ id: 1, name: "a", type: "qemu", to: "n2" }] } }, job: null };
  await runMoveOff(record, c.deps, "n2", "root@pam", moves([1, "a", "n1"]));
  assert.equal(record.away.n1, undefined, "home again, so not away");
  assert.equal(record.away.n2, undefined, "and not recorded as away from n2 either");
});

test("Move everything back brings BossMox's own guest home last, after the others (ADR 0045, A7)", async () => {
  for (const batch of [1, 3]) {
    const c = cluster({ 1: "n2", 2: "n3", 3: "n2" });
    const record: MoveRecord = {
      away: {
        n1: {
          by: "root@pam",
          at: 1,
          guests: [
            { id: 1, name: "a", type: "qemu", to: "n2" },
            { id: 2, name: "b", type: "qemu", to: "n3" },
            { id: 3, name: "c", type: "qemu", to: "n2" },
          ],
        },
      },
      job: null,
    };
    // Home plans send each guest back to n1.
    c.deps.plan = async (_from, ids, only) => ({
      moves: ids.map((id) => ({ id, name: ({ 1: "a", 2: "b", 3: "c" } as Record<number, string>)[id] ?? "", type: "qemu" as const, target: only ?? "n1" })),
      problems: [],
    });
    const rounds: string[][] = [];
    const migrate = c.deps.migrate;
    let round: string[] = [];
    c.deps.save = (r) => {
      const moving = (r.job?.guests ?? []).filter((g) => g.state === "moving").map((g) => g.name);
      if (moving.length && moving.join() !== round.join()) {
        round = moving;
        rounds.push(moving);
      }
    };
    c.deps.migrate = migrate;
    await runMoveHome(record, c.deps, "n1", "root@pam", batch, 0, 1);
    assert.equal(record.job?.error, null);
    assert.deepEqual(rounds.at(-1), ["a"], `batch ${batch}: rounds ${JSON.stringify(rounds)}`);
    assert.equal(rounds.slice(0, -1).flat().includes("a"), false, `batch ${batch}: a moved with others`);
  }
});

test("a guest caught moving off when BossMox restarted goes in the away record, so it can come home if it landed (ADR 0045, F M1)", () => {
  const dir = mkdtempSync(join(process.cwd(), "moves-test-"));
  try {
    const file = join(dir, "moves.json");
    writeMoves(file, {
      away: {},
      job: {
        kind: "off",
        node: "n1",
        by: "root@pam",
        startedAt: 1,
        finishedAt: null,
        running: true,
        error: null,
        guests: [
          { id: 1, name: "a", type: "qemu", target: "n2", state: "moving" },
          { id: 2, name: "b", type: "lxc", target: "n3", state: "waiting" },
        ],
      },
    });
    const back = readMoves(file);
    assert.deepEqual(
      back.away.n1?.guests.map(({ at, ...g }) => g),
      [{ id: 1, name: "a", type: "qemu", to: "n2" }],
    );
    assert.deepEqual(
      back.job?.guests.map((g) => g.state),
      ["failed", "failed"],
    );
    // Move everything back only brings it home if it really landed there.
    assert.deepEqual(stillAway(back, "n1", new Map([[1, "n1"]])), [], "it never left: dropped");
    assert.equal(stillAway(back, "n1", new Map([[1, "n2"]])).length, 1, "it landed: comes home");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second move away from the same node keeps each guest's own time, and the record shows the newest (0.3.5 B)", async () => {
  // Maverick 2026-12-10: guests moved that day showed under an entry from Dec 3.
  const c = cluster({ 1: "n1", 2: "n1" });
  const record: MoveRecord = { away: {}, job: null };
  const real = Date.now;
  try {
    Date.now = () => 1_000;
    await runMoveOff(record, c.deps, "n1", "root@pam", moves([1, "a", "n2"]), 1);
    Date.now = () => 9_000;
    await runMoveOff(record, c.deps, "n1", "root@pam", moves([2, "b", "n3"]), 1);
  } finally {
    Date.now = real;
  }
  const a = record.away.n1;
  assert.ok(a);
  assert.equal(a.at, 1_000, "the entry keeps when it began");
  assert.deepEqual(
    a.guests.map((g) => g.at),
    [1_000, 9_000],
  );
  assert.equal(awaySince(a, a.guests), 9_000);
  // Once b is home, what's left away is a, from the first time.
  assert.equal(
    awaySince(
      a,
      a.guests.filter((g) => g.id === 1),
    ),
    1_000,
  );
  // A record from before 0.3.5 has no time per guest: the entry's own.
  assert.equal(awaySince({ by: "x", at: 5, guests: [] }, [{ id: 1, name: "a", type: "qemu", to: "n2" }]), 5);
});
