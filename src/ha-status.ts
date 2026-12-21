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
  groups: HaGroup[] | null;
  /** What HA does with its guests when a node shuts down: conditional (Proxmox's default), freeze, failover, migrate. */
  policy: string;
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

export function buildStatus(current: Raw[], vms: RawResource[], rawRules: Raw[] | null, rawGroups: Raw[] | null, options: Raw): HaStatus {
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
      running: r?.status === "running",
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
    groups,
    policy: props(options.ha).shutdown_policy ?? "conditional",
  };
}

export async function readStatus(pve: PveClient, ticket: string): Promise<HaStatus> {
  const [current, vms, options] = await Promise.all([
    pve.get<Raw[]>("/cluster/ha/status/current", ticket),
    pve.get<RawResource[]>("/cluster/resources?type=vm", ticket),
    pve.get<Raw>("/cluster/options", ticket).catch(() => ({})),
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
 * restarted: started again with nobody asking, after it was running (gone off on its own, as a shutdown from inside does);
 * started: started with nobody asking, after it was stopped through HA (its HA setting changed back to on, lab 2026-12-21).
 */
export type HaEventKind = "restarted" | "started" | "recovered" | "start-failed" | "moved" | "stopped" | "asked-start" | "asked-stop" | "asked-move";

export interface HaEvent {
  at: number;
  id: number;
  name: string;
  node: string;
  kind: HaEventKind;
  /** Who asked, for the asked kinds. */
  who: string;
  /** For recovered and moved: the node it was on before. */
  from: string;
  upid: string;
  /** The task's result when it didn't finish OK. */
  problem: string;
}

const REQUEST: Record<string, HaEventKind> = { hastart: "asked-start", hastop: "asked-stop", hamigrate: "asked-move", harelocate: "asked-move" };
const START = new Set(["qmstart", "vzstart"]);
const MOVE = new Set(["qmigrate", "vzmigrate"]);
const STOP = new Set(["qmshutdown", "qmstop", "vzshutdown", "vzstop"]);
/** A request and the work HA does for it are seconds apart on the lab (hastart 13 s before qmstart); two minutes is room for a busy cluster. */
export const ASKED_WINDOW = 120;
/** HA's local service runs its work as root@pam. */
const HA_USER = "root@pam";
/** A move's own shutdown starts at most this long before it, and its start on the new node at most this long after it ends. */
const MOVE_LEAD = 30;
const MOVE_TAIL = 90;

/**
 * The shutdown and start that are one HA move: a container (or a VM moved while off) is shut down on its node, moved,
 * and started on the new one, three tasks by root@pam; a VM moved live has a start on the new node too. An HA move
 * asked through Proxmox's API leaves no request task (lab, Proxmox VE 9.3.1, 2026-12-21), so without this the start read
 * as "HA started it again". Gives each move's new node, and the tasks that belong to a move.
 */
function movePieces(mine: RawTask[]): { part: Set<string>; target: Map<string, string> } {
  const part = new Set<string>();
  const target = new Map<string, string>();
  for (const m of mine) {
    if (!MOVE.has(m.type ?? "") || m.user !== HA_USER) continue;
    const at = m.starttime ?? 0;
    const end = (m.endtime ?? at + 600) + MOVE_TAIL;
    const same = (t: RawTask) => t.id === m.id && t.user === HA_USER && !part.has(t.upid);
    const stop = mine.find((t) => same(t) && STOP.has(t.type ?? "") && t.node === m.node && (t.starttime ?? 0) <= at && at - (t.starttime ?? 0) <= MOVE_LEAD);
    if (stop) part.add(stop.upid);
    const start = mine.find((t) => same(t) && START.has(t.type ?? "") && t.node !== m.node && (t.starttime ?? 0) >= at && (t.starttime ?? 0) <= end);
    if (start) {
      part.add(start.upid);
      if (start.node) target.set(m.upid, start.node);
    }
  }
  return { part, target };
}

/**
 * The tasks of HA guests, read as what HA did and what people asked it to. A start, move or stop HA's local service ran
 * with no request for that guest in the window before it is HA acting on its own; a start of a guest that last started
 * on another node is HA bringing it back after that node stopped answering.
 */
export function haEvents(tasks: RawTask[], guests: Map<number, string>): HaEvent[] {
  const seen = new Set<string>();
  const mine = tasks
    .filter((t) => {
      if (!t.upid || seen.has(t.upid)) return false;
      seen.add(t.upid);
      return guests.has(Number(t.id)) && Boolean(t.type) && Boolean(t.starttime);
    })
    .sort((a, b) => (a.starttime ?? 0) - (b.starttime ?? 0));
  const { part, target } = movePieces(mine);
  const lastAsk = new Map<number, Map<string, number>>();
  const lastStartNode = new Map<number, string>();
  /** What HA last did to it: a stop through HA means a later unasked start is its setting turned back on, not a restart. */
  const lastWas = new Map<number, "start" | "stop">();
  const out: HaEvent[] = [];
  for (const t of mine) {
    const id = Number(t.id);
    const at = t.starttime ?? 0;
    const type = t.type ?? "";
    const node = t.node ?? "";
    const base = { at, id, name: guests.get(id) ?? String(id), node, who: "", from: "", upid: t.upid, problem: t.endtime && t.status && t.status !== "OK" ? t.status : "" };
    const ask = REQUEST[type];
    if (ask) {
      const m = lastAsk.get(id) ?? new Map<string, number>();
      m.set(ask, at);
      lastAsk.set(id, m);
      // A move asked for means the guest's node is about to change: the next start's node says nothing about a failure.
      if (ask === "asked-move") lastStartNode.delete(id);
      if (ask === "asked-stop") lastWas.set(id, "stop");
      out.push({ ...base, kind: ask, who: t.user ?? "" });
      continue;
    }
    if (t.user !== HA_USER) continue;
    if (part.has(t.upid)) {
      // Its move's shutdown or start: the start says where it now runs, and it stays as it was (running or off).
      if (START.has(type) && !base.problem) lastStartNode.set(id, node);
      continue;
    }
    const asked = (kind: HaEventKind) => {
      const when = lastAsk.get(id)?.get(kind);
      return when !== undefined && at - when <= ASKED_WINDOW && at >= when;
    };
    if (START.has(type)) {
      const before = lastStartNode.get(id);
      const was = lastWas.get(id);
      lastStartNode.set(id, node);
      if (!base.problem) lastWas.set(id, "start");
      if (asked("asked-start") || asked("asked-move")) continue;
      if (base.problem) out.push({ ...base, kind: "start-failed" });
      else if (before && before !== node) out.push({ ...base, kind: "recovered", from: before });
      else out.push({ ...base, kind: was === "stop" ? "started" : "restarted" });
    } else if (MOVE.has(type)) {
      const to = target.get(t.upid);
      if (to) lastStartNode.set(id, to);
      else lastStartNode.delete(id);
      if (!asked("asked-move")) out.push({ ...base, kind: "moved", node: to ?? "", from: node });
    } else if (STOP.has(type)) {
      if (!base.problem) lastWas.set(id, "stop");
      if (!asked("asked-stop")) out.push({ ...base, kind: "stopped" });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Every online node's tasks since `since` (seconds), for the HA guests; nodes that couldn't be read are named. */
export async function readHistory(pve: PveClient, ticket: string, since: number, onlyId?: number): Promise<{ events: HaEvent[]; unreachable: string[] }> {
  const [nodes, status] = await Promise.all([pve.get<RawResource[]>("/cluster/resources?type=node", ticket), readStatus(pve, ticket)]);
  const guests = new Map(status.guests.filter((g) => onlyId === undefined || g.id === onlyId).map((g) => [g.id, g.name]));
  const unreachable: string[] = [];
  const lists = await Promise.all(
    nodes.map(async (n) => {
      if (n.status !== "online" || !n.node) {
        if (n.node) unreachable.push(n.node);
        return [] as RawTask[];
      }
      const q = new URLSearchParams({ limit: "1000", since: String(Math.floor(since)), source: "all" });
      if (onlyId !== undefined) q.set("vmid", String(onlyId));
      return pve.get<RawTask[]>(`/nodes/${encodeURIComponent(n.node)}/tasks?${q}`, ticket).catch(() => {
        unreachable.push(n.node as string);
        return [] as RawTask[];
      });
    }),
  );
  // A node's own list leaves out the node name on some versions: it comes from the UPID.
  const tasks = lists.flat().map((t) => ({ ...t, node: t.node ?? t.upid.split(":")[1] }));
  return { events: haEvents(tasks, guests), unreachable: unreachable.sort() };
}
