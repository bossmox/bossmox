/**
 * Nodes → Remove from the cluster (ADR 0048): a node that's gone for good is taken out of the cluster, the way
 * Proxmox's admin guide does it from a root console, with what was on it looked after first.
 *
 * Only a node that's gone: Proxmox shows it offline and nothing answers at its address. HA guests come back by
 * themselves once HA has fenced the node (2 minutes on the lab), so removal waits for them. Other guests whose disks
 * are on storage another node sees have their config moved to a live node, stopped: no API moves a guest off a node
 * that's down (lab 2026-12-08), so it's one fixed shell line per guest (R2). A guest Proxmox replicates goes to the
 * node holding its replica. A guest with a disk on the gone node's own storage is lost with it: its config is kept
 * in BossMox's records, to restore from backup (Rocky 2026-12-08).
 *
 * Every step is recorded before it's taken and read back after it (R3, R4). A restart part way leaves the record,
 * and Finish takes up the steps not done; each step checks whether it's already done, so it can run twice.
 */
import type { Wait } from "./reboot.js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import type { Session } from "./auth.js";
import { NODE_NAME } from "./checks.js";
import { writeJsonAtomic } from "./json-file.js";
import { type HaEntry, putBackInHa, readHaEntry } from "./ha-entry.js";
import { HttpError } from "./http-error.js";
import { SHARED_TYPES } from "./storage-map.js";
import { type PveClient, PveError } from "./pve.js";

/** The removal record, beside BossMox's settings. A file that can't be read is no record. */
export function readRemoveRecord(file: string): RemoveRecord | null {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as RemoveRecord;
    return r && typeof r.node === "string" && Array.isArray(r.steps) && r.plan ? r : null;
  } catch {
    return null;
  }
}
/** Adds the configs of guests lost with a node to BossMox's records, one entry per removal. */
export function keepLostIn(file: string, node: string, at: number, lost: LostGuest[]) {
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    all = {};
  }
  all[`${node} ${new Date(at).toISOString()}`] = lost;
  writeJsonAtomic(file, all);
}

/** How long the plan the person read stays good for Remove. */
const PLAN_MS = 10 * 60 * 1000;

export interface RemoveNodeDeps {
  pve: PveClient;
  /** Runs one line in a live node's root console. */
  console(node: string, session: Session, line: string): Promise<{ exitCode: number; output: string }>;
  /** Whether anything answers TLS at this address: a "gone" node mustn't. */
  answers(host: string, port: number): Promise<boolean>;
  /** Why the cluster can't take a change now (a run, a move, an upgrade, a sources or heartbeat change, Add a node), or null. */
  busy(): string | null;
  nodeList(): { urls: URL[] };
  dropFromList(host: string): void;
  ownsList(): boolean;
  saveList(urls: string): void;
  /** BossMox's records about the node (moved away from it, down on purpose, left off): dropped with it. */
  forgetNode(node: string): void;
  load(): RemoveRecord | null;
  save(record: RemoveRecord): void;
  /** Keeps the configs of guests lost with the node, to restore from backup. */
  keepLost(node: string, at: number, lost: LostGuest[]): void;
  audit(event: string, who: string, detail: Record<string, string | number>): void;
  now(): number;
  /** Waits between reads of HA's status; tests skip it. */
  sleep?(ms: number): Promise<void>;
}

export type GuestType = "qemu" | "lxc";
export interface GuestPlan {
  id: number;
  type: GuestType;
  name: string;
  /** move: disks on shared storage, config to a live node. replica: config to the node holding its replica. lost: a disk went with the node. */
  fate: "move" | "replica" | "lost";
  /** Live nodes it can go to (move), or the replica's node (replica). */
  targets: string[];
  to?: string;
  /** For lost: the disks that went with the node. For replica: when it last replicated. */
  why?: string;
  /**
   * A guest HA froze on the node (HA was off, or the node shut down with the freeze policy): HA never brings it back
   * from a node that's gone (lab 2026-12-09, Proxmox VE 9.3). Remove takes it out of HA, moves it, and puts this back.
   */
  ha?: HaEntry;
}
export interface LostGuest {
  id: number;
  type: GuestType;
  name: string;
  config: string;
  /** Its HA entry and rules, kept with its settings for a restore (review 0.3.4 h L7). */
  ha?: HaEntry;
}
export interface RulePlan {
  kind: "rule" | "group";
  id: string;
  /** What's left once the node is taken out; null removes the rule. */
  nodes: string | null;
  type?: string;
}
export interface StoragePlan {
  id: string;
  /** What's left; null removes the storage's definition (it was only on the gone node). */
  nodes: string | null;
}
export interface RemovePlan {
  node: string;
  address: string;
  guests: GuestPlan[];
  rules: RulePlan[];
  storages: StoragePlan[];
  replication: string[];
  /** Live nodes, the first with the most free memory. */
  live: string[];
}
export interface RemoveStep {
  key: string;
  text: string;
  state: "todo" | "doing" | "ok" | "failed";
  /** The wait under way in this step, drawn as a bar (ADR 0051). */
  wait?: Wait;
}
export interface RemoveRecord {
  node: string;
  by: string;
  startedAt: number;
  plan: RemovePlan;
  lost: LostGuest[];
  steps: RemoveStep[];
  running: boolean;
  /** "removed": every step done. "stopped": a step failed, or BossMox restarted part way; Finish takes it up. "discarded": set aside while the node was still a member. */
  result: "removed" | "stopped" | "discarded" | null;
  error: string | null;
}

/** How long a step waits for HA to let go of a guest it deleted: about 10 s on the lab. */
const HA_LET_GO_MS = 90 * 1000;
const HA_LET_GO_EXPECT_MS = 15 * 1000;
const sidOf = (g: { type: GuestType; id: number }) => `${g.type === "lxc" ? "ct" : "vm"}:${g.id}`;
interface HaStatus {
  type?: string;
  sid?: string;
  node?: string;
  state?: string;
  "armed-state"?: string;
}
/** An entry HA starts its guest from: Proxmox's default state is started (review 0.3.4 h L1). */
export const startsIt = (e: HaEntry) => ["started", "enabled", undefined].includes(e.ha.state);
/**
 * Put back stopped: the gone node was never fenced, so HA starting the guest elsewhere could make two copies of it
 * if the node is only cut off (review 0.3.4 h H1). The person starts it once the node is powered off.
 */
const stoppedCopy = (e: HaEntry): HaEntry => (startsIt(e) ? { ...e, ha: { ...e.ha, state: "stopped" } } : e);
/** HA turned off, or still turning back on: Proxmox doesn't finish taking a guest out of HA then (lab 2026-12-09). */
const haOffNow = (status: HaStatus[]) => {
  const armed = status.find((h) => h.type === "fencing")?.["armed-state"];
  return armed === "disarmed" || armed === "disarming" || armed === "arming";
};

interface StatusEntry {
  type?: string;
  name?: string;
  ip?: string;
  online?: number;
  quorate?: number;
}
interface StorageConfig {
  storage: string;
  type?: string;
  shared?: number;
  nodes?: string;
  disable?: number;
}
interface Replication {
  id: string;
  guest?: number | string;
  target?: string;
  source?: string;
  last_sync?: number;
}

const DIR: Record<GuestType, string> = { qemu: "qemu-server", lxc: "lxc" };
const DISK_KEY = /^(ide|sata|scsi|virtio|efidisk|tpmstate|unused|rootfs|mp)\d*$/;

/** The guest's own settings: everything before its first snapshot section. */
export function mainSection(config: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of config.split("\n")) {
    if (line.startsWith("[")) break;
    const m = /^([a-z0-9_-]+):\s*(.*)$/i.exec(line.trim());
    if (m) out[m[1] as string] = m[2] as string;
  }
  return out;
}

/**
 * The storages a guest's disks are on. A disk given as a path (a container's bind mount, a raw device) is on the node
 * itself: reported as "" so it counts as local. CD drives don't count: an ISO isn't the guest's data.
 */
export function diskStorages(config: string): string[] {
  const out = new Set<string>();
  for (const [key, value] of Object.entries(mainSection(config))) {
    if (!DISK_KEY.test(key)) continue;
    // A detached disk isn't the guest's: it doesn't decide where the guest can go (review 0.3.4 G M7).
    if (/^unused\d+$/.test(key)) continue;
    if (/(^|,)media=cdrom(,|$)/.test(value)) continue;
    const vol = (value.split(",")[0] ?? "").replace(/^(file|volume)=/, "");
    if (!vol || vol === "none") continue;
    if (vol.startsWith("/")) {
      out.add("");
      continue;
    }
    const m = /^([\w.-]+):/.exec(vol);
    out.add(m ? (m[1] as string) : "");
  }
  return [...out];
}

const onNode = (s: StorageConfig | undefined, node: string) =>
  !!s &&
  !s.disable &&
  (!s.nodes ||
    s.nodes
      .split(",")
      .map((n) => n.trim())
      .includes(node));
const isShared = (s: StorageConfig | undefined) => !!s && (SHARED_TYPES.has(s.type ?? "") || s.shared === 1);

/** What happens to each guest left on the gone node. */
export function guestFates(
  node: string,
  guests: { id: number; type: GuestType; name: string; config: string }[],
  storages: StorageConfig[],
  replication: Replication[],
  live: string[],
  now: number,
): GuestPlan[] {
  const byId = new Map(storages.map((s) => [s.storage, s]));
  return guests.map((g) => {
    const used = diskStorages(g.config);
    const base = { id: g.id, type: g.type, name: g.name };
    const allShared = used.every((id) => isShared(byId.get(id)));
    if (allShared) {
      const targets = live.filter((n) => used.every((id) => onNode(byId.get(id), n)));
      if (targets.length) return { ...base, fate: "move", targets, to: targets[0] };
    }
    const job = replication.find((r) => Number(r.guest) === g.id && r.target && r.target !== node && live.includes(r.target));
    // Only ZFS replicates: a disk on other storage of the replica's node has nothing of this guest on it (review 0.3.4 G M7).
    const replicated = (id: string) => {
      const st = byId.get(id);
      return !!id && onNode(st, job?.target as string) && (isShared(st) || st?.type === "zfspool");
    };
    if (job?.target && used.every(replicated)) {
      const age = job.last_sync ? Math.max(0, Math.round((now / 1000 - job.last_sync) / 60)) : null;
      return { ...base, fate: "replica", targets: [job.target], to: job.target, why: age === null ? "never replicated yet" : `last replicated ${age} minute${age === 1 ? "" : "s"} ago` };
    }
    const gone = used.filter((id) => !isShared(byId.get(id)) || !live.some((n) => onNode(byId.get(id), n)));
    return { ...base, fate: "lost", targets: [], why: gone.map((id) => id || "a path on the node").join(", ") };
  });
}

/** Nodes left in a "node:priority,node" list once one is taken out; null when none are. */
export function withoutNode(list: string, node: string): string | null {
  const left = list
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x && x.split(":")[0] !== node);
  return left.length ? left.join(",") : null;
}

/** What a console printed between two marker lines. The typed line's echo never matches: there the marker follows a printf. */
export function between(output: string, start: string, end: string): string | null {
  // Nothing between the markers is an empty answer, not a missing one: an emptied node (review 0.3.4 round 2).
  const m = new RegExp(`(?:^|\\n)${start}\\n(?:([\\s\\S]*?)\\n)?${end}(?:\\n|$)`).exec(output.replace(/\r/g, ""));
  return m ? (m[1] ?? "") : null;
}

/** The configs left in a node's folder, read through a live node's console. */
export function parseConfigs(listing: string): { id: number; type: GuestType; config: string }[] {
  const out: { id: number; type: GuestType; config: string }[] = [];
  for (const line of listing.split("\n")) {
    const m = /^(qemu-server|lxc)\/(\d+)\.conf(?: ([A-Za-z0-9+/=]*))?$/.exec(line.trim());
    if (!m) continue;
    out.push({ id: Number(m[2]), type: m[1] === "lxc" ? "lxc" : "qemu", config: Buffer.from(m[3] ?? "", "base64").toString("utf8") });
  }
  return out;
}

/**
 * The listing is printed only from inside the node's folder: a cd that fails prints nothing, and that's an error, never
 * "no guests" (review 0.3.4 G H5). A folder that isn't there has no guests.
 */
const LIST_LINE = (node: string) =>
  `d=/etc/pve/nodes/${node}; if [ ! -e "$d" ]; then printf '\\n__BMX_CONF__\\n__BMX_END__\\n'; else cd "$d" && { printf '\\n__BMX_CONF__\\n'; for f in qemu-server/*.conf lxc/*.conf; do [ -f "$f" ] && printf '%s %s\\n' "$f" "$(base64 -w0 "$f")"; done; printf '__BMX_END__\\n'; }; fi`;
/** Values from the record file reach a shell line only after being checked again (review 0.3.4 F L6). */
const safeName = (node: string) => {
  if (!NODE_NAME.test(node)) throw new Error("the node name in BossMox's record isn't valid");
  return node;
};
const MOVE_LINE = (node: string, to: string, type: GuestType, id: number) => {
  safeName(node);
  safeName(to);
  if (!Number.isInteger(id) || id < 1 || !DIR[type]) throw new Error("the guest in BossMox's record isn't valid");
  const from = `/etc/pve/nodes/${node}/${DIR[type]}/${id}.conf`;
  const dest = `/etc/pve/nodes/${to}/${DIR[type]}/${id}.conf`;
  return `[ -f ${dest} ] || {  [ -f ${from} ] && mv ${from} ${dest}; }; [ -f ${dest} ] && [ ! -f ${from} ]`;
};
const FOLDER_LINE = (node: string) => `d=/etc/pve/nodes/${safeName(node)}; [ -d "$d" ] && rm -rf -- "$d"; [ ! -e "$d" ]`;

export function createRemoveNode(deps: RemoveNodeDeps) {
  const { pve } = deps;
  let record: RemoveRecord | null = deps.load();
  if (record?.running) {
    // BossMox stopped part way: the record says what's done, Finish does the rest.
    record.running = false;
    record.result = "stopped";
    record.error = "BossMox restarted part way through. Finish takes up the steps not done.";
    // A wait saved mid-step would count from before the restart when Finish runs it again (0.3.5 review).
    for (const s of record.steps) {
      if (s.state === "doing") s.state = "todo";
      delete s.wait;
    }
    deps.save(record);
  }
  let pending: { token: string; by: string; until: number; plan: RemovePlan; lost: LostGuest[] } | null = null;

  /** Claimed before the first wait, so a second click or tab can't start it twice (review 0.3.4 S M1). */
  let starting = false;
  /** The sign-in the removal works with: its ticket is kept fresh while it runs (review 0.3.4 G M3). */
  let active: Session | null = null;
  const running = () => (record?.running ? `BossMox is removing ${record.node} from the cluster.` : starting ? "BossMox is starting to remove a node." : null);

  function allowed(session: Session, finishing = false) {
    if (session.username !== "root@pam") throw new HttpError(403, "Removing a node needs root@pam: it uses a root console on a live node. Sign in as root to do this.");
    const other = running() ?? deps.busy();
    if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
    if (!finishing && record?.result === "stopped") throw new HttpError(409, `Removing ${record.node} stopped part way. Finish that first.`);
  }

  /**
   * The reason the node isn't gone, or null: the majority, the node offline, nothing answering at its address, HA done
   * bringing its guests back. Read again by Finish before any step up to the removal itself (review 0.3.4 F H1).
   */
  async function notGone(session: Session, node: string, address: string, handled = new Set<string>()): Promise<string | null> {
    const status = await pve.get<StatusEntry[]>("/cluster/status", session.ticket);
    if (status.find((s) => s.type === "cluster")?.quorate !== 1) return "The cluster doesn't have its majority.";
    const me = status.find((s) => s.type === "node" && s.name === node);
    if (me?.online === 1) return `${node} is online again.`;
    const port = Number(deps.nodeList().urls.find((u) => u.hostname.replace(/^\[|\]$/g, "") === address)?.port) || 8006;
    if (address && (await deps.answers(address, port))) return `Something answers at ${node}'s address (${address}) again.`;
    const ha = await pve.get<HaStatus[]>("/cluster/ha/status/current", session.ticket);
    const onIt = ha.filter((h) => h.type === "service" && h.node === node);
    // HA turned off can't let go of them either (lab 2026-12-09).
    if (onIt.length && haOffNow(ha))
      return `HA is turned off for the whole cluster, or still turning back on, so ${onIt.map((h) => h.sid).join(", ")} can't be taken off ${node}. Turn HA back on first (Health check), or wait a minute if it's turning on, then Finish.`;
    // Frozen ones the plan has are Remove's to move; one HA is letting go of is part way through that (review 0.3.4 h M3).
    const stuck = onIt.filter((h) => !((h.state === "freeze" || h.state === "deleting") && handled.has(h.sid ?? ""))).map((h) => h.sid ?? "");
    if (stuck.length) return `HA is still bringing ${stuck.join(", ")} back from ${node}.`;
    return null;
  }

  /** Everything Remove will do, or the reason it won't. Read fresh each time. */
  async function makePlan(session: Session, node: string): Promise<{ plan: RemovePlan; lost: LostGuest[] }> {
    if (!NODE_NAME.test(node)) throw new HttpError(400, "That node name isn't valid.");
    const t = session.ticket;
    const status = await pve.get<StatusEntry[]>("/cluster/status", t);
    const cluster = status.find((s) => s.type === "cluster");
    if (!cluster) throw new HttpError(400, "This Proxmox isn't a cluster, so there's no node to remove.");
    if (cluster.quorate !== 1)
      throw new HttpError(
        400,
        "The cluster has lost its majority, so Proxmox can't change anything, removing a node included. BossMox won't lower the votes it needs: if the node is only cut off rather than gone, both halves could run the same guests.",
      );
    const me = status.find((s) => s.type === "node" && s.name === node);
    if (!me) throw new HttpError(400, `${node} isn't a node of this cluster.`);
    if (me.online === 1) throw new HttpError(400, `${node} is online. Empty it (Empty this node) and shut it down first, then remove it.`);
    const live = status.filter((s) => s.type === "node" && s.online === 1).map((s) => s.name ?? "");
    if (!live.length) throw new HttpError(400, "No node is online to do this from.");
    // A tie-breaker that can't be read isn't taken as none (review 0.3.4 G M1).
    const q = await pve.get<Record<string, unknown>>("/cluster/config/qdevice", t);
    if (q && Object.keys(q).length)
      throw new HttpError(
        400,
        "This cluster has a tie-breaker vote. Proxmox's guide removes the tie-breaker before a node is removed, so BossMox won't do it with one set up. Remove it first (pvecm qdevice remove).",
      );
    const ceph = await pve.get<unknown>("/cluster/ceph/metadata", t).catch(() => null);
    if (ceph && JSON.stringify(ceph).includes(`"${node}"`)) throw new HttpError(400, `${node} has Ceph on it. BossMox doesn't remove Ceph nodes yet: do that in Proxmox.`);
    const address = me.ip ?? "";
    const port = Number(deps.nodeList().urls.find((u) => u.hostname.replace(/^\[|\]$/g, "") === address)?.port) || 8006;
    if (address && (await deps.answers(address, port)))
      throw new HttpError(400, `Something still answers at ${node}'s address (${address}). Remove is only for a node that's gone: shut it down first, or unplug it.`);
    const ha = await pve.get<HaStatus[]>("/cluster/ha/status/current", t);
    const onIt = ha.filter((h) => h.type === "service" && h.node === node);
    // With HA turned off (Shut down everything) Proxmox can't take a guest out of HA: its delete waits for good (lab 2026-12-09).
    if (onIt.length && haOffNow(ha))
      throw new HttpError(
        409,
        `HA is turned off for the whole cluster, or still turning back on, so ${onIt.map((h) => h.sid).join(", ")} can't be taken off ${node}. Turn HA back on first (Health check), or wait a minute if it's turning on, then remove ${node}.`,
      );
    // A frozen guest stays frozen on a node that's gone: HA never brings it back, so Remove moves it (lab 2026-12-09).
    const letting = onIt.filter((h) => h.state === "deleting").map((h) => h.sid ?? "");
    if (letting.length) throw new HttpError(409, `HA is still letting go of ${letting.join(", ")} on ${node}. Try again in a minute.`);
    const stuck = onIt.filter((h) => h.state !== "freeze").map((h) => h.sid ?? "");
    if (stuck.length) throw new HttpError(409, `HA is still bringing ${stuck.join(", ")} back from ${node}. That takes about 2 minutes after a node goes down: try again then.`);
    const frozen = new Set(onIt.map((h) => h.sid ?? ""));

    const read = await deps.console(live[0] as string, session, LIST_LINE(node));
    const listing = between(read.output, "__BMX_CONF__", "__BMX_END__");
    if (listing === null) throw new HttpError(502, `BossMox couldn't read which guests are left on ${node}. Nothing was changed.`);
    const configs = parseConfigs(listing).map((c) => ({ ...c, name: mainSection(c.config).name ?? mainSection(c.config).hostname ?? `${c.type === "lxc" ? "CT" : "VM"} ${c.id}` }));

    const [storages, replication, resources] = await Promise.all([
      pve.get<StorageConfig[]>("/storage", t),
      pve.get<Replication[]>("/cluster/replication", t),
      pve.get<{ type?: string; node?: string; mem?: number; maxmem?: number }[]>("/cluster/resources?type=node", t).catch(() => []),
    ]);
    const free = (n: string) => {
      const r = resources.find((x) => x.node === n);
      return (r?.maxmem ?? 0) - (r?.mem ?? 0);
    };
    live.sort((a, b) => free(b) - free(a));
    const guests = guestFates(node, configs, storages, replication, live, deps.now());
    for (const g of guests) if (frozen.has(sidOf(g))) g.ha = await readHaEntry(pve, t, sidOf(g));
    // A frozen entry with no settings on the node would stay behind on a node that no longer exists (review 0.3.4 h M3).
    const orphans = [...frozen].filter((sid) => !guests.some((g) => sidOf(g) === sid));
    if (orphans.length)
      throw new HttpError(
        409,
        `HA has ${orphans.join(", ")} on ${node}, but ${orphans.length > 1 ? "their settings aren't" : "its settings aren't"} in ${node}'s folder. Take ${orphans.length > 1 ? "them" : "it"} out of HA in Proxmox first.`,
      );
    const lost = guests
      .filter((g) => g.fate === "lost")
      .map((g) => ({ id: g.id, type: g.type, name: g.name, config: configs.find((c) => c.id === g.id)?.config ?? "", ...(g.ha ? { ha: g.ha } : {}) }));

    const rules: RulePlan[] = [];
    // Proxmox VE 8 has no rules (it answers 501): only then are its groups read instead (review 0.3.4 G M1).
    const ruleList = await pve.get<{ rule?: string; type?: string; nodes?: string }[]>("/cluster/ha/rules", t).catch((err) => {
      if (err instanceof PveError && (err.status === 404 || err.status === 501)) return null;
      throw err;
    });
    if (ruleList) {
      for (const r of ruleList)
        if (r.rule && r.type === "node-affinity" && r.nodes?.split(",").some((x) => x.trim().split(":")[0] === node))
          rules.push({ kind: "rule", id: r.rule, type: r.type, nodes: withoutNode(r.nodes, node) });
    } else {
      // Proxmox VE 8 keeps HA groups instead of rules.
      const groups = await pve.get<{ group?: string; nodes?: string }[]>("/cluster/ha/groups", t);
      for (const g of groups) {
        if (!g.group || !g.nodes?.split(",").some((x) => x.trim().split(":")[0] === node)) continue;
        const left = withoutNode(g.nodes, node);
        if (!left) throw new HttpError(400, `HA group ${g.group} has only ${node} in it. Give it another node in Proxmox's HA screen first.`);
        rules.push({ kind: "group", id: g.group, nodes: left });
      }
    }
    const storagePlans: StoragePlan[] = storages.filter((s) => s.nodes?.split(",").some((n) => n.trim() === node)).map((s) => ({ id: s.storage, nodes: withoutNode(s.nodes as string, node) }));
    const jobs = replication.filter((r) => r.target === node || r.source === node || guests.some((g) => g.id === Number(r.guest))).map((r) => r.id);
    return { plan: { node, address, guests, rules, storages: storagePlans, replication: jobs, live }, lost };
  }

  /** Step 1: what Remove will do. Nothing is changed. */
  async function plan(session: Session, node: string) {
    allowed(session);
    const p = await makePlan(session, node);
    const token = randomBytes(24).toString("base64url");
    pending = { token, by: session.username, until: deps.now() + PLAN_MS, ...p };
    return { token, ...p.plan, lost: p.lost.map((g) => ({ id: g.id, name: g.name })) };
  }

  /** Step 2: confirmed with the node's name; `to` picks a live node for each guest that moves. */
  async function start(session: Session, token: string, confirm: string, to: Record<string, string>) {
    allowed(session);
    const p = pending;
    if (!p || p.token !== token || p.by !== session.username || deps.now() > p.until) {
      pending = null;
      throw new HttpError(400, "That plan has expired. Open Remove from the cluster again.");
    }
    if (confirm.toLowerCase() !== p.plan.node.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
    pending = null;
    starting = true;
    let fresh: { plan: RemovePlan; lost: LostGuest[] };
    try {
      // Read again: things may have changed while the person read the plan.
      fresh = await makePlan(session, p.plan.node);
    } finally {
      starting = false;
    }
    const shape = (x: RemovePlan) =>
      JSON.stringify({ ...x, live: [...x.live].sort(), guests: x.guests.map((g) => ({ ...g, targets: [...g.targets].sort(), to: undefined, why: g.fate === "replica" ? "" : g.why })) });
    if (shape(fresh.plan) !== shape(p.plan)) {
      pending = null;
      throw new HttpError(409, `Something on ${p.plan.node} or the cluster changed since you opened this. Open Remove from the cluster again.`);
    }
    pending = null;
    for (const g of fresh.plan.guests) {
      if (g.fate !== "move") continue;
      const pick = to[String(g.id)];
      if (pick !== undefined) {
        if (!g.targets.includes(pick)) throw new HttpError(400, `${g.name} can't go to ${pick}.`);
        g.to = pick;
      }
    }
    const node = fresh.plan.node;
    const steps: RemoveStep[] = [];
    for (const g of fresh.plan.guests.filter((x) => x.fate !== "lost")) {
      steps.push({ key: `guest:${g.id}`, text: g.ha ? `Take ${g.name} (${g.id}) out of HA and move it to ${g.to}, stopped` : `Move ${g.name} (${g.id}) to ${g.to}, stopped`, state: "todo" });
      if (g.ha)
        steps.push({
          key: `ha-back:${g.id}`,
          text: startsIt(g.ha) ? `Put ${g.name} back in HA, stopped: set it to started once ${node} is powered off` : `Put ${g.name} back in HA as it was`,
          state: "todo",
        });
    }
    if (fresh.lost.length) steps.push({ key: "lost", text: `Keep the settings of ${fresh.lost.map((g) => g.name).join(", ")} in BossMox's records`, state: "todo" });
    for (const g of fresh.plan.guests.filter((x) => x.fate === "lost" && x.ha))
      steps.push({ key: `ha-out:${g.id}`, text: `Take ${g.name} (${g.id}) out of HA: it can't run without ${node}`, state: "todo" });
    for (const id of fresh.plan.replication) steps.push({ key: `repl:${id}`, text: `Remove replication job ${id}`, state: "todo" });
    for (const r of fresh.plan.rules) steps.push({ key: `rule:${r.id}`, text: r.nodes ? `Take ${node} out of HA ${r.kind} ${r.id}` : `Remove HA rule ${r.id}, which only had ${node}`, state: "todo" });
    for (const s of fresh.plan.storages)
      steps.push({ key: `storage:${s.id}`, text: s.nodes ? `Take ${node} out of storage ${s.id}` : `Remove storage ${s.id}, which was only on ${node}`, state: "todo" });
    steps.push({ key: "node", text: `Remove ${node} from the cluster`, state: "todo" });
    steps.push({ key: "folder", text: `Remove ${node}'s folder from the cluster's files`, state: "todo" });
    steps.push({ key: "list", text: `Take ${node} out of BossMox's node list`, state: "todo" });
    record = { node, by: session.username, startedAt: deps.now(), plan: fresh.plan, lost: fresh.lost, steps, running: true, result: null, error: null };
    deps.save(record);
    deps.audit("node-remove", session.username, {
      node,
      moved: fresh.plan.guests
        .filter((g) => g.fate !== "lost")
        .map((g) => `${g.id}>${g.to}`)
        .join(","),
      lost: fresh.lost.map((g) => g.id).join(","),
    });
    const r = record;
    void work(session, r).catch((err: Error) => stop(r, err.message));
    return null;
  }

  /** Takes up a removal that stopped part way, confirmed with the node's name, once the node is still gone (review 0.3.4 F H1). */
  async function finish(session: Session, confirm: string) {
    allowed(session, true);
    const r = record;
    if (r?.result !== "stopped") throw new HttpError(400, "There's no removal waiting to be finished.");
    if (confirm.toLowerCase() !== r.node.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
    if (r.steps.find((s) => s.key === "node")?.state !== "ok") {
      starting = true;
      let why: string | null;
      try {
        why = await notGone(session, r.node, r.plan.address, new Set(r.plan.guests.filter((g) => g.ha).map(sidOf)));
      } finally {
        starting = false;
      }
      if (why) throw new HttpError(409, `${why} Remove is only for a node that's gone. If ${r.node} is back to stay, set this removal aside (Discard).`);
      // A Discard may have landed during the checks (review 0.3.4 round 3).
      if (record !== r || r.result !== "stopped") throw new HttpError(409, "The removal changed while BossMox checked. Look again.");
    }
    r.running = true;
    r.result = null;
    r.error = null;
    for (const s of r.steps) if (s.state === "failed") s.state = "todo";
    deps.save(r);
    void work(session, r).catch((err: Error) => stop(r, err.message));
    return null;
  }

  /** Sets a stopped removal aside, while the node is still a member: for a node that came back (review 0.3.4 F L7). */
  async function discard(session: Session, confirm: string) {
    allowed(session, true);
    const r = record;
    if (r?.result !== "stopped") throw new HttpError(400, "There's no removal to set aside.");
    if (confirm.toLowerCase() !== r.node.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
    // Claimed while it reads, so a Finish can't start on it meanwhile (review 0.3.4 round 3).
    starting = true;
    try {
      // Proxmox's member list decides, not the step's mark: BossMox may have stopped between removing it and saving (review 0.3.4 round 2).
      const members = (await pve.get<{ node?: string; name?: string }[]>("/cluster/config/nodes", session.ticket)).map((m) => m.node ?? m.name ?? "");
      if (r.steps.find((s) => s.key === "node")?.state === "ok" || !members.includes(r.node))
        throw new HttpError(400, `${r.node} is already out of the cluster, so this removal can only be finished.`);
    } finally {
      starting = false;
    }
    if (record !== r || r.result !== "stopped") throw new HttpError(409, "The removal changed while BossMox checked. Look again.");
    // A guest taken out of HA goes back in, so setting the removal aside never loses its HA entry or rules (review 0.3.4 h M1).
    const frozen = r.plan.guests.filter((g) => g.ha);
    if (frozen.length) {
      starting = true;
      try {
        const where = new Map((await pve.get<{ vmid?: number; node?: string }[]>("/cluster/resources?type=vm", session.ticket)).map((x) => [Number(x.vmid), x.node ?? ""]));
        // As it was only with the node back on: otherwise HA could start it elsewhere, unfenced (review 0.3.4 i H1).
        const back = (await pve.get<StatusEntry[]>("/cluster/status", session.ticket)).some((s) => s.type === "node" && s.name === r.node && s.online === 1);
        for (const g of frozen) {
          // Deleted meanwhile (outside BossMox): nothing to put back in HA (review 0.3.4 i, Gemini M2).
          if (!where.has(g.id)) continue;

          const entry = g.ha as HaEntry;
          // Still on the node: as it was. Moved already: stopped, as Remove would have put it back.
          const failed = await putBackInHa(pve, session, sidOf(g), back && where.get(g.id) === r.node ? entry : stoppedCopy(entry));
          if (failed) throw new HttpError(502, `${g.name} couldn't go back in HA (${failed}), so the removal isn't set aside. Try again.`);
        }
      } finally {
        starting = false;
      }
      if (record !== r || r.result !== "stopped") throw new HttpError(409, "The removal changed while BossMox checked. Look again.");
    }
    r.result = "discarded";
    r.error = null;
    deps.save(r);
    deps.audit("node-remove-discard", session.username, {
      node: r.node,
      done: r.steps
        .filter((s) => s.state === "ok")
        .map((s) => s.key)
        .join(","),
    });
    return null;
  }

  function stop(r: RemoveRecord, why: string) {
    r.running = false;
    r.result = "stopped";
    r.error = why;
    deps.save(r);
  }

  async function work(session: Session, r: RemoveRecord) {
    active = session;
    try {
      await steps(session, r);
    } finally {
      active = null;
    }
  }

  async function steps(session: Session, r: RemoveRecord) {
    const { node } = r;
    for (const s of r.steps) {
      if (s.state === "ok") continue;
      if (session.ended) return stop(r, `${session.username} signed out before: ${s.text}. Finish carries on from there.`);
      s.state = "doing";
      delete s.wait;
      deps.save(r);
      // The ticket is read for each step: it's renewed while the removal runs.
      const failed = await doStep(session, session.ticket, r, s.key)
        .catch((err: Error) => err.message || "it failed")
        .finally(() => delete s.wait);
      if (failed) {
        s.state = "failed";
        return stop(r, `${s.text}: ${failed}. Nothing after it was done. Finish tries it again.`);
      }
      s.state = "ok";
      deps.save(r);
    }
    r.running = false;
    r.result = "removed";
    deps.save(r);
    deps.audit("node-removed", r.by, { node });
  }

  /**
   * Takes a frozen guest out of HA and waits until HA no longer has it on the gone node; null once it hasn't. Deletes
   * the entry whenever Proxmox still has it, whatever HA's status shows (review 0.3.4 h H3). Can run twice. Reads with
   * the session's ticket as it is now, and stops on a sign-out (review 0.3.4 h M4).
   */
  async function letGo(session: Session, sid: string, node: string): Promise<string | null> {
    const read = () => pve.get<HaStatus[]>("/cluster/ha/status/current", session.ticket);
    const held = (status: HaStatus[]) => status.some((h) => h.type === "service" && h.sid === sid && h.node === node);
    const off = "HA is turned off, or still turning back on, so it can't let go of it. Turn HA back on (Health check), or wait a minute if it's turning on";
    const first = await read();
    if (haOffNow(first)) return off;
    // HA has it on another node: it left the gone node by itself, so its entry stays (review 0.3.4 i M1).
    const at = first.find((h) => h.type === "service" && h.sid === sid)?.node;
    if (at && at !== node) return null;
    if ((await pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket)).some((x) => x.sid === sid)) await pve.delete<null>(`/cluster/ha/resources/${encodeURIComponent(sid)}`, session);
    const wait = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    const until = deps.now() + HA_LET_GO_MS;
    // Drawn as a bar on the step (ADR 0051): HA usually lets go within seconds. Each guest's wait replaces the last,
    // so the limit shown is the one that applies now (0.3.5 review).
    const step = record?.steps.find((x) => x.state === "doing");
    if (record && step) {
      step.wait = { what: "step", since: deps.now(), expectMs: HA_LET_GO_EXPECT_MS, limitMs: HA_LET_GO_MS };
      deps.save(record);
    }
    for (let i = 0; i < HA_LET_GO_MS / 3000 && deps.now() <= until; i++) {
      if (session.ended) return `${session.username} signed out while HA let go of it`;
      // One failed read isn't the answer: the next one is.
      const status = await read().catch(() => null);
      if (status && !held(status)) return null;
      if (status && haOffNow(status)) return off;
      await wait(3000);
    }
    return held(await read()) ? "HA hasn't let go of it yet" : null;
  }

  /** One step, done and read back; null when it's done. Each can run twice. */
  async function doStep(session: Session, t: string, r: RemoveRecord, key: string): Promise<string | null> {
    const { node, plan: p } = r;
    const [kind, id] = [key.split(":")[0], key.slice(key.indexOf(":") + 1)];
    const liveNow = async () => {
      const status = await pve.get<StatusEntry[]>("/cluster/status", session.ticket);
      return status.filter((e) => e.type === "node" && e.online === 1).map((e) => e.name ?? "");
    };
    if (kind === "guest") {
      const g = p.guests.find((x) => String(x.id) === id);
      if (!g?.to || !NODE_NAME.test(g.to)) return "BossMox lost track of where it goes";
      const live = await liveNow();
      if (live.includes(node)) return `${node} is online again, so its guests' settings stay`;
      if (!live.includes(g.to)) return `${g.to} isn't online`;
      const at = live[0];
      if (!at) return "no node is online";
      // HA lets go first: an entry added back before that keeps it on the gone node (lab 2026-12-09).
      if (g.ha) {
        const held = await letGo(session, sidOf(g), node);
        if (held) return held;
        // The wait can be long: checked again right before the move (review 0.3.4 h M2).
        const after = await liveNow();
        if (after.includes(node)) return `${node} is online again, so its guests' settings stay. Discard puts ${g.name} back in HA`;
        if (!after.includes(g.to)) return `${g.to} isn't online`;
      }
      // Already on a live node (moved before, or HA brought it back itself): nothing to move (review 0.3.4 i M1).
      const on = (await pve.get<{ vmid?: number; node?: string }[]>("/cluster/resources?type=vm", t)).find((x) => Number(x.vmid) === g.id)?.node;
      if (on && on !== node && live.includes(on)) return null;
      const res = await deps.console(at, session, MOVE_LINE(node, g.to, g.type, g.id));
      return res.exitCode === 0 ? null : "its settings file didn't move";
    }
    // Its own step, saved done once the entry is back: HA may move the guest after that, and the move above must not run again (review 0.3.4 h H2).
    if (kind === "ha-back") {
      const g = p.guests.find((x) => String(x.id) === id);
      if (!g?.ha) return "BossMox lost track of it";
      // Started by the person meanwhile: its state goes back as it was, so HA doesn't stop it (review 0.3.4 i L1).
      const now = (await pve.get<{ vmid?: number; status?: string }[]>("/cluster/resources?type=vm", t)).find((x) => Number(x.vmid) === g.id);
      const failed = await putBackInHa(pve, session, sidOf(g), now?.status === "running" ? g.ha : stoppedCopy(g.ha));
      if (failed) return failed;
      // Put back where HA has it now, never on the gone node (review 0.3.4 i L3).
      const status = await pve.get<HaStatus[]>("/cluster/ha/status/current", t);
      return status.some((h) => h.type === "service" && h.sid === sidOf(g) && h.node === node) ? `HA still has it on ${node}` : null;
    }
    if (kind === "ha-out") {
      const g = p.guests.find((x) => String(x.id) === id);
      if (!g) return "BossMox lost track of it";
      if ((await liveNow()).includes(node)) return `${node} is online again, so ${g.name} stays in HA`;
      return letGo(session, sidOf(g), node);
    }
    if (kind === "lost") {
      deps.keepLost(node, r.startedAt, r.lost);
      return null;
    }
    if (kind === "repl") {
      const jobs = await pve.get<Replication[]>("/cluster/replication", t);
      if (jobs.some((j) => j.id === id)) await pve.delete<null>(`/cluster/replication/${encodeURIComponent(id)}?force=1`, session);
      const after = await pve.get<Replication[]>("/cluster/replication", t);
      return after.some((j) => j.id === id) ? "Proxmox still has it" : null;
    }
    if (kind === "rule") {
      const rule = p.rules.find((x) => x.id === id);
      if (!rule) return "BossMox lost track of it";
      const base = rule.kind === "rule" ? "/cluster/ha/rules" : "/cluster/ha/groups";
      const path = `${base}/${encodeURIComponent(id)}`;
      const list = await pve.get<{ rule?: string; group?: string; nodes?: string }[]>(base, t);
      const now = list.find((x) => (x.rule ?? x.group) === id);
      if (now?.nodes?.split(",").some((x) => x.trim().split(":")[0] === node)) {
        // From the list as it is now, so a node added to it since isn't dropped (review 0.3.4 G M6).
        const left = withoutNode(now.nodes, node);
        if (left) await pve.put<null>(path, session, rule.kind === "rule" ? { type: rule.type ?? "node-affinity", nodes: left } : { nodes: left });
        else await pve.delete<null>(path, session);
      }
      const after = (await pve.get<{ rule?: string; group?: string; nodes?: string }[]>(base, t)).find((x) => (x.rule ?? x.group) === id);
      return after?.nodes?.split(",").some((x) => x.trim().split(":")[0] === node) ? "Proxmox still has the node in it" : null;
    }
    if (kind === "storage") {
      const s = p.storages.find((x) => x.id === id);
      if (!s) return "BossMox lost track of it";
      const path = `/storage/${encodeURIComponent(id)}`;
      const now = (await pve.get<StorageConfig[]>("/storage", t)).find((x) => x.storage === id);
      if (now?.nodes?.split(",").some((n) => n.trim() === node)) {
        const left = withoutNode(now.nodes, node);
        if (left) await pve.put<null>(path, session, { nodes: left });
        else await pve.delete<null>(path, session);
      }
      const after = (await pve.get<StorageConfig[]>("/storage", t)).find((x) => x.storage === id);
      return after?.nodes?.split(",").some((n) => n.trim() === node) ? "Proxmox still has the node in it" : null;
    }
    if (kind === "node") {
      const members = async () => (await pve.get<{ node?: string; name?: string }[]>("/cluster/config/nodes", t)).map((m) => m.node ?? m.name ?? "");
      if ((await members()).includes(node)) {
        // Checked again right before: a node that came back during the earlier steps is never removed as a member (review 0.3.4 round 2).
        if ((await liveNow()).includes(node)) return `${node} is online again, so it stays a member. If it's back to stay, set this removal aside (Discard)`;
        // Proxmox says "Could not kill node (CS_ERR_NOT_EXIST)" for a node that's already off, and that's normal
        // (lab 2026-12-08): the member list read after is what counts.
        await pve.delete<null>(`/cluster/config/nodes/${encodeURIComponent(node)}`, session).catch(() => null);
      }
      return (await members()).includes(node) ? "Proxmox still lists it as a member" : null;
    }
    if (kind === "folder") {
      // Only once Proxmox no longer has it as a member, and never a live node's folder.
      const members = (await pve.get<{ node?: string; name?: string }[]>("/cluster/config/nodes", t)).map((m) => m.node ?? m.name ?? "");
      if (members.includes(node) || !NODE_NAME.test(node)) return "it's still a member";
      const at = (await liveNow())[0];
      if (!at) return "no node is online";
      const res = await deps.console(at, session, FOLDER_LINE(node));
      return res.exitCode === 0 ? null : "the folder is still there";
    }
    if (kind === "list") {
      deps.forgetNode(node);
      const note = dropAddress(session, p.address);
      if (note) r.steps.push({ key: "note", text: note, state: "ok" });
      return null;
    }
    return null;
  }

  /** Takes an address out of BossMox's node list, live and saved. A note when the list lives in /etc/bossmox/env. */
  function dropAddress(session: Session, address: string): string | null {
    const bare = address.replace(/^\[|\]$/g, "");
    const list = deps.nodeList();
    if (!bare || !list.urls.some((u) => u.hostname.replace(/^\[|\]$/g, "") === bare)) return null;
    if (list.urls.length < 2) return null;
    deps.dropFromList(bare);
    deps.audit("node-list-drop", session.username, { address: bare });
    const all = deps
      .nodeList()
      .urls.map((u) => u.origin)
      .join(",");
    if (deps.ownsList()) {
      try {
        deps.saveList(all);
        return null;
      } catch {
        return `${bare} is out of BossMox's node list until BossMox restarts: saving it failed. Health check offers it again after a restart.`;
      }
    }
    return `${bare} is out of BossMox's node list until BossMox restarts. To keep it out, change the PVE_URL line in /etc/bossmox/env to: PVE_URL=${all}`;
  }

  /**
   * Addresses in BossMox's node list that no cluster node has and where nothing answers, for Health check: a node
   * removed in Proxmox's own screens, or a removal that stopped before its last step. Names are never judged.
   */
  async function strays(session: Session): Promise<string[]> {
    const [status, members] = await Promise.all([
      pve.get<StatusEntry[]>("/cluster/status", session.ticket),
      pve.get<Record<string, unknown>[]>("/cluster/config/nodes", session.ticket).catch(() => []),
    ]);
    // A member that's off may be reached by an address only it knows: nothing is judged until every member is on (review 0.3.4 S L4).
    if (status.some((s) => s.type === "node" && s.online !== 1)) return [];
    const known = new Set<string>(status.flatMap((s) => (s.ip ? [s.ip] : [])));
    for (const m of members) for (const [k, v] of Object.entries(m)) if (/^ring\d+_addr$/.test(k) && typeof v === "string") known.add(v);
    const out: string[] = [];
    for (const u of deps.nodeList().urls) {
      const bare = u.hostname.replace(/^\[|\]$/g, "");
      if (!isIP(bare) || known.has(bare)) continue;
      if (await deps.answers(bare, Number(u.port) || 8006)) continue;
      out.push(bare);
    }
    return out;
  }

  /** Health's "Take <address> out of BossMox's node list". Confirmed with the address. */
  async function drop(session: Session, address: string, confirm: string) {
    if (session.username !== "root@pam") throw new HttpError(403, "Changing BossMox's node list needs root@pam.");
    if (confirm !== address) throw new HttpError(400, "It wasn't confirmed.");
    if (!(await strays(session)).includes(address)) throw new HttpError(400, `${address} isn't an address in BossMox's node list without a node.`);
    if (deps.nodeList().urls.length < 2) throw new HttpError(400, `${address} is the only address in BossMox's node list, so it stays.`);
    return { note: dropAddress(session, address) };
  }

  const job = () => (record ? { ...record, lost: record.lost.map((g) => ({ id: g.id, name: g.name })) } : null);
  /**
   * A stopped removal that may have taken guests out of HA: Start them again would leave them as they are, so it waits
   * (review 0.3.4 h L6).
   */
  const holdsHa = () =>
    record?.result === "stopped" && record.plan.guests.some((g) => g.ha && record?.steps.some((x) => [`guest:${g.id}`, `ha-back:${g.id}`, `ha-out:${g.id}`].includes(x.key) && x.state !== "ok"))
      ? `Removing ${record.node} stopped part way, with guests HA had frozen there. Finish it or set it aside (Discard) first.`
      : null;

  return { plan, start, finish, discard, job, running, holdsHa, strays, drop, session: () => active };
}
