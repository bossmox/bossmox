import assert from "node:assert/strict";
import { test } from "node:test";
import { objectActions } from "../src/actions/objects.js";
import type { Session } from "../src/auth.js";
import { nodeDevices, OBJECT_TYPES, objectForm, objectFormFor, objectType, objectView } from "../src/objects.js";

const usb = OBJECT_TYPES["usb-mapping"];
assert.ok(usb);

test("adding a USB mapping: each node's entry is written in Proxmox's form", () => {
  assert.deepEqual(objectFormFor(usb, { id: "backup-disk", description: "The black SanDisk", map: [{ node: "n1", id: "0781:5581" }] }, true), {
    id: "backup-disk",
    description: "The black SanDisk",
    map: ["id=0781:5581,node=n1"],
  });
});

test("a change names the mapping in the path, empties go in delete, and the name can't change", () => {
  assert.deepEqual(objectFormFor(usb, { description: "" }, false), { delete: "description" });
  assert.throws(() => objectFormFor(usb, { id: "other" }, false), /can't be set here/);
  // A PCI mapping's device list is optional on a change in Proxmox's schema, but adding needs it: emptying it is refused.
  assert.throws(() => objectFormFor(objectType("pci-mapping"), { map: [] }, false), /can't be left empty/);
  assert.throws(() => objectFormFor(usb, { map: [] }, false), /can't be left empty/);
  assert.throws(() => objectFormFor(usb, {}, false), /Nothing changed/);
});

test("only described fields, valid values, and the fields Proxmox needs", () => {
  assert.throws(() => objectFormFor(usb, { id: "x1", map: [{ node: "n1", id: "0781:5581" }], digest: "abc" }, true), /can't be set here/);
  assert.throws(() => objectFormFor(usb, { id: "1bad", map: [{ node: "n1", id: "0781:5581" }] }, true), /isn't valid/);
  assert.throws(() => objectFormFor(usb, { id: "disk", map: [{ node: "n1", id: "0781:5581,node=n2" }] }, true), /isn't valid|characters/);
  assert.throws(() => objectFormFor(usb, { id: "disk" }, true), /is needed/);
  assert.throws(() => objectType("user"), /isn't valid/);
  assert.throws(() => objectType("constructor"), /isn't valid/);
});

test("a mapping as the page shows it: each node's entry as its parts", () => {
  assert.deepEqual(objectView(usb, { id: "disk", map: ["id=0781:5581,node=n1"], digest: "x" }), { id: "disk", map: [{ id: "0781:5581", node: "n1" }] });
  const form = objectForm(usb);
  const map = form.find((f) => f.name === "map");
  assert.equal(map?.list, true);
  assert.equal(map?.pickFrom, "usb");
  assert.ok(map?.parts?.some((p) => p.name === "node" && p.required));
});

test("a node's devices: USB hubs and PCI bridges aren't offered", () => {
  assert.deepEqual(
    nodeDevices("usb", [
      { class: 9, vendid: "1d6b", prodid: "0001", product: "UHCI Host Controller" },
      { class: 0, vendid: "0781", prodid: "5581", manufacturer: "SanDisk", product: "Cruzer" },
    ]),
    [{ id: "0781:5581", label: "SanDisk Cruzer" }],
  );
  assert.deepEqual(
    nodeDevices("pci", [
      { id: "0000:00:01.0", class: "0x060100", vendor: "0x8086", device: "0x7000", iommugroup: -1 },
      { id: "0000:01:00.0", class: "0x030000", vendor: "0x10de", device: "0x2204", iommugroup: 14, vendor_name: "NVIDIA", device_name: "GA102" },
    ]),
    [{ path: "0000:01:00.0", id: "10de:2204", iommugroup: 14, label: "NVIDIA GA102" }],
  );
});

test("deleting needs the mapping named in the confirm", async () => {
  const deleted: string[] = [];
  const del = objectActions({ pve: { delete: async (p: string) => void deleted.push(p) } } as never)["object-delete"];
  assert.ok(del);
  const who = { username: "admin@pve" } as Session;
  await assert.rejects(async () => del("n1", who, { kind: "usb-mapping", id: "disk", confirm: "other" }), /confirmed/);
  await del("n1", who, { kind: "usb-mapping", id: "disk", confirm: "disk" });
  assert.deepEqual(deleted, ["/cluster/mapping/usb/disk"]);
});
