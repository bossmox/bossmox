import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// Every wait as a bar (ADR 0051, Rocky 2026-12-11: "any timers need a visual representation - or a percentage graph").
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const page = (await import(pathToFileURL(path.join(PUBLIC, "features", "wait-bar.js")).href)) as {
  setServerNow(now: number): void;
  waitMeter(w: unknown, node: string): string;
};
const ago = (ms: number) => Date.now() - ms;

test("wait bar: the percent of the usual time, and what to expect", () => {
  page.setServerNow(Date.now());
  const start = page.waitMeter({ what: "restart", since: ago(0), expectMs: 150_000, limitMs: 1_200_000 }, "n1");
  assert.match(start, /Restarting n1/);
  assert.match(start, /<b>0%<\/b>/);
  assert.match(start, /0 s of about 2 min 30 s\. BossMox waits up to 20 min\./);
  const half = page.waitMeter({ what: "ha", since: ago(15_000), expectMs: 30_000, limitMs: 180_000 }, "n1");
  assert.match(half, /Waiting for HA to let n1 back/);
  assert.match(half, /aria-valuenow="50"/);
  assert.match(half, /width:50%/);
});

test("wait bar: past the usual time it says so, full and moving, never a stuck 100%", () => {
  page.setServerNow(Date.now());
  const late = page.waitMeter({ what: "shutdown", since: ago(90_000), expectMs: 60_000, limitMs: 900_000 }, "n2");
  assert.match(late, /class="waitbar over"/);
  assert.match(late, /Longer than usual/);
  assert.match(late, /1 min 30 s so far, longer than the usual 1 min\. BossMox waits up to 15 min\./);
  assert.doesNotMatch(late, /aria-valuenow/, "no percent once it's past the usual");
});

test("wait bar: the time so far is the server's, not this browser's clock", () => {
  // The browser runs 60 s behind the server: a wait the server began 10 s ago is still 10 s old here.
  page.setServerNow(Date.now() + 60_000);
  const w = page.waitMeter({ what: "ha", since: Date.now() + 60_000 - 10_000, expectMs: 20_000, limitMs: 180_000 }, "n1");
  assert.match(w, /<b>50%<\/b>/);
  page.setServerNow(Date.now());
});

test("wait bar: nothing drawn for a wait it doesn't know, and names are escaped", () => {
  assert.equal(page.waitMeter({ what: "other", since: 1, expectMs: 1, limitMs: 1 }, "n1"), "");
  assert.equal(page.waitMeter({ what: "ha", since: 1, expectMs: 0, limitMs: 1 }, "n1"), "");
  assert.equal(page.waitMeter(undefined, "n1"), "");
  assert.doesNotMatch(page.waitMeter({ what: "ha", since: Date.now(), expectMs: 1000, limitMs: 2000 }, "<b>x"), /<b>x/);
});

test("wait bar: a step's wait with no usual time counts to the limit and says so", () => {
  page.setServerNow(Date.now());
  const w = page.waitMeter({ what: "step", since: ago(45_000), expectMs: 180_000, limitMs: 180_000 }, "");
  assert.match(w, /<b>25%<\/b>/);
  assert.match(w, /45 s so far\. BossMox waits up to 3 min\./);
  const late = page.waitMeter({ what: "step", since: ago(200_000), expectMs: 180_000, limitMs: 180_000 }, "");
  assert.match(late, /Still waiting/);
  assert.doesNotMatch(late, /longer than the usual/, "no usual time to be longer than");
});

test("step rows: the bar shows under the step under way, only while it runs", () => {
  const p = page as unknown as { stepRow(s: unknown): string };
  const wait = { what: "step", since: ago(10_000), expectMs: 60_000, limitMs: 240_000 };
  assert.match(p.stepRow({ text: "Waiting for n4 to come online in the cluster", state: "doing", wait }), /class="dot busy"[\s\S]*Waiting for n4[\s\S]*class="waitbar"/);
  assert.doesNotMatch(p.stepRow({ text: "n4 is in the cluster and online", state: "ok", wait }), /waitbar/);
  assert.match(p.stepRow({ text: "Later", state: "todo" }), /class="dot "/);
  assert.doesNotMatch(p.stepRow({ text: "<i>x", state: "doing" }), /<i>x/);
});

// 0.3.5 review round 2: a wait without a usable start drew "NaN so far".
test("wait bar: no bar for a wait without a usable start time", () => {
  for (const since of [undefined, null, "", "x", Number.NaN]) assert.equal(page.waitMeter({ what: "ha", since, expectMs: 30_000, limitMs: 180_000 } as never, "n1"), "", String(since));
});
