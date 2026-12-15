import assert from "node:assert/strict";
import { test } from "node:test";
import { addDeviceForm, readDevices, removeDeviceForm } from "../src/hardware.js";

test("a mapped device goes in the first free slot; PCI Express only on q35", () => {
  assert.deepEqual(addDeviceForm({ usb0: "mapping=disk" }, "usb", "dongle"), { usb1: "mapping=dongle" });
  assert.deepEqual(addDeviceForm({ machine: "q35" }, "pci", "gpu"), { hostpci0: "mapping=gpu,pcie=1" });
  assert.deepEqual(addDeviceForm({ machine: "pc-q35-9.2+pve1" }, "pci", "gpu"), { hostpci0: "mapping=gpu,pcie=1" });
  assert.deepEqual(addDeviceForm({ machine: "pc-i440fx-9.2" }, "pci", "gpu"), { hostpci0: "mapping=gpu" });
  assert.deepEqual(addDeviceForm({}, "pci", "gpu"), { hostpci0: "mapping=gpu" });
});

test("refused: a device already on the VM, a bad name, an unknown bus, no free slot", () => {
  assert.throws(() => addDeviceForm({ usb0: "mapping=disk" }, "usb", "disk"), /already added/);
  assert.throws(() => addDeviceForm({}, "usb", "disk,host=1-2"), /Pick one/);
  assert.throws(() => addDeviceForm({}, "scsi", "disk"), /isn't valid/);
  const full = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`usb${i}`, `mapping=d${i}`]));
  assert.throws(() => addDeviceForm(full, "usb", "more"), /slots in use/);
});

test("devices are read with their mapping; a raw host device shows as raw", () => {
  assert.deepEqual(readDevices({ hostpci1: "0000:01:00.0,pcie=1", usb0: "mapping=disk", scsi0: "local:1" }), [
    { slot: "hostpci1", bus: "pci", raw: "0000:01:00.0,pcie=1" },
    { slot: "usb0", bus: "usb", mapping: "disk", raw: "mapping=disk" },
  ]);
});

test("removing needs the device the person saw still in that slot", () => {
  assert.deepEqual(removeDeviceForm({ usb0: "mapping=disk" }, "usb0", "mapping=disk"), { delete: "usb0" });
  assert.throws(() => removeDeviceForm({ usb0: "mapping=other" }, "usb0", "mapping=disk"), /changed/);
  assert.throws(() => removeDeviceForm({}, "usb0", "mapping=disk"), /isn't on this VM/);
  assert.throws(() => removeDeviceForm({ scsi0: "x" }, "scsi0", "x"), /isn't on this VM/);
});
