/* The 0.3.9 HA actions' own checks (review 0.3.9 G, R, round 2): Turn off's wait, Move's confirm, and no HA change under a BossMox move. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { clusterActions } from "../src/actions/cluster.js";
import { guestActions, SHUTDOWN_WAITS } from "../src/actions/guests.js";
import type { Session } from "../src/auth.js";

const who = { username: "root@pam", ticket: "t" } as unknown as Session;

function power(body: Record<string, unknown>) {
  const posts: string[] = [];
  const action = guestActions({
    guestPath: (_n: string, b: Record<string, unknown>) => ({ id: String(b.id), path: `/nodes/n1/qemu/${b.id}` }),
    pve: { post: async (path: string, _w: unknown, form: Record<string, string>) => posts.push(`${path} ${JSON.stringify(form)}`) },
  } as never)["guest-power"];
  assert.ok(action);
  return { posts, done: Promise.resolve().then(() => action("n1", who, { id: "101", type: "qemu", confirm: "101", ...body }, "1.2.3.4")) };
}

test("Turn off sends its wait as Proxmox's shutdown timeout, only the choices offered, and plain Shut down is unchanged", async () => {
  assert.deepEqual(SHUTDOWN_WAITS, [1, 3, 10, 30]);
  const ten = power({ power: "shutdown", wait: 10 });
  await ten.done;
  assert.deepEqual(ten.posts, ['/nodes/n1/qemu/101/status/shutdown {"timeout":"600"}']);
  for (const wait of [5, "10", 0, -1, null, [10]]) {
    const bad = power({ power: "shutdown", wait });
    await assert.rejects(bad.done, /isn't valid/);
    assert.deepEqual(bad.posts, []);
  }
  const plain = power({ power: "shutdown" });
  await plain.done;
  assert.deepEqual(plain.posts, ["/nodes/n1/qemu/101/status/shutdown {}"]);
  const force = power({ power: "stop", wait: 10 });
  await force.done;
  assert.deepEqual(force.posts, ['/nodes/n1/qemu/101/status/stop {"overrule-shutdown":"1"}'], "Force off ignores a wait");
});

function cluster(busy: string | null) {
  const calls: string[] = [];
  const ha = new Proxy(
    {},
    {
      get:
        (_t, k) =>
        async (...a: unknown[]) =>
          calls.push(`${String(k)} ${JSON.stringify(a.slice(1))}`),
    },
  );
  const actions = clusterActions({ jobs: { busy: () => busy }, clusterChanging: () => null, ha, haRules: ha } as never);
  return { calls, run: (name: string, body: Record<string, unknown>) => Promise.resolve().then(() => actions[name]?.("n1", who, body, "1.2.3.4")) };
}

test("HA Move needs the guest's own number as its confirm", async () => {
  const c = cluster(null);
  await assert.rejects(c.run("ha-move", { id: 101, node: "n2", how: "relocate" }), /wasn't confirmed/);
  await assert.rejects(c.run("ha-move", { id: 101, node: "n2", how: "relocate", confirm: "102" }), /wasn't confirmed/);
  assert.deepEqual(c.calls, []);
  await c.run("ha-move", { id: 101, node: "n2", how: "relocate", confirm: "101" });
  assert.deepEqual(c.calls, ['move [101,"n2","relocate"]']);
});

test("no HA change while BossMox is moving guests for a run", async () => {
  const c = cluster("BossMox is moving guests off bmx8-node2.");
  for (const [name, body] of [
    ["ha-protect", { id: 101 }],
    ["ha-unprotect", { id: 101 }],
    ["ha-pause", { id: 101, on: true }],
    ["ha-settings", { id: 101, values: { maxRestart: 1 } }],
    ["ha-move", { id: 101, node: "n2", how: "migrate", confirm: "101" }],
    ["ha-protect-many", { ids: [101] }],
    ["ha-rule-save", { rule: {}, adding: true }],
    ["ha-rule-delete", { rule: "keep", confirm: "keep" }],
    ["ha-policy", { policy: "migrate" }],
  ] as const)
    await assert.rejects(c.run(name, body), /moving guests off bmx8-node2/, name);
  assert.deepEqual(c.calls, []);
});
