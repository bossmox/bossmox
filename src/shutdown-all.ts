/**
 * Nodes → Shut down everything (ADR 0050): every guest and every node powered off in an order that can't make a node
 * reset itself or guests chase each other between nodes, and Start them again from the record once power is back.
 *
 * What the lab showed (0.3.4 item 4, 2026-12-09): Proxmox's `disarm-ha` releases every HA watchdog in the cluster, so
 * the last node can lose the majority safely; waiting for HA to go idle isn't enough. Shutting a node down and stopping
 * its guests don't need the majority, and the last node's own shutdown stops BossMox's VM cleanly before it powers off.
 * So BossMox's last call is to shut its own node down: nothing has to run inside BossMox's VM or wait on the node.
 *
 * Rocky's rule (2026-12-03): BossMox's node goes last; BossMox's VM comes out of HA and its disks go to that node's own
 * storage, so it starts first when power is back, without the shared storage; Start them again puts both back.
 *
 * Every step is recorded before it's taken and read back after it (R3, R4), and each checks whether it's already done,
 * so a restart part way can carry on (Finish) or undo what was done (Start them again).
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import type { Session } from "./auth.js";
import { HttpError } from "./http-error.js";
import { type PveClient, PveError } from "./pve.js";
import { SHARED_TYPES } from "./storage-map.js";

/** The shutdown record, beside BossMox's settings. A file that can't be read is no record. */
export function readShutdownRecord(file: string): ShutdownRecord | null {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as ShutdownRecord;
    return r?.plan && Array.isArray(r.steps) ? r : null;
  } catch {
    return null;
  }
}

/** How long the plan the person read stays good. */
const PLAN_MS = 10 * 60 * 1000;
/** How long HA gets to stop its guests, the nodes to power off, HA to arm or disarm, the guests to start again. */
const HA_STOP_MS = 10 * 60 * 1000;
const NODES_MS = 10 * 60 * 1000;
const ARM_MS = 5 * 60 * 1000;
const START_MS = 10 * 60 * 1000;
/** stopall gives each guest 180 s, in its shutdown order, then forces it off. */
const GUESTS_MS = 60 * 60 * 1000;
/** Moving BossMox's own disks: a few GB as a rule. */
const MOVE_MS = 60 * 60 * 1000;
const POLL_MS = 5000;

export interface ShutdownDeps {
  pve: PveClient;
  /** Why the cluster can't take a change now (a run, a move, an upgrade, Add or Remove a node...), or null. */
  busy(): string | null;
  /** The MAC addresses of BossMox's own network cards: the VM with one of them is BossMox. */
  macs(): Set<string>;
  /** Nodes BossMox shut down or put in maintenance on purpose: they may be off. */
  offOnPurpose(ticket: string): Promise<Set<string>>;
  load(): ShutdownRecord | null;
  save(record: ShutdownRecord): void;
  audit(event: string, who: string, detail: Record<string, string | number>): void;
  now(): number;
  wait(ms: number): Promise<void>;
  /** The hosts in BossMox's node list: once the others are off, it must still reach its own node (review 0.3.4 F M4). */
  listHosts(): string[];
  /** A host name's addresses, so a node list written with names counts too (review 0.3.4 round 2). */
  lookup?(host: string): Promise<string[]>;
}

export type GuestType = "qemu" | "lxc";
export interface PlanGuest {
  id: number;
  type: GuestType;
  name: string;
  node: string;
  running: boolean;
  /** HA's requested state, or null when HA doesn't look after it. */
  ha: string | null;
  /** Start at boot: it turns on by itself when its node and storage are back. */
  boot: boolean;
  /** The storages its disks are on: Start them again waits for them. */
  storages: string[];
}
export interface SelfDisk {
  slot: string;
  /** The volume it had: put back there by Start them again. */
  from: string;
  cloudinit: boolean;
  sizeGb: number;
  /** qcow2 when it was one: moved back as one (review 0.3.4 G M4). */
  format?: "qcow2";
}
export interface SelfPlan {
  id: number;
  name: string;
  node: string;
  /** Its HA entry as Proxmox had it, to put back; null when it wasn't in HA. */
  ha: Record<string, string> | null;
  /** Every HA rule that named it, in full (Proxmox drops it from them, and deletes a rule left empty). */
  rules: Record<string, string>[];
  disks: SelfDisk[];
  /** Its node's own storage the disks go to, or null when none has to move. */
  storage: string | null;
  format: "qcow2" | null;
}
export interface ShutdownPlan {
  /** Typed to confirm: the cluster's name, or the node's on a one-node Proxmox. */
  cluster: string;
  /** Nodes on now. The last one is BossMox's. */
  nodes: string[];
  /** BossMox's node, or null when BossMox doesn't run in this cluster. */
  last: string | null;
  /** Nodes already off on purpose. */
  off: string[];
  self: SelfPlan | null;
  guests: PlanGuest[];
  /** HA has guests, so it's turned off for the whole cluster before the nodes go. */
  disarm: boolean;
}
export interface Step {
  key: string;
  text: string;
  state: "todo" | "doing" | "ok" | "failed";
}
export interface ShutdownRecord {
  by: string;
  startedAt: number;
  plan: ShutdownPlan;
  steps: Step[];
  /** Start them again's steps, once it has been asked for. */
  restore: Step[] | null;
  phase: "shutdown" | "restore";
  running: boolean;
  /** off: everything was shut down. stopped: a step failed or BossMox restarted part way. started: all put back. */
  result: "off" | "stopped" | "started" | null;
  error: string | null;
  /** Old volumes of BossMox's disks still held open when they moved: deleted by Start them again. */
  leftovers: { node: string; volume: string }[];
  notes: string[];
}

interface StatusEntry {
  type?: string;
  name?: string;
  online?: number;
  quorate?: number;
  ip?: string;
}
interface StorageConfig {
  storage: string;
  type?: string;
  shared?: number;
  nodes?: string;
}
interface NodeStorage {
  storage: string;
  type?: string;
  active?: number;
  enabled?: number;
  avail?: number;
  shared?: number;
}
interface Resource {
  vmid?: number;
  type?: string;
  node?: string;
  name?: string;
  status?: string;
  template?: number;
}
interface HaStatus {
  type?: string;
  "armed-state"?: string;
}
type Config = Record<string, string | number>;

const enc = encodeURIComponent;
const DISK = /^(ide|sata|scsi|virtio)\d+$|^(efidisk|tpmstate)0$|^rootfs$|^mp\d+$/;
const FILE_TYPES = new Set(["dir", "nfs", "cifs", "glusterfs"]);
/** HA resource and rule settings BossMox puts back: what Proxmox's create calls take. */
const HA_FIELDS = ["state", "max_restart", "max_relocate", "comment", "group", "failback"];
const RULE_FIELDS = ["type", "resources", "nodes", "strict", "affinity", "comment", "disable"];

/** Proxmox VE 8 answers 501 (or 404) for a path it doesn't have, like /cluster/ha/rules. Any other failure is a failure (R12). */
const missing = (err: unknown) => err instanceof PveError && (err.status === 404 || err.status === 501);
const isShared = (s: StorageConfig | undefined) => !!s && (SHARED_TYPES.has(s.type ?? "") || s.shared === 1);
const volumeOf = (value: unknown) => String(value ?? "").split(",")[0] ?? "";
const storageOf = (volume: string) => (volume.includes(":") ? (volume.split(":")[0] ?? "") : "");
function sizeGb(value: string): number {
  const m = value.match(/(?:^|,)size=(\d+(?:\.\d+)?)([KMGT]?)/);
  if (!m) return 0;
  const scale = { "": 1 / 1024 ** 3, K: 1 / 1024 ** 2, M: 1 / 1024, G: 1, T: 1024 }[m[2] as "" | "K" | "M" | "G" | "T"];
  return Number(m[1]) * scale;
}
const isSelf = (config: Config, macs: Set<string>) => Object.entries(config).some(([k, v]) => /^net\d+$/.test(k) && [...macs].some((m) => String(v).toLowerCase().includes(m)));
const sidOf = (g: { type: GuestType; id: number }) => `${g.type === "lxc" ? "ct" : "vm"}:${g.id}`;
const listOf = (s: unknown) =>
  String(s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const pick = (from: Record<string, unknown>, keys: string[]): Record<string, string> =>
  Object.fromEntries(keys.filter((k) => from[k] !== undefined && from[k] !== "").map((k) => [k, String(from[k])]));

/** The storages a guest's disks are on: Start them again waits for them. */
export function guestStorages(config: Config): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(config)) {
    if (!DISK.test(k)) continue;
    const s = storageOf(volumeOf(v));
    if (s && s !== "none") out.add(s);
  }
  return [...out];
}

/** BossMox's disks that have to move to its node's own storage, or the reason they can't (ADR 0050). */
export function selfDisks(config: Config, storages: StorageConfig[], node: string): { disks: SelfDisk[]; problem: string | null } {
  const disks: SelfDisk[] = [];
  for (const [slot, raw] of Object.entries(config)) {
    if (!/^(ide|sata|scsi|virtio)\d+$|^(efidisk|tpmstate)0$/.test(slot)) continue;
    const value = String(raw);
    const volume = volumeOf(value);
    const storage = storageOf(volume);
    if (!storage || volume === "none") continue;
    const s = storages.find((x) => x.storage === storage);
    const local = s && !isShared(s) && (!s.nodes || listOf(s.nodes).includes(node));
    if (local) continue;
    const cloudinit = volume.includes("cloudinit");
    if (value.includes("media=cdrom") && !cloudinit)
      return { disks: [], problem: `BossMox's VM has the disc ${volume.split(/[:/]/).pop()} in, from ${storage}. Take it out first: BossMox has to start without that storage.` };
    if (/^(efidisk|tpmstate)0$/.test(slot))
      return {
        disks: [],
        problem: `BossMox's VM keeps its ${slot.startsWith("efi") ? "firmware" : "TPM"} disk on ${storage}. BossMox doesn't move that one: move it to ${node}'s own storage in Proxmox first.`,
      };
    disks.push({ slot, from: volume, cloudinit, sizeGb: sizeGb(value), ...(volume.endsWith(".qcow2") ? { format: "qcow2" as const } : {}) });
  }
  return { disks, problem: null };
}

export function createShutdownAll(deps: ShutdownDeps) {
  const { pve } = deps;
  let record: ShutdownRecord | null = deps.load();
  if (record?.running) {
    // BossMox stopped part way. The last step is the one where BossMox goes down with its node: that's the end.
    record.running = false;
    record.result = "stopped";
    record.error = `BossMox restarted part way through. ${record.phase === "restore" ? "Start them again takes up the steps not done." : "Finish carries on; Start them again undoes what was done."}`;
    for (const s of [...record.steps, ...(record.restore ?? [])]) if (s.state === "doing") s.state = "todo";
    deps.save(record);
  }
  let pending: { token: string; by: string; until: number; plan: ShutdownPlan } | null = null;

  /** Claimed before the first wait, so a second click or tab can't start it twice (review 0.3.4 S M1). */
  let starting = false;
  /** The sign-in the job works with: its ticket is kept fresh while the job runs (review 0.3.4 G M3). */
  let active: Session | null = null;
  const running = () =>
    record?.running || starting ? (record?.phase === "restore" && record.running ? "BossMox is starting the cluster's guests again." : "BossMox is shutting everything down.") : null;

  function allowed(session: Session) {
    if (session.username !== "root@pam") throw new HttpError(403, "Shutting everything down needs root@pam: it powers off every node. Sign in as root to do this.");
    const other = running() ?? deps.busy();
    if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
  }

  /** Everything Shut down everything will do, or the reason it won't. Read fresh each time. */
  async function makePlan(session: Session): Promise<ShutdownPlan> {
    const t = session.ticket;
    const status = await pve.get<StatusEntry[]>("/cluster/status", t);
    const cluster = status.find((s) => s.type === "cluster");
    // Sorted: Proxmox lists the nodes in a different order from one read to the next, and Start compares two reads (lab 2026-12-09).
    const nodeEntries = status.filter((s) => s.type === "node" && s.name).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (cluster && cluster.quorate !== 1) throw new HttpError(400, "The cluster has lost its majority, so Proxmox can't change anything. Bring the other nodes back first.");
    const online = nodeEntries.filter((n) => n.online === 1).map((n) => n.name as string);
    const offline = nodeEntries.filter((n) => n.online !== 1).map((n) => n.name as string);
    if (!online.length) throw new HttpError(400, "No node is online.");
    if (offline.length) {
      const purpose = await deps.offOnPurpose(t);
      const stray = offline.filter((n) => !purpose.has(n));
      if (stray.length)
        throw new HttpError(
          400,
          `${stray.join(", ")} ${stray.length > 1 ? "are" : "is"} offline, and BossMox didn't shut ${stray.length > 1 ? "them" : "it"} down. HA may still be bringing guests back from ${stray.length > 1 ? "them" : "it"}. Bring ${stray.length > 1 ? "them" : "it"} back first, or remove ${stray.length > 1 ? "them" : "it"} if gone for good.`,
        );
    }
    const ceph = await pve.get<unknown>("/cluster/ceph/metadata", t).catch(() => null);
    if (ceph && nodeEntries.some((n) => JSON.stringify(ceph).includes(`"${n.name}"`)))
      throw new HttpError(400, "This cluster runs Ceph. BossMox doesn't shut down a Ceph cluster yet: Ceph has its own order for that. Do it in Proxmox.");

    const [resources, haResources, haIndex, storages] = await Promise.all([
      pve.get<Resource[]>("/cluster/resources?type=vm", t),
      pve.get<Record<string, string | number>[]>("/cluster/ha/resources", t),
      pve.get<{ name?: string }[]>("/cluster/ha/status", t),
      pve.get<StorageConfig[]>("/storage", t),
    ]);
    const canDisarm = haIndex.some((x) => x.name === "disarm-ha");
    if (haResources.length && !canDisarm)
      throw new HttpError(
        400,
        "This cluster has guests under HA, and this version of Proxmox has no way to turn HA off for the whole cluster (disarm-ha). Shutting the nodes down one by one could make the last one reset itself. Update Proxmox first.",
      );
    const haState = new Map(haResources.map((r) => [String(r.sid ?? ""), String(r.state ?? "started")]));
    // Guests on a node that's off on purpose are off: their settings can't be read through it.
    const here = resources.filter((r) => r.template !== 1 && (r.type === "qemu" || r.type === "lxc") && r.node && online.includes(r.node)).sort((a, b) => Number(a.vmid) - Number(b.vmid));
    // Read like runs read it (review 0.3.4 F L1): the settings the guest runs with.
    const configs = await Promise.all(here.map((r) => pve.get<Config>(`/nodes/${enc(r.node as string)}/${r.type}/${r.vmid}/config?current=1`, t).catch(() => null)));
    const unreadable = here.filter((_, i) => !configs[i]).map((r) => r.name ?? `${r.vmid}`);
    if (unreadable.length) throw new HttpError(502, `BossMox couldn't read the settings of ${unreadable.join(", ")}, so it can't tell whether that's BossMox itself. Try again.`);
    const macs = deps.macs();
    const matches: number[] = [];
    const guests: PlanGuest[] = here.map((r, i) => {
      const config = configs[i] as Config;
      const type = r.type as GuestType;
      const g = { id: Number(r.vmid), type, name: r.name ?? `${type === "lxc" ? "CT" : "VM"} ${r.vmid}`, node: r.node as string, running: r.status === "running" };
      if (g.running && isSelf(config, macs)) matches.push(i);
      const ha = haState.get(sidOf(g)) ?? null;
      return { ...g, ha: ha === "ignored" ? null : ha, boot: Number(config.onboot) === 1, storages: guestStorages(config) };
    });

    // Two running guests with BossMox's network address: BossMox can't tell which is itself, so it won't guess (review 0.3.4 G H1).
    if (matches.length > 1)
      throw new HttpError(400, `${matches.map((i) => guests[i]?.name).join(" and ")} both have BossMox's network address, so BossMox can't tell which one it runs in. Fix the copied address first.`);
    const selfAt = matches[0] ?? -1;
    if (selfAt >= 0 && guests[selfAt]?.type === "lxc")
      throw new HttpError(400, `BossMox runs in the container ${guests[selfAt]?.name}. Shut down everything needs BossMox in a VM, so it can start without the shared storage.`);
    let self: SelfPlan | null = null;
    if (selfAt >= 0) {
      const g = guests[selfAt] as PlanGuest;
      const config = configs[selfAt] as Config;
      if (!g.boot) throw new HttpError(400, `BossMox runs in ${g.name}, and ${g.name} doesn't start at boot, so it wouldn't come back when the power's on. Turn on Start at boot for it first.`);
      const { disks, problem } = selfDisks(config, storages, g.node);
      if (problem) throw new HttpError(400, problem);
      let storage: string | null = null;
      let format: "qcow2" | null = null;
      if (disks.length) {
        const snaps = await pve.get<{ name?: string }[]>(`/nodes/${enc(g.node)}/qemu/${g.id}/snapshot`, t);
        if (snaps.some((s) => s.name !== "current"))
          throw new HttpError(400, `BossMox's VM has snapshots, and Proxmox can't move a disk that has them. Its disks have to move to ${g.node}'s own storage, so delete its snapshots first.`);
        const need = disks.reduce((n, d) => n + d.sizeGb, 0) + 1;
        const own = (await pve.get<NodeStorage[]>(`/nodes/${enc(g.node)}/storage?content=images`, t))
          .filter((s) => s.active === 1 && s.enabled !== 0 && !isShared(storages.find((c) => c.storage === s.storage) ?? { storage: s.storage, type: s.type, shared: s.shared }))
          .sort((a, b) => (b.avail ?? 0) - (a.avail ?? 0));
        const best = own[0];
        if (!best || (best.avail ?? 0) < need * 1024 ** 3)
          throw new HttpError(
            400,
            `${g.node} has no storage of its own with room for BossMox's disks (${Math.ceil(need)} GB). BossMox has to start without the shared storage, so its disks go there first.`,
          );
        storage = best.storage;
        format = FILE_TYPES.has(best.type ?? "") ? "qcow2" : null;
      }
      const sid = sidOf(g);
      let ha: Record<string, string> | null = null;
      let rules: Record<string, string>[] = [];
      if (haState.has(sid)) {
        ha = pick(await pve.get<Record<string, unknown>>(`/cluster/ha/resources/${enc(sid)}`, t), HA_FIELDS);
        // Proxmox VE 8 has groups instead of rules: the group is a setting of the resource, kept above.
        const all = await pve.get<Record<string, unknown>[]>("/cluster/ha/rules", t).catch((err) => {
          if (missing(err)) return [];
          throw err;
        });
        rules = all
          .filter((r) => listOf(r.resources).includes(sid))
          .map((r) => ({ rule: String(r.rule), ...pick(r, RULE_FIELDS) }))
          .sort((a, b) => a.rule.localeCompare(b.rule));
      }
      self = { id: g.id, name: g.name, node: g.node, ha, rules, disks, storage, format };
    }
    // BossMox's node goes last (Rocky's rule); the others by name.
    const last = self?.node ?? null;
    if (last && online.length > 1) {
      const ip = nodeEntries.find((n) => n.name === last)?.ip ?? "";
      const hosts = deps.listHosts().map((h) => h.replace(/^\[|\]$/g, "").toLowerCase());
      // Its cluster address, any address on its own network cards, or its name: a list written with names or a
      // separate management network still reaches it (review 0.3.4 round 2).
      const own = new Set([ip.toLowerCase()]);
      const cards = await pve.get<{ address?: string; address6?: string }[]>(`/nodes/${enc(last)}/network`, t).catch(() => []);
      for (const c of cards) for (const a of [c.address, c.address6]) if (a) own.add(a.toLowerCase());
      const named = hosts.some((h) => h === last.toLowerCase() || h.startsWith(`${last.toLowerCase()}.`));
      const resolved = named ? [] : (await Promise.all(hosts.map((h) => (isIP(h) ? [h] : (deps.lookup?.(h).catch(() => []) ?? []))))).flat();
      if (!named && ![...hosts, ...resolved].some((h) => own.has(h.toLowerCase())))
        throw new HttpError(
          400,
          `BossMox's node list doesn't have ${last}'s own address${ip ? ` (${ip})` : ""}. Once the other nodes are off, BossMox couldn't reach its own node to shut it down. Add it to the node list first (Health check offers it).`,
        );
    }
    const nodes = [...online.filter((n) => n !== last), ...(last ? [last] : [])];
    return { cluster: cluster?.name ?? online[0] ?? "", nodes, last, off: offline, self, guests, disarm: canDisarm && haResources.length > 0 };
  }

  /** Step 1: what Shut down everything will do. Nothing is changed. */
  async function plan(session: Session) {
    allowed(session);
    if (record?.result === "stopped") throw new HttpError(409, "The last shutdown stopped part way. Finish it, or Start them again, first.");
    if (record?.result === "off") throw new HttpError(409, "The cluster's guests from the last shutdown haven't been started again. Start them again first.");
    const p = await makePlan(session);
    const token = randomBytes(24).toString("base64url");
    pending = { token, by: session.username, until: deps.now() + PLAN_MS, plan: p };
    return { token, ...p };
  }

  const ownGuests = (p: ShutdownPlan) => p.guests.filter((g) => g.id !== p.self?.id);
  const haToStop = (p: ShutdownPlan) => ownGuests(p).filter((g) => g.ha === "started" || g.ha === "enabled");
  const plainRunning = (p: ShutdownPlan) => ownGuests(p).filter((g) => g.running && !g.ha);

  function shutdownSteps(p: ShutdownPlan): Step[] {
    const steps: Step[] = [];
    const s = p.self;
    if (s?.ha) steps.push({ key: "self-ha", text: `Take ${s.name} (BossMox) out of HA, keeping its settings to put back`, state: "todo" });
    for (const d of s?.disks ?? [])
      steps.push({ key: `self-disk:${d.slot}`, text: `Move BossMox's ${d.cloudinit ? "cloud-init drive" : `disk ${d.slot}`} to ${s?.storage} on ${s?.node}`, state: "todo" });
    const ha = haToStop(p);
    if (ha.length) steps.push({ key: "ha-stop", text: `Ask HA to stop ${ha.map((g) => g.name).join(", ")}`, state: "todo" });
    const plain = plainRunning(p);
    if (plain.length) steps.push({ key: "guests", text: `Shut down ${plain.map((g) => g.name).join(", ")}`, state: "todo" });
    if (p.disarm) steps.push({ key: "disarm", text: "Turn HA off for the whole cluster, so no node resets itself", state: "todo" });
    const others = p.nodes.filter((n) => n !== p.last);
    if (others.length) steps.push({ key: "nodes", text: `Shut down ${others.join(", ")}`, state: "todo" });
    if (p.last) steps.push({ key: "last", text: `Shut down ${p.last} last. Proxmox shuts BossMox down first.`, state: "todo" });
    return steps;
  }

  /** Step 2: confirmed with the cluster's name. */
  async function start(session: Session, token: string, confirm: string) {
    allowed(session);
    const p = pending;
    if (!p || p.token !== token || p.by !== session.username || deps.now() > p.until) {
      pending = null;
      throw new HttpError(400, "That plan has expired. Open Shut down everything again.");
    }
    if (confirm.toLowerCase() !== p.plan.cluster.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
    pending = null;
    starting = true;
    let fresh: ShutdownPlan;
    try {
      // Read again: a guest may have started or stopped while the person read the plan.
      fresh = await makePlan(session);
    } finally {
      starting = false;
    }
    if (JSON.stringify(fresh) !== JSON.stringify(p.plan)) throw new HttpError(409, "Something in the cluster changed since you opened this. Open Shut down everything again.");
    record = {
      by: session.username,
      startedAt: deps.now(),
      plan: fresh,
      steps: shutdownSteps(fresh),
      restore: null,
      phase: "shutdown",
      running: true,
      result: null,
      error: null,
      leftovers: [],
      notes: [],
    };
    deps.save(record);
    deps.audit("shutdown-all", session.username, {
      nodes: fresh.nodes.join(","),
      running: fresh.guests
        .filter((g) => g.running)
        .map((g) => g.id)
        .join(","),
    });
    const r = record;
    void work(session, r).catch((err: Error) => stop(r, err.message));
    return null;
  }

  /**
   * Carries on a shutdown that stopped part way, confirmed with the cluster's name. Steps marked done aren't trusted: HA
   * may be armed again, a guest started, BossMox moved (review 0.3.4 F M3, G M5), so the ones that can be repeated are.
   */
  async function finish(session: Session, confirm: string) {
    allowed(session);
    const r = record;
    if (r?.result !== "stopped" || r.phase !== "shutdown") throw new HttpError(400, "There's no shutdown waiting to be finished.");
    if (confirm.toLowerCase() !== r.plan.cluster.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
    starting = true;
    try {
      const now = await pve.get<Resource[]>("/cluster/resources?type=vm", session.ticket);
      // What's on now decides what's redone, not the steps' marks (review 0.3.4 round 2).
      const status = await pve.get<StatusEntry[]>("/cluster/status", session.ticket);
      const quorate = status.find((x) => x.type === "cluster")?.quorate === 1;
      const othersOn = status.some((x) => x.type === "node" && x.online === 1 && x.name !== r.plan.last && r.plan.nodes.includes(x.name as string));
      const inHa = new Map((await pve.get<{ sid?: string; state?: string }[]>("/cluster/ha/resources", session.ticket)).map((x) => [x.sid ?? "", x.state ?? ""]));
      const self = r.plan.self;
      const at = self ? now.find((x) => Number(x.vmid) === self.id)?.node : null;
      if (self && at && at !== r.plan.last)
        throw new HttpError(409, `BossMox's VM is on ${at} now, not ${r.plan.last} as planned. Start them again to undo what was done, then shut down everything again.`);
      // Guests started since, not under HA and not BossMox: shut down with the others and started again after.
      for (const x of now) {
        if (x.status !== "running" || x.template === 1 || (x.type !== "qemu" && x.type !== "lxc") || Number(x.vmid) === self?.id) continue;
        const g = r.plan.guests.find((y) => y.id === Number(x.vmid));
        // In HA now: stopped through HA and put back to its state after, like the others (review 0.3.4 round 2).
        // "ignored" is a plain guest to HA, as in the plan (review 0.3.4 round 3).
        const ha = ((s) => (s === "ignored" ? null : s))(inHa.get(`${x.type === "lxc" ? "ct" : "vm"}:${x.vmid}`) || null);
        if (g) {
          g.running = true;
          // Out of HA since: a plain guest now, or HA's stop step would wait on it for good (review 0.3.4 round 3).
          if (!ha) g.ha = null;
          else if (ha !== "stopped") g.ha = ha;
        } else
          r.plan.guests.push({
            id: Number(x.vmid),
            type: x.type as GuestType,
            name: x.name ?? `${x.vmid}`,
            node: x.node ?? "",
            running: true,
            ha: ha && ha !== "stopped" ? ha : null,
            boot: false,
            storages: [],
          });
      }
      // With the majority HA can be changed, so everything is redone; without it, the guests and any node still on.
      const redo = quorate ? ["ha-stop", "guests", "disarm", "nodes"] : othersOn ? ["guests", "nodes"] : ["guests"];
      // A guest put in HA since needs the HA stop step, before the guests (review 0.3.4 round 3).
      if (!r.steps.some((x) => x.key === "ha-stop") && r.plan.guests.some((g) => g.running && g.ha && g.ha !== "stopped" && g.id !== self?.id)) {
        const at3 = r.steps.findIndex((x) => x.key === "guests" || x.key === "disarm" || x.key === "nodes" || x.key === "last");
        r.steps.splice(at3 < 0 ? r.steps.length : at3, 0, { key: "ha-stop", text: "Stop the HA guests started since", state: "todo" });
        // And HA turned off before the nodes go, as when the plan had HA guests.
        if (quorate && !r.steps.some((x) => x.key === "disarm")) {
          const at4 = r.steps.findIndex((x) => x.key === "nodes" || x.key === "last");
          r.steps.splice(at4 < 0 ? r.steps.length : at4, 0, { key: "disarm", text: "Turn HA off for the whole cluster, so no node resets itself", state: "todo" });
          r.plan.disarm = true;
        }
      }
      if (!r.steps.some((x) => x.key === "guests") && r.plan.guests.some((g) => g.running && !g.ha && g.id !== self?.id)) {
        const at2 = r.steps.findIndex((x) => x.key === "disarm" || x.key === "nodes" || x.key === "last");
        r.steps.splice(at2 < 0 ? r.steps.length : at2, 0, { key: "guests", text: "Shut down the guests started since", state: "todo" });
      }
      for (const s of r.steps) if (s.state === "failed" || (redo.includes(s.key) && s.state === "ok")) s.state = "todo";
    } finally {
      starting = false;
    }
    r.running = true;
    r.result = null;
    r.error = null;
    deps.save(r);
    void work(session, r).catch((err: Error) => stop(r, err.message));
    return null;
  }

  function stop(r: ShutdownRecord, why: string) {
    r.running = false;
    r.result = "stopped";
    r.error = why;
    deps.save(r);
  }

  async function work(session: Session, r: ShutdownRecord) {
    active = session;
    try {
      await steps(session, r);
    } finally {
      active = null;
    }
  }

  async function steps(session: Session, r: ShutdownRecord) {
    const list = r.phase === "restore" ? (r.restore ?? []) : r.steps;
    // A guest that won't start doesn't hold back BossMox's own disks and HA entry: the rest goes on, then it stops (review 0.3.4 round 2).
    let held: string | null = null;
    for (const s of list) {
      if (s.state === "ok") continue;
      // Work stops with the sign-in it runs on (R6); the record says where, and Finish or Start them again carries on.
      // The last node goes regardless: stopping there would leave one node up without its majority (review 0.3.4 round 2).
      if (session.ended && s.key !== "last") return stop(r, `${session.username} signed out before: ${s.text}. ${r.phase === "restore" ? "Start them again" : "Finish"} carries on from there.`);
      const before = s.state;
      s.state = "doing";
      if (s.key === "last") {
        // BossMox goes down with this node: the record says it's done before the call, as nothing runs after it.
        s.state = "ok";
        r.running = false;
        r.result = "off";
        deps.save(r);
        deps.audit("shutdown-all-off", r.by, { last: r.plan.last ?? "" });
        try {
          await pve.post<null>(`/nodes/${enc(r.plan.last as string)}/status`, session, { command: "shutdown" });
        } catch (err) {
          s.state = "failed";
          return stop(r, `${s.text}: ${(err as Error).message || "Proxmox refused"}. Every other node is off. Finish tries it again.`);
        }
        return;
      }
      deps.save(r);
      const failed = await (r.phase === "restore" ? restoreStep(session, r, s.key) : shutdownStep(session, r, s.key)).catch((err: Error) => err.message || "it failed");
      if (failed && r.phase === "restore" && SOFT.includes(s.key)) {
        // Tried once already: it's left to the person, so Start them again can end (review 0.3.4 round 3).
        if (before === "failed") {
          r.notes.push(`${s.text}: ${failed}, again. BossMox left it for you to sort out.`);
          s.state = "ok";
          deps.save(r);
          continue;
        }
        s.state = "failed";
        held ??= `${s.text}: ${failed}. The rest was done. Start them again tries it once more, then leaves it to you.`;
        deps.save(r);
        continue;
      }
      if (failed) {
        s.state = "failed";
        return stop(
          r,
          `${s.text}: ${failed}. Nothing after it was done. ${r.phase === "restore" ? "Start them again tries it again." : "Finish tries it again, or Start them again undoes what was done."}`,
        );
      }
      s.state = "ok";
      deps.save(r);
    }
    if (held) return stop(r, held);
    r.running = false;
    r.result = r.phase === "restore" ? "started" : "off";
    deps.save(r);
    deps.audit(r.phase === "restore" ? "shutdown-all-started" : "shutdown-all-off", r.by, {});
  }

  /** Waits for a Proxmox task; a node that's going down may not answer for a while, so errors are read again. */
  async function waitTask(node: string, upid: string, session: Session, limitMs: number): Promise<string | null> {
    for (const until = deps.now() + limitMs; ; await deps.wait(POLL_MS)) {
      // The session's ticket each time: a wait can outlast the ticket it began with (review 0.3.4 round 2).
      const s = await pve.get<{ status?: string; exitstatus?: string }>(`/nodes/${enc(node)}/tasks/${enc(upid)}/status`, session.ticket).catch(() => null);
      if (s?.status === "stopped") return s.exitstatus === "OK" || s.exitstatus?.startsWith("WARNINGS") ? null : (s.exitstatus ?? "it failed");
      if (deps.now() > until) return "Proxmox took too long";
    }
  }

  /** Polls until `done` says yes, reading again after errors; the reason when the time runs out. */
  async function until(limitMs: number, done: () => Promise<string | null>): Promise<string | null> {
    let left: string | null = "it didn't happen";
    for (const end = deps.now() + limitMs; ; await deps.wait(POLL_MS)) {
      left = await done().catch((err: Error) => err.message || "Proxmox didn't answer");
      if (left === null) return null;
      if (deps.now() > end) return left;
    }
  }

  /** HA's armed state; null when Proxmox's answer doesn't have it yet (just after power on), which is never taken as armed (review 0.3.4 G H3). */
  const armedState = async (t: string) => (await pve.get<HaStatus[]>("/cluster/ha/status/current", t)).find((x) => x.type === "fencing")?.["armed-state"] ?? null;
  const statusOf = async (t: string) => new Map((await pve.get<Resource[]>("/cluster/resources?type=vm", t)).map((r) => [Number(r.vmid), r]));
  const configOf = (t: string, s: SelfPlan) => pve.get<Config>(`/nodes/${enc(s.node)}/qemu/${s.id}/config`, t);

  /** Start them again steps that don't stop the rest when they fail. */
  const SOFT = ["start", "ha-start", "leftovers"];

  /** One shutdown step, done and read back; null when it's done. Each can run twice. */
  async function shutdownStep(session: Session, r: ShutdownRecord, key: string): Promise<string | null> {
    const p = r.plan;
    const s = p.self;
    if (key === "self-ha" && s) {
      const sid = `vm:${s.id}`;
      const has = async () => (await pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket)).some((x) => x.sid === sid);
      if (await has()) await pve.delete<null>(`/cluster/ha/resources/${enc(sid)}`, session);
      return (await has()) ? "Proxmox still has it in HA" : null;
    }
    if (key.startsWith("self-disk:") && s?.storage) {
      const d = s.disks.find((x) => x.slot === key.slice("self-disk:".length));
      if (!d) return "BossMox lost track of it";
      const now = volumeOf((await configOf(session.ticket, s))[d.slot]);
      if (storageOf(now) !== s.storage) {
        if (now !== d.from) return `it's ${now} now, not ${d.from} as planned`;
        const upid = await pve.post<string>(`/nodes/${enc(s.node)}/qemu/${s.id}/move_disk`, session, { disk: d.slot, storage: s.storage, delete: "1", ...(s.format ? { format: s.format } : {}) });
        const failed = await waitTask(s.node, upid, session, MOVE_MS);
        if (failed) return failed;
      }
      if (storageOf(volumeOf((await configOf(session.ticket, s))[d.slot])) !== s.storage) return `it isn't on ${s.storage}`;
      // A running VM keeps its old cloud-init volume open, so Proxmox can't delete it (lab 2026-12-09).
      const old = await pve.get<{ volid?: string }[]>(`/nodes/${enc(s.node)}/storage/${enc(storageOf(d.from))}/content?vmid=${s.id}`, session.ticket);
      if (old.some((v) => v.volid === d.from) && !r.leftovers.some((l) => l.volume === d.from)) r.leftovers.push({ node: s.node, volume: d.from });
      return null;
    }
    if (key === "ha-stop") {
      const list = haToStop(p);
      const res = await pve.get<{ sid?: string; state?: string }[]>("/cluster/ha/resources", session.ticket);
      for (const g of list) {
        const now = res.find((x) => x.sid === sidOf(g));
        if (now && now.state !== "stopped") await pve.put<null>(`/cluster/ha/resources/${enc(sidOf(g))}`, session, { state: "stopped" });
      }
      return until(HA_STOP_MS, async () => {
        const st = await statusOf(session.ticket);
        const still = list.filter((g) => st.get(g.id)?.status === "running").map((g) => g.name);
        return still.length ? `${still.join(", ")} still running after 10 minutes` : null;
      });
    }
    if (key === "guests") {
      const list = plainRunning(p);
      const st = await statusOf(session.ticket);
      const byNode = new Map<string, number[]>();
      for (const g of list) {
        const now = st.get(g.id);
        if (now?.status !== "running" || !now.node) continue;
        byNode.set(now.node, [...(byNode.get(now.node) ?? []), g.id]);
      }
      // stopall with no list stops every guest on the node, BossMox included: only ever called with one.
      const tasks = await Promise.all(
        [...byNode]
          .filter(([, ids]) => ids.length)
          .map(async ([node, ids]) => ({ node, upid: await pve.post<string>(`/nodes/${enc(node)}/stopall`, session, { vms: ids.join(","), "force-stop": "1", timeout: "180" }) })),
      );
      for (const task of tasks) {
        const failed = await waitTask(task.node, task.upid, session, GUESTS_MS);
        if (failed) return `on ${task.node}: ${failed}`;
      }
      const after = await statusOf(session.ticket);
      const still = list.filter((g) => after.get(g.id)?.status === "running").map((g) => g.name);
      return still.length ? `${still.join(", ")} still running` : null;
    }
    if (key === "disarm") {
      const state = await armedState(session.ticket);
      if (state !== "disarmed" && state !== "disarming") await pve.post<null>("/cluster/ha/status/disarm-ha", session, { "resource-mode": "freeze" });
      return until(ARM_MS, async () => ((await armedState(session.ticket)) === "disarmed" ? null : "HA didn't finish turning off"));
    }
    if (key === "nodes") {
      const others = p.nodes.filter((n) => n !== p.last);
      const onlineNow = async () => (await pve.get<StatusEntry[]>("/cluster/status", session.ticket)).filter((e) => e.type === "node" && e.online === 1).map((e) => e.name as string);
      for (const n of others)
        if ((await onlineNow()).includes(n))
          await pve.post<null>(`/nodes/${enc(n)}/status`, session, { command: "shutdown" }).catch((err: Error) => {
            r.notes.push(`Proxmox refused to shut down ${n}: ${err.message || "no reason given"}.`);
          });
      let misses = 0;
      const left = await until(NODES_MS, async () => {
        // BossMox outside the cluster: once every node is off, none answers, and that's the end (review 0.3.4 F L11).
        const on = await onlineNow()
          .then((x) => {
            misses = 0;
            return x;
          })
          .catch((err) => {
            // A Proxmox answer means a node is up; only two reads in a row that reach nothing count (review 0.3.4 round 2).
            if (!p.last && !(err instanceof PveError) && ++misses >= 2) return [];
            throw err;
          });
        const still = on.filter((n) => others.includes(n));
        return still.length ? still.join(", ") : null;
      });
      // HA is off by now, so the last node goes anyway; the record says which didn't.
      if (left) r.notes.push(`${left} didn't power off within 10 minutes. Check ${left.includes(",") ? "them" : "it"} when the power's back.`);
      return null;
    }
    return null;
  }

  /** Why Start them again has to wait, or null when it can go: the majority, the nodes and the storage back. */
  async function waitingFor(session: Session): Promise<string | null> {
    const r = record;
    if (!r) return null;
    const t = session.ticket;
    const status = await pve.get<StatusEntry[]>("/cluster/status", t);
    const cluster = status.find((s) => s.type === "cluster");
    if (cluster && cluster.quorate !== 1) return "The cluster doesn't have its majority back yet.";
    const on = new Set(status.filter((s) => s.type === "node" && s.online === 1).map((s) => s.name as string));
    // A node removed from the cluster since (Remove a node) isn't waited for (review 0.3.4 F M1).
    const members = new Set(status.filter((s) => s.type === "node").map((s) => s.name as string));
    const away = r.plan.nodes.filter((n) => members.has(n) && !on.has(n));
    if (away.length)
      return `Waiting for ${away.join(", ")} to be back on. If ${away.length > 1 ? "one is" : "it's"} gone for good: turn HA back on (Health check) so HA moves its guests off it, remove it (Nodes → Remove from the cluster), then Start them again.`;
    const need = new Map<string, Set<string>>();
    for (const g of r.plan.guests.filter((x) => x.running && on.has(x.node))) for (const s of g.storages) need.set(g.node, (need.get(g.node) ?? new Set()).add(s));
    if (r.plan.self) for (const d of r.plan.self.disks) need.set(r.plan.self.node, (need.get(r.plan.self.node) ?? new Set()).add(storageOf(d.from)));
    for (const [node, wanted] of need) {
      const list = await pve.get<NodeStorage[]>(`/nodes/${enc(node)}/storage`, t);
      const down = [...wanted].filter((s) => list.find((x) => x.storage === s)?.active !== 1);
      if (down.length) return `Waiting for ${down.join(", ")} to be available on ${node}.`;
    }
    return null;
  }

  function restoreSteps(p: ShutdownPlan, r: ShutdownRecord): Step[] {
    const steps: Step[] = [];
    if (p.disarm) steps.push({ key: "arm", text: "Turn HA back on", state: "todo" });
    const s = p.self;
    // The guests first, then BossMox's own disks: an undo before BossMox restarted can't be held up by its own
    // cloud-init volume it still has open (review 0.3.4 F M2).
    const ha = ownGuests(p).filter((g) => g.ha);
    if (ha.length) steps.push({ key: "ha-start", text: `Give HA back its guests as they were: ${ha.map((g) => `${g.name} ${g.ha}`).join(", ")}`, state: "todo" });
    const plain = plainRunning(p);
    if (plain.length) steps.push({ key: "start", text: `Start ${plain.map((g) => g.name).join(", ")}`, state: "todo" });
    if (r.leftovers.length) steps.push({ key: "leftovers", text: `Delete BossMox's old ${r.leftovers.map((l) => l.volume).join(", ")}, left behind when it moved`, state: "todo" });
    for (const d of s?.disks ?? []) steps.push({ key: `back:${d.slot}`, text: `Move BossMox's ${d.cloudinit ? "cloud-init drive" : `disk ${d.slot}`} back to ${storageOf(d.from)}`, state: "todo" });
    if (s?.ha) steps.push({ key: "self-ha-back", text: `Put ${s.name} (BossMox) back in HA${s.rules.length ? ` and its rules ${s.rules.map((x) => x.rule).join(", ")}` : ""}`, state: "todo" });
    return steps;
  }

  /** Start them again: from the record, once the majority, the nodes and the storage are back. Also takes up one that stopped. */
  async function restore(session: Session) {
    allowed(session);
    const r = record;
    if (!r || r.result === "started" || r.result === null) throw new HttpError(400, "There's nothing to start again.");
    starting = true;
    let why: string | null;
    try {
      why = await waitingFor(session);
    } finally {
      starting = false;
    }
    if (why) throw new HttpError(409, why);
    if (r.phase !== "restore") {
      r.phase = "restore";
      r.restore = restoreSteps(r.plan, r);
    }
    // A guest or leftover step that failed keeps its mark: the second try leaves it to the person (review 0.3.4 round 3).
    for (const s of r.restore ?? []) if (s.state === "failed" && !SOFT.includes(s.key)) s.state = "todo";
    r.running = true;
    r.result = null;
    r.error = null;
    deps.save(r);
    deps.audit("shutdown-all-restore", session.username, {});
    void work(session, r).catch((err: Error) => stop(r, err.message));
    return null;
  }

  /** One Start them again step, done and read back; null when it's done. Each can run twice. */
  async function restoreStep(session: Session, r: ShutdownRecord, key: string): Promise<string | null> {
    const p = r.plan;
    const s = p.self;
    if (key === "arm") {
      let asked = false;
      return until(ARM_MS, async () => {
        const state = await armedState(session.ticket);
        if (state === "armed") return null;
        // With nothing in HA Proxmox may not report a state at all: there's nothing to arm then (review 0.3.4 round 2).
        // Unless BossMox turned it off itself: then it's asked to turn on once first (review 0.3.4 round 3).
        if (state === null && !(await pve.get<unknown[]>("/cluster/ha/resources", session.ticket)).length) {
          if (asked || !r.steps.some((x) => x.key === "disarm" && x.state !== "todo")) return null;
          await pve.post<null>("/cluster/ha/status/arm-ha", session, {});
          asked = true;
          return "HA didn't finish turning on";
        }
        if ((state === "disarmed" || state === "disarming") && !asked) {
          await pve.post<null>("/cluster/ha/status/arm-ha", session, {});
          asked = true;
        }
        return state === null ? "Proxmox didn't say whether HA is on" : "HA didn't finish turning on";
      });
    }
    if (key === "leftovers" && s) {
      // Deleted only if BossMox's VM doesn't use it: compared by the whole volume id, never by its name (lab 2026-12-09).
      const used = new Set(Object.values(await configOf(session.ticket, s)).map(volumeOf));
      for (const l of r.leftovers) {
        if (used.has(l.volume)) {
          r.notes.push(`${l.volume} is in use by BossMox's VM again, so it was kept.`);
          continue;
        }
        const path = `/nodes/${enc(l.node)}/storage/${enc(storageOf(l.volume))}/content`;
        const there = async () => (await pve.get<{ volid?: string }[]>(`${path}?vmid=${s.id}`, session.ticket)).some((v) => v.volid === l.volume);
        const cloudinit = !!s.disks.find((d) => d.from === l.volume)?.cloudinit;
        if (await there()) {
          // Only the cloud-init volume is expected to be held open; any other failure stops the step (review 0.3.4 round 2).
          const upid = await pve.delete<string | null>(`${path}/${enc(l.volume)}`, session).catch((err) => {
            if (cloudinit) return null;
            throw err;
          });
          if (typeof upid === "string" && upid.startsWith("UPID:")) await waitTask(l.node, upid, session, ARM_MS);
        }
        if ((await there()) && !cloudinit) return `${l.volume} is still there`;
        // Still open when BossMox hasn't restarted since it moved: kept, and its disk stays where it is (review 0.3.4 F M2).
        if (await there())
          r.notes.push(
            `${l.volume} couldn't be deleted yet (BossMox still has it open), so that drive stays on ${s.storage}. Delete it and move the drive back with Move a disk after BossMox restarts.`,
          );
      }
      return null;
    }
    if (key.startsWith("back:") && s) {
      const d = s.disks.find((x) => x.slot === key.slice("back:".length));
      if (!d) return "BossMox lost track of it";
      const home = storageOf(d.from);
      if (storageOf(volumeOf((await configOf(session.ticket, s))[d.slot])) !== home) {
        const left = r.leftovers.find((l) => l.volume === d.from);
        // Its old volume is still there (kept above): the drive stays put, as the note says.
        if (left && (await pve.get<{ volid?: string }[]>(`/nodes/${enc(left.node)}/storage/${enc(home)}/content?vmid=${s.id}`, session.ticket)).some((v) => v.volid === d.from)) return null;
        const upid = await pve.post<string>(`/nodes/${enc(s.node)}/qemu/${s.id}/move_disk`, session, { disk: d.slot, storage: home, delete: "1", ...(d.format ? { format: d.format } : {}) });
        const failed = await waitTask(s.node, upid, session, MOVE_MS);
        if (failed) return failed;
      }
      return storageOf(volumeOf((await configOf(session.ticket, s))[d.slot])) === home ? null : `it isn't back on ${home}`;
    }
    if (key === "self-ha-back" && s?.ha) {
      const sid = `vm:${s.id}`;
      const resources = await pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket);
      if (!resources.some((x) => x.sid === sid)) await pve.post<null>("/cluster/ha/resources", session, { sid, ...s.ha });
      const inHa = new Set((await pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket)).map((x) => x.sid ?? ""));
      for (const rule of s.rules) {
        const now = (await pve.get<Record<string, unknown>[]>("/cluster/ha/rules", session.ticket)).find((x) => x.rule === rule.rule);
        // Recreated with the guests still in HA only: Proxmox refuses a rule naming one that isn't (review 0.3.4 G L6).
        if (!now)
          await pve.post<null>("/cluster/ha/rules", session, {
            ...rule,
            resources: listOf(rule.resources)
              .filter((x) => x === sid || inHa.has(x))
              .join(","),
          });
        else if (!listOf(now.resources).includes(sid))
          await pve.put<null>(`/cluster/ha/rules/${enc(String(rule.rule))}`, session, { type: String(now.type ?? rule.type), resources: [...listOf(now.resources), sid].join(",") });
      }
      if (!(await pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket)).some((x) => x.sid === sid)) return "Proxmox doesn't have it in HA";
      const rules = await pve.get<Record<string, unknown>[]>("/cluster/ha/rules", session.ticket).catch(() => []);
      const missing = s.rules.filter((x) => !rules.some((y) => y.rule === x.rule && listOf(y.resources).includes(sid))).map((x) => x.rule);
      return missing.length ? `it isn't in ${missing.join(", ")}` : null;
    }
    if (key === "ha-start") {
      const res = await pve.get<{ sid?: string; state?: string }[]>("/cluster/ha/resources", session.ticket);
      for (const g of ownGuests(p).filter((x) => x.ha)) {
        const now = res.find((x) => x.sid === sidOf(g));
        if (!now) {
          r.notes.push(`${g.name} isn't under HA any more, so it was left as it is.`);
          continue;
        }
        if (now.state !== g.ha) await pve.put<null>(`/cluster/ha/resources/${enc(sidOf(g))}`, session, { state: g.ha as string });
      }
      const after = await pve.get<{ sid?: string; state?: string }[]>("/cluster/ha/resources", session.ticket);
      const wrong = ownGuests(p).filter((g) => g.ha && after.some((x) => x.sid === sidOf(g) && x.state !== g.ha));
      return wrong.length ? `HA didn't take ${wrong.map((g) => g.name).join(", ")}` : null;
    }
    if (key === "start") {
      const list = plainRunning(p);
      const st = await statusOf(session.ticket);
      for (const g of list) {
        const now = st.get(g.id);
        if (!now?.node || now.status === "running") continue;
        await pve.post<string>(`/nodes/${enc(now.node)}/${g.type}/${g.id}/status/start`, session, {}).catch(() => null);
      }
      return until(START_MS, async () => {
        const after = await statusOf(session.ticket);
        const off = list.filter((g) => after.has(g.id) && after.get(g.id)?.status !== "running").map((g) => g.name);
        return off.length ? `${off.join(", ")} didn't start` : null;
      });
    }
    return null;
  }

  /** Planned nodes still members but off, while a shutdown record waits: HA can be turned back on for those (review 0.3.4 round 2). */
  async function away(session: Session): Promise<string[]> {
    const r = record;
    if (!r || (r.result !== "off" && r.result !== "stopped")) return [];
    const status = await pve.get<StatusEntry[]>("/cluster/status", session.ticket);
    return r.plan.nodes.filter((n) => status.some((x) => x.type === "node" && x.name === n && x.online !== 1));
  }

  return {
    away,
    plan,
    start,
    finish,
    restore,
    waitingFor,
    running,
    job: () => record,
    session: () => active,
  };
}
