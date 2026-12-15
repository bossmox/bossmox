import assert from "node:assert/strict";
import { test } from "node:test";
import { guestActions } from "../src/actions/guests.js";
import type { Session } from "../src/auth.js";
import { agentInside, passwordForm } from "../src/guest-agent.js";

const ok = (value: unknown): PromiseSettledResult<unknown> => ({ status: "fulfilled", value });
const no: PromiseSettledResult<unknown> = { status: "rejected", reason: new Error("no") };

test("the inside of a VM: system, name, real disks only; missing answers leave pieces out", () => {
  const fs = {
    result: [
      { mountpoint: "/", type: "ext4", "total-bytes": 950034432, "used-bytes": 240318464 },
      { mountpoint: "/run", type: "tmpfs", "total-bytes": 1000, "used-bytes": 1 },
      { mountpoint: "/boot/efi", type: "vfat", "total-bytes": 500000000, "used-bytes": 1 },
    ],
  };
  assert.deepEqual(agentInside(ok({ result: { "pretty-name": "Alpine Linux v3.24" } }), ok({ result: { "host-name": "bossmox" } }), ok(fs)), {
    os: "Alpine Linux v3.24",
    host: "bossmox",
    disks: [{ mount: "/", type: "ext4", usedGb: 0.2, totalGb: 0.9 }],
  });
  assert.deepEqual(agentInside(no, no, no), { disks: [] });
  assert.deepEqual(agentInside(ok({ result: { name: "Microsoft Windows", version: "11" } }), no, ok({ result: "junk" })), { os: "Microsoft Windows 11", disks: [] });
});

test("a password reset needs a valid account, the account named in the confirm, and a one-line password", () => {
  assert.deepEqual(passwordForm({ username: "root", password: "hunter22", confirm: "101" }, "101"), { username: "root", password: "hunter22" });
  // The confirm is the VM's ID: the account's name, or another VM's ID, isn't.
  assert.throws(() => passwordForm({ username: "root", password: "hunter22", confirm: "root" }, "101"), /confirmed/);
  assert.throws(() => passwordForm({ username: "root", password: "hunter22", confirm: "102" }, "101"), /confirmed/);
  assert.throws(() => passwordForm({ username: "root;reboot", password: "hunter22", confirm: "101" }, "101"), /user name/);
  assert.throws(() => passwordForm({ username: "root", password: "a\nb12345", confirm: "101" }, "101"), /one line/);
  assert.throws(() => passwordForm({ username: "root", password: "abc", confirm: "101" }, "101"), /5 to 1024/);
});

test("the reset and the trim go to the guest agent, VMs only", async () => {
  const posts: [string, unknown][] = [];
  const actions = guestActions({
    pve: { post: async (p: string, _w: unknown, f: unknown) => void posts.push([p, f]) },
    guestPath: (_n: string, b: Record<string, unknown>) => ({ id: String(b.guest), path: `/nodes/n1/${b.type}/${b.guest}` }),
    kindOf: (b: Record<string, unknown>) => (b.type === "lxc" ? "lxc" : "qemu"),
  } as never);
  const who = { username: "admin@pve" } as Session;
  await actions["guest-password"]?.("n1", who, { type: "qemu", guest: "100", username: "root", password: "hunter22", confirm: "100" });
  await actions["guest-trim"]?.("n1", who, { type: "qemu", guest: "100" });
  await assert.rejects(async () => actions["guest-trim"]?.("n1", who, { type: "lxc", guest: "103" }), /isn't valid/);
  assert.deepEqual(posts, [
    ["/nodes/n1/qemu/100/agent/set-user-password", { username: "root", password: "hunter22", crypted: "0" }],
    ["/nodes/n1/qemu/100/agent/fstrim", {}],
  ]);
});
