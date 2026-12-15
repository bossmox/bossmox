// Review 0.3.8, round 1 (the fix diff): one test or more per finding fixed in code a test can reach.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changeDevice } from "../src/device-options.js";
import { maskCloudInit, removeDiskForm } from "../src/hardware.js";
import { objectFormFor, objectType } from "../src/objects.js";

test("round 1: the cloud-init mask hides secrets in the YAML shapes round 0 missed, and leaves neighbours alone", () => {
  const cases: [string, string[]][] = [
    ["password: S3,cret\r\nhostname: box\r\n", ["S3", "cret"]],
    ["PASSWORD=shellsecret\r\n", ["shellsecret"]],
    ["chpasswd:\n  list:\n  - root:SAMEINDENT\n  - amy:SAMEINDENT2\n  expire: false\n", ["SAMEINDENT"]],
    ["chpasswd: {list: 'root:FLOWSECRET', expire: false}\n", ["FLOWSECRET"]],
    ["password: |2-\n  digitsecret\n", ["digitsecret"]],
    ["password: | # note\n  commentsecret\n", ["commentsecret"]],
    ["chpasswd:\n  list: |2\n    root:listdigitsecret\n", ["listdigitsecret"]],
    ['"password": a,QUOTEDKEYTAIL\n', ["QUOTEDKEYTAIL"]],
    ["users: [{name: bob, passwd: 'it''sSECRETTAIL'}]\n", ["SECRETTAIL"]],
  ];
  for (const [input, secrets] of cases) {
    const out = maskCloudInit(input);
    for (const s of secrets) assert.ok(!out.includes(s), `${JSON.stringify(input)} showed ${s}:\n${out}`);
  }
  assert.ok(maskCloudInit("password: S3,cret\r\nhostname: box\r\n").includes("hostname: box"));
  assert.ok(maskCloudInit("chpasswd:\n  list:\n  - root:x\n  expire: false\n").includes("expire: false"));
  // A block secret on a list item hides its own lines, not the item's other keys.
  const item = maskCloudInit("users:\n  - password: |\n      blocksecret\n    name: amy\n    groups: sudo\n");
  assert.ok(!item.includes("blocksecret") && item.includes("name: amy") && item.includes("groups: sudo"), item);
});

test("round 1: a shared folder path follows Proxmox's own rule: something after the slash, none of ; ( )", () => {
  const t = objectType("dir-mapping");
  for (const path of ["/", "/srv/a;b", "/srv/(x)"]) assert.throws(() => objectFormFor(t, { id: "media", map: [{ node: "n1", path }] }, true), /\(path\) isn't valid\./, path);
  assert.deepEqual(objectFormFor(t, { id: "media", map: [{ node: "n1", path: "/mnt/my media" }] }, true), { id: "media", map: ["node=n1,path=/mnt/my media"] });
});

test("round 1: clearing a MAC says the card keeps it; a display left with nothing is removed, not written empty", () => {
  const net = "virtio=BC:24:11:AA:BB:CC,bridge=vmbr0";
  assert.throws(() => changeDevice("nic", { net0: net }, "net0", net, { macaddr: "" }, ["vmbr0"]), /keeps its MAC address/);
  assert.deepEqual(changeDevice("display", { vga: "memory=32" }, "vga", "memory=32", { memory: "" }), { delete: "vga" });
});

test("round 1: erasing a disk binds to the disk the page showed", () => {
  const vm = { boot: "order=scsi0", scsi0: "zfs:vm-1-disk-0,size=8G", scsi1: "zfs:vm-1-disk-1,size=8G" };
  assert.throws(() => removeDiskForm("qemu", vm, "scsi1", "zfs:vm-1-disk-7,size=8G"), /changed since/);
  assert.deepEqual(removeDiskForm("qemu", vm, "scsi1", vm.scsi1), { delete: "scsi1" });
});
