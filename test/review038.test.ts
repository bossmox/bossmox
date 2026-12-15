// Review 0.3.8 (round 0): one test or more per finding fixed. Functions that didn't exist before the fixes are loaded
// inside their test, so on the old code each test fails on its own rather than the whole file failing to load.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changeDevice } from "../src/device-options.js";
import { maskCloudInit } from "../src/hardware.js";
import { objectFormFor, objectType } from "../src/objects.js";
import { addJobForm, editJobForm, replicationPlan } from "../src/replication.js";
import { changesForm, readSettings } from "../src/guest-settings.js";
import { hasSpice } from "../src/spice.js";
import { attachDiskForm, busPlan, detachDiskForm, removeDiscDriveForm, removeFirmwareForm, removeSerialForm, removeSharedFolderForm } from "../src/vm-devices.js";

const vm = () => ({
  boot: "order=scsi0;net0",
  scsi0: "local-lvm:vm-100-disk-0,size=8G",
  scsi1: "local-lvm:vm-100-disk-1,size=32G",
  ide2: "local:iso/debian.iso,media=cdrom",
  net0: "virtio=BC:24:11:AA:BB:CC,bridge=vmbr0",
  unused0: "local-lvm:vm-100-disk-9",
});

test("H1: a shared folder mapping can be added; a relative path or a .. step can't", () => {
  const t = objectType("dir-mapping");
  assert.deepEqual(objectFormFor(t, { id: "media", map: [{ node: "n1", path: "/srv/media" }] }, true), { id: "media", map: ["node=n1,path=/srv/media"] });
  assert.throws(() => objectFormFor(t, { id: "media", map: [{ node: "n1", path: "srv/media" }] }, true), /\(path\) isn't valid\./);
  assert.throws(() => objectFormFor(t, { id: "media", map: [{ node: "n1", path: "/srv/../etc" }] }, true), /\(path\) isn't valid\./);
  assert.throws(() => objectFormFor(t, { id: "media", map: [{ node: "n1", path: "/srv/a,node=n2" }] }, true), /\(path\) has characters Proxmox won't take here/);
});

test("H2: the options another bus lacks are known before the move, by name only", async () => {
  const { busDrops } = await import("../src/vm-devices.js");
  const value = "zfs:vm-1-disk-0,iothread=1,ssd=1,cache=none,size=8G";
  assert.deepEqual(busDrops(value, "virtio"), ["ssd"]);
  assert.deepEqual(busDrops(value, "sata"), ["iothread"]);
  assert.deepEqual(busDrops(value, "scsi"), []);
  assert.throws(() => busDrops(value, "toString"), /Pick scsi/);
});

test("M5: a display line with no type is read as none; setting one keeps the video memory", () => {
  assert.equal((readSettings("qemu", { vga: "memory=32" }) as { display: string }).display, "");
  assert.equal((readSettings("qemu", { vga: "memory=32,qxl" }) as { display: string }).display, "qxl");
  assert.equal((readSettings("qemu", { vga: "type=qxl,memory=32" }) as { display: string }).display, "qxl");
  assert.equal(changesForm("qemu", { vga: "memory=32" }, { display: "qxl" }, false).vga, "qxl,memory=32");
  assert.equal(changesForm("qemu", { vga: "memory=32,qxl" }, { display: "std" }, false).vga, "std,memory=32");
  // A type sitting after another piece moves to the front when it changes, so everything reads it.
  assert.deepEqual(changeDevice("display", { vga: "memory=64,type=std" }, "vga", "memory=64,type=std", { type: "qxl" }), { vga: "qxl,memory=64" });
  assert.equal(hasSpice("memory=32,qxl"), true);
  assert.equal(hasSpice("memory=32,std"), false);
});

test("M8: the cloud-init view hides a password in every shape it comes in", () => {
  const win = '{"uuid":"a","admin_pass":"Secr3t,pass","hostname":"win1"}';
  const masked = maskCloudInit(win);
  assert.ok(!masked.includes("Secr3t"), masked);
  assert.ok(masked.includes("win1") && masked.includes("admin_pass"));
  const yaml = [
    "#cloud-config",
    "password: |",
    "  multi-line-secret",
    "users:",
    "  - {name: bob, passwd: flowsecret}",
    "  - name: amy",
    "    plain_text_passwd: plain,with,commas",
    "chpasswd:",
    "  list: |",
    "    root:rootsecret",
    "    amy:amysecret",
    "  expire: False",
    "runcmd:",
    "  - echo hello",
  ].join("\n");
  const out = maskCloudInit(yaml);
  for (const s of ["multi-line-secret", "flowsecret", "plain,with", "with,commas", "rootsecret", "amysecret"]) assert.ok(!out.includes(s), `${s} shown:\n${out}`);
  assert.ok(out.includes("root:") && out.includes("echo hello") && out.includes("expire: False") && out.includes("name: amy"));
  assert.ok(!maskCloudInit("chpasswd:\n  list: root:onelinesecret\n").includes("onelinesecret"));
  assert.ok(!maskCloudInit("CRYPTED_PASSWORD=$6$shellsecret\n").includes("shellsecret"));
});

test("M9: detach and every Remove refuse when the slot holds something else than the page showed", () => {
  const c = { ...vm(), serial0: "socket", virtiofs0: "media", tpmstate0: "local-lvm:vm-100-disk-3,size=4M" };
  assert.throws(() => detachDiskForm(c, "scsi1", "scsi1", "local-lvm:vm-100-disk-7,size=32G"), /changed since/);
  assert.throws(() => removeDiscDriveForm(c, "ide2", "ide2", "local:iso/other.iso,media=cdrom"), /changed since/);
  assert.throws(() => removeSerialForm(c, "serial0", "serial0", "/dev/ttyS0"), /changed since/);
  assert.throws(() => removeSharedFolderForm(c, "virtiofs0", "virtiofs0", "other"), /changed since/);
  assert.throws(() => removeFirmwareForm(c, "tpmstate0", "erase", "local-lvm:vm-100-disk-8,size=4M"), /changed since/);
  assert.deepEqual(removeSharedFolderForm(c, "virtiofs0", "virtiofs0", "media"), { delete: "virtiofs0" });
});

test("M9: a write carries Proxmox's config digest, so Proxmox refuses it if the config moved on", async () => {
  const { withDigest } = await import("../src/vm-devices.js");
  const digest = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(withDigest({ delete: "scsi1" }, { digest }), { delete: "scsi1", digest });
  assert.deepEqual(withDigest({ delete: "scsi1" }, { digest: "x,cache=none" }), { delete: "scsi1" });
  assert.deepEqual(withDigest({ delete: "scsi1" }, {}), { delete: "scsi1" });
});

test("L: a processor line written cputype=host keeps its type, with no second type in front", () => {
  const c = { cpu: "cputype=host,flags=+aes" };
  assert.deepEqual(changeDevice("cpu", c, "cpu", c.cpu, { flags: "+aes;-pcid" }), { cpu: "cputype=host,flags=+aes;-pcid" });
});

test("L: SMBIOS refuses a __proto__ key, odd characters and a value too long for Proxmox", () => {
  const uuid = "uuid=3c8f6a5e-1d2b-4c3a-9e8f-0123456789ab";
  assert.throws(() => changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, JSON.parse('{"__proto__":"x","serial":"A"}')), /can't be changed here/);
  assert.throws(() => changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, { serial: `a${String.fromCharCode(0x202e)}b` }), /plain text/);
  assert.throws(() => changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, { serial: "a\u007fb" }), /plain text/);
  const long = "x".repeat(200);
  assert.throws(() => changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, { manufacturer: long, product: long, version: long }), /too long/);
});

test("L: a disk on a storage whose name says cloudinit is still a disk", () => {
  const c = { scsi0: "cloudinit-zfs:vm-100-disk-0,size=8G" };
  assert.deepEqual(changeDevice("disk", c, "scsi0", c.scsi0, { cache: "none" }), { scsi0: "cloudinit-zfs:vm-100-disk-0,size=8G,cache=none" });
});

test("L: a card keeps its MAC and takes only one of the node's bridges", () => {
  const net = vm().net0;
  assert.throws(() => changeDevice("nic", vm(), "net0", net, { macaddr: "" }, ["vmbr0"]), /MAC/);
  assert.throws(() => changeDevice("nic", vm(), "net0", net, { macaddr: null }, ["vmbr0"]), /MAC/);
  assert.throws(() => changeDevice("nic", vm(), "net0", net, { bridge: "vmbr9" }, ["vmbr0", "vmbr1"]), /bridges/);
  assert.throws(() => changeDevice("nic", vm(), "net0", net, { bridge: "" }, ["vmbr0", "vmbr1"]), /bridges/);
  assert.deepEqual(changeDevice("nic", vm(), "net0", net, { bridge: "vmbr1" }, ["vmbr0", "vmbr1"]), { net0: "virtio,macaddr=BC:24:11:AA:BB:CC,bridge=vmbr1" });
});

test("L: a bus name is one of the four, never an inherited key", () => {
  assert.throws(() => attachDiskForm(vm(), "unused0", "toString", "local-lvm:vm-100-disk-9"), /Pick scsi/);
  assert.throws(() => busPlan(vm(), "scsi1", "constructor", vm().scsi1), /Pick scsi/);
});

test("L: the audit names the field each VM tool reads, and nothing it doesn't", async () => {
  const { vmToolAudit } = await import("../src/actions/vm-tools.js");
  assert.deepEqual(vmToolAudit("disk-detach", { disk: "scsi1", slot: "scsi5", kind: "nic" }), { slot: "scsi1" });
  assert.deepEqual(vmToolAudit("disk-bus", { disk: "scsi1", bus: "sata" }), { slot: "scsi1", bus: "sata" });
  assert.deepEqual(vmToolAudit("folder-add", { folder: { dirid: "media" } }), { folder: "media" });
  assert.deepEqual(vmToolAudit("device-change", { slot: "net0", kind: "nic", bus: "x" }), { slot: "net0", kind: "nic" });
});

test("L: replication refuses an odd guest ID and odd notes, skips blank notes, and counts unused disks", () => {
  const storages = [
    { storage: "zfs", type: "zfspool" },
    { storage: "lvm", type: "lvm" },
  ];
  const plan = replicationPlan("n1", { scsi0: "zfs:vm-191-disk-0" }, storages, ["n1", "n2", "n3"]);
  assert.throws(() => addJobForm("0191", "n1", plan, [], { target: "n2", schedule: "*/15" }), /isn't valid/);
  assert.throws(() => addJobForm("191", "n1", plan, [], { target: "n2", schedule: "*/15", comment: `a${String.fromCharCode(0x202e)}b` }), /plain text/);
  assert.equal(addJobForm("191", "n1", plan, [], { target: "n2", schedule: "*/15", comment: "   " }).comment, undefined);
  assert.deepEqual(editJobForm({ id: "191-0", comment: "old" }, { comment: "   " }), { delete: "comment" });
  assert.deepEqual(replicationPlan("n1", { scsi0: "zfs:vm-191-disk-0", unused0: "lvm:vm-191-disk-1" }, storages, ["n1", "n2"]).notZfs, ["lvm"]);
  // A node it's already copied to isn't offered again.
  assert.deepEqual(replicationPlan("n1", { scsi0: "zfs:vm-191-disk-0" }, storages, ["n1", "n2", "n3"], ["n2"]).targets, ["n3"]);
});

test("L: a processor type's name fits once Proxmox lists it as custom-<name>", () => {
  const t = objectType("cpu-model");
  assert.throws(() => objectFormFor(t, { id: "a".repeat(34), "reported-model": "kvm64" }, true), /33 characters/);
  assert.equal(objectFormFor(t, { id: "a".repeat(33), "reported-model": "kvm64" }, true).cputype, "a".repeat(33));
});

test("L: a processor type part Proxmox checks with its own code can't be sent as any text", async () => {
  const { checkable, fieldsOf } = await import("../src/schema-check.js");
  const { PVE_SCHEMA } = await import("../src/pve-schema.js");
  const cpu = fieldsOf(PVE_SCHEMA, "PUT /nodes/{node}/qemu/{vmid}/config").cpu;
  assert.equal(checkable(cpu?.parts?.cputype ?? { description: "" }), false);
});
