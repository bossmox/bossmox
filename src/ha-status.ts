/**
 * The High availability app's reading of Proxmox HA (ADR 0057): HA's status per node, every protected guest with what
 * HA keeps it doing, the rules (or Proxmox 8's groups), and what HA did lately, read from the nodes' task lists.
 */
import { missing } from "./ha-entry.js";
import type { RawResource } from "./model.js";
import type { PveClient } from "./pve.js";
import { props } from "./recommended.js";

export type HaNodeState = "active" | "idle" | "maintenance" | "dead" | "unknown";

/** A node's local HA service from its status line: "node1 (active, watchdog armed, <date>)", "(idle, ...)", "(old timestamp - dead?, ...)". */
export function lrmState(line: string): HaNodeState {
  const inside = /\(([^)]*)\)/.exec(line)?.[1] ?? "";
  const first = inside.split(",")[0]?.trim() ?? "";
  if (/dead/.test(inside) || /unable to read/.test(line)) return "dead";
  if (first === "active") return "active";
  if (first === "idle") return "idle";
  if (/maintenance/.test(first)) return "maintenance";
  return "unknown";
}

export interface HaGuest {
  id: number;
  type: "qemu" | "lxc";
  sid: string;
  name: string;
  node: string;
  /** What HA is asked to keep it doing: started, stopped, ignored, disabled. */
  request: string;
  /** HA's own state now: started, stopped, migrate, fence, error, ... */
  state: string;
  running: boolean;
  maxRestart: number;
  maxRelocate: number;
  /** Proxmox 9 only; null where the version hasn't the setting. */
  failback: boolean | null;
  autoRebalance: boolean | null;
  comment: string;
  /** Names of the rules (Proxmox 9) or the group (Proxmox 8) it is in. */
  rules: string[];
}

export interface HaRule {
  rule: string;
  type: "node-affinity" | "resource-affinity";
  resources: string[];
  /** Node-affinity: each node with its priority (Proxmox's default 0). */
  nodes: { name: string; priority: number }[];
  strict: boolean;
  affinity: "positive" | "negative";
  comment: string;
  disabled: boolean;
}

export interface HaGroup {
  group: string;
  nodes: { name: string; priority: number }[];
  restricted: boolean;
  nofailback: boolean;
  comment: string;
}

export interface HaStatus {
  quorum: boolean;
  /** The node running HA's manager, and whether it's answering. */
  manager: { node: string; alive: boolean } | null;
  /** HA's watchdogs: armed (guests are protected), standby (nothing to protect yet), disarmed (turned off for the cluster). */
  fencing: string;
  nodes: { name: string; state: HaNodeState; maintenance: boolean }[];
  guests: HaGuest[];
  /** Null on Proxmox 8, which has groups. */
  rules: HaRule[] | null;
  /** The rules' digest as read, sent back with a change so Proxmox refuses one made over someone else's. */
  rulesDigest: string;
  groups: HaGroup[] | null;
  /**
   * What HA does with its guests when a node shuts down: conditional (Proxmox's default), freeze, failover, migrate;
   * null when the cluster's options couldn't be read, so no choice is shown as current.
   */
  policy: string | null;
}

const listOf = (s: unknown) =>
  String(s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/** "node1:2,node2" as names and priorities. */
export const nodeList = (s: unknown) =>
  listOf(s).map((e) => {
    const [name, pri] = e.split(":");
    return { name: name ?? "", priority: pri === undefined ? 0 : Number(pri) || 0 };
  });

const truthy = (v: unknown) => v === 1 || v === "1" || v === true;

/** Splits "vm:100" into its type and number; anything else isn't a guest. */
export function sidParts(sid: string): { type: "qemu" | "lxc"; id: number } | null {
  const m = /^(vm|ct):(\d+)$/.exec(sid);
  return m ? { type: m[1] === "ct" ? "lxc" : "qemu", id: Number(m[2]) } : null;
}

type Raw = Record<string, unknown>;

export function buildStatus(current: Raw[], vms: RawResource[], rawRules: Raw[] | null, rawGroups: Raw[] | null, options: Raw | null): HaStatus {
  const byId = new Map(vms.map((v) => [Number(v.vmid), v]));
  const quorum = current.find((x) => x.type === "quorum");
  const master = current.find((x) => x.type === "master");
  const fencing = current.find((x) => x.type === "fencing");
  const rules: HaRule[] | null = rawRules
    ? rawRules
        .map((r) => ({
          rule: String(r.rule ?? ""),
          type: r.type === "resource-affinity" ? ("resource-affinity" as const) : ("node-affinity" as const),
          resources: listOf(r.resources),
          nodes: nodeList(r.nodes),
          strict: truthy(r.strict),
          affinity: r.affinity === "negative" ? ("negative" as const) : ("positive" as const),
          comment: String(r.comment ?? ""),
          disabled: truthy(r.disable),
        }))
        .sort((a, b) => a.rule.localeCompare(b.rule))
    : null;
  const groups: HaGroup[] | null = rawGroups
    ? rawGroups
        .map((g) => ({ group: String(g.group ?? ""), nodes: nodeList(g.nodes), restricted: truthy(g.restricted), nofailback: truthy(g.nofailback), comment: String(g.comment ?? "") }))
        .sort((a, b) => a.group.localeCompare(b.group))
    : null;
  const guests: HaGuest[] = [];
  for (const s of current.filter((x) => x.type === "service")) {
    const sid = String(s.sid ?? "");
    const parts = sidParts(sid);
    if (!parts) continue;
    const r = byId.get(parts.id);
    const inRules = rules ? rules.filter((x) => x.resources.includes(sid)).map((x) => x.rule) : s.group ? [String(s.group)] : [];
    guests.push({
      id: parts.id,
      type: parts.type,
      sid,
      name: r?.name ?? `${parts.type === "lxc" ? "CT" : "VM"} ${parts.id}`,
      node: String(s.node ?? r?.node ?? ""),
      request: String(s.request_state ?? ""),
      state: String(s.state ?? ""),
      running: r?.status === "running" || r?.status === "paused",
      maxRestart: s.max_restart === undefined ? 1 : Number(s.max_restart),
      maxRelocate: s.max_relocate === undefined ? 1 : Number(s.max_relocate),
      failback: s.failback === undefined ? null : truthy(s.failback),
      autoRebalance: s["auto-rebalance"] === undefined ? null : truthy(s["auto-rebalance"]),
      comment: String(s.comment ?? ""),
      rules: inRules,
    });
  }
  guests.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const masterLine = String(master?.status ?? "");
  return {
    quorum: quorum?.quorate === 1 || quorum?.status === "OK",
    manager: master ? { node: String(master.node ?? ""), alive: !/dead/.test(masterLine) } : null,
    fencing: String(fencing?.["armed-state"] ?? ""),
    nodes: current
      .filter((x) => x.type === "lrm")
      .map((x) => ({ name: String(x.node ?? ""), state: lrmState(String(x.status ?? "")), maintenance: truthy(x["maintenance-requested"]) || /maintenance/.test(String(x.status ?? "")) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    guests,
    rules,
    rulesDigest: typeof rawRules?.[0]?.digest === "string" ? (rawRules[0].digest as string) : "",
    groups,
    policy: options ? (props(options.ha).shutdown_policy ?? "conditional") : null,
  };
}

export async function readStatus(pve: PveClient, ticket: string): Promise<HaStatus> {
  const [current, vms, options] = await Promise.all([
    pve.get<Raw[]>("/cluster/ha/status/current", ticket),
    pve.get<RawResource[]>("/cluster/resources?type=vm", ticket),
    pve.get<Raw>("/cluster/options", ticket).catch(() => null),
  ]);
  // Proxmox 9 has rules; 8 answers that the path isn't there and has groups instead.
  const rules = await pve.get<Raw[]>("/cluster/ha/rules", ticket).catch((err) => {
    if (missing(err)) return null;
    throw err;
  });
  const groups = rules ? null : await pve.get<Raw[]>("/cluster/ha/groups", ticket).catch(() => []);
  return buildStatus(current, vms, rules, groups, options);
}

/* What HA did lately (ADR 0057). */

export interface RawTask {
  upid: string;
  node?: string;
  type?: string;
  id?: string;
  user?: string;
  starttime?: number;
  endtime?: number;
  status?: string;
}

/**
 * restarted: started again with nobody asking, right after it had been running (gone off on its own, as a shutdown from
 * inside does); unasked-start: started with nobody asking where what came before isn't known (outside the window, or right
 * after it was protected or its HA setting turned on); started: started with nobody asking after it was stopped (its HA
 * setting changed back to on, lab 2026-12-21).
 */
export type HaEventKind = "restarted" | "unasked-start" | "started" | "recovered" | "start-failed" | "moved" | "stopped" | "asked-start" | "asked-stop" | "asked-move" | "hand-start" | "hand-stop";

export interface HaEvent {
  at: number;
  id: number;
  name: string;
  /** The node the task ran on (a move's: the node it left). */
  node: string;
  kind: HaEventKind;
  /** Who asked, for the asked kinds; who did it, for the hand kinds. */
  who: string;
  /** For recovered: the node it was on before. */
  from: string;
  /** For moved: the node it went to, when its start there was found. */
  to: string;
  upid: string;
  /** The task's result when it didn't finish OK, cut to 200 characters (a failed start's can be the whole command line). */
  problem: string;
}

const REQUEST: Record<string, HaEventKind> = { hastart: "asked-start", hastop: "asked-stop", hamigrate: "asked-move", harelocate: "asked-move" };
const START = new Set(["qmstart", "vzstart"]);
const MOVE = new Set(["qmigrate", "vzmigrate"]);
const STOP = new Set(["qmshutdown", "qmstop", "vzshutdown", "vzstop"]);
/** A request and the work HA does for it are seconds apart on the lab (hastart 13 s before qmstart); two minutes is room for a busy cluster. */
export const ASKED_WINDOW = 120;
/**
 * Node clocks can differ by a few seconds: a task on another node may carry a time slightly before the one it follows.
 * The cost: an unasked HA start up to 15 s before someone's own Start request reads as theirs.
 */
const SKEW = 15;
/** HA's local service runs its work as root@pam. */
const HA_USER = "root@pam";
/** The first line of every task HA's local service runs (lab, Proxmox VE 9.3.1, 2026-12-21); root's own start of a paused guest hasn't it. */
export const HA_MARK = "task started by HA resource agent";
/** A move's own shutdown ends at most this long before it, and its start on the new node comes at most this long after it ends. */
const MOVE_LEAD = 30;
const MOVE_TAIL = 90;

/** A task's result as a problem: "" when it finished OK, or with warnings only. */
function problemOf(t: RawTask): string {
  if (!t.endtime || !t.status || t.status === "OK" || /^WARNINGS/.test(t.status)) return "";
  return t.status.slice(0, 200);
}

/**
 * The shutdown and start that are one move: a container (or a VM moved while off) is shut down on its node, moved, and
 * started on the new one; a VM moved live has a start on the new node too. An HA move asked through Proxmox's API leaves
 * no request task (lab, Proxmox VE 9.3.1, 2026-12-21), so without this the start read as "HA started it again". Gives
 * each move's new node (only when the move worked: a failed one leaves the guest where it was), when its own shutdown
 * began (an asked relocate's window runs from there), which move each piece belongs to, and the pieces. A start that
 * failed isn't taken: it's listed on its own. Expects the tasks oldest first.
 */
export function movePieces(mine: RawTask[]): { part: Set<string>; target: Map<string, string>; began: Map<string, number>; moveOf: Map<string, RawTask> } {
  const part = new Set<string>();
  const target = new Map<string, string>();
  const began = new Map<string, number>();
  const moveOf = new Map<string, RawTask>();
  for (const m of mine) {
    if (!MOVE.has(m.type ?? "")) continue;
    const at = m.starttime ?? 0;
    const end = (m.endtime ?? at + 600) + MOVE_TAIL;
    const same = (t: RawTask) => t.id === m.id && !part.has(t.upid);
    const stop = mine.find((t) => same(t) && STOP.has(t.type ?? "") && t.node === m.node && (t.starttime ?? 0) <= at + SKEW && at - (t.endtime ?? t.starttime ?? 0) <= MOVE_LEAD);
    if (stop) {
      part.add(stop.upid);
      moveOf.set(stop.upid, m);
      began.set(m.upid, stop.starttime ?? at);
    }
    const start = mine.find((t) => same(t) && START.has(t.type ?? "") && t.node !== m.node && !problemOf(t) && (t.starttime ?? 0) >= at - SKEW && (t.starttime ?? 0) <= end);
    if (start) {
      part.add(start.upid);
      moveOf.set(start.upid, m);
      if (start.node && !problemOf(m)) target.set(m.upid, start.node);
    }
    // A failed live move stops what it had started on the new node: that clean-up isn't anyone's shutdown of the guest.
    if (problemOf(m)) {
      const cleanup = mine.find((t) => same(t) && STOP.has(t.type ?? "") && t.node !== m.node && (t.starttime ?? 0) >= at - SKEW && (t.starttime ?? 0) <= end);
      if (cleanup) {
        part.add(cleanup.upid);
        moveOf.set(cleanup.upid, m);
      }
    }
  }
  return { part, target, began, moveOf };
}

/** Oldest first, each task once, and only the given guests': the one order movePieces and haEvents both read. */
export function ordered(tasks: RawTask[], guests: Map<number, string>): RawTask[] {
  const seen = new Set<string>();
  return tasks
    .filter((t) => {
      if (typeof t.upid !== "string" || !t.upid || seen.has(t.upid)) return false;
      seen.add(t.upid);
      return guests.has(Number(t.id)) && Boolean(t.type) && Boolean(t.starttime);
    })
    .sort((a, b) => (a.starttime ?? 0) - (b.starttime ?? 0));
}

/**
 * The tasks of HA guests, read as what HA did and what people asked it to. Every task of the guest, anyone's, tells where
 * it runs and whether it was last started (by HA, or by a person while HA wasn't keeping it) or stopped. Only a task HA's
 * own service ran is listed as HA's: run as root@pam and, where its log was read, marked as HA's (`byHand` holds
 * root@pam's own tasks, found by their log). A start with no request in the window before it is HA acting on its own;
 * one on a node other than its last is HA bringing it back after that node stopped answering. A person's own start or
 * stop (HA paused, or before it was protected) is listed as theirs.
 */
export function haEvents(tasks: RawTask[], guests: Map<number, string>, byHand: Set<string> = new Set(), gaps = false): HaEvent[] {
  const mine = ordered(tasks, guests);
  const { part, target, began, moveOf } = movePieces(mine);
  // Every request, known before the walk: on another node's clock a request can sort a few seconds after its own work.
  const asks = new Map<number, { kind: HaEventKind; at: number }[]>();
  for (const t of mine) {
    const kind = REQUEST[t.type ?? ""];
    if (kind) asks.set(Number(t.id), [...(asks.get(Number(t.id)) ?? []), { kind, at: t.starttime ?? 0 }]);
  }
  const lastNode = new Map<number, string>();
  /**
   * What last happened to it: started by HA (so HA had it running), started by a person, or stopped. Only after HA's own
   * start is an unasked start a restart (review 0.3.9 round 2: a person's start, then Protect while off, isn't).
   */
  const lastWas = new Map<number, "ha-start" | "start" | "stop">();
  const out: HaEvent[] = [];
  for (const t of mine) {
    const id = Number(t.id);
    const at = t.starttime ?? 0;
    const type = t.type ?? "";
    const node = t.node ?? "";
    const problem = problemOf(t);
    const base = { at, id, name: guests.get(id) ?? String(id), node, who: "", from: "", to: "", upid: t.upid, problem };
    const ask = REQUEST[type];
    if (ask) {
      out.push({ ...base, kind: ask, who: t.user ?? "" });
      continue;
    }
    const byHa = t.user === HA_USER && !byHand.has(t.upid);
    const asked = (from: number, ...kinds: HaEventKind[]) => (asks.get(id) ?? []).some((a) => kinds.includes(a.kind) && from - a.at <= ASKED_WINDOW && at >= a.at - SKEW);
    if (part.has(t.upid)) {
      // A move's own shutdown or start. Its shutdown stops it; its start, when the move worked, says where it now runs.
      const m = moveOf.get(t.upid);
      if (STOP.has(type) && !problem && node === m?.node) lastWas.set(id, "stop");
      if (START.has(type) && m && !problemOf(m)) {
        lastNode.set(id, node);
        // Only a move that shut it down started it again; a live move keeps who had it running (round 2 L5).
        if (began.has(m.upid)) lastWas.set(id, m.user === HA_USER && !byHand.has(m.upid) ? "ha-start" : "start");
      }
      continue;
    }
    if (START.has(type)) {
      const before = lastNode.get(id);
      const was = lastWas.get(id);
      if (!problem) {
        lastNode.set(id, node);
        lastWas.set(id, byHa ? "ha-start" : "start");
      }
      // With a node's list missing, root@pam's unmarked start may be a live move's whose move isn't in view: not listed.
      if (!byHa) {
        if (!problem && !(gaps && t.user === HA_USER)) out.push({ ...base, kind: "hand-start", who: t.user ?? "" });
        continue;
      }
      if (problem) out.push({ ...base, kind: "start-failed" });
      else if (asked(at, "asked-start", "asked-move")) continue;
      else if (before && before !== node) out.push({ ...base, kind: "recovered", from: before });
      else out.push({ ...base, kind: was === "stop" ? "started" : was === "ha-start" ? "restarted" : "unasked-start" });
    } else if (MOVE.has(type)) {
      const to = target.get(t.upid);
      if (to) lastNode.set(id, to);
      else if (!problem) lastNode.delete(id);
      // An asked relocate's window runs from its own shutdown, which can take minutes (Windows). A failed move is listed too.
      if (byHa && (problem || !asked(Math.min(at, began.get(t.upid) ?? at), "asked-move"))) out.push({ ...base, kind: "moved", to: to ?? "" });
    } else if (STOP.has(type)) {
      if (!problem) lastWas.set(id, "stop");
      if (!byHa) {
        if (!problem && !(gaps && t.user === HA_USER)) out.push({ ...base, kind: "hand-stop", who: t.user ?? "" });
        continue;
      }
      if (problem || !asked(at, "asked-stop", "asked-move")) out.push({ ...base, kind: "stopped" });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * How far before the window the tasks are read, so what came just before it (a stop, a start, a request) is known: for
 * one guest (its own list, small) a month, so a guest that has run for weeks still has its start; for all, two days.
 */
const LEAD_ONE = 30 * 86400;
const LEAD_ALL = 2 * 86400;
/** A node's task list is asked for this many; a list that comes back full may have lost its oldest. */
export const TASK_LIMIT = 1000;
/** Root@pam's starts and stops whose log is read to tell HA's from a person's, newest first. */
const MARK_LOOKUPS = 60;

async function inBatches<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

/**
 * Every online node's tasks from a little before `since` (seconds), for the HA guests, read as events from `since` on.
 * Nodes that couldn't be read are named, and so are nodes whose list came back full.
 */
export async function readHistory(pve: PveClient, ticket: string, since: number, onlyId?: number): Promise<{ events: HaEvent[]; unreachable: string[]; cut: string[] }> {
  const [nodes, status] = await Promise.all([pve.get<RawResource[]>("/cluster/resources?type=node", ticket), readStatus(pve, ticket)]);
  const guests = new Map(status.guests.filter((g) => onlyId === undefined || g.id === onlyId).map((g) => [g.id, g.name]));
  const unreachable: string[] = [];
  const cut: string[] = [];
  const lists = await Promise.all(
    nodes.map(async (n) => {
      if (n.status !== "online" || !n.node) {
        if (n.node) unreachable.push(n.node);
        return [] as RawTask[];
      }
      const q = new URLSearchParams({ limit: String(TASK_LIMIT), since: String(Math.floor(since - (onlyId === undefined ? LEAD_ALL : LEAD_ONE))), source: "all" });
      if (onlyId !== undefined) q.set("vmid", String(onlyId));
      const list = await pve.get<RawTask[]>(`/nodes/${encodeURIComponent(n.node)}/tasks?${q}`, ticket).catch(() => {
        unreachable.push(n.node as string);
        return [] as RawTask[];
      });
      if (list.length >= TASK_LIMIT) cut.push(n.node);
      return list;
    }),
  );
  // A node's own list leaves out the node name on some versions: it comes from the UPID.
  const tasks = ordered(
    lists
      .flat()
      .filter((t) => typeof t.upid === "string")
      .map((t) => ({ ...t, node: t.node ?? t.upid.split(":")[1] })),
    guests,
  );
  // Root@pam is both HA's service and a person: the log's first lines say which (HA_MARK). A move's own pieces aren't read.
  // The window's tasks, and each guest's last start or move before it, which decides whether HA's next start is "again"
  // (round 2 M1); that one is read first. Moves too: HA's carry the mark, root@pam's own move doesn't (round 2 L4).
  const { part } = movePieces(tasks);
  const readable = (t: RawTask) => t.user === HA_USER && (START.has(t.type ?? "") || STOP.has(t.type ?? "") || MOVE.has(t.type ?? "")) && !part.has(t.upid) && Boolean(t.node);
  const lastBefore = new Map<string, RawTask>();
  for (const t of tasks) if ((t.starttime ?? 0) < since && !part.has(t.upid) && (START.has(t.type ?? "") || MOVE.has(t.type ?? "") || STOP.has(t.type ?? ""))) lastBefore.set(String(t.id), t);
  const before = [...lastBefore.values()].filter((t) => !STOP.has(t.type ?? "") && readable(t));
  const inWindow = tasks.filter((t) => (t.starttime ?? 0) >= since && readable(t)).sort((a, b) => (b.starttime ?? 0) - (a.starttime ?? 0));
  const toRead = [...before, ...inWindow].slice(0, MARK_LOOKUPS);
  const byHand = new Set<string>();
  await inBatches(toRead, 10, async (t) => {
    const log = await pve.get<{ t?: string }[]>(`/nodes/${encodeURIComponent(t.node as string)}/tasks/${encodeURIComponent(t.upid)}/log?limit=5`, ticket).catch(() => null);
    // An empty log (not written yet, or rotated) says nothing either way: it stays HA's (round 2 agy L3).
    if (log && log.length > 0 && !log.some((l) => typeof l.t === "string" && l.t.includes(HA_MARK))) byHand.add(t.upid);
  });
  const events = haEvents(tasks, guests, byHand, unreachable.length + cut.length > 0).filter((e) => e.at >= since);
  return { events, unreachable: unreachable.sort(), cut: cut.sort() };
}
