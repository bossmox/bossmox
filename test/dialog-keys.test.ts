/*
 * 0.3.12: a held key doesn't answer the dialog. public/core/dialog.js is loaded into a small stand-in page and its real
 * keydown handler runs: a repeated Enter or Space on a dialog's button is stopped while the dialog is up, a fresh press
 * is not, a held Space in a text field still types, and nothing is stopped once the dialog is closed.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

type Ev = { type: string; target: { tagName: string }; key: string; repeat: boolean; defaultPrevented: boolean; preventDefault(): void };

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

function keydown(key: string, repeat: boolean, tagName = "BUTTON") {
  const e: Ev = {
    type: "keydown",
    target: { tagName },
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

test("dialog closed: a held Enter is left to the page", () => {
  classes.delete("on");
  assert.equal(keydown("Enter", true), false);
});
