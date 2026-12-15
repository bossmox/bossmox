import assert from "node:assert/strict";
import { test } from "node:test";
import { bootOrderForm, readBootOrder } from "../src/hardware.js";

const vm = {
  boot: "order=scsi0;ide2;net0",
  scsi0: "local:101/vm-101-disk-0.qcow2,size=8G",
  scsi1: "local:101/vm-101-disk-1.qcow2,size=8G",
  ide2: "local:iso/debian.iso,media=cdrom",
  ide0: "local:101/vm-101-cloudinit.qcow2,media=cdrom",
  net0: "virtio=BC:24:11:00:00:01,bridge=vmbr0",
};

test("the order and every device it could start from; the cloud-init drive isn't one", () => {
  assert.deepEqual(readBootOrder(vm), {
    order: ["scsi0", "ide2", "net0"],
    devices: [
      { slot: "ide2", kind: "disc" },
      { slot: "net0", kind: "network" },
      { slot: "scsi0", kind: "disk" },
      { slot: "scsi1", kind: "disk" },
    ],
  });
  assert.equal(readBootOrder({ ...vm, boot: "cdn" }).order, null);
  assert.deepEqual(readBootOrder({ ...vm, boot: "order=scsi0;scsi9" }).order, ["scsi0"]);
});

test("a new order: only the VM's own devices, once each, at least one", () => {
  assert.deepEqual(bootOrderForm(vm, ["net0", "scsi1"]), { boot: "order=net0;scsi1" });
  assert.throws(() => bootOrderForm(vm, []), /at least one/);
  assert.throws(() => bootOrderForm(vm, ["scsi0", "scsi0"]), /isn't valid/);
  assert.throws(() => bootOrderForm(vm, ["ide0"]), /isn't on this VM/);
  assert.throws(() => bootOrderForm(vm, ["scsi0;net0"]), /isn't on this VM/);
  assert.throws(() => bootOrderForm(vm, "scsi0"), /at least one/);
});

test("a disk on a storage named cloudinit is still a disk the VM can start from", () => {
  const disk = { boot: "order=scsi0", scsi0: "cloudinit:vm-102-disk-0,size=8G", net0: "virtio=BC:24:11:00:00:01" };
  assert.deepEqual(readBootOrder(disk).devices, [
    { slot: "net0", kind: "network" },
    { slot: "scsi0", kind: "disk" },
  ]);
  assert.deepEqual(bootOrderForm(disk, ["scsi0", "net0"]), { boot: "order=scsi0;net0" });
});
