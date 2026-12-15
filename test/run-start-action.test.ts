import assert from "node:assert/strict";
import { test } from "node:test";
import { clusterActions } from "../src/actions/cluster.js";
import type { Session } from "../src/auth.js";

/** What run-start hands the run engine, with everything else stood in. */
function start(body: Record<string, unknown>, adding: string | null = null, removing: string | null = null, shutting: string | null = null) {
  const calls: { kind: string; server: string; confirmed: boolean; only: string }[] = [];
  const roots: unknown[] = [];
  const jobs = {
    startRun: async (_s: Session, kind: string, server: string, confirmed: boolean, _c: unknown, only = "", _k?: number, root?: unknown) => {
      calls.push({ kind, server, confirmed, only });
      roots.push(root);
      return "run:1";
    },
  };
  const action = clusterActions({
    jobs,
    addNode: { running: () => adding },
    removeNode: { running: () => removing },
    shutdownAll: { running: () => shutting },
    clusterChanging: () => adding ?? removing ?? shutting,
  } as never)["run-start"];
  assert.ok(action);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  return { calls, roots, done: Promise.resolve().then(() => action("n1", who, body, "1.2.3.4")) };
}

test("Upgrade this node is confirmed with the node's own name, not the cluster run's word (ADR 0044)", async () => {
  const named = start({ kind: "upgrade", only: "n2", confirm: "n2" });
  await named.done;
  assert.deepEqual(named.calls, [{ kind: "upgrade", server: "", confirmed: true, only: "n2" }]);

  const anyCase = start({ kind: "upgrade", only: "Node-2", confirm: "node-2" });
  await anyCase.done;
  assert.equal(anyCase.calls[0]?.confirmed, true, "the name confirms in any case, like other node actions");

  const word = start({ kind: "upgrade", only: "n2", confirm: "confirm" });
  await word.done;
  assert.equal(word.calls[0]?.confirmed, false, "the cluster run's word doesn't confirm one node");

  const cluster = start({ kind: "upgrade", confirm: "confirm" });
  await cluster.done;
  assert.deepEqual(cluster.calls, [{ kind: "upgrade", server: "", confirmed: true, only: "" }], "Upgrade all nodes is unchanged");
});

test("a run doesn't start while a node is joining the cluster (R5, ADR 0047)", async () => {
  const busy = start({ kind: "update", confirm: "confirm" }, "BossMox is adding bmx8-node4 to the cluster.");
  await assert.rejects(busy.done, /adding bmx8-node4/);
  assert.deepEqual(busy.calls, [], "the run was never asked for");
});

test("a run doesn't start while a node is being removed (R5, ADR 0048)", async () => {
  const busy = start({ kind: "update", confirm: "confirm" }, null, "BossMox is removing bmx8-node4 from the cluster.");
  await assert.rejects(busy.done, /removing bmx8-node4/);
  assert.deepEqual(busy.calls, [], "the run was never asked for");
});

test("a run doesn't start while everything is shutting down or starting again (R5, ADR 0050)", async () => {
  const busy = start({ kind: "update", confirm: "confirm" }, null, null, "BossMox is shutting everything down.");
  await assert.rejects(busy.done, /shutting everything down/);
  assert.deepEqual(busy.calls, [], "the run was never asked for");
});

test("one node only for an upgrade or an update (ADR 0045), and only a valid node name", async () => {
  const one = start({ kind: "update", only: "n2", confirm: "N2" });
  await one.done;
  assert.deepEqual(one.calls, [{ kind: "update", server: "", confirmed: true, only: "n2" }], "Install updates on one node, confirmed with its name");
  await assert.rejects(start({ kind: "shutdown", server: "n2", only: "n2", confirm: "n2" }).done, /isn't valid/);
  await assert.rejects(start({ kind: "restart", server: "n1", only: "n1", confirm: "n1" }).done, /isn't valid/);
  await assert.rejects(start({ kind: "upgrade", only: "n2; reboot", confirm: "n2; reboot" }).done, /isn't valid/);
  await assert.rejects(start({ kind: "upgrade", only: "../n2", confirm: "../n2" }).done, /isn't valid/);
});

test("a channel switch or update check waits for a run, an upgrade or a sources change (design rule R5)", async () => {
  const posts: string[] = [];
  const make = (state: { run?: boolean; upgrading?: string | null; sources?: boolean; adding?: string; removing?: string; shutting?: string }) =>
    clusterActions({
      jobs: { currentRun: state.run ? { running: true } : null, runState: { starting: false } },
      addNode: { running: () => state.adding ?? null },
      removeNode: { running: () => state.removing ?? null },
      shutdownAll: { running: () => state.shutting ?? null },
      clusterChanging: () => state.adding ?? state.removing ?? state.shutting ?? null,
      nodeUpgrade: { running: () => state.upgrading ?? null },
      upgradeSources: { busy: () => state.sources ?? false },
      pve: {
        post: async (p: string) => {
          posts.push(p);
          return "UPID:n1:x";
        },
      },
    } as never);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  const call = (a: ReturnType<typeof make>, name: string, body: Record<string, unknown> = {}) => Promise.resolve().then(() => a[name]?.("n1", who, body));
  for (const [state, why] of [
    [{ run: true }, /A run is going/],
    [{ upgrading: "n2" }, /n2 is being upgraded/],
    [{ sources: true }, /changing a node's update sources/],
    [{ adding: "BossMox is adding bmx8-node4 to the cluster." }, /adding bmx8-node4/],
    [{ removing: "BossMox is removing bmx8-node4 from the cluster." }, /removing bmx8-node4/],
    [{ shutting: "BossMox is starting the cluster's guests again." }, /starting the cluster's guests again/],
  ] as const) {
    await assert.rejects(call(make(state), "check-updates"), why);
    await assert.rejects(call(make(state), "update-channel", { channel: "free" }), why);
  }
  assert.deepEqual(posts, [], "nothing reached Proxmox");
  await call(make({}), "check-updates");
  assert.deepEqual(posts, ["/nodes/n1/apt/update"], "with nothing going on, the check runs");
});

test("Empty this node: typed name, every guest visible, never BossMox's own container, and BossMox's VM last (ADR 0044)", async () => {
  type M = { id: number; name: string; type: "qemu" | "lxc"; target: string };
  const web: M = { id: 100, name: "web", type: "qemu", target: "n2" };
  const make = (opts: { seesAll?: boolean; self?: M | null }) => {
    const actions = clusterActions({
      seesAllGuests: async () => opts.seesAll ?? true,
      jobs: {
        planEvacuation: async () => ({ problems: [], moves: [opts.self ?? web, web].filter((m, i, a) => a.indexOf(m) === i) }),
        selfGuest: async () => opts.self ?? null,
        batchFor: async () => 2,
        moveRecord: {},
        startMoveJob: async (_who: unknown, prepare: () => Promise<unknown>) => {
          await prepare();
          return "job";
        },
      },
    } as never);
    return { actions };
  };
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  const call = (a: ReturnType<typeof make>["actions"], body: Record<string, unknown>) => Promise.resolve().then(() => a["move-off"]?.("n1", who, body));
  await assert.rejects(call(make({}).actions, { confirm: "n2" }), /wasn't confirmed/);
  await assert.rejects(call(make({ seesAll: false }).actions, { confirm: "n1" }), /can't see every guest/);
  await assert.rejects(call(make({ self: { id: 101, name: "bossmox", type: "lxc", target: "n2" } }).actions, { confirm: "N1" }), /BossMox runs in the container bossmox on n1/);
  assert.equal(await call(make({}).actions, { confirm: "N1" }), "job", "the name confirms in any case");
});

test("Move everything back needs an account that sees every guest, so it can't drop others from the record", async () => {
  const actions = clusterActions({ seesAllGuests: async () => false, jobs: { startMoveJob: async () => assert.fail("nothing starts") } } as never);
  const who = { username: "limited@pve", ticket: "t" } as unknown as Session;
  await assert.rejects(
    Promise.resolve().then(() => actions["move-home"]?.("n1", who, { confirm: "n1" })),
    /can't see every guest/,
  );
});

test("Start again with a lower Keep free: one of the choices, the setting's own permission, for that run only (ADR 0044)", async () => {
  const seen: (number | undefined)[] = [];
  const make = (canChange: boolean) =>
    clusterActions({
      addNode: { running: () => null },
      removeNode: { running: () => null },
      shutdownAll: { running: () => null },
      clusterChanging: () => null,
      pve: { get: async () => (canChange ? { "/": { "Sys.Modify": 1 } } : { "/": {} }) },
      jobs: {
        startRun: async (_s: Session, _k: string, _sv: string, _c: boolean, _ch: unknown, _o: string, keep?: number) => {
          seen.push(keep);
          return "run:1";
        },
      },
    } as never);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  const go = (canChange: boolean, body: Record<string, unknown>) => Promise.resolve().then(() => make(canChange)["run-start"]?.("n1", who, body));
  await assert.rejects(go(true, { kind: "upgrade", confirm: "confirm", keepFreePct: 7 }), /isn't one of the choices/);
  await assert.rejects(go(true, { kind: "upgrade", confirm: "confirm", keepFreePct: "5; rm" }), /isn't one of the choices/);
  await assert.rejects(go(false, { kind: "upgrade", confirm: "confirm", keepFreePct: 5 }), /Sys.Modify/);
  await go(true, { kind: "upgrade", confirm: "confirm", keepFreePct: 5 });
  await go(false, { kind: "upgrade", confirm: "confirm" });
  assert.deepEqual(seen, [5, undefined], "without a value the run uses the saved setting, and needs no extra permission");
});

test("a malformed node for one node's upgrade is refused, never read as every node (review 0.3.2)", async () => {
  for (const only of [12, "x".repeat(65), "n1; reboot", ["n1"]]) {
    const { calls, done } = start({ kind: "upgrade", only, confirm: "confirm" });
    await assert.rejects(done, /isn't valid/, String(only));
    assert.deepEqual(calls, [], "no run started");
  }
});

test("a run doesn't start while a node's update channel is being switched (R5, both ways)", async () => {
  let release = () => {};
  let reads = 0;
  const actions = clusterActions({
    jobs: { currentRun: null, runState: { starting: false }, startRun: async () => "run:1" },
    addNode: { running: () => null },
    removeNode: { running: () => null },
    shutdownAll: { running: () => null },
    clusterChanging: () => null,
    nodeUpgrade: { running: () => null },
    upgradeSources: { busy: () => false },
    pve: {
      // The first read waits, so the switch is still going when the run is asked for; later reads answer at once.
      get: () => (reads++ === 0 ? new Promise((r) => (release = () => r({ files: [], digest: "x" }))) : Promise.resolve({ files: [], digest: "x" })),
      put: async () => null,
      post: async () => "UPID:n1:x",
    },
  } as never);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  const switching = Promise.resolve().then(() => actions["update-channel"]?.("n1", who, { channel: "free" }));
  await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(
    Promise.resolve().then(() => actions["run-start"]?.("n1", who, { kind: "update", confirm: "confirm" })),
    /switching a node's update channel/,
  );
  release();
  await switching.catch(() => null);
  assert.equal(await actions["run-start"]?.("n1", who, { kind: "update", confirm: "confirm" }), "run:1", "once it's done, the run starts");
});

test("root's password for a run reaches the run once, with the address it came from; a malformed one is refused (ADR 0045, R13)", async () => {
  const typed = start({ kind: "update", only: "n2", confirm: "n2", rootPassword: "pw" });
  await typed.done;
  assert.deepEqual(typed.roots, [{ password: "pw", address: "1.2.3.4" }]);
  const none = start({ kind: "update", only: "n2", confirm: "n2" });
  await none.done;
  assert.deepEqual(none.roots, [undefined]);
  await assert.rejects(start({ kind: "update", only: "n2", confirm: "n2", rootPassword: 5 }).done, /isn't valid/);
  await assert.rejects(start({ kind: "update", only: "n2", confirm: "n2", rootPassword: "x".repeat(513) }).done, /isn't valid/);
});

test("Keep this address is confirmed with the VM it names and carries no address from the page (#35, F M13, review 0.3.3 S L3)", async () => {
  const kept: unknown[][] = [];
  const action = clusterActions({ jobs: {}, keepOwnAddress: async (...a: unknown[]) => void kept.push(a) } as never)["keep-address"];
  assert.ok(action);
  const who = { username: "root@pam" } as unknown as Session;
  await assert.rejects(
    Promise.resolve().then(() => action("n1", who, {})),
    /wasn't confirmed/,
  );
  await assert.rejects(
    Promise.resolve().then(() => action("n1", who, { confirm: "keep" })),
    /wasn't confirmed/,
    "a fixed word no longer confirms it",
  );
  await action("n1", who, { confirm: "100", address: "6.6.6.6/8" });
  assert.deepEqual(kept, [[who, 100]], "only the sign-in and the confirmed VM are passed on");
});

test("a plain restart isn't sent while a run or move is going (review 0.3.3 G M4)", async () => {
  const sent: string[] = [];
  const action = clusterActions({ clusterChanging: () => null, jobs: { busy: () => "BossMox is moving guests." }, pve: { post: async (p: string) => void sent.push(p) } } as never)["restart-server"];
  assert.ok(action);
  await assert.rejects(
    Promise.resolve().then(() => action("n1", { username: "root@pam" } as unknown as Session, { confirm: "reboot" })),
    /moving guests/,
  );
  assert.deepEqual(sent, []);
});

test("restarts, single moves, upgrades, HA and the tie-breaker wait while Add, Remove or Shut down everything runs (review 0.3.4 S M2)", async () => {
  const sent: string[] = [];
  const pve = { post: async (p: string) => void sent.push(p), get: async () => [] };
  const actions = clusterActions({
    clusterChanging: () => "BossMox is removing bmx8-node4 from the cluster.",
    jobs: { busy: () => null },
    pve,
    ha: { protect: async () => sent.push("protect"), unprotect: async () => sent.push("unprotect"), recover: async () => sent.push("recover") },
    upgradeFixes: { pin: async () => sent.push("pin"), lvm: async () => sent.push("lvm") },
    upgradeSources: { busy: () => false, switchNode: async () => sent.push("sources"), undo: async () => sent.push("undo") },
    tieBreaker: { prepare: async () => sent.push("tiebreaker") },
  } as never);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  for (const [name, body] of [
    ["restart-server", { confirm: "reboot" }],
    ["move-guest", { guest: "101", type: "qemu", target: "n2", confirm: "101" }],
    ["ha-protect", { id: 101 }],
    ["ha-unprotect", { id: 101 }],
    ["ha-recover", { id: 101 }],
    ["upgrade-pin", { confirm: "n1" }],
    ["upgrade-fix-lvm", { confirm: "x" }],
    ["upgrade-sources", { confirm: "n1" }],
    ["upgrade-sources-undo", { confirm: "n1" }],
    ["tiebreaker-prepare", { address: "10.0.0.9", confirm: "10.0.0.9" }],
  ] as const)
    await assert.rejects(
      Promise.resolve().then(() => actions[name]?.("n1", who, body)),
      /removing bmx8-node4/,
      name,
    );
  assert.deepEqual(sent, [], "nothing was done");
});

test("Add, Remove and Shut down everything don't start under a channel switch (review 0.3.4 G H6)", async () => {
  let release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const started: string[] = [];
  const actions = clusterActions({
    jobs: { currentRun: null, runState: { starting: false } },
    clusterChanging: () => null,
    addNode: { running: () => null, join: async () => started.push("join") },
    removeNode: { running: () => null, start: async () => started.push("remove"), finish: async () => started.push("finish") },
    shutdownAll: { running: () => null, start: async () => started.push("shutdown"), finish: async () => started.push("sdfinish"), restore: async () => started.push("restore") },
    nodeUpgrade: { running: () => null },
    upgradeSources: { busy: () => false },
    pve: {
      get: async () => {
        await held;
        return [];
      },
      put: async () => null,
      post: async () => null,
    },
  } as never);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  const switching = Promise.resolve(actions["update-channel"]?.("n1", who, { channel: "free" })).catch(() => null);
  await new Promise((r) => setImmediate(r));
  for (const name of ["add-node-join", "remove-node-start", "remove-node-finish", "shutdown-start", "shutdown-finish", "shutdown-restore"])
    await assert.rejects(
      Promise.resolve().then(() => actions[name]?.("n1", who, {})),
      /switching a node's update channel/,
      name,
    );
  assert.deepEqual(started, []);
  release();
  await switching;
});

test("Turn HA back on: root@pam, confirmed, and not while a shutdown record waits for Start them again (review 0.3.4 F L12)", async () => {
  const sent: string[] = [];
  let record: unknown = null;
  let away: string[] = [];
  let busy: string | null = null;
  const actions = clusterActions({
    clusterChanging: () => null,
    jobs: { currentRun: null, runState: { starting: false }, busy: () => busy },
    addNode: { running: () => null },
    removeNode: { running: () => null },
    nodeUpgrade: { running: () => null },
    upgradeSources: { busy: () => false },
    shutdownAll: { job: () => record, running: () => null, away: async () => away },
    pve: { post: async (p: string) => void sent.push(p) },
    audit: () => {},
  } as never);
  const root = { username: "root@pam", ticket: "t" } as unknown as Session;
  const arm = (who: Session, body: Record<string, unknown>) => Promise.resolve().then(() => actions["ha-arm"]?.("n1", who, body));
  await assert.rejects(arm({ username: "admin@pve" } as unknown as Session, { confirm: "arm" }), /root@pam/);
  await assert.rejects(arm(root, {}), /wasn't confirmed/);
  record = { result: "off" };
  await assert.rejects(arm(root, { confirm: "arm" }), /Start them again/);
  assert.deepEqual(sent, []);
  // A node that isn't coming back: HA has to move its guests before it can be removed (review 0.3.4 round 2).
  away = ["n3"];
  await arm(root, { confirm: "arm" });
  assert.deepEqual(sent, ["/cluster/ha/status/arm-ha"]);
  sent.length = 0;
  away = [];
  record = null;
  busy = "BossMox is moving guests off n2.";
  await assert.rejects(arm(root, { confirm: "arm" }), /moving guests off n2/);
  busy = null;
  await arm(root, { confirm: "arm" });
  assert.deepEqual(sent, ["/cluster/ha/status/arm-ha"]);
});

// 0.3.5 review: pressed by hand onto a node HA still holds after its restart, each guest said "nowhere to go".
test("Move everything back onto a node HA still holds says so, and moves nothing", async () => {
  const pve = {
    get: async (p: string) => {
      if (p === "/cluster/ha/status/manager_status") return { manager_status: { node_status: { n1: "maintenance" }, node_request: { n1: {} } } };
      if (p === "/cluster/ha/resources") return [{ sid: "vm:101" }];
      throw new Error(`unexpected ${p}`);
    },
  };
  const actions = clusterActions({
    pve,
    seesAllGuests: async () => true,
    jobs: {
      moveRecord: { away: { n1: { by: "root@pam", at: 1, guests: [{ id: 101, name: "db", type: "qemu", to: "n2" }] } } },
      startMoveJob: async (_who: unknown, prepare: () => Promise<unknown>) => prepare(),
      batchFor: async () => 1,
      selfAway: async () => null,
    },
  } as never);
  const who = { username: "root@pam", ticket: "t" } as unknown as Session;
  await assert.rejects(
    Promise.resolve().then(() => actions["move-home"]?.("n1", who, { confirm: "n1" })),
    /HA still holds n1 in maintenance/,
  );
});
