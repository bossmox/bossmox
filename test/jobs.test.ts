import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AuthError, type Session } from "../src/auth.js";
import { createJobs, roomRefusalLine, type JobsContext } from "../src/jobs.js";
import { PveError } from "../src/pve.js";
import { writeRun, type Run } from "../src/run.js";

/**
 * A fake three-node cluster for the move and run logic (review #61). Each test starts from this and changes what
 * it needs. It answers the Proxmox paths jobs.ts reads; a write is recorded and answered with a task.
 */
interface Guest {
  id: number;
  name: string;
  node: string;
  type?: "qemu" | "lxc";
  running?: boolean;
  config?: Record<string, unknown>;
  /** What the running VM really has (`config?current=1`), when it differs from `config` (waiting changes). */
  live?: Record<string, unknown>;
  pending?: { key: string; value?: string; pending?: string }[];
  /** Proxmox's move check; a function sees the writes so far, to answer differently after an eject. */
  migrate?: Record<string, unknown> | ((writes: string[]) => Record<string, unknown>);
}
function cluster(
  opts: {
    nodes?: string[];
    guests?: Guest[];
    quorate?: boolean;
    qdevice?: Record<string, unknown>;
    ha?: string[];
    offline?: string[];
    maintenance?: string[];
    updates?: Record<string, number>;
    kernel?: string[];
    noHaStatus?: boolean;
    noQdevice?: boolean;
    seesNodes?: string[];
    aptFails?: string[];
    limitedGuests?: boolean;
    brokenRepos?: string[];
  } = {},
) {
  const nodes = opts.nodes ?? ["n1", "n2", "n3"];
  const guests: Guest[] = opts.guests ?? [
    { id: 100, name: "web", node: "n1" },
    { id: 101, name: "db", node: "n1" },
  ];
  const GB = 1024 ** 3;
  const writes: string[] = [];
  const reads: string[] = [];
  const changing = new Map<number, { want: "stopped" | "running"; reads: number }>();
  const gates: Promise<void>[] = [];
  const vm = (g: Guest) => ({
    type: g.type ?? "qemu",
    vmid: g.id,
    name: g.name,
    node: g.node,
    status: g.running === false ? "stopped" : "running",
    maxmem: 2 * GB,
    mem: GB,
    maxcpu: 2,
    cpu: 0.05,
    template: 0,
  });
  const node = (n: string) => ({ type: "node", node: n, status: opts.offline?.includes(n) ? "offline" : "online", maxcpu: 8, cpu: 0.1, maxmem: 32 * GB, mem: 4 * GB });
  const storage = (n: string) => ({ type: "storage", node: n, storage: "san", status: "available", maxdisk: 1000 * GB, disk: 100 * GB, shared: 1 });
  const answer = async (p: string): Promise<unknown> => {
    for (const g of gates) await g;
    if (p === "/cluster/resources") return [...nodes.map(node), ...nodes.map(storage), ...guests.map(vm)];
    if (p === "/cluster/resources?type=vm") return guests.map(vm);
    if (p === "/cluster/resources?type=node") return nodes.filter((n) => !opts.seesNodes || opts.seesNodes.includes(n)).map(node);
    if (p === "/cluster/status") return [{ type: "cluster", quorate: opts.quorate === false ? 0 : 1 }, ...nodes.map((n) => ({ type: "node", name: n, online: 1 }))];
    if (p === "/cluster/config/qdevice") {
      if (opts.noQdevice) throw new Error("timed out");
      return opts.qdevice ?? {};
    }
    if (p === "/cluster/config/nodes") return nodes.map((n, i) => ({ node: n, ring0_addr: `10.0.0.${i + 1}`, quorum_votes: 1 }));
    if (p === "/cluster/options") return {};
    if (p === "/cluster/ha/resources") return (opts.ha ?? []).map((sid) => ({ sid }));
    if (p === "/cluster/ha/status/current") return [];
    if (p === "/access/permissions") return opts.limitedGuests ? { "/vms": { "VM.Audit": 1 }, "/vms/101": {} } : { "/vms": { "VM.Audit": 1 } };
    if (p === "/cluster/ha/status/manager_status" && opts.noHaStatus) throw new Error("403 Permission check failed");
    if (p === "/cluster/ha/status/manager_status") return { manager_status: { node_status: Object.fromEntries(nodes.map((n) => [n, opts.maintenance?.includes(n) ? "maintenance" : "online"])) } };
    let m = /^\/nodes\/([^/]+)\/network$/.exec(p);
    if (m) return [{ cidr: `10.0.0.${nodes.indexOf(m[1] as string) + 1}/24` }];
    m = /^\/nodes\/[^/]+\/(qemu|lxc)\/(\d+)\/status\/current$/.exec(p);
    if (m) {
      // A shutdown or start asked through HA: the task ends at once, the guest gets there one read later (lab 2026-12-03).
      const asked = changing.get(Number(m[2]));
      if (!asked) return { status: "running" };
      reads.push(`status ${m[2]}`);
      if (asked.reads++ < 1) return { status: asked.want === "stopped" ? "running" : "stopped" };
      return { status: asked.want };
    }
    // A move the fake started ends at once, failed, so a run in a test stops by itself and nothing is left polling.
    if (/^\/nodes\/[^/]+\/tasks\/UPID[^/]*(?:hastop|hamigrate)[^/]*\/status$/.test(p)) return { status: "stopped", exitstatus: "OK" };
    if (/^\/nodes\/[^/]+\/tasks\/UPID[^/]*\/status$/.test(p)) return { status: "stopped", exitstatus: "migration aborted" };
    if (/^\/nodes\/[^/]+\/tasks\/UPID[^/]*\/log/.test(p)) return [];
    m = /^\/nodes\/([^/]+)\/status$/.exec(p);
    if (m) return { pveversion: "pve-manager/8.4.21/abc", cpuinfo: { model: "cpu", cpus: 8 }, cpu: 0.1, uptime: 1000 };
    m = /^\/nodes\/([^/]+)\/(qemu|lxc)\/(\d+)\/(config|snapshot|migrate|pending)(\?current=1)?$/.exec(p);
    if (m) {
      const g = guests.find((x) => x.id === Number(m?.[3]));
      const base = { scsi0: `san:vm-${m[3]}-disk-0,size=10G`, net0: `virtio=BC:24:11:00:00:${m[3]},bridge=vmbr0` };
      if (m[4] === "config") return { ...base, ...(m[5] && g?.live ? g.live : (g?.config ?? {})) };
      if (m[4] === "snapshot") return [{ name: "current" }];
      if (m[4] === "pending") return g?.pending ?? [];
      return typeof g?.migrate === "function" ? g.migrate(writes) : (g?.migrate ?? {});
    }
    if (/^\/nodes\/[^/]+\/tasks\?source=active$/.test(p)) return [];
    const repos = /^\/nodes\/([^/]+)\/apt\/repositories$/.exec(p);
    if (repos)
      return opts.brokenRepos?.includes(repos[1] as string) ? { files: [], infos: [], errors: [{ path: "/etc/apt/sources.list.d/x.sources", error: "parse error" }] } : { files: [], infos: [] };
    m = /^\/nodes\/([^/]+)\/apt\/update$/.exec(p);
    if (m && opts.aptFails?.includes(m[1] as string)) throw new Error("timed out");
    if (m)
      return Array.from({ length: opts.updates?.[m[1] as string] ?? 0 }, (_, i) => ({
        Package: i === 0 && opts.kernel?.includes(m?.[1] as string) ? "proxmox-kernel-6.8" : `tool${i}`,
        OldVersion: "1",
        Version: "2",
      }));
    throw new Error(`fake Proxmox: no answer for ${p}`);
  };
  const dir = mkdtempSync(join(process.cwd(), "jobs-test-"));
  const ctx: JobsContext = {
    pve: {
      get: (p: string) => answer(p) as never,
      post: async (p: string) => {
        writes.push(`POST ${p}`);
        const m = /\/(\d+)\/status\/(shutdown|start)$/.exec(p);
        if (m) {
          changing.set(Number(m[1]), { want: m[2] === "shutdown" ? "stopped" : "running", reads: 0 });
          return "UPID:n1:0:0:0:hastop:1:root@pam:" as never;
        }
        return "UPID:n1:0:0:0:x:1:root@pam:" as never;
      },
      put: async (p: string) => {
        writes.push(`PUT ${p}`);
        return null as never;
      },
    },
    preferences: () => ({ backupsElsewhere: false, updateCheck: false, keepFreePct: 10 }),
    loadOverview: async () => ({ nodes: nodes.map((n) => ({ name: n, online: true })), vms: [] }) as never,
    audit: () => {},
    jobEnded: () => {},
    shell: () => ({ pveUrl: new URL("https://10.0.0.1:8006") }),
    movesFile: join(dir, "moves.json"),
    runsFile: join(dir, "runs.json"),
    macs: () => new Set(),
  };
  return {
    jobs: createJobs(ctx),
    ctx,
    guests,
    writes,
    reads,
    /** Holds every Proxmox answer until the returned function is called, to catch something mid-flight. */
    hold: () => {
      let open = () => {};
      gates.push(
        new Promise<void>((r) => {
          open = r;
        }),
      );
      return () => open();
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}
const person = { username: "root@pam", ticket: "t", expiresAt: Date.now() + 12 * 60 * 60 * 1000 } as unknown as Session;

test("the run planner lists each running guest on the node with where it would go", async () => {
  const c = cluster();
  try {
    const plan = await c.jobs.runPlan("t", "restart", "n1");
    assert.deepEqual(plan.blocked, []);
    const n1 = plan.nodes[0]!;
    assert.equal(n1.name, "n1");
    assert.deepEqual(
      n1.vms.map((v) => [v.name, v.choice, v.canMove]),
      [
        ["db", "move", true],
        ["web", "move", true],
      ],
    );
    assert.ok(n1.vms.every((v) => v.to === "n2" || v.to === "n3"));
  } finally {
    c.done();
  }
});

test("a move job can't start while a run is still planning (#45)", async () => {
  // A two-vote cluster with an HA guest, so the run is refused once it has planned and nothing keeps running after.
  const c = cluster({ nodes: ["n1", "n2"], ha: ["vm:101"] });
  try {
    const release = c.hold();
    const run = c.jobs.startRun(person, "restart", "n1", true, {});
    // The run is planning: it has claimed the cluster but hasn't asked Proxmox anything back yet.
    await assert.rejects(
      c.jobs.startMoveJob(person, async () => null),
      (e: Error & { status?: number }) => e.status === 409,
    );
    release();
    await assert.rejects(run, /only 2 votes/);
    // And once the run has finished planning (refused here), moves can start again.
    assert.equal(await c.jobs.startMoveJob(person, async () => null), null);
  } finally {
    c.done();
  }
});

test("BossMox in a container recognises itself and won't run on its node; in a VM it moves itself (#46)", async () => {
  const mine = "bc:24:11:aa:bb:cc";
  const guests = [
    { id: 200, name: "bossmox", node: "n1", type: "lxc" as const, config: { net0: `name=eth0,bridge=vmbr0,hwaddr=${mine.toUpperCase()},ip=dhcp` } },
    { id: 101, name: "db", node: "n1" },
  ];
  const c = cluster({ guests });
  c.ctx.macs = () => new Set([mine]);
  try {
    const plan = await createJobs(c.ctx).runPlan("t", "restart", "n1");
    assert.equal(plan.nodes[0]!.vms.find((v) => v.name === "bossmox")!.self, true);
    assert.match(plan.blocked.join(" "), /BossMox runs in the container bossmox on n1/);
    await assert.rejects(createJobs(c.ctx).startRun(person, "restart", "n1", true, {}), /container bossmox/);
    assert.equal(c.writes.length, 0, "nothing was shut down or moved");
  } finally {
    c.done();
  }
  const v = cluster({ guests: [{ id: 300, name: "bossmox", node: "n1", config: { net0: `virtio=${mine.toUpperCase()},bridge=vmbr0` } }] });
  v.ctx.macs = () => new Set([mine]);
  try {
    const plan = await createJobs(v.ctx).runPlan("t", "restart", "n1");
    assert.deepEqual(plan.blocked, [], "a VM moves live, so the run can go");
    assert.equal(plan.nodes[0]!.vms[0]!.self, true);
  } finally {
    v.done();
  }
});

test("on two votes a run won't restart a node while HA looks after guests; a connected tie-breaker lets it go (#43, #51)", async () => {
  const two = (qdevice?: Record<string, unknown>) => cluster({ nodes: ["n1", "n2"], ha: ["vm:101"], ...(qdevice ? { qdevice } : {}) });
  for (const [why, q] of [
    ["no tie-breaker", undefined],
    ["a tie-breaker that isn't connected", { State: "Disconnected" }],
  ] as const) {
    const c = two(q);
    try {
      const plan = await c.jobs.runPlan("t", "restart", "n1");
      assert.match(plan.blocked.join(" "), /only 2 votes, and HA looks after one guest/, why);
      assert.equal(plan.keepsMajority, false, why);
      await assert.rejects(c.jobs.startRun(person, "restart", "n1", true, {}), /only 2 votes/, why);
      assert.equal(c.writes.length, 0, `nothing was touched (${why})`);
    } finally {
      c.done();
    }
  }
  const ok = two({ State: "Connected" });
  try {
    const plan = await ok.jobs.runPlan("t", "restart", "n1");
    assert.equal(plan.votes, 3);
    assert.deepEqual(plan.blocked, []);
  } finally {
    ok.done();
  }
  const noHa = cluster({ nodes: ["n1", "n2"] });
  try {
    assert.deepEqual((await noHa.jobs.runPlan("t", "restart", "n1")).blocked, [], "without HA guests nothing fences, so two votes are allowed");
  } finally {
    noHa.done();
  }
});

test("a run that's refused never ejects the discs chosen to come out (#48)", async () => {
  // db has a disc from the node's own storage, so it can only move once the disc is out. The person chose Eject,
  // but the cluster is too full for it to move, so the run is refused, and the disc has to still be in.
  const c = cluster({ guests: [{ id: 101, name: "db", node: "n1", config: { ide2: "local:iso/setup.iso,media=cdrom" } }] });
  c.ctx.preferences = () => ({ backupsElsewhere: false, updateCheck: false, keepFreePct: 95 });
  try {
    await assert.rejects(createJobs(c.ctx).startRun(person, "restart", "n1", true, { 101: "eject" }), /Choose Shut down for it, or lower Keep free/);
    assert.deepEqual(c.writes, [], "nothing was ejected");
  } finally {
    c.done();
  }
});

test("a run isn't started on a sign-in that would end before a long update could finish (#59)", async () => {
  const c = cluster();
  try {
    const late = { ...person, expiresAt: Date.now() + 30 * 60 * 1000 } as Session;
    await assert.rejects(c.jobs.startRun(late, "restart", "n1", true, {}), /Your sign-in ends in 30 minutes/);
    assert.equal(c.writes.length, 0);
  } finally {
    c.done();
  }
});

test("when Proxmox won't say how many votes or which guests HA looks after, a restart is refused (review 2)", async () => {
  const c = cluster({ nodes: ["n1", "n2"], ha: ["vm:101"] });
  const get = c.ctx.pve.get;
  c.ctx.pve.get = ((p: string, t?: string) => (p === "/cluster/ha/resources" ? Promise.reject(new Error("403")) : get(p, t))) as typeof get;
  try {
    const plan = await createJobs(c.ctx).runPlan("t", "restart", "n1");
    assert.match(plan.blocked.join(" "), /couldn't read the cluster's votes or which guests HA looks after/);
  } finally {
    c.done();
  }
});

test("runs and moves wait while a node is upgrading on its own (review 2026-11-16)", async () => {
  const c = cluster();
  try {
    c.ctx.upgrading = () => "n2";
    const jobs = createJobs(c.ctx);
    await assert.rejects(jobs.startRun(person, "restart", "n1", true, {}), /upgrading n2/);
    await assert.rejects(
      jobs.startMoveJob(person, async () => null),
      /upgrading n2/,
    );
    assert.equal(jobs.busy(), null);
  } finally {
    c.done();
  }
});

test("Upgrade this node plans the same run cut to that node, and refuses a node not waiting for it (ADR 0044)", async () => {
  const c = cluster();
  c.ctx.upgrade = {
    plan: async () => [
      { name: "n1", version: "8.4.21", to: 9, finishing: false },
      { name: "n2", version: "8.4.21", to: 9, finishing: false },
    ],
    run: async () => {
      throw new Error("not in this test");
    },
  } as never;
  try {
    const jobs = createJobs(c.ctx);
    const all = await jobs.runPlan(person, "upgrade", "");
    assert.deepEqual(
      all.nodes.map((n) => n.name),
      ["n1", "n2"],
    );
    const one = await jobs.runPlan(person, "upgrade", "", [], "n2");
    assert.deepEqual(
      one.nodes.map((n) => [n.name, n.restart, n.upgrade?.to]),
      [["n2", true, 9]],
    );
    assert.deepEqual(one.blocked, [], "the same checks ran and passed");
    await assert.rejects(jobs.runPlan(person, "upgrade", "", [], "n3"), /n3 isn't waiting for the upgrade/);
    await assert.rejects(jobs.runPlan(person, "restart", "n1", [], "n1"), /Only an upgrade or an update can be run for one node/);
    await assert.rejects(jobs.startRun(person, "upgrade", "", true, {}, "n3"), /n3 isn't waiting for the upgrade/);
  } finally {
    c.done();
  }
});

test("BossMox's own guest is found among a node's moves by its network card; an unreadable one refuses (Empty this node)", async () => {
  const c = cluster({
    guests: [
      { id: 100, name: "web", node: "n1" },
      { id: 101, name: "bossmox", node: "n1", type: "lxc" },
    ],
  });
  c.ctx.macs = () => new Set(["bc:24:11:00:00:101"]);
  const real = c.ctx.pve.get;
  c.ctx.pve.get = ((p: string, t: string) => (p.includes("/999/") ? Promise.reject(new Error("403")) : real(p, t))) as never;
  try {
    const jobs = createJobs(c.ctx);
    const moves = [
      { id: 100, name: "web", type: "qemu" as const, target: "n2" },
      { id: 101, name: "bossmox", type: "lxc" as const, target: "n2" },
    ];
    assert.equal((await jobs.selfGuest("t", "n1", moves))?.name, "bossmox");
    assert.equal(await jobs.selfGuest("t", "n1", moves.slice(0, 1)), null);
    await assert.rejects(jobs.selfGuest("t", "n1", [{ id: 999, name: "ghost", type: "qemu", target: "n2" }]), /couldn't read ghost's settings/);
  } finally {
    c.done();
  }
});

test("a run's own Keep free plans its moves, and the saved setting stays as it was (ADR 0044)", async () => {
  const c = cluster();
  try {
    const jobs = createJobs(c.ctx);
    assert.equal((await jobs.runPlan("t", "restart", "n1")).keepFreePct, 10, "the saved setting by default");
    assert.equal((await jobs.runPlan("t", "restart", "n1", [], "", 25)).keepFreePct, 25, "this run's own value");
    assert.equal(c.ctx.preferences().keepFreePct, 10, "nothing saved");
  } finally {
    c.done();
  }
});

test("while a run with its own Keep free goes, other planning still uses the saved setting (review 0.3.2, Gemini H2)", async () => {
  const c = cluster();
  try {
    const jobs = createJobs(c.ctx);
    const release = c.hold();
    const started = jobs.startRun(person, "restart", "n1", true, {}, "", 25);
    release();
    await started;
    assert.equal(jobs.currentRun?.keepFreePct, 25, "the run carries its own value");
    assert.equal((await jobs.runPlan("t", "restart", "n2")).keepFreePct, 10, "another plan, during the run, gets the saved setting");
    assert.equal((await jobs.planEvacuation("t", "n2")).keepFreePct, 10, "and so does a move or HA's check");
    // Stop the run and let it end, so nothing is still writing when the test's folder goes.
    if (jobs.currentRun) jobs.currentRun.stop = "test over";
    for (let i = 0; i < 200 && jobs.currentRun?.running; i++) await new Promise((r) => setTimeout(r, 10));
  } finally {
    c.done();
  }
});

test("a guest whose settings can't be read is never quietly planned for a shut down: it could be BossMox (review 0.3.2, R12)", async () => {
  const c = cluster();
  const real = c.ctx.pve.get;
  c.ctx.pve.get = ((p: string, t: string) => (p.includes("/qemu/101/config") ? Promise.reject(new Error("403")) : real(p, t))) as never;
  try {
    const outcome = await createJobs(c.ctx)
      .runPlan("t", "restart", "n1")
      .then(
        (plan) => ({ refused: plan.blocked.some((b) => /couldn't read the settings of db/.test(b)), plan }),
        () => ({ refused: true, plan: null }),
      );
    assert.ok(outcome.refused, "the plan is refused, never offered with db shut down as if it weren't BossMox");
  } finally {
    c.done();
  }
});

test("a disc in the running VM's drive blocks its move even when a waiting change shows the drive empty (ADR 0045, A3)", async () => {
  // Maverick, 2026-12-03: plain `config` showed the drive empty (a waiting change), the running VM still had the ISO.
  const c = cluster({
    guests: [
      {
        id: 101,
        name: "db",
        node: "n1",
        config: { ide0: "none,media=cdrom" },
        live: { ide0: "local:iso/setup.iso,media=cdrom" },
        migrate: { local_disks: [{ volid: "local:iso/setup.iso", cdrom: 1, drivename: "ide0", is_attached: 1 }] },
      },
    ],
  });
  try {
    const plan = await c.jobs.runPlan("t", "restart", "n1");
    const db = plan.nodes[0]?.vms.find((v) => v.id === 101);
    assert.deepEqual(db?.discSlots, ["ide0"], "offered Eject for the drive that really has the disc");
  } finally {
    c.done();
  }
});

test("a disc that's still in after the eject stops the run before anything moves, and says where it is (ADR 0045, A3)", async () => {
  const stillIn = { local_disks: [{ volid: "local:iso/setup.iso", cdrom: 1, drivename: "ide2", is_attached: 1 }] };
  const c = cluster({ guests: [{ id: 101, name: "db", node: "n1", config: { ide2: "local:iso/setup.iso,media=cdrom" }, migrate: stillIn }] });
  try {
    await assert.rejects(createJobs(c.ctx).startRun(person, "restart", "n1", true, { 101: "eject" }), (err: Error) => {
      assert.match(err.message, /db's disc didn't come out: local:iso\/setup\.iso is still in its drive while it runs/);
      // The run never started, so the disc taken out goes back in, and the message says so (review 0.3.7).
      assert.match(err.message, /Nothing was moved\. The discs taken out were put back \(db\)\./);
      return true;
    });
    assert.deepEqual(c.writes, ["PUT /nodes/n1/qemu/101/config", "PUT /nodes/n1/qemu/101/config"], "the eject, the disc back, and no move");
  } finally {
    c.done();
  }
});

test("a disc only in a waiting change is dropped from that change, then read back (ADR 0045, A3)", async () => {
  const c = cluster({
    guests: [
      {
        id: 101,
        name: "db",
        node: "n1",
        config: { ide2: "local:iso/setup.iso,media=cdrom" },
        live: {},
        pending: [{ key: "ide2", pending: "local:iso/setup.iso,media=cdrom" }],
        migrate: (w) => (w.length ? { local_disks: [] } : { local_disks: [{ volid: "local:iso/setup.iso", cdrom: 1, drivename: "ide2", referenced_in_pending: 1 }] }),
      },
    ],
  });
  const puts: unknown[] = [];
  // The eject is all this test needs: the request is recorded, then refused, so no run starts behind the test.
  c.ctx.pve.put = (async (_p: string, _s: unknown, form: unknown) => {
    puts.push(form);
    throw new Error("stop here");
  }) as never;
  try {
    await assert.rejects(c.jobs.startRun(person, "restart", "n1", true, { 101: "eject" }), /stop here/);
    assert.deepEqual(puts, [{ revert: "ide2" }]);
  } finally {
    c.done();
  }
});

test("the room check's refusals go to BossMox's log, once per 10 minutes for the same refusal (ADR 0045, A6)", async () => {
  const c = cluster();
  const lines: string[] = [];
  c.ctx.log = (l) => lines.push(l);
  try {
    const jobs = createJobs(c.ctx);
    await jobs.runPlan(person, "restart", "n1", [], "", 95);
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.match(lines[0] ?? "", /^Room check on n1 \(Keep free 95%, asked by root@pam\) refused 2: /);
    assert.match(lines[0] ?? "", /: db \(2 GB memory\) has nowhere to go: .* \| web \(2 GB memory\) has nowhere to go/);
    assert.match(lines[0] ?? "", /Room: n2 has .* free, .* after, keeps /);
    await jobs.runPlan(person, "restart", "n1", [], "", 95);
    assert.equal(lines.length, 1, "the same refusal on the next refresh isn't written again");
    await jobs.runPlan(person, "restart", "n1", [], "", 90);
    assert.equal(lines.length, 2, "another Keep free is another refusal");
    await jobs.runPlan(person, "restart", "n1", [], "", 10);
    assert.equal(lines.length, 2, "nothing refused, nothing written");
  } finally {
    c.done();
  }
});

test("a guest name can't forge a log line (ADR 0045, A6)", () => {
  const nl = String.fromCharCode(10);
  const line = roomRefusalLine("n1", 5, "root@pam", [{ name: `evil${nl}Room check on n2 refused 0`, why: "no room" }], []);
  assert.equal(line.includes(nl), false);
  assert.match(line, /evil\?Room check on n2/);
});

test("BossMox's own guest among the ones away is found on the node it's on now; unreadable settings refuse (ADR 0045, A7, R12)", async () => {
  const c = cluster({
    guests: [
      { id: 100, name: "web", node: "n2" },
      { id: 126, name: "bossmox", node: "n3" },
    ],
  });
  c.ctx.macs = () => new Set(["bc:24:11:00:00:126"]);
  const asked: string[] = [];
  const get = c.ctx.pve.get;
  c.ctx.pve.get = ((p: string, t: string) => {
    asked.push(p);
    return get(p, t);
  }) as never;
  try {
    const jobs = createJobs(c.ctx);
    const away = [
      { id: 100, name: "web", type: "qemu" as const, to: "n2" },
      { id: 126, name: "bossmox", type: "qemu" as const, to: "n3" },
    ];
    assert.equal(await jobs.selfAway("t", away), 126);
    assert.ok(asked.includes("/nodes/n3/qemu/126/config?current=1"), asked.join(" "));
    assert.equal(await jobs.selfAway("t", away.slice(0, 1)), null);
    c.ctx.pve.get = ((p: string, t: string) => (p.includes("/qemu/100/") ? Promise.reject(new Error("403")) : get(p, t))) as never;
    await assert.rejects(createJobs(c.ctx).selfAway("t", away), /couldn't read web's settings/);
    // An entry that's no longer where BossMox left it (moved by hand, deleted) isn't read at all (review 0.3.3 N M1).
    const stale = [{ id: 100, name: "web", type: "qemu" as const, to: "n1" }, ...away.slice(1)];
    assert.equal(await createJobs(c.ctx).selfAway("t", stale), 126, "the stale one doesn't block the rest");
  } finally {
    c.done();
  }
});

test("shut down a node: root@pam only, and refused when the nodes left on would lose the majority (ADR 0045)", async () => {
  const bob = { ...person, username: "bob@pve" } as Session;
  const c = cluster();
  try {
    assert.deepEqual((await c.jobs.runPlan(person, "shutdown", "n1")).blocked, [], "3 nodes, root@pam: allowed");
    assert.equal((await c.jobs.runPlan(person, "shutdown", "n1")).nodes[0]?.shutdown, true);
    assert.match((await c.jobs.runPlan(bob, "shutdown", "n1")).blocked.join(" "), /Only root@pam can shut a node down/);
    await assert.rejects(c.jobs.startRun(bob, "shutdown", "n1", true, {}), /Only root@pam/);
    assert.equal(c.writes.length, 0, "nothing was touched");
  } finally {
    c.done();
  }
  const two = cluster({ nodes: ["n1", "n2"] });
  try {
    assert.match((await two.jobs.runPlan(person, "shutdown", "n1")).blocked.join(" "), /two-node cluster needs a tie-breaker/);
  } finally {
    two.done();
  }
  const tie = cluster({ nodes: ["n1", "n2"], qdevice: { State: "Connected" } });
  try {
    assert.deepEqual((await tie.jobs.runPlan(person, "shutdown", "n1")).blocked, [], "with a connected tie-breaker");
  } finally {
    tie.done();
  }
});

test("maintenance: root@pam only, and refused while a guest HA doesn't look after still runs there (ADR 0045)", async () => {
  const bob = { ...person, username: "bob@pve" } as Session;
  const c = cluster({ ha: ["vm:100"] });
  try {
    await assert.rejects(c.jobs.startMaintenance(bob, "n1"), /Only root@pam can put a node in maintenance/);
    await assert.rejects(c.jobs.startMaintenance(person, "n1"), /These still run on n1 and HA doesn't look after them, so maintenance wouldn't move them: db\. Empty this node first\./);
    assert.equal(c.jobs.moveRecord.down?.n1, undefined, "nothing recorded");
    assert.equal(c.writes.length, 0, "nothing was touched");
  } finally {
    c.done();
  }
});

test("nothing is planned onto a node in maintenance (ADR 0045)", async () => {
  const c = cluster({ maintenance: ["n2"] });
  try {
    const plan = await c.jobs.planEvacuation("t", "n1");
    assert.deepEqual(plan.problems, []);
    assert.deepEqual([...new Set(plan.moves.map((m) => m.target))], ["n3"]);
  } finally {
    c.done();
  }
});

test("a node down on purpose: its record lasts while it's off or in maintenance, and goes once it's back (ADR 0045)", async () => {
  const off = cluster({ offline: ["n3"] });
  try {
    off.jobs.moveRecord.down = { n3: { by: "root@pam", at: 1, why: "shut down" }, n2: { by: "root@pam", at: 1, why: "shut down" } };
    const down = await off.jobs.downOnPurpose("t");
    assert.deepEqual([...down.keys()], ["n3"], "n2 is online and not in maintenance: dropped");
  } finally {
    off.done();
  }
  const maint = cluster({ maintenance: ["n2"] });
  try {
    maint.jobs.moveRecord.down = { n2: { by: "root@pam", at: 1, why: "maintenance" } };
    assert.deepEqual([...(await maint.jobs.downOnPurpose("t")).keys()], ["n2"], "online but in maintenance: kept");
  } finally {
    maint.done();
  }
});

test("with a node down on purpose, another may still restart while the majority holds (Rocky 2026-12-03)", async () => {
  const three = cluster({ offline: ["n3"] });
  try {
    three.jobs.moveRecord.down = { n3: { by: "root@pam", at: 1, why: "shut down" } };
    assert.match((await three.jobs.runPlan(person, "restart", "n1")).blocked.join(" "), /With n1 off, the cluster would have 1 of its 3 votes/);
  } finally {
    three.done();
  }
  const four = cluster({ nodes: ["n1", "n2", "n3", "n4"], offline: ["n4"] });
  try {
    four.jobs.moveRecord.down = { n4: { by: "root@pam", at: 1, why: "shut down" } };
    assert.match((await four.jobs.runPlan(person, "restart", "n1")).blocked.join(" "), /2 of its 4 votes/, "half isn't a majority");
  } finally {
    four.done();
  }
  const five = cluster({ nodes: ["n1", "n2", "n3", "n4", "n5"], offline: ["n5"] });
  try {
    five.jobs.moveRecord.down = { n5: { by: "root@pam", at: 1, why: "shut down" } };
    assert.deepEqual((await five.jobs.runPlan(person, "restart", "n1")).blocked, [], "3 of 5 left");
  } finally {
    five.done();
  }
});

test("in a run, BossMox's own VM leaves its node last, as in Empty this node (ADR 0045, A7)", async () => {
  const c = cluster({
    guests: [
      { id: 100, name: "bossmox", node: "n1" },
      { id: 101, name: "web", node: "n1" },
    ],
  });
  c.ctx.macs = () => new Set(["bc:24:11:00:00:100"]);
  try {
    const jobs = createJobs(c.ctx);
    await jobs.startRun(person, "restart", "n1", true, {});
    const moves = () => c.writes.filter((w) => w.includes("/migrate"));
    // One move at a time here, and the fake never finishes one: the first request is the one that shows the order.
    for (let i = 0; i < 300 && moves().length < 1 && jobs.currentRun?.running; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(
      moves().map((w) => /\/(\d+)\/migrate/.exec(w)?.[1]),
      ["101"],
      `${moves().join(" | ")} :: ${jobs.currentRun?.error} :: ${c.writes.join(" | ")}`,
    );
    if (jobs.currentRun) jobs.currentRun.stop = "test over";
    for (let i = 0; i < 300 && jobs.currentRun?.running; i++) await new Promise((r) => setTimeout(r, 10));
  } finally {
    c.done();
  }
});

test("an update started by anyone but root@pam needs root before anything moves, and installs with root's ticket (ADR 0045, R13)", async () => {
  const bob = { ...person, username: "bob@pve" } as Session;
  const c = cluster({ updates: { n1: 2 } });
  const consoles: string[] = [];
  const post = c.ctx.pve.post;
  c.ctx.pve.post = (async (p: string, s: Session, form: unknown) => {
    // The console can't open in a test: record whose sign-in asked for it, then stop the run there.
    if (p.endsWith("/termproxy")) {
      consoles.push(`${s.username}:${s.ticket}`);
      throw new Error("no console in tests");
    }
    return post(p, s as never, form as never);
  }) as never;
  const audits: string[] = [];
  c.ctx.audit = (...line: unknown[]) => void audits.push(JSON.stringify(line));
  const typed: string[] = [];
  c.ctx.rootForRun = async (password, address, expiresAt) => {
    typed.push(`${password}@${address}`);
    if (password === "wrong") throw new Error("That isn't root@pam's password.");
    return { username: "root@pam", ticket: "ROOTTICKET", csrf: "c", renewedAt: Date.now(), expiresAt };
  };
  try {
    assert.equal((await c.jobs.runPlan(bob, "update", "", [], "n1")).needsRoot, true);
    assert.equal((await c.jobs.runPlan(person, "update", "", [], "n1")).needsRoot, false, "root@pam installs as itself");
    assert.deepEqual(
      (await c.jobs.runPlan(bob, "update", "", [], "n1")).nodes.map((n) => n.name),
      ["n1"],
      "that node alone",
    );
    await assert.rejects(c.jobs.startRun(bob, "update", "n1", true, {}, "n1"), /Installing updates needs root@pam/);
    assert.deepEqual([c.writes, typed], [[], []], "refused before anything was touched");
    await assert.rejects(c.jobs.startRun(bob, "update", "n1", true, {}, "n1", undefined, { password: "wrong", address: "1.2.3.4" }), /isn't root@pam's password/);
    assert.ok(
      audits.some((a) => a.includes("root-for-run-refused") && a.includes("bob@pve")),
      "a refused root password is recorded",
    );
    assert.equal(c.writes.length, 0);
    typed.length = 0;

    await c.jobs.startRun(bob, "update", "n1", true, {}, "n1", undefined, { password: "rootpw", address: "1.2.3.4" });
    for (let i = 0; i < 300 && c.jobs.currentRun?.running; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(typed, ["rootpw@1.2.3.4"]);
    assert.deepEqual(consoles, ["root@pam:ROOTTICKET"], "the install used root's ticket, not bob's");
    assert.match(c.jobs.currentRun?.error ?? "", /no console in tests/);
    assert.ok(
      audits.some((a) => a.includes("root-for-run") && a.includes("bob@pve")),
      "who typed root's password is recorded",
    );
    assert.equal(c.jobs.currentRun?.only, "n1", "Start again asks for the same node");
    const kept = JSON.stringify([audits, c.jobs.currentRun]);
    assert.ok(!kept.includes("rootpw") && !kept.includes("ROOTTICKET"), "neither the password nor the ticket is in a record");
  } finally {
    c.done();
  }
});

test("one node with BossMox on it: an update installs and leaves the restart to its own confirm, only if BossMox starts at boot (ADR 0045, R15)", async () => {
  const mine = "bc:24:11:aa:bb:cc";
  const guests = (onboot: number) => [
    { id: 100, name: "bossmox", node: "n1", config: { net0: `virtio=${mine.toUpperCase()},bridge=vmbr0`, onboot } },
    { id: 101, name: "web", node: "n1" },
  ];
  const lone = cluster({ nodes: ["n1"], guests: guests(1), updates: { n1: 3 }, kernel: ["n1"] });
  lone.ctx.macs = () => new Set([mine]);
  try {
    const plan = await lone.jobs.runPlan(person, "update", "", [], "n1");
    assert.deepEqual(plan.blocked, []);
    assert.deepEqual(
      plan.nodes.map((n) => [n.name, n.install, n.restart, "restartLater" in n && n.restartLater, n.vms.length]),
      [["n1", true, false, true, 0]],
      "installs, restarts later, nothing moves or shuts down",
    );
  } finally {
    lone.done();
  }
  const noBoot = cluster({ nodes: ["n1"], guests: guests(0), updates: { n1: 3 }, kernel: ["n1"] });
  noBoot.ctx.macs = () => new Set([mine]);
  try {
    assert.match((await noBoot.jobs.runPlan(person, "update", "", [], "n1")).blocked.join(" "), /bossmox doesn't start at boot/);
  } finally {
    noBoot.done();
  }
  const three = cluster({ guests: guests(1), updates: { n1: 3 }, kernel: ["n1"] });
  three.ctx.macs = () => new Set([mine]);
  try {
    const plan = await three.jobs.runPlan(person, "update", "", [], "n1");
    assert.deepEqual(
      plan.nodes.map((n) => [n.restart, "restartLater" in n && n.restartLater]),
      [[true, false]],
      "with somewhere to go, BossMox moves and the run restarts as before",
    );
  } finally {
    three.done();
  }
  // An account that sees one node of three doesn't get the one-node plan (review 0.3.3 N L6).
  const narrow = cluster({ guests: guests(1), updates: { n1: 3 }, kernel: ["n1"], seesNodes: ["n1"] });
  narrow.ctx.macs = () => new Set([mine]);
  try {
    assert.deepEqual(
      (await narrow.jobs.runPlan(person, "update", "", [], "n1")).nodes.map((n) => "restartLater" in n && n.restartLater),
      [false],
    );
  } finally {
    narrow.done();
  }
});

test("HA status that can't be read isn't 'no maintenance': the record stays and nothing is planned (review 0.3.3 G H2, S L5)", async () => {
  const c = cluster({ noHaStatus: true });
  try {
    c.jobs.moveRecord.down = { n2: { by: "root@pam", at: 1, why: "maintenance", seen: true } };
    assert.deepEqual([...(await c.jobs.downOnPurpose("t")).keys()], ["n2"], "a limited viewer's poll erases nothing");
    await assert.rejects(c.jobs.planEvacuation("t", "n1"), /couldn't read which nodes are in maintenance/);
    await assert.rejects(c.jobs.startMaintenance(person, "n3"), /couldn't read which nodes are in maintenance/);
  } finally {
    c.done();
  }
});

test("a node on its way down keeps its record until it's been seen off, then loses it once back (review 0.3.3 N M2)", async () => {
  const offline: string[] = [];
  const c = cluster({ offline });
  try {
    c.jobs.moveRecord.down = { n2: { by: "root@pam", at: Date.now(), why: "shut down" } };
    assert.deepEqual([...(await c.jobs.downOnPurpose("t")).keys()], ["n2"], "still online, just asked: kept");
    offline.push("n2");
    assert.deepEqual([...(await c.jobs.downOnPurpose("t")).keys()], ["n2"], "off: kept, and seen");
    offline.length = 0;
    assert.deepEqual([...(await c.jobs.downOnPurpose("t")).keys()], [], "back on: dropped");
  } finally {
    c.done();
  }
});

test("a tie-breaker that can't be read refuses a shutdown rather than counting no vote (review 0.3.3 G H3)", async () => {
  const c = cluster({ noQdevice: true });
  try {
    assert.match((await c.jobs.runPlan(person, "shutdown", "n1")).blocked.join(" "), /couldn't read the cluster's votes, its tie-breaker/);
  } finally {
    c.done();
  }
});

test("maintenance: only for a node in the cluster, not alongside a run or move, and no record left when the command fails (review 0.3.3 N L3, N L1, G M4)", async () => {
  const c = cluster({ ha: ["vm:100", "vm:101"], guests: [] });
  // A console that can't be reached: the command fails without touching any real host.
  c.ctx.shell = () => ({ pveUrl: new URL("https://127.0.0.1:1") });
  try {
    await assert.rejects(c.jobs.startMaintenance(person, "-x"), /isn't a node in this cluster|isn't valid/);
    await assert.rejects(c.jobs.startMaintenance(person, "n9"), /n9 isn't a node in this cluster/);
    assert.equal(c.jobs.moveRecord.down?.n9, undefined, "nothing recorded for it");
    const release = c.hold();
    const going = c.jobs.startMaintenance(person, "n1");
    await assert.rejects(
      c.jobs.startMoveJob(person, async () => null),
      /switching maintenance for n1/,
    );
    await assert.rejects(c.jobs.startRun(person, "restart", "n2", true, {}), /switching maintenance for n1/);
    await assert.rejects(c.jobs.endMaintenance(person, "n1"), /switching maintenance for n1/);
    release();
    await assert.rejects(going, /console|closed|ECONNREFUSED/);
    assert.equal(c.jobs.moveRecord.down?.n1, undefined, "the command didn't take: no record of maintenance");
    assert.equal(c.jobs.busy(), null, "the claim is let go");
  } finally {
    c.done();
  }
});

test("shut down: the votes are read again right before the node is switched off (review 0.3.3 N M3)", async () => {
  const offline: string[] = [];
  const c = cluster({ guests: [], offline });
  try {
    await c.jobs.startRun(person, "shutdown", "n1", true, {});
    // n2 fails after the plan passed: n1 off would leave 1 of 3 votes.
    offline.push("n2");
    for (let i = 0; i < 100 && c.jobs.currentRun?.running; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(c.jobs.currentRun?.running, false);
    assert.match(c.jobs.currentRun?.error ?? "", /1 of its 3 votes.*Nothing was switched off/);
    assert.ok(!c.writes.some((w) => w === "POST /nodes/n1/status"), "never asked to switch off");
    assert.equal(c.jobs.moveRecord.down?.n1, undefined, "and not recorded as off");
  } finally {
    c.done();
  }
});

test("a guest shut down or started in a run counts as off or running only once Proxmox shows it so, not when HA's task ends (review 0.3.3 G H1)", async () => {
  const c = cluster();
  try {
    const deps = c.jobs.runDepsFor(person, { nodes: [] } as never);
    const app = { id: 100, name: "web", type: "qemu" as const, choice: "shutdown" as const, state: "waiting" as const };
    await deps.shutdown("n1", app);
    assert.deepEqual(c.reads, ["status 100", "status 100"], "read until stopped");
    c.reads.length = 0;
    await deps.start("n1", app);
    assert.deepEqual(c.reads.slice(-2), ["status 100", "status 100"], "read until running");
  } finally {
    c.done();
  }
});

test("root's ticket for a run goes with a start refused after root signed in, and isn't audited as used (review 0.3.3 S L1, S L7)", async () => {
  const bob = { ...person, username: "bob@pve" } as Session;
  const opts: Parameters<typeof cluster>[0] = { updates: { n1: 2 }, kernel: ["n1"] };
  const c = cluster(opts);
  const audits: string[] = [];
  c.ctx.audit = (...line: unknown[]) => void audits.push(JSON.stringify(line));
  const held: { s: Session | null } = { s: null };
  c.ctx.rootForRun = async (_p, _a, expiresAt) => {
    // The plan passed; then HA status can't be read for the room check that follows the root sign-in.
    opts.noHaStatus = true;
    held.s = { username: "root@pam", ticket: "ROOTTICKET", csrf: "c", renewedAt: Date.now(), expiresAt } as Session;
    return held.s;
  };
  try {
    assert.equal((await c.jobs.runPlan(bob, "update", "", [], "n1")).nodes[0]?.restart, true);
    await assert.rejects(c.jobs.startRun(bob, "update", "n1", true, {}, "n1", undefined, { password: "rootpw", address: "1.2.3.4" }), /couldn't read which nodes are in maintenance/);
    assert.deepEqual([held.s?.ticket, held.s?.ended], ["", true], "wiped with the refusal");
    assert.ok(!audits.some((a) => a.includes('"root-for-run"')), "no run was started with it");
    assert.ok(
      audits.some((a) => a.includes('"root-for-run-unused"') && a.includes("bob@pve")),
      "root signed in for nothing is recorded (fix review F L5)",
    );
  } finally {
    c.done();
  }
  const locked = cluster({ updates: { n1: 2 } });
  const lines: string[] = [];
  locked.ctx.audit = (...line: unknown[]) => void lines.push(JSON.stringify(line));
  locked.ctx.rootForRun = async () => {
    throw new AuthError(429, "Too many tries.");
  };
  try {
    for (let i = 0; i < 5; i++) await assert.rejects(locked.jobs.startRun(bob, "update", "n1", true, {}, "n1", undefined, { password: "x", address: "1.2.3.4" }), /Too many/);
    assert.equal(lines.filter((l) => l.includes("root-for-run-refused")).length, 1, "a lockout is written once per 10 seconds");
    assert.ok(lines[0]?.includes('"status":429'));
  } finally {
    locked.done();
  }
});

test("an update of one node isn't held up by another node's problem, and Start again asks for the same node (review 0.3.3 G L4)", async () => {
  const c = cluster({ updates: { n1: 2 }, aptFails: ["n2"] });
  try {
    const all = await c.jobs.runPlan(person, "update", "");
    assert.ok(
      all.blocked.some((b) => b.includes("n2")),
      `the whole-cluster plan still names n2: ${all.blocked.join(" | ")}`,
    );
    assert.deepEqual((await c.jobs.runPlan(person, "update", "", [], "n1")).blocked, [], "n1 alone isn't held up by n2");
  } finally {
    c.done();
  }
});

test("Restart now after a one-node update: checked on the server, names what stays off, asked once (review 0.3.3 N M4)", async () => {
  const mine = "bc:24:11:aa:bb:cc";
  const guests = (onboot: number) => [
    { id: 100, name: "bossmox", node: "n1", config: { net0: `virtio=${mine.toUpperCase()},bridge=vmbr0`, onboot } },
    { id: 101, name: "web", node: "n1", config: { onboot: 1 } },
    { id: 102, name: "lab", node: "n1" },
    { id: 103, name: "db", node: "n1" },
  ];
  const finished = (restartLater: boolean): Run => ({
    id: "run:1",
    kind: "update",
    by: "root@pam",
    startedAt: 1,
    finishedAt: 2,
    running: false,
    stop: null,
    error: null,
    current: 0,
    nodes: [{ name: "n1", install: true, restart: false, updates: 3, phase: "done", note: null, keptConfig: [], vms: [], ...(restartLater ? { restartLater: true } : {}) }],
  });
  const lone = (onboot: number, run: Run) => {
    const c = cluster({ nodes: ["n1"], guests: guests(onboot), ha: ["vm:103"] });
    c.ctx.macs = () => new Set([mine]);
    writeRun(c.ctx.runsFile, run);
    return { c, jobs: createJobs(c.ctx) };
  };
  const plain = lone(1, finished(false));
  try {
    await assert.rejects(plain.jobs.restartNow(person, "n1"), /no finished update of n1 waiting for its restart/);
  } finally {
    plain.c.done();
  }
  const noBoot = lone(0, finished(true));
  try {
    await assert.rejects(noBoot.jobs.restartNow(person, "n1"), /BossMox's own VM doesn't start at boot/);
    assert.equal(noBoot.c.writes.length, 0, "not restarted");
  } finally {
    noBoot.c.done();
  }
  const ok = lone(1, finished(true));
  try {
    assert.deepEqual(await ok.jobs.restartNowView(person, "n1"), { guests: ["lab"], problem: null }, "web starts at boot and db is in HA: only lab stays off");
    const release = ok.c.hold();
    const moving = ok.jobs.startMoveJob(person, async () => null);
    await assert.rejects(ok.jobs.restartNow(person, "n1"), /moving guests/, "not while anything else runs");
    release();
    await moving;
    await ok.jobs.restartNow(person, "n1");
    assert.deepEqual(ok.c.writes, ["POST /nodes/n1/status"]);
    assert.deepEqual(
      ok.jobs.moveRecord.leftOff?.n1?.guests.map((g) => g.name),
      ["lab"],
      "written down for Start",
    );
    assert.equal(ok.jobs.currentRun?.nodes[0]?.restartAsked, true);
    await assert.rejects(ok.jobs.restartNow(person, "n1"), /already asked for/, "the button isn't a second restart");
  } finally {
    ok.c.done();
  }
});

test("guests a shut-down node takes with it are written down, and Start brings them back (review 0.3.3 G M5)", async () => {
  const offline: string[] = [];
  const c = cluster({ guests: [{ id: 100, name: "web", node: "n1", running: false }], offline });
  const post = c.ctx.pve.post;
  c.ctx.pve.post = (async (p: string, s: Session, form: unknown) => {
    if (p === "/nodes/n1/status") offline.push("n1");
    return post(p, s as never, form as never);
  }) as never;
  try {
    const run = { nodes: [{ name: "n1", vms: [{ id: 100, name: "web", type: "qemu", choice: "shutdown", state: "off" }] }] } as unknown as Run;
    await c.jobs.runDepsFor(person, run).powerOff?.(
      "n1",
      () => {},
      () => {},
    );
    assert.deepEqual(
      c.jobs.moveRecord.leftOff?.n1?.guests.map((g) => g.name),
      ["web"],
    );
    assert.equal(c.jobs.moveRecord.leftOff?.n1?.why, "shut down");
    // Back on, still off: Start starts it and reads it back running.
    offline.length = 0;
    await c.jobs.startLeftOff(person, "n1");
    assert.ok(c.writes.includes("POST /nodes/n1/qemu/100/status/start"));
    assert.equal(c.jobs.moveRecord.leftOff?.n1, undefined, "nothing left to start");
  } finally {
    c.done();
  }
});

test("a single Move of an HA guest is followed on the server until it's there, not done when HA's queueing task ends (review 0.3.3 G M3)", async () => {
  // Proxmox already shows the guest on n2, so following it ends at the first look.
  const c = cluster({ guests: [{ id: 100, name: "web", node: "n2" }] });
  const bob = { ...person, username: "bob@pve" } as Session;
  try {
    const move = { id: 100, name: "web", type: "qemu" as const, target: "n2" };
    const plain = "UPID:n1:00001ABF:0000F536:6B11CD4A:qmigrate:100:root@pam:";
    assert.equal(c.jobs.followSingleMove(person, "n1", move, plain), plain, "a move that isn't HA's is followed as a task, as before");
    const id = c.jobs.followSingleMove(person, "n1", move, "UPID:n1:00001ABF:0000F536:6B11CD4A:hamigrate:100:root@pam:");
    assert.match(id, /^bossmox-move-[a-z0-9]+-100$/);
    assert.equal(c.jobs.singleMove(bob, id), null, "only for the person who asked");
    let view = c.jobs.singleMove(person, id);
    assert.equal(view?.finished, false, "not finished when HA's task is");
    for (let i = 0; i < 100 && !view?.finished; i++) {
      await new Promise((r) => setTimeout(r, 100));
      view = c.jobs.singleMove(person, id);
    }
    assert.deepEqual([view?.finished, view?.result, view?.message], [true, "ok", ""]);
    assert.match(view?.lines.join(" ") ?? "", /web is on n2/);
  } finally {
    c.done();
  }
});

const leftOffRecord = (node: string, ids: [number, string][], off = true) => ({
  [node]: { by: "root@pam", at: Date.now(), why: "shut down" as const, guests: ids.map(([id, name]) => ({ id, name, type: "qemu" as const, ...(off ? { off: true } : {}) })) },
});

test("Start on guests left off: refused for an account that can't see every guest, holds the lock, lets a lost sign-in through (fix review F M2, F L2, G M1, G M3)", async () => {
  const limited = cluster({
    limitedGuests: true,
    guests: [
      { id: 100, name: "web", node: "n1", running: false },
      { id: 101, name: "db", node: "n1", running: false },
    ],
  });
  try {
    limited.jobs.moveRecord.leftOff = leftOffRecord("n1", [
      [100, "web"],
      [101, "db"],
    ]);
    await assert.rejects(limited.jobs.startLeftOff(person, "n1"), /can't see every guest/);
    assert.deepEqual(
      limited.jobs.moveRecord.leftOff?.n1?.guests.map((g) => g.id),
      [100, 101],
      "nothing dropped from the record",
    );
    assert.ok(!limited.writes.some((w) => w.includes("/status/start")));
  } finally {
    limited.done();
  }
  const c = cluster({ guests: [{ id: 100, name: "web", node: "n1", running: false }] });
  try {
    c.jobs.moveRecord.leftOff = leftOffRecord("n1", [[100, "web"]]);
    const release = c.hold();
    const starting = c.jobs.startLeftOff(person, "n1");
    assert.match(c.jobs.busy() ?? "", /starting guests on n1/, "claimed before the first wait");
    await assert.rejects(
      c.jobs.startMoveJob(person, async () => null),
      /starting guests on n1/,
    );
    release();
    await starting;
    assert.equal(c.jobs.busy(), null, "released");
    c.jobs.moveRecord.leftOff = leftOffRecord("n1", [[100, "web"]]);
    c.ctx.pve.post = (async () => {
      throw new PveError(401, "authentication failure");
    }) as never;
    await assert.rejects(c.jobs.startLeftOff(person, "n1"), (e: unknown) => e instanceof PveError && e.status === 401);
  } finally {
    c.done();
  }
});

test("Restart now: guests written down while they still run aren't dropped until seen off; refused when BossMox or a guest can't be seen (fix review F M1, F L1, G M2)", async () => {
  const mine = "bc:24:11:aa:bb:cc";
  const finished: Run = {
    id: "run:1",
    kind: "update",
    by: "root@pam",
    startedAt: 1,
    finishedAt: 2,
    running: false,
    stop: null,
    error: null,
    current: 0,
    nodes: [{ name: "n1", install: true, restart: false, updates: 3, phase: "done", note: null, keptConfig: [], vms: [], restartLater: true }],
  };
  const make = (opts: { limitedGuests?: boolean; noSelf?: boolean } = {}) => {
    const c = cluster({
      nodes: ["n1"],
      limitedGuests: opts.limitedGuests,
      guests: [
        { id: 100, name: "bossmox", node: "n1", config: { net0: `virtio=${mine.toUpperCase()},bridge=vmbr0`, onboot: 1 } },
        { id: 102, name: "lab", node: "n1" },
      ],
    });
    c.ctx.macs = () => new Set(opts.noSelf ? ["bc:24:11:00:00:01"] : [mine]);
    writeRun(c.ctx.runsFile, finished);
    return { c, jobs: createJobs(c.ctx) };
  };
  const limited = make({ limitedGuests: true });
  try {
    await assert.rejects(limited.jobs.restartNow(person, "n1"), /can't see every guest/);
    assert.equal((await limited.jobs.restartNowView(person, "n1")).problem?.includes("can't see every guest"), true);
  } finally {
    limited.c.done();
  }
  const noSelf = make({ noSelf: true });
  try {
    await assert.rejects(noSelf.jobs.restartNow(person, "n1"), /couldn't find its own VM/);
    assert.equal(noSelf.c.writes.length, 0);
  } finally {
    noSelf.c.done();
  }
  const ok = make();
  try {
    ok.jobs.moveRecord.leftOff = leftOffRecord("n1", [[104, "old"]]);
    await ok.jobs.restartNow(person, "n1");
    assert.deepEqual(
      ok.jobs.moveRecord.leftOff?.n1?.guests.map((g) => g.name),
      ["lab", "old"],
      "still off from before: kept on the list (round 2)",
    );
    const entry = ok.jobs.moveRecord.leftOff?.n1;
    if (entry) entry.guests = entry.guests.filter((g) => g.id === 102);
    const lab = ok.c.guests.find((g) => g.id === 102) as { running?: boolean };
    assert.deepEqual(Object.keys(await ok.jobs.leftOffNow("t")), ["n1"], "still running before the node stops it: kept");
    lab.running = false;
    await ok.jobs.leftOffNow("t");
    lab.running = true;
    assert.deepEqual(Object.keys(await ok.jobs.leftOffNow("t")), [], "seen off, then running: started, dropped");
  } finally {
    ok.c.done();
  }
});

test("maintenance on: a command that ran but isn't listed yet keeps the record (fix review F L3)", async () => {
  const c = cluster({ guests: [{ id: 101, name: "db", node: "n1" }], ha: ["vm:101"] });
  c.ctx.maintenanceCommand = async () => ({ exitCode: 0, tail: "" });
  c.ctx.maintenanceReadBackMs = 30;
  const jobs = createJobs(c.ctx);
  try {
    await assert.rejects(jobs.startMaintenance(person, "n1"), /isn't listed in maintenance/);
    assert.equal(jobs.moveRecord.down?.n1?.why, "maintenance", "the command went through: still switching");
    c.ctx.maintenanceCommand = async () => ({ exitCode: 1, tail: "ha-manager: refused" });
    jobs.moveRecord.down = {};
    await assert.rejects(jobs.startMaintenance(person, "n1"), /ha-manager refused/);
    assert.equal(jobs.moveRecord.down?.n1, undefined, "refused: no record");
  } finally {
    c.done();
  }
});

test("a one-node update still checks the other nodes' update sources, since guests move onto them (fix review F L4)", async () => {
  const c = cluster({ updates: { n1: 2 }, brokenRepos: ["n2"] });
  try {
    const plan = await c.jobs.runPlan(person, "update", "", [], "n1");
    assert.match(JSON.stringify(plan), /update sources on n2/);
  } finally {
    c.done();
  }
});

test("a node the viewer can't see isn't marked as seen off (fix review F L6, G L4)", async () => {
  const c = cluster({ seesNodes: ["n1", "n3"] });
  try {
    c.jobs.moveRecord.down = { n2: { by: "root@pam", at: Date.now(), why: "shut down" } };
    await c.jobs.downOnPurpose("t");
    assert.equal(c.jobs.moveRecord.down?.n2?.seen, undefined);
  } finally {
    c.done();
  }
});

test("Start on guests left off, round 2: a running guest never seen off stays listed; skipped ones leave; one refused guest doesn't stop the rest (fix review round 2, F M1, F L1, F L2, F L3)", async () => {
  const c = cluster({
    guests: [
      { id: 100, name: "web", node: "n1" },
      { id: 101, name: "db", node: "n1", running: false },
      { id: 103, name: "app", node: "n1", running: false },
    ],
  });
  try {
    // web still runs (the node hasn't restarted), 102 was deleted, db and app are off; db's start is refused.
    c.jobs.moveRecord.leftOff = {
      n1: {
        by: "root@pam",
        at: Date.now(),
        why: "restart",
        guests: [
          { id: 100, name: "web", type: "qemu" },
          { id: 102, name: "gone", type: "qemu" },
          { id: 101, name: "db", type: "qemu" },
          { id: 103, name: "app", type: "qemu" },
        ],
      },
    };
    const post = c.ctx.pve.post;
    c.ctx.pve.post = (async (p: string, ...rest: unknown[]) => {
      if (p.includes("/101/status/start")) throw new PveError(403, "Permission check failed (/vms/101, VM.PowerMgmt)");
      return (post as (...a: unknown[]) => unknown)(p, ...rest);
    }) as never;
    await assert.rejects(c.jobs.startLeftOff(person, "n1"), /These didn't start: db/);
    assert.ok(c.writes.includes("POST /nodes/n1/qemu/103/status/start"), "app was still started after db's refusal");
    assert.deepEqual(
      c.jobs.moveRecord.leftOff?.n1?.guests.map((g) => g.name),
      ["web", "db"],
      "web kept (never seen off), gone and app off the list",
    );
  } finally {
    c.done();
  }
  const skipped = cluster({ guests: [{ id: 100, name: "web", node: "n2", running: false }] });
  try {
    skipped.jobs.moveRecord.leftOff = { n1: { by: "root@pam", at: Date.now(), why: "restart", guests: [{ id: 100, name: "web", type: "qemu", off: true }] } };
    await skipped.jobs.startLeftOff(person, "n1");
    assert.equal(skipped.jobs.moveRecord.leftOff?.n1, undefined, "moved away: dropped though nothing was started");
  } finally {
    skipped.done();
  }
  const expired = cluster();
  const get = expired.ctx.pve.get;
  expired.ctx.pve.get = (async (p: string, ...rest: unknown[]) => {
    if (p === "/access/permissions") throw new PveError(401, "authentication failure");
    return (get as (...a: unknown[]) => unknown)(p, ...rest);
  }) as never;
  try {
    expired.jobs.moveRecord.leftOff = leftOffRecord("n1", [[100, "web"]]);
    await assert.rejects(expired.jobs.startLeftOff(person, "n1"), (e: unknown) => e instanceof PveError && e.status === 401, "an expired sign-in, not a narrow account");
  } finally {
    expired.done();
  }
});

test("runs, moves, maintenance and Start left off wait while Add, Remove or Shut down everything runs (review 0.3.4 S M2)", async () => {
  const c = cluster();
  try {
    c.ctx.changing = () => "BossMox is shutting everything down.";
    const jobs = createJobs(c.ctx);
    await assert.rejects(jobs.startRun(person, "restart", "n1", true, {}), /shutting everything down/);
    await assert.rejects(
      jobs.startMoveJob(person, async () => null),
      /shutting everything down/,
    );
    await assert.rejects(jobs.startMaintenance({ ...person, username: "root@pam" } as never, "n1"), /shutting everything down/);
    await assert.rejects(jobs.startLeftOff(person, "n1"), /shutting everything down/);
  } finally {
    c.done();
  }
});

// 0.3.5 review: when HA still holds the node after BossMox's wait, only guests whose home is that node wait on it.
test("HA still holding the node: the note goes to its own guests; one whose home is another node is 'elsewhere'", async () => {
  const c = cluster({
    maintenance: ["n1"],
    ha: ["vm:100"],
    guests: [
      { id: 100, name: "web", node: "n2" },
      { id: 101, name: "db", node: "n2" },
    ],
  });
  try {
    c.jobs.moveRecord.away = {
      n1: { by: "root@pam", at: 1, guests: [{ id: 100, name: "web", type: "qemu", to: "n2" }] },
      n3: { by: "root@pam", at: 1, guests: [{ id: 101, name: "db", type: "qemu", to: "n2" }] },
    };
    const deps = c.jobs.runDepsFor(person, { nodes: [] } as never);
    const out = await deps.moveHome("n1", [100, 101]);
    assert.match(out[100]?.why ?? "", /HA still holds n1 in maintenance/);
    assert.equal(out[100]?.elsewhere, undefined);
    assert.equal(out[101]?.elsewhere, true, "db's home is n3: n1's Move everything back won't touch it");
  } finally {
    c.done();
  }
});

// 0.3.5 review: HA won't run its guests on a node it holds, so it starts them elsewhere; the run took that as "didn't start".
test("HA still holding the node: an HA guest started for the run counts as started wherever HA runs it", async () => {
  const c = cluster({ maintenance: ["n1"], ha: ["vm:100"], guests: [{ id: 100, name: "web", node: "n2" }] });
  try {
    const get = c.ctx.pve.get;
    // It never runs on n1: HA started it on n2.
    c.ctx.pve.get = ((p: string) => (p === "/nodes/n1/qemu/100/status/current" ? Promise.resolve({ status: "stopped" }) : get(p))) as never;
    const deps = c.jobs.runDepsFor(person, { nodes: [] } as never);
    const app = { id: 100, name: "web", type: "qemu" as const, choice: "shutdown" as const, state: "waiting" as const };
    const r = await Promise.race([deps.start("n1", app).then(() => "started"), new Promise((done) => setTimeout(() => done("still waiting on n1"), 3000))]);
    assert.equal(r, "started");
  } finally {
    c.done();
  }
});

test("HA still holding the node: an HA guest HA already runs elsewhere isn't asked to start again (review round 2)", async () => {
  const c = cluster({ maintenance: ["n1"], ha: ["vm:100"], guests: [{ id: 100, name: "web", node: "n2" }] });
  try {
    const get = c.ctx.pve.get;
    c.ctx.pve.get = ((p: string) => (p === "/nodes/n1/qemu/100/status/current" ? Promise.reject(new Error("no such VM on n1")) : get(p))) as never;
    const deps = c.jobs.runDepsFor(person, { nodes: [] } as never);
    await deps.start("n1", { id: 100, name: "web", type: "qemu", choice: "shutdown", state: "waiting" });
    assert.ok(!c.writes.some((w) => w.endsWith("/status/start")), "nothing posted to a node that no longer has it");
  } finally {
    c.done();
  }
});

// Review round 3: round 2 put the start task's own result before the wait for HA, so a refusal comes back as
// Proxmox's reason, not as 5 minutes of waiting. The start task is read, then the guest is found running anywhere.
test("HA still holding the node: an HA guest's start task is read before waiting for HA to run it", async () => {
  const c = cluster({ maintenance: ["n1"], ha: ["vm:100"], guests: [{ id: 100, name: "web", node: "n1" }] });
  try {
    const get = c.ctx.pve.get;
    let taskRead = false;
    c.ctx.pve.get = ((p: string) => {
      if (p === "/nodes/n1/qemu/100/status/current") return Promise.resolve({ status: "stopped" });
      if (/\/tasks\/UPID[^/]*\/status$/.test(p)) taskRead = true;
      if (p === "/cluster/resources?type=vm") return Promise.resolve([{ vmid: 100, type: "qemu", name: "web", node: taskRead ? "n2" : "n1", status: taskRead ? "running" : "stopped" }]);
      return get(p);
    }) as never;
    const deps = c.jobs.runDepsFor(person, { nodes: [] } as never);
    const r = await Promise.race([
      deps.start("n1", { id: 100, name: "web", type: "qemu", choice: "shutdown", state: "waiting" }).then(() => "started"),
      new Promise((done) => setTimeout(() => done("waited without reading the task"), 3000)),
    ]);
    assert.equal(r, "started");
  } finally {
    c.done();
  }
});
