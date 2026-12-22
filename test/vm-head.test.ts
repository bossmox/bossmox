/* 0.3.11: the VM page header (public/apps/vms/detail.js headActions) and the shared menu (public/core/menu.js), with a stand-in DOM. */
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
g.location = { search: "", pathname: "/", protocol: "https:", host: "bossmox" };
g.fetch = async () => ({ status: 200, ok: true, json: async () => ({}) });

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const load = async (...p: string[]) => import(pathToFileURL(path.join(ROOT, "public", ...p)).href);
const detail = (await load("apps", "vms", "detail.js")) as { headActions: (v: Record<string, unknown>, nodes: number) => string };
const menu = (await load("core", "menu.js")) as { entry: (l: string, a: string, o?: Record<string, unknown>) => string; menu: (id: string, l: string, e: string[]) => string };

/** The header's top-level buttons (outside any menu) and every entry inside its menus, by label. */
function read(html: string) {
  const top: string[] = [];
  const inMenus: string[] = [];
  const pops = html.split('<div class="menupop"');
  const outside = [pops[0], ...pops.slice(1).map((p) => p.slice(p.indexOf("</div>") + 6))].join("");
  for (const m of outside.matchAll(/<button class="btn[^"]*"[^>]*>([^<]+)/g)) top.push(m[1] ?? "");
  for (const p of pops.slice(1)) for (const m of p.slice(0, p.indexOf("</div>")).matchAll(/role="menuitem"[^>]*>([^<]+)/g)) inMenus.push(m[1] ?? "");
  return { top, inMenus };
}
const vm = (o: Record<string, unknown>) => ({ id: 119, type: "qemu", running: false, paused: false, hibernated: false, template: false, raw: {}, ...o });

test("0.3.11: the VM page shows at most four buttons in every state, the rest in menus", () => {
  const cases: [string, Record<string, unknown>, number, string[], string[]][] = [
    [
      "running VM, SPICE, 3 nodes",
      vm({ running: true, raw: { vga: "qxl" } }),
      3,
      ["Console", "Shut down", "Power", "More"],
      ["Console", "SPICE viewer", "Restart", "Pause", "Hibernate", "Force off", "Clone", "Move", "Boot menu", "Make template", "Delete"],
    ],
    [
      "running VM, no SPICE",
      vm({ running: true }),
      3,
      ["Console", "Shut down", "Power", "More"],
      ["Restart", "Pause", "Hibernate", "Force off", "Clone", "Move", "Boot menu", "Make template", "Delete"],
    ],
    ["running container", vm({ running: true, type: "lxc" }), 3, ["Console", "Shut down", "Power", "More"], ["Restart", "Force off", "Clone", "Move", "Make template", "Delete"]],
    ["stopped VM, one node", vm({}), 1, ["Start", "More"], ["Clone", "Boot menu", "Make template", "Delete"]],
    ["hibernated VM", vm({ hibernated: true }), 3, ["Resume", "More"], ["Clone", "Move", "Boot menu", "Make template", "Delete"]],
    ["paused VM", vm({ running: true, paused: true, raw: { vga: "qxl" } }), 3, ["Resume", "Console", "Power", "More"], ["Force off", "Clone", "Move", "Boot menu", "Make template", "Delete"]],
    ["template", vm({ template: true }), 3, ["New from template", "More"], ["Delete"]],
  ];
  for (const [name, v, nodes, top, inMenus] of cases) {
    const got = read(detail.headActions(v, nodes));
    assert.deepEqual(got.top, top, `${name}: top-level buttons`);
    assert.ok(got.top.length <= 4, `${name}: at most four`);
    assert.deepEqual(got.inMenus, inMenus, `${name}: menu entries`);
  }
});

test("0.3.11: menu entries are the old buttons (same data keys), greyed ones say why and do nothing", () => {
  const h = detail.headActions(vm({ running: true, raw: { vga: "qxl" } }), 3);
  for (const key of [
    'data-console="119"',
    'data-spice="119"',
    'data-power="shutdown"',
    'data-power="reboot"',
    'data-power="suspend"',
    'data-power="hibernate"',
    'data-power="stop"',
    'data-clone="119"',
    'data-move="119"',
    'data-maketemplate="119"',
    'data-guestdelete="119"',
  ])
    assert.ok(h.includes(key), key);
  assert.ok(!h.includes("data-bootmenu"), "Boot menu has no key while the VM runs");
  assert.match(h, /aria-disabled="true">Boot menu<small>The machine has to be powered off/);
  assert.match(h, /class="mi danger" data-power="stop">Force off/);
  assert.match(h, /class="mi danger" data-guestdelete="119">Delete/);
  assert.ok(detail.headActions(vm({}), 3).includes('data-bootmenu="119"'), "stopped: Boot menu works");
});

test("0.3.11: menu text is escaped", () => {
  assert.ok(menu.entry("<b>x</b>", "", { why: '"<i>' }).includes("&lt;b&gt;x&lt;/b&gt;<small>&quot;&lt;i&gt;"));
  assert.ok(menu.menu('a"b', "<x>", []).includes('data-menu="a&quot;b">&lt;x&gt;'));
});
