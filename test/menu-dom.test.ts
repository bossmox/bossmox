/*
 * 0.3.11 review L: the shared menu (public/core/menu.js) run in a small stand-in page, so its click, focus and key
 * handlers really run. The page is built by hand to match what menu() draws: a pane that clips and scrolls, a menu
 * button, its pop with entries and a divider, a search field outside. A "redraw" replaces the pane's contents with new
 * elements, as the VM page does on every refresh, and then calls keepMenus().
 */
import assert from "node:assert/strict";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";

type Ev = {
  type: string;
  target: El;
  key?: string;
  repeat?: boolean;
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
};
type Rect = { left: number; right: number };

class El {
  attrs: Record<string, string>;
  children: El[] = [];
  parentElement: El | null = null;
  hidden: boolean;
  text: string;
  rect: Rect = { left: 0, right: 0 };
  clientLeft = 0;
  clientWidth = 0;
  overflowX = "visible";
  focusOpts: unknown = undefined;
  classList: { set: Set<string>; add(c: string): void; remove(c: string): void; contains(c: string): boolean };
  constructor(
    public tag: string,
    attrs: Record<string, string> = {},
    kids: El[] = [],
    text = "",
  ) {
    this.attrs = { ...attrs };
    this.hidden = "hidden" in attrs;
    this.text = text;
    const set = new Set<string>();
    this.classList = { set, add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) };
    for (const k of kids) this.append(k);
  }
  append(k: El) {
    k.parentElement = this;
    this.children.push(k);
    return this;
  }
  get dataset() {
    return Object.fromEntries(
      Object.entries(this.attrs)
        .filter(([k]) => k.startsWith("data-"))
        .map(([k, v]) => [k.slice(5), v]),
    );
  }
  get firstChild() {
    return { textContent: this.text };
  }
  get nextElementSibling(): El | null {
    const s = this.parentElement?.children ?? [];
    return s[s.indexOf(this) + 1] ?? null;
  }
  getAttribute(n: string) {
    return n in this.attrs ? this.attrs[n] : null;
  }
  setAttribute(n: string, v: unknown) {
    this.attrs[n] = String(v);
  }
  matches(sel: string): boolean {
    return sel.split(",").some((one) => {
      const m = /^([a-z]*)((?:\[[^\]]+\])*)$/.exec(one.trim());
      if (!m) throw new Error(`stand-in page can't read selector ${one}`);
      if (m[1] && m[1] !== this.tag) return false;
      return [...(m[2] ?? "").matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, a, v]) => (v === undefined ? (a ?? "") in this.attrs : this.attrs[a ?? ""] === v));
    });
  }
  closest(sel: string) {
    for (let n: El | null = this; n; n = n.parentElement) if (n.matches(sel)) return n;
    return null;
  }
  contains(o: El | null) {
    for (let n = o; n; n = n.parentElement) if (n === this) return true;
    return false;
  }
  querySelectorAll(sel: string): El[] {
    return this.children.flatMap((c) => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]);
  }
  querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getBoundingClientRect() {
    return { ...this.rect, top: 0, bottom: 0, width: this.rect.right - this.rect.left, height: 0 };
  }
  focus(opts?: unknown) {
    this.focusOpts = opts;
    if (doc.activeElement === this) return;
    doc.activeElement = this;
    fire("focusin", this);
  }
}

const listeners: { type: string; fn: (e: Ev) => void; capture: boolean }[] = [];
const body = new El("body");
const doc = {
  body,
  activeElement: body as El,
  querySelector: (s: string) => body.querySelector(s),
  querySelectorAll: (s: string) => body.querySelectorAll(s),
  createElement: (t: string) => new El(t),
  addEventListener: (type: string, fn: (e: Ev) => void, capture = false) => listeners.push({ type, fn, capture: !!capture }),
};
function fire(type: string, target: El, more: Partial<Ev> = {}): Ev {
  const e: Ev = {
    type,
    target,
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    ...more,
  };
  for (const phase of [true, false]) for (const l of listeners.filter((x) => x.type === type && x.capture === phase)) if (!e.stopped) l.fn(e);
  return e;
}
const g = globalThis as Record<string, unknown>;
g.document = doc;
g.window = { innerWidth: 1440 };
g.CSS = { escape: (s: string) => s };
g.getComputedStyle = (n: El) => ({ overflowX: n.overflowX });

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const load = async (...p: string[]) => import(pathToFileURL(path.join(ROOT, "public", ...p)).href);
const events = (await load("core", "events.js")) as { onClick: (k: string, fn: (d: Record<string, string>) => unknown) => void };
const bus = (await load("core", "bus.js")) as { emit: (t: string) => Promise<unknown> };
const menu = (await load("core", "menu.js")) as { keepMenus: () => void; closeMenu: (back?: boolean) => void };

// The page. #windows holds the pane; the pane clips and scrolls: outer right edge 1000, a 17 px scroll bar inside it.
const windows = new El("div", { id: "windows" });
const pane = new El("div", { id: "vmdetail" });
pane.overflowX = "auto";
pane.rect = { left: 300, right: 1000 };
pane.clientWidth = 683;
const field = new El("input", { placeholder: "Find a VM or container" });
const outside = new El("button", { "data-pick": "7" }, [], "db");
body.append(windows.append(pane)).append(field).append(outside);

let labels = ["Restart", "Pause", "Force off"];
let popRect: Rect = { left: 700, right: 890 };
const ID = "vmpower-102";
const btn = () => body.querySelector(`[data-menu="${ID}"]`) as El;
const pop = () => btn().nextElementSibling as El;
const entryEl = (l: string) =>
  pop()
    .querySelectorAll('[role="menuitem"]')
    .find((e) => e.text === l) as El;
/** Draws the pane's contents again, as a refresh does; the element that had focus is gone, so focus is on the page. */
function draw() {
  for (const c of pane.children) c.parentElement = null;
  pane.children = [];
  const b = new El("button", { type: "button", class: "btn", "aria-expanded": "false", "data-menu": ID }, [], "Power");
  b.rect = { left: 800, right: 880 };
  const p = new El("div", { role: "menu", hidden: "" });
  p.rect = popRect;
  labels.forEach((l, i) => {
    if (i === labels.length - 1) p.append(new El("hr", { role: "separator" }));
    p.append(new El("button", { type: "button", role: "menuitem", "data-zap": l }, [], l));
  });
  pane.append(new El("div", { class: "menu" }, [b, p]));
  if (!pane.contains(doc.activeElement) && doc.activeElement !== field && doc.activeElement !== outside) doc.activeElement = body;
}
function redraw() {
  const had = doc.activeElement;
  draw();
  if (pane.contains(had) || !had.parentElement) doc.activeElement = body;
  menu.keepMenus();
}
/** A mouse press: mousedown, then focus moves (a focusable element takes it, anything else leaves it on the page), then click. */
function press(el: El) {
  const down = fire("mousedown", el);
  if (!down.defaultPrevented) {
    if (el.tag === "button" || el.tag === "input") el.focus();
    else doc.activeElement = body;
  }
  return fire("click", el);
}
const key = (k: string, repeat = false) => fire("keydown", doc.activeElement, { key: k, repeat });
const isOpen = () => !pop().hidden;
const zapped: string[] = [];
events.onClick("zap", (d) => zapped.push(d.zap ?? ""));
let openDuringPick: boolean | null = null;
events.onClick("pick", () => {
  redraw();
  openDuringPick = isOpen();
});

beforeEach(() => {
  menu.closeMenu();
  labels = ["Restart", "Pause", "Force off"];
  popRect = { left: 700, right: 890 };
  delete windows.attrs.inert;
  windows.overflowX = "visible";
  pane.rect = { left: 300, right: 1000 };
  pane.clientWidth = 683;
  doc.activeElement = body;
  draw();
  fire("mousedown", outside); // forgets the button that last had the keyboard
  zapped.length = 0;
});

test("opening: a click opens the menu with the first entry focused; a second click closes it", () => {
  press(btn());
  assert.equal(isOpen(), true);
  assert.equal(btn().getAttribute("aria-expanded"), "true");
  assert.equal(doc.activeElement, entryEl("Restart"));
  press(btn());
  assert.equal(isOpen(), false);
});

test("A: opens leftward at the pane's inner edge (inside its scroll bar), not the browser's, and only if it fits", () => {
  popRect = { left: 790, right: 978 }; // inside the pane's outer edge (1000 - 8), past its inner one (983 - 8)
  draw();
  press(btn());
  assert.equal(pop().classList.contains("left"), true);
  menu.closeMenu();
  popRect = { left: 790, right: 960 };
  draw();
  press(btn());
  assert.equal(pop().classList.contains("left"), false, "room on the right: opens rightward");
});

test("B: the keyboard going elsewhere closes the menu, and keys aimed elsewhere pass through", () => {
  press(btn());
  field.focus();
  assert.equal(isOpen(), false, "focus moved to the search box");
  press(btn());
  const e = fire("keydown", field, { key: "ArrowUp" });
  assert.equal(isOpen(), false, "an arrow typed elsewhere closes it");
  assert.equal(e.defaultPrevented, false, "and still reaches where it was aimed");
  press(btn());
  const esc = fire("keydown", field, { key: "Escape" });
  assert.equal(esc.stopped, false, "an Esc meant for something else isn't swallowed");
});

test("C: after a refresh focus comes back to the same entry by name, or the menu closes if it's gone", () => {
  press(btn());
  key("ArrowDown");
  assert.equal(doc.activeElement, entryEl("Pause"));
  labels = ["Restart", "Hibernate", "Pause", "Force off"];
  redraw();
  assert.equal(isOpen(), true);
  assert.equal(doc.activeElement, entryEl("Pause"), "same entry, at a new position");
  labels = ["Force off"];
  redraw();
  assert.equal(isOpen(), false, "Pause is gone: the menu closes rather than land on Force off");
  assert.equal(doc.activeElement, btn());
});

test("D: a click elsewhere closes the menu before the page redraws, so the redraw can't reopen it", () => {
  press(btn());
  openDuringPick = null;
  // Safari doesn't focus a button on click, so only the click itself can close the menu here.
  fire("mousedown", outside);
  fire("click", outside);
  assert.equal(openDuringPick, false);
  assert.equal(isOpen(), false);
});

test("E: a held-down Enter or Space does nothing on a menu or its entries", () => {
  btn().focus();
  assert.equal(key("Enter", true).defaultPrevented, true, "repeat on the closed menu's button");
  press(btn());
  assert.equal(key("Enter", true).defaultPrevented, true, "repeat on an entry");
  assert.equal(key(" ", true).defaultPrevented, true);
  assert.equal(key("Enter").defaultPrevented, false, "a single press still chooses");
});

test("F: Tab and Esc put the keyboard on the menu's button; a refresh gives it back without scrolling, unless the mouse went elsewhere", () => {
  press(btn());
  key("Tab");
  assert.equal(isOpen(), false);
  assert.equal(doc.activeElement, btn());
  press(btn());
  const e = key("Escape");
  assert.equal(e.stopped, true, "Esc closes only the menu");
  assert.equal(doc.activeElement, btn());
  redraw();
  assert.equal(doc.activeElement, btn(), "the new button has the keyboard");
  assert.deepEqual(btn().focusOpts, { preventScroll: true });
  fire("mousedown", pane);
  doc.activeElement = body;
  redraw();
  assert.equal(doc.activeElement, body, "the mouse went elsewhere: the refresh leaves focus alone");
});

test("G: the divider and padding do nothing and keep the keyboard; a right-click elsewhere closes the menu", () => {
  press(btn());
  key("ArrowDown");
  const hr = pop().querySelector("hr") as El;
  const down = fire("mousedown", hr);
  assert.equal(down.defaultPrevented, true, "the press keeps focus on the entry");
  fire("click", hr);
  assert.equal(isOpen(), true);
  assert.equal(zapped.length, 0);
  key("ArrowDown");
  assert.equal(doc.activeElement, entryEl("Force off"), "arrows still work after it");
  fire("contextmenu", pane);
  assert.equal(isOpen(), false);
});

test("an entry runs its own button's code once and closes the menu; a greyed entry does nothing", () => {
  press(btn());
  press(entryEl("Pause"));
  assert.deepEqual(zapped, ["Pause"]);
  assert.equal(isOpen(), false);
  assert.equal(doc.activeElement, btn(), "nothing else took the keyboard, so its button has it");
  press(btn());
  const grey = entryEl("Restart");
  grey.setAttribute("aria-disabled", "true");
  delete grey.attrs["data-zap"];
  press(grey);
  assert.equal(isOpen(), true);
  assert.deepEqual(zapped, ["Pause"]);
});

test("a dialog over the page keeps the menu shut at the next refresh", () => {
  press(btn());
  windows.setAttribute("inert", "");
  doc.activeElement = body;
  redraw();
  assert.equal(isOpen(), false);
  delete windows.attrs.inert;
  redraw();
  assert.equal(isOpen(), false, "and it doesn't come back after the dialog");
});

test("H: sign-out closes the open menu", async () => {
  press(btn());
  await bus.emit("signed-out");
  assert.equal(isOpen(), false);
  assert.equal(btn().getAttribute("aria-expanded"), "false");
});

test("round 2: a menu doesn't flip if it would then be cut on the left, and every clipping box around it counts", () => {
  popRect = { left: 590, right: 990 }; // past the right edge; flipped from the button (880) it would start at 480
  pane.rect = { left: 500, right: 1000 };
  pane.clientWidth = 483;
  draw();
  press(btn());
  assert.equal(pop().classList.contains("left"), false, "fits neither way: stays rightward");
  menu.closeMenu();
  pane.rect = { left: 300, right: 1000 };
  pane.clientWidth = 683;
  windows.overflowX = "hidden";
  windows.rect = { left: 0, right: 960 };
  windows.clientWidth = 960;
  popRect = { left: 760, right: 958 }; // inside the pane, past the outer window's edge
  draw();
  press(btn());
  assert.equal(pop().classList.contains("left"), true, "the outer box clips it too");
  windows.overflowX = "visible";
});

test("round 2: focus the menu gives back never scrolls the pane, and a press on its padding keeps the keyboard", () => {
  press(btn());
  redraw();
  assert.deepEqual(entryEl("Restart").focusOpts, { preventScroll: true }, "the entry put back after a refresh");
  assert.equal(fire("mousedown", pop()).defaultPrevented, true, "the padding");
  key("Escape");
  assert.deepEqual(btn().focusOpts, { preventScroll: true }, "the button after Esc");
});

test("round 2: a button that went away, or sits behind a dialog, doesn't get the keyboard back later", () => {
  btn().focus();
  const keep = labels;
  pane.children = [];
  doc.activeElement = body;
  menu.keepMenus(); // Power is gone (the VM stopped)
  labels = keep;
  redraw(); // Power is back (HA started it): the person has moved on
  assert.equal(doc.activeElement, body);
  btn().focus();
  windows.setAttribute("inert", "");
  redraw();
  assert.equal(doc.activeElement, body, "a dialog is over the page");
});

test("round 2: a dialog over a page that didn't redraw the menu still leaves it closed, not drawn open", () => {
  press(btn());
  windows.setAttribute("inert", "");
  menu.keepMenus(); // no redraw: the same elements
  assert.equal(isOpen(), false);
  assert.equal(btn().getAttribute("aria-expanded"), "false");
});
