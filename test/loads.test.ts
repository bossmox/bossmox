/*
 * The read-only loaders moved out of server.ts (ADR 0046), each given a fake Proxmox: what it asks for, what it does
 * when a part can't be read, and what it hands back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBackupsLoads } from "../src/loads/backups.js";
import { createClusterLoads } from "../src/loads/cluster.js";
import { createGuestsLoads } from "../src/loads/guests.js";
import { createNodesLoads } from "../src/loads/nodes.js";
import { createStorageLoads } from "../src/loads/storage.js";
import type { Overview } from "../src/model.js";
import type { Preferences } from "../src/preferences.js";
import { PveError } from "../src/pve.js";

/** Answers by path; a path given an Error fails with it; any path not listed fails as unknown. Records every path asked. */
function fakePve(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const pve = {
    get: async <T>(path: string): Promise<T> => {
      asked.push(path);
      if (!(path in answers)) throw new Error(`not in the fake: ${path}`);
      const a = answers[path];
      if (a instanceof Error) throw a;
      return a as T;
    },
  };
  return { pve: pve as never, asked };
}
const prefs = (p: Partial<Preferences> = {}): Preferences => ({ backupsElsewhere: false, updateCheck: true, keepFreePct: 20, ...p });
const RESOURCES = [
  { type: "node", node: "n1", status: "online", maxcpu: 4, cpu: 0.1, maxmem: 8 * 1024 ** 3, mem: 1024 ** 3 },
  { type: "node", node: "n2", status: "online", maxcpu: 4, cpu: 0.1, maxmem: 8 * 1024 ** 3, mem: 1024 ** 3 },
  { type: "qemu", vmid: 100, node: "n1", name: "web", status: "running" },
];
const GUEST = { "/nodes/n1/qemu/100/config": { name: "web" }, "/nodes/n1/qemu/100/snapshot": [] };

test("the overview carries on when the backup report or the task list can't be read", async () => {
  const { pve } = fakePve({ "/cluster/resources": RESOURCES, ...GUEST, "/cluster/backup-info/not-backed-up": new Error("403"), "/cluster/tasks": new Error("403") });
  const { loadOverview } = createGuestsLoads({ pve, preferences: () => prefs() });
  const o = await loadOverview("t");
  assert.deepEqual(
    o.vms.map((v) => v.name),
    ["web"],
  );
  assert.equal(o.nodes.length, 2);
});

test("the overview reads the preferences as they are at each load, not as they were when it was made", async () => {
  const { pve } = fakePve({ "/cluster/resources": RESOURCES, ...GUEST, "/cluster/backup-info/not-backed-up": [{ vmid: 100 }], "/cluster/tasks": [] });
  let p = prefs();
  const { loadOverview } = createGuestsLoads({ pve, preferences: () => p });
  const noBackup = async () => (await loadOverview("t")).vms[0]?.issues.some((i) => i.kind === "no-backup");
  assert.equal(await noBackup(), true);
  p = prefs({ backupsElsewhere: true });
  assert.equal(await noBackup(), false, "backups done elsewhere: no warning");
  assert.equal((await loadOverview("t")).preferences.backupsElsewhere, true);
});

test("backups on storage two nodes share are read once", async () => {
  const overview = {
    nodes: [
      { name: "n1", online: true },
      { name: "n2", online: true },
    ],
    vms: [{ id: 100, name: "web" }],
  } as unknown as Overview;
  const { pve, asked } = fakePve({
    "/nodes/n1/storage?content=backup": [
      { storage: "nas", shared: 1 },
      { storage: "local", shared: 0 },
    ],
    "/nodes/n2/storage?content=backup": [
      { storage: "nas", shared: 1 },
      { storage: "off", active: 0 },
    ],
    "/nodes/n1/storage/nas/content?content=backup": [],
    "/nodes/n1/storage/local/content?content=backup": [],
    "/cluster/backup": [],
    "/cluster/backup-info/not-backed-up": [],
  });
  const { loadBackups } = createBackupsLoads({ pve, preferences: () => prefs(), loadOverview: async () => overview });
  const out = await loadBackups("t");
  assert.equal(asked.filter((p) => p.includes("/nas/content")).length, 1);
  assert.ok(!asked.some((p) => p.includes("/off/")), "a storage that's off isn't read");
  assert.equal(out.backupsElsewhere, false);
});

test("a node's network still shows when its DNS can't be read", async () => {
  const overview = { nodes: [], vms: [] } as unknown as Overview;
  const { pve } = fakePve({ "/nodes/n1/network": [{ iface: "vmbr0", type: "bridge", active: 1 }], "/nodes/n1/dns": new Error("403") });
  const { loadNetwork } = createNodesLoads({ pve, loadOverview: async () => overview });
  const net = await loadNetwork("n1", "t");
  assert.ok(JSON.stringify(net).includes("vmbr0"));
});

test("the cluster options say which network moves use now", async () => {
  const { pve } = fakePve({ "/cluster/options": { migration: "type=secure,network=10.0.5.0/24" } });
  const check = { others: [], heartbeat: null } as never;
  const { readOptions } = createClusterLoads({ pve, readNetCheck: async () => check, overview: async () => ({}) as Overview });
  const { net } = await readOptions("t");
  assert.equal(net.current, "10.0.5.0/24");
});

test("a storage map shows what it can read, but a lost sign-in still fails it", async () => {
  const data = { nodes: [{ name: "n1", online: true }], vms: [] } as unknown as Overview;
  const base = {
    "/nodes/n1/disks/lvm": new Error("403"),
    "/nodes/n1/disks/zfs": [],
    "/nodes/n1/disks/directory": [],
    "/storage": [],
    "/nodes/n1/storage": [],
    "/nodes/n1/status": {},
    "/access/permissions": {},
  };
  const ok = fakePve({ ...base, "/nodes/n1/disks/list?include-partitions=1": [] });
  const { storageMapFor } = createStorageLoads({ pve: ok.pve, overview: async () => data });
  const r = await storageMapFor("n1", "t", data);
  assert.ok(r.map);
  const signedOut = fakePve({ ...base, "/nodes/n1/disks/list?include-partitions=1": new PveError(401, "no ticket") });
  const loads = createStorageLoads({ pve: signedOut.pve, overview: async () => data });
  await assert.rejects(loads.storageMapFor("n1", "t", data), (e) => e instanceof PveError && e.status === 401);
});

test("a leftover disk whose size can't be read is listed with an unknown size", async () => {
  const vms = [{ id: 100, name: "web", node: "n1", type: "qemu", leftover: [{ slot: "unused0", volume: "local-lvm:vm-100-disk-1" }] }] as unknown as Overview["vms"];
  const { pve } = fakePve({ "/nodes/n1/storage/local-lvm/content/local-lvm%3Avm-100-disk-1": new Error("gone") });
  const { leftoverDisks } = createStorageLoads({ pve, overview: async () => ({}) as Overview });
  const out = await leftoverDisks(vms, "t");
  assert.equal(out.length, 1);
  assert.equal(out[0]?.sizeGb, null);
});
