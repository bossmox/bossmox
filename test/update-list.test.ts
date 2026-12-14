import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
type Item = { name: string; title: string; from: string; to: string };
type List = { kernel: Item[]; proxmox: Item[]; other: Item[] };
const page = (await import(pathToFileURL(path.join(PUBLIC, "features", "update-list.js")).href)) as {
  updateGroups(list: List): string;
  updateListToggle(n: { updates: number; list?: List | null }): string;
};

const list: List = {
  kernel: [{ name: "proxmox-kernel-6.8", title: "Kernel", from: "6.8.4", to: "6.8.12" }],
  proxmox: [],
  other: [{ name: "<b>curl</b>", title: "tool", from: "8.1", to: "8.2" }],
};

test("the Update window lists each node's updates, shut until opened (0.3.6 patch 2)", () => {
  const html = page.updateListToggle({ updates: 2, list });
  assert.match(html, /^<details class="uplist"><summary>See the 2 updates<\/summary>/, "shut until opened");
  assert.match(html, /Kernel \(1\)/);
  assert.match(html, /proxmox-kernel-6\.8/);
  assert.match(html, /6\.8\.4 to 6\.8\.12/);
  assert.match(html, /Everything else \(1\)/);
  assert.doesNotMatch(html, /Proxmox \(0\)/, "an empty group isn't shown");
  assert.match(html, /&lt;b&gt;curl&lt;\/b&gt;/, "names are escaped");
  const all = page.updateGroups({ kernel: [], proxmox: [], other: [{ name: "a", title: "<i>t</i>", from: "<s>1", to: '2"><img>' }] });
  assert.doesNotMatch(all, /<i>|<s>|<img>/, "description and versions are escaped too");
  assert.match(all, /&lt;i&gt;t&lt;\/i&gt;/);
  assert.equal(page.updateListToggle({ updates: 1, list: { ...list, other: [] } }).includes("See the 1 update<"), true);
  assert.equal(page.updateListToggle({ updates: 2, list: null }), "", "no list, no line");
  assert.equal(page.updateListToggle({ updates: 0, list }), "");
});

test("the Update window and the Updates tab draw the list with the same helper", () => {
  const runView = readFileSync(path.join(PUBLIC, "features", "run-view.js"), "utf8");
  const nodes = readFileSync(path.join(PUBLIC, "apps", "nodes", "nodes.js"), "utf8");
  assert.match(runView, /kind === "update" \? updateListToggle\(n\) : ""/);
  assert.match(nodes, /\$\{updateGroups\(d\.updates\)\}/);
});
