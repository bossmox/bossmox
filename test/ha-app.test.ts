/* The High availability app and the guest's HA panel (ADR 0057): status, history, guest actions and rules. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "../src/auth.js";
import { createHa } from "../src/ha.js";
import { createHaRules, refusal, ruleForm } from "../src/ha-rules.js";
import { guestId, policyForm } from "../src/actions/cluster.js";
import { detailLines } from "../src/pve.js";
import { buildStatus, HA_MARK, haEvents, lrmState, readHistory, type RawTask } from "../src/ha-status.js";
import { type PveClient, PveError } from "../src/pve.js";

const root = { username: "root@pam", ticket: "T" } as Session;

test("a node's local HA service is read from its status line (lab, 2026-12-21)", () => {
  assert.equal(lrmState("bmx8-node1 (idle, watchdog standby, Mon Dec 21 16:02:03 2026)"), "idle");
  assert.equal(lrmState("bmx8-node1 (active, watchdog armed, Mon Dec 21 16:02:03 2026)"), "active");
  assert.equal(lrmState("bmx8-node2 (maintenance mode, watchdog armed, Mon Dec 21 2026)"), "maintenance");
  assert.equal(lrmState("bmx8-node2 (old timestamp - dead?, Tue Dec 15 22:17:23 2026)"), "dead");
  assert.equal(lrmState("bmx8-node4 (unable to read lrm status)"), "dead");
});

// /cluster/ha/status/current as the lab gave it on 2026-12-21 (tools_039/lab_ha_baseline.txt), trimmed.
const CURRENT = [
  { id: "quorum", node: "bmx8-node1", quorate: 1, status: "OK", type: "quorum" },
  { id: "master", node: "bmx8-node2", status: "bmx8-node2 (active, Mon Dec 21 16:02:03 2026)", type: "master" },
  { "armed-state": "armed", id: "fencing", node: "bmx8-node2", type: "fencing" },
  { id: "lrm:bmx8-node1", "maintenance-requested": 0, node: "bmx8-node1", status: "bmx8-node1 (active, watchdog armed, Mon Dec 21 16:02:03 2026)", type: "lrm" },
  { id: "lrm:bmx8-node2", "maintenance-requested": 1, node: "bmx8-node2", status: "bmx8-node2 (maintenance mode, Mon Dec 21 16:02:06 2026)", type: "lrm" },
  { "auto-rebalance": 1, comment: "BossMox lab", failback: 1, max_relocate: 1, max_restart: 2, node: "bmx8-node1", request_state: "started", sid: "vm:100", state: "started", type: "service" },
  { "auto-rebalance": 1, failback: 1, max_relocate: 1, max_restart: 1, node: "bmx8-node2", request_state: "ignored", sid: "vm:102", state: "ignored", type: "service" },
];
const VMS = [
  { vmid: 100, name: "bossmox", node: "bmx8-node1", status: "running", hastate: "started", type: "qemu" },
  { vmid: 102, name: "db", node: "bmx8-node2", status: "stopped", hastate: "ignored", type: "qemu" },
];
const RULES = [{ rule: "bmxtest-self", type: "node-affinity", resources: "vm:100", nodes: "bmx8-node1:2,bmx8-node2:1", affinity: "positive" }];

test("status: quorum, manager, each node's HA service, and each guest with what HA keeps it doing and its rules", () => {
  const s = buildStatus(CURRENT, VMS, RULES, null, { ha: "shutdown_policy=migrate" });
  assert.equal(s.quorum, true);
  assert.deepEqual(s.manager, { node: "bmx8-node2", alive: true });
  assert.equal(s.fencing, "armed");
  assert.deepEqual(s.nodes, [
    { name: "bmx8-node1", state: "active", maintenance: false },
    { name: "bmx8-node2", state: "maintenance", maintenance: true },
  ]);
  assert.equal(s.policy, "migrate");
  const [web, db] = [s.guests.find((g) => g.id === 100), s.guests.find((g) => g.id === 102)];
  assert.deepEqual(
    { r: web?.request, run: web?.running, mr: web?.maxRestart, fb: web?.failback, ar: web?.autoRebalance, rules: web?.rules, c: web?.comment },
    { r: "started", run: true, mr: 2, fb: true, ar: true, rules: ["bmxtest-self"], c: "BossMox lab" },
  );
  assert.equal(db?.request, "ignored");
  assert.deepEqual(s.rules?.[0]?.nodes, [
    { name: "bmx8-node1", priority: 2 },
    { name: "bmx8-node2", priority: 1 },
  ]);
  assert.equal(buildStatus(CURRENT, VMS, RULES, null, {}).policy, "conditional", "Proxmox's default when none is set");
  const dead = buildStatus([{ type: "master", node: "n2", status: "n2 (old timestamp - dead?, Tue Dec 15 2026)" }], [], null, [], {});
  assert.equal(dead.manager?.alive, false);
  assert.equal(dead.rules, null, "Proxmox 8: no rules");
});

test("status on Proxmox 8: settings it hasn't are null, and a guest's group stands in for its rules", () => {
  const s = buildStatus(
    [{ type: "service", sid: "ct:103", node: "n1", request_state: "started", state: "started", group: "pair" }],
    [{ vmid: 103, name: "cache", node: "n1", status: "running", type: "lxc" }],
    null,
    [{ group: "pair", nodes: "n1:1,n2", restricted: 1 }],
    {},
  );
  assert.deepEqual([s.guests[0]?.type, s.guests[0]?.failback, s.guests[0]?.autoRebalance, s.guests[0]?.rules], ["lxc", null, null, ["pair"]]);
  assert.deepEqual(s.groups?.[0], {
    group: "pair",
    nodes: [
      { name: "n1", priority: 1 },
      { name: "n2", priority: 0 },
    ],
    restricted: true,
    nofailback: false,
    comment: "",
  });
});

const t = (starttime: number, node: string, type: string, id: string, user: string, status = "OK"): RawTask => ({
  upid: `UPID:${node}:0:0:${starttime.toString(16)}:${type}:${id}:${user}:`,
  node,
  type,
  id,
  user,
  starttime,
  endtime: starttime + 4,
  status,
});
const GUESTS = new Map([
  [100, "bossmox"],
  [102, "db"],
]);

test("history: Rocky's case, powered off inside and started again by HA with nobody asking, is a restart (lab 2026-12-21)", () => {
  // tools_039/lab_inguest_shutdown.txt: it had been started through HA; the in-guest poweroff leaves no task, then HA's qmstart.
  const ev = haEvents(
    [t(1797868900, "bmx8-node1", "hastart", "100", "rocky@pve"), t(1797868913, "bmx8-node1", "qmstart", "100", "root@pam"), t(1797869409, "bmx8-node1", "qmstart", "100", "root@pam")],
    GUESTS,
  );
  assert.deepEqual(
    ev.map((e) => [e.kind, e.name, e.node]),
    [
      ["restarted", "bossmox", "bmx8-node1"],
      ["asked-start", "bossmox", "bmx8-node1"],
    ],
  );
  // With nothing known before it (just protected, or it has run longer than the tasks read), it's said neutrally.
  assert.deepEqual(
    haEvents([t(1797869409, "bmx8-node1", "qmstart", "100", "root@pam")], GUESTS).map((e) => e.kind),
    ["unasked-start"],
  );
});

test("history: root@pam's own start of a paused guest is not HA's; it still counts as the guest's last start (review 0.3.9 A)", () => {
  // Lab 2026-12-21: HA's tasks have HA_MARK in their log, root's own `pct start` of a paused guest hasn't; readHistory reads it.
  const hand = t(1000, "n1", "qmstart", "100", "root@pam");
  const ev = haEvents([hand, t(2000, "n1", "qmstart", "100", "root@pam")], GUESTS, new Set([hand.upid]));
  assert.deepEqual(
    ev.map((e) => [e.at, e.kind, e.who]),
    [
      [2000, "unasked-start", ""],
      [1000, "hand-start", "root@pam"],
    ],
    "the hand start is root's own; HA didn't have it running then, so HA's next start isn't called a restart",
  );
  // Round 2: a person started it, it was shut down inside (no task), then protected while off: HA's start isn't "again".
  assert.deepEqual(
    haEvents([t(10, "n1", "qmstart", "100", "rocky@pve"), t(5000, "n1", "qmstart", "100", "root@pam")], GUESTS).map((e) => e.kind),
    ["unasked-start", "hand-start"],
  );
});

test("history: a start, stop or move someone asked for is theirs, not HA's (lab 2026-12-21, hastart 13 s before qmstart)", () => {
  // tools_039/lab_api_vs_ignored.txt
  const ev = haEvents(
    [
      t(1797869671, "bmx8-node1", "hastop", "100", "rocky@pve"),
      t(1797869679, "bmx8-node1", "qmshutdown", "100", "root@pam"),
      t(1797869726, "bmx8-node1", "hastart", "100", "rocky@pve"),
      t(1797869739, "bmx8-node1", "qmstart", "100", "root@pam"),
      t(1797870000, "bmx8-node1", "hamigrate", "100", "rocky@pve"),
      t(1797870002, "bmx8-node1", "qmigrate", "100", "root@pam"),
    ],
    GUESTS,
  );
  assert.deepEqual(
    ev.map((e) => [e.kind, e.who]),
    [
      ["asked-move", "rocky@pve"],
      ["asked-start", "rocky@pve"],
      ["asked-stop", "rocky@pve"],
    ],
    "newest first, and HA's own tasks for those requests aren't listed again",
  );
  // An asked relocate: its shutdown, move and start are all the request's (review 0.3.9 F).
  const relocate = haEvents(
    [t(100, "n1", "harelocate", "102", "rocky@pve"), t(104, "n1", "qmshutdown", "102", "root@pam"), t(170, "n1", "qmigrate", "102", "root@pam"), t(180, "n2", "qmstart", "102", "root@pam")],
    GUESTS,
  );
  assert.deepEqual(
    relocate.map((e) => e.kind),
    ["asked-move"],
  );
  // The request on a node whose clock is ahead sorts after its own work: still asked (review 0.3.9 E).
  assert.deepEqual(
    haEvents([t(990, "n1", "qmstart", "100", "root@pam"), t(1000, "n2", "hastart", "100", "rocky@pve"), t(995, "n1", "qmstop", "100", "root@pam")], GUESTS).map((e) => e.kind),
    ["asked-start", "stopped"],
  );
  // An asked start that failed is listed; a start with warnings isn't a failure.
  const failed = haEvents([t(100, "n1", "hastart", "100", "rocky@pve"), t(110, "n1", "qmstart", "100", "root@pam", `start failed: ${"x".repeat(400)}`)], GUESTS);
  assert.deepEqual(
    failed.map((e) => [e.kind, e.problem.length]),
    [
      ["start-failed", 200],
      ["asked-start", 0],
    ],
  );
  assert.deepEqual(
    haEvents([t(1, "n1", "qmstart", "100", "root@pam"), t(500, "n1", "qmstart", "100", "root@pam", "WARNINGS: 1")], GUESTS).map((e) => e.kind),
    ["restarted", "unasked-start"],
  );
});

test("history: a start long after the request, a move nobody asked for, a failed start, and a start on another node", () => {
  const ev = haEvents(
    [
      t(1000, "n1", "qmstart", "100", "root@pam"),
      t(2000, "n1", "hastart", "102", "rocky@pve"),
      t(2000 + 121, "n1", "qmstart", "102", "root@pam"),
      t(3000, "n1", "qmigrate", "102", "root@pam"),
      t(4000, "n2", "qmstart", "100", "root@pam"),
      t(5000, "n2", "qmstart", "100", "root@pam", "start failed: no space"),
      t(6000, "n2", "qmstart", "999", "root@pam"),
      t(7000, "n2", "qmstart", "100", "rocky@pve"),
    ],
    GUESTS,
  );
  assert.deepEqual(
    ev.map((e) => [e.at, e.kind, e.from, e.to, e.problem]),
    [
      [7000, "hand-start", "", "", ""],
      [5000, "start-failed", "", "", "start failed: no space"],
      [4000, "recovered", "n1", "", ""],
      [3000, "moved", "", "", ""],
      [2121, "unasked-start", "", "", ""],
      [2000, "asked-start", "", "", ""],
      [1000, "unasked-start", "", "", ""],
    ],
    "a guest not in HA (999) is left out; a person's own start is theirs",
  );
  // Lab 2026-12-21: lab_down set HA to stopped (qmshutdown by HA, no request), lab_up set it to started: not a restart.
  const setting = haEvents([t(100, "n1", "qmshutdown", "100", "root@pam"), t(500, "n1", "qmstart", "100", "root@pam"), t(900, "n1", "qmstart", "100", "root@pam")], GUESTS);
  assert.deepEqual(
    setting.map((e) => e.kind),
    ["restarted", "started", "stopped"],
    "after a stop through HA, its setting turned on; after that, a start again with nobody asking is a restart",
  );
  const asked = haEvents([t(100, "n1", "hastop", "100", "rocky@pve"), t(104, "n1", "qmshutdown", "100", "root@pam"), t(500, "n1", "qmstart", "100", "root@pam")], GUESTS);
  assert.equal(asked[0]?.kind, "started");
  // A person's own move (HA paused) clears the node it was on: HA's next start isn't a recovery (review 0.3.9 F).
  const own = haEvents([t(10, "n1", "qmstart", "100", "root@pam"), t(100, "n1", "qmigrate", "100", "rocky@pve"), t(3000, "n2", "qmstart", "100", "root@pam")], GUESTS);
  assert.deepEqual(
    own.map((e) => e.kind),
    ["restarted", "unasked-start"],
  );
  // Round 2: a live move that failed leaves it where it was: a later restart there isn't a recovery from the other node.
  const failedMove = haEvents(
    [
      t(10, "n1", "qmstart", "100", "root@pam"),
      t(100, "n1", "qmigrate", "100", "root@pam", "migration aborted"),
      t(105, "n2", "qmstart", "100", "root@pam"),
      t(5000, "n1", "qmstart", "100", "root@pam"),
    ],
    GUESTS,
  );
  assert.deepEqual(
    failedMove.map((e) => [e.kind, e.problem]),
    [
      ["restarted", ""],
      ["moved", "migration aborted"],
      ["unasked-start", ""],
    ],
    "the failed move is listed with its problem; HA's restart on n1 afterwards is a restart",
  );
  // Round 2: an asked relocate whose shutdown took over two minutes (Windows) is still the request's.
  assert.deepEqual(
    haEvents(
      [
        t(100, "n1", "harelocate", "100", "rocky@pve"),
        { ...t(104, "n1", "qmshutdown", "100", "root@pam"), endtime: 400 },
        t(410, "n1", "qmigrate", "100", "root@pam"),
        t(420, "n2", "qmstart", "100", "root@pam"),
      ],
      GUESTS,
    ).map((e) => e.kind),
    ["asked-move"],
  );
  // Round 2: a person's own stop (paused) is theirs, and it settles what came before.
  assert.deepEqual(
    haEvents([t(10, "n1", "qmstop", "100", "rocky@pve")], GUESTS).map((e) => [e.kind, e.who]),
    [["hand-stop", "rocky@pve"]],
  );
});

test("history: an HA move's own shutdown and start are part of it (lab 2026-12-21, review 0.3.9 C-E)", () => {
  // tools_039/ha039_tasks.txt: a container moved by HA (Move, then a rule) is three tasks by HA with no request task.
  const ct = (at: number, node: string, type: string, status = "OK") => t(at, node, type, "100", "root@pam", status);
  const moved = haEvents([ct(1797872669, "n1", "vzstart"), ct(1797872749, "n1", "vzshutdown"), ct(1797872754, "n1", "vzmigrate"), ct(1797872771, "n2", "vzstart")], GUESTS);
  assert.deepEqual(
    moved.map((e) => [e.kind, e.node, e.to]),
    [
      ["moved", "n1", "n2"],
      ["unasked-start", "n1", ""],
    ],
    "the event keeps the move task's own node (its Log reads it there) and names where it went",
  );
  // A VM moved live: its start on the new node lands during the move (qmigrate 902, qmstart 910 on the other node).
  const live = haEvents([ct(1797872902, "n2", "qmigrate"), ct(1797872910, "n3", "qmstart")], GUESTS);
  assert.deepEqual(
    live.map((e) => [e.kind, e.node, e.to]),
    [["moved", "n2", "n3"]],
  );
  // A restart well after a move, on the node it moved to, is still a restart: the move only takes its own tasks.
  // A live move keeps who had it running: HA's start before it makes the later one "again" (round 2 L5).
  const later = haEvents([ct(1, "n1", "qmstart"), ct(10, "n1", "qmigrate"), ct(20, "n2", "qmstart"), ct(5000, "n2", "qmstart")], GUESTS);
  assert.deepEqual(
    later.map((e) => e.kind),
    ["restarted", "moved", "unasked-start"],
  );
  // A person's start, then HA's live move: HA's next start isn't "again" (the move didn't start it).
  assert.deepEqual(
    haEvents([t(1, "n1", "qmstart", "100", "rocky@pve"), ct(10, "n1", "qmigrate"), ct(20, "n2", "qmstart"), ct(5000, "n2", "qmstart")], GUESTS).map((e) => e.kind),
    ["unasked-start", "moved", "hand-start"],
  );
  // A slow shutdown (Windows) that ends just before the move is still the move's; the new node's clock 5 s behind.
  const slow = { ...ct(100, "n1", "qmshutdown"), endtime: 400 };
  assert.deepEqual(
    haEvents([ct(10, "n1", "qmstart"), slow, ct(410, "n1", "qmigrate"), { ...ct(405, "n2", "qmstart"), endtime: 420 }], GUESTS).map((e) => [e.kind, e.to]),
    [
      ["moved", "n2"],
      ["unasked-start", ""],
    ],
  );
  // A start that failed on the new node isn't swallowed by the move.
  assert.deepEqual(
    haEvents([ct(10, "n1", "qmigrate"), ct(20, "n2", "qmstart", "start failed: no memory")], GUESTS).map((e) => e.kind),
    ["start-failed", "moved"],
  );
});

function fake(opts: { state?: string; status?: string; live?: string; pve8?: boolean; offline?: string; refuse?: number; getFails?: Error } = {}) {
  const calls: string[] = [];
  const pve = {
    get: async (path: string) => {
      if (path === "/nodes/n1/qemu/101/status/current") return { status: opts.live ?? opts.status ?? "running" };
      if (opts.getFails && path === "/nodes/n1/qemu/102/config") throw opts.getFails;
      if (path === "/cluster/resources?type=vm")
        return [
          { type: "qemu", vmid: 101, name: "web", node: "n1", status: opts.status ?? "running", ...(opts.state === "" ? {} : { hastate: opts.state ?? "started" }) },
          { type: "qemu", vmid: 102, name: "db", node: "n1", status: "running" },
        ];
      if (path === "/cluster/ha/resources/vm%3A101") return { sid: "vm:101", state: opts.state ?? "started", comment: "old" };
      if (path === "/cluster/ha/status/current")
        return [
          { type: "service", sid: "vm:101", ...(opts.pve8 ? {} : { failback: 1, "auto-rebalance": 1 }) },
          { type: "service", sid: "vm:102" },
        ];
      if (path === "/cluster/resources?type=node") return ["n1", "n2"].map((n) => ({ node: n, status: opts.offline === n ? "offline" : "online" }));
      if (path === "/nodes/n1/qemu/101/config") return { scsi0: "ISCSI_SHARE:vm-101-disk-0" };
      if (path === "/nodes/n1/qemu/102/config") return { scsi0: "local-lvm:vm-102-disk-0" };
      if (path === "/cluster/resources?type=storage") return [{ storage: "ISCSI_SHARE", node: "n1", shared: 1 }];
      if (path === "/cluster/config/nodes") return [{}, {}, {}];
      if (path === "/cluster/config/qdevice") return {};
      if (path === "/cluster/ha/resources") return [{ sid: "vm:5" }];
      throw new Error(`unexpected ${path}`);
    },
    post: async (path: string, _w: unknown, form: Record<string, string>) => {
      calls.push(`POST ${path} ${JSON.stringify(form)}`);
      if (opts.refuse) throw new PveError(opts.refuse, "refused");
      return null;
    },
    put: async (path: string, _w: unknown, form: Record<string, string>) => {
      calls.push(`PUT ${path} ${JSON.stringify(form)}`);
      return null;
    },
    delete: async () => null,
  } as unknown as PveClient;
  const ha = createHa({ pve, cantMove: async () => null, heartbeat: async () => null, netCheck: async () => null, audit: () => {}, wait: async () => {} });
  return { ha, calls };
}

test("Pause HA sets ignored; Resume sets started for a running guest and stopped for one that's off, never starting it (ADR 0057)", async () => {
  let f = fake();
  await f.ha.pause(root, 101, true);
  assert.deepEqual(f.calls, ['PUT /cluster/ha/resources/vm%3A101 {"state":"ignored"}']);
  f = fake({ state: "ignored", status: "stopped" });
  await f.ha.pause(root, 101, false);
  assert.deepEqual(f.calls, ['PUT /cluster/ha/resources/vm%3A101 {"state":"stopped"}']);
  f = fake({ state: "ignored", status: "running" });
  await f.ha.pause(root, 101, false);
  assert.deepEqual(f.calls, ['PUT /cluster/ha/resources/vm%3A101 {"state":"started"}']);
  // Review 0.3.9 H: the cluster's list still says running seconds after a shutdown inside; the guest's own status decides.
  f = fake({ state: "ignored", status: "running", live: "stopped" });
  await f.ha.pause(root, 101, false);
  assert.deepEqual(f.calls, ['PUT /cluster/ha/resources/vm%3A101 {"state":"stopped"}']);
  // A VM paused in memory is on: HA keeps it on, not shuts it down.
  f = fake({ state: "ignored", status: "paused", live: "paused" });
  await f.ha.pause(root, 101, false);
  assert.deepEqual(f.calls, ['PUT /cluster/ha/resources/vm%3A101 {"state":"started"}']);
  for (const [state, on, why] of [
    ["ignored", true, /already paused/],
    ["started", false, /isn't paused/],
  ] as const) {
    f = fake({ state });
    await assert.rejects(f.ha.pause(root, 101, on), why);
    assert.deepEqual(f.calls, []);
  }
  f = fake({ state: "" });
  await assert.rejects(f.ha.pause(root, 101, true), /isn't protected by HA/);
});

test("HA settings: limits checked, a cleared note removed, and failback asked only of a Proxmox that has it", async () => {
  let f = fake();
  await f.ha.settings(root, 101, { maxRestart: 3, maxRelocate: 0, comment: "", failback: false, autoRebalance: true });
  assert.deepEqual(f.calls, ['PUT /cluster/ha/resources/vm%3A101 {"max_restart":"3","max_relocate":"0","failback":"0","auto-rebalance":"1","delete":"comment"}']);
  for (const values of [{ maxRestart: -1 }, { maxRestart: 1.5 }, { maxRelocate: 101 }, { comment: "a\nb" }, { failback: "yes" }, {}]) {
    f = fake();
    await assert.rejects(f.ha.settings(root, 101, values), (e: { status: number }) => e.status === 400, JSON.stringify(values));
    assert.deepEqual(f.calls, []);
  }
  f = fake({ pve8: true });
  await assert.rejects(f.ha.settings(root, 101, { failback: true }), /doesn't have that setting/);
});

test("Move through HA: migrate or relocate to an online node other than its own", async () => {
  let f = fake();
  await f.ha.move(root, 101, "n2", "relocate");
  assert.deepEqual(f.calls, ['POST /cluster/ha/resources/vm%3A101/relocate {"node":"n2"}']);
  for (const [node, why] of [
    ["n1", /already on n1/],
    ["n9", /cluster's nodes/],
  ] as const) {
    f = fake();
    await assert.rejects(f.ha.move(root, 101, node, "migrate"), why);
    assert.deepEqual(f.calls, []);
  }
  f = fake({ offline: "n2" });
  await assert.rejects(f.ha.move(root, 101, "n2", "migrate"), /offline/);
});

test("Protect several: each checked on its own; one refused doesn't stop the others", async () => {
  const f = fake({ state: "" });
  const r = await f.ha.protectMany(root, [101, 102]);
  assert.deepEqual(r.done, ["web"]);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0]?.why ?? "", /local-lvm/);
  assert.deepEqual(f.calls, ['POST /cluster/ha/resources {"sid":"vm:101","state":"started"}']);
});

test("Protect several: a sign-in that ran out ends it; other errors are plain words, never an address (review 0.3.9 I)", async () => {
  await assert.rejects(fake({ state: "", getFails: new PveError(401, "Proxmox answered 401") }).ha.protectMany(root, [101, 102]), (e: unknown) => e instanceof PveError && e.status === 401);
  const forbidden = await fake({ state: "", getFails: new PveError(403, "Proxmox answered 403 for /nodes/n1/qemu/102/config") }).ha.protectMany(root, [102]);
  assert.deepEqual(forbidden.refused, [{ name: "Guest 102", why: "Your Proxmox account doesn't have permission to do that." }]);
  const down = await fake({ state: "", getFails: new Error("connect ECONNREFUSED 10.0.30.245:8006") }).ha.protectMany(root, [102]);
  assert.deepEqual(down.refused, [{ name: "Guest 102", why: "BossMox couldn't reach Proxmox to check it." }]);
});

test("Limits and guest numbers: only real numbers, and a note that isn't text is refused, not erased (review 0.3.9 Q)", async () => {
  for (const bad of [null, true, [5], "", "0x5"]) {
    const f = fake();
    await assert.rejects(f.ha.settings(root, 101, { maxRestart: bad }), /whole number/);
    assert.deepEqual(f.calls, []);
  }
  const f = fake();
  await assert.rejects(f.ha.settings(root, 101, { comment: ["x"] }), /isn't valid/);
  assert.deepEqual(f.calls, []);
  await f.ha.settings(root, 101, { maxRestart: "2" });
  assert.deepEqual(f.calls, ['PUT /cluster/ha/resources/vm%3A101 {"max_restart":"2"}']);
  for (const bad of [true, null, [101], "0x65", "1e2", 1.5, 0]) assert.throws(() => guestId(bad), /isn't valid/);
  assert.equal(guestId(101), 101);
  assert.equal(guestId("101"), 101);
});

test("Shutdown policy: the other ha= settings kept; Proxmox's default written by leaving it out (review 0.3.9 T)", () => {
  assert.deepEqual(policyForm({}, "migrate"), { ha: "shutdown_policy=migrate" });
  assert.deepEqual(policyForm({ shutdown_policy: "migrate" }, "conditional"), { delete: "ha" });
  assert.deepEqual(policyForm({ shutdown_policy: "freeze", "max-workers": "4" }, "conditional"), { ha: "max-workers=4" });
  assert.deepEqual(policyForm({ "max-workers": "4", shutdown_policy: "freeze" }, "failover"), { ha: "max-workers=4,shutdown_policy=failover" });
  assert.equal(buildStatus([], [], [], null, null).policy, null, "options that couldn't be read show no choice as current");
});

test("Rules: add refuses a duplicate, change a missing one or a type change, sends the digest; delete needs the name (review 0.3.9 W)", async () => {
  const calls: string[] = [];
  const rules = [{ rule: "keep", type: "node-affinity", resources: "vm:101", nodes: "n1", comment: "old", digest: "a".repeat(40) }];
  const pve = {
    get: async (path: string) => {
      if (path === "/cluster/config/nodes") return [{ name: "n1" }, { name: "n2" }];
      if (path === "/cluster/ha/resources") return [{ sid: "vm:101" }, { sid: "vm:102" }, {}];
      if (path === "/cluster/ha/rules") return rules;
      throw new Error(`unexpected ${path}`);
    },
    post: async (path: string, _w: unknown, form: Record<string, string>) => calls.push(`POST ${path} ${JSON.stringify(form)}`),
    put: async (path: string, _w: unknown, form: Record<string, string>) => calls.push(`PUT ${path} ${JSON.stringify(form)}`),
    delete: async (path: string) => calls.push(`DELETE ${path}`),
  } as unknown as PveClient;
  const r = createHaRules({ pve, audit: () => {} });
  const node = { type: "node-affinity", affinity: "positive", resources: ["vm:101"], nodes: [{ name: "n2", priority: 1 }] };
  await assert.rejects(r.save(root, { ...node, rule: "keep" }, true), /already a rule/);
  await assert.rejects(r.save(root, { ...node, rule: "gone" }, false), /no rule called gone/);
  await assert.rejects(r.save(root, { ...node, type: "resource-affinity", resources: ["vm:101", "vm:102"], rule: "keep" }, false), /can't be changed/);
  await assert.rejects(r.save(root, { ...node, rule: "keep", resources: [["vm:101"]] }, false), /Pick the guests/);
  await assert.rejects(r.save(root, { ...node, rule: "keep", nodes: [{ name: "n2", priority: "1" }] }, false), /priority/);
  await r.save(root, { ...node, rule: "keep", comment: "", digest: "a".repeat(40) }, false);
  assert.deepEqual(calls, [
    'PUT /cluster/ha/rules/keep {"type":"node-affinity","resources":"vm:101","affinity":"positive","disable":"0","nodes":"n2:1","strict":"0","delete":"comment","digest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',
  ]);
  calls.length = 0;
  await assert.rejects(r.remove(root, "keep", "kep"), /wasn't confirmed/);
  await assert.rejects(r.remove(root, "gone", "gone"), /no rule called/);
  await r.remove(root, "keep", "keep");
  assert.deepEqual(calls, ["DELETE /cluster/ha/rules/keep"]);
  // A sign-in or permission answer isn't turned into "won't keep that rule".
  const signedOut = new PveError(401, "x", "no ticket", ["more"]);
  assert.equal(refusal(signedOut), signedOut);
});

test("readHistory: root@pam's own tasks found by their log, a month read before for one guest, full and offline nodes named (review 0.3.9 A, B)", async () => {
  const now = 1797900000;
  const task = (at: number, node: string, type: string, user = "root@pam") => ({
    upid: `UPID:${node}:0:0:${at.toString(16)}:${type}:101:${user}:`,
    type,
    id: "101",
    user,
    starttime: at,
    endtime: at + 4,
    status: "OK",
  });
  // Started through HA ten days ago, so it's known to have been running; root's own start 50 min ago (paused) and HA's restart 10 min ago.
  const old = task(now - 10 * 86400, "n1", "qmstart");
  const hand = task(now - 3000, "n1", "qmstart");
  const haRestart = task(now - 600, "n1", "qmstart");
  const logs: string[] = [];
  const pve = {
    get: async (path: string) => {
      if (path === "/cluster/resources?type=node")
        return [
          { node: "n1", status: "online" },
          { node: "n2", status: "online" },
          { node: "n3", status: "offline" },
        ];
      if (path === "/cluster/resources?type=vm") return [{ type: "qemu", vmid: 101, name: "web", node: "n1", status: "running" }];
      if (path === "/cluster/ha/status/current") return [{ type: "service", sid: "vm:101", node: "n1", request_state: "started", state: "started" }];
      if (path === "/cluster/options") return {};
      if (path === "/cluster/ha/rules") return [];
      if (path.startsWith("/nodes/n1/tasks?")) {
        assert.match(path, new RegExp(`since=${now - 86400 - 30 * 86400}&`), "one guest: a month before the window");
        assert.match(path, /vmid=101/);
        return [old, hand, haRestart].map(({ ...t }) => {
          delete (t as { node?: string }).node;
          return t;
        });
      }
      if (path.startsWith("/nodes/n2/tasks?"))
        return Array.from({ length: 1000 }, (_, i) => ({ upid: `UPID:n2:0:0:1:vncproxy:${i}:rocky@pve:`, type: "vncproxy", id: String(i), user: "rocky@pve", starttime: now - 100 }));
      if (path.endsWith("/log?limit=5")) logs.push(decodeURIComponent(path.split("/")[4] ?? ""));
      if (path === `/nodes/n1/tasks/${encodeURIComponent(hand.upid)}/log?limit=5`) return [{ n: 1, t: "TASK OK" }];
      if (path.startsWith("/nodes/n1/tasks/") && path.endsWith("/log?limit=5"))
        return [
          { n: 1, t: HA_MARK },
          { n: 2, t: "TASK OK" },
        ];
      throw new Error(`unexpected ${path}`);
    },
  } as unknown as PveClient;
  const h = await readHistory(pve, "t", now - 86400, 101);
  assert.deepEqual(
    h.events.map((e) => [e.at, e.kind, e.node]),
    [[now - 600, "unasked-start", "n1"]],
    "the hand start is root's own (its log has no mark), so HA's start isn't 'again'; with n3 offline and n2 cut it isn't listed",
  );
  assert.deepEqual(logs.sort(), [old.upid, hand.upid, haRestart.upid].sort(), "the window's root@pam starts and the last one before it");
  assert.deepEqual(h.unreachable, ["n3"]);
  assert.deepEqual(h.cut, ["n2"]);
});

/** One guest's history from one node's tasks, with the logs that carry HA's mark. */
async function oneGuest(now: number, tasks: { upid: string }[], marked: Set<string>, logs: string[] = []) {
  const pve = {
    get: async (path: string) => {
      if (path === "/cluster/resources?type=node") return [{ node: "n1", status: "online" }];
      if (path === "/cluster/resources?type=vm") return [{ type: "qemu", vmid: 101, name: "web", node: "n1", status: "running" }];
      if (path === "/cluster/ha/status/current") return [{ type: "service", sid: "vm:101", node: "n1", request_state: "started", state: "started" }];
      if (path === "/cluster/options") return {};
      if (path === "/cluster/ha/rules") return [];
      if (path.startsWith("/nodes/n1/tasks?")) return tasks;
      if (path.endsWith("/log?limit=5")) {
        const upid = decodeURIComponent(path.split("/")[4] ?? "");
        logs.push(upid);
        return marked.has(upid) ? [{ n: 1, t: HA_MARK }] : upid.includes(":empty") ? [] : [{ n: 1, t: "TASK OK" }];
      }
      throw new Error(`unexpected ${path}`);
    },
  } as unknown as PveClient;
  return (await readHistory(pve, "t", now - 86400, 101)).events.map((e) => [e.kind, e.who]);
}

test("readHistory (round 2): the last start before the window is read, moves are read, and an empty log stays HA's", async () => {
  const now = 1797900000;
  const task = (at: number, type: string, tag = "") => ({
    upid: `UPID:n1:0:0:${at.toString(16)}:${type}:101:root@pam:${tag}`,
    type,
    id: "101",
    user: "root@pam",
    starttime: at,
    endtime: at + 4,
    status: "OK",
    node: "n1",
  });
  // root@pam started it by hand two days ago (before the window), it was shut down inside and protected while off: HA's start isn't "again".
  const byRoot = task(now - 2 * 86400, "qmstart");
  const ha = task(now - 600, "qmstart");
  const logs: string[] = [];
  assert.deepEqual(await oneGuest(now, [byRoot, ha], new Set([ha.upid]), logs), [["unasked-start", ""]]);
  assert.ok(logs.includes(byRoot.upid), "the start before the window had its log read");
  // HA started it two days ago: then it is "again".
  assert.deepEqual(await oneGuest(now, [byRoot, ha], new Set([byRoot.upid, ha.upid])), [["restarted", ""]]);
  // root@pam's own move (no mark) isn't HA's, and it doesn't make the next start "again".
  const move = task(now - 3000, "qmigrate");
  assert.deepEqual(await oneGuest(now, [byRoot, move, ha], new Set([ha.upid])), [["unasked-start", ""]], "root's own live move isn't listed as HA's");
  // A log that comes back empty says nothing: the task stays HA's.
  const empty = task(now - 600, "qmstart", "empty");
  assert.deepEqual(await oneGuest(now, [{ ...byRoot }, empty], new Set([byRoot.upid])), [["restarted", ""]]);
});

test("history (round 2): failed asked moves and stops are listed, a failed move's clean-up stop isn't a shutdown, no hand start with a node missing", () => {
  assert.deepEqual(
    haEvents([t(100, "n1", "hamigrate", "100", "rocky@pve"), t(102, "n1", "qmigrate", "100", "root@pam", "migration aborted")], GUESTS).map((e) => [e.kind, e.problem]),
    [
      ["moved", "migration aborted"],
      ["asked-move", ""],
    ],
  );
  assert.deepEqual(
    haEvents([t(100, "n1", "hastop", "100", "rocky@pve"), t(102, "n1", "qmshutdown", "100", "root@pam", "got timeout")], GUESTS).map((e) => [e.kind, e.problem]),
    [
      ["stopped", "got timeout"],
      ["asked-stop", ""],
    ],
  );
  // A failed live move stops its half-started copy on n2 (root@pam, unverified on 9.3.1): not a person's shutdown, and HA's later restart is "again".
  assert.deepEqual(
    haEvents(
      [
        t(10, "n1", "qmstart", "100", "root@pam"),
        t(100, "n1", "qmigrate", "100", "root@pam", "migration aborted"),
        t(110, "n2", "qmstop", "100", "root@pam"),
        t(5000, "n1", "qmstart", "100", "root@pam"),
      ],
      GUESTS,
      new Set(),
    ).map((e) => e.kind),
    ["restarted", "moved", "unasked-start"],
  );
  // With a node's list missing, root@pam's unmarked start isn't listed as a person's (it may be a live move's).
  const hand = t(10, "n2", "qmstart", "100", "root@pam");
  assert.deepEqual(haEvents([hand], GUESTS, new Set([hand.upid]), true), []);
  assert.deepEqual(
    haEvents([hand], GUESTS, new Set([hand.upid])).map((e) => e.kind),
    ["hand-start"],
  );
});

const members = new Set(["n1", "n2", "n3"]);
const inHa = new Set(["vm:100", "vm:101", "ct:103"]);
const rule = (over: Record<string, unknown> = {}) => ({
  rule: "keep-db",
  type: "node-affinity",
  resources: ["vm:100"],
  nodes: [
    { name: "n1", priority: 2 },
    { name: "n2", priority: 0 },
  ],
  strict: true,
  affinity: "positive",
  comment: "",
  disabled: false,
  ...over,
});

test("rules: the form Proxmox gets, with the name only when adding", () => {
  assert.deepEqual(ruleForm(rule(), members, inHa, true), { type: "node-affinity", resources: "vm:100", affinity: "positive", disable: "0", rule: "keep-db", nodes: "n1:2,n2", strict: "1" });
  assert.deepEqual(ruleForm(rule({ type: "resource-affinity", resources: ["vm:100", "ct:103"], affinity: "negative", comment: "apart", disabled: true }), members, inHa, false), {
    type: "resource-affinity",
    resources: "vm:100,ct:103",
    affinity: "negative",
    disable: "1",
    comment: "apart",
  });
});

test("rules: refused before Proxmox for a bad name, a guest not in HA, a node not in the cluster, one guest kept apart, no nodes", () => {
  for (const [over, why] of [
    [{ rule: "9lives" }, /starts with a letter/],
    [{ rule: "a/b" }, /starts with a letter/],
    [{ resources: ["vm:999"] }, /isn't protected by HA/],
    [{ resources: [] }, /Pick the guests/],
    [{ nodes: [{ name: "evil" }] }, /isn't in this cluster/],
    [{ nodes: [] }, /at least one node/],
    [{ nodes: [{ name: "n1", priority: -1 }] }, /0 to 1000/],
    [{ type: "resource-affinity" }, /at least two/],
    [{ type: "group" }, /what the rule does/],
    [{ affinity: "maybe" }, /isn't valid/],
    [{ comment: "x".repeat(4097) }, /4096/],
  ] as const)
    assert.throws(() => ruleForm(rule(over), members, inHa, true), why, JSON.stringify(over));
});

test("a refused rule says Proxmox's reason, from its message's later lines (lab 2026-12-21)", () => {
  // The body Proxmox VE 9.3.1 sent for a second node rule on ct:103 (tools_039, 2026-12-21).
  const body = Buffer.from(JSON.stringify({ data: null, message: "create ha rule failed: 400 Rule 'prt4' is invalid.\nresources: resource 'ct:103' is already used in another node affinity rule\n" }));
  const lines = detailLines([body]);
  assert.deepEqual(lines, ["resources: resource 'ct:103' is already used in another node affinity rule"]);
  const err = refusal(new PveError(500, "x", "create ha rule failed: 400 Rule 'prt4' is invalid.", lines)) as Error;
  assert.equal(err.message, "Proxmox won't keep that rule: resource 'ct:103' is already used in another node affinity rule.");
  const plain = new PveError(500, "x", "no detail");
  assert.equal(refusal(plain), plain, "nothing to add: Proxmox's own reason stands");
  assert.deepEqual(detailLines([Buffer.from("not json")]), []);
});
