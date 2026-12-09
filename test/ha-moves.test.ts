import assert from "node:assert/strict";
import { test } from "node:test";
import { type HaTask, type MoveDeps, type MoveRecord, moveFailure, realHaMove, runMoveOff, upidParts } from "../src/moves.js";
import type { Move } from "../src/placement.js";
import { clusterActions } from "../src/actions/cluster.js";
import type { Session } from "../src/auth.js";
import { PveError } from "../src/pve.js";

// Task ids and log lines as Proxmox VE 9.2 wrote them on the lab, 2026-12-03 (PLAN_0.3.3 "Lab-first results").
const HA_REQUEST = "UPID:bmx8-node1:00001ABF:0000F536:6B11CD4A:hamigrate:102:root@pam:";
const SINCE = 0x6b11cd4a;
const REAL = "UPID:bmx8-node1:00001BE6:0000FB73:6B11CD5A:qmigrate:102:root@pam:";
const realLog = [
  "task started by HA resource agent",
  "2026-12-03 20:13:15 conntrack state migration not supported or disabled, active connections might get dropped",
  "2026-12-03 20:13:16 skipping config check - target pve-manager version < 9.2.31",
  "2026-12-03 20:13:16 use dedicated network address for sending migration traffic (10.0.31.245)",
  "2026-12-03 20:13:16 starting migration of VM 102 to node 'bmx8-node2' (10.0.31.245)",
  "2026-12-03 20:13:22 migration active, transferred 256.0 MiB of 512.0 MiB VM-state, 250 MiB/s",
];
const failedLog = [
  "task started by HA resource agent",
  "2026-12-03 20:15:46 starting migration of VM 102 to node 'bmx8-node2' (10.0.31.245)",
  "2026-12-03 20:15:49 found local disk 'local:iso/test-disc.iso' (pending change)",
  "2026-12-03 20:15:49 can't migrate local disk 'local:iso/test-disc.iso': local cdrom image",
  "2026-12-03 20:15:49 ERROR: Problem found while scanning volumes - can't migrate VM - check log",
  "TASK ERROR: migration aborted",
];
const db: Move = { id: 102, name: "db", type: "qemu", target: "bmx8-node2" };
const task = (upid: string, over: Partial<HaTask> = {}): HaTask => {
  const p = upidParts(upid) as NonNullable<ReturnType<typeof upidParts>>;
  return { upid, type: p.type, id: p.id, user: p.user, starttime: p.start, ...over };
};

test("a Proxmox task id's parts, start time from its hex field", () => {
  assert.deepEqual(upidParts(HA_REQUEST), { node: "bmx8-node1", start: SINCE, type: "hamigrate", id: "102", user: "root@pam" });
  assert.equal(upidParts("not a upid"), null);
  assert.equal(upidParts("UPID:n:1:2:zz:qmigrate:1:root@pam:"), null);
});

test("R14: only the HA agent's move of this guest to this target counts", () => {
  assert.equal(realHaMove(task(REAL), realLog, db, SINCE), "yes");
  assert.equal(realHaMove(task(REAL), realLog.slice(0, 3), db, SINCE), "not yet", "the target line hasn't been written yet");
  assert.equal(realHaMove(task(REAL), [], db, SINCE), "not yet");
  assert.equal(realHaMove(task(REAL), realLog, { ...db, target: "bmx8-node3" }, SINCE), "no", "another target");
  assert.equal(realHaMove(task(REAL, { user: "bob@pve" }), realLog, db, SINCE), "no", "someone else's move");
  assert.equal(realHaMove(task(REAL), ["starting migration of VM 102 to node 'bmx8-node2'", ...realLog.slice(1)], db, SINCE), "no", "not started by HA's agent");
  assert.equal(realHaMove(task(REAL, { starttime: SINCE - 5 }), realLog, db, SINCE), "no", "older than the request");
  assert.equal(realHaMove(task(REAL, { id: "103" }), realLog, db, SINCE), "no");
  assert.equal(realHaMove(task(REAL, { type: "vzmigrate" }), realLog, db, SINCE), "no", "a VM's move is a qmigrate");
  const ct: Move = { id: 103, name: "cache", type: "lxc", target: "bmx8-node2" };
  const ctLog = ["task started by HA resource agent", "2026-12-03 20:20:20 starting migration of CT 103 to node 'bmx8-node2' (10.0.31.245)"];
  assert.equal(realHaMove({ upid: "x", type: "vzmigrate", id: "103", user: "root@pam", starttime: SINCE }, ctLog, ct, SINCE), "yes");
});

test("a failed move's reason in plain words, from the lines Proxmox prints for it", () => {
  assert.match(moveFailure("db", "bmx8-node1", failedLog, "migration aborted"), /db still has a disc \(local:iso\/test-disc\.iso\) from bmx8-node1's own storage/);
  assert.equal(moveFailure("db", "bmx8-node1", ["something else"], "migration aborted"), "Proxmox couldn't move db: migration aborted");
});

/** A pretend cluster where db is in HA: the move request is queued, then HA's agent runs the real move. */
function haCluster(opts: { realLog: string[]; realOk: boolean; tasks403?: boolean; haStates?: string[]; noRealTask?: boolean }) {
  let where = "bmx8-node1";
  let lists = 0;
  let wheres = 0;
  let haReads = 0;
  const logsRead: string[] = [];
  const decoy = "UPID:bmx8-node1:00001BE0:0000FB70:6B11CD58:qmigrate:102:root@pam:";
  const deps: MoveDeps = {
    plan: async () => ({ moves: [db], problems: [] }),
    migrate: async () => HA_REQUEST,
    task: async (_n, upid) => {
      if (upid === HA_REQUEST) return { finished: true, ok: true, error: "OK" };
      assert.equal(upid, REAL, "only the real move is followed");
      if (opts.realOk) where = "bmx8-node2";
      return { finished: true, ok: opts.realOk, error: "migration aborted" };
    },
    progress: async (_n, upid, start) => {
      logsRead.push(upid);
      if (upid === decoy) return ["task started by HA resource agent", "starting migration of VM 102 to node 'bmx8-node3' (10.0.31.246)"];
      return opts.realLog.slice(start, start + 50);
    },
    haTasks: async () => {
      if (opts.tasks403) return null;
      if (opts.noRealTask) return [];
      // The real move shows up on the second look, next to an older move of the same guest elsewhere.
      return ++lists < 2 ? [] : [task(REAL), task(decoy)];
    },
    haState: async () => ({ state: opts.haStates?.[Math.min(haReads++, (opts.haStates?.length ?? 1) - 1)] ?? "migrate", node: "bmx8-node1" }),
    where: async () => {
      // Old code waits here for the guest for ten minutes; give up after a while so a test can't hang.
      if (++wheres > 400) where = "bmx8-node2";
      return new Map([[102, where]]);
    },
    stopped: () => null,
    wait: async () => {},
    save: () => {},
  };
  return { deps, logsRead };
}

test("an HA guest's move is followed through the real move, with its percent (ADR 0045, A1)", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog, realOk: true });
  const percents: number[] = [];
  const save = c.deps.save;
  c.deps.save = (r) => {
    save(r);
    const p = r.job?.guests[0]?.percent;
    if (p !== undefined) percents.push(p);
  };
  // The real move needs to still be running for a progress read: finish it on the fourth status check.
  let checks = 0;
  const finish = c.deps.task;
  c.deps.task = async (n, upid) => (upid === REAL && ++checks < 4 ? { finished: false, ok: false, error: "" } : finish(n, upid));
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.equal(record.job?.error, null);
  assert.equal(record.job?.guests[0]?.state, "done");
  assert.ok(percents.includes(50), `saw ${percents.join(",")}`);
  assert.ok(c.logsRead.includes(REAL));
});

test("an HA move that fails says why at once, not after ten minutes (ADR 0045, A2)", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog: failedLog, realOk: false });
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.match(record.job?.error ?? "", /db still has a disc \(local:iso\/test-disc\.iso\)/);
  assert.equal(record.job?.guests[0]?.state, "failed");
});

test("an account that can't read root's tasks still gets the move, by waiting for arrival", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog, realOk: true, tasks403: true });
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.equal(record.job?.error, null);
  assert.equal(record.job?.guests[0]?.state, "done");
  assert.deepEqual(c.logsRead, [], "no task log read");
});

test("HA settling the guest back on its node fails the move with that reason", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog, realOk: true, noRealTask: true, haStates: ["started", "migrate", "migrate", "started"] });
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.match(record.job?.error ?? "", /Proxmox's HA didn't move db: it's started on bmx8-node1 again\. Proxmox may still move it later/);
});

test("HA's own task refusing the move fails it at once, with HA's reason (review 0.3.3 G L1)", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog, realOk: true, noRealTask: true });
  let waits = 0;
  c.deps.wait = async () => void waits++;
  c.deps.task = async () => ({ finished: true, ok: false, error: "service 'vm:102' in error state, must be disabled and fixed first" });
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.match(record.job?.error ?? "", /Proxmox's HA refused to move db: service 'vm:102' in error state/);
  assert.ok(waits < 5, `failed at once, not after ${waits} waits`);
});

test("an HA move is done only once HA itself has settled, not as soon as the guest lands (lab 2026-12-04)", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog, realOk: true });
  // On the lab, HA kept db "migrate" for ~20 s after it landed; a move request in that time was dropped.
  let landed = false;
  let settleReads = 0;
  const where = c.deps.where;
  c.deps.where = async () => {
    const at = await where();
    if (at.get(102) === "bmx8-node2") landed = true;
    return at;
  };
  c.deps.haState = async () => {
    if (!landed) return { state: "migrate", node: "bmx8-node1" };
    return ++settleReads < 3 ? { state: "migrate", node: "bmx8-node2" } : { state: "started", node: "bmx8-node2" };
  };
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.equal(record.job?.guests[0]?.state, "done");
  assert.equal(settleReads, 3, "waited until HA said started");
});

test("a single Move is refused while HA is still moving that guest, before anything is asked of Proxmox (lab 2026-12-04)", async () => {
  const posts: string[] = [];
  let state = "migrate";
  const c = {
    pve: {
      get: async (p: string) => {
        assert.equal(p, "/cluster/ha/status/current");
        return [{ type: "service", sid: "vm:102", state }];
      },
      post: async (p: string) => {
        posts.push(p);
        return HA_REQUEST;
      },
    },
    jobs: { followSingleMove: () => "bossmox-move-1" },
    clusterChanging: () => null,
  };
  const move = clusterActions(c as never)["move-guest"];
  assert.ok(move);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  const body = { guest: "102", name: "db", type: "qemu", target: "bmx8-node2", confirm: "102" };
  await assert.rejects(move("bmx8-node1", who, body, "1.2.3.4"), /HA is still finishing a move/);
  assert.deepEqual(posts, [], "nothing sent to Proxmox");
  state = "started";
  assert.equal(await move("bmx8-node1", who, body, "1.2.3.4"), "bossmox-move-1");
  assert.equal(posts.length, 1);
});

test("an HA guest is marked moved and recorded away the moment it lands, before HA settles (fix review 0.3.3, F M)", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog, realOk: true });
  let landed = false;
  const seenWhileSettling: { state?: string; away: number }[] = [];
  const where = c.deps.where;
  c.deps.where = async () => {
    const at = await where();
    if (at.get(102) === "bmx8-node2") landed = true;
    return at;
  };
  c.deps.haState = async () => {
    if (!landed) return { state: "migrate", node: "bmx8-node1" };
    seenWhileSettling.push({ state: record.job?.guests[0]?.state, away: record.away["bmx8-node1"]?.guests.length ?? 0 });
    return seenWhileSettling.length < 3 ? { state: "migrate", node: "bmx8-node2" } : { state: "started", node: "bmx8-node2" };
  };
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.deepEqual(seenWhileSettling[0], { state: "done", away: 1 }, "done and on the away record while HA still said migrate");
  assert.equal(record.away["bmx8-node1"]?.guests.length, 1, "recorded once, not twice");
});

test("a blip while waiting for HA to settle is waited out, not taken as settled (fix review 0.3.3, F L)", async () => {
  const record: MoveRecord = { away: {}, job: null };
  const c = haCluster({ realLog, realOk: true });
  let landed = false;
  let after = 0;
  const where = c.deps.where;
  c.deps.where = async () => {
    const at = await where();
    if (at.get(102) === "bmx8-node2") landed = true;
    return at;
  };
  c.deps.haState = async () => {
    if (!landed) return { state: "migrate", node: "bmx8-node1" };
    after++;
    if (after === 1) throw new Error("socket hang up");
    return after < 3 ? { state: "migrate", node: "bmx8-node2" } : { state: "started", node: "bmx8-node2" };
  };
  await runMoveOff(record, c.deps, "bmx8-node1", "root@pam", [db]);
  assert.equal(after, 3, "read on past the blip until HA said started");
});

test("a single Move goes ahead when HA's status can't be read, but not with a lost sign-in (fix review 0.3.3, F L)", async () => {
  const posts: string[] = [];
  let fail: Error = new Error("timeout");
  const c = {
    pve: {
      get: async () => {
        throw fail;
      },
      post: async (p: string) => {
        posts.push(p);
        return "UPID:bmx8-node1:1:1:6B11CD4A:qmigrate:103:root@pam:";
      },
    },
    jobs: { followSingleMove: (_s: unknown, _f: string, _m: unknown, upid: string) => upid },
    clusterChanging: () => null,
  };
  const move = clusterActions(c as never)["move-guest"];
  assert.ok(move);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  const body = { guest: "103", name: "cache", type: "qemu", target: "bmx8-node2", confirm: "103" };
  await move("bmx8-node1", who, body, "1.2.3.4");
  assert.equal(posts.length, 1, "moved, as before this check existed");
  fail = new PveError(401, "no ticket");
  await assert.rejects(move("bmx8-node1", who, body, "1.2.3.4"));
  assert.equal(posts.length, 1);
});
