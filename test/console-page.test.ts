/* 0.3.10: the console's own page (public/apps/console/console.js) and resizable windows (public/core/windows.js), with a stand-in DOM. */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const stub = (): unknown =>
  new Proxy({ dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : () => stub()),
  });
const bodyClasses: string[] = [];
const observed: unknown[] = [];
const WINDOWS = { id: "windows" };
const g = globalThis as Record<string, unknown>;
g.document = new Proxy(
  {
    documentElement: stub(),
    body: { ...(stub() as object), classList: { add: (c: string) => bodyClasses.push(c), remove() {}, toggle() {} } },
    querySelector: (sel: string) => (sel === "#windows" ? WINDOWS : stub()),
  } as Record<string, unknown>,
  { get: (t, k) => (k in t ? t[k as string] : () => stub()) },
);
g.MutationObserver = class {
  observe(el: unknown) {
    observed.push(el);
  }
};
g.ResizeObserver = class {
  observe() {}
};
g.window = globalThis;
g.addEventListener = () => {};
g.localStorage = { getItem: () => null, setItem() {} };
g.location = { search: "?console=119&serial=serial0", pathname: "/", protocol: "https:", host: "bossmox" };
g.fetch = async () => ({ status: 200, ok: true, json: async () => ({}) });

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const load = async (...p: string[]) => import(pathToFileURL(path.join(ROOT, "public", ...p)).href);
const con = (await load("apps", "console", "console.js")) as {
  aloneTarget: (s: string) => unknown;
  aloneUrl: (t: unknown) => string;
  closesTab: (s: { aloneOpen?: boolean; signedOut?: boolean; hasWindow: boolean }) => boolean;
  windowLeft: (t: unknown, inScreen: boolean) => string;
};
const win = (await load("core", "windows.js")) as {
  fitsAgain: (was: unknown, vw: number, vh: number) => boolean;
  sizeFor: (edge: string, start: { w: number; h: number; left: number; top: number }, dx: number, dy: number, view: { w: number; h: number }) => { w: number; h: number };
  MIN_W: number;
  MIN_H: number;
};

test("a console's own page: only a guest number (with a serial port) or a node name opens it", () => {
  assert.deepEqual(con.aloneTarget("?console=119"), { guest: 119, serial: "" });
  assert.deepEqual(con.aloneTarget("?console=119&serial=serial3"), { guest: 119, serial: "serial3" });
  assert.deepEqual(con.aloneTarget("?shell=pve-node3"), { node: "pve-node3" });
  for (const bad of [
    "",
    "?look=dusk",
    "?console=99",
    "?console=0119",
    "?console=1e3",
    "?console=119&serial=serial4",
    "?console=119&serial=../x",
    "?shell=-x",
    "?shell=a/b",
    "?shell=<b>",
    `?shell=${"a".repeat(64)}`,
    "?console=119%0A",
  ])
    assert.equal(con.aloneTarget(bad), null, bad);
});

test("the page's address carries only what it needs, and loading it on that address marks the page and watches its windows", () => {
  assert.equal(con.aloneUrl({ guest: 119, serial: "" }), "/?console=119");
  assert.equal(con.aloneUrl({ guest: 119, serial: "serial0" }), "/?console=119&serial=serial0");
  assert.equal(con.aloneUrl({ node: "pve-node3" }), "/?shell=pve-node3");
  assert.ok(bodyClasses.includes("alone"), "the desktop is hidden on a console's own page");
  assert.ok(observed.includes(WINDOWS), "it watches the windows for the console closing, to close the tab");
});

test("a resizable window grows and shrinks with the drag, never below its smallest or past the browser", () => {
  const start = { w: 980, h: 680, left: 100, top: 60 };
  const view = { w: 1600, h: 900 };
  assert.deepEqual(win.sizeFor("se", start, 200, 100, view), { w: 1180, h: 780 });
  assert.deepEqual(win.sizeFor("e", start, 200, 100, view), { w: 1180, h: 680 }, "the right edge changes only the width");
  assert.deepEqual(win.sizeFor("s", start, 200, 100, view), { w: 980, h: 780 }, "the bottom edge changes only the height");
  assert.deepEqual(win.sizeFor("se", start, -2000, -2000, view), { w: win.MIN_W, h: win.MIN_H });
  assert.deepEqual(win.sizeFor("se", start, 5000, 5000, view), { w: 1500, h: 840 }, "it stops at the browser's edge");
});

test("review 0.3.10 A, E: the console's page closes its tab only when the person closed the console", () => {
  assert.equal(con.closesTab({ aloneOpen: true, signedOut: false, hasWindow: false }), true, "closed by the person");
  assert.equal(con.closesTab({ aloneOpen: true, signedOut: true, hasWindow: false }), false, "signed out: the tab stays for the sign-in");
  assert.equal(con.closesTab({ aloneOpen: true, signedOut: false, hasWindow: true }), false, "a console is open (Reconnect swaps in one step)");
  assert.equal(con.closesTab({ aloneOpen: false, signedOut: false, hasWindow: false }), false, "nothing opened yet");
});

test("review 0.3.10 C: Open in new tab leaves the window its button is in", () => {
  assert.equal(con.windowLeft({ guest: 119, serial: "" }, true), "console", "the VM's screen, even with its serial port open too");
  assert.equal(con.windowLeft({ guest: 119, serial: "serial0" }, false), "terminal", "the serial port");
  assert.equal(con.windowLeft({ guest: 103, serial: "" }, false), "terminal", "a container");
  assert.equal(con.windowLeft({ node: "pve1" }, false), "terminal", "a node's shell");
});

test("review 0.3.10 G: a window parked near the browser's edge doesn't shrink below its smallest size", () => {
  const view = { w: 1440, h: 900 };
  assert.deepEqual(win.sizeFor("se", { w: 500, h: 300, left: 1320, top: 840 }, 1, 1, view), { w: win.MIN_W, h: win.MIN_H });
  assert.deepEqual(win.sizeFor("s", { w: 500, h: 300, left: 1320, top: 840 }, 0, 1, view), { w: 500, h: win.MIN_H });
});

test("review 0.3.10 A (round 1): Reconnect closes the old terminal only after the new one is ready", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(path.join(ROOT, "public", "apps", "console", "console.js"), "utf8");
  const body = src.slice(src.indexOf("export async function openConsole"), src.indexOf("/* Buttons and fields this module answers"));
  const asked = body.indexOf('await post("api/action/guest-console"');
  const closed = body.indexOf("closeTerminal()");
  assert.ok(asked > 0 && closed > 0, "both are in openConsole");
  assert.ok(closed > asked, "the old terminal closes after the request, in the same step as the new one opens");
});

test("review 0.3.10 K (round 2): a window comes back at its own size and place only if that still fits", () => {
  const was = { w: 600, h: 400, left: 1500, top: 700 };
  assert.equal(win.fitsAgain(was, 1920, 1080), true);
  assert.equal(win.fitsAgain(was, 1280, 720), false, "its title bar would be off screen");
  assert.equal(win.fitsAgain({ w: 600, h: 400, left: 100, top: 80 }, 1919, 1080), true, "a smaller browser it still fits");
  assert.equal(win.fitsAgain({ w: 0, h: 0, left: 0, top: 0 }, 1920, 1080), false, "nothing known");
  assert.equal(win.fitsAgain(null, 1920, 1080), false);
});
