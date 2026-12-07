import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pageModules } from "../src/page-files.js";

test("every module of the page is served at its own path, and nothing else in its folders", () => {
  const dir = mkdtempSync(path.join(process.env.BOSSMOX_TEST_TMP ?? tmpdir(), "bmx-page-"));
  try {
    for (const d of ["core", "features", "apps/vms"]) mkdirSync(path.join(dir, d), { recursive: true });
    for (const f of ["core/dom.js", "features/run-view.js", "apps/vms/list.js", "apps/vms/notes.txt", "apps/vms/Odd Name.js", "core/.hidden.js"]) writeFileSync(path.join(dir, f), "");
    assert.deepEqual(Object.keys(pageModules(dir)).sort(), ["/apps/vms/list.js", "/core/dom.js", "/features/run-view.js", "/main.js"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the real page's modules are all found", () => {
  const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
  const served = pageModules(pub);
  assert.ok(served["/core/dom.js"] && served["/apps/vms/list.js"] && served["/main.js"]);
  assert.ok(Object.keys(served).length > 40);
});
