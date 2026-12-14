/**
 * Guests moved off a node, and the job that moves them (ADR 0025). The record lives on the BossMox server beside
 * its settings, so any browser and any person can see what's away and send it home.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Move, MovePlan, Pending } from "./placement.js";
import { writeJsonAtomic } from "./json-file.js";
import { saneRestartMs } from "./reboot.js";

export interface AwayGuest {
  id: number;
  name: string;
  type: "qemu" | "lxc";
  /** The node BossMox moved it to. */
  to: string;
  /** When it left home. A later move away from the same node joins the entry, so the entry's own time is the first. */
  at?: number;
}
export interface Away {
  by: string;
  at: number;
  guests: AwayGuest[];
}
export interface JobGuest {
  id: number;
  name: string;
  target: string;
  state: "waiting" | "moving" | "done" | "failed" | "stayed";
  /** VM or container, so a restart can still record it as away (ADR 0045). */
  type?: "qemu" | "lxc";
  /** Why it stayed where it is, when it did. */
  note?: string;
  /** While moving: how much is copied, from Proxmox's own task log (ADR 0044). A number only. */
  percent?: number;
  /** While moving: memory sent, speed and each disk's copy, numbers read from the same log (ADR 0045, A4). */
  progress?: MoveProgress;
}
/** A move's meter, in bytes: numbers only ever leave Proxmox's log lines (ADR 0044's rule). */
export interface MoveProgress {
  /** Memory sent so far. Proxmox sends changed memory again, so it can pass the VM's size: no fraction is shown. */
  sent?: number;
  /** Bytes a second, as Proxmox last reported. */
  speed?: number;
  /** Each disk being copied, by drive. */
  disks?: { drive: string; done: number; total: number }[];
}
export interface JobView {
  kind: "off" | "home";
  node: string;
  by: string;
  startedAt: number;
  finishedAt: number | null;
  running: boolean;
  guests: JobGuest[];
  /** Why it stopped early, in plain words. */
  error: string | null;
}
/** Only these fields of a guest leave the server, for everyone (review 0.3.3, R11). */
const shownGuest = (g: JobGuest): JobGuest => ({
  id: g.id,
  name: g.name,
  target: g.target,
  state: g.state,
  ...(g.note !== undefined ? { note: g.note } : {}),
  ...(g.percent !== undefined ? { percent: g.percent } : {}),
  ...(g.progress ? { progress: g.progress } : {}),
});
/** A move job as someone who can't see the whole cluster may see it: their own guests only (review S6). */
export function jobFor(job: JobView | null, who: { full: boolean; nodes: Set<string>; guests: Set<number> }): JobView | null {
  if (!job) return job;
  if (who.full) return { ...job, guests: job.guests.map(shownGuest) };
  if (!who.nodes.has(job.node)) return null;
  // A target or a note can name a node or storage this person can't see (review 0.3.3 G M2): the note never goes, the
  // target only when it's one of their nodes.
  const limited = (g: JobGuest): JobGuest => {
    const { note: _note, target, ...rest } = shownGuest(g);
    return { ...rest, target: who.nodes.has(target) ? target : "" };
  };
  return { ...job, by: "Someone else", error: job.error ? "It stopped before finishing." : null, guests: job.guests.filter((g) => who.guests.has(g.id)).map(limited) };
}

/** A node down on purpose (ADR 0045): runs on the other nodes go on without it while the majority holds. */
export interface DownNode {
  by: string;
  at: number;
  why: "shut down" | "maintenance";
  /** Set once the node has been seen in the state this describes (off, or in maintenance): only then can it be dropped (review 0.3.3 N M2). */
  seen?: boolean;
}
/**
 * Guests a node's restart or shutdown left off (ADR 0045, design review F M9 / G 5): the ones that don't start by
 * themselves, kept on disk so Start can be offered once the node is back, whoever signs in next.
 */
export interface LeftOff {
  by: string;
  at: number;
  why: "restart" | "shut down";
  /** `off`: read as not running since it was written, so running again means started (review 0.3.3 fix review F M1). */
  guests: { id: number; name: string; type: "qemu" | "lxc"; off?: boolean }[];
}
export interface MoveRecord {
  /** By home node. */
  away: Record<string, Away>;
  job: JobView | null;
  /** By node. An entry is dropped once its node is online and not in Proxmox's maintenance mode. */
  down?: Record<string, DownNode>;
  /** By node. A guest goes from it once it runs again. */
  leftOff?: Record<string, LeftOff>;
  /** By node: how long its last restart took, asked to online, so the next says what to expect (ADR 0051). */
  restartMs?: Record<string, number>;
}

export const movesPath = (settingsFile: string) => path.join(path.dirname(settingsFile), "moves.json");

/** A job that was running when BossMox stopped can't still be running. */
export function readMoves(file: string): MoveRecord {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<MoveRecord>;
    const away = raw.away && typeof raw.away === "object" ? raw.away : {};
    const job = raw.job ?? null;
    if (job?.running) {
      job.running = false;
      job.finishedAt = Date.now();
      job.error = "BossMox restarted during the moves. Anything already moved is listed as away.";
      for (const g of job.guests) {
        // One caught moving off may still land: it goes in the away record, and Move everything back only brings
        // a guest home if it's where this says, so one that never left is simply dropped then (ADR 0045, F M1).
        // Recorded the way every move is, so one already away from another home keeps that home (review 0.3.3 N L7).
        if (g.state === "moving" && job.kind === "off") recordAway({ away, job: null }, job.node, job.by, { id: g.id, name: g.name, type: g.type ?? "qemu" }, g.target);
        if (g.state === "moving" || g.state === "waiting") g.state = "failed";
      }
    }
    const down = raw.down && typeof raw.down === "object" ? raw.down : {};
    const leftOff = raw.leftOff && typeof raw.leftOff === "object" ? raw.leftOff : {};
    const restartMs = Object.fromEntries(Object.entries(raw.restartMs && typeof raw.restartMs === "object" ? raw.restartMs : {}).filter(([, v]) => saneRestartMs(v)));
    return { away, job, down, leftOff, restartMs };
  } catch {
    return { away: {}, job: null };
  }
}

/** Written to a temporary file first, so a power cut can't leave half a file. */
export function writeMoves(file: string, record: MoveRecord) {
  writeJsonAtomic(file, record);
}

export interface TaskEnd {
  finished: boolean;
  ok: boolean;
  error: string;
}
/** Everything the job needs from Proxmox, passed in so the job is tested without one. */
export interface MoveDeps {
  /**
   * A fresh plan for these guests of `from`. With `only`, that node is the one target allowed. `pending` is memory
   * already promised to nodes by moves in the same batch, counted as used.
   */
  plan(from: string, ids: number[], only?: string, pending?: Pending): Promise<MovePlan>;
  /** Starts one move and returns the Proxmox task. */
  migrate(move: Move, from: string): Promise<string>;
  task(node: string, upid: string): Promise<TaskEnd>;
  /**
   * Lines of a move BossMox started, or of the real move behind an HA request once it passed `realHaMove` (R14), from
   * `start`, a few at a time (ADR 0044, 0045). Never any other task.
   */
  progress?(node: string, upid: string, start: number): Promise<string[]>;
  /**
   * Proxmox's tasks of `type` for guest `id` on `node` that started at or after `since` (seconds), newest first: the
   * candidates for the real move behind an HA request (ADR 0045). null when this account can't read them.
   */
  haTasks?(node: string, id: number, type: string, since: number): Promise<HaTask[] | null>;
  /** HA's state for a guest (`vm:101`) and the node it's on, or null when this account can't read it. */
  haState?(sid: string): Promise<{ state: string; node: string } | null>;
  /** Where every guest is right now. */
  where(): Promise<Map<number, string>>;
  /** Why to stop before the next move (signed out, or someone pressed Stop), or null to carry on. */
  stopped(): string | null;
  wait(ms: number): Promise<void>;
  save(record: MoveRecord): void;
}

/** How many moves run at once (ADR 0027). */
export const BATCH = 3;
/** After Proxmox says a move finished, how long to wait for the guest to show up there (HA moves report early). */
const ARRIVE_MS = 10 * 60 * 1000;
const BLIP_MS = 2 * 60 * 1000;

/** Runs one move to the end: the task, then the guest seen on the target. Throws with a plain reason. */
const UNITS: Record<string, number> = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 };
/**
 * How far a move is, from the newest progress line of Proxmox's migration log (formats read in Proxmox's own code,
 * 2026-11-19): "transferred X of Y VM-state, S/s" for memory, "drive-scsi0: transferred X of Y (N%) in T" for a disk.
 * The percent Proxmox gives wins; otherwise X of Y. Only the number leaves this function.
 */
export function movePercent(lines: string[]): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /transferred (\d+(?:\.\d+)?) (B|KiB|MiB|GiB|TiB) of (\d+(?:\.\d+)?) (B|KiB|MiB|GiB|TiB)(?: VM-state| \((\d{1,3}(?:\.\d+)?)%\))?/.exec(lines[i] ?? "");
    if (!m) continue;
    const pct = m[5] !== undefined ? Number(m[5]) : ((Number(m[1]) * (UNITS[m[2] as string] ?? 1)) / (Number(m[3]) * (UNITS[m[4] as string] ?? 1) || 1)) * 100;
    if (Number.isFinite(pct)) return Math.max(0, Math.min(100, Math.round(pct)));
  }
  return null;
}

/** The parts of a Proxmox task id, `UPID:node:pid:pstart:starttime:type:id:user:`, or null if it isn't one. */
export function upidParts(upid: string): { node: string; start: number; type: string; id: string; user: string } | null {
  const p = upid.split(":");
  if (p[0] !== "UPID" || p.length < 8) return null;
  const start = Number.parseInt(p[4] ?? "", 16);
  if (!Number.isFinite(start)) return null;
  return { node: p[1] ?? "", start, type: p[5] ?? "", id: p[6] ?? "", user: p[7] ?? "" };
}

export interface HaTask {
  upid: string;
  type: string;
  id: string;
  user: string;
  starttime: number;
}

/** The task type of a guest's real move: what Proxmox's HA agent starts after an `hamigrate` (lab 2026-12-03). */
export const realMoveType = (move: Pick<Move, "type">) => (move.type === "lxc" ? "vzmigrate" : "qmigrate");

/**
 * Whether a task is the real move behind BossMox's HA request (rule R14): the exact type for the guest, its id, started
 * by root@pam (Proxmox's HA agent) no earlier than the request, its first log line the HA agent's, and the line naming
 * the target saying this guest and this target. "not yet" while the log hasn't got that far.
 */
export function realHaMove(task: HaTask, log: string[], move: Move, since: number): "yes" | "no" | "not yet" {
  if (task.type !== realMoveType(move) || task.id !== String(move.id) || task.user !== "root@pam" || task.starttime < since) return "no";
  if (!log.length) return "not yet";
  if ((log[0] ?? "").trim() !== "task started by HA resource agent") return "no";
  for (const line of log) {
    const m = /starting migration of (VM|CT) (\d+) to node '([^']+)'/.exec(line);
    if (m) return m[1] === (move.type === "lxc" ? "CT" : "VM") && m[2] === String(move.id) && m[3] === move.target ? "yes" : "no";
  }
  return "not yet";
}

/**
 * Why a move failed, in plain words. Only lines Proxmox's migration prints for a known reason are used; anything else
 * gives Proxmox's short exit text, as before (ADR 0044's rule that log lines aren't shown).
 */
export function moveFailure(name: string, from: string, lines: string[], exit: string): string {
  for (const line of lines) {
    const cd = /can't migrate local disk '([^']+)': local cdrom image/.exec(line);
    if (cd) return `${name} still has a disc (${cd[1]}) from ${from}'s own storage in its drive, so Proxmox won't move it. Eject the disc, or choose Shut down for ${name}.`;
    const disk = /can't migrate local disk '([^']+)'/.exec(line);
    if (disk) return `${name} has a disk on ${from}'s own storage (${disk[1]}) that Proxmox can't move with it.`;
  }
  return `Proxmox couldn't move ${name}: ${exit}`;
}

export const HA_MOVING = new Set(["migrate", "relocate", "request_start_balance"]);
/** How many times, 2 s apart, to wait for HA to settle after the guest landed: about a minute. */
const SETTLE_READS = 30;

/**
 * After an HA guest landed: waits until HA itself counts the move finished (lab 2026-12-04, 0.3.3 re-proof). HA keeps the
 * guest "migrate" for ~20 s after it lands, and a move request for it in that time is dropped without a word, so the
 * next move of the same guest (Move everything back, then a single Move) silently didn't happen. Unreadable, or still
 * not settled after about a minute, carries on: the guest is on its target either way.
 */
async function haSettled(deps: MoveDeps, move: Move, read: <T>(get: () => Promise<T>) => Promise<T | undefined>): Promise<void> {
  const haState = deps.haState;
  if (!haState) return;
  const sid = `${move.type === "lxc" ? "ct" : "vm"}:${move.id}`;
  for (let i = 0; i < SETTLE_READS; i++) {
    const ha = await read(() => haState(sid));
    // undefined is a blip, waited out like any read; null is an account that can't read HA's status at all.
    if (ha === null || (ha && !HA_MOVING.has(ha.state))) return;
    await deps.wait(2000);
  }
}

/**
 * After an HA request: finds the real move Proxmox's HA agent starts (R14) and returns its task id. "arrived" when the
 * guest got there before it was found, null when this account can't see HA's tasks (then only arrival is waited for).
 * Fails as soon as HA has visibly given up: the guest settled back on `from` after moving, or never started moving.
 */
async function followHa(deps: MoveDeps, move: Move, from: string, since: number, read: <T>(get: () => Promise<T>) => Promise<T | undefined>, queued?: string): Promise<string | "arrived" | null> {
  const haTasks = deps.haTasks;
  const progress = deps.progress;
  if (!haTasks || !progress) return null;
  const sid = `${move.type === "lxc" ? "ct" : "vm"}:${move.id}`;
  const ruledOut = new Set<string>();
  const began = Date.now();
  let sawMoving = false;
  for (;;) {
    await deps.wait(2000);
    // HA's own task refused at once (a bad target, a guest HA can't move): that's the answer, no need to wait (G L1).
    if (queued) {
      const own = await read(() => deps.task(from, queued));
      if (own?.finished && !own.ok) throw new Error(`Proxmox's HA refused to move ${move.name}: ${own.error || "its task failed"}.`);
    }
    const tasks = await read(() => haTasks(from, move.id, realMoveType(move), since));
    if (tasks === null) return null;
    for (const t of tasks ?? []) {
      if (ruledOut.has(t.upid)) continue;
      const log = await read(() => progress(from, t.upid, 0));
      const verdict = realHaMove(t, log ?? [], move, since);
      if (verdict === "yes") return t.upid;
      if (verdict === "no") ruledOut.add(t.upid);
    }
    if ((await read(() => deps.where()))?.get(move.id) === move.target) return "arrived";
    const ha = deps.haState ? await read(() => (deps.haState as NonNullable<MoveDeps["haState"]>)(sid)) : undefined;
    if (ha) {
      if (HA_MOVING.has(ha.state)) sawMoving = true;
      // Lab 2026-12-03: HA shows "migrate" 3-15 s after the request. Settled back on the source after that, or never
      // moving after a minute, means HA isn't moving it now.
      else if ((ha.state === "started" || ha.state === "stopped") && ha.node === from && (sawMoving || Date.now() - began > 60_000))
        throw new Error(`Proxmox's HA didn't move ${move.name}: it's ${ha.state} on ${from} again. Proxmox may still move it later; its task list for ${from} says why.`);
      else if (ha.state === "error" || ha.state === "fence") throw new Error(`Proxmox's HA reports ${move.name} as "${ha.state}", so BossMox stopped. Check HA in Proxmox.`);
    }
    if (Date.now() - began > ARRIVE_MS) throw new Error(`Proxmox's HA was asked to move ${move.name} to ${move.target}, but it hasn't in 10 minutes. Proxmox may still move it.`);
  }
}

const SIZE = String.raw`(\d+(?:\.\d+)?) (B|KiB|MiB|GiB|TiB)`;
const MEMORY_LINE = new RegExp(`transferred ${SIZE} of ${SIZE} VM-state, ${SIZE}/s`);
const DRIVE_LINE = new RegExp(String.raw`drive-([a-z]+\d+): transferred ${SIZE} of ${SIZE}`);
const bytes = (n: string | undefined, unit: string | undefined) => Math.round(Number(n) * (UNITS[unit ?? "B"] ?? 1));

/**
 * The meter for a move from the new lines of its log, carried on from what was read before (ADR 0045, A4). Formats as
 * Proxmox prints them: "transferred X of Y VM-state, S/s" for memory, "drive-scsi0: transferred X of Y (N%)" per disk.
 */
export function moveProgress(lines: string[], before: MoveProgress = {}): MoveProgress {
  const out: MoveProgress = { ...before };
  const disks = new Map((before.disks ?? []).map((d) => [d.drive, d]));
  for (const line of lines) {
    const mem = MEMORY_LINE.exec(line);
    if (mem) {
      out.sent = bytes(mem[1], mem[2]);
      out.speed = bytes(mem[5], mem[6]);
      continue;
    }
    const disk = DRIVE_LINE.exec(line);
    if (disk) disks.set(disk[1] as string, { drive: disk[1] as string, done: bytes(disk[2], disk[3]), total: bytes(disk[4], disk[5]) });
  }
  if (disks.size) out.disks = [...disks.values()];
  return out;
}

/**
 * `landed` is called once, the moment the guest is on its target, before an HA move waits for HA to settle: the record
 * and the page show it moved then (A5), and a BossMox restart during the settle can't lose it (fix review 0.3.3, F M).
 */
export async function moveOne(deps: MoveDeps, move: Move, from: string, seen?: (percent: number | null, progress: MoveProgress) => void, landed?: () => void): Promise<void> {
  let meter: MoveProgress = {};
  let upid = await deps.migrate(move, from);
  let logAt = 0;
  // Watching is a read: a blip in reaching Proxmox is waited out for a while, since the move carries on regardless.
  let failingSince = 0;
  const read = async <T>(get: () => Promise<T>): Promise<T | undefined> => {
    try {
      const value = await get();
      failingSince = 0;
      return value;
    } catch (err) {
      failingSince ||= Date.now();
      if (Date.now() - failingSince > BLIP_MS) throw err;
      return undefined;
    }
  };
  const asked = upidParts(upid);
  if (asked?.type === "hamigrate") {
    // Proxmox answers a move of an HA guest with a task that only queues it and ends at once (ADR 0045).
    const real = await followHa(deps, move, from, asked.start, read, upid);
    if (real === "arrived") {
      landed?.();
      return haSettled(deps, move, read);
    }
    if (real === null) {
      await arrive(deps, move, read);
      landed?.();
      return haSettled(deps, move, read);
    }
    upid = real;
  }
  for (let polls = 0; ; polls++) {
    await deps.wait(2000);
    const end = await read(() => deps.task(from, upid));
    if (!end?.finished) {
      // Every third check, about 6 s: the design's "no faster than every 5 s" for reading a task's log.
      if (deps.progress && seen && polls % 3 === 2) {
        const lines = await deps.progress(from, upid, logAt).catch((): string[] => []);
        logAt += lines.length;
        meter = moveProgress(lines, meter);
        seen(movePercent(lines), meter);
      }
      continue;
    }
    if (!end.ok) {
      // The reason is near the end of the log: read on from where progress got to, a few pages at most.
      const lines: string[] = [];
      if (deps.progress) {
        for (let at = Math.max(0, logAt - 10), page = 0; page < 6; page++) {
          const more = await deps.progress(from, upid, at).catch((): string[] => []);
          lines.push(...more);
          at += more.length;
          if (more.length < 50) break;
        }
      }
      throw new Error(moveFailure(move.name, from, lines, end.error));
    }
    break;
  }
  await arrive(deps, move, read);
  landed?.();
  if (asked?.type === "hamigrate") await haSettled(deps, move, read);
}

/** After Proxmox says a move finished: the guest seen on its target. */
async function arrive(deps: MoveDeps, move: Move, read: <T>(get: () => Promise<T>) => Promise<T | undefined>): Promise<void> {
  for (const until = Date.now() + ARRIVE_MS; ; await deps.wait(3000)) {
    if ((await read(() => deps.where()))?.get(move.id) === move.target) return;
    if (Date.now() > until) throw new Error(`Proxmox finished moving ${move.name}, but it hasn't shown up on ${move.target}.`);
  }
}

/** A callback that runs only the first time it's called. */
function once(fn: () => void): () => void {
  let ran = false;
  return () => {
    if (ran) return;
    ran = true;
    fn();
  };
}

const plainError = (err: unknown) => (err instanceof Error && err.message ? err.message : "BossMox lost contact with Proxmox.");

/**
 * Moves the given guests off `node`, a batch at a time. Each move is planned again with fresh numbers first, so a node
 * that filled up meanwhile isn't used. Every finished move is written to the record at once.
 */
/** Writes a moving guest's percent and meter to the job, saving when either changed (ADR 0045, A4). */
function percentOf(deps: MoveDeps, record: MoveRecord, job: JobView, id: number) {
  return (p: number | null, progress: MoveProgress) => {
    const g = job.guests.find((x) => x.id === id);
    if (g?.state !== "moving") return;
    const changed = (p !== null && p !== g.percent) || JSON.stringify(progress) !== JSON.stringify(g.progress ?? {});
    if (!changed) return;
    if (p !== null) g.percent = p;
    if (Object.keys(progress).length) g.progress = progress;
    deps.save(record);
  };
}

/** A guest's move ended: the meter goes, the meter's job is done. */
const settled = (g: JobGuest) => {
  delete g.percent;
  delete g.progress;
};

export async function runMoveOff(record: MoveRecord, deps: MoveDeps, node: string, by: string, first: Move[], batch = BATCH, last?: number, arrived?: (id: number, on: string) => void): Promise<void> {
  const job: JobView = {
    kind: "off",
    node,
    by,
    startedAt: Date.now(),
    finishedAt: null,
    running: true,
    error: null,
    guests: first.map((m) => ({ id: m.id, name: m.name, type: m.type, target: m.target, state: "waiting" })),
  };
  record.job = job;
  deps.save(record);
  try {
    for (;;) {
      const left = job.guests.filter((x) => x.state === "waiting");
      if (!left.length) break;
      const stop = deps.stopped();
      if (stop) throw new Error(`BossMox stopped before the next move: ${stop}`);
      // One plan for everything still to go, so the batch's room is counted together.
      const fresh = await deps.plan(
        node,
        left.map((x) => x.id),
      );
      if (fresh.problems.length) throw new Error(`The room changed while moving: ${fresh.problems.join(" ")}`);
      const gone = left.find((x) => !fresh.moves.some((m) => m.id === x.id));
      if (gone) throw new Error(`${gone.name} is no longer on ${node}, so BossMox stopped to let you check.`);
      // BossMox's own guest, when it's one of them, goes once everything else has (Empty this node, review 0.3.2).
      const ready = last !== undefined && fresh.moves.some((m) => m.id !== last) ? fresh.moves.filter((m) => m.id !== last) : fresh.moves;
      const take = ready.slice(0, batch);
      for (const m of take) {
        const g = job.guests.find((x) => x.id === m.id) as JobGuest;
        g.target = m.target;
        g.state = "moving";
      }
      deps.save(record);
      // Each guest is done the moment it lands, not when its batch ends (ADR 0045, A5).
      const landed = (m: Move, to: string, note?: string) => {
        const g = job.guests.find((x) => x.id === m.id) as JobGuest;
        g.state = "done";
        g.target = to;
        if (note) g.note = note;
        settled(g);
        recordAway(record, node, by, { id: g.id, name: g.name, type: m.type }, to);
        deps.save(record);
        arrived?.(g.id, to);
      };
      const results = await Promise.allSettled(
        take.map((m) => {
          const done = once(() => landed(m, m.target));
          return moveOne(deps, m, node, percentOf(deps, record, job, m.id), done).then(done);
        }),
      );
      // A move that errored may still have happened: BossMox lost sight of it, Proxmox carried on. Where each one
      // is now decides, not the error (#50). If even that can't be read, it stays a failure.
      const now = results.some((r) => r.status === "rejected") ? await deps.where().catch(() => null) : null;
      let failure: unknown = null;
      take.forEach((m, i) => {
        const r = results[i] as PromiseSettledResult<void>;
        if (r.status === "fulfilled") return;
        const g = job.guests.find((x) => x.id === m.id) as JobGuest;
        const at = now?.get(g.id);
        if (!at || at === node) {
          g.state = "failed";
          settled(g);
          failure ??= r.reason;
          return;
        }
        landed(m, at, `BossMox lost sight of the move, but it finished on ${at}.`);
      });
      deps.save(record);
      if (failure) throw failure;
    }
  } catch (err) {
    job.error = plainError(err);
  }
  job.running = false;
  job.finishedAt = Date.now();
  deps.save(record);
}

/**
 * Writes down where a guest moved off `node` went. A guest already away from another node keeps that node as its
 * home, and only where it is now changes. One that has just arrived back on its own home isn't away any more.
 * An older entry counts only while the guest is still where BossMox left it: one moved by hand since lives on `node`
 * now, so `node` is its home (0.3.7: the lab's "not home yet: db" came from a stale entry overriding where db lived).
 */
export function recordAway(record: MoveRecord, node: string, by: string, g: { id: number; name: string; type: "qemu" | "lxc" }, to: string) {
  for (const [other, a] of Object.entries(record.away)) {
    if (!a.guests.some((x) => x.id === g.id && x.to !== node)) continue;
    a.guests = a.guests.filter((x) => x.id !== g.id);
    if (!a.guests.length) delete record.away[other];
  }
  const home = Object.entries(record.away).find(([, a]) => a.guests.some((x) => x.id === g.id));
  if (home) {
    const [homeNode, entry] = home;
    if (homeNode === to) {
      entry.guests = entry.guests.filter((x) => x.id !== g.id);
      if (!entry.guests.length) delete record.away[homeNode];
    } else (entry.guests.find((x) => x.id === g.id) as AwayGuest).to = to;
    return;
  }
  // biome-ignore lint/suspicious/noAssignInExpressions: creates the node's entry on first use and returns it.
  const away = (record.away[node] ??= { by, at: Date.now(), guests: [] });
  away.guests.push({ id: g.id, name: g.name, type: g.type, to, at: Date.now() });
}

/**
 * When the guests still away from a node left it: the newest of their own times (0.3.5 B). Maverick 2026-12-10 showed
 * "away since Dec 3" for guests moved that day, because a second move away joined the first entry and kept its time.
 */
export const awaySince = (a: Away, still: AwayGuest[]) => Math.max(0, ...still.map((g) => g.at ?? a.at));

/** The guests still where BossMox left them. Anything moved elsewhere since is someone else's choice. */
export function stillAway(record: MoveRecord, node: string, where: Map<number, string>): AwayGuest[] {
  return (record.away[node]?.guests ?? []).filter((g) => where.get(g.id) === g.to);
}

/** How long a guest turned away only because its home was too busy waits before it's tried again. */
export const BUSY_RETRY_MS = 15_000;
/** A refusal only because the node's processor is too busy. That passes by itself; memory and storage don't. */
export const onlyBusy = (plan: MovePlan) => (plan.unplaced ?? []).length > 0 && (plan.unplaced ?? []).every((u) => u.busyOnly === true);

/**
 * Sends a node's guests home, up to `batch` at a time. Each is checked for room with the rest of its batch already
 * counted on the node. One that doesn't fit stays where it is, still recorded as away. With `patienceMs`, one turned
 * away only because the node is busy (a node just back from a restart, busier with each guest that returns) is
 * tried again every 15 seconds until that time runs out.
 */
/** `last` is BossMox's own guest, when it's one of them: it comes home once everything else has (ADR 0045, A7). */
export async function runMoveHome(record: MoveRecord, deps: MoveDeps, node: string, by: string, batch = BATCH, patienceMs = 0, last?: number): Promise<void> {
  // The job is on the record before anything waits, so whoever started it can follow it at once.
  const job: JobView = {
    kind: "home",
    node,
    by,
    startedAt: Date.now(),
    finishedAt: null,
    running: true,
    error: null,
    guests: (record.away[node]?.guests ?? []).map((g) => ({ id: g.id, name: g.name, target: node, state: "waiting" })),
  };
  record.job = job;
  deps.save(record);
  const away = record.away[node];
  try {
    const back = stillAway(record, node, await deps.where());
    // Guests that aren't where BossMox left them are dropped: whoever moved them decided where they live now.
    job.guests = job.guests.filter((g) => back.some((b) => b.id === g.id));
    if (away) away.guests = back;
    deps.save(record);
    const queue = [...back];
    const later: AwayGuest[] = [];
    let retries = Math.floor(patienceMs / BUSY_RETRY_MS);
    while (queue.length || (later.length && retries > 0)) {
      if (!queue.length) {
        // Everything that could come home has. Give the node a moment, then try the busy ones again.
        retries -= 1;
        await deps.wait(BUSY_RETRY_MS);
        queue.push(...later.splice(0));
        for (const g of queue) (job.guests.find((x) => x.id === g.id) as JobGuest).state = "waiting";
        deps.save(record);
      }
      const stop = deps.stopped();
      if (stop) throw new Error(`BossMox stopped before the next move: ${stop}`);
      const take: { g: AwayGuest; move: Move }[] = [];
      const pending: Pending = {};
      while (queue.length && take.length < batch) {
        // BossMox's own guest waits while anything else is still to go in this round.
        if (queue[0]?.id === last && (queue.length > 1 || take.length > 0)) {
          if (queue.length === 1) break;
          queue.push(queue.shift() as AwayGuest);
          continue;
        }
        const g = queue.shift() as AwayGuest;
        const jg = job.guests.find((x) => x.id === g.id) as JobGuest;
        const fresh = await deps.plan(g.to, [g.id], node, pending);
        const move = fresh.moves[0];
        // No room at home isn't a failure: it stays where it is, still recorded as away, and the rest carry on.
        if (fresh.problems.length || !move) {
          if (retries > 0 && onlyBusy(fresh)) later.push(g);
          jg.state = "stayed";
          jg.note = fresh.problems[0] ?? `${g.name} is no longer on ${g.to}.`;
          continue;
        }
        // Memory and processor both: a batch coming home to a just-restarted node mustn't overload it (#59).
        const was = pending[node] ?? { mem: 0, cpu: 0 };
        pending[node] = { mem: was.mem + (move.mem ?? 0), cpu: was.cpu + (move.cpu ?? 0) };
        jg.state = "moving";
        take.push({ g, move });
      }
      deps.save(record);
      if (!take.length) continue;
      // Each guest is home the moment it lands, not when its batch ends (ADR 0045, A5).
      const results = await Promise.allSettled(
        take.map(({ g, move }) => {
          const done = once(() => {
            const jg = job.guests.find((x) => x.id === g.id) as JobGuest;
            jg.state = "done";
            settled(jg);
            if (away) away.guests = away.guests.filter((a) => a.id !== g.id);
            deps.save(record);
          });
          return moveOne(deps, move, g.to, percentOf(deps, record, job, g.id), done).then(done);
        }),
      );
      let failure: unknown = null;
      take.forEach(({ g }, i) => {
        if ((results[i] as PromiseSettledResult<void>).status === "fulfilled") return;
        const jg = job.guests.find((x) => x.id === g.id) as JobGuest;
        jg.state = "failed";
        settled(jg);
        failure ??= (results[i] as PromiseRejectedResult).reason;
      });
      deps.save(record);
      if (failure) throw failure;
    }
  } catch (err) {
    job.error = plainError(err);
  }
  if (away && away.guests.length === 0) delete record.away[node];
  job.running = false;
  job.finishedAt = Date.now();
  deps.save(record);
}
