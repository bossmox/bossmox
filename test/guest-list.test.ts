import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// Tests run from dist/test; the page's files are in public/.
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const read = (f: string) => readFileSync(path.join(PUBLIC, f), "utf8");

interface Guest {
  id: number;
  name: string;
  node: string;
  type: string;
  running: boolean;
  os?: string;
  issues: string[];
}
interface Filter {
  q?: string;
  node?: string;
  state?: string;
  type?: string;
  sort?: string;
}
/** Every module of the page, one after another, for checks on the source. */
const pageSource = () =>
  ["core", "features", "apps"]
    .flatMap((d) =>
      readdirSync(path.join(PUBLIC, d), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".js"))
        .map((f) => read(path.join(d, f))),
    )
    .join("\n");
// The module the page imports (ADR 0046).
const page = (await import(pathToFileURL(path.join(PUBLIC, "features", "guest-list.js")).href)) as {
  guestList: (vms: Guest[], f: Filter) => Guest[];
  shownGuest: (list: Guest[], sel: number | null) => number | null;
  guestTypeWord: (v: { type: string }) => string;
  guestListPrefs: (saved: unknown) => { type: string; sort: string };
  GUEST_TYPES: [string, string][];
  GUEST_SORTS: [string, string][];
};
const names = (list: Guest[]) => list.map((v) => v.name);
const g = (id: number, name: string, type: string, node: string, running = true, issues: string[] = []): Guest => ({ id, name, type, node, running, os: "l26", issues });
const GUESTS = [
  g(101, "web", "qemu", "node2"),
  g(103, "cache", "lxc", "node1", false),
  g(102, "db", "qemu", "node1", true, ["no backup"]),
  g(104, "dns", "lxc", "node2"),
  g(105, "web10", "qemu", "node1"),
  g(106, "web9", "qemu", "node2", false),
];

test("the list filters by type: VMs only, containers only, or both (#107)", () => {
  assert.deepEqual(names(page.guestList(GUESTS, { type: "lxc" })), ["cache", "dns"]);
  assert.deepEqual(names(page.guestList(GUESTS, { type: "qemu" })), ["db", "web", "web9", "web10"]);
  assert.equal(page.guestList(GUESTS, { type: "all" }).length, GUESTS.length);
});

test("the type filter works with the node, Running, Needs a look and search filters, not instead of them (#107)", () => {
  assert.deepEqual(names(page.guestList(GUESTS, { type: "lxc", node: "node2" })), ["dns"]);
  assert.deepEqual(names(page.guestList(GUESTS, { type: "lxc", state: "running" })), ["dns"]);
  assert.deepEqual(names(page.guestList(GUESTS, { type: "qemu", state: "look" })), ["db"]);
  assert.deepEqual(names(page.guestList(GUESTS, { type: "qemu", q: "WEB" })), ["web", "web9", "web10"]);
  assert.deepEqual(names(page.guestList(GUESTS, { type: "lxc", q: "web" })), []);
});

test("sorting by type puts VMs first, then containers, each by name; by node groups each node's guests by name (#107)", () => {
  assert.deepEqual(names(page.guestList(GUESTS, { sort: "type" })), ["db", "web", "web9", "web10", "cache", "dns"]);
  assert.deepEqual(names(page.guestList(GUESTS, { sort: "node" })), ["cache", "db", "web10", "dns", "web", "web9"]);
});

test("sorting by name counts numbers as numbers (web9 before web10), and is the default (#107)", () => {
  assert.deepEqual(names(page.guestList(GUESTS, {})), ["cache", "db", "dns", "web", "web9", "web10"]);
  assert.deepEqual(names(page.guestList(GUESTS, { sort: "something-old" })), names(page.guestList(GUESTS, {})));
});

test("the list never reorders the guests it was given: the page's own data stays as Proxmox sent it", () => {
  const before = names(GUESTS);
  page.guestList(GUESTS, { sort: "type" });
  assert.deepEqual(names(GUESTS), before);
});

test("each guest's type is in plain words, not Proxmox's qemu and lxc (#107)", () => {
  assert.equal(page.guestTypeWord({ type: "qemu" }), "Virtual machine");
  assert.equal(page.guestTypeWord({ type: "lxc" }), "Container");
});

test("a remembered filter or sort is only used if the list still offers it; anything else is the default (#107)", () => {
  // Its objects come from the script's own context, so compare plain copies.
  const prefs = (saved: unknown) => ({ ...page.guestListPrefs(saved) });
  assert.deepEqual(prefs({ type: "lxc", sort: "node" }), { type: "lxc", sort: "node" });
  assert.deepEqual(prefs({ type: "<img src=x>", sort: 7 }), { type: "all", sort: "name" });
  assert.deepEqual(prefs(null), { type: "all", sort: "name" });
  assert.deepEqual(prefs("lxc"), { type: "all", sort: "name" });
  assert.equal(page.GUEST_TYPES[0]?.[0], "all", "the default shows everything");
  assert.equal(page.GUEST_SORTS[0]?.[0], "name", "the default sort is the order the list always had");
});

test("the page starts from one module, and the server serves every module (#107, ADR 0046)", () => {
  const html = read("index.html");
  assert.ok(html.includes('<script type="module" src="main.js"></script>'), "index.html loads main.js as a module");
  assert.doesNotMatch(html, /<script src="(app|guest-list|help)\.js">/, "none of the old plain scripts");
  const server = readFileSync(path.join(PUBLIC, "..", "src", "server.ts"), "utf8");
  // A whole live line in the static table: a commented-out entry fails (review 2026-11-18).
  assert.match(server, /^\s*\.\.\.pageModules\(PUBLIC\),$/m);
});

test("the home screen names containers: VMs and Containers, and Create (#107)", () => {
  const app = pageSource();
  assert.match(app, /registerApp\("vms", \{\n\s+title: "VMs and Containers",/);
  assert.match(app, /registerApp\("create", \{\n\s+title: "Create",\n\s+label: "Create a VM or container",/, "screen readers hear the full name");
  assert.doesNotMatch(app, /title: "Virtual Machines"|title: "Create a VM"/);
});

test("the list, the first pick and every filter change go through the tested functions (review 2026-11-18)", () => {
  const app = pageSource();
  assert.match(app, /^(export )?const shownList = \(\) => guestList\(cluster\(\)\?\.vms \?\? \[\], \{ q: my\.q, node: my\.vmNode, state: my\.filter, type: my\.vmType, sort: my\.vmSort \}\);$/m);
  assert.match(app, /^ {2}const list = shownList\(\);$/m, "renderList draws the same list");
  assert.match(app, /^ {2}if \(my\.sel === null\) my\.sel = shownGuest\(shownList\(\), null\);$/m, "the first pick is one the list shows");
  assert.doesNotMatch(app, /\.sel = (body|cluster\(\))\.vms\[0\]/, "not simply Proxmox's first guest");
  for (const handler of ["my.vmNode = e.target.value;\n    return refilter();", "my.filter = d.filter;\n    return refilter();", "my.q = e.target.value;\n    refilter();"])
    assert.ok(app.includes(handler), `a filter change moves the detail pane off a hidden guest: ${handler.split("\n")[0]}`);
  assert.match(app, /saveGuestListPref\(e\.target\.id === "vmtype" \? "type" : "sort", e\.target\.value\)/, "only the changed choice is saved");
});

test("the detail pane keeps the guest picked while the list shows it, and otherwise moves to the first one shown (review 2026-11-18)", () => {
  const shown = page.guestList(GUESTS, { type: "lxc" });
  assert.equal(page.shownGuest(shown, 104), 104, "dns is a container: it stays");
  assert.equal(page.shownGuest(shown, 101), 103, "web is a VM, now hidden: the pane moves to cache");
  assert.equal(page.shownGuest(shown, null), 103, "nothing picked yet: the first one shown");
  assert.equal(page.shownGuest([], 101), null, "nothing shown: nothing picked, so no buttons for a hidden guest");
});

test("a sort name that happens to be on every object (toString, constructor) sorts by name instead of breaking (review 2026-11-18)", () => {
  for (const sort of ["toString", "constructor", "__proto__", "hasOwnProperty"]) assert.deepEqual(names(page.guestList(GUESTS, { sort })), ["cache", "db", "dns", "web", "web9", "web10"], sort);
});
