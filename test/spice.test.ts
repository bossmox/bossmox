import { test } from "node:test";
import assert from "node:assert/strict";
import { hasSpice, spiceFile } from "../src/spice.js";

test("SPICE is a qxl display, however Proxmox wrote it", () => {
  for (const v of ["qxl", "qxl2", "qxl,memory=32", "type=qxl4,memory=64"]) assert.equal(hasSpice(v), true, v);
  for (const v of [undefined, "", "std", "virtio", "qxl5", "type=std,memory=32", "serial0"]) assert.equal(hasSpice(v), false, String(v));
});

test("The .vv file has one line a setting; the CA's line breaks are written as a backslash and n, nothing else breaks a line", () => {
  const file = spiceFile({
    type: "spice",
    host: "pvespiceproxy:abc",
    "tls-port": 61000,
    password: "t1ck3t",
    ca: "-----BEGIN-----\nAAA\r\n-----END-----",
    "bad key": "x",
    extra: { no: 1 },
    injected: "a\u0007b",
  });
  const lines = file.trimEnd().split("\n");
  assert.equal(lines[0], "[virt-viewer]");
  assert.ok(lines.includes("ca=-----BEGIN-----\\nAAA\\n-----END-----"));
  assert.ok(lines.includes("tls-port=61000"));
  assert.ok(lines.includes("injected=ab"));
  assert.equal(lines.length, 7);
});
