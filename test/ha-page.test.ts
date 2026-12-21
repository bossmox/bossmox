/* The HA notice on a guest's page (public/features/ha.js), loaded with a stand-in DOM (review 0.3.9 A, B, K, L). */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

type El = { dataset: Record<string, string>; innerHTML?: string };
const boxes = new Map<string, El>();
const stub = (): unknown =>
  new Proxy({ dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : () => stub()),
  });
const g = globalThis as Record<string, unknown>;
g.document = new Proxy({ documentElement: stub(), body: stub(), querySelector: (sel: string) => boxes.get(sel) ?? stub() } as Record<string, unknown>, {
  get: (t, k) => (k in t ? t[k as string] : () => stub()),
});
g.MutationObserver = class {
  observe() {}
};
g.ResizeObserver = g.MutationObserver;
g.window = globalThis;
g.addEventListener = () => {};
g.localStorage = { getItem: () => null, setItem() {} };
let history: unknown = { events: [], unreachable: [], cut: [] };
g.fetch = async () => ({ status: 200, ok: true, json: async () => history });

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const page = (await import(pathToFileURL(path.join(ROOT, "public", "features", "ha.js")).href)) as {
  haNotice: (v: unknown) => string;
  loadHaNotice: (v: unknown, box: string) => Promise<void>;
};

const ev = (kind: string, at: number, extra = {}) => ({ kind, at, node: "n1", from: "", to: "", who: "", problem: "", upid: "u", name: "x", id: 0, ...extra });
async function noticeFor(id: number, ha: string, events: unknown[], more = {}, name = "web") {
  history = { events, unreachable: [], cut: [], ...more };
  const box = { dataset: { forguest: String(id) } } as El;
  boxes.set("#hanotice", box);
  const v = { id, name, node: "n1", ha };
  await page.loadHaNotice(v, "#hanotice");
  return { html: page.haNotice(v), box };
}

test("the notice: a restart says so, and is drawn into the box only when the box is still that guest's", async () => {
  const { html, box } = await noticeFor(1, "started", [ev("restarted", 1797869409)]);
  assert.match(html, /HA started it again/);
  assert.match(html, /shutdown from inside the guest/);
  assert.equal(box.innerHTML, html);
  history = { events: [ev("restarted", 1797869409)], unreachable: [], cut: [] };
  const other = { dataset: { forguest: "99" } } as El;
  boxes.set("#hanotice", other);
  await page.loadHaNotice({ id: 2, name: "db", node: "n1", ha: "started" }, "#hanotice");
  assert.equal(other.innerHTML, undefined, "guest 2's notice isn't written into guest 99's page");
});

test("the notice: nothing while HA is paused or keeps it off, and nothing once someone dealt with it", async () => {
  assert.equal((await noticeFor(3, "ignored", [ev("restarted", 100)])).html, "");
  assert.equal((await noticeFor(4, "stopped", [ev("restarted", 100)])).html, "");
  assert.equal((await noticeFor(5, "started", [ev("asked-stop", 200), ev("restarted", 100)])).html, "");
  // A move after it doesn't settle it: the restart is still the news.
  assert.match((await noticeFor(6, "started", [ev("moved", 200), ev("restarted", 100)])).html, /HA started it again/);
});

test("the notice: with nothing known before the start it's said neutrally, and a node it couldn't read is named; names are escaped", async () => {
  const { html } = await noticeFor(7, "started", [ev("unasked-start", 100)], { unreachable: ["n3"] }, "<b>web</b>");
  assert.match(html, /<b>HA started it<\/b>/);
  assert.match(html, /right after a guest is protected/);
  assert.match(html, /read every task from n3/);
  assert.doesNotMatch(html, /<b>web<\/b>/);
  assert.match(html, /&lt;b&gt;web&lt;\/b&gt;/);
});

test("the notice (round 2): a person's own start or stop settles it, and a failed start isn't news once it runs", async () => {
  assert.equal((await noticeFor(8, "started", [ev("hand-start", 200), ev("restarted", 100)])).html, "");
  assert.equal((await noticeFor(9, "started", [ev("hand-stop", 200), ev("restarted", 100)])).html, "");
  history = { events: [ev("start-failed", 100, { problem: "no memory" })], unreachable: [], cut: [] };
  boxes.set("#hanotice", { dataset: { forguest: "10" } });
  await page.loadHaNotice({ id: 10, name: "web", node: "n1", ha: "started", running: true }, "#hanotice");
  assert.equal(page.haNotice({ id: 10, name: "web", node: "n1", ha: "started", running: true }), "");
  assert.match(page.haNotice({ id: 10, name: "web", node: "n1", ha: "started", running: false }), /HA tried to start web on n1 .* and it failed: no memory/);
  // A stop HA tried and failed left it running: the earlier restart is still the news (round 2 L6).
  assert.match((await noticeFor(11, "started", [ev("stopped", 200, { problem: "got timeout" }), ev("restarted", 100)])).html, /HA started it again/);
});
