import assert from "node:assert/strict";
import { test } from "node:test";
import { guestActions } from "../src/actions/guests.js";
import type { Session } from "../src/auth.js";
import { getRoutes } from "../src/routes/get.js";

test("Add a node's job and the node list's gaps are shown to root@pam only (review 0.3.4 S L1)", async () => {
  const job = { node: "bmx8-node4", by: "root@pam", running: false, result: "listed", steps: [{ text: "PVE_URL=https://10.0.30.249:8006", state: "ok" }], error: null };
  const replies: unknown[] = [];
  const routes = getRoutes({
    json: (_res: unknown, _status: number, body: unknown) => replies.push(body),
    addNode: { job: () => job, unlisted: async () => [{ name: "bmx8-node5", ip: "10.0.30.250" }] },
  } as never);
  const route = routes["/api/add-node"];
  assert.ok(route);
  await route("/api/add-node", { username: "admin@pve" } as Session, new URLSearchParams(), {} as never, {} as never);
  assert.deepEqual(replies.pop(), { job: { node: "bmx8-node4", running: false, result: "listed" }, unlisted: [] });
  await route("/api/add-node", { username: "root@pam" } as Session, new URLSearchParams(), {} as never, {} as never);
  assert.equal((replies.pop() as { unlisted: unknown[] }).unlisted.length, 1);
});

test("Move a disk waits for a run, a move, Add, Remove or Shut down everything (review 0.3.4 G L4)", async () => {
  const asked: string[] = [];
  const pve = { get: async (p: string) => void asked.push(p), post: async (p: string) => void asked.push(p) };
  for (const [busy, changing, why] of [
    ["A run is going.", null, /A run is going/],
    [null, "BossMox is shutting everything down.", /shutting everything down/],
  ] as const) {
    const move = guestActions({
      pve,
      jobs: { busy: () => busy },
      clusterChanging: () => changing,
      guestPath: (name: string, body: { id: string }) => ({ id: body.id, path: `/nodes/${name}/qemu/${body.id}` }),
      kindOf: () => "qemu",
    } as never)["disk-move"];
    assert.ok(move);
    await assert.rejects(move("n1", { username: "root@pam" } as Session, { id: "101", type: "qemu", disk: "scsi0", storage: "local" }), why);
  }
  assert.deepEqual(asked, [], "nothing was asked of Proxmox");
});
