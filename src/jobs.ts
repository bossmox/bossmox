/**
 * Moving guests and update or restart runs (ADR 0025, 0027): planning where guests go, the move job, and the run
 * itself, with the state they share. Moved out of server.ts (review #61) so the deciding parts can be tested
 * against a fake Proxmox. The server only wires it: it passes Proxmox access and settings in through `JobsContext`.
 */
import { networkInterfaces } from "node:os";
import { AuthError, type Session } from "./auth.js";
import { NODE_NAME } from "./checks.js";
import { discForm } from "./create.js";
import { checkNetworks, migrationNetwork, SAFE_BATCH, type NetCheck } from "./cluster-net.js";
import type { Overview, RawConfig, RawResource, RawSnapshot } from "./model.js";
import { moveOne, readMoves, runMoveHome, runMoveOff, upidParts, writeMoves, type DownNode, type LeftOff, type MoveDeps } from "./moves.js";
import { INSTALL_COMMAND, maintenanceCommand, runOnNode, STILL_RUNNING, type ShellConfig } from "./node-shell.js";
import { haHolds, rebootAndWait, SHUTDOWN_WAIT_MS, saneRestartMs, shutdownAndWait } from "./reboot.js";
import { props } from "./recommended.js";
import { releaseMismatch } from "./release-guard.js";
import {
  asEjected,
  discsStillIn,
  gbText,
  guestNeed,
  haNextNodes,
  pendingDiscs,
  planMoves,
  room as roomFor,
  type Move,
  type MovePlan,
  type NodeRoom,
  type Pending,
  type RawHaRule,
  type RawPending,
  type RawPrecondition,
} from "./placement.js";
import { seesAllGuestsFrom, type Preferences } from "./preferences.js";
import { PveError, type PveClient } from "./pve.js";
import { drive, readRun, writeRun, type Choice, type Run, type RunDeps, type RunNode } from "./run.js";
import {
  buildRebootPlan,
  buildRollingPlan,
  failedCheck,
  groupUpdates,
  haQuorumBlock,
  shutdownVoteBlock,
  section,
  tieBreakerVotes,
  type RawRepositories,
  type RawStatus,
  type RawTask,
  type RawTaskStatus,
  type RawUpdate,
  type UpdateList,
  type RollingInput,
  type Section,
} from "./server-detail.js";
import type { TermProxy } from "./terminal.js";
import type { RunUpgrade } from "./upgrade-node.js";
import { HttpError } from "./http-error.js";

/** What the jobs need from the server. Tests pass a fake Proxmox and files in a temporary folder. */
/**
 * The room check's refusal for one node, as one log line (ADR 0045, A6): who asked, Keep free, each guest that didn't fit
 * and why, and each other node's room. Control characters are stripped, as in the audit log, so a name can't forge a line.
 */
export function roomRefusalLine(
  node: string,
  keepFreePct: number,
  by: string,
  refused: { name: string; why: string }[],
  room: { name: string; freeNow: string; freeAfter: string; keeps: string }[],
): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
  const clean = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, "?");
  // Each reason already names its guest; one that doesn't gets the name in front.
  const guests = refused.map((g) => (g.why.includes(g.name) ? g.why : `${g.name}: ${g.why}`).replace(/\.$/, "")).join(" | ");
  const nodes = room.map((r) => `${r.name} has ${r.freeNow} free, ${r.freeAfter} after, keeps ${r.keeps}`).join("; ");
  return clean(`Room check on ${node} (Keep free ${keepFreePct}%, asked by ${by || "unknown"}) refused ${refused.length}: ${guests}. Room: ${nodes || "no other node"}.`);
}

export interface JobsContext {
  pve: Pick<PveClient, "get" | "post" | "put">;
  /** One line to BossMox's log; console by default, which the service writes to /var/log/bossmox.log. */
  log?: (line: string) => void;
  preferences: () => Preferences;
  loadOverview: (ticket: string) => Promise<Overview>;
  audit: (event: string, who: string, address: string, fields?: Record<string, string | number>) => void;
  /** A job ended: the person's cached overview is out of date. */
  jobEnded: (session: Session) => void;
  /** Sign in as root for this run (ADR 0045, R13): the password for a root@pam ticket held by the run alone. */
  rootForRun?: (password: string, address: string, expiresAt: number) => Promise<Session>;
  /** Renews such a ticket when due; marks it ended if Proxmox refuses it. */
  keepFresh?: (s: Session) => Promise<void>;
  shell: () => ShellConfig;
  movesFile: string;
  runsFile: string;
  /** This BossMox's own network cards; the real ones unless a test says otherwise. */
  macs?: () => Set<string>;
  /** For tests: the maintenance command and how long its read-back waits. */
  maintenanceCommand?: (node: string, on: boolean) => Promise<{ exitCode: number; tail: string }>;
  maintenanceReadBackMs?: number;
  /** The cluster upgrade's planning and one-node upgrade (ADR 0042, piece 6). Without it, upgrade runs are refused. */
  upgrade?: Pick<RunUpgrade, "plan" | "run">;
  /** A node being upgraded on its own, outside a run: runs and moves wait for it (it may restart that node). */
  upgrading?: () => string | null;
  /** Add, Remove or Shut down everything going: runs, moves, maintenance and restarts wait for it (R5, review 0.3.4 S M2). */
  changing?: () => string | null;
}

/** The MAC addresses of this BossMox's own network cards: the VM that has one of them is BossMox itself. */
export function ownMacs(): Set<string> {
  return new Set(
    Object.values(networkInterfaces())
      .flat()
      .map((i) => i?.mac?.toLowerCase() ?? "")
      .filter((m) => m && m !== "00:00:00:00:00:00"),
  );
}

/** How long a sign-in must still have left to start a run: long enough for a slow cluster update. */
export const RUN_NEEDS_MS = 4 * 60 * 60 * 1000;
export type RunKind = "update" | "restart" | "upgrade" | "shutdown";

export function createJobs(ctx: JobsContext) {
  const { pve } = ctx;
  const enc = encodeURIComponent;
  /** Guests moved off a node and the job moving them (ADR 0025). One job at a time across the cluster. */
  const moveRecord = readMoves(ctx.movesFile);
  const moveJob: { session: Session | null; stop: string | null; starting: boolean } = { session: null, stop: null, starting: false };
  /**
   * Fresh numbers from Proxmox, and where each guest of `from` would go (ADR 0025). Without `ids` it plans every
   * running guest. With `only`, that node is the one target allowed (sending guests home).
   */
  /**
   * The saved Keep free. A run with its own value passes it explicitly to its own planning only: nothing else that
   * plans while it runs (HA protect, Empty this node, another plan screen) ever sees it (review 0.3.2, Gemini H2).
   */
  const keepNow = () => ctx.preferences().keepFreePct;

  /**
   * Nodes in Proxmox's HA maintenance mode, read live (ADR 0045). Null when it can't be read (no right to, or a failed
   * read): not knowing isn't "none" (R12, review 0.3.3 G H2).
   */
  async function haMaintenance(ticket: string): Promise<Set<string> | null> {
    const r = await pve.get<{ manager_status?: { node_status?: Record<string, string> } }>("/cluster/ha/status/manager_status", ticket).catch(() => null);
    if (!r) return null;
    return new Set(
      Object.entries(r?.manager_status?.node_status ?? {})
        .filter(([, s]) => s === "maintenance")
        .map(([n]) => n),
    );
  }

  /** How long a node took to restart, for the next restart's "usually" (ADR 0051); only a sane measurement is kept. */
  const noteRestart = (node: string, took: number) => {
    if (!saneRestartMs(took)) return;
    moveRecord.restartMs = { ...moveRecord.restartMs, [node]: took };
    saveMoveRecord();
  };
  const saveMoveRecord = () => {
    try {
      writeMoves(ctx.movesFile, moveRecord);
    } catch (err) {
      console.error("Couldn't save the move record:", (err as Error).message);
    }
  };

  /**
   * Nodes down on purpose (ADR 0045): shut down by a BossMox run or put in maintenance. An entry is dropped once its
   * node has been seen off or in maintenance and is then online and out of maintenance again, so the record can't
   * outlive what it describes. One never seen that way is kept while the node is still on its way down, for as long as
   * a shutdown is waited for. Nothing is dropped on a read that failed (review 0.3.3 N M2, G H2).
   */
  async function downOnPurpose(ticket: string): Promise<Map<string, DownNode>> {
    moveRecord.down ??= {};
    const down = moveRecord.down;
    if (!Object.keys(down).length) return new Map();
    const [nodes, maint] = await Promise.all([pve.get<RawResource[]>("/cluster/resources?type=node", ticket).catch(() => null), haMaintenance(ticket)]);
    if (nodes && maint) {
      let changed = false;
      for (const [name, d] of Object.entries(down)) {
        const it = nodes.find((r) => r.node === name);
        // A node this account can't see isn't judged (fix review F L6, G L4).
        if (!it) continue;
        const online = it.status === "online";
        if (!d.seen && (d.why === "maintenance" ? maint.has(name) : !online)) {
          d.seen = true;
          changed = true;
        }
        if (online && !maint.has(name) && (d.seen || Date.now() - d.at > SHUTDOWN_WAIT_MS)) {
          delete down[name];
          changed = true;
        }
      }
      if (changed) saveMoveRecord();
    }
    return new Map(Object.entries(down));
  }

  let lastRootLockoutLog = 0;
  /** A run's root sign-in, made useless: its ticket and token blanked, and marked ended so nothing renews or uses it (R13). */
  const wipeRoot = (s: Session) => Object.assign(s, { ticket: "", csrf: "", ended: true });

  /** Waits until Proxmox shows the guest in that state, read every 3 seconds, or throws once the time is up (R4). */
  async function untilState(ticket: string, node: string, vm: { id: number; name: string; type: "qemu" | "lxc" }, want: "stopped" | "running", limitMs: number, pause = 3000) {
    for (const until = Date.now() + limitMs; ; await new Promise((r) => setTimeout(r, pause))) {
      const now = await pve.get<{ status?: string }>(`/nodes/${enc(node)}/${vm.type}/${vm.id}/status/current`, ticket).catch(() => null);
      if (now?.status === want) return;
      if (Date.now() > until)
        throw new Error(`${vm.name} ${want === "stopped" ? "was asked to shut down but still runs" : "was started but isn't running"} after ${Math.round(limitMs / 60000)} minutes.`);
    }
  }
  /** Until a guest runs on any node: HA decides where when it holds the guest's own node (0.3.5 review). */
  async function runningAnywhere(ticket: string, id: number, limitMs: number): Promise<void> {
    for (const until = Date.now() + limitMs; ; await new Promise((r) => setTimeout(r, 5000))) {
      const all = await pve.get<RawResource[]>("/cluster/resources?type=vm", ticket).catch(() => []);
      if (all.some((r) => Number(r.vmid) === id && r.status === "running")) return;
      if (Date.now() > until) throw new Error("HA hasn't started it on any node yet");
    }
  }

  /** Whether switching this node off now leaves the others a majority, read fresh; a reason when it doesn't or can't be read (R12). */
  async function shutdownStillSafe(ticket: string, node: string): Promise<string | null> {
    const [members, qdevice, nodeList] = await Promise.all([
      pve.get<Record<string, unknown>[]>("/cluster/config/nodes", ticket).catch(() => null),
      pve.get<{ State?: string }>("/cluster/config/qdevice", ticket).catch(() => null),
      pve.get<RawResource[]>("/cluster/resources?type=node", ticket).catch(() => null),
    ]);
    if (!members || !qdevice || !nodeList) return `BossMox couldn't read the cluster's votes right before switching ${node} off, so it didn't. Nothing was switched off.`;
    const memberVotes = members.map((m) => ({ name: String(m.node ?? m.name ?? ""), votes: Number(m.quorum_votes ?? 1) }));
    const online = new Set(nodeList.filter((r) => r.status === "online").map((r) => r.node ?? ""));
    const block = shutdownVoteBlock(node, memberVotes, online, { votes: qdevice.State ? 1 : 0, connected: tieBreakerVotes(qdevice) });
    return block ? `${block} Nothing was switched off.` : null;
  }

  /**
   * The running guests on a node that wouldn't come back by themselves after it restarts: not set to start at boot,
   * not looked after by HA, not BossMox. And whether BossMox's own VM is there (null) or starts at boot. Anything
   * that can't be read refuses (R12, review 0.3.3 N M4).
   */
  async function leftOffBy(ticket: string, node: string): Promise<{ guests: LeftOff["guests"]; selfBoots: boolean | null }> {
    const [vms, ha] = await Promise.all([pve.get<RawResource[]>("/cluster/resources?type=vm", ticket), pve.get<{ sid?: string }[]>("/cluster/ha/resources", ticket).catch(() => null)]);
    if (!ha) throw new HttpError(502, "BossMox couldn't read which guests HA looks after. Try again.");
    const inHa = new Set(ha.map((r) => /^(?:vm|ct):(\d+)$/.exec(r.sid ?? "")?.[1]).filter(Boolean));
    const macs = (ctx.macs ?? ownMacs)();
    const guests: LeftOff["guests"] = [];
    let selfBoots: boolean | null = null;
    for (const r of vms.filter((x) => x.node === node && x.template !== 1 && (x.status === "running" || x.status === "paused"))) {
      const id = Number(r.vmid);
      const type = r.type === "lxc" ? "lxc" : "qemu";
      const name = r.name ?? `VM ${id}`;
      const config = await pve.get<RawConfig>(`/nodes/${enc(node)}/${type}/${id}/config?current=1`, ticket).catch(() => null);
      if (!config) throw new HttpError(502, `BossMox couldn't read ${name}'s settings, so it can't tell whether it starts again by itself. Try again.`);
      if (isSelf(config, macs)) selfBoots = Number(config.onboot) === 1;
      else if (!inHa.has(String(id)) && Number(config.onboot) !== 1) guests.push({ id, name, type });
    }
    return { guests, selfBoots };
  }

  /** The finished one-node update waiting for its restart on this node, or a refusal. */
  function waitingRestart(node: string) {
    const run = currentRun;
    const n = run?.nodes.find((x) => x.name === node);
    if (!run || run.running || !n?.restartLater || n.phase !== "done") throw new HttpError(400, `There's no finished update of ${node} waiting for its restart.`);
    if (n.restartAsked) throw new HttpError(400, `${node}'s restart was already asked for.`);
    return { run, n };
  }

  /** What Restart now's confirm lists (review 0.3.3 N M4): the guests that would stay off, and whether it may go ahead. */
  async function restartNowView(session: Session, node: string) {
    waitingRestart(node);
    const { guests, selfBoots } = await leftOffBy(session.ticket, node);
    return { guests: guests.map((g) => g.name), problem: (await restartRefusal(session.ticket, node, selfBoots)) ?? null };
  }
  /** Whether everything Restart now depends on was read (R12, review 0.3.3 fix review F L1, G M2). */
  const seesAllGuests = async (ticket: string) =>
    seesAllGuestsFrom(
      await pve.get<Record<string, Record<string, number>>>("/access/permissions", ticket).catch((err) => {
        // A sign-in that ran out is that, not a narrow account (fix review round 2, F L3).
        if (err instanceof PveError && err.status === 401) throw err;
        return null;
      }),
    );
  async function restartRefusal(ticket: string, node: string, selfBoots: boolean | null): Promise<string | undefined> {
    if (!(await seesAllGuests(ticket))) return `Your account can't see every guest, so BossMox can't list what would stay off after ${node} restarts. Restart it as root@pam or an administrator.`;
    if (selfBoots === null) return `BossMox couldn't find its own VM on ${node}, so it can't check that it comes back after the restart.`;
    if (!selfBoots) return `BossMox's own VM doesn't start at boot, so it wouldn't come back after ${node} restarts. Turn on Start at boot for it in Proxmox first.`;
    return undefined;
  }

  /**
   * Restart now, after a one-node update (ADR 0045, design review F M9 / G 5, review 0.3.3 N M4): on the server, not
   * just the page. Only for that finished run, never while anything else runs, with BossMox's start-at-boot read
   * again now. The guests that won't start by themselves are written down first, so Start is offered once it's back.
   */
  async function restartNow(session: Session, node: string) {
    const { run, n } = waitingRestart(node);
    notWhileUpgrading();
    const other = busy();
    if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
    runState.starting = true;
    try {
      const { guests, selfBoots } = await leftOffBy(session.ticket, node);
      const refusal = await restartRefusal(session.ticket, node, selfBoots);
      if (refusal) throw new HttpError(400, refusal);
      const before = moveRecord.leftOff?.[node];
      if (guests.length) {
        // Guests still off from before stay on the list (fix review round 2, F).
        const still = (before?.guests ?? []).filter((g) => !guests.some((n) => n.id === g.id));
        moveRecord.leftOff = { ...moveRecord.leftOff, [node]: { by: session.username, at: Date.now(), why: "restart", guests: [...guests, ...still] } };
        saveMoveRecord();
      }
      n.restartAsked = true;
      saveRun(run);
      try {
        await pve.post<null>(`/nodes/${enc(node)}/status`, session, { command: "reboot" });
      } catch (err) {
        // Not asked after all: offered again, and no record of guests left off by a restart that didn't happen.
        n.restartAsked = false;
        saveRun(run);
        if (guests.length) {
          moveRecord.leftOff = { ...moveRecord.leftOff };
          if (before) moveRecord.leftOff[node] = before;
          else delete moveRecord.leftOff[node];
          saveMoveRecord();
        }
        throw err;
      }
    } finally {
      runState.starting = false;
    }
  }

  /** The guests left off, as they are now: one that runs again is dropped from the record (review 0.3.3 G M5). */
  async function leftOffNow(ticket: string): Promise<Record<string, LeftOff>> {
    const left = moveRecord.leftOff ?? {};
    if (!Object.keys(left).length) return {};
    const vms = await pve.get<RawResource[]>("/cluster/resources?type=vm", ticket).catch(() => null);
    if (!vms) return left;
    const running = new Set(vms.filter((r) => r.status === "running" || r.status === "paused").map((r) => Number(r.vmid)));
    const seen = new Set(vms.map((r) => Number(r.vmid)));
    let changed = false;
    for (const [node, entry] of Object.entries(left)) {
      // Only what this account can see is judged; others are kept as they are. A guest written down before the
      // restart still runs until the node stops it: it counts as started only once it was seen off (fix review F M1).
      for (const g of entry.guests)
        if (seen.has(g.id) && !running.has(g.id) && !g.off) {
          g.off = true;
          changed = true;
        }
      const old = Date.now() - entry.at > SHUTDOWN_WAIT_MS;
      const kept = entry.guests.filter((g) => !(seen.has(g.id) && running.has(g.id) && (g.off || old)));
      if (kept.length !== entry.guests.length) changed = true;
      if (kept.length) entry.guests = kept;
      else delete left[node];
    }
    if (changed) saveMoveRecord();
    return left;
  }

  /** Start the guests a restart or shutdown left off on a node, each read back as running (R4). */
  let startingLeftOff: string | null = null;
  async function startLeftOff(session: Session, node: string) {
    notWhileUpgrading();
    const other = busy();
    if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
    const entry = moveRecord.leftOff?.[node];
    if (!entry?.guests.length) throw new HttpError(400, `BossMox has no guests recorded as left off on ${node}.`);
    // Claimed before the first wait, so nothing else starts on the node meanwhile (fix review F L2, G M3).
    startingLeftOff = node;
    try {
      // A guest this account can't see would read as gone and drop off the record (fix review F M2, G M1).
      if (!(await seesAllGuests(session.ticket)))
        throw new HttpError(403, "Your account can't see every guest, so BossMox can't tell which of these are still off. Start them as root@pam or an administrator.");
      const vms = await pve.get<RawResource[]>("/cluster/resources?type=vm", session.ticket);
      const failed: string[] = [];
      const started: number[] = [];
      const notYet: string[] = [];
      const old = Date.now() - entry.at > SHUTDOWN_WAIT_MS;
      const save = () => {
        entry.guests = entry.guests.filter((x) => !started.includes(x.id));
        if (!entry.guests.length) delete moveRecord.leftOff?.[node];
        saveMoveRecord();
      };
      for (const g of [...entry.guests]) {
        const now = vms.find((r) => Number(r.vmid) === g.id);
        // Moved or deleted: nothing to start here.
        if (!now || now.node !== node) {
          started.push(g.id);
          continue;
        }
        // Running: started again only if it was seen off; otherwise the restart hasn't stopped it yet (round 2, F M1).
        if (now.status === "running") {
          if (g.off || old) started.push(g.id);
          else notYet.push(g.name);
          continue;
        }
        try {
          const upid = await pve.post<string>(`/nodes/${enc(node)}/${g.type}/${g.id}/status/start`, session);
          await waitTask(node, upid, session.ticket, 5 * 60 * 1000);
          await untilState(session.ticket, node, g, "running", 5 * 60 * 1000);
          started.push(g.id);
        } catch (err) {
          // A sign-in that ran out is the answer for all of them; a guest this account can't start is that guest's (round 2, F L2).
          if (err instanceof PveError && err.status === 401) throw err;
          failed.push(`${g.name} (${(err as Error).message})`);
        } finally {
          save();
        }
      }
      // Skipped ones leave the record too, even when nothing was started (round 2, F L1).
      save();
      if (failed.length) throw new HttpError(502, `These didn't start: ${failed.join("; ")}.`);
      if (notYet.length)
        throw new HttpError(409, `${notYet.join(", ")} still ${notYet.length === 1 ? "runs" : "run"}: ${node} hasn't restarted yet. Start ${notYet.length === 1 ? "it" : "them"} once it has.`);
    } finally {
      startingLeftOff = null;
    }
  }

  /**
   * A single Move of an HA guest, followed on the server (design review G 1, review 0.3.3 G M3): Proxmox answers it
   * with a task that only queues the move and ends at once, so the page would say finished before anything moved.
   * Given the task Proxmox returned; anything other than HA's queueing task is handed back as it is.
   */
  const singleMoves = new Map<string, { by: string; finished: boolean; result: "running" | "ok" | "failed"; message: string; lines: string[]; at: number }>();
  function followSingleMove(session: Session, from: string, move: { id: number; name: string; type: "qemu" | "lxc"; target: string }, upid: string): string {
    if (upidParts(upid)?.type !== "hamigrate") return upid;
    for (const [k, v] of singleMoves) if (Date.now() - v.at > 60 * 60 * 1000) singleMoves.delete(k);
    const id = `bossmox-move-${Date.now().toString(36)}-${move.id}`;
    const view = {
      by: session.username,
      finished: false,
      result: "running" as "running" | "ok" | "failed",
      message: "",
      lines: [`Proxmox's HA is moving ${move.name} to ${move.target}.`],
      at: Date.now(),
    };
    singleMoves.set(id, view);
    const deps: MoveDeps = { ...moveDeps(session), migrate: async () => upid };
    void moveOne(deps, { ...move }, from, (percent) => {
      if (percent !== null) view.lines = [view.lines[0] as string, `${percent}% copied.`];
    })
      .then(() => {
        Object.assign(view, { finished: true, result: "ok" });
        view.lines.push(`${move.name} is on ${move.target}.`);
      })
      .catch((err: Error) => Object.assign(view, { finished: true, result: "failed", message: err.message }));
    return id;
  }
  /** How a followed single move is going, for the person who asked for it. */
  const singleMove = (session: Session, id: string) => {
    const v = singleMoves.get(id);
    if (!v || v.by !== session.username) return null;
    return { finished: v.finished, result: v.result, message: v.message, lines: v.lines };
  };

  /** A node name that's in this cluster, or a refusal: nothing is recorded or typed for any other (review 0.3.3 N L3). */
  async function clusterNode(ticket: string, node: string): Promise<RawResource[]> {
    if (!NODE_NAME.test(node)) throw new HttpError(400, "That server name isn't valid.");
    const nodes = await pve.get<RawResource[]>("/cluster/resources?type=node", ticket);
    if (!nodes.some((r) => r.node === node)) throw new HttpError(400, `${node} isn't a node in this cluster.`);
    return nodes;
  }

  /** Maintenance being switched on or off right now: part of the lock ring, like a run or a move (review 0.3.3 N L1, G M4). */
  let maintaining: string | null = null;

  /** Turns Proxmox's HA maintenance mode on or off through a root console (no API for it, lab 2026-12-03), then reads it back (R4). */
  async function setMaintenance(session: Session, node: string, on: boolean, ran?: () => void) {
    const nodes = await clusterNode(session.ticket, node);
    // The command works from any node; the node itself may be off when maintenance ends.
    const at = nodes.find((r) => r.node === node && r.status === "online")?.node ?? nodes.find((r) => r.status === "online")?.node;
    if (!at) throw new HttpError(400, "No node is online to run the command on.");
    const r = ctx.maintenanceCommand
      ? await ctx.maintenanceCommand(node, on)
      : await runOnNode(ctx.shell(), at, session.ticket, await pve.post<TermProxy>(`/nodes/${enc(at)}/termproxy`, session), maintenanceCommand(node, on), 2 * 60 * 1000, "The maintenance command");
    // Recorded once the command has run, whatever the read-back finds (R1, review 0.3.3 N L9).
    ctx.audit(on ? "maintenance-command-on" : "maintenance-command-off", session.username, "server", { node, exit: r.exitCode });
    if (r.exitCode !== 0) throw new HttpError(502, `Proxmox's ha-manager refused: ${r.tail.trim().split("\n").pop() ?? `exit code ${r.exitCode}`}`);
    ran?.();
    const limit = ctx.maintenanceReadBackMs ?? 90_000;
    for (const until = Date.now() + limit; ; await new Promise((w) => setTimeout(w, Math.min(3000, limit)))) {
      if ((await haMaintenance(session.ticket))?.has(node) === on) return;
      if (Date.now() > until)
        throw new HttpError(502, `Proxmox took the command, but ${node} ${on ? "isn't listed in maintenance" : "is still listed in maintenance"} after 90 seconds. Check HA's status.`);
    }
  }

  /** Mark a node down for maintenance (ADR 0045). The guests HA doesn't look after have to be off it first. */
  async function startMaintenance(session: Session, node: string) {
    if (session.username !== "root@pam")
      throw new AuthError(403, "Only root@pam can put a node in maintenance: Proxmox only takes it from a root console, and gives other accounts a login prompt there.");
    claimMaintenance(node);
    try {
      await maintenanceOn(session, node);
    } finally {
      maintaining = null;
    }
  }

  /** Claimed before the first wait, so a run, a move or another maintenance can't start alongside (review 0.3.3 N L1). */
  function claimMaintenance(node: string) {
    notWhileUpgrading();
    const other = busy();
    if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
    if (maintaining) throw new HttpError(409, `BossMox is switching maintenance for ${maintaining}. Wait for that to finish.`);
    if (startingLeftOff) throw new HttpError(409, `BossMox is starting guests on ${startingLeftOff}. Wait for that to finish.`);
    maintaining = node;
  }

  async function maintenanceOn(session: Session, node: string) {
    await clusterNode(session.ticket, node);
    const maint = await haMaintenance(session.ticket);
    if (!maint) throw new HttpError(502, "BossMox couldn't read which nodes are in maintenance. Try again.");
    if (maint.has(node)) throw new HttpError(400, `${node} is already in maintenance.`);
    const [vms, ha] = await Promise.all([pve.get<RawResource[]>("/cluster/resources?type=vm", session.ticket), pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket).catch(() => null)]);
    if (!ha) throw new HttpError(400, "BossMox couldn't read which guests HA looks after. Try again.");
    const inHa = new Set(ha.map((r) => /^(?:vm|ct):(\d+)$/.exec(r.sid ?? "")?.[1]).filter(Boolean));
    const left = vms.filter((r) => r.node === node && r.template !== 1 && (r.status === "running" || r.status === "paused") && !inHa.has(String(r.vmid)));
    if (left.length)
      throw new HttpError(
        400,
        `These still run on ${node} and HA doesn't look after them, so maintenance wouldn't move them: ${left.map((r) => r.name ?? `VM ${r.vmid}`).join(", ")}. Empty this node first.`,
      );
    // Written before the command (R15), so a BossMox restart part way still knows why the node is down.
    moveRecord.down = { ...moveRecord.down, [node]: { by: session.username, at: Date.now(), why: "maintenance" } };
    saveMoveRecord();
    let ran = false;
    try {
      await setMaintenance(session, node, true, () => {
        ran = true;
      });
    } catch (err) {
      // A command that didn't take leaves no record of maintenance that isn't there (review 0.3.3 G M4). One that ran
      // but isn't listed yet is still switching (up to about 3 minutes): the record stays (fix review F L3).
      if (!ran && (await haMaintenance(session.ticket))?.has(node) === false && moveRecord.down?.[node]?.why === "maintenance") {
        delete moveRecord.down[node];
        saveMoveRecord();
      }
      throw err;
    }
  }

  async function endMaintenance(session: Session, node: string) {
    if (session.username !== "root@pam") throw new AuthError(403, "Only root@pam can end maintenance: Proxmox only takes it from a root console.");
    // Ending it sends HA's guests back to the node: not while a run or move is planning around it (review 0.3.3 N L1).
    claimMaintenance(node);
    try {
      await clusterNode(session.ticket, node);
      const maint = await haMaintenance(session.ticket);
      if (!maint) throw new HttpError(502, "BossMox couldn't read which nodes are in maintenance. Try again.");
      if (!maint.has(node)) {
        delete moveRecord.down?.[node];
        saveMoveRecord();
        throw new HttpError(400, `Proxmox doesn't list ${node} in maintenance. BossMox's record of it is cleared.`);
      }
      await setMaintenance(session, node, false);
      delete moveRecord.down?.[node];
      saveMoveRecord();
    } finally {
      maintaining = null;
    }
  }

  /**
   * `haRestart`: the node is emptied for a restart by an update or restart run, so a guest that only its own HA rule's
   * node preference keeps there can be left for HA to move at the restart, when HA's policy is Migrate (0.3.6 patch 3).
   * A list limits that to those guests: during a run only the ones planned for HA are, never one that arrived later
   * (round 3 M1).
   */
  async function planEvacuation(
    ticket: string,
    from: string,
    ids?: number[],
    only?: string,
    pending: Pending = {},
    assumeEjected: number[] = [],
    keepFreePct: number = keepNow(),
    haRestart: boolean | number[] = false,
  ) {
    const haMay = (id: number) => haRestart === true || (Array.isArray(haRestart) && haRestart.includes(id));
    const [resources, maint] = await Promise.all([pve.get<RawResource[]>("/cluster/resources", ticket), haMaintenance(ticket)]);
    // Nothing is planned onto a node in maintenance (ADR 0045), and nothing at all when that can't be read (R12, G H2).
    if (!maint)
      throw new HttpError(502, "BossMox couldn't read which nodes are in maintenance, so it can't plan where guests go. Try again, or sign in with an account that can see the whole cluster.");
    const online = resources.filter((r) => r.type === "node" && r.status === "online" && (r.node === from || !maint.has(r.node ?? "")) && (!only || r.node === from || r.node === only));
    const statuses = await Promise.all(online.map((n) => pve.get<RawStatus>(`/nodes/${enc(n.node ?? "")}/status`, ticket).catch(() => null)));
    const storagesOf = (node: string) =>
      Object.fromEntries(
        resources
          .filter((r) => r.type === "storage" && r.node === node && r.status === "available")
          .map((r) => [r.storage ?? "", { free: (r.maxdisk ?? 0) - (r.disk ?? 0), total: r.maxdisk ?? 0, shared: r.shared === 1 }]),
      );
    const nodes: NodeRoom[] = online.map((r, i) => ({
      name: r.node ?? "",
      version: statuses[i]?.pveversion?.split("/")[1] ?? null,
      cpuModel: statuses[i]?.cpuinfo?.model ?? null,
      cores: r.maxcpu ?? 0,
      cpuLoad: (r.cpu ?? 0) * (r.maxcpu ?? 0),
      memTotal: r.maxmem ?? 0,
      memUsed: r.mem ?? 0,
      storages: storagesOf(r.node ?? ""),
    }));
    // A guest that just arrived shows only the memory it has touched so far. Everything BossMox moved counts at its
    // full set memory, so planning again between moves can't fill a node the first plan had already filled.
    const arrived = new Set([...Object.values(moveRecord.away).flatMap((a) => a.guests.map((g) => g.id)), ...(moveRecord.job?.guests.filter((g) => g.state === "done").map((g) => g.id) ?? [])]);
    for (const r of resources) {
      const n = nodes.find((x) => x.name === r.node);
      if (n && (r.type === "qemu" || r.type === "lxc") && r.status === "running" && arrived.has(Number(r.vmid))) n.memUsed += Math.max(0, (r.maxmem ?? 0) - (r.mem ?? 0));
    }
    for (const n of nodes) {
      n.memUsed += pending[n.name]?.mem ?? 0;
      n.cpuLoad += pending[n.name]?.cpu ?? 0;
    }
    // Restricted HA groups (Proxmox 8): a guest in one may only run on the group's nodes.
    const [haResources, haGroups] = await Promise.all([
      pve.get<{ sid?: string; group?: string }[]>("/cluster/ha/resources", ticket).catch(() => []),
      pve.get<{ group?: string; nodes?: string; restricted?: number }[]>("/cluster/ha/groups", ticket).catch(() => []),
    ]);
    // Proxmox VE 8 has no rules (404/501): nothing to read, and its groups are handled above. Unread means not offered.
    const [haRules, haPolicy] =
      haRestart === true || (Array.isArray(haRestart) && haRestart.length > 0)
        ? await Promise.all([
            pve.get<RawHaRule[]>("/cluster/ha/rules", ticket).catch((): RawHaRule[] => []),
            pve
              .get<{ ha?: unknown }>("/cluster/options", ticket)
              .then((o) => props(o.ha).shutdown_policy ?? "conditional")
              .catch(() => null),
          ])
        : [[] as RawHaRule[], null];
    const onlineNames = online.map((n) => n.node ?? "").filter(Boolean);
    const haNextOf = (type: string, id: number) => (haPolicy === "migrate" && haMay(id) ? haNextNodes(haRules, `${type === "lxc" ? "ct" : "vm"}:${id}`, from, onlineNames) : undefined);
    const haNodesOf = (type: string, id: number) => {
      const group = haResources.find((r) => r.sid === `${type === "lxc" ? "ct" : "vm"}:${id}`)?.group;
      const g = group ? haGroups.find((x) => x.group === group && x.restricted === 1) : undefined;
      return g
        ? (g.nodes ?? "")
            .split(",")
            .map((n) => n.split(":")[0]?.trim() ?? "")
            .filter(Boolean)
        : undefined;
    };
    const guests = resources.filter(
      (r) => (r.type === "qemu" || r.type === "lxc") && r.node === from && r.template !== 1 && (ids ? ids.includes(Number(r.vmid)) : r.status === "running" || r.status === "paused"),
    );
    const needs = await Promise.all(
      guests.map(async (g) => {
        const type = g.type === "lxc" ? "lxc" : "qemu";
        const id = Number(g.vmid);
        const base = `/nodes/${enc(from)}/${type}/${id}`;
        const [read, snaps, checked] = await Promise.all([
          // The running VM's own settings: plain `config` shows waiting changes as if made (ADR 0045, A3).
          pve.get<RawConfig>(`${base}/config?current=1`, ticket),
          pve.get<RawSnapshot[]>(`${base}/snapshot`, ticket).catch((): RawSnapshot[] => []),
          // Older Proxmox has no migrate check for containers; BossMox's own storage check still applies.
          pve.get<RawPrecondition>(`${base}/migrate`, ticket).catch((): RawPrecondition => ({})),
        ]);
        // Planned as if its discs were out, when a person chose to eject them; they only come out once every check passes.
        const assumed = assumeEjected.includes(id);
        const config = assumed ? (asEjected(read).config as RawConfig) : read;
        // Only discs in a drive come out with an eject; one kept in a snapshot still blocks.
        const precondition = assumed ? { ...checked, local_disks: (checked.local_disks ?? []).filter((d) => !(d.cdrom && d.drivename)) } : checked;
        return guestNeed({
          id,
          type,
          name: g.name ?? String(config.name ?? config.hostname ?? `VM ${id}`),
          mem: g.maxmem ?? 0,
          cores: g.maxcpu ?? 0,
          cpuLoad: (g.cpu ?? 0) * (g.maxcpu ?? 0),
          config,
          hasSnapshots: snaps.some((s) => s.name !== "current"),
          precondition,
          sourceStorages: storagesOf(from),
          ...(haNodesOf(type, id) ? { haNodes: haNodesOf(type, id) as string[] } : {}),
          ...(haNextOf(type, id) ? { haNext: haNextOf(type, id) as string[] } : {}),
          ...(haMay(id) && haPolicy !== null && haPolicy !== "migrate" ? { haPolicyNotMigrate: true } : {}),
        });
      }),
    );
    const keep = keepFreePct;
    const plan: MovePlan = planMoves(from, needs, nodes, keep);
    // What each other node has now and would have after, so the person sees why it was picked.
    const room = nodes
      .filter((n) => n.name !== from)
      .map((n) => {
        const adds = plan.moves.filter((m) => m.target === n.name).reduce((sum, m) => sum + (needs.find((g) => g.id === m.id)?.mem ?? 0), 0);
        return {
          name: n.name,
          guests: plan.moves.filter((m) => m.target === n.name).length,
          freeNow: gbText(n.memTotal - n.memUsed),
          freeAfter: gbText(n.memTotal - n.memUsed - adds),
          keeps: gbText((n.memTotal * roomFor(keep).memFreePct) / 100),
        };
      });
    return { ...plan, room, keepFreePct: keep };
  }

  /** How a move job reaches Proxmox: always with the person's current login, which renewals replace. */
  function moveDeps(session: Session, keepFreePct?: number): MoveDeps {
    return {
      plan: (from, ids, only, pending) => planEvacuation(session.ticket, from, ids, only, pending, [], keepFreePct ?? keepNow()),
      migrate: async (move, from) => {
        const base = `/nodes/${enc(from)}/${move.type}/${move.id}`;
        const now = await pve.get<{ status?: string }>(`${base}/status/current`, session.ticket);
        const running = now.status === "running" || now.status === "paused";
        const form: Record<string, string> =
          move.type === "qemu" ? { target: move.target, "with-local-disks": "1", ...(running ? { online: "1" } : {}) } : { target: move.target, ...(running ? { restart: "1" } : {}) };
        // A node that has just come back can refuse a move for a few seconds. A refusal means nothing started.
        for (const until = Date.now() + 60 * 1000; ; await new Promise((r) => setTimeout(r, 5000))) {
          try {
            return await pve.post<string>(`${base}/migrate`, session, form);
          } catch (err) {
            if (!(err instanceof PveError) || err.status === 401 || err.status === 403 || Date.now() > until) throw err;
          }
        }
      },
      task: async (node, upid) => {
        const s = await pve.get<RawTaskStatus>(`/nodes/${enc(node)}/tasks/${enc(upid)}/status`, session.ticket);
        const exit = s.exitstatus ?? "";
        return { finished: s.status === "stopped", ok: exit === "OK" || exit.startsWith("WARNINGS"), error: exit || "unknown error" };
      },
      where: async () => new Map((await pve.get<RawResource[]>("/cluster/resources?type=vm", session.ticket)).map((r) => [Number(r.vmid), r.node ?? ""])),
      // A few lines at a time from where the last read ended: only moves BossMox started, or the real move behind its
      // HA request checked by R14, reach here (ADR 0044, 0045, R11).
      progress: async (node, upid, start) => (await pve.get<{ n?: number; t?: string }[]>(`/nodes/${enc(node)}/tasks/${enc(upid)}/log?start=${start}&limit=50`, session.ticket)).map((l) => l.t ?? ""),
      // The real move behind an HA request: Proxmox's task list for the guest, running ones included (source=all).
      // `since` is whole seconds, so one second earlier is asked and each start time checked here (review 0.3.3).
      haTasks: async (node, id, type, since) => {
        try {
          const list = await pve.get<RawTask[]>(`/nodes/${enc(node)}/tasks?vmid=${id}&typefilter=${enc(type)}&source=all&since=${since - 1}&limit=20`, session.ticket);
          return list
            .filter((t) => typeof t.upid === "string" && (t.starttime ?? 0) >= since)
            .map((t) => ({ upid: t.upid, type: t.type ?? "", id: String(t.id ?? ""), user: t.user ?? "", starttime: t.starttime ?? 0 }));
        } catch (err) {
          if (err instanceof PveError && err.status === 403) return null;
          throw err;
        }
      },
      haState: async (sid) => {
        try {
          const all = await pve.get<{ type?: string; sid?: string; state?: string; node?: string }[]>("/cluster/ha/status/current", session.ticket);
          const s = all.find((e) => e.type === "service" && e.sid === sid);
          return s ? { state: s.state ?? "", node: s.node ?? "" } : null;
        } catch (err) {
          if (err instanceof PveError && err.status === 403) return null;
          throw err;
        }
      },
      stopped: () => moveJob.stop,
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      save: (record) => {
        try {
          writeMoves(ctx.movesFile, record);
        } catch (err) {
          console.error("Couldn't save the move record:", (err as Error).message);
        }
      },
    };
  }

  function notWhileUpgrading() {
    const node = ctx.upgrading?.();
    if (node) throw new HttpError(409, `BossMox is upgrading ${node} to a new Proxmox VE version. Wait for that to finish.`);
    const changing = ctx.changing?.();
    if (changing) throw new HttpError(409, `${changing} Wait for that to finish.`);
  }

  /** A run or a move that's going, in words, or null: the one-node upgrade waits for either (it restarts a node). */
  function busy(): string | null {
    if (currentRun?.running || runState.starting) return "A run is going.";
    if (moveRecord.job?.running || moveJob.starting) return "BossMox is moving guests.";
    if (maintaining) return `BossMox is switching maintenance for ${maintaining}.`;
    if (startingLeftOff) return `BossMox is starting guests on ${startingLeftOff}.`;
    return null;
  }

  /** Starts a move job in the background. The check and the claim happen before any wait, so two can't start. */
  async function startMoveJob(session: Session, prepare: () => Promise<((deps: MoveDeps) => Promise<void>) | null>): Promise<string | null> {
    notWhileUpgrading();
    // A run claims the cluster before its first wait, while it plans; that counts as going too (#45).
    if (currentRun?.running || runState.starting) throw new HttpError(409, "An update or restart run is going. Its moves are part of it.");
    if (maintaining) throw new HttpError(409, `BossMox is switching maintenance for ${maintaining}. Wait for that to finish.`);
    if (startingLeftOff) throw new HttpError(409, `BossMox is starting guests on ${startingLeftOff}. Wait for that to finish.`);
    if (moveJob.starting || moveRecord.job?.running)
      throw new HttpError(
        409,
        `BossMox is already moving guests${moveRecord.job?.running ? ` (${moveRecord.job.kind === "off" ? "off" : "home to"} ${moveRecord.job.node})` : ""}. Wait for that to finish.`,
      );
    moveJob.starting = true;
    try {
      const run = await prepare();
      if (!run) return null;
      moveJob.session = session;
      moveJob.stop = null;
      void run(moveDeps(session))
        .catch((err: Error) => console.error("Move job failed:", err.message))
        .finally(() => {
          moveJob.session = null;
          ctx.jobEnded(session);
        });
      // The job is on the record by now; its start time is how the page knows it's following this one.
      return moveRecord.job ? `job:${moveRecord.job.startedAt}` : null;
    } finally {
      moveJob.starting = false;
    }
  }

  async function loadRollingPlan(ticket: string, assumeEjected: number[] = [], keepFreePct: number = keepNow(), only?: string) {
    const data = await ctx.loadOverview(ticket);
    // A node down on purpose sits the run out instead of blocking it (ADR 0045); the vote checks still count it as gone.
    const down = await downOnPurpose(ticket);
    const [cluster, tieBreaker, servers] = await Promise.all([
      section(pve.get<{ type?: string; quorate?: number }[]>("/cluster/status", ticket)),
      section(pve.get<{ State?: string }>("/cluster/config/qdevice", ticket)),
      Promise.all(
        data.nodes
          .filter((n) => n.online || !down.has(n.name))
          .map(async (n): Promise<RollingInput> => {
            if (!n.online) return { name: n.name, online: false, version: null, updates: null, rebootNeeded: false, busy: [], cantMove: [], ejectable: [] };
            // An update of one node reads only that node: another's busy tasks or unreadable updates don't hold it up.
            // Online nodes and the votes still count (review 0.3.3 G L4).
            // Their release check still counts: guests move onto them (fix review F L4).
            if (only && n.name !== only) {
              const repos = await section(pve.get<RawRepositories>(`/nodes/${encodeURIComponent(n.name)}/apt/repositories`, ticket));
              return {
                name: n.name,
                online: true,
                version: null,
                updates: 0,
                rebootNeeded: false,
                busy: [],
                cantMove: [],
                ejectable: [],
                releaseMismatch: releaseMismatch(n.name, repos.available ? repos.value : null),
              };
            }
            const base = `/nodes/${encodeURIComponent(n.name)}`;
            const [status, updates, active, checks, repos] = await Promise.all([
              section(pve.get<RawStatus>(`${base}/status`, ticket)),
              section(pve.get<RawUpdate[]>(`${base}/apt/update`, ticket)),
              section(pve.get<RawTask[]>(`${base}/tasks?source=active`, ticket)),
              section(pve.get<RawTask[]>(`${base}/tasks?typefilter=aptupdate&limit=1`, ticket)),
              section(pve.get<RawRepositories>(`${base}/apt/repositories`, ticket)),
            ]);
            // A check that failed leaves a stale list; that node sits the run out instead of looking up to date (#55, #73).
            const checkFailed = checks.available ? failedCheck(checks.value) : null;
            const list = updates.available && !checkFailed ? groupUpdates(updates.value) : null;
            // Each node that restarts is planned against the cluster as it is now: guests go home before the next one.
            const evac =
              list?.rebootNeeded && list.total > 0
                ? await planEvacuation(ticket, n.name, undefined, undefined, {}, assumeEjected, keepFreePct, true).catch((err: Error) => ({
                    problems: [`BossMox couldn't plan the moves: ${err.message}`],
                    ejectable: [],
                  }))
                : { problems: [], ejectable: [] };
            const cantMove = evac.problems.map((p) => `${n.name}: ${p}`);
            const ejectable = (evac.ejectable ?? []).map((g) => ({ ...g, node: n.name }));
            return {
              name: n.name,
              online: true,
              version: status.available ? (status.value.pveversion?.split("/")[1] ?? null) : null,
              updates: list ? list.total : null,
              rebootNeeded: list?.rebootNeeded ?? false,
              list: list ? { kernel: list.kernel, proxmox: list.proxmox, other: list.other } : null,
              busy: buildRebootPlan(active, { available: false }).busy,
              cantMove,
              ejectable,
              checkFailed,
              releaseMismatch: releaseMismatch(n.name, repos.available ? repos.value : null),
            };
          }),
      ),
    ]);
    const quorate: Section<boolean> = cluster.available ? { available: true, value: cluster.value.find((c) => c.type === "cluster")?.quorate === 1 } : { available: false };
    return buildRollingPlan(servers, quorate, tieBreaker);
  }

  /* Update and restart runs on the server (ADR 0027). */
  let currentRun: Run | null = readRun(ctx.runsFile);
  const runState: { session: Session | null; starting: boolean } = { session: null, starting: false };
  const saveRun = (run: Run) => {
    try {
      writeRun(ctx.runsFile, run);
    } catch (err) {
      console.error("Couldn't save the run:", (err as Error).message);
    }
  };

  const isSelf = (config: RawConfig, macs: Set<string>) => Object.entries(config).some(([k, v]) => /^net\d+$/.test(k) && [...macs].some((m) => String(v).toLowerCase().includes(m)));

  const waitTask = async (node: string, upid: string, ticket: string, limitMs: number) => {
    for (const until = Date.now() + limitMs; ; await new Promise((r) => setTimeout(r, 2000))) {
      const s = await pve.get<RawTaskStatus>(`/nodes/${enc(node)}/tasks/${enc(upid)}/status`, ticket).catch(() => null);
      if (s?.status === "stopped") {
        const exit = s.exitstatus ?? "";
        if (exit === "OK" || exit.startsWith("WARNINGS")) return;
        throw new Error(exit || "it failed");
      }
      if (Date.now() > until) throw new Error("it took too long");
    }
  };

  interface PlanVm {
    id: number;
    name: string;
    type: "qemu" | "lxc";
    canMove: boolean;
    why: string;
    to: string | null;
    self: boolean;
    /** Starts at boot: BossMox's own VM needs it to come back after a restart it can't move away from (R15). */
    boot: boolean;
    discSlots: string[];
    choice: "move" | "shutdown";
    /** HA moves it when the node restarts (0.3.6 patch 3), to one of these: HA picks on a tie. */
    byHa?: true;
    haTo?: string[];
  }
  /** What a run would do on each node, with a choice per running VM: what it can do, and the safe default. */
  /** Refusals already logged, so the same one, asked for on every refresh, is written once per 10 minutes. */
  const refusalsLogged = new Map<string, number>();
  function logRefusals(node: string, keepFreePct: number, by: string, plan: Awaited<ReturnType<typeof planEvacuation>>, names: Map<number, string>) {
    const refused = (plan.unplaced ?? []).map((u) => ({ name: names.get(u.id) ?? `VM ${u.id}`, why: u.why }));
    if (!refused.length) return;
    const key = `${node}|${keepFreePct}|${(plan.unplaced ?? [])
      .map((u) => u.id)
      .sort((a, b) => a - b)
      .join(",")}`;
    const now = Date.now();
    if (now - (refusalsLogged.get(key) ?? 0) < 10 * 60 * 1000) return;
    refusalsLogged.set(key, now);
    if (refusalsLogged.size > 200) for (const k of [...refusalsLogged.keys()].slice(0, 100)) refusalsLogged.delete(k);
    (ctx.log ?? console.log)(roomRefusalLine(node, keepFreePct, by, refused, plan.room ?? []));
  }

  async function runPlan(who: string | Pick<Session, "username" | "ticket">, kind: RunKind, server: string, assumeEjected: number[] = [], only = "", keepFreePct: number = keepNow()) {
    // A ticket alone is enough for updates and restarts; an upgrade also needs to know it's root@pam.
    const session = typeof who === "string" ? { username: "", ticket: who } : who;
    const ticket = session.ticket;
    const macs = (ctx.macs ?? ownMacs)();
    const rolling = kind === "update" ? await loadRollingPlan(ticket, assumeEjected, keepFreePct, only) : null;
    // An upgrade empties and restarts every node still to go, one at a time, oldest first (ADR 0042).
    // Upgrade this node (ADR 0044): the same plan, cut to one node, so it gets every check the cluster run has.
    const planned = kind === "upgrade" ? await upgradePlan(session) : [];
    // One node: an upgrade (ADR 0044) or an update, from that node's own Install updates (ADR 0045).
    if (only && kind !== "upgrade" && kind !== "update") throw new HttpError(400, "Only an upgrade or an update can be run for one node.");
    const upgrades = only ? planned.filter((u) => u.name === only) : planned;
    if (only && kind === "upgrade" && !upgrades.length) throw new HttpError(400, `${only} isn't waiting for the upgrade: it's on the new version already, or it isn't in this cluster.`);
    const nodes: {
      name: string;
      version: string | null;
      updates: number;
      restart: boolean;
      install: boolean;
      upgrade?: { to: number; finishing: boolean };
      shutdown?: boolean;
      list?: UpdateList | null;
    }[] =
      kind === "update"
        ? (rolling?.servers ?? [])
            .filter((s) => !only || s.name === only)
            .map((s) => ({ name: s.name, version: s.version, updates: s.updates ?? 0, restart: s.rebootNeeded, install: true, list: s.list }))
        : kind === "upgrade"
          ? upgrades.map((u) => ({ name: u.name, version: u.version, updates: 0, restart: true, install: false, upgrade: { to: u.to, finishing: u.finishing } }))
          : [{ name: server, version: null, updates: 0, restart: true, install: false, ...(kind === "shutdown" ? { shutdown: true } : {}) }];
    const unreadable: string[] = [];
    const out = await Promise.all(
      nodes.map(async (n) => {
        if (!n.restart) return { ...n, vms: [] as PlanVm[] };
        const evac = await planEvacuation(ticket, n.name, undefined, undefined, {}, assumeEjected, keepFreePct, kind === "update" || kind === "restart");
        const resources = await pve.get<RawResource[]>("/cluster/resources?type=vm", ticket);
        const running = resources.filter((r) => r.node === n.name && (r.status === "running" || r.status === "paused") && r.template !== 1);
        const vms: PlanVm[] = await Promise.all(
          running.map(async (r) => {
            const id = Number(r.vmid);
            const type = r.type === "lxc" ? "lxc" : "qemu";
            const config = await pve.get<RawConfig>(`/nodes/${enc(n.name)}/${type}/${id}/config?current=1`, ticket).catch(() => null);
            // Not readable means BossMox can't tell whether it's itself: never planned for a shut down (review 0.3.2, R12).
            if (!config) unreadable.push(`${r.name ?? `VM ${id}`} on ${n.name}`);
            const unplaced = evac.unplaced?.find((u) => u.id === id);
            const planned = evac.tentative?.find((m) => m.id === id);
            const to = planned?.target ?? null;
            const self = config ? isSelf(config, macs) : false;
            return {
              id,
              name: r.name ?? `VM ${id}`,
              type,
              canMove: !unplaced,
              why: unplaced?.why ?? "",
              to,
              self,
              boot: config?.onboot === 1 || String(config?.onboot ?? "") === "1",
              discSlots: evac.ejectable?.find((e) => e.id === id)?.slots ?? [],
              choice: unplaced && !self ? "shutdown" : "move",
              ...(planned?.byHa ? { byHa: true as const, haTo: planned.haTo ?? [] } : {}),
            };
          }),
        );
        logRefusals(n.name, keepFreePct, session.username, evac, new Map(running.map((r) => [Number(r.vmid), r.name ?? `VM ${r.vmid}`])));
        return { ...n, vms: vms.sort((a, b) => a.name.localeCompare(b.name)) };
      }),
    );
    // Rooms counted with every VM moving; a person's Shut down choices only free more.
    const blocked = [
      ...(unreadable.length ? [`BossMox couldn't read the settings of ${unreadable.join(", ")}, so it can't tell whether that's BossMox itself. Try again.`] : []),
      ...(rolling?.blocked.filter((b) => !rolling.servers.some((s) => b.startsWith(`${s.name}: `))) ?? []),
    ];
    // One node and BossMox runs on it (ADR 0045): nowhere to move, so an update installs and leaves the restart to a
    // separate confirm, which needs BossMox's VM to start at boot so it comes back by itself (R15).
    // Counted from the cluster's own member list, not from what this account can see: one that sees one node of
    // several mustn't get the one-node plan. A standalone node has no members listed. Unreadable: not one node (N L6).
    const oneNode =
      kind === "update" &&
      (await Promise.all([pve.get<unknown[]>("/cluster/config/nodes", ticket).catch(() => null), pve.get<RawResource[]>("/cluster/resources?type=node", ticket).catch(() => [])]).then(
        ([members, seen]) => members !== null && members.length <= 1 && seen.length === 1,
      ));
    for (const n of out) {
      const self = n.vms.find((v) => v.self);
      if (!oneNode || !self || !n.restart) continue;
      if (!self.boot) {
        blocked.push(
          `BossMox runs in ${self.name} on ${n.name}, the only node, and ${self.name} doesn't start at boot. After the restart this update needs, BossMox wouldn't come back by itself. Turn on Start at boot in ${self.name}'s Settings first.`,
        );
        continue;
      }
      Object.assign(n, { restart: false, restartLater: true, vms: [] });
    }
    for (const n of out)
      for (const v of n.vms) {
        if (!v.self) continue;
        // A running container only moves by stopping, which would stop BossMox in the middle of the run (#46).
        if (v.type === "lxc")
          blocked.push(
            `BossMox runs in the container ${v.name} on ${n.name}. A container can't move without stopping, and that would stop BossMox in the middle of the run. Restart ${n.name} from Proxmox instead, after moving its other guests.`,
          );
        else if (!v.canMove) blocked.push(`BossMox runs in ${v.name} on ${n.name}, and it can't move: ${v.why} BossMox can't shut itself down, so this has to be fixed first.`);
      }
    // Votes for both kinds of run, counted the same way (#43, #51).
    const [members, qdevice, ha] = await Promise.all([
      pve.get<{ quorum_votes?: string | number }[]>("/cluster/config/nodes", ticket).catch(() => null),
      pve.get<{ State?: string }>("/cluster/config/qdevice", ticket).catch(() => null),
      pve.get<{ sid?: string }[]>("/cluster/ha/resources", ticket).catch(() => null),
    ]);
    // Each node's own vote count, and the tie-breaker only when connected.
    const votes = (members ?? []).reduce((a, m) => a + Number(m.quorum_votes ?? 1), 0) + (tieBreakerVotes(qdevice) ? 1 : 0);
    const restarts = out.some((n) => n.restart);
    // Not knowing is a refusal, not a pass: an account that can't read these, or a failed read, mustn't skip the check (review 2).
    if (restarts && (!members || !ha))
      blocked.push("BossMox couldn't read the cluster's votes or which guests HA looks after, so it won't restart a node. Try again, or sign in with an account that can see the whole cluster.");
    const haBlock = restarts && members && ha ? haQuorumBlock(votes, members.length, ha.filter((r) => /^(vm|ct):/.test(r.sid ?? "")).length) : null;
    if (haBlock) blocked.push(haBlock);
    // Shut down a node (ADR 0045): a power action, root@pam only, and the nodes left on have to keep the majority.
    if (kind === "shutdown" && session.username !== "root@pam") blocked.push(`Only root@pam can shut a node down from BossMox. You're signed in as ${session.username || "another account"}.`);
    if (restarts) {
      const nodeList = await pve.get<RawResource[]>("/cluster/resources?type=node", ticket).catch(() => null);
      const memberVotes = (members ?? []).map((m) => ({ name: String((m as Record<string, unknown>).node ?? (m as Record<string, unknown>).name ?? ""), votes: Number(m.quorum_votes ?? 1) }));
      const online = new Set((nodeList ?? []).filter((r) => r.status === "online").map((r) => r.node ?? ""));
      // The tie-breaker's answer is {} when there is none (lab 2026-12-04), so null is a failed read: its vote unknown (G H3).
      if (kind === "shutdown" && (!members || !nodeList || !qdevice))
        blocked.push("BossMox couldn't read the cluster's votes, its tie-breaker or which nodes are online, so it won't shut a node down. Try again.");
      else if (!qdevice && memberVotes.some((m) => !online.has(m.name)))
        blocked.push("A node is down, and BossMox couldn't read the cluster's tie-breaker, so it can't tell whether the others keep their majority while another restarts. Try again.");
      // The same count for every node that goes down in this run: a shutdown always, a restart while another node is
      // down on purpose (Rocky 2026-12-03: other nodes may still restart "as long as the majority holds").
      else if (members && nodeList && (kind === "shutdown" || memberVotes.some((m) => !online.has(m.name))))
        for (const n of out.filter((x) => x.restart)) {
          const block = shutdownVoteBlock(n.name, memberVotes, online, { votes: qdevice?.State ? 1 : 0, connected: tieBreakerVotes(qdevice) });
          if (block) blocked.push(block);
        }
    }
    const net = await readNetCheck(ticket);
    return {
      kind,
      nodes: out,
      notChecked: rolling?.notChecked ?? [],
      blocked,
      votes,
      keepsMajority: votes >= 3,
      // Installing takes a root console, and Proxmox gives every other account a login prompt there (ADR 0045).
      needsRoot: kind === "update" && session.username !== "" && session.username !== "root@pam" && out.some((n) => n.install),
      keepFreePct,
      moveBatch: net.batch,
      moveShared: net.known && net.shared,
    };
  }

  /**
   * Whether moves share the heartbeat's only network (ADR 0028), read fresh from Proxmox. Anything it can't read
   * gives "can't tell", which means the careful one-at-a-time moves.
   */
  async function readNetCheck(ticket: string): Promise<NetCheck> {
    try {
      const [config, options, resources] = await Promise.all([
        pve.get<Record<string, unknown>[]>("/cluster/config/nodes", ticket),
        pve.get<{ migration?: string | { network?: string } }>("/cluster/options", ticket),
        pve.get<RawResource[]>("/cluster/resources?type=node", ticket),
      ]);
      const online = new Set(resources.filter((r) => r.status === "online").map((r) => r.node));
      if (config.some((c) => !online.has(String(c.node ?? c.name ?? "")))) return checkNetworks([], null);
      const nodes = await Promise.all(
        config.map(async (c) => {
          const name = String(c.node ?? c.name ?? "");
          const links = Object.keys(c)
            .filter((k) => /^ring\d+_addr$/.test(k))
            .sort()
            .map((k) => String(c[k]));
          const ifaces = await pve.get<{ cidr?: string }[]>(`/nodes/${enc(name)}/network`, ticket);
          return { name, links, addresses: ifaces.flatMap((i) => (i.cidr ? [i.cidr] : [])) };
        }),
      );
      return checkNetworks(nodes, migrationNetwork(options.migration));
    } catch {
      return checkNetworks([], null);
    }
  }
  const batchFor = (ticket: string) =>
    readNetCheck(ticket).then(
      (c) => c.batch,
      () => SAFE_BATCH,
    );

  /** How long bringing guests home waits for a just-restarted node's processor to calm down. */
  const RETURN_SETTLE_MS = 5 * 60 * 1000;

  /** How a run reaches Proxmox and the move job, always with the starting person's current login. */
  function runDeps(session: Session, run: Run, root: Session | null = null): RunDeps {
    const t = () => session.ticket;
    // This run's own Keep free, for its moves and its planning only (ADR 0044).
    const keep = run.keepFreePct ?? keepNow();
    const moves: MoveDeps = { ...moveDeps(session, keep), stopped: () => run.stop ?? moveJob.stop };
    return {
      stopped: () => run.stop,
      save: saveRun,
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      notReady: async (node) => {
        const [status, resources, active] = await Promise.all([
          pve.get<{ type?: string; quorate?: number }[]>("/cluster/status", t()).catch(() => null),
          pve.get<RawResource[]>("/cluster/resources?type=node", t()).catch(() => null),
          section(pve.get<RawTask[]>(`/nodes/${enc(node)}/tasks?source=active`, t())),
        ]);
        if (!status || !resources) return "BossMox can't tell whether the cluster is healthy.";
        if (status.some((c) => c.type === "cluster") && status.find((c) => c.type === "cluster")?.quorate !== 1) return "The cluster has lost its majority.";
        const down = await downOnPurpose(t());
        const off = resources.filter((r) => r.status !== "online" && !down.has(r.node ?? "")).map((r) => r.node);
        if (off.length) return `Waiting for these to come back online: ${off.join(", ")}.`;
        const busy = buildRebootPlan(active, { available: false }).busy;
        return busy.length ? `${node} is busy: ${busy.join(", ")}.` : null;
      },
      runningOn: async (node) =>
        (await pve.get<RawResource[]>("/cluster/resources?type=vm", t()))
          .filter((r) => r.node === node && r.template !== 1 && (r.status === "running" || r.status === "paused"))
          .map((r) => ({ id: Number(r.vmid), name: r.name ?? `VM ${r.vmid}`, type: r.type === "lxc" ? ("lxc" as const) : ("qemu" as const) })),
      shutdown: async (node, vm) => {
        const upid = await pve.post<string>(`/nodes/${enc(node)}/${vm.type}/${vm.id}/status/shutdown`, session, { timeout: "180", forceStop: "1" });
        await waitTask(node, upid, t(), 5 * 60 * 1000);
        // HA's own task ends at once and the real shutdown follows (lab 2026-12-03): off means seen off (R4, G H1).
        await untilState(t(), node, vm, "stopped", 5 * 60 * 1000);
      },
      moveOff: async (node, ids, arrived, haLater = []) => {
        // Planned with the guests HA moves at the restart, so their room on HA's node is kept; only BossMox's own are moved (review M2).
        const all = await planEvacuation(t(), node, [...ids, ...haLater], undefined, {}, [], keep, haLater);
        if (all.problems.length) throw new Error(all.problems.join(" "));
        const own = (p: MovePlan, left: number[]) => ({ ...p, moves: p.moves.filter((m) => left.includes(m.id) && !m.byHa) });
        const plan = own(all, ids);
        // The move loop plans again before each batch: that plan counts HA's guests too, or the room is lost (round 2 H1).
        const runMoves: MoveDeps = haLater.length
          ? {
              ...moves,
              plan: async (from, left, only, pending) => own(await planEvacuation(t(), from, [...left, ...haLater.filter((h) => !left.includes(h))], only, pending, [], keep, haLater), left),
            }
          : moves;
        // BossMox's own VM leaves last, as in Empty this node (ADR 0045, A7): while it switches over, nothing else is
        // being followed. Settings that can't be read keep the plan's order; the run's plan already refused those (R12).
        const self = await selfGuest(t(), node, plan.moves).catch(() => null);
        await runMoveOff(moveRecord, runMoves, node, session.username, plan.moves, await batchFor(t()), self?.id, arrived);
        // Where each one is now, read from Proxmox: one may already have gone, moved home to another node earlier in the run.
        const where = await moves.where();
        const went = Object.fromEntries(ids.filter((id) => where.has(id) && where.get(id) !== node).map((id) => [id, where.get(id) as string]));
        return { went, error: moveRecord.job?.error ?? null };
      },
      install: async (node) => {
        // The sources can change during a long run, so they're read again right before this node installs.
        const mismatch = releaseMismatch(node, await pve.get<RawRepositories>(`/nodes/${enc(node)}/apt/repositories`, t()).catch(() => null));
        if (mismatch) throw new Error(mismatch);
        // Root's ticket for this run when someone else started it (ADR 0045, R13); renewed here if it's due.
        if (root) await ctx.keepFresh?.(root);
        if (root?.ended) throw new Error("The root sign-in for this run has ended, so BossMox can't install. Start the run again.");
        const as = root ?? session;
        // Root's ticket is only for installing: once no other node in this run still has to install, it goes (N L4).
        const last = !run.nodes.some((n) => n.install && n.name !== node && n.phase === "waiting");
        let r: Awaited<ReturnType<typeof runOnNode>>;
        try {
          const proxy = await pve.post<TermProxy>(`/nodes/${enc(node)}/termproxy`, as);
          r = await runOnNode(ctx.shell(), node, as.ticket, proxy, INSTALL_COMMAND);
        } finally {
          if (root && last) wipeRoot(root);
        }
        if (r.exitCode === STILL_RUNNING) throw new Error(`An earlier update is still installing on ${node}, so BossMox didn't start another. Wait for it to finish, then run again.`);
        const left = await pve.get<RawUpdate[]>(`/nodes/${enc(node)}/apt/update`, t()).then(
          (u) => groupUpdates(u).total,
          () => null,
        );
        return { exitCode: r.exitCode, keptConfig: r.keptConfig, left };
      },
      restart: async (node, onWait) => {
        const took = await rebootAndWait(pve, session, node, undefined, undefined, undefined, { expectMs: moveRecord.restartMs?.[node], onWait });
        noteRestart(node, took);
      },
      powerOff: async (node, asked, onWait) => {
        // The votes again, right before the one step that can't be undone: the plan's count may be long out of date (N M3).
        const block = await shutdownStillSafe(t(), node);
        if (block) throw new Error(block);
        // Recorded before the node is asked (R15), so runs on the others can go on while it's off.
        moveRecord.down = { ...moveRecord.down, [node]: { by: session.username, at: Date.now(), why: "shut down" } };
        saveMoveRecord();
        // What it switches off with it is written down first, so Start is offered once the node is back (G M5, N L5).
        const before = moveRecord.leftOff?.[node];
        const off = (run.nodes.find((x) => x.name === node)?.vms ?? []).filter((v) => v.state === "off").map((v) => ({ id: v.id, name: v.name, type: v.type, off: true }));
        if (off.length) {
          moveRecord.leftOff = { ...moveRecord.leftOff, [node]: { by: session.username, at: Date.now(), why: "shut down", guests: off } };
          saveMoveRecord();
        }
        let taken = false;
        try {
          await shutdownAndWait(
            pve,
            session,
            node,
            undefined,
            undefined,
            undefined,
            () => {
              taken = true;
              asked();
            },
            onWait,
          );
        } catch (err) {
          // Never asked: the node stays on, and so does no record of it being off (G M4).
          if (!taken && moveRecord.down?.[node]?.why === "shut down") {
            delete moveRecord.down[node];
            // Started again by the run, so not left off either.
            if (off.length) {
              moveRecord.leftOff = { ...moveRecord.leftOff };
              if (before) moveRecord.leftOff[node] = before;
              else delete moveRecord.leftOff[node];
            }
            saveMoveRecord();
          }
          throw err;
        }
      },
      upgrade: (node) => (ctx.upgrade ? ctx.upgrade.run(session, node) : Promise.reject(new Error("This BossMox can't upgrade nodes."))),
      start: async (node, vm) => {
        // A node that has just come back can refuse for a few seconds.
        for (let i = 0; ; i++) {
          try {
            // Start at boot or HA may have started it already, and starting a running guest fails (#59).
            const now = await pve.get<{ status?: string }>(`/nodes/${enc(node)}/${vm.type}/${vm.id}/status/current`, t()).catch(() => null);
            if (now?.status === "running") return;
            // HA kept the node past BossMox's wait (ADR 0051): HA won't run its guests there, so it starts one on
            // another node. That counts as started; waiting for it here would end in "didn't start" (0.3.5 review).
            const sid = `${vm.type === "lxc" ? "ct" : "vm"}:${vm.id}`;
            const underHa = (await haHolds(pve, t(), node)) === true && (await pve.get<{ sid?: string }[]>("/cluster/ha/resources", t()).catch(() => [])).some((r) => r.sid === sid);
            // HA may have started it elsewhere already: then there's nothing to ask (0.3.5 review round 2).
            if (underHa && (await pve.get<RawResource[]>("/cluster/resources?type=vm", t()).catch(() => [])).some((r) => Number(r.vmid) === vm.id && r.status === "running")) return;
            const upid = await pve.post<string>(`/nodes/${enc(node)}/${vm.type}/${vm.id}/status/start`, session);
            // The start task's own result first, so a refusal is told as Proxmox's reason, not as a long wait.
            await waitTask(node, upid, t(), 5 * 60 * 1000);
            if (underHa) return await runningAnywhere(t(), vm.id, 5 * 60 * 1000);
            // The same for a start: HA's task ends before the guest runs (G H1).
            return await untilState(t(), node, vm, "running", 5 * 60 * 1000);
          } catch (err) {
            if (i >= 6 || (err instanceof PveError && (err.status === 401 || err.status === 403))) throw err;
            await new Promise((r) => setTimeout(r, 10_000));
          }
        }
      },
      haWillMove: async (node, guests) => {
        const [o, rules, nodeList, maint] = await Promise.all([
          pve.get<{ ha?: unknown }>("/cluster/options", t()).catch(() => null),
          pve.get<RawHaRule[]>("/cluster/ha/rules", t()).catch(() => null),
          pve.get<RawResource[]>("/cluster/resources?type=node", t()).catch(() => null),
          haMaintenance(t()),
        ]);
        if (!o || !rules || !nodeList || !maint) return `BossMox couldn't read HA's policy, rules or nodes right before restarting ${node}, so it didn't restart. Try again.`;
        const policy = props(o.ha).shutdown_policy ?? "conditional";
        if (policy !== "migrate")
          return `HA's shutdown policy is ${policy} now, not Migrate, so HA wouldn't move its guests at the restart. Set it back to Migrate in Health check, then start again. Nothing was restarted.`;
        // The node HA would send each one to has to be up and out of maintenance still (review L6).
        const online = nodeList.filter((r) => r.status === "online" && (r.node === node || !maint.has(r.node ?? ""))).map((r) => r.node ?? "");
        const nowhere = guests.filter((g) => !haNextNodes(rules, `${g.type === "lxc" ? "ct" : "vm"}:${g.id}`, node, online)?.length).map((g) => g.name);
        return nowhere.length ? `HA would have nowhere to move ${nowhere.join(", ")} at ${node}'s restart: the nodes its HA rule allows aren't online now. Nothing was restarted.` : null;
      },
      // HA lets the node back before this (ADR 0051), then moves each one home itself: about 50 s on the lab (2026-12-14).
      haReturn: async (node, ids) => {
        // Paused counts as there: it's on the node, as it was before (review L7).
        const up = (s?: string) => s === "running" || s === "paused";
        const where = async () => new Map((await pve.get<RawResource[]>("/cluster/resources?type=vm", t()).catch((): RawResource[] => [])).map((r) => [Number(r.vmid), r]));
        let seen = await where();
        for (const until = Date.now() + 5 * 60 * 1000; Date.now() < until; ) {
          if (ids.every((id) => seen.get(id)?.node === node && up(seen.get(id)?.status))) break;
          await new Promise((r) => setTimeout(r, 5000));
          seen = await where();
        }
        const away: Record<number, { on: string; why: string }> = {};
        for (const id of ids) {
          const r = seen.get(id);
          if (r?.node === node && up(r.status)) continue;
          away[id] = {
            on: r?.node ?? "",
            why: !r
              ? "BossMox can't see where it is now"
              : !up(r.status)
                ? `HA hasn't started it again yet (on ${r.node})`
                : `HA hasn't brought it back from ${r.node} yet: its HA rule moves it home by itself`,
          };
        }
        return away;
      },
      discsBack: async (node, vm) => {
        const path = `/nodes/${enc(node)}/qemu/${vm.id}`;
        const live = await pve.get<RawConfig>(`${path}/config?current=1`, t());
        let put = 0;
        for (const d of vm.discs ?? []) {
          // Only into a drive that's still there and empty: anything put in since was someone's choice.
          if (!/^none(,|$)/.test(String(live[d.slot] ?? ""))) continue;
          await pve.put<null>(`${path}/config`, session, { [d.slot]: d.value });
          put++;
        }
        // Only a disc really put back is audited.
        if (put) ctx.audit("disc-back", session.username, "run", { node, guest: vm.id });
      },
      moveHome: async (node, ids) => {
        const notes = new Map<number, string>();
        // HA kept the node past BossMox's wait for it (ADR 0051): nothing can move onto it, so nothing is tried.
        const held = await haHolds(pve, t(), node);
        // Only for guests whose home is this node; one whose home is now another node isn't waiting on this one (0.3.5 review).
        const mine = new Set((moveRecord.away[node]?.guests ?? []).map((g) => g.id));
        if (held) for (const id of ids) if (mine.has(id)) notes.set(id, `HA still holds ${node} in maintenance, so nothing can move onto it yet`);
        if (!held && moveRecord.away[node]?.guests.length) {
          // A node just back from a restart is busy for a while. Give it up to 5 minutes to drop under the processor cap.
          const cap = 100 - keep;
          const until = Date.now() + RETURN_SETTLE_MS;
          for (; Date.now() < until; await new Promise((r) => setTimeout(r, 10_000))) {
            const s = await pve.get<RawStatus>(`/nodes/${enc(node)}/status`, t()).catch(() => null);
            if (s && (s.cpu ?? 0) * 100 <= cap) break;
          }
          // Each guest that comes home makes the node busier, so one turned away for that alone gets the rest of the window.
          // BossMox's own guest last; if that can't be told here, the run still brings everything home.
          const self = await selfAway(t(), moveRecord.away[node]?.guests ?? []).catch(() => null);
          await runMoveHome(moveRecord, moves, node, session.username, await batchFor(t()), Math.max(0, until - Date.now()), self ?? undefined);
          const job = moveRecord.job;
          if (job?.error) throw new Error(job.error);
          for (const g of job?.guests ?? []) if (g.state === "stayed") notes.set(g.id, g.note ?? "its home had no room");
        }
        const where = await moves.where();
        const out: Record<number, { on: string; why: string; elsewhere?: boolean }> = {};
        for (const id of ids) {
          const on = where.get(id);
          if (on === undefined || on === node) continue;
          const why = notes.get(id);
          out[id] = why ? { on, why } : { on, why: "BossMox's record has another node as its home", elsewhere: true };
        }
        return out;
      },
    };
  }

  async function upgradePlan(session: Pick<Session, "username" | "ticket">) {
    if (!ctx.upgrade) throw new HttpError(400, "This BossMox can't upgrade nodes.");
    return ctx.upgrade.plan(session);
  }

  /** Starts a run with the person's choices. Everything is checked again here; the page's copy is only a request. */
  async function startRun(
    session: Session,
    kind: RunKind,
    server: string,
    confirmed: boolean,
    choices: Record<string, unknown>,
    only = "",
    keepFreePct?: number,
    root?: { password: string; address: string },
  ): Promise<string> {
    if (!confirmed) throw new HttpError(400, "It wasn't confirmed.");
    // A run stops when the sign-in that started it ends. One that won't last a long update is refused up front (#59).
    const left = session.expiresAt - Date.now();
    if (left < RUN_NEEDS_MS)
      throw new HttpError(400, `Your sign-in ends in ${Math.max(1, Math.round(left / 60000))} minutes, and a run stops when it does. Sign out and in again first, then start it.`);
    if (currentRun?.running || runState.starting) throw new HttpError(409, "A run is already going. Open it to follow or stop it.");
    if (moveRecord.job?.running || moveJob.starting) throw new HttpError(409, "BossMox is moving guests right now. Wait for that to finish.");
    if (maintaining) throw new HttpError(409, `BossMox is switching maintenance for ${maintaining}. Wait for that to finish.`);
    if (startingLeftOff) throw new HttpError(409, `BossMox is starting guests on ${startingLeftOff}. Wait for that to finish.`);
    notWhileUpgrading();
    runState.starting = true;
    // Root's ticket for this run, if one was asked for: wiped by every way out that isn't a started run (review 0.3.3 S L1).
    let rootSession: Session | null = null;
    let started = false;
    try {
      // Discs chosen to come out are planned as already out. Nothing is ejected until every check below passes (#48).
      const eject = Object.entries(choices)
        .filter(([, c]) => c === "eject")
        .map(([id]) => Number(id));
      const keep = keepFreePct ?? ctx.preferences().keepFreePct;
      const plan = await runPlan(session, kind, server, eject, only, keep);
      if (plan.blocked.length) throw new HttpError(400, plan.blocked.join(" "));
      if (kind === "update" && !plan.nodes.length) throw new HttpError(400, "Every node is up to date.");
      if (kind === "upgrade" && !plan.nodes.length) throw new HttpError(400, "Every node is on the new version already.");
      // Before anything moves (Rocky 2026-12-03): an update started by anyone but root@pam needs root for this run.
      if (plan.needsRoot) {
        if (!root?.password)
          throw new HttpError(
            400,
            "Installing updates needs root@pam: Proxmox gives every other account a login prompt on the node's console. Choose Sign in as root for this run, or Proxmox's updater window.",
          );
        if (!ctx.rootForRun) throw new HttpError(400, "This BossMox can't sign in as root for a run.");
        try {
          rootSession = await ctx.rootForRun(root.password, root.address, session.expiresAt);
        } catch (err) {
          // A refused root password leaves a trace, like a refused sign-in (R13), throttled the same way (S L7).
          const status = err instanceof HttpError || err instanceof AuthError ? err.status : 502;
          if (status !== 429 || Date.now() - lastRootLockoutLog >= 10_000) {
            if (status === 429) lastRootLockoutLog = Date.now();
            ctx.audit("root-for-run-refused", session.username, root.address, { kind, status });
          }
          throw err;
        }
      }
      const nodes: RunNode[] = plan.nodes.map((n) => ({
        name: n.name,
        install: n.install,
        restart: n.restart,
        updates: n.updates,
        phase: "waiting",
        note: null,
        keptConfig: [],
        ...(n.upgrade ? { upgrade: { ...n.upgrade } } : {}),
        ...(n.shutdown ? { shutdown: true } : {}),
        ...("restartLater" in n && n.restartLater ? { restartLater: true } : {}),
        vms: n.vms.map((v) => {
          const asked = choices[String(v.id)];
          const choice: Choice = v.self ? "move" : asked === "shutdown" ? "shutdown" : asked === "move" || asked === "eject" ? "move" : v.choice;
          return { id: v.id, name: v.name, type: v.type, choice, state: "waiting" as const, ...(choice === "move" && v.byHa ? { byHa: true as const } : {}) };
        }),
      }));
      // Everything chosen to move has to fit together, node by node.
      for (const n of nodes) {
        const moving = n.vms.filter((v) => v.choice === "move").map((v) => v.id);
        if (!moving.length || !n.restart) continue;
        const check = await planEvacuation(session.ticket, n.name, moving, undefined, {}, eject, keep, kind === "update" || kind === "restart");
        if (check.problems.length) throw new HttpError(400, `${n.name}: ${check.problems.join(" ")} Choose Shut down for it, or lower Keep free.`);
      }
      // Every check passed. Only now do the chosen discs come out, each read back before the next (R4, ADR 0045, A3).
      const ejected: string[] = [];
      // What each drive held, so the run can put it back once the VM is home (0.3.7).
      const discsOf = new Map<number, { slot: string; value: string }[]>();
      const homeOf = new Map<number, { node: string; name: string }>();
      try {
        for (const n of plan.nodes)
          for (const v of n.vms.filter((x) => eject.includes(x.id) && x.type === "qemu")) {
            const path = `/nodes/${enc(n.name)}/qemu/${v.id}`;
            const [live, pending] = await Promise.all([
              pve.get<RawConfig>(`${path}/config?current=1`, session.ticket),
              pve.get<RawPending[]>(`${path}/pending`, session.ticket).catch((): RawPending[] => []),
            ]);
            const { slots } = asEjected(live);
            const waiting = pendingDiscs(pending).filter((s) => !slots.includes(s));
            for (const slot of slots) {
              await pve.put<null>(`${path}/config`, session, discForm("", live, slot));
              discsOf.set(v.id, [...(discsOf.get(v.id) ?? []), { slot, value: String(live[slot]) }]);
              homeOf.set(v.id, { node: n.name, name: v.name });
            }
            // A disc only in a waiting change (a drive added while it runs) is dropped from that change.
            for (const slot of waiting) await pve.put<null>(`${path}/config`, session, { revert: slot });
            if (slots.length || waiting.length) {
              ctx.audit("eject", session.username, "run", { node: n.name, guest: v.id });
              ejected.push(v.name);
            }
            // Proxmox's own move check, with nothing assumed: what it lists is what a move would refuse.
            const after = await pve.get<RawPrecondition>(`${path}/migrate`, session.ticket).catch(() => null);
            const left = after ? discsStillIn(v.name, after) : `BossMox couldn't read ${v.name}'s drives back after ejecting, so it didn't start.`;
            if (left) throw new HttpError(400, `${left} Nothing was moved.`);
          }
      } catch (err) {
        // The run never started: every disc already taken out goes back in, and the message says how that went.
        const back: string[] = [];
        const out: string[] = [];
        for (const [id, discs] of discsOf) {
          const { node, name } = homeOf.get(id) ?? { node: "", name: String(id) };
          try {
            for (const d of discs) await pve.put<null>(`/nodes/${enc(node)}/qemu/${id}/config`, session, { [d.slot]: d.value });
            back.push(name);
            ctx.audit("disc-back", session.username, "run", { node, guest: id });
          } catch {
            out.push(name);
          }
        }
        const words = `${back.length ? ` The discs taken out were put back (${back.join(", ")}).` : ""}${out.length ? ` These still have their disc out: ${out.join(", ")}; Change disc on the VM's Hardware tab puts it back.` : ""}`;
        if (err instanceof HttpError) throw new HttpError(err.status, `${err.message}${words}`);
        if (!words) throw err;
        // Proxmox's own status and reason stay (a 401 still ends the session, a 403 still says so).
        if (err instanceof PveError) throw new PveError(err.status, err.message, `${err.reason ?? err.message} Nothing was moved.${words}`);
        throw new HttpError(502, `${err instanceof Error ? err.message : "Proxmox didn't answer."} Nothing was moved.${words}`);
      }
      for (const n of nodes) for (const v of n.vms) if (discsOf.has(v.id)) v.discs = discsOf.get(v.id);
      currentRun = {
        id: `run:${Date.now()}`,
        kind,
        by: session.username,
        startedAt: Date.now(),
        finishedAt: null,
        running: true,
        stop: null,
        error: null,
        current: 0,
        nodes,
        ...(keepFreePct !== undefined ? { keepFreePct } : {}),
        ...(only ? { only } : {}),
      };
      const run = currentRun;
      runState.session = session;

      moveJob.stop = null;
      saveRun(run);
      // Proxmox's task log will say root@pam; this line says who typed root's password, once the run exists (R13, S L1).
      if (rootSession && root) ctx.audit("root-for-run", session.username, root.address, { kind, ...(only ? { only } : {}) });
      started = true;
      // Renewed well inside its 2 hours, so a long run's install still has it (ADR 0045), and never past the starter's
      // own sign-in (N L4).
      const held = rootSession;
      const fresh = held
        ? setInterval(
            () => {
              if (Date.now() > held.expiresAt) wipeRoot(held);
              else void ctx.keepFresh?.(held).catch(() => {});
            },
            10 * 60 * 1000,
          )
        : null;
      void drive(run, runDeps(session, run, held))
        .catch((err: Error) => console.error("Run failed:", err.message))
        .finally(() => {
          // Dropped when the run ends (R13).
          if (fresh) clearInterval(fresh);
          if (held) wipeRoot(held);
          runState.session = null;
          ctx.jobEnded(session);
        });
      return run.id;
    } catch (err) {
      // Refused after root signed in (the room check, a disc that stayed in): the ticket goes with the refusal (S L1).
      if (rootSession && !started) {
        wipeRoot(rootSession);
        // root@pam signed in, and the run didn't start: that's recorded too (fix review F L5).
        if (root) ctx.audit("root-for-run-unused", session.username, root.address, { kind, status: err instanceof HttpError ? err.status : 500 });
      }
      throw err;
    } finally {
      runState.starting = false;
    }
  }

  /**
   * BossMox's own guest among these moves, if it's one of them (Empty this node, ADR 0044, design review M7). A guest
   * whose settings can't be read is a refusal, not a pass: it could be BossMox (rule R12).
   */
  /** BossMox's own guest among guests recorded as away, each read where it is now; null when none is. */
  async function selfAway(ticket: string, away: { id: number; name: string; type: "qemu" | "lxc"; to: string }[]): Promise<number | null> {
    // Only the ones still where BossMox left them: a stale entry (moved by hand, deleted) would refuse every time,
    // and those don't come home anyway (review 0.3.3 N M1, G M1).
    const where = new Map((await pve.get<RawResource[]>("/cluster/resources?type=vm", ticket)).map((r) => [Number(r.vmid), r.node ?? ""]));
    for (const g of away.filter((x) => where.get(x.id) === x.to)) {
      const found = await selfGuest(ticket, g.to, [{ id: g.id, name: g.name, type: g.type, target: "" }]);
      if (found) return found.id;
    }
    return null;
  }

  async function selfGuest(ticket: string, node: string, moves: Move[]): Promise<Move | null> {
    const macs = (ctx.macs ?? ownMacs)();
    for (const m of moves) {
      const config = await pve.get<RawConfig>(`/nodes/${enc(node)}/${m.type}/${m.id}/config?current=1`, ticket).catch(() => null);
      if (!config) throw new HttpError(400, `BossMox couldn't read ${m.name}'s settings, so it can't tell whether that's BossMox itself. Try again.`);
      if (isSelf(config, macs)) return m;
    }
    return null;
  }

  return {
    moveRecord,
    noteRestart,
    moveJob,
    runState,
    get currentRun() {
      return currentRun;
    },
    saveRun,
    planEvacuation,
    selfGuest,
    selfAway,
    runPlan,
    startRun,
    startMoveJob,
    busy,
    loadRollingPlan,
    readNetCheck,
    batchFor,
    downOnPurpose,
    /** A removed node's records (guests away from it, down on purpose, left off) go with it (ADR 0048). */
    forgetNode: (node: string) => {
      delete moveRecord.away[node];
      if (moveRecord.down) delete moveRecord.down[node];
      if (moveRecord.leftOff) delete moveRecord.leftOff[node];
      saveMoveRecord();
    },
    haMaintenance,
    startMaintenance,
    endMaintenance,
    restartNowView,
    followSingleMove,
    singleMove,
    restartNow,
    leftOffNow,
    startLeftOff,
    /** The steps a run takes, for tests that check one step on its own. */
    runDepsFor: (session: Session, run: Run) => runDeps(session, run, null),
  };
}
export type Jobs = ReturnType<typeof createJobs>;
