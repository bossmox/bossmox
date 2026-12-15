import assert from "node:assert/strict";
import { test } from "node:test";
import { shutdownAndWait } from "../src/reboot.js";
import { drive, type Run, type RunDeps, type RunNode, type RunVm } from "../src/run.js";
import { shutdownVoteBlock } from "../src/server-detail.js";
import type { Session } from "../src/auth.js";

// Shut down a node (ADR 0045).
const three = [
  { name: "n1", votes: 1 },
  { name: "n2", votes: 1 },
  { name: "n3", votes: 1 },
];
const none = { votes: 0, connected: false };

test("shut down: refused unless the nodes left on keep more than half the votes", () => {
  assert.equal(shutdownVoteBlock("n1", three, new Set(["n1", "n2", "n3"]), none), null, "3 nodes, all on: 2 of 3 left");
  assert.match(shutdownVoteBlock("n1", three, new Set(["n1", "n2"]), none) ?? "", /1 of its 3 votes/, "one already off: 1 of 3 left");
  const two = three.slice(0, 2);
  assert.match(shutdownVoteBlock("n1", two, new Set(["n1", "n2"]), none) ?? "", /two-node cluster needs a tie-breaker/);
  assert.equal(shutdownVoteBlock("n1", two, new Set(["n1", "n2"]), { votes: 1, connected: true }), null, "2 nodes + tie-breaker: 2 of 3 left");
  assert.match(shutdownVoteBlock("n1", two, new Set(["n1", "n2"]), { votes: 1, connected: false }) ?? "", /1 of its 3 votes/, "a tie-breaker that's not connected doesn't count");
  assert.match(shutdownVoteBlock("n9", three, new Set(["n1", "n2", "n3"]), none) ?? "", /isn't in this cluster/);
  assert.equal(
    shutdownVoteBlock(
      "n1",
      [
        { name: "n1", votes: 1 },
        { name: "n2", votes: 3 },
      ],
      new Set(["n1", "n2"]),
      none,
    ),
    null,
    "votes are counted, not nodes",
  );
});

const vm = (id: number, name: string, choice: "move" | "shutdown" = "move"): RunVm => ({ id, name, type: "qemu", choice, state: "waiting" });
const off = (vms: RunVm[]): Run => ({
  id: "r1",
  kind: "shutdown",
  by: "root@pam",
  startedAt: 1,
  finishedAt: null,
  running: false,
  stop: null,
  error: null,
  current: 0,
  nodes: [{ name: "n1", install: false, restart: true, updates: 0, phase: "waiting", vms, note: null, keptConfig: [], shutdown: true } as RunNode],
});
function deps(r: Run, over: Partial<RunDeps> = {}) {
  const log: string[] = [];
  const d: RunDeps = {
    stopped: () => null,
    discsBack: async () => {},
    save: () => {},
    wait: async () => {},
    notReady: async () => null,
    runningOn: async () => (r.nodes[0]?.vms ?? []).filter((v) => v.state === "waiting").map(({ id, name, type }) => ({ id, name, type })),
    shutdown: async (_n, v) => void log.push(`shutdown ${v.name}`),
    moveOff: async (_n, ids) => {
      log.push(`moveOff ${ids.join(",")}`);
      return { went: Object.fromEntries(ids.map((id) => [id, "n2"])), error: null };
    },
    install: async () => ({ exitCode: 0, keptConfig: [], left: 0 }),
    restart: async (n) => void log.push(`restart ${n}`),
    powerOff: async (n) => void log.push(`powerOff ${n}`),
    start: async (_n, v) => void log.push(`start ${v.name}`),
    moveHome: async (n) => {
      log.push(`home ${n}`);
      return {};
    },
    haWillMove: async () => null,
    haReturn: async () => ({}),
    ...over,
  };
  return { d, log };
}

test("shut down a node: empty it, switch it off, and leave everything where it is", async () => {
  const r = off([vm(1, "web"), vm(2, "app", "shutdown")]);
  const { d, log } = deps(r);
  await drive(r, d);
  assert.deepEqual(log, ["shutdown app", "moveOff 1", "powerOff n1"], "no restart, nothing started, nothing brought home");
  assert.equal(r.error, null);
  assert.equal(r.nodes[0]?.phase, "done");
  assert.deepEqual(
    r.nodes[0]?.vms.map((v) => `${v.name}:${v.state}`),
    ["web:moved", "app:off"],
  );
  assert.match(r.nodes[0]?.vms[1]?.note ?? "", /off with n1/);
  assert.match(r.nodes[0]?.note ?? "", /n1 is off\. The guests that moved stay where they went/);
});

test("shut down: a move that fails before the shutdown starts again what was shut down", async () => {
  const r = off([vm(1, "web"), vm(2, "app", "shutdown")]);
  const { d, log } = deps(r, { moveOff: async () => ({ went: {}, error: null }) });
  await drive(r, d);
  assert.ok(!log.includes("powerOff n1"), "never switched off with a guest still on it");
  assert.ok(log.includes("start app"));
  assert.equal(r.nodes[0]?.phase, "failed");
});

test("shut down: once the node was asked to switch off, what was shut down isn't started on it", async () => {
  const r = off([vm(2, "app", "shutdown")]);
  const { d, log } = deps(r, {
    powerOff: async (_n, asked) => {
      asked();
      throw new Error("n1 was asked to shut down, but it's still listed online");
    },
  });
  await drive(r, d);
  assert.ok(!log.includes("start app"));
  assert.match(r.error ?? "", /still listed online/);
  assert.match(r.nodes[0]?.vms[0]?.note ?? "", /still off: n1 was asked to shut down/, "says why it's off");
});

test("shut down: a request Proxmox never took leaves the node on, and what was shut down for it starts again (review 0.3.3 N L5)", async () => {
  const r = off([vm(2, "app", "shutdown")]);
  const { d, log } = deps(r, {
    powerOff: async () => {
      throw new Error("With n1 off, the cluster would have 1 of its 3 votes. Nothing was switched off.");
    },
  });
  await drive(r, d);
  assert.ok(log.includes("start app"), "started again: the node was never asked");
});

test("shut down waits until the cluster lists the node off (R4)", async () => {
  const calls: string[] = [];
  let reads = 0;
  const pve = {
    post: async (path: string, _s: unknown, form: unknown) => {
      calls.push(`${path} ${JSON.stringify(form)}`);
      return null;
    },
    get: async () => {
      reads++;
      return [
        { node: "n1", status: reads < 3 ? "online" : "offline" },
        { node: "n2", status: "online" },
      ];
    },
  } as never;
  const session = { username: "root@pam", ticket: "t" } as Session;
  await shutdownAndWait(pve, session, "n1", 60_000, async () => {});
  assert.deepEqual(calls, ['/nodes/n1/status {"command":"shutdown"}']);
  assert.equal(reads, 3);
  let t = 0;
  await assert.rejects(
    shutdownAndWait(
      { post: async () => null, get: async () => [{ node: "n1", status: "online" }] } as never,
      session,
      "n1",
      120_000,
      async () => {
        t += 10_000;
      },
      () => t,
    ),
    /still listed online after 2 minutes/,
  );
});
