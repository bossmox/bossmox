/*
 * 0.3.11 patch 1: a held key doesn't answer the dialog. public/core/dialog.js is loaded into a small stand-in page and its real
 * keydown handler runs: a repeated Enter or Space on a dialog's button is stopped while the dialog is up, a fresh press
 * is not, a held Space in a text field still types, a button outside the dialog is left alone, and nothing is stopped
 * once the dialog is closed. The handler must run in the capture phase, before the page's own key handlers.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

type Target = { tagName: string; closest(s: string): unknown };
type Ev = { type: string; target: Target; key: string; repeat: boolean; defaultPrevented: boolean; preventDefault(): void };

const listeners: { type: string; fn: (e: Ev) => void; capture: boolean }[] = [];
const classes = new Set<string>();
const scrim = { id: "scrim", tagName: "DIV", classList: { contains: (c: string) => classes.has(c) } };
const blank = () => ({ tagName: "DIV", hidden: true, dataset: {}, classList: { add() {}, remove() {}, contains: () => false }, addEventListener() {} });
const doc = {
  body: { children: [scrim] },
  // Other modules dialog.js pulls in look up their own elements when they load; each gets a blank one.
  querySelector: (s: string) => (s === "#scrim" ? scrim : blank()),
  querySelectorAll: () => [],
  addEventListener: (type: string, fn: (e: Ev) => void, capture = false) => listeners.push({ type, fn, capture: !!capture }),
};
const g = globalThis as Record<string, unknown>;
g.document = doc;
g.MutationObserver = class {
  observe() {}
};

const ROOT = path.resolve(import.meta.dirname, "..", "..");
await import(pathToFileURL(path.join(ROOT, "public", "core", "dialog.js")).href);

const dialogEl = { id: "dialog" };
function keydown(key: string, repeat: boolean, tagName = "BUTTON", inDialog = true) {
  const e: Ev = {
    type: "keydown",
    target: { tagName, closest: (s: string) => (s === "#dialog" && inDialog ? dialogEl : null) },
    key,
    repeat,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  for (const phase of [true, false]) for (const l of listeners.filter((x) => x.type === "keydown" && x.capture === phase)) l.fn(e);
  return e.defaultPrevented;
}

test("dialog up: a held Enter or Space on its button does nothing", () => {
  classes.add("on");
  assert.equal(keydown("Enter", true), true);
  assert.equal(keydown(" ", true), true);
});

test("dialog up: a fresh press, other keys and text fields still work", () => {
  classes.add("on");
  assert.equal(keydown("Enter", false), false);
  assert.equal(keydown(" ", false), false);
  assert.equal(keydown("Tab", true), false);
  assert.equal(keydown(" ", true, "INPUT"), false);
  assert.equal(keydown("Enter", true, "TEXTAREA"), false);
});

test("the handler runs in the capture phase", () => {
  assert.ok(listeners.some((l) => l.type === "keydown" && l.capture));
  assert.ok(!listeners.some((l) => l.type === "keydown" && !l.capture));
});

test("dialog up: a held Enter on a button outside the dialog is left alone", () => {
  classes.add("on");
  assert.equal(keydown("Enter", true, "BUTTON", false), false);
});

test("dialog closed: a held Enter is left to the page", () => {
  classes.delete("on");
  assert.equal(keydown("Enter", true), false);
});
