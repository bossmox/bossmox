import assert from "node:assert/strict";
import { test } from "node:test";
import { changeDevice, deviceForm } from "../src/device-options.js";
import {
  addDiscDriveForm,
  addEfiDiskForm,
  addSerialForm,
  addSharedFolderForm,
  addTpmForm,
  attachDiskForm,
  busPlan,
  detachDiskForm,
  readOtherDevices,
  removeDiscDriveForm,
  removeFirmwareForm,
  removeSerialForm,
} from "../src/vm-devices.js";

const DISK = "local-lvm:vm-100-disk-1,iothread=1,serial=AB%20C,size=32G";
const vm = () => ({
  boot: "order=scsi0;ide2;net0",
  scsi0: "local-lvm:vm-100-disk-0,size=8G",
  scsi1: DISK,
  virtio0: "local-lvm:vm-100-disk-2,size=4G",
  ide2: "local:iso/debian.iso,media=cdrom",
  ide0: "local-lvm:vm-100-cloudinit,media=cdrom",
  net0: "virtio=BC:24:11:AA:BB:CC,bridge=vmbr0,tag=5",
  unused0: "local-lvm:vm-100-disk-9",
});

test("a disk option changes in place; the volume, size and serial stay exactly as they were (ADR 0056)", () => {
  assert.deepEqual(changeDevice("disk", vm(), "scsi1", DISK, { cache: "writeback", discard: "on" }), {
    scsi1: "local-lvm:vm-100-disk-1,iothread=1,serial=AB%20C,size=32G,cache=writeback,discard=on",
  });
  // An emptied option is removed, in place.
  assert.deepEqual(changeDevice("disk", vm(), "scsi1", DISK, { iothread: "" }), { scsi1: "local-lvm:vm-100-disk-1,serial=AB%20C,size=32G" });
  assert.throws(() => changeDevice("disk", vm(), "scsi1", DISK, { size: "64G" }), /can't be changed here/);
  assert.throws(() => changeDevice("disk", vm(), "scsi1", DISK, { file: "other:vm-1-disk-0" }), /can't be changed here/);
  assert.throws(() => changeDevice("disk", vm(), "scsi1", DISK, { cache: "fast" }), /one of/);
  assert.throws(() => changeDevice("disk", vm(), "scsi1", DISK, { cache: "none,size=1T" }), /one of|characters/);
});

test("a part a bus doesn't have can't be set there: ssd isn't a virtio disk's", () => {
  assert.throws(() => changeDevice("disk", vm(), "virtio0", "local-lvm:vm-100-disk-2,size=4G", { ssd: "1" }), /can't be changed here/);
  assert.ok(deviceForm("disk", "scsi1").some((p) => p.name === "ssd"));
  assert.ok(!deviceForm("disk", "virtio0").some((p) => p.name === "ssd"));
});

test("a stale form, a disc drive or the cloud-init drive is refused", () => {
  assert.throws(() => changeDevice("disk", vm(), "scsi1", "local-lvm:vm-100-disk-1,size=32G", { cache: "none" }), /changed since/);
  assert.throws(() => changeDevice("disk", vm(), "ide2", vm().ide2, { cache: "none" }), /drive, not a disk/);
  assert.throws(() => changeDevice("disk", vm(), "ide0", vm().ide0, { cache: "none" }), /drive, not a disk/);
  assert.throws(() => changeDevice("disk", vm(), "scsi9", "", { cache: "none" }), /isn't on this VM/);
  assert.throws(() => changeDevice("disk", vm(), "scsi1", DISK, {}), /Nothing changed/);
});

test("a network card: model and MAC are written as their own parts, and a multicast MAC is refused", () => {
  const net = vm().net0;
  assert.deepEqual(changeDevice("nic", vm(), "net0", net, { model: "e1000" }), { net0: "e1000,macaddr=BC:24:11:AA:BB:CC,bridge=vmbr0,tag=5" });
  assert.deepEqual(changeDevice("nic", vm(), "net0", net, { tag: "", link_down: "1" }), { net0: "virtio,macaddr=BC:24:11:AA:BB:CC,bridge=vmbr0,link_down=1" });
  assert.throws(() => changeDevice("nic", vm(), "net0", net, { macaddr: "01:00:5E:00:00:01" }), /first number has to be even/);
  assert.throws(() => changeDevice("nic", vm(), "net0", net, { tag: "5000" }), /at most/);
});

test("the processor's flags and the display can be set on a VM that has neither line yet", () => {
  // Proxmox needs a type with the flags: a VM with none runs as kvm64 (its own default), so that is written.
  assert.deepEqual(changeDevice("cpu", vm(), "cpu", "", { flags: "+aes" }), { cpu: "kvm64,flags=+aes" });
  assert.deepEqual(changeDevice("cpu", { kvm: 0 }, "cpu", "", { flags: "+aes" }), { cpu: "qemu64,flags=+aes" });
  assert.deepEqual(changeDevice("cpu", { arch: "aarch64" }, "cpu", "", { hidden: "1" }), { cpu: "host,hidden=1" });
  assert.deepEqual(changeDevice("cpu", { cpu: "host" }, "cpu", "host", { flags: "+aes;-pcid" }), { cpu: "host,flags=+aes;-pcid" });
  assert.throws(() => changeDevice("cpu", { cpu: "host" }, "cpu", "host", { cputype: "max" }), /can't be changed here/);
  assert.deepEqual(changeDevice("display", { vga: "std" }, "vga", "std", { memory: "64" }), { vga: "std,memory=64" });
});

test("detach keeps the disk as unused; the boot disk and an unconfirmed detach are refused", () => {
  assert.deepEqual(detachDiskForm(vm(), "scsi1", "scsi1", DISK), { delete: "scsi1" });
  assert.throws(() => detachDiskForm(vm(), "scsi0", "scsi0", vm().scsi0), /starts from/);
  assert.throws(() => detachDiskForm(vm(), "scsi1", "scsi2", DISK), /confirmed/);
  assert.throws(() => detachDiskForm(vm(), "ide2", "ide2", vm().ide2), /disc drive/);
});

test("attach takes the volume the person saw, on the first free slot of the bus asked for", () => {
  assert.deepEqual(attachDiskForm(vm(), "unused0", "scsi", "local-lvm:vm-100-disk-9"), { scsi2: "local-lvm:vm-100-disk-9" });
  // ide2 is the usual disc drive, so a disk goes there last.
  assert.deepEqual(attachDiskForm({ ...vm(), ide0: undefined }, "unused0", "ide", "local-lvm:vm-100-disk-9"), { ide0: "local-lvm:vm-100-disk-9" });
  assert.deepEqual(attachDiskForm(vm(), "unused0", "ide", "local-lvm:vm-100-disk-9"), { ide1: "local-lvm:vm-100-disk-9" });
  assert.throws(() => attachDiskForm(vm(), "unused0", "scsi", "local-lvm:vm-100-disk-8"), /changed since/);
  assert.throws(() => attachDiskForm(vm(), "unused0", "nvme", "local-lvm:vm-100-disk-9"), /Pick scsi/);
});

test("changing bus carries the options the new bus has, and its place in the boot order", () => {
  const plan = busPlan({ ...vm(), scsi0: "local-lvm:vm-100-disk-0,iothread=1,ssd=1,cache=none,size=8G" }, "scsi0", "sata", "local-lvm:vm-100-disk-0,iothread=1,ssd=1,cache=none,size=8G");
  assert.equal(plan.to, "sata0");
  assert.equal(plan.value, "local-lvm:vm-100-disk-0,ssd=1,cache=none,size=8G");
  assert.deepEqual(plan.dropped, ["iothread"]);
  assert.equal(plan.boot, "order=sata0;ide2;net0");
  assert.equal(busPlan(vm(), "scsi1", "virtio", DISK).boot, null);
  assert.throws(() => busPlan(vm(), "scsi1", "scsi", DISK), /already on scsi/);
  assert.throws(() => busPlan(vm(), "scsi1", "sata", "old"), /changed since/);
});

test("disc drives: a new empty one, and only a disc drive can be removed this way", () => {
  assert.deepEqual(addDiscDriveForm({ ...vm(), ide2: undefined }, "ide"), { ide2: "none,media=cdrom" });
  assert.deepEqual(addDiscDriveForm(vm(), "sata"), { sata0: "none,media=cdrom" });
  assert.throws(() => addDiscDriveForm(vm(), "virtio"), /ide, sata or scsi/);
  assert.deepEqual(removeDiscDriveForm(vm(), "ide2", "ide2", vm().ide2), { delete: "ide2" });
  assert.throws(() => removeDiscDriveForm(vm(), "scsi1", "scsi1", DISK), /isn't on this VM/);
  assert.throws(() => removeDiscDriveForm(vm(), "ide0", "ide0", vm().ide0), /isn't on this VM/);
});

test("the EFI disk and TPM: added as Create adds them, removed only with the typed erase", () => {
  assert.deepEqual(addEfiDiskForm(vm(), "local-lvm", false), { efidisk0: "local-lvm:1,efitype=4m,pre-enrolled-keys=1" });
  assert.deepEqual(addTpmForm(vm(), "local", true), { tpmstate0: "local:1,version=v2.0,format=qcow2" });
  assert.throws(() => addEfiDiskForm({ efidisk0: "x" }, "local-lvm", false), /already/);
  assert.throws(() => addTpmForm(vm(), "../etc", false), /Pick where/);
  assert.deepEqual(removeFirmwareForm({ tpmstate0: "local-lvm:vm-100-disk-3,size=4M" }, "tpmstate0", "erase", "local-lvm:vm-100-disk-3,size=4M"), { delete: "tpmstate0" });
  assert.throws(() => removeFirmwareForm({ tpmstate0: "x" }, "tpmstate0", "tpmstate0", "x"), /confirmed/);
  assert.throws(() => removeFirmwareForm(vm(), "scsi1", "erase", DISK), /isn't valid/);
});

test("serial ports are sockets BossMox can open a console on; shared folders come from a mapping, once", () => {
  assert.deepEqual(addSerialForm({ serial0: "socket" }), { serial1: "socket" });
  assert.throws(() => addSerialForm({ serial0: "socket", serial1: "socket", serial2: "socket", serial3: "socket" }), /all four/);
  assert.deepEqual(removeSerialForm({ serial0: "socket" }, "serial0", "serial0", "socket"), { delete: "serial0" });
  assert.deepEqual(addSharedFolderForm({}, { dirid: "media", cache: "auto" }), { virtiofs0: "media,cache=auto" });
  assert.throws(() => addSharedFolderForm({ virtiofs0: "media" }, { dirid: "media" }), /already shared/);
  assert.throws(() => addSharedFolderForm({}, { dirid: "media", cache: "turbo" }), /one of/);
  assert.throws(() => addSharedFolderForm({}, { dirid: "media", evil: "1" }), /no part/);
});

test("the Hardware tab lists everything else a VM has", () => {
  assert.deepEqual(
    readOtherDevices({ ...vm(), efidisk0: "a", tpmstate0: "b", serial0: "socket", rng0: "/dev/urandom", watchdog: "i6300esb" }).map((d) => d.slot),
    ["efidisk0", "rng0", "serial0", "tpmstate0", "watchdog"],
  );
});

test("Proxmox's refusal names the settings it refused, never what was sent", async () => {
  const { withFields } = await import("../src/pve.js");
  const body = [Buffer.from(JSON.stringify({ data: null, errors: { cpu: "value 'flags=+aes' is wrong", cipassword: "secret123 too short" } }))];
  assert.equal(withFields("Parameter verification failed.", body), "Parameter verification failed. (cpu, cipassword)");
  assert.equal(withFields("Not Found", [Buffer.from("not json")]), "Not Found");
  assert.equal(withFields("x", [Buffer.from(JSON.stringify({ errors: { "a b<script>": "y" } }))]), "x");
});

test("SMBIOS text is written base64, plain values before are encoded too, and the uuid never changes", () => {
  const uuid = "uuid=3c8f6a5e-1d2b-4c3a-9e8f-0123456789ab";
  const b = (s: string) => Buffer.from(s).toString("base64").replace(/=+$/, "");
  // A VM with only Proxmox's uuid: the new value is encoded and base64=1 set.
  assert.deepEqual(changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, { manufacturer: "Dell Inc." }), { smbios1: `${uuid},base64=1,manufacturer=${b("Dell Inc.")}` });
  // Plain values written before are encoded so every part reads the same way.
  const old = `${uuid},product=Box`;
  assert.deepEqual(changeDevice("smbios", { smbios1: old }, "smbios1", old, { serial: "SN 1" }), { smbios1: `${uuid},product=${b("Box")},base64=1,serial=${b("SN 1")}` });
  // Already base64: only the change moves; emptying a part removes it.
  const coded = `${uuid},base64=1,product=${b("Box")}`;
  assert.deepEqual(changeDevice("smbios", { smbios1: coded }, "smbios1", coded, { product: "" }), { smbios1: `${uuid},base64=1` });
  assert.throws(() => changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, { uuid: "00000000-0000-0000-0000-000000000000" }), /can't be changed here/);
  assert.throws(() => changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, { serial: "a\nb" }), /plain text/);
  assert.throws(() => changeDevice("smbios", { smbios1: uuid }, "smbios1", uuid, { serial: "x".repeat(201) }), /plain text/);
});

test("A processor type of your own: the page's id is Proxmox's cputype, both ways", async () => {
  const { objectType, objectForm, objectFormFor, objectView } = await import("../src/objects.js");
  const t = objectType("cpu-model");
  const form = objectForm(t);
  assert.equal(form[0]?.name, "id");
  assert.ok(form.find((f) => f.name === "reported-model")?.choices?.includes("kvm64"));
  assert.deepEqual(objectFormFor(t, { id: "fleet", "reported-model": "kvm64", flags: "+aes" }, true), { cputype: "fleet", "reported-model": "kvm64", flags: "+aes" });
  assert.equal(objectView(t, { cputype: "custom-fleet", "reported-model": "kvm64", digest: "x" }).id, "custom-fleet");
  // A change names the model in its path; its name can't be sent as a field.
  assert.throws(() => objectFormFor(t, { id: "other" }, false), /can't be set/);
  assert.throws(() => objectFormFor(t, { "reported-model": "not-a-cpu" }, false), /one of/);
});

test("The cloud-init view keeps a password line's key and hides its value", async () => {
  const { maskCloudInit } = await import("../src/hardware.js");
  const user = ["#cloud-config", "user: rocky", "password: $5$abc$def", "chpasswd:", "  expire: False", "  - hashed_passwd: $6$x", "ssh_authorized_keys:", "  - ssh-ed25519 AAAA rocky"].join("\n");
  const out = maskCloudInit(user);
  assert.ok(!out.includes("$5$abc") && !out.includes("$6$x"));
  assert.ok(out.includes("password: (set, not shown)"));
  assert.ok(out.includes("user: rocky") && out.includes("ssh-ed25519 AAAA rocky"));
});
