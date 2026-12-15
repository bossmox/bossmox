import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "../src/auth.js";
import { createSeveral, type SeveralJob } from "../src/several.js";

const who = { username: "admin@pve" } as Session;
const GUESTS = [
  { id: 101, node: "n1", type: "qemu" as const, name: "web", running: true },
  { id: 102, node: "n2", type: "qemu" as const, name: "db", running: false },
  { id: 103, node: "n1", type: "lxc" as const, name: "cache", running: true },
  { id: 104, node: "n2", type: "qemu" as const, name: "old", running: false, hibernated: true },
  { id: 105, node: "n1", type: "qemu" as const, name: "tpl", running: false, template: true },
];

function setup(opts: { busy?: string | null; failOn?: number; slowGuests?: boolean } = {}) {
  const posted: string[] = [];
  const forms: string[] = [];
  const several = createSeveral({
    guests: async () => {
      if (opts.slowGuests) await new Promise((r) => setTimeout(r, 5));
      return GUESTS;
    },
    post: async (path, _who, form) => {
      posted.push(path);
      forms.push(`${path} ${JSON.stringify(form)}`);
      return `UPID:${path}`;
    },
    finishTask: async (_node, upid) => {
      if (opts.failOn && upid.includes(`/${opts.failOn}/`)) throw new Error("Proxmox stopped: guest refused");
    },
    busy: () => opts.busy ?? null,
    now: () => 1,
  });
  return { several, posted, forms };
}
async function done(job: SeveralJob) {
  for (let i = 0; i < 50 && job.finished === null; i++) await new Promise((r) => setTimeout(r, 1));
  assert.notEqual(job.finished, null, "the job finished");
  return job;
}

test("start: only the guests that are off are started; the rest say why", async () => {
  const { several, posted } = setup();
  const job = await done(await several.start(who, "start", [101, 102, 104, 105, 999], [102, 104]));
  assert.deepEqual(posted.sort(), ["/nodes/n2/qemu/102/status/start", "/nodes/n2/qemu/104/status/start"]);
  assert.deepEqual(
    job.guests.map((g) => [g.id, g.state, g.why ?? ""]),
    [
      [101, "skipped", "already running"],
      [102, "done", ""],
      [104, "done", ""],
      [105, "skipped", "a template"],
      [999, "skipped", "not found, or you can't see it"],
    ],
  );
});

test("pause and hibernate are for VMs only; resume starts a hibernated VM", async () => {
  const { several, posted, forms } = setup();
  const paused = await done(await several.start(who, "suspend", [101, 103], [101]));
  assert.deepEqual(
    paused.guests.map((g) => g.state),
    ["done", "skipped"],
  );
  assert.equal(paused.guests[1]?.why, "VMs only");
  await done(await several.start(who, "resume", [104], [104]));
  await done(await several.start(who, "hibernate", [101], [101]));
  assert.equal(forms.at(-1), '/nodes/n1/qemu/101/status/suspend {"todisk":"1"}');
  assert.deepEqual(posted, ["/nodes/n1/qemu/101/status/suspend", "/nodes/n2/qemu/104/status/start", "/nodes/n1/qemu/101/status/suspend"]);
});

test("a failure is that guest's line, not the whole job's", async () => {
  const { several } = setup({ failOn: 101 });
  const job = await done(await several.start(who, "shutdown", [101, 103], [101, 103]));
  assert.deepEqual(
    job.guests.map((g) => [g.id, g.state]),
    [
      [101, "failed"],
      [103, "done"],
    ],
  );
  assert.match(job.guests[0]?.why ?? "", /guest refused/);
});

test("refused: guests that weren't the ones confirmed, a bad list, an unknown action, a busy cluster, a second job", async () => {
  const { several, posted } = setup();
  // The dialog named one guest; the server would act on two: the guests changed, nothing is sent.
  await assert.rejects(several.start(who, "start", [102, 104], [102]), /changed since you looked/);
  // Same count, other guest: the dialog said web, the server would start db. Refused too.
  await assert.rejects(several.start(who, "start", [101, 102], [101]), /changed since you looked/);
  await assert.rejects(several.start(who, "start", [102, 104], 2), /confirmed/);
  await assert.rejects(several.start(who, "start", [102], [102, 999]), /confirmed/);
  await assert.rejects(several.start(who, "start", [101], []), /confirmed/);
  await assert.rejects(several.start(who, "start", [102, 102], [102]), /isn't valid/);
  await assert.rejects(several.start(who, "start", ["102"], [102]), /isn't valid/);
  await assert.rejects(several.start(who, "stop", [102], [102]), /isn't valid/);
  await assert.rejects(several.start(who, "migrate", [102], [102]), /isn't valid/);
  await assert.rejects(setup({ busy: "A run is going." }).several.start(who, "start", [102], [102]), /A run is going/);
  const first = await several.start(who, "start", [102], [102]);
  await assert.rejects(several.start(who, "start", [104], [104]), /already being worked on/);
  await done(first);
  assert.deepEqual(posted, ["/nodes/n2/qemu/102/status/start"]);
});

test("the job is shown to whoever started it and to root only", async () => {
  const { several } = setup();
  await done(await several.start(who, "start", [102], [102]));
  assert.ok(several.current(who));
  assert.equal(several.current({ username: "other@pve" } as Session), null);
  assert.ok(several.current({ username: "root@pam" } as Session));
});

test("start order is kept: lowest first going up, unordered guests last; reversed going down", async () => {
  const ordered = [
    { id: 201, node: "n1", type: "qemu" as const, name: "app", running: false, startOrder: 2 },
    { id: 202, node: "n1", type: "qemu" as const, name: "db", running: false, startOrder: 1 },
    { id: 203, node: "n1", type: "qemu" as const, name: "misc", running: false },
  ];
  const run = async (what: string, running: boolean) => {
    const posted: string[] = [];
    const several = createSeveral({
      guests: async () => ordered.map((g) => ({ ...g, running })),
      post: async (path) => {
        posted.push(path.split("/")[4] ?? "");
        return path;
      },
      finishTask: async () => {},
      busy: () => null,
      now: () => 1,
    });
    await done(await several.start(who, what, [201, 202, 203], [201, 202, 203]));
    return posted;
  };
  assert.deepEqual(await run("start", false), ["202", "201", "203"]);
  assert.deepEqual(await run("shutdown", true), ["203", "201", "202"]);
});

test("someone who signs out part way: the guests not yet started are skipped, not sent on their old login", async () => {
  const session = { username: "admin@pve" } as Session;
  const posted: string[] = [];
  const several = createSeveral({
    guests: async () => GUESTS.map((g) => ({ ...g, running: true, template: false, type: "qemu" as const })),
    post: async (path) => {
      posted.push(path);
      session.ended = true; // signed out while the first ones were being worked on
      return path;
    },
    finishTask: async () => {},
    busy: () => null,
    now: () => 1,
  });
  const job = await done(await several.start(session, "shutdown", [101, 102, 103, 104, 105], [101, 102, 103, 104, 105]));
  // The sign-out landed with the first one sent: the other four never are.
  assert.equal(posted.length, 1);
  assert.deepEqual(
    job.guests.filter((g) => g.state === "skipped").map((g) => g.why),
    Array(4).fill("you signed out"),
  );
});

test("two starts at the same moment: one runs, the other is refused; other cluster actions see it going", async () => {
  const { several } = setup({ slowGuests: true });
  const a = several.start(who, "start", [102], [102]);
  assert.match(several.running() ?? "", /several guests/);
  await assert.rejects(several.start(who, "start", [104], [104]), /already being worked on/);
  const job = await a;
  assert.equal(several.session(), who);
  await done(job);
  assert.equal(several.running(), null);
  assert.equal(several.session(), null);
});

test("the page and the server agree on which guests an action skips, for every action and guest state", async () => {
  const { pathToFileURL } = await import("node:url");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public", "features", "several-rules.js");
  const page = (await import(pathToFileURL(file).href)) as { severalSkip(what: string, g: object): string | null };
  const { severalSkip, SEVERAL_ACTIONS } = await import("../src/several.js");
  let checked = 0;
  for (const what of SEVERAL_ACTIONS)
    for (const type of ["qemu", "lxc"] as const)
      for (const running of [true, false])
        for (const paused of [true, false])
          for (const hibernated of [true, false])
            for (const template of [true, false]) {
              const g = { type, running, paused, hibernated, template };
              assert.equal(page.severalSkip(what, g), severalSkip(what, g), `${what} ${JSON.stringify(g)}`);
              checked++;
            }
  assert.equal(checked, SEVERAL_ACTIONS.length * 32);
});
