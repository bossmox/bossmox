/* The High availability app and the guest's HA panel (ADR 0057): status, history, guest actions and rules. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "../src/auth.js";
import { createHa } from "../src/ha.js";
import { refusal, ruleForm } from "../src/ha-rules.js";
import { detailLines } from "../src/pve.js";
import { buildStatus, haEvents, lrmState, type RawTask } from "../src/ha-status.js";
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
  // tools_039/lab_inguest_shutdown.txt: the only task is HA's qmstart by root@pam.
  const ev = haEvents([t(1797869409, "bmx8-node1", "qmstart", "100", "root@pam")], GUESTS);
  assert.deepEqual(
    ev.map((e) => [e.kind, e.name, e.node]),
    [["restarted", "bossmox", "bmx8-node1"]],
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
    ev.map((e) => [e.at, e.kind, e.from, e.problem]),
    [
      [5000, "start-failed", "", "start failed: no space"],
      [4000, "recovered", "n1", ""],
      [3000, "moved", "n1", ""],
      [2121, "restarted", "", ""],
      [2000, "asked-start", "", ""],
      [1000, "restarted", "", ""],
    ],
    "a guest not in HA (999) and a task not run by HA's service are left out",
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
  // Lab 2026-12-21, tools_039/ha039_tasks.txt: a container moved by HA (Move, then a rule) is three tasks by HA with no
  // request task: shut down here, move, start there. One event, with where from and to; not "started it again".
  const ct = (at: number, node: string, type: string) => t(at, node, type, "100", "root@pam");
  const moved = haEvents([ct(1797872669, "n1", "vzstart"), ct(1797872749, "n1", "vzshutdown"), ct(1797872754, "n1", "vzmigrate"), ct(1797872771, "n2", "vzstart")], GUESTS);
  assert.deepEqual(
    moved.map((e) => [e.kind, e.from, e.node]),
    [
      ["moved", "n1", "n2"],
      ["restarted", "", "n1"],
    ],
  );
  // A VM moved live: its start on the new node lands during the move (qmigrate 902, qmstart 910 on the other node).
  const live = haEvents([ct(1797872902, "n2", "qmigrate"), ct(1797872910, "n3", "qmstart")], GUESTS);
  assert.deepEqual(
    live.map((e) => [e.kind, e.node]),
    [["moved", "n3"]],
  );
  // A restart well after a move, on the node it moved to, is still a restart: the move only takes its own tasks.
  const later = haEvents([ct(10, "n1", "qmigrate"), ct(20, "n2", "qmstart"), ct(5000, "n2", "qmstart")], GUESTS);
  assert.deepEqual(
    later.map((e) => e.kind),
    ["restarted", "moved"],
  );
});

function fake(opts: { state?: string; status?: string; pve8?: boolean; offline?: string; refuse?: number } = {}) {
  const calls: string[] = [];
  const pve = {
    get: async (path: string) => {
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
  for (const [state, on] of [
    ["ignored", true],
    ["started", false],
  ] as const) {
    f = fake({ state });
    await assert.rejects(f.ha.pause(root, 101, on), /already paused|isn't paused/);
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
  assert.match(r.refused[0]?.why ?? "", /isn't there anymore|local-lvm/);
  assert.deepEqual(f.calls, ['POST /cluster/ha/resources {"sid":"vm:101","state":"started"}']);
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
