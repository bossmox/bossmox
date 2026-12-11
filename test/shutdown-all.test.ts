import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "../src/auth.js";
import { PveError } from "../src/pve.js";
import { createShutdownAll, guestStorages, type ShutdownDeps, type ShutdownRecord, selfDisks } from "../src/shutdown-all.js";

const root = { username: "root@pam", ticket: "t" } as unknown as Session;
const MAC = "bc:24:11:27:7d:d8";

type Guest = { id: number; type: "qemu" | "lxc"; name: string; node: string; status: string; config: Record<string, string> };
type Lab = ReturnType<typeof makeLab>;

/** bmx8lab as the 2026-12-09 lab run had it, with BossMox in HA on the SAN and two HA rules naming it. */
function makeLab(opts: { selfHa?: boolean; disarm?: boolean } = {}) {
  const lab = {
    cluster: "bmx8lab",
    quorate: true,
    online: new Map([
      ["n1", true],
      ["n2", true],
      ["n3", true],
    ]),
    ceph: false,
    armed: "armed",
    canDisarm: opts.disarm ?? true,
    guests: [
      {
        id: 100,
        type: "qemu",
        name: "bossmox",
        node: "n1",
        status: "running",
        config: {
          name: "bossmox",
          onboot: "1",
          net0: `virtio=${MAC.toUpperCase()},bridge=vmbr0`,
          scsi0: "SAN:vm-100-disk-0,aio=native,size=1G",
          ide2: "SAN:vm-100-cloudinit,media=cdrom",
        },
      },
      { id: 101, type: "qemu", name: "web", node: "n3", status: "running", config: { name: "web", onboot: "1", scsi0: "SAN:vm-101-disk-0,size=1G" } },
      { id: 102, type: "qemu", name: "db", node: "n2", status: "running", config: { name: "db", scsi0: "SAN:vm-102-disk-0,size=1G" } },
      { id: 103, type: "lxc", name: "cache", node: "n1", status: "stopped", config: { hostname: "cache", rootfs: "SAN:vm-103-disk-0,size=1G" } },
    ] as Guest[],
    ha: [{ sid: "vm:102", state: "started" }, ...(opts.selfHa === false ? [] : [{ sid: "vm:100", state: "started", max_restart: 2 }])] as Record<string, string | number>[],
    rules:
      opts.selfHa === false
        ? []
        : ([
            { rule: "r-both", type: "node-affinity", resources: "vm:100,vm:102", nodes: "n1:2,n2:1", order: 1, digest: "x" },
            { rule: "r-self", type: "node-affinity", resources: "vm:100", nodes: "n1", strict: 1, order: 2, digest: "x" },
          ] as Record<string, string | number>[]),
    /** Volumes that exist on the SAN, by id: the cloud-init one stays while BossMox runs (lab 2026-12-09). */
    san: new Set(["SAN:vm-100-disk-0", "SAN:vm-100-cloudinit"]),
    localAvail: 20 * 1024 ** 3,
    snapshots: [] as string[],
    calls: [] as string[],
    /** The record as saved when BossMox's own node was asked to shut down. */
    savedAtLast: null as ShutdownRecord | null,
    failMove: false,
    onHaStop: null as null | (() => void),
    /** HA's stop request refused: the shutdown stops at that step. */
    failHaStop: false,
    /** BossMox hasn't restarted since its cloud-init drive moved: the old volume is still open and can't be deleted. */
    holdOpen: false,
    /** Proxmox's HA status without its fencing entry, as just after power on. */
    hideFencing: false,
    /** /cluster/ha/rules fails with a 500. */
    rulesFail: false,
    /** Nothing answers once every node is off (BossMox outside the cluster). */
    deadWhenAllOff: false,
    /** Proxmox refuses to shut this node down. */
    refusePower: "" as string,
    /** Addresses on n1's own network cards. */
    cards: [] as { address?: string }[],
    /** Called as a node is asked to shut down. */
    onPower: null as null | ((node: string) => void),
    /** Task status reads that still say "running". */
    slowTasks: 0,
    taskTickets: [] as string[],
    /** What /cluster/status throws once every node is off. */
    statusError: null as Error | null,
    /** The majority follows how many nodes are on. */
    autoQuorum: false,
    /** Proxmox lists nodes and guests in a different order on each read (lab 2026-12-09). */
    shuffle: false,
    statusReads: 0,
    vmReads: 0,
    /** This guest never starts. */
    refuseStart: 0,
    /** Proxmox won't delete this volume. */
    refuseDelete: "",
  };
  return lab;
}

function fakePve(lab: Lab, saved: () => ShutdownRecord | null) {
  const guest = (id: number) => lab.guests.find((g) => g.id === id) as Guest;
  const vol = (v: string) => v.split(",")[0] as string;
  const get = async (path: string, ticket?: string): Promise<unknown> => {
    if (path === "/cluster/status" && lab.statusError && ![...lab.online.values()].some(Boolean)) throw lab.statusError;
    if (path === "/cluster/status" && lab.deadWhenAllOff && ![...lab.online.values()].some(Boolean)) throw new Error("connect ECONNREFUSED");
    if (path === "/cluster/status")
      return [
        // The majority goes with the nodes when autoQuorum is set.
        { type: "cluster", name: lab.cluster, quorate: lab.quorate && (!lab.autoQuorum || [...lab.online.values()].filter(Boolean).length * 2 > lab.online.size) ? 1 : 0 },
        ...((x) => (lab.shuffle && lab.statusReads++ % 2 ? x.reverse() : x))([...lab.online].map(([name, on]) => ({ type: "node", name, online: on ? 1 : 0, ip: `10.0.0.${name.slice(1)}` }))),
      ];
    if (path === "/cluster/ceph/metadata") {
      if (lab.ceph) return { mon: { "n1:x": { hostname: "n1" } } };
      throw new Error("not installed");
    }
    if (path === "/cluster/resources?type=vm" && lab.shuffle && lab.vmReads++ % 2)
      return [...lab.guests].reverse().map((g) => ({ vmid: g.id, type: g.type, node: g.node, name: g.name, status: g.status }));
    if (path === "/cluster/resources?type=vm") return lab.guests.map((g) => ({ vmid: g.id, type: g.type, node: g.node, name: g.name, status: g.status }));
    if (path === "/cluster/ha/resources") return lab.ha.map((h) => ({ ...h }));
    if (path.startsWith("/cluster/ha/resources/")) return { ...lab.ha.find((h) => h.sid === decodeURIComponent(path.split("/").pop() as string)), digest: "d", type: "vm" };
    if (path === "/cluster/ha/status") return [{ name: "current" }, { name: "manager_status" }, ...(lab.canDisarm ? [{ name: "disarm-ha" }, { name: "arm-ha" }] : [])];
    if (path === "/cluster/ha/status/current") return [{ type: "quorum" }, ...(!lab.hideFencing && (lab.ha.length || lab.armed !== "armed") ? [{ type: "fencing", "armed-state": lab.armed }] : [])];
    if (path === "/cluster/ha/rules") {
      if (lab.rulesFail) throw new PveError(500, "rules unreadable");
      return lab.rules.map((r) => ({ ...r }));
    }
    if (path === "/storage")
      return [
        { storage: "SAN", type: "lvm", shared: 1 },
        { storage: "local", type: "dir" },
        { storage: "nas", type: "nfs" },
      ];
    let m = path.match(/^\/nodes\/(\w+)\/(qemu|lxc)\/(\d+)\/config\?current=1$/) ?? path.match(/^\/nodes\/(\w+)\/(qemu|lxc)\/(\d+)\/config$/);
    if (m) {
      if (!lab.online.get(m[1] as string)) throw new Error("node is off");
      return { ...guest(Number(m[3])).config };
    }
    if (/\/qemu\/100\/snapshot$/.test(path)) return [...lab.snapshots.map((name) => ({ name })), { name: "current" }];
    m = path.match(/^\/nodes\/(\w+)\/storage(\?content=images)?$/);
    if (m)
      return [
        { storage: "local", type: "dir", active: 1, enabled: 1, avail: lab.localAvail },
        { storage: "SAN", type: "lvm", active: lab.san.size >= 0 ? 1 : 0, enabled: 1, avail: 50 * 1024 ** 3, shared: 1 },
        { storage: "nas", type: "nfs", active: 1, enabled: 1, avail: 50 * 1024 ** 3, shared: 1 },
      ];
    m = path.match(/^\/nodes\/n1\/storage\/(\w+)\/content\?vmid=100$/);
    if (m) return [...lab.san].filter((v) => v.startsWith(`${m?.[1]}:`) && v.includes("100")).map((volid) => ({ volid }));
    if (/^\/nodes\/\w+\/network$/.test(path)) return lab.cards;
    if (/\/tasks\/.+\/status$/.test(path)) lab.taskTickets.push(ticket ?? "");
    if (/\/tasks\/.+\/status$/.test(path) && lab.slowTasks > 0 && lab.slowTasks--) return { status: "running" };
    if (/\/tasks\/.+\/status$/.test(path)) return { status: "stopped", exitstatus: path.includes("FAIL") ? "move failed" : "OK" };
    throw new Error(`unexpected GET ${path}`);
  };
  const post = async (path: string, _s: unknown, form: Record<string, string> = {}): Promise<unknown> => {
    lab.calls.push(`POST ${path} ${JSON.stringify(form)}`);
    const move = path.match(/^\/nodes\/n1\/qemu\/100\/move_disk$/);
    if (move) {
      if (lab.failMove) return "UPID:n1:FAIL";
      const g = guest(100);
      const old = vol(g.config[form.disk as string] as string);
      const rest = (g.config[form.disk as string] as string).slice(old.length);
      const base = old.split(/[:/]/).pop()?.replace(".qcow2", "") as string;
      const next = form.storage === "local" ? `local:100/${base}.qcow2` : form.storage === "nas" ? `nas:100/${base}.${form.format === "qcow2" ? "qcow2" : "raw"}` : `${form.storage}:${base}`;
      if (form.storage === "nas") lab.san.add(next);
      if (form.storage === "SAN") {
        if (lab.san.has(next)) return "UPID:n1:FAIL";
        lab.san.add(next);
      }
      g.config[form.disk as string] = next + rest;
      // A running VM keeps its old cloud-init volume open, so it's left behind.
      if ((old.startsWith("SAN:") || old.startsWith("nas:")) && !old.includes("cloudinit")) lab.san.delete(old);
      return "UPID:n1:move";
    }
    if (path === "/cluster/ha/status/disarm-ha") {
      lab.armed = "disarmed";
      return null;
    }
    if (path === "/cluster/ha/status/arm-ha") {
      lab.armed = "armed";
      return null;
    }
    const stopall = path.match(/^\/nodes\/(\w+)\/stopall$/);
    if (stopall) {
      assert.ok(form.vms, "stopall is never called without a list: it would stop BossMox too");
      for (const id of (form.vms as string).split(",")) guest(Number(id)).status = "stopped";
      return `UPID:${stopall[1]}:stopall`;
    }
    const power = path.match(/^\/nodes\/(\w+)\/status$/);
    if (power) {
      if (power[1] === lab.refusePower) throw new Error("refused by the test");
      lab.onPower?.(power[1] as string);
      if (power[1] === "n1") lab.savedAtLast = structuredClone(saved());
      lab.online.set(power[1] as string, false);
      for (const g of lab.guests) if (g.node === power[1]) g.status = "stopped";
      return null;
    }
    const start = path.match(/\/(qemu|lxc)\/(\d+)\/status\/start$/);
    if (start) {
      if (Number(start[2]) === lab.refuseStart) throw new Error("refused by the test");
      guest(Number(start[2])).status = "running";
      return "UPID:x:start";
    }
    if (path === "/cluster/ha/resources") {
      lab.ha.push({ ...form });
      return null;
    }
    if (path === "/cluster/ha/rules") {
      // Proxmox refuses a rule naming a guest that isn't in HA.
      for (const sid of String(form.resources).split(",")) if (!lab.ha.some((h) => h.sid === sid)) throw new Error(`${sid} isn't in HA`);
      lab.rules.push({ ...form });
      return null;
    }
    throw new Error(`unexpected POST ${path}`);
  };
  const put = async (path: string, _s: unknown, form: Record<string, string> = {}): Promise<unknown> => {
    lab.calls.push(`PUT ${path} ${JSON.stringify(form)}`);
    const res = path.match(/^\/cluster\/ha\/resources\/(.+)$/);
    if (res) {
      const sid = decodeURIComponent(res[1] as string);
      const h = lab.ha.find((x) => x.sid === sid);
      if (!h) throw new Error("no such resource");
      if (lab.failHaStop && form.state === "stopped") throw new Error("HA refused");
      h.state = form.state as string;
      const g = guest(Number(sid.split(":")[1]));
      if (form.state === "stopped") {
        g.status = "stopped";
        lab.onHaStop?.();
      }
      return null;
    }
    const rule = path.match(/^\/cluster\/ha\/rules\/(.+)$/);
    if (rule) {
      const r = lab.rules.find((x) => x.rule === decodeURIComponent(rule[1] as string));
      if (r) r.resources = form.resources as string;
      return null;
    }
    throw new Error(`unexpected PUT ${path}`);
  };
  const del = async (path: string): Promise<unknown> => {
    lab.calls.push(`DELETE ${path}`);
    const res = path.match(/^\/cluster\/ha\/resources\/(.+)$/);
    if (res) {
      const sid = decodeURIComponent(res[1] as string);
      lab.ha = lab.ha.filter((h) => h.sid !== sid);
      // Proxmox takes it out of every rule and deletes a rule left empty (lab 2026-12-09).
      lab.rules = lab.rules
        .map((r) => ({
          ...r,
          resources: String(r.resources)
            .split(",")
            .filter((x) => x !== sid)
            .join(","),
        }))
        .filter((r) => r.resources);
      return null;
    }
    const content = path.match(/^\/nodes\/n1\/storage\/\w+\/content\/(.+)$/);
    if (content) {
      if (decodeURIComponent(content[1] as string) === lab.refuseDelete) throw new Error("refused by the test");
      if (lab.holdOpen && decodeURIComponent(content[1] as string).includes("cloudinit")) throw new Error("volume is in use");
      lab.san.delete(decodeURIComponent(content[1] as string));
      return "UPID:n1:imgdel";
    }
    throw new Error(`unexpected DELETE ${path}`);
  };
  return { get, post, put, delete: del };
}

function setup(lab: Lab, over: Partial<ShutdownDeps> & { record?: ShutdownRecord | null } = {}) {
  let saved: ShutdownRecord | null = over.record ?? null;
  let clock = 0;
  const audits: string[] = [];
  const deps: ShutdownDeps = {
    pve: fakePve(lab, () => saved) as never,
    busy: () => null,
    macs: () => new Set([MAC]),
    offOnPurpose: async () => new Set(),
    load: () => (saved ? structuredClone(saved) : null),
    save: (r) => {
      saved = structuredClone(r);
    },
    audit: (e) => audits.push(e),
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
    listHosts: () => ["10.0.0.1", "10.0.0.2", "10.0.0.3"],
    ...over,
  };
  const sa = createShutdownAll(deps);
  const settle = async () => {
    for (let i = 0; i < 5000 && sa.job()?.running; i++) await new Promise((r) => setImmediate(r));
  };
  return { sa, settle, audits, saved: () => saved };
}

async function shutDown(_lab: Lab, s: ReturnType<typeof setup>) {
  const p = await s.sa.plan(root);
  await s.sa.start(root, p.token, "BMX8LAB");
  await s.settle();
  return p;
}

test("the disks of BossMox's VM that must move, and the ones it can't take (ADR 0050)", () => {
  const storages = [
    { storage: "SAN", type: "lvm", shared: 1 },
    { storage: "nas", type: "nfs" },
    { storage: "local", type: "dir" },
    { storage: "n2only", type: "dir", nodes: "n2" },
  ];
  const { disks } = selfDisks({ scsi0: "SAN:vm-100-disk-0,size=4G", scsi1: "local:100/a.qcow2,size=1G", ide2: "SAN:vm-100-cloudinit,media=cdrom", net0: "virtio=AA" }, storages, "n1");
  assert.deepEqual(disks, [
    { slot: "scsi0", from: "SAN:vm-100-disk-0", cloudinit: false, sizeGb: 4 },
    { slot: "ide2", from: "SAN:vm-100-cloudinit", cloudinit: true, sizeGb: 0 },
  ]);
  assert.equal(selfDisks({ scsi0: "nas:100/a.qcow2,size=1G" }, storages, "n1").disks.length, 1, "an NFS share is shared, whatever its flag says");
  assert.equal(selfDisks({ scsi0: "n2only:100/a.qcow2,size=1G" }, storages, "n1").disks.length, 1, "another node's own storage isn't this one's");
  assert.match(selfDisks({ ide2: "nas:iso/alpine.iso,media=cdrom" }, storages, "n1").problem ?? "", /disc alpine.iso in, from nas/);
  assert.match(selfDisks({ efidisk0: "SAN:vm-100-disk-1,size=4M" }, storages, "n1").problem ?? "", /firmware disk on SAN/);
  assert.deepEqual(selfDisks({ ide2: "none,media=cdrom", scsi0: "local:100/a.qcow2" }, storages, "n1"), { disks: [], problem: null });
  assert.deepEqual(guestStorages({ scsi0: "SAN:vm-1-disk-0", mp0: "local:1/b.raw,mp=/d", ide2: "none,media=cdrom", net0: "x" }).sort(), ["SAN", "local"]);
});

test("the plan: BossMox's node last, BossMox out of HA with its rules kept, HA guests and others, and what starts by itself", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  assert.equal(p.cluster, "bmx8lab");
  assert.deepEqual(p.nodes, ["n2", "n3", "n1"], "BossMox's node goes last");
  assert.equal(p.last, "n1");
  assert.equal(p.disarm, true);
  assert.deepEqual(p.self?.ha, { state: "started", max_restart: "2" });
  assert.deepEqual(
    p.self?.rules.map((r) => r.rule),
    ["r-both", "r-self"],
  );
  assert.deepEqual(p.self?.rules[1], { rule: "r-self", type: "node-affinity", resources: "vm:100", nodes: "n1", strict: "1" }, "kept in full, without Proxmox's digest");
  assert.equal(p.self?.storage, "local");
  assert.equal(p.self?.format, "qcow2");
  assert.deepEqual(
    p.guests.filter((g) => g.boot).map((g) => g.name),
    ["bossmox", "web"],
  );
  assert.deepEqual(lab.calls, [], "a plan changes nothing");
});

test("shut down everything: the order the lab proved, each step read back, and the record saved before the last call", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "off", r.error ?? "");
  assert.deepEqual(
    lab.calls.map((c) => c.split(" {")[0]),
    [
      "DELETE /cluster/ha/resources/vm%3A100",
      "POST /nodes/n1/qemu/100/move_disk",
      "POST /nodes/n1/qemu/100/move_disk",
      "PUT /cluster/ha/resources/vm%3A102",
      "POST /nodes/n3/stopall",
      "POST /cluster/ha/status/disarm-ha",
      "POST /nodes/n2/status",
      "POST /nodes/n3/status",
      "POST /nodes/n1/status",
    ],
  );
  assert.match(lab.calls[4] as string, /"vms":"101","force-stop":"1","timeout":"180"/);
  assert.match(lab.calls[5] as string, /"resource-mode":"freeze"/);
  assert.equal(lab.savedAtLast?.result, "off", "BossMox goes down with its node, so the record says so first");
  assert.deepEqual(r.leftovers, [{ node: "n1", volume: "SAN:vm-100-cloudinit" }], "the cloud-init volume BossMox still held is kept for later");
  assert.ok(lab.guests.find((g) => g.id === 100)?.config.scsi0?.startsWith("local:"), "BossMox's disk is on its node's own storage");
  assert.deepEqual(s.audits, ["shutdown-all", "shutdown-all-off"]);
});

test("Start them again: waits for the nodes, then HA, BossMox's disks, HA entry and rules, and the guests that ran", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  // BossMox comes back with its node alone first.
  lab.online.set("n1", true);
  lab.quorate = false;
  assert.match((await s.sa.waitingFor(root)) ?? "", /majority/);
  lab.quorate = true;
  assert.match((await s.sa.waitingFor(root)) ?? "", /Waiting for n2, n3/);
  await assert.rejects(s.sa.restore(root), /Waiting for n2, n3/);
  lab.online.set("n2", true);
  lab.online.set("n3", true);
  assert.equal(await s.sa.waitingFor(root), null);
  lab.calls.length = 0;
  await s.sa.restore(root);
  await s.settle();
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "started", r.error ?? "");
  assert.equal(lab.armed, "armed");
  assert.equal(lab.guests.find((g) => g.id === 100)?.config.scsi0, "SAN:vm-100-disk-0,aio=native,size=1G", "BossMox's disk is back on the SAN");
  assert.equal(lab.guests.find((g) => g.id === 100)?.config.ide2, "SAN:vm-100-cloudinit,media=cdrom");
  assert.deepEqual(
    lab.ha.find((h) => h.sid === "vm:100"),
    { sid: "vm:100", state: "started", max_restart: "2" },
  );
  assert.equal(lab.rules.find((x) => x.rule === "r-both")?.resources, "vm:102,vm:100", "put back in the rule that kept going");
  assert.deepEqual(
    lab.rules.find((x) => x.rule === "r-self"),
    { rule: "r-self", type: "node-affinity", resources: "vm:100", nodes: "n1", strict: "1" },
    "the rule Proxmox deleted is made again",
  );
  assert.equal(lab.ha.find((h) => h.sid === "vm:102")?.state, "started");
  assert.equal(lab.guests.find((g) => g.id === 101)?.status, "running");
  assert.equal(lab.guests.find((g) => g.id === 103)?.status, "stopped", "what wasn't running stays off");
  assert.ok(lab.calls.indexOf("POST /cluster/ha/status/arm-ha {}") === 0, "HA is armed first");
  assert.ok(
    lab.calls.some((c) => c === "DELETE /nodes/n1/storage/SAN/content/SAN%3Avm-100-cloudinit"),
    "the leftover is deleted before the cloud-init drive moves back",
  );
  await assert.rejects(s.sa.restore(root), /nothing to start again/);
});

test("the leftover is kept when BossMox's VM uses it again: compared by the whole volume id", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  for (const n of ["n1", "n2", "n3"]) lab.online.set(n, true);
  // Someone put the old cloud-init drive back by hand.
  (lab.guests[0] as Guest).config.ide2 = "SAN:vm-100-cloudinit,media=cdrom";
  await s.sa.restore(root);
  await s.settle();
  assert.ok(lab.san.has("SAN:vm-100-cloudinit"));
  assert.ok(!lab.calls.some((c) => c.startsWith("DELETE /nodes/")), "nothing in use is deleted");
  assert.match((s.sa.job() as ShutdownRecord).notes.join(" "), /in use by BossMox's VM again/);
});

test("refusals, each with its reason, before anything changes", async () => {
  const cases: [string, (l: Lab) => void, RegExp, Partial<ShutdownDeps>?][] = [
    ["no majority", (l) => (l.quorate = false), /lost its majority/],
    ["a node down that BossMox didn't shut down", (l) => l.online.set("n3", false), /n3 is offline, and BossMox didn't shut it down/],
    ["Ceph", (l) => (l.ceph = true), /runs Ceph/],
    ["HA without disarm", (l) => (l.canDisarm = false), /no way to turn HA off for the whole cluster/],
    ["BossMox doesn't start at boot", (l) => ((l.guests[0] as Guest).config.onboot = "0"), /doesn't start at boot/],
    ["BossMox has snapshots", (l) => (l.snapshots = ["before"]), /has snapshots/],
    ["no room on its node", (l) => (l.localAvail = 1024 ** 3), /no storage of its own with room for BossMox's disks \(2 GB\)/],
    ["a disc from the SAN", (l) => ((l.guests[0] as Guest).config.ide0 = "SAN:iso/alpine.iso,media=cdrom"), /disc alpine.iso in, from SAN/],
    ["something else is changing the cluster", () => {}, /removing bmx8-node4.*Wait/, { busy: () => "BossMox is removing bmx8-node4 from the cluster." }],
  ];
  for (const [what, change, why, over] of cases) {
    const lab = makeLab();
    change(lab);
    const s = setup(lab, over);
    await assert.rejects(s.sa.plan(root), why, what);
    assert.deepEqual(lab.calls, [], `${what}: nothing changed`);
  }
  const lab = makeLab();
  await assert.rejects(setup(lab).sa.plan({ username: "admin@pve", ticket: "t" } as unknown as Session), /needs root@pam/);
  // A node BossMox shut down on purpose is fine: it's off already.
  const off = makeLab();
  off.online.set("n3", false);
  const p = await setup(off, { offOnPurpose: async () => new Set(["n3"]) }).sa.plan(root);
  assert.deepEqual(p.off, ["n3"]);
  assert.deepEqual(p.nodes, ["n2", "n1"]);
});

test("confirmed with the cluster's name, and refused when the cluster changed since the plan", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  await assert.rejects(s.sa.start(root, p.token, "n1"), /wasn't confirmed/);
  await assert.rejects(s.sa.start(root, "nope", "bmx8lab"), /expired/);
  const again = await s.sa.plan(root);
  (lab.guests[3] as Guest).status = "running";
  await assert.rejects(s.sa.start(root, again.token, "bmx8lab"), /changed since you opened this/);
  assert.deepEqual(lab.calls, []);
});

test("a guest that stops by itself isn't asked again, and stopall never runs without a list", async () => {
  const lab = makeLab();
  lab.onHaStop = () => {
    (lab.guests[1] as Guest).status = "stopped";
  };
  const s = setup(lab);
  await shutDown(lab, s);
  assert.equal(s.sa.job()?.result, "off");
  assert.ok(!lab.calls.some((c) => c.includes("stopall")));
});

test("BossMox outside the cluster: every node shuts down and BossMox stays up for Start them again", async () => {
  const lab = makeLab({ selfHa: false });
  const s = setup(lab, { macs: () => new Set(["aa:aa:aa:aa:aa:aa"]) });
  const p = await shutDown(lab, s);
  assert.equal(p.last, null);
  assert.equal(p.self, null);
  assert.deepEqual(
    lab.calls.filter((c) => c.includes("/status {")).map((c) => c.split(" ")[1]),
    ["/nodes/n1/status", "/nodes/n2/status", "/nodes/n3/status"],
  );
  assert.ok(
    lab.calls.some((c) => c.startsWith("POST /nodes/n1/stopall") && c.includes('"vms":"100"')),
    "a VM that isn't BossMox is shut down as any other",
  );
  assert.equal(s.sa.job()?.result, "off");
});

test("a step that fails stops the shutdown there; Finish carries on, Start them again undoes", async () => {
  const lab = makeLab();
  lab.failMove = true;
  const s = setup(lab);
  await shutDown(lab, s);
  let r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "stopped");
  assert.match(r.error ?? "", /Move BossMox's disk scsi0 to local on n1: move failed\. Nothing after it was done/);
  assert.ok(!lab.calls.some((c) => c.includes("/status {")), "no node was touched");
  await assert.rejects(s.sa.plan(root), /stopped part way/);
  lab.failMove = false;
  await s.sa.finish(root, "bmx8lab");
  await s.settle();
  r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "off", r.error ?? "");

  // The same failure, then undone.
  const lab2 = makeLab();
  lab2.failMove = true;
  const s2 = setup(lab2);
  await shutDown(lab2, s2);
  lab2.failMove = false;
  await s2.sa.restore(root);
  await s2.settle();
  const r2 = s2.sa.job() as ShutdownRecord;
  assert.equal(r2.result, "started", r2.error ?? "");
  assert.ok(
    lab2.ha.some((h) => h.sid === "vm:100"),
    "BossMox is back in HA",
  );
  assert.equal(lab2.guests.find((g) => g.id === 101)?.status, "running");
  assert.ok(!lab2.calls.some((c) => c.includes("arm-ha")), "HA was never disarmed, so it isn't armed again");
});

test("BossMox restarted part way: the record says so, and the shutdown can be finished", async () => {
  const lab = makeLab();
  const first = setup(lab);
  const p = await first.sa.plan(root);
  const mid: ShutdownRecord = {
    by: "root@pam",
    startedAt: 0,
    plan: (({ token: _t, ...rest }) => rest)(p),
    steps: [],
    restore: null,
    phase: "shutdown",
    running: true,
    result: null,
    error: null,
    leftovers: [],
    notes: [],
  };
  const s = setup(lab, { record: mid });
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "stopped");
  assert.match(r.error ?? "", /BossMox restarted part way through\. Finish carries on/);
  assert.equal(s.saved()?.result, "stopped", "saved as stopped");
  assert.equal(s.sa.running(), null);
});

test("nothing else starts while it runs, and it waits for the rest (R5)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  await s.sa.start(root, p.token, "bmx8lab");
  assert.match(s.sa.running() ?? "", /shutting everything down/);
  await assert.rejects(s.sa.plan(root), /shutting everything down/);
  await s.settle();
  assert.equal(s.sa.running(), null);
});

// Review 0.3.4 fixes: each test fails with its fix undone.

test("a second click can't start it twice: the first claims it before any wait (review 0.3.4 S M1)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  const [a, b] = await Promise.allSettled([s.sa.start(root, p.token, "bmx8lab"), s.sa.start(root, p.token, "bmx8lab")]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  await s.settle();
  assert.equal(lab.calls.filter((c) => c.startsWith("POST /nodes/n3/stopall")).length, 1, "the guests were shut down once");
});

test("Start them again doesn't wait for a node removed from the cluster since (review 0.3.4 F M1)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  lab.online.set("n1", true);
  lab.online.set("n2", true);
  assert.match((await s.sa.waitingFor(root)) ?? "", /Waiting for n3 .*remove it/);
  lab.online.delete("n3");
  assert.equal(await s.sa.waitingFor(root), null);
});

test("undo before BossMox restarted: guests come back first, its open cloud-init volume is a note (review 0.3.4 F M2)", async () => {
  const lab = makeLab();
  lab.failHaStop = true;
  lab.holdOpen = true;
  const s = setup(lab);
  await shutDown(lab, s);
  assert.equal(s.sa.job()?.result, "stopped");
  lab.failHaStop = false;
  await s.sa.restore(root);
  await s.settle();
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "started", r.error ?? "");
  assert.equal(lab.guests.find((g) => g.id === 101)?.status, "running");
  assert.equal(lab.ha.find((h) => h.sid === "vm:102")?.state, "started");
  assert.match(r.notes.join(" "), /couldn't be deleted yet/);
  assert.equal(lab.guests[0]?.config.scsi0, "SAN:vm-100-disk-0,aio=native,size=1G", "the disk that could go back did");
});

test("Finish is confirmed with the cluster's name and redoes the guests started since (review 0.3.4 F M3)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  lab.refusePower = "n2";
  // The shutdown stops at the last node instead: make it refuse, so Finish has work left.
  lab.refusePower = "n1";
  await s.sa.start(root, p.token, "bmx8lab");
  await s.settle();
  assert.equal(s.sa.job()?.result, "stopped");
  await assert.rejects(s.sa.finish(root, "nope"), /wasn't confirmed/);
  // Someone started a guest on BossMox's node meanwhile.
  lab.guests.push({ id: 104, type: "qemu", name: "late", node: "n1", status: "running", config: { name: "late" } });
  lab.refusePower = "";
  await s.sa.finish(root, "BMX8LAB");
  await s.settle();
  assert.equal(s.sa.job()?.result, "off", s.sa.job()?.error ?? "");
  assert.ok(
    lab.calls.some((c) => c.startsWith("POST /nodes/n1/stopall") && c.includes('"vms":"104"')),
    "the guest started since was shut down by the guests step, not just with its node",
  );
  assert.ok(
    s.sa.job()?.plan.guests.some((g) => g.id === 104 && g.running),
    "and is started again by Start them again",
  );
});

test("Finish refuses when BossMox's VM moved to another node (review 0.3.4 G M5)", async () => {
  const lab = makeLab();
  lab.failMove = true;
  const s = setup(lab);
  await shutDown(lab, s);
  (lab.guests[0] as Guest).node = "n2";
  await assert.rejects(s.sa.finish(root, "bmx8lab"), /BossMox's VM is on n2 now/);
});

test("refused when BossMox's node list can't reach its own node once the others are off (review 0.3.4 F M4)", async () => {
  const lab = makeLab();
  const s = setup(lab, { listHosts: () => ["10.0.0.2", "10.0.0.3"] });
  await assert.rejects(s.sa.plan(root), /node list doesn't have n1's own address \(10\.0\.0\.1\)/);
});

test("Start them again never takes a missing HA state as armed (review 0.3.4 G H3)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  for (const n of ["n1", "n2", "n3"]) lab.online.set(n, true);
  lab.hideFencing = true;
  await s.sa.restore(root);
  await s.settle();
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "stopped");
  assert.match(r.error ?? "", /didn't say whether HA is on/);
  assert.equal(lab.armed, "disarmed");
});

test("two running guests with BossMox's network address, or BossMox in a container: refused (review 0.3.4 G H1)", async () => {
  const lab = makeLab();
  lab.guests.push({ id: 109, type: "qemu", name: "copy", node: "n2", status: "running", config: { name: "copy", net0: `virtio=${MAC},bridge=vmbr0` } });
  await assert.rejects(setup(lab).sa.plan(root), /bossmox and copy both have BossMox's network address/);
  const lab2 = makeLab({ selfHa: false });
  (lab2.guests[0] as Guest).config.net0 = "virtio=AA:AA:AA:AA:AA:AA";
  lab2.guests.push({ id: 110, type: "lxc", name: "bmxct", node: "n1", status: "running", config: { hostname: "bmxct", net0: `name=eth0,hwaddr=${MAC}` } });
  await assert.rejects(setup(lab2).sa.plan(root), /runs in the container bmxct/);
});

test("an HA rules list that can't be read refuses, instead of losing BossMox's rules (review 0.3.4 G M1)", async () => {
  const lab = makeLab();
  lab.rulesFail = true;
  await assert.rejects(setup(lab).sa.plan(root), /rules unreadable/);
});

test("BossMox's qcow2 disk goes back as qcow2 (review 0.3.4 G M4)", async () => {
  const lab = makeLab({ selfHa: false });
  (lab.guests[0] as Guest).config = { name: "bossmox", onboot: "1", net0: `virtio=${MAC},bridge=vmbr0`, scsi0: "nas:100/vm-100-disk-0.qcow2,size=1G" };
  lab.san.add("nas:100/vm-100-disk-0.qcow2");
  const s = setup(lab);
  await shutDown(lab, s);
  for (const n of ["n1", "n2", "n3"]) lab.online.set(n, true);
  await s.sa.restore(root);
  await s.settle();
  assert.equal(s.sa.job()?.result, "started", s.sa.job()?.error ?? "");
  assert.ok(lab.calls.some((c) => c.includes("move_disk") && c.includes('"storage":"nas"') && c.includes('"format":"qcow2"')));
  assert.equal(lab.guests[0]?.config.scsi0, "nas:100/vm-100-disk-0.qcow2,size=1G");
});

test("BossMox outside the cluster: no false 'didn't power off' note, and a refused node is noted (review 0.3.4 F L11, G M5)", async () => {
  const lab = makeLab({ selfHa: false });
  lab.deadWhenAllOff = true;
  const s = setup(lab, { macs: () => new Set(["aa:aa:aa:aa:aa:aa"]) });
  await shutDown(lab, s);
  assert.equal(s.sa.job()?.result, "off");
  assert.deepEqual(s.sa.job()?.notes, []);
  const lab2 = makeLab({ selfHa: false });
  lab2.refusePower = "n2";
  const s2 = setup(lab2, { macs: () => new Set(["aa:aa:aa:aa:aa:aa"]) });
  await shutDown(lab2, s2);
  assert.match(s2.sa.job()?.notes.join(" ") ?? "", /Proxmox refused to shut down n2: refused by the test/);
});

test("a rule made again names only the guests still in HA (review 0.3.4 G L6)", async () => {
  const lab = makeLab();
  lab.ha.push({ sid: "vm:105", state: "started" });
  lab.rules = [{ rule: "pair", type: "node-affinity", resources: "vm:100,vm:105", nodes: "n1", order: 1, digest: "x" }];
  const s = setup(lab);
  await shutDown(lab, s);
  // vm:105 left HA while the cluster was off; Proxmox deleted the rule with it.
  lab.ha = lab.ha.filter((h) => h.sid !== "vm:105");
  lab.rules = [];
  for (const n of ["n1", "n2", "n3"]) lab.online.set(n, true);
  await s.sa.restore(root);
  await s.settle();
  assert.equal(s.sa.job()?.result, "started", s.sa.job()?.error ?? "");
  assert.equal(lab.rules.find((r) => r.rule === "pair")?.resources, "vm:100");
});

test("signing out stops it at the next step, and the job's sign-in is kept fresh meanwhile (review 0.3.4 G M3)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  const me = { username: "root@pam", ticket: "t" } as unknown as Session;
  await s.sa.start(me, p.token, "bmx8lab");
  assert.equal(s.sa.session(), me, "its sign-in is the busy one");
  (me as { ended?: boolean }).ended = true;
  await s.settle();
  assert.equal(s.sa.job()?.result, "stopped");
  assert.match(s.sa.job()?.error ?? "", /signed out before/);
  assert.equal(s.sa.session(), null);
  assert.ok(!lab.calls.some((c) => c.includes("/status {")), "no node was shut down");
});

// Review 0.3.4 round 2: each test fails with its fix undone.

test("BossMox's node list written with names, or its management address, still counts (review 0.3.4 round 2)", async () => {
  const lab = makeLab();
  await setup(lab, { listHosts: () => ["n1.lan", "10.0.0.2"] }).sa.plan(root);
  await setup(lab, { listHosts: () => ["pve1.lan"], lookup: async () => ["10.0.0.1"] }).sa.plan(root);
  lab.cards = [{ address: "192.168.9.1" }];
  await setup(lab, { listHosts: () => ["192.168.9.1"] }).sa.plan(root);
  await assert.rejects(setup(lab, { listHosts: () => ["pve1.lan"], lookup: async () => ["10.9.9.9"] }).sa.plan(root), /doesn't have n1's own address/);
});

test("Finish redoes HA, guests and nodes when the other nodes are back with the majority (review 0.3.4 round 2)", async () => {
  const lab = makeLab();
  lab.autoQuorum = true;
  const s = setup(lab);
  const p = await s.sa.plan(root);
  lab.refusePower = "n1";
  await s.sa.start(root, p.token, "bmx8lab");
  await s.settle();
  assert.equal(s.sa.job()?.result, "stopped");
  // Someone powered the others on again and turned HA back on; db runs again.
  for (const n of ["n2", "n3"]) lab.online.set(n, true);
  lab.armed = "armed";
  (lab.guests.find((g) => g.id === 102) as Guest).status = "running";
  (lab.ha.find((h) => h.sid === "vm:102") as Record<string, string>).state = "started";
  lab.refusePower = "";
  lab.calls.length = 0;
  await s.sa.finish(root, "bmx8lab");
  await s.settle();
  assert.equal(s.sa.job()?.result, "off", s.sa.job()?.error ?? "");
  assert.ok(
    lab.calls.some((c) => c.startsWith("PUT /cluster/ha/resources/vm%3A102") && c.includes('"stopped"')),
    "db is stopped through HA",
  );
  assert.ok(
    lab.calls.some((c) => c.startsWith("POST /cluster/ha/status/disarm-ha")),
    "HA is turned off again",
  );
  for (const n of ["n2", "n3"]) assert.ok(lab.calls.includes(`POST /nodes/${n}/status {"command":"shutdown"}`), `${n} is shut down again`);
});

test("a sign-out while the other nodes go down doesn't leave BossMox's node up alone (review 0.3.4 round 2)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  const me = { username: "root@pam", ticket: "t" } as unknown as Session;
  lab.onPower = (n) => {
    if (n === "n3") (me as { ended?: boolean }).ended = true;
  };
  await s.sa.start(me, p.token, "bmx8lab");
  await s.settle();
  assert.equal(s.sa.job()?.result, "off", s.sa.job()?.error ?? "");
  assert.equal(lab.online.get("n1"), false);
});

test("a long wait reads the session's ticket each time (review 0.3.4 round 2)", async () => {
  const lab = makeLab();
  lab.slowTasks = 3;
  const me = { username: "root@pam", ticket: "t" } as unknown as Session;
  const s = setup(lab, {
    wait: async () => {
      (me as { ticket: string }).ticket = "t2";
    },
  });
  const p = await s.sa.plan(root);
  await s.sa.start(me, p.token, "bmx8lab");
  await s.settle();
  // The first wait began with "t"; its next read uses the renewed ticket.
  assert.deepEqual(lab.taskTickets.slice(0, 2), ["t", "t2"]);
});

test("BossMox outside the cluster: a Proxmox answer never counts as every node off (review 0.3.4 round 2)", async () => {
  const lab = makeLab({ selfHa: false });
  lab.statusError = new PveError(500, "busy");
  const s = setup(lab, { macs: () => new Set(["aa:aa:aa:aa:aa:aa"]) });
  await shutDown(lab, s);
  assert.match(s.sa.job()?.notes.join(" ") ?? "", /didn't power off/);
});

test("Start them again with nothing left in HA: no state to read, nothing to arm (review 0.3.4 round 2)", async () => {
  const lab = makeLab();
  // BossMox is the only HA guest; it's taken out of HA before HA is turned off.
  lab.ha = lab.ha.filter((h) => h.sid === "vm:100");
  lab.rules = [{ rule: "r-self", type: "node-affinity", resources: "vm:100", nodes: "n1", strict: 1, order: 2, digest: "x" }];
  const s = setup(lab);
  await shutDown(lab, s);
  assert.equal(s.sa.job()?.result, "off", s.sa.job()?.error ?? "");
  for (const n of ["n1", "n2", "n3"]) lab.online.set(n, true);
  // And Proxmox reports no state at all (unverified on a real cluster).
  lab.hideFencing = true;
  await s.sa.restore(root);
  await s.settle();
  assert.equal(s.sa.job()?.result, "started", s.sa.job()?.error ?? "");
  assert.ok(
    lab.ha.some((h) => h.sid === "vm:100"),
    "BossMox is back in HA",
  );
  assert.ok(
    lab.calls.some((c) => c.startsWith("POST /cluster/ha/status/arm-ha")),
    "HA was asked to turn on, as BossMox turned it off",
  );
  assert.equal(lab.armed, "armed");
});

test("a guest that won't start doesn't hold back BossMox's disks and HA entry (review 0.3.4 round 2)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  for (const n of ["n1", "n2", "n3"]) lab.online.set(n, true);
  lab.refuseStart = 101;
  await s.sa.restore(root);
  await s.settle();
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "stopped");
  assert.match(r.error ?? "", /web didn't start\. The rest was done/);
  assert.ok(
    lab.ha.some((h) => h.sid === "vm:100"),
    "BossMox is back in HA",
  );
  assert.equal(lab.guests[0]?.config.scsi0, "SAN:vm-100-disk-0,aio=native,size=1G", "its disk is back");
  // Once more, then it's left to the person and Start them again ends (review 0.3.4 round 3).
  await s.sa.restore(root);
  await s.settle();
  assert.equal(s.sa.job()?.result, "started", s.sa.job()?.error ?? "");
  assert.match(s.sa.job()?.notes.join(" ") ?? "", /web didn't start, again\. BossMox left it for you/);
});

test("Health's away list: Turn HA back on for a node that isn't coming back (review 0.3.4 round 2)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  for (const n of ["n1", "n2"]) lab.online.set(n, true);
  assert.deepEqual(await s.sa.away(root), ["n3"]);
  assert.match((await s.sa.waitingFor(root)) ?? "", /turn HA back on \(Health check\)/);
});

test("a leftover that isn't cloud-init and can't be deleted stops Start them again once, after the rest (review 0.3.4 rounds 2 and 3)", async () => {
  const lab = makeLab({ selfHa: false });
  const s = setup(lab);
  await shutDown(lab, s);
  for (const n of ["n1", "n2", "n3"]) lab.online.set(n, true);
  const r = s.saved() as ShutdownRecord;
  // A data disk's old volume was left behind, and Proxmox won't delete it.
  lab.san.add("SAN:vm-100-disk-9");
  lab.refuseDelete = "SAN:vm-100-disk-9";
  r.leftovers.push({ node: "n1", volume: "SAN:vm-100-disk-9" });
  const s2 = setup(lab, { record: r });
  await s2.sa.restore(root);
  await s2.settle();
  assert.equal(s2.sa.job()?.result, "stopped");
  assert.match(s2.sa.job()?.error ?? "", /refused by the test/);
  assert.ok(s2.sa.job()?.restore?.some((x) => x.key === "self-ha-back" || x.key.startsWith("back:")) !== undefined);
  await s2.sa.restore(root);
  await s2.settle();
  assert.equal(s2.sa.job()?.result, "started", s2.sa.job()?.error ?? "");
  assert.match(s2.sa.job()?.notes.join(" ") ?? "", /again\. BossMox left it for you/);
});

test("Finish: a guest HA ignores is plain, and one put in HA since gets the HA stop step (review 0.3.4 round 3)", async () => {
  const lab = makeLab({ selfHa: false });
  lab.ha = [];
  const s = setup(lab);
  const p = await s.sa.plan(root);
  assert.equal(p.disarm, false);
  lab.refusePower = "n1";
  await s.sa.start(root, p.token, "bmx8lab");
  await s.settle();
  assert.equal(s.sa.job()?.result, "stopped");
  for (const n of ["n2", "n3"]) lab.online.set(n, true);
  lab.guests.push({ id: 107, type: "qemu", name: "ign", node: "n2", status: "running", config: { name: "ign" } });
  lab.guests.push({ id: 108, type: "qemu", name: "newha", node: "n3", status: "running", config: { name: "newha" } });
  lab.ha.push({ sid: "vm:107", state: "ignored" }, { sid: "vm:108", state: "started" });
  lab.refusePower = "";
  await s.sa.finish(root, "bmx8lab");
  await s.settle();
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "off", r.error ?? "");
  assert.equal(r.plan.guests.find((g) => g.id === 107)?.ha, null, "ignored counts as plain");
  assert.ok(
    r.steps.some((x) => x.key === "ha-stop"),
    "an HA stop step was added",
  );
  assert.equal(lab.ha.find((h) => h.sid === "vm:108")?.state, "stopped");
  assert.ok(
    r.steps.some((x) => x.key === "disarm"),
    "and HA is turned off before the nodes",
  );
  assert.equal(lab.armed, "disarmed");
});

test("Finish: a planned HA guest taken out of HA since is shut down as a plain one (review 0.3.4 round 3)", async () => {
  const lab = makeLab();
  const s = setup(lab);
  const p = await s.sa.plan(root);
  // HA's stop is refused, so the shutdown stops before anything is off.
  lab.failHaStop = true;
  await s.sa.start(root, p.token, "bmx8lab");
  await s.settle();
  assert.equal(s.sa.job()?.result, "stopped");
  lab.failHaStop = false;
  lab.ha = lab.ha.filter((h) => h.sid !== "vm:102");
  await s.sa.finish(root, "bmx8lab");
  await s.settle();
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "off", r.error ?? "");
  assert.equal(r.plan.guests.find((g) => g.id === 102)?.ha, null);
});

test("Proxmox listing nodes and guests in another order isn't a change: the shutdown starts (lab 2026-12-09)", async () => {
  const lab = makeLab();
  lab.shuffle = true;
  const s = setup(lab);
  const p = await s.sa.plan(root);
  assert.deepEqual(p.nodes, ["n2", "n3", "n1"], "by name, BossMox's node last");
  await s.sa.start(root, p.token, "bmx8lab");
  await s.settle();
  assert.equal(s.sa.job()?.result, "off", s.sa.job()?.error ?? "");
});

test("a stopped Remove holding guests out of HA: Start them again waits; Shut down everything doesn't (review 0.3.4 i L2)", async () => {
  const lab = makeLab();
  let held: string | null = "Removing n4 stopped part way, with guests HA had frozen there. Finish it or set it aside (Discard) first.";
  const s = setup(lab, { restoreHeld: () => held });
  await shutDown(lab, s);
  lab.online.set("n1", true);
  lab.online.set("n2", true);
  lab.online.set("n3", true);
  await assert.rejects(s.sa.restore(root), /Removing n4 stopped part way/);
  held = null;
  await s.sa.restore(root);
  await s.settle();
  assert.equal(s.sa.job()?.result, "started", s.sa.job()?.error ?? "");
});

test("shut down everything: each step that waits shows its wait as it runs, and drops it when done (ADR 0051)", async () => {
  const lab = makeLab();
  const seen: { key: string; limitMs: number }[] = [];
  let saved: ShutdownRecord | null = null;
  const s = setup(lab, {
    save: (r) => {
      saved = structuredClone(r);
      for (const st of r.steps) if (st.state === "doing" && st.wait) seen.push({ key: st.key, limitMs: st.wait.limitMs });
    },
    load: () => (saved ? structuredClone(saved) : null),
  });
  await shutDown(lab, s);
  const r = s.sa.job() as ShutdownRecord;
  assert.equal(r.result, "off", r.error ?? "");
  assert.ok(seen.length > 0, "a wait was saved for the page while a step ran");
  assert.ok(
    seen.every((w) => w.limitMs > 0),
    "each with the most BossMox waits",
  );
  assert.ok(
    r.steps.every((st) => st.wait === undefined),
    "none left once the steps ended",
  );
});

// 0.3.5 review: a wait saved mid-step outlived a BossMox restart.
test("shut down everything: a saved wait is dropped when BossMox loads a shutdown it stopped part way", async () => {
  const lab = makeLab();
  const s = setup(lab);
  await shutDown(lab, s);
  const rec = structuredClone(s.sa.job() as ShutdownRecord);
  rec.running = true;
  const step = rec.steps[1];
  assert.ok(step);
  step.state = "doing";
  step.wait = { what: "step", since: 1, expectMs: 60_000, limitMs: 60_000 };
  let saved: ShutdownRecord | null = rec;
  setup(lab, {
    load: () => (saved ? structuredClone(saved) : null),
    save: (r) => {
      saved = structuredClone(r);
    },
  });
  assert.ok(saved, "loaded and saved again");
  assert.ok(
    (saved as ShutdownRecord).steps.every((st) => st.wait === undefined),
    "no wait left on any step",
  );
});
