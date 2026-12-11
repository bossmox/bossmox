import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "../src/auth.js";
import { HA_RELEASE_WAIT_MS, haHolds, rebootAndWait, type Wait } from "../src/reboot.js";
import { drive, type Run, type RunDeps, type RunVm } from "../src/run.js";

// After a restart, wait until HA lets the node back (ADR 0051). Shapes are Proxmox's own, read on bmx8lab 2026-12-11.
const session = { username: "root@pam", ticket: "t" } as Session;

/** A node that is back after 2 status reads and that HA holds in maintenance for `heldReads` more of its own reads. */
function cluster(heldReads: number, opts: { personAsked?: boolean; haFails?: boolean; failOn?: number[]; noResources?: boolean; expectMs?: number } = {}) {
  let t = 0;
  let statusReads = 0;
  let haReads = 0;
  let afterOnline = false;
  const pve = {
    post: async () => null,
    get: async (p: string) => {
      if (p === "/nodes/n1/status") {
        statusReads++;
        return statusReads < 3 ? { uptime: 99_999 } : { uptime: 1 };
      }
      if (p.startsWith("/cluster/resources")) {
        afterOnline = statusReads >= 3;
        return [{ node: "n1", status: afterOnline ? "online" : "offline" }];
      }
      if (p === "/cluster/ha/status/manager_status") {
        if (opts.haFails) throw new Error("403");
        if (afterOnline) haReads++;
        if (afterOnline && opts.failOn?.includes(haReads)) throw new Error("502");
        const held = opts.personAsked || !afterOnline || haReads <= heldReads;
        return {
          manager_status: {
            node_status: { n1: held ? "maintenance" : "online", n2: "online" },
            node_request: { n1: opts.personAsked ? { maintenance: 1 } : {}, n2: {} },
          },
        };
      }
      if (p === "/cluster/ha/resources") return opts.noResources ? [] : [{ sid: "vm:102" }];
      throw new Error(`unexpected ${p}`);
    },
  };
  const waits: Wait[] = [];
  const run = (haLimitMs?: number) =>
    rebootAndWait(
      pve as never,
      session,
      "n1",
      20 * 60_000,
      async (ms) => {
        t += ms;
      },
      () => t,
      { expectMs: "expectMs" in opts ? opts.expectMs : 120_000, haLimitMs, onWait: (w) => waits.push(w) },
    );
  return { run, waits, haReads: () => haReads, now: () => t };
}

test("restart: waits until HA lets the node back, and says so as it starts that wait", async () => {
  const c = cluster(4);
  await c.run();
  // Old code returned on the first online read, with HA still holding the node: the moves home then had nowhere to go.
  assert.equal(c.haReads(), 5, "4 reads still held, the 5th let go");
  assert.deepEqual(
    c.waits.map((w) => [w.what, w.expectMs, w.limitMs]),
    [
      ["restart", 120_000, 20 * 60_000],
      ["ha", 30_000, HA_RELEASE_WAIT_MS],
    ],
  );
});

test("restart: no wait for HA when HA doesn't hold the node", async () => {
  const c = cluster(0);
  await c.run();
  assert.deepEqual(
    c.waits.map((w) => w.what),
    ["restart"],
  );
});

test("restart: maintenance a person asked for isn't waited out", async () => {
  const c = cluster(0, { personAsked: true });
  await c.run();
  assert.deepEqual(
    c.waits.map((w) => w.what),
    ["restart"],
  );
});

test("restart: HA's status unreadable means nothing to wait for", async () => {
  const c = cluster(0, { haFails: true });
  await c.run();
  assert.deepEqual(
    c.waits.map((w) => w.what),
    ["restart"],
  );
});

test("restart: HA holding past the wait isn't an error: the restart worked", async () => {
  const c = cluster(1_000);
  const took = await c.run(60_000);
  assert.ok(took > 0);
  const ha = c.waits.find((w) => w.what === "ha");
  assert.ok(ha && c.now() - ha.since >= 60_000 && c.now() - ha.since < 70_000, "gave up at the limit");
});

test("haHolds: HA's own maintenance only", async () => {
  const get = (status: string, request: object, resources: unknown = [{ sid: "vm:1" }]) =>
    ({ get: async (p: string) => (p === "/cluster/ha/resources" ? resources : { manager_status: { node_status: { n1: status }, node_request: { n1: request } } }) }) as never;
  assert.equal(await haHolds(get("maintenance", {}), "t", "n1"), true);
  assert.equal(await haHolds(get("maintenance", { maintenance: 1 }), "t", "n1"), false);
  assert.equal(await haHolds(get("online", {}), "t", "n1"), false);
  assert.equal(await haHolds({ get: async () => ({}) } as never, "t", "n1"), false, "no HA in use");
  assert.equal(await haHolds(get("maintenance", {}, []), "t", "n1"), false, "no guest under HA: nothing held");
  assert.equal(await haHolds(get("maintenance", {}, null), "t", "n1"), null, "can't tell");
});

const vm = (id: number, name: string): RunVm => ({ id, name, type: "qemu", choice: "move", state: "waiting" });

test("run: guests that couldn't come home are named in the node's note, not a plain done", async () => {
  const r: Run = {
    id: "r",
    kind: "restart",
    by: "root@pam",
    startedAt: 0,
    finishedAt: null,
    running: true,
    stop: null,
    error: null,
    current: 0,
    nodes: [{ name: "n1", install: false, restart: true, updates: 0, phase: "waiting", vms: [vm(1, "web"), vm(2, "db")], note: null, keptConfig: [] }],
  };
  const seen: (Wait | undefined)[] = [];
  const d: RunDeps = {
    stopped: () => null,
    save: () => seen.push(r.nodes[0]?.wait),
    wait: async () => {},
    notReady: async () => null,
    runningOn: async () => (r.nodes[0]?.vms ?? []).filter((v) => v.state === "waiting").map(({ id, name, type }) => ({ id, name, type })),
    shutdown: async () => {},
    moveOff: async (_n, ids) => ({ went: Object.fromEntries(ids.map((id) => [id, "n2"])), error: null }),
    install: async () => ({ exitCode: 0, keptConfig: [], left: 0 }),
    restart: async (_n, onWait) => {
      onWait({ what: "restart", since: 1, expectMs: 2, limitMs: 3 });
      onWait({ what: "ha", since: 4, expectMs: 5, limitMs: 6 });
    },
    start: async () => {},
    moveHome: async () => ({ 1: { on: "n2", why: "HA still holds n1 in maintenance, so nothing can move onto it yet" } }),
  };
  await drive(r, d);
  const n = r.nodes[0];
  assert.ok(n);
  assert.equal(n.phase, "done");
  assert.match(n.note ?? "", /not home yet: web\. Move everything back on n1's Overview brings it home/);
  assert.deepEqual(
    n.vms.map((v) => v.state),
    ["stayed", "home"],
  );
  assert.deepEqual(
    seen.filter(Boolean).map((w) => w?.what),
    ["restart", "ha"],
    "each wait was saved for the page as it began",
  );
  assert.equal(n.wait, undefined, "gone once the restart step ends");
});

// 0.3.5 review: a failed read of HA's status was taken as "HA let go", which is the Maverick stop again.
test("restart: a failed read during the HA wait isn't HA letting go", async () => {
  const c = cluster(5, { failOn: [2, 3] });
  await c.run();
  assert.equal(c.haReads(), 6, "read on past the two failures until HA really let go");
});

test("restart: a failed first read is read again before deciding there's nothing to wait for", async () => {
  const c = cluster(3, { failOn: [1] });
  await c.run();
  assert.deepEqual(
    c.waits.map((w) => w.what),
    ["restart", "ha"],
  );
  assert.equal(c.haReads(), 4);
});

test("restart: a 'maintenance' HA left behind with no guests under HA isn't waited out", async () => {
  const c = cluster(50, { noResources: true });
  await c.run();
  assert.deepEqual(
    c.waits.map((w) => w.what),
    ["restart"],
  );
});

test("restart: a nonsense last restart time (a clock jump) isn't shown as usual", async () => {
  for (const bad of [0, -5000, 25 * 60_000, Number.NaN]) {
    const c = cluster(0, { expectMs: bad });
    await c.run();
    assert.equal(c.waits[0]?.expectMs, 150_000, String(bad));
  }
});

test("restart: a sign-out during the HA wait ends it, rather than reading on with a dead ticket (review round 2)", async () => {
  const c = cluster(1_000);
  const s = session as Session & { ended?: boolean };
  const p = c.run();
  s.ended = true;
  try {
    await p;
    assert.ok(c.haReads() < 5, `stopped reading (read ${c.haReads()} times)`);
  } finally {
    s.ended = false;
  }
});
