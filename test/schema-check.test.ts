import assert from "node:assert/strict";
import { test } from "node:test";
import { advancedChanges, advancedFields, LEFT_OUT } from "../src/guest-advanced.js";
import { PVE_SCHEMA } from "../src/pve-schema.js";
import { changeParts, checkable, checkField, fieldsOf, SchemaError, type SchemaField } from "../src/schema-check.js";

const vm = fieldsOf(PVE_SCHEMA, "PUT /nodes/{node}/qemu/{vmid}/config");
const f = (name: string) => vm[name] as SchemaField;

test("the pinned schema has every operation the extractor lists", () => {
  assert.ok(Object.keys(PVE_SCHEMA.operations).length >= 9);
  assert.throws(() => fieldsOf(PVE_SCHEMA, "PUT /nope"), /no PUT \/nope/);
});

test("numbers are checked against Proxmox's own range", () => {
  assert.equal(checkField(f("cpuunits"), "200", "cpuunits"), "200");
  assert.throws(() => checkField(f("cpuunits"), 0, "cpuunits"), SchemaError);
  assert.throws(() => checkField(f("cpuunits"), 1.5, "cpuunits"), /whole number/);
  assert.throws(() => checkField(f("cpuunits"), "", "cpuunits"), SchemaError);
});

test("on/off and fixed choices", () => {
  assert.equal(checkField(f("localtime"), true, "localtime"), "1");
  assert.equal(checkField(f("localtime"), "0", "localtime"), "0");
  assert.throws(() => checkField(f("localtime"), "yes", "localtime"), /on or off/);
  assert.equal(checkField(f("keyboard"), "de", "keyboard"), "de");
  assert.throws(() => checkField(f("keyboard"), "klingon", "keyboard"), /one of/);
});

test("a value can't carry a second config line", () => {
  assert.throws(() => checkField(f("startdate"), "now\nargs: -foo", "startdate"), /characters/);
});

test("a packed value is written from its parts, and a part can't smuggle another part in", () => {
  const audio = f("audio0");
  assert.ok(audio.parts);
  assert.equal(checkField(audio, { device: "ich9-intel-hda", driver: "none" }, "audio0"), "device=ich9-intel-hda,driver=none");
  assert.throws(() => checkField(audio, { device: "ich9-intel-hda,driver=spice" }, "audio0"), SchemaError);
  assert.throws(() => checkField(audio, { device: "ich9-intel-hda", nope: "1" }, "audio0"), /no part called nope/);
  assert.throws(() => checkField(audio, "device=ich9-intel-hda", "audio0"), /isn't valid/);
  // A part Proxmox requires can't be left out when the others are set.
  assert.throws(() => checkField(audio, { driver: "spice" }, "audio0"), /needs device/);
  // A free-text part (Proxmox's own all carry a pattern or format today) still can't start another part.
  const loose: SchemaField = { description: "", type: "string", parts: { label: { description: "", type: "string" }, mode: { description: "", type: "string", optional: 1 } } };
  assert.equal(checkField(loose, { label: "a b" }, "loose"), "label=a b");
  assert.throws(() => checkField(loose, { label: "a,mode=evil" }, "loose"), /characters/);
  assert.throws(() => checkField(loose, { label: "a=b" }, "loose"), /characters/);
});

test("a field with a format BossMox doesn't know is refused, not passed through", () => {
  const made: SchemaField = { description: "", type: "string", format: "pve-made-up" };
  assert.equal(checkable(made), false);
  assert.throws(() => checkField(made, "x", "made"), /can't check/);
});

test("Advanced never offers a left-out field, a numbered device, or one it can't check", () => {
  for (const kind of ["qemu", "lxc"] as const) {
    const names = advancedFields(kind).map(([n]) => n);
    assert.ok(names.length > 0);
    for (const n of names) {
      assert.ok(!LEFT_OUT[kind].has(n), n);
      assert.ok(!n.endsWith("[n]"), n);
    }
  }
  for (const n of ["args", "hookscript", "template", "digest", "delete"]) assert.ok(LEFT_OUT.qemu.has(n), n);
  for (const n of ["hookscript", "entrypoint", "unprivileged"]) assert.ok(LEFT_OUT.lxc.has(n), n);
});

test("Advanced changes: only offered fields get through; empty goes back to Proxmox's default", () => {
  assert.deepEqual(advancedChanges("qemu", { cpuunits: 300, localtime: "" }), { form: { cpuunits: "300" }, remove: ["localtime"] });
  assert.throws(() => advancedChanges("qemu", { args: "-device foo" }), /can't be changed here/);
  assert.throws(() => advancedChanges("qemu", { hookscript: "local:snippets/x.sh" }), /can't be changed here/);
  assert.throws(() => advancedChanges("lxc", { mp0: "/x" }), /can't be changed here/);
  assert.throws(() => advancedChanges("qemu", { constructor: 1 }), /can't be changed here/);
});

test("a guest's Advanced values are read back, packed ones as their parts", async () => {
  const { advancedValues } = await import("../src/guest-advanced.js");
  const values = advancedValues("qemu", { cpuunits: 200, audio0: "device=ich9-intel-hda,driver=spice", args: "-foo", name: "web" });
  assert.deepEqual(values, { cpuunits: "200", audio0: { device: "ich9-intel-hda", driver: "spice" } });
});

test("settings: hand-written and Advanced changes go in one request, deletes merged", async () => {
  const { settingsForm } = await import("../src/guest-settings.js");
  const form = settingsForm("qemu", { cores: 2, localtime: 1 }, { cores: 4 }, { cpuunits: 300, localtime: "" }, false);
  assert.equal(form.cores, "4");
  assert.equal(form.cpuunits, "300");
  assert.equal(form.delete, "localtime");
  assert.deepEqual(settingsForm("qemu", {}, {}, { keyboard: "de" }, false), { keyboard: "de" });
  assert.throws(() => settingsForm("qemu", {}, {}, {}, false), /Nothing changed/);
  assert.throws(() => settingsForm("qemu", {}, {}, { args: "-x" }, false), /can't be changed here/);
});

test("Proxmox's Perl patterns: the three forms it uses are translated, nothing else is touched", async () => {
  const { perlToJs } = await import("../src/schema-check.js");
  assert.equal(perlToJs("(?^:^[0-9A-Fa-f]{4}$)"), "(?:^[0-9A-Fa-f]{4}$)");
  assert.equal(perlToJs(String.raw`(?^:[^\x00-\x1F]+\z)`), String.raw`(?:[^\x00-\x1F]+$)`);
  assert.equal(perlToJs(String.raw`[A-Za-z0-9\-_\s]{,8}`), String.raw`[A-Za-z0-9\-_\s]{0,8}`);
  assert.equal(perlToJs("(discard|lazytime|noatime)"), "(discard|lazytime|noatime)");
});

test("a mapping's list of per-node devices: each entry checked, written in Proxmox's form", async () => {
  const { checkList } = await import("../src/schema-check.js");
  const map = fieldsOf(PVE_SCHEMA, "POST /cluster/mapping/usb").map as SchemaField;
  assert.deepEqual(
    checkList(
      map,
      [
        { node: "n1", id: "0781:5581" },
        { node: "n2", id: "0781:5581", path: "1-2" },
      ],
      "map",
    ),
    ["id=0781:5581,node=n1", "id=0781:5581,node=n2,path=1-2"],
  );
  assert.throws(() => checkList(map, [{ node: "n1", id: "nope" }], "map"), /isn't valid/);
  assert.throws(() => checkList(map, [{ node: "n1" }], "map"), /needs id/);
  assert.throws(() => checkList(map, "node=n1,id=0781:5581", "map"), /isn't valid/);
});

test("Advanced offers exactly this list: a schema refresh that adds a field fails here until someone decides", () => {
  const offered = (kind: "qemu" | "lxc") =>
    advancedFields(kind)
      .map(([n]) => n)
      .sort();
  assert.deepEqual(offered("qemu"), [
    "affinity",
    "allow-ksm",
    "amd-sev",
    "audio0",
    "autostart",
    "cpuunits",
    "freeze",
    "hotplug",
    "hugepages",
    "intel-tdx",
    "ivshmem",
    "keephugepages",
    "keyboard",
    "localtime",
    "migrate_downtime",
    "migrate_speed",
    "reboot",
    "rng0",
    "shares",
    "spice_enhancements",
    "startdate",
    "tdf",
    "vcpus",
    "vmstatestorage",
    "watchdog",
  ]);
  assert.deepEqual(offered("lxc"), ["cmode", "console", "cpuunits", "debug", "timezone", "tty"]);
  // Proxmox's old name for sockets got around the Settings screen's limit.
  assert.ok(LEFT_OUT.qemu.has("smp"));
});

test("numbers as typed: no hex, no exponent, nothing JavaScript would write as 1e+21", () => {
  const speed = f("migrate_speed");
  assert.equal(checkField(speed, "100", "migrate_speed"), "100");
  assert.throws(() => checkField(f("cpuunits"), "0x10", "cpuunits"), /whole number/);
  assert.throws(() => checkField(f("cpuunits"), "1e3", "cpuunits"), /whole number/);
  assert.throws(() => checkField(f("vcpus"), 1e21, "vcpus"), /out of range|whole number/);
  // A fraction field given a number JavaScript writes with an exponent is refused, not sent as "1e+21".
  assert.throws(() => checkField(f("migrate_downtime"), 1e21, "migrate_downtime"), /out of range/);
  assert.throws(() => checkField(f("migrate_downtime"), 1e-7, "migrate_downtime"), /out of range/);
});

test("invisible and direction-changing characters are refused in free text", () => {
  const plain: SchemaField = { description: "", type: "string" };
  assert.equal(checkField(plain, "a normal note", "note"), "a normal note");
  // The joiners family emoji and some scripts need are kept.
  assert.equal(checkField(plain, "family \u{1F468}\u200D\u{1F467}", "note"), "family \u{1F468}\u200D\u{1F467}");
  for (const bad of ["evil\u202Etxt.exe", "zero\u200Bwidth", "line\u2028break"]) assert.throws(() => checkField(plain, bad, "note"), /characters/);
});

test("Perl forms JavaScript would misread are refused; every pattern in the pinned schema still compiles", () => {
  for (const p of ["\\g1", "\\a", "\\p{L}+", "\\Qa.b\\E", "\\Afoo", "foo\\Z", "\\h+", "\\x{41}", "[[:alpha:]]+", "(?i)abc"])
    assert.equal(checkable({ description: "", type: "string", pattern: p }), false, p);
  assert.equal(checkable({ description: "", type: "string", pattern: "(?:a|b)(?=c)" }), true);
  assert.equal(checkable({ description: "", type: "string", format: "constructor" }), false);
  const patterns: string[] = [];
  const walk = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (typeof o.pattern === "string") patterns.push(o.pattern);
    for (const v of Object.values(o)) walk(v);
  };
  walk(PVE_SCHEMA);
  assert.ok(patterns.length > 10);
  for (const p of patterns) assert.equal(checkable({ description: "", type: "string", pattern: p }), true, p);
});

test("a packed field with every part empty goes back to the default; __proto__ as JSON gives it is refused", () => {
  assert.deepEqual(advancedChanges("qemu", { spice_enhancements: {} }), { form: {}, remove: ["spice_enhancements"] });
  assert.deepEqual(advancedChanges("qemu", { spice_enhancements: { foldersharing: "", videostreaming: "" } }), { form: {}, remove: ["spice_enhancements"] });
  assert.throws(() => advancedChanges("qemu", JSON.parse('{"__proto__": 1}')), /can't be changed here/);
  assert.throws(() => checkField(f("spice_enhancements"), JSON.parse('{"__proto__": "1"}'), "spice_enhancements"), SchemaError);
});

test("settings the published schema only names (0.3.8): checked from the node's own definition", () => {
  const changes = advancedChanges("qemu", {
    rng0: { source: "/dev/urandom", max_bytes: "2048" },
    watchdog: { model: "i6300esb", action: "reset" },
    "amd-sev": { type: "std", "no-debug": true },
  });
  assert.deepEqual(changes.form, { rng0: "/dev/urandom,max_bytes=2048", watchdog: "i6300esb,action=reset", "amd-sev": "std,no-debug=1" });
  assert.throws(() => advancedChanges("qemu", { rng0: { source: "/etc/shadow" } }), /one of/);
  assert.throws(() => advancedChanges("qemu", { watchdog: { action: "explode" } }), /one of/);
  assert.throws(() => advancedChanges("qemu", { smbios1: { serial: "QUJD" } }), /can't be changed here/);
  // The CPU line's type is checked by Proxmox's own code, so the whole line can't be written from parts (review 0.3.8);
  // its flags and the rest still change in place: a pattern written with Perl's (?^u: groups, which compiles.
  const cpu = f("cpu");
  assert.throws(() => checkField(cpu, { cputype: "anything at all", flags: "+aes" }, "cpu"), /can't check/);
  assert.equal(changeParts(cpu, "host", { flags: "+aes;-pcid" }, ["flags", "phys-bits"], "cpu"), "host,flags=+aes;-pcid");
  assert.throws(() => changeParts(cpu, "host", { flags: "+aes;rm -rf" }, ["flags"], "cpu"), /isn't valid|characters/);
  assert.equal(changeParts(cpu, "host", { "phys-bits": "host" }, ["phys-bits"], "cpu"), "host,phys-bits=host");
  assert.throws(() => changeParts(cpu, "host", { "phys-bits": "99" }, ["phys-bits"], "cpu"), /isn't valid/);
});
