import assert from "node:assert/strict";
import { test } from "node:test";
import { addCloudInitForm, cloudInitForm, readCloudInit, removeCloudInitForm } from "../src/hardware.js";

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl you@laptop";
const vm = {
  ide2: "local:iso/debian.iso,media=cdrom",
  ide0: "local:190/vm-190-cloudinit.qcow2,media=cdrom",
  net0: "virtio=BC:24:11:00:00:01,bridge=vmbr0",
  net1: "virtio=BC:24:11:00:00:02,bridge=vmbr1",
  ipconfig0: "ip=10.0.0.5/24,gw=10.0.0.1,ip6=auto",
  ciuser: "rocky",
  cipassword: "**********",
  sshkeys: encodeURIComponent(KEY),
};

test("a VM's cloud-init setup is read with each card's address; the password only as set", () => {
  assert.deepEqual(readCloudInit(vm), {
    drive: "ide0",
    user: "rocky",
    password: true,
    keys: KEY,
    dns: "",
    search: "",
    upgrade: true,
    cards: [
      { slot: "net0", mode: "fixed", address: "10.0.0.5/24", gateway: "10.0.0.1" },
      { slot: "net1", mode: "none", address: "", gateway: "" },
    ],
  });
  assert.deepEqual(readCloudInit({ ide2: "local:iso/x.iso,media=cdrom" }), { drive: null });
});

test("changes: an address keeps its IPv6 part, empties clear, keys are encoded, the password is set", () => {
  assert.deepEqual(cloudInitForm(vm, { cards: { net0: { mode: "fixed", address: "10.0.0.9/24", gateway: "10.0.0.1" }, net1: { mode: "dhcp" } } }), {
    ipconfig0: "ip=10.0.0.9/24,gw=10.0.0.1,ip6=auto",
    ipconfig1: "ip=dhcp",
  });
  assert.deepEqual(cloudInitForm(vm, { user: "", keys: "", dns: "1.1.1.1, 9.9.9.9" }), { nameserver: "1.1.1.1 9.9.9.9", delete: "ciuser,sshkeys" });
  assert.deepEqual(cloudInitForm(vm, { keys: `${KEY}\n\n${KEY}`, password: "hunter22", upgrade: false }), {
    sshkeys: encodeURIComponent(`${KEY}\n${KEY}`),
    cipassword: "hunter22",
    ciupgrade: "0",
  });
  // Not set takes the IPv4 address away and keeps the IPv6 part; with no IPv6 part the whole setting goes.
  assert.deepEqual(cloudInitForm(vm, { cards: { net0: { mode: "none" } } }), { ipconfig0: "ip6=auto" });
  assert.deepEqual(cloudInitForm({ ...vm, ipconfig0: "ip=dhcp" }, { cards: { net0: { mode: "none" } } }), { delete: "ipconfig0" });
  assert.deepEqual(cloudInitForm(vm, { dns: "1.1.1.1 2606:4700:4700::1111" }), { nameserver: "1.1.1.1 2606:4700:4700::1111" });
});

test("refused: no drive, a bad key, a bad address, a smuggled option, an unknown card, nothing changed", () => {
  assert.throws(() => cloudInitForm({ net0: "x" }, { user: "a" }), /no cloud-init drive/);
  assert.throws(() => cloudInitForm(vm, { keys: "not a key" }), /Line 1 isn't an SSH public key/);
  assert.throws(() => cloudInitForm(vm, { keys: `${KEY}\nssh-ed25519 AAAA,ip=1` }), /Line 2/);
  assert.throws(() => cloudInitForm(vm, { cards: { net0: { mode: "fixed", address: "10.0.0.9/24,gw=1.2.3.4" } } }), /network size/);
  assert.throws(() => cloudInitForm(vm, { cards: { net0: { mode: "fixed", address: "10.0.0.9/24", gateway: "10.0.1.1" } } }), /same network/);
  assert.throws(() => cloudInitForm(vm, { user: "root,cipassword=x" }), /account name/);
  assert.throws(() => cloudInitForm(vm, { dns: "1.1.1.1;reboot" }), /DNS/);
  assert.throws(() => cloudInitForm(vm, { dns: ":::" }), /DNS/);
  assert.throws(() => cloudInitForm(vm, { cards: { net7: { mode: "dhcp" } } }), /doesn't exist/);
  assert.throws(() => cloudInitForm(vm, { password: "a\nb12345" }), /one line/);
  assert.throws(() => cloudInitForm(vm, {}), /Nothing changed/);
});

test("the drive goes in a free slot and is removed only when named", () => {
  assert.deepEqual(addCloudInitForm({ ide2: "none,media=cdrom", scsi0: "local:1" }, "local"), { ide0: "local:cloudinit" });
  assert.deepEqual(addCloudInitForm({ ide0: "a", ide1: "b", ide2: "c", ide3: "d" }, "local-lvm"), { sata0: "local-lvm:cloudinit" });
  assert.throws(() => addCloudInitForm(vm, "local"), /already has/);
  assert.throws(() => addCloudInitForm({}, "local:x"), /Pick where/);
  assert.deepEqual(removeCloudInitForm(vm, "ide0"), { delete: "ide0" });
  assert.throws(() => removeCloudInitForm(vm, "ide2"), /confirmed/);
});

test("only Proxmox's own cloud-init volume counts as the drive: a storage or an ISO with the word in its name doesn't", () => {
  const disks = {
    scsi0: "cloudinit:vm-100-disk-0,size=8G",
    sata0: "nfs-cloudinit:100/vm-100-disk-1.qcow2",
    ide2: "local:iso/ubuntu-cloudinit-seed.iso,media=cdrom",
    ide1: "local:iso/cloudinit.iso,media=cdrom",
    net0: "virtio=BC:24:11:00:00:01",
  };
  assert.deepEqual(readCloudInit(disks), { drive: null });
  assert.throws(() => removeCloudInitForm(disks, "scsi0"), /confirmed|no cloud-init/);
  assert.deepEqual(addCloudInitForm(disks, "local"), { ide0: "local:cloudinit" });
  assert.equal(readCloudInit({ ide0: "local-lvm:vm-100-cloudinit,media=cdrom" }).drive, "ide0");
  assert.equal(readCloudInit({ ide0: "local:cloudinit" }).drive, "ide0");
});
