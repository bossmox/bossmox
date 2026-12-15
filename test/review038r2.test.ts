// Review 0.3.8, round 2 (the round 1 fix diff): a test per finding fixed in code a test can reach.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maskCloudInit } from "../src/hardware.js";
import { PveError } from "../src/pve.js";
import { vmToolActions } from "../src/actions/vm-tools.js";
import type { Session } from "../src/auth.js";

test("round 2: the cloud-init mask hides a value running onto the next lines, quoted chpasswd keys and other line breaks", () => {
  const cases: [string, string][] = [
    ['password: "line1\n  CONTQUOTED"\nhostname: box\n', "CONTQUOTED"],
    ["password: abc\n  CONTPLAIN\n", "CONTPLAIN"],
    ['chpasswd:\n  list: "root:s1\n    amy:CONTLIST"\n', "CONTLIST"],
    ['{"chpasswd": {"list": "root:JSONSECRET", "expire": false}}\n', "JSONSECRET"],
    ['"chpasswd":\n  "list": "root:QUOTEDLIST"\n', "QUOTEDLIST"],
    ["chpasswd: {\n  list: 'root:FLOWLINES',\n  expire: false }\n", "FLOWLINES"],
    ["PASSWORD=LONECR\rY=1\n", "LONECR"],
    ["password: LINESEP hostname: box\n", "LINESEP"],
  ];
  for (const [input, secret] of cases) {
    const out = maskCloudInit(input);
    assert.ok(!out.includes(secret), `${JSON.stringify(input)} showed ${secret}:\n${out}`);
  }
  // A key after a one-line secret, at its own indent, is left alone; so is the flow map's other key on its line.
  assert.ok(maskCloudInit('password: "a"\nhostname: box\n').includes("hostname: box"));
  assert.ok(maskCloudInit("chpasswd: {\n  list: 'root:x',\n  expire: false }\nhostname: box\n").includes("hostname: box"));
});

test("round 2: a bus change signed out between its two steps is still marked as having detached the disk", async () => {
  const puts: unknown[] = [];
  const config = { boot: "order=scsi0", scsi0: "zfs:vm-1-disk-0,size=8G", scsi1: "zfs:vm-1-disk-1,size=8G", digest: "a".repeat(40) };
  const actions = vmToolActions({
    pve: {
      get: async (p: string) => (p.endsWith("/status/current") ? { status: "stopped" } : config),
      put: async (_p: string, _w: unknown, f: unknown) => {
        puts.push(f);
        if (puts.length === 2) throw new PveError(401, "signed out");
        return null;
      },
    },
    guestPath: (_n: string, b: Record<string, unknown>) => ({ id: String(b.guest), path: `/nodes/n1/qemu/${b.guest}` }),
    kindOf: () => "qemu",
    withConfig: async (_p: string, _w: unknown, build: (c: typeof config) => unknown) => build(config),
  } as never);
  const who = { username: "admin@pve", ticket: "t" } as unknown as Session;
  const err = await actions["disk-bus"]?.("n1", who, { type: "qemu", guest: "191", disk: "scsi1", bus: "virtio", shown: config.scsi1 }).then(
    () => null,
    (e: unknown) => e,
  );
  assert.equal(puts.length, 2, "the disk was detached, then the attach was refused");
  assert.ok(err instanceof PveError && err.status === 401);
  assert.equal((err as { detached?: boolean }).detached, true);
});
