/*
 * The walls between the page's pieces (ADR 0046). Each test here is one promise that lets someone change one piece
 * and know nothing else moved: core knows no app, features know no app, an app knows no other app, and what pieces
 * share goes through functions, events and the bus, never a shared object.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const files = readdirSync(PUB, { recursive: true, encoding: "utf8" })
  .map((f) => f.split(path.sep).join("/"))
  .filter((f) => f.endsWith(".js") && !f.startsWith("vendor/") && f !== "setup.js");
const source = new Map(files.map((f) => [f, readFileSync(path.join(PUB, f), "utf8")]));
// Code only: strings, templates and comments blanked, so a word inside one never counts.
const code = (f: string) =>
  (source.get(f) ?? "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');
const importsOf = (f: string) => [...(source.get(f) ?? "").matchAll(/^import (?:[^"]* from )?"([^"]+)";$/gm)].map((m) => path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1] ?? "")));
const layer = (f: string) => (f.startsWith("core/") ? "core" : f.startsWith("features/") ? "features" : f.startsWith("apps/") ? "apps" : "main");
const appOf = (f: string) => f.split("/")[1];

test("the page is all modules, and main.js is the only top-level one", () => {
  assert.ok(files.length > 30);
  assert.deepEqual(
    files.filter((f) => layer(f) === "main"),
    ["main.js"],
  );
  for (const f of files) assert.ok(/^(main\.js|core\/[a-z-]+\.js|features\/[a-z-]+\.js|apps\/[a-z]+\/[a-z-]+\.js)$/.test(f), `${f} sits where a layer expects it`);
});

test("core imports only core; features import core and features; an app imports core, features and its own folder", () => {
  const broken: string[] = [];
  for (const f of files) {
    for (const to of importsOf(f)) {
      assert.ok(source.has(to), `${f} imports ${to}, which isn't a page module`);
      const ok =
        layer(f) === "main" ||
        (layer(f) === "core" && layer(to) === "core") ||
        (layer(f) === "features" && (layer(to) === "core" || layer(to) === "features")) ||
        (layer(f) === "apps" && (layer(to) === "core" || layer(to) === "features" || (layer(to) === "apps" && appOf(to) === appOf(f))));
      if (!ok) broken.push(`${f} -> ${to}`);
    }
  }
  assert.deepEqual(broken, []);
});

test("main.js loads every module, so every button and hook is set up", () => {
  const seen = new Set<string>();
  const walk = (f: string) => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const to of importsOf(f)) walk(to);
  };
  walk("main.js");
  assert.deepEqual(
    files.filter((f) => !seen.has(f)),
    [],
  );
});

test("no shared state: nothing exports a let, and only an app's own state.js exports what it remembers", () => {
  for (const f of files) {
    assert.doesNotMatch(code(f), /^export let /m, `${f} exports a let: share a function instead`);
    assert.doesNotMatch(code(f), /(?<![\w$.])S\.\w/, `${f} uses the old shared S`);
    if (!/^apps\/[a-z]+\/state\.js$/.test(f)) assert.doesNotMatch(code(f), /^export const my\b/m, `${f} exports its state`);
  }
  for (const f of files.filter((x) => /^apps\/[a-z]+\/state\.js$/.test(x))) {
    const users = files.filter((x) => importsOf(x).includes(f));
    assert.ok(
      users.every((x) => appOf(x) === appOf(f)),
      `${f} is read only by its own app`,
    );
  }
});

test("every file stays small enough to read whole (800 lines)", () => {
  for (const f of files) assert.ok((source.get(f) ?? "").split("\n").length <= 800, `${f} has ${(source.get(f) ?? "").split("\n").length} lines`);
});

test("each button key is claimed by exactly one module", () => {
  const owner = new Map<string, string>();
  for (const f of files) {
    for (const m of (source.get(f) ?? "").matchAll(/\bonClick\("([a-z0-9]+)"/g)) {
      const key = m[1] ?? "";
      assert.ok(!owner.has(key), `data-${key} is claimed by ${owner.get(key)} and ${f}`);
      owner.set(key, f);
    }
  }
  assert.ok(owner.size > 150, `${owner.size} keys found`);
  // A button whose keys no module claims does nothing when pressed.
  const dead: string[] = [];
  for (const f of files)
    for (const tag of (source.get(f) ?? "").matchAll(/<button\b[^>]*>/g)) {
      const keys = [...tag[0].matchAll(/ data-([a-z0-9]+)=/g)].map((m) => m[1] ?? "");
      if (keys.length && !keys.some((k) => owner.has(k))) dead.push(`${f}: ${tag[0].slice(0, 90)}`);
    }
  // Menu entries (core/menu.js entry()) carry their keys as { key: value } (0.3.11 review L).
  // Every call must be readable here (a plain label, then an object literal, keys written out), or the check says so
  // instead of passing it by.
  for (const f of files) {
    const src = source.get(f) ?? "";
    const calls = (src.match(/\bentry\(/g) ?? []).length - (src.match(/\bexport function entry\(/g) ?? []).length;
    let read = 0;
    for (const call of src.matchAll(/\bentry\("[^"]*",\s*\{([^}]*)\}/g)) {
      read++;
      for (const part of (call[1] ?? "").split(",").filter((x) => x.trim())) {
        const k = /^\s*([a-z0-9]+)\s*:/.exec(part)?.[1];
        if (!k) dead.push(`${f}: can't read the key in ${call[0].slice(0, 90)}`);
        else if (!owner.has(k)) dead.push(`${f}: ${call[0].slice(0, 90)}`);
      }
    }
    if (read !== calls) dead.push(`${f}: ${calls - read} entry() call(s) the check can't read`);
  }
  assert.deepEqual(dead, []);
});

test("every bus topic said is heard, and every topic heard is said", () => {
  const said = new Set<string>();
  const heard = new Set<string>();
  for (const f of files) {
    for (const m of (source.get(f) ?? "").matchAll(/\bemit\("([a-z-]+)"/g)) said.add(m[1] ?? "");
    for (const m of (source.get(f) ?? "").matchAll(/\blisten\("([a-z-]+)"/g)) heard.add(m[1] ?? "");
  }
  assert.deepEqual([...said].filter((t) => !heard.has(t)).sort(), [], "said but nobody listens");
  assert.deepEqual([...heard].filter((t) => !said.has(t)).sort(), [], "listened for but never said");
});

test("every app registers once, and main.js puts each on the desktop in order", () => {
  const apps = files.flatMap((f) => [...(source.get(f) ?? "").matchAll(/\bregisterApp\("([a-z]+)"/g)].map((m) => m[1] ?? ""));
  assert.equal(new Set(apps).size, apps.length);
  const listed = JSON.parse(/drawIcons\((\[[^\]]*\])\)/.exec(source.get("main.js") ?? "")?.[1] ?? "[]");
  assert.deepEqual([...listed].sort(), [...apps].sort());
  for (const f of files)
    for (const m of (source.get(f) ?? "").matchAll(/\b(?:show|openWin|isOpen|windowOf|closeWindow|render|setTitle)\("([a-z]+)"/g))
      assert.ok(apps.includes(m[1] ?? ""), `${f} names an app that isn't registered: ${m[1]}`);
});

test("every name a module imports is one the other module exports (a wrong one stops the whole page loading)", () => {
  const exportsOf = (f: string) => new Set([...(source.get(f) ?? "").matchAll(/^export (?:async )?(?:function\*?|const|let|class) ([\w$]+)/gm)].map((m) => m[1] ?? ""));
  const missing: string[] = [];
  for (const f of files)
    for (const m of (source.get(f) ?? "").matchAll(/^import \{([^}]*)\} from "([^"]+)";$/gm)) {
      const to = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[2] ?? ""));
      const has = exportsOf(to);
      for (const name of (m[1] ?? "")
        .split(",")
        .map((x) => x.trim().split(/\s+as\s+/)[0] ?? "")
        .filter(Boolean))
        if (!has.has(name)) missing.push(`${f}: ${name} from ${to}`);
    }
  assert.deepEqual(missing, []);
});
