import assert from "node:assert/strict";
import { test } from "node:test";
import { guestActions } from "../src/actions/guests.js";
import type { Session } from "../src/auth.js";

function power() {
  const posted: [string, Record<string, string>][] = [];
  const pve = {
    post: async (p: string, _who: unknown, form: Record<string, string> = {}) => {
      posted.push([p, form]);
      return "UPID:x";
    },
  };
  const run = guestActions({
    pve,
    guestPath: (name: string, body: { guest: string; type: string }) => ({ id: body.guest, path: `/nodes/${name}/${body.type}/${body.guest}` }),
  } as never)["guest-power"];
  assert.ok(run);
  const who = { username: "admin@pve" } as Session;
  return { posted, go: (body: Record<string, unknown>) => run("n1", who, { confirm: body.guest, ...body }) };
}

test("Pause and Resume are Proxmox's suspend and resume; Hibernate is suspend to disk", async () => {
  const { posted, go } = power();
  await go({ guest: "101", type: "qemu", power: "suspend" });
  await go({ guest: "101", type: "qemu", power: "resume" });
  await go({ guest: "101", type: "qemu", power: "hibernate" });
  assert.deepEqual(posted, [
    ["/nodes/n1/qemu/101/status/suspend", {}],
    ["/nodes/n1/qemu/101/status/resume", {}],
    ["/nodes/n1/qemu/101/status/suspend", { todisk: "1" }],
  ]);
});

test("containers can't be paused or hibernated (Proxmox's container suspend failed on the lab)", async () => {
  const { posted, go } = power();
  for (const p of ["suspend", "resume", "hibernate"]) await assert.rejects(async () => go({ guest: "103", type: "lxc", power: p }), /Only VMs/);
  assert.deepEqual(posted, []);
});

test("every power action still needs the guest named in the confirm", async () => {
  const { posted, go } = power();
  await assert.rejects(async () => go({ guest: "101", type: "qemu", power: "hibernate", confirm: "102" }), /confirmed/);
  await assert.rejects(async () => go({ guest: "101", type: "qemu", power: "migrate" }), /isn't valid/);
  assert.deepEqual(posted, []);
});
