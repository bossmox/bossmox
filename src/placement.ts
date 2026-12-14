/**
 * Where each guest goes when a node has to be emptied (ADR 0025). Pure: the numbers come in, a plan comes out,
 * so every rule is unit tested. A guest only goes somewhere it fits, and if anything can't be placed nothing moves.
 */

/** How much of a node stays free after taking guests: the one "keep free" setting, default 10% (ADR 0025). */
export const room = (keepPct: number) => ({ memFreePct: keepPct, cpuMaxPct: 100 - keepPct, storageFreePct: keepPct });

export interface StorageRoom {
  free: number;
  total: number;
  shared: boolean;
}
export interface NodeRoom {
  name: string;
  version: string | null;
  cpuModel: string | null;
  cores: number;
  /** Cores busy right now. */
  cpuLoad: number;
  memTotal: number;
  memUsed: number;
  /** The storages this node can use right now, by name. */
  storages: Record<string, StorageRoom>;
}
export interface GuestNeed {
  id: number;
  name: string;
  type: "qemu" | "lxc";
  /** Its full set memory: a VM can grow to it. */
  mem: number;
  cores: number;
  cpuLoad: number;
  /** Every storage it uses, so every one has to exist where it goes. */
  storages: string[];
  /** Volumes on the node's own storage, which get copied across. */
  localDisks: { storage: string; bytes: number }[];
  hostCpu: boolean;
  /** Why it can't move to any node, or null. */
  stuck: string | null;
  /** Drives holding a disc from its node's own storage. When that's the only reason it's stuck, ejecting frees it. */
  discSlots: string[];
  /** The only nodes it may run on, when a restricted HA group says so (Proxmox 8). */
  onlyNodes?: string[];
  /** Nodes Proxmox itself refuses for this guest, with the reason. */
  refused: Record<string, string>;
  /**
   * Where HA sends it when its node restarts, when only its own HA rule's node preference keeps it on its node (0.3.6
   * patch 3): Proxmox won't move it by hand while its node is up, but HA moves it there itself at the restart.
   */
  haNext?: string[];
}
export interface Move {
  id: number;
  name: string;
  type: "qemu" | "lxc";
  target: string;
  /** Its set memory and its processor load, so a batch can count what it promises a node. */
  mem?: number;
  cpu?: number;
  /** HA moves it when its node restarts; BossMox doesn't move it itself (0.3.6 patch 3). */
  byHa?: true;
  /** Every node HA may pick for it: on a tie in its rule HA chooses, so the page names them all (patch 3 review L3). */
  haTo?: string[];
}
/** Room already promised to a node by moves in the same batch, counted as used. */
export type Pending = Record<string, { mem: number; cpu: number }>;
export interface Ejectable {
  id: number;
  name: string;
  slots: string[];
}
export interface MovePlan {
  moves: Move[];
  /** Guests stuck only because of a disc from the node's own storage: ejecting it lets them move. */
  ejectable?: Ejectable[];
  /** Each guest that couldn't be placed, with its reason, so a person can choose to shut it down instead. */
  unplaced?: { id: number; why: string; busyOnly?: boolean }[];
  /** Where every guest that could be placed would go, even when others couldn't. */
  tentative?: Move[];
  /** One plain sentence per guest that can't be placed. Any at all means nothing moves. */
  problems: string[];
}

const GB = 1024 ** 3;
export const gbText = (bytes: number) => `${Math.round((bytes / GB) * 10) / 10} GB`;
const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: GB, T: 1024 ** 4 };
/** Proxmox writes disk sizes like `size=32G`. A bare number is bytes. */
export function parseSize(value: string): number {
  const m = /(?:^|,)size=(\d+(?:\.\d+)?)([KMGT]?)/.exec(value);
  if (!m) return 0;
  return Math.round(Number(m[1]) * (m[2] ? (UNITS[m[2]] ?? 1) : 1));
}

const versionParts = (v: string | null) => (v ?? "").split(/[.-]/).map((p) => Number(p) || 0);
/** Negative when a is older than b. */
export function compareVersions(a: string | null, b: string | null): number {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/** "9.2.31" to "9.2": the part of a version a move between nodes depends on. */
export const minorOf = (v: string | null) => (v ? v.split(".").slice(0, 2).join(".") : v);

export interface RawPrecondition {
  allowed_nodes?: string[];
  not_allowed_nodes?: Record<string, { unavailable_storages?: string[]; "blocking-ha-resources"?: { sid?: string; cause?: string }[] }>;
  "not-allowed-nodes"?: Record<string, { unavailable_storages?: string[]; "blocking-ha-resources"?: { sid?: string; cause?: string }[] }>;
  local_disks?: {
    volid?: string;
    size?: number;
    cdrom?: number | boolean;
    is_unused?: number | boolean;
    drivename?: string;
    is_attached?: number | boolean;
    referenced_in_pending?: number | boolean;
    referenced_in_snapshot?: number | boolean;
  }[];
  local_resources?: unknown[];
}
export interface GuestFacts {
  id: number;
  name: string;
  type: "qemu" | "lxc";
  mem: number;
  cores: number;
  cpuLoad: number;
  config: Record<string, string | number | undefined>;
  hasSnapshots: boolean;
  /** Proxmox's migrate check for this guest. Empty when it couldn't be read (containers on older Proxmox). */
  precondition: RawPrecondition;
  /** The storages on the node it's on now, to tell its own from shared ones. */
  sourceStorages: Record<string, StorageRoom>;
  /** The nodes its restricted HA group allows, if it's in one. */
  haNodes?: string[];
  /** Where HA would send it when its node restarts (haNextNodes), when a run restarts the node and HA's policy is Migrate. */
  haNext?: string[];
  /** HA's shutdown policy isn't Migrate, so a node preference rule can't be met by a restart: said in the refusal. */
  haPolicyNotMigrate?: boolean;
}

/** A Proxmox VE 9 HA rule as /cluster/ha/rules lists it. */
export interface RawHaRule {
  rule?: string;
  type?: string;
  resources?: string;
  nodes?: string;
  strict?: number | string;
  disable?: number | string;
}

/**
 * Where HA sends a guest when its node goes into maintenance, as its node affinity rule says (lab 2026-12-14, Proxmox
 * 9.3: node1 in maintenance moved vm:100 to node2, the rule's next priority, and back once it ended). The online nodes
 * of the rule other than `from` with the highest priority; for a rule that isn't strict with none of those online, any
 * other online node. Undefined with no such rule, or a strict one with nowhere left.
 */
export function haNextNodes(rules: RawHaRule[], sid: string, from: string, online: string[]): string[] | undefined {
  const rule = rules.find(
    (r) =>
      r.type === "node-affinity" &&
      Number(r.disable ?? 0) !== 1 &&
      String(r.resources ?? "")
        .split(",")
        .map((x) => x.trim())
        .includes(sid),
  );
  if (!rule) return undefined;
  const others = online.filter((n) => n !== from);
  const listed = String(rule.nodes ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const [name, prio] = x.split(":");
      return { name: (name ?? "").trim(), prio: Number(prio ?? 0) || 0 };
    })
    .filter((x) => others.includes(x.name));
  if (listed.length) {
    const top = Math.max(...listed.map((x) => x.prio));
    return listed.filter((x) => x.prio === top).map((x) => x.name);
  }
  if (Number(rule.strict ?? 0) === 1 || !others.length) return undefined;
  return others;
}

/**
 * A guest's settings with its disc drives emptied (cloud-init drives stay), and the slots that empties. A run plans
 * with this for the discs a person chose to eject, so every check passes before any disc comes out (#48).
 */
export function asEjected(config: Record<string, unknown>): { config: Record<string, unknown>; slots: string[] } {
  const slots = Object.entries(config)
    .filter(([k, v]) => /^(ide|sata|scsi)\d+$/.test(k) && /media=cdrom|^cdrom/.test(String(v)) && !String(v).includes("cloudinit") && !String(v).startsWith("none"))
    .map(([k]) => k);
  return { config: { ...config, ...Object.fromEntries(slots.map((s) => [s, "none,media=cdrom"])) }, slots };
}

/** One entry of Proxmox's list of a VM's waiting changes (`GET .../pending`). */
export interface RawPending {
  key?: string;
  value?: unknown;
  pending?: unknown;
  delete?: number;
}

/** Drives whose waiting change puts a disc in (a drive added while the VM runs lands there, lab 2026-12-03). */
export function pendingDiscs(pending: RawPending[]): string[] {
  return pending
    .filter((e) => /^(ide|sata|scsi)\d+$/.test(e.key ?? "") && typeof e.pending === "string" && e.pending.includes("media=cdrom") && !e.pending.includes("cloudinit") && !e.pending.startsWith("none"))
    .map((e) => e.key as string);
}

/**
 * After an eject, what Proxmox's own move check still finds, in plain words, or null when every disc is out. Its
 * `local_disks` covers the running drive, waiting changes and snapshots; Proxmox doesn't refuse the move there itself.
 */
export function discsStillIn(name: string, check: RawPrecondition): string | null {
  const left = (check.local_disks ?? []).filter((d) => d.cdrom);
  if (!left.length) return null;
  const where = left.map((d) => {
    const disc = d.volid ?? "a disc";
    if (d.is_attached) return `${disc} is still in its drive while it runs. Proxmox will take it out at the next start: choose Shut down for ${name} in this run, or restart it first.`;
    if (d.referenced_in_pending) return `${disc} is still in a change Proxmox has waiting for the next start: choose Shut down for ${name} in this run, or restart it first.`;
    return `${disc} is kept in one of its snapshots: delete that snapshot or choose Shut down for ${name}. Restarting won't help.`;
  });
  return `${name}'s disc didn't come out: ${where.join(" ")}`;
}

const DISK_SLOT = /^(scsi|virtio|sata|ide|efidisk|tpmstate|unused|mp)\d+$|^rootfs$/;

/** Turns what Proxmox says about a guest into what it needs from the node it goes to. */
export function guestNeed(f: GuestFacts): GuestNeed {
  const volumes = Object.entries(f.config)
    .filter(([k, v]) => DISK_SLOT.test(k) && typeof v === "string" && v.includes(":") && !v.startsWith("/dev/"))
    .map(([slot, v]) => ({ slot, value: String(v), storage: String(v).split(":")[0] ?? "" }));
  const storages = [...new Set(volumes.map((v) => v.storage).filter(Boolean))];
  const isLocal = (storage: string) => f.sourceStorages[storage]?.shared !== true;
  const discs = volumes.filter((v) => v.value.includes("media=cdrom") && !v.value.includes("cloudinit"));
  const physical = Object.entries(f.config)
    .filter(([k, v]) => /^(ide|sata|scsi)\d+$/.test(k) && String(v).startsWith("cdrom"))
    .map(([k]) => k);
  // Proxmox's own list wins over the settings: it sees the running drive, waiting changes and snapshots (ADR 0045, A3).
  const listed = (f.precondition.local_disks ?? []).filter((d) => d.cdrom);
  const inDrive = listed.filter((d) => d.drivename).map((d) => d.drivename as string);
  const discSlots = [...new Set([...physical, ...discs.filter((d) => isLocal(d.storage)).map((d) => d.slot), ...inDrive])];
  // A container's bind mount is a folder on its node (mp0: /mnt/data,...). It isn't a volume, so it's easy to miss (#59).
  const bindMounts = Object.entries(f.config)
    .filter(([k, v]) => /^mp\d+$/.test(k) && String(v).startsWith("/"))
    .map(([k]) => k);
  let stuck: string | null = null;
  if ((f.precondition.local_resources ?? []).length > 0) stuck = `${f.name} uses hardware attached to its node, so it can't move.`;
  else if (bindMounts.length) stuck = `${f.name} uses a folder on its node (${bindMounts.join(", ")}), so it can't move. Shut it down for the restart instead.`;
  else if (physical.length) stuck = `${f.name} uses its node's own disc drive, so it can't move. Eject it first.`;
  else if (discs.some((d) => isLocal(d.storage)) || inDrive.length) stuck = `${f.name} has a disc image from its node's own storage in its drive, so it can't move. Eject the disc first.`;
  else if (listed.length) stuck = `${f.name} has a disc image from its node's own storage in a snapshot, so it can't move while running. Delete the snapshot or shut it down first.`;
  const copied = volumes.filter((v) => !v.value.includes("media=cdrom") && isLocal(v.storage));
  if (!stuck && f.hasSnapshots && copied.length > 0 && f.type === "qemu")
    stuck = `${f.name} has a snapshot on its node's own storage, so it can't move while running. Delete the snapshot or shut it down first.`;
  // Proxmox's own sizes win for VMs; the settings' size= is the fallback and the only source for containers.
  const measured = new Map((f.precondition.local_disks ?? []).filter((d) => d.volid && !d.cdrom).map((d) => [d.volid as string, Number(d.size ?? 0)]));
  const localDisks = copied.map((v) => ({ storage: v.storage, bytes: measured.get(v.value.split(",")[0] ?? "") || parseSize(v.value) }));
  const refused: Record<string, string> = {};
  const notAllowed = f.precondition.not_allowed_nodes ?? f.precondition["not-allowed-nodes"] ?? {};
  const sid = `${f.type === "lxc" ? "ct" : "vm"}:${f.id}`;
  // Only its own rule's node preference: HA moves it there itself when the node restarts (0.3.6 patch 3).
  const ownPreference = (blocks: { sid?: string; cause?: string }[]) => blocks.length > 0 && blocks.every((b) => b.cause === "node-affinity" && b.sid === sid);
  let haLeft = false;
  for (const [node, why] of Object.entries(notAllowed)) {
    const blocks = why["blocking-ha-resources"] ?? [];
    // Proxmox can list a usable node here with an empty entry, so only a stated reason counts.
    if (why.unavailable_storages?.length) refused[node] = `doesn't have the storage ${why.unavailable_storages.join(", ")}`;
    // HA's move at a restart doesn't copy disks on the node's own storage, so it's only left to HA on shared storage (patch 3 review M1).
    else if (blocks.length && ownPreference(blocks) && f.haNext?.includes(node) && !localDisks.length) haLeft = true;
    else if (blocks.length && ownPreference(blocks) && f.haNext?.includes(node))
      refused[node] = `${f.name}'s HA rule prefers another node, and HA can't move it there at the restart: it has a disk on its node's own storage, and only shared storage moves with HA`;
    else if (blocks.length) {
      const sids = blocks
        .map((b) => b.sid)
        .filter(Boolean)
        .join(", ");
      refused[node] = ownPreference(blocks)
        ? `${f.name}'s HA rule prefers another node, so Proxmox won't move it there while its node is up (${sids})${f.haPolicyNotMigrate ? ". With HA's shutdown policy set to Migrate (Health check), HA moves it itself when the node restarts" : ""}`
        : `an HA rule keeps it off (${sids})`;
    }
  }
  const cpu = String(f.config.cpu ?? "");
  const hostCpu = /^(cputype=)?host(,|$)/.test(cpu);
  // Ejecting only helps when the disc is the whole story: not with passed-through hardware or a snapshot too.
  const discOnly = discSlots.length > 0 && stuck !== null && /disc image|own disc drive/.test(stuck);
  return {
    id: f.id,
    name: f.name,
    type: f.type,
    mem: f.mem,
    cores: f.cores,
    cpuLoad: f.cpuLoad,
    storages,
    localDisks,
    hostCpu,
    stuck,
    refused,
    discSlots: discOnly ? discSlots : [],
    ...(f.haNodes ? { onlyNodes: f.haNodes } : {}),
    ...(haLeft && f.haNext?.length ? { haNext: f.haNext } : {}),
  };
}

interface Projected extends NodeRoom {
  storages: Record<string, StorageRoom>;
}

const BUSY = Symbol("busy");
/** Why this node can't take this guest, or null if it can. `busy` marks a refusal for processor load alone. */
function whyNot(g: GuestNeed, n: Projected, from: NodeRoom, keepPct: number): { why: string; busy?: true } | null {
  const why = roomCheck(g, n, from, keepPct);
  if (why === BUSY) return { why: `would be ${Math.round(((n.cpuLoad + g.cpuLoad) / Math.max(1, n.cores)) * 100)}% busy, over ${room(keepPct).cpuMaxPct}%`, busy: true };
  return why ? { why } : null;
}
function roomCheck(g: GuestNeed, n: Projected, from: NodeRoom, keepPct: number): string | typeof BUSY | null {
  const ROOM = room(keepPct);
  if (g.refused[n.name]) return g.refused[n.name] as string;
  // Proxmox 8's HA groups aren't in its migrate check, so a restricted group is read and kept here (#59).
  if (g.onlyNodes && !g.onlyNodes.includes(n.name)) return `isn't in ${g.name}'s HA group (${g.onlyNodes.join(", ")})`;
  const missing = g.storages.filter((s) => !n.storages[s]);
  if (missing.length) return `doesn't have the storage ${missing.join(", ")}`;
  // Major and minor only: Proxmox moves 9.2.31 to 9.2.30 itself, with a skipped config check (lab 2026-12-03, ADR 0045).
  if (compareVersions(minorOf(n.version), minorOf(from.version)) < 0) return `runs an older Proxmox (${n.version ?? "unknown"}) than ${from.name} (${from.version ?? "unknown"})`;
  if (g.hostCpu && n.cpuModel !== from.cpuModel) return `has a different processor, and ${g.name} is set to the host's exact processor type`;
  if (g.cores > n.cores) return `has ${n.cores} cores and ${g.name} needs ${g.cores}`;
  const keep = (n.memTotal * ROOM.memFreePct) / 100;
  const left = n.memTotal - n.memUsed - g.mem;
  if (left < keep) return `would have ${gbText(Math.max(0, left))} of memory left, under the ${ROOM.memFreePct}% it keeps free (${gbText(keep)})`;
  const load = n.cpuLoad + g.cpuLoad;
  if (load > (n.cores * ROOM.cpuMaxPct) / 100) return BUSY;
  const need = new Map<string, number>();
  for (const d of g.localDisks) need.set(d.storage, (need.get(d.storage) ?? 0) + d.bytes);
  for (const [storage, bytes] of need) {
    const s = n.storages[storage] as StorageRoom;
    const keepDisk = (s.total * ROOM.storageFreePct) / 100;
    if (s.free - bytes < keepDisk) return `would have ${gbText(Math.max(0, s.free - bytes))} left on ${storage} after copying ${gbText(bytes)}, under the ${ROOM.storageFreePct}% it keeps free`;
  }
  return null;
}

/**
 * Places the running guests of `from` on the other nodes. Biggest first, each onto the node with the most memory
 * left after it, so the load spreads. `nodes` are the online nodes, `from` included.
 */
export function planMoves(from: string, guests: GuestNeed[], nodes: NodeRoom[], keepPct = 10): MovePlan {
  const source = nodes.find((n) => n.name === from);
  const others: Projected[] = nodes.filter((n) => n.name !== from).map((n) => ({ ...n, storages: Object.fromEntries(Object.entries(n.storages).map(([k, s]) => [k, { ...s }])) }));
  if (!source) return { moves: [], problems: [`BossMox can't read ${from}'s numbers.`] };
  if (!others.length && guests.length) return { moves: [], problems: ["There's no other online node to move anything to."] };
  const moves: Move[] = [];
  const problems: string[] = [];
  const unplaced: { id: number; why: string; busyOnly?: boolean }[] = [];
  const ejectable = guests.filter((g) => g.stuck && g.discSlots.length).map((g) => ({ id: g.id, name: g.name, slots: g.discSlots }));
  const order = [...guests].sort((a, b) => b.mem - a.mem || a.name.localeCompare(b.name));
  for (const g of order) {
    if (g.stuck) {
      problems.push(g.stuck);
      unplaced.push({ id: g.id, why: g.stuck });
      continue;
    }
    const reasons: string[] = [];
    let busyOnly = true;
    let best: Projected | null = null;
    let bestLeft = -Infinity;
    // HA picks among these itself, so each has to have room: BossMox can't steer it to the roomiest (0.3.6 patch 3).
    const byHa = g.haNext?.length ? g.haNext : null;
    for (const n of byHa ? others.filter((o) => byHa.includes(o.name)) : others) {
      const no = whyNot(g, n, source, keepPct);
      if (no) {
        reasons.push(`${n.name} ${no.why}`);
        if (!no.busy) busyOnly = false;
        continue;
      }
      const left = n.memTotal - n.memUsed - g.mem;
      if (left > bestLeft) {
        best = n;
        bestLeft = left;
      }
    }
    if (byHa && reasons.length) best = null;
    if (byHa && !others.some((o) => byHa.includes(o.name))) reasons.push(`HA would send it to ${byHa.join(" or ")}, which BossMox can't read`);
    if (!best) {
      problems.push(`${g.name} (${gbText(g.mem)} memory) has nowhere to go: ${reasons.join("; ")}.`);
      // Only a busy processor in the way: that passes by itself, so a caller may wait and ask again.
      unplaced.push({ id: g.id, why: problems[problems.length - 1] as string, ...(busyOnly && reasons.length ? { busyOnly: true } : {}) });
      continue;
    }
    // HA picks among a tie, so its guest's room is kept on each of them (round 2 L4); shared storage only, so no disks.
    for (const n of byHa ? others.filter((o) => byHa.includes(o.name) && o !== best) : []) {
      n.memUsed += g.mem;
      n.cpuLoad += g.cpuLoad;
    }
    best.memUsed += g.mem;
    best.cpuLoad += g.cpuLoad;
    for (const d of g.localDisks) {
      const s = best.storages[d.storage];
      if (s && !s.shared) s.free -= d.bytes;
    }
    moves.push({ id: g.id, name: g.name, type: g.type, target: best.name, mem: g.mem, cpu: g.cpuLoad, ...(byHa ? { byHa: true as const, haTo: [...byHa] } : {}) });
  }
  return problems.length ? { moves: [], problems, ejectable, unplaced, tentative: moves } : { moves, problems, ejectable, unplaced, tentative: moves };
}
