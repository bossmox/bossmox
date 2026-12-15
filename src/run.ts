/**
 * An update or restart run, driven by the BossMox server (ADR 0027). Kept in runs.json beside the settings, so any
 * browser can follow it and closing the page changes nothing. One node at a time; every step is saved as it ends.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./json-file.js";
import type { Wait } from "./reboot.js";

export type Choice = "move" | "shutdown";
export type VmState = "waiting" | "moving" | "moved" | "stopping" | "off" | "starting" | "started" | "home" | "stayed" | "failed";
export type Phase = "waiting" | "checking" | "emptying" | "installing" | "restarting" | "shuttingdown" | "upgrading" | "starting" | "returning" | "done" | "failed";

export interface RunVm {
  id: number;
  name: string;
  type: "qemu" | "lxc";
  choice: Choice;
  state: VmState;
  /** Where it is now, once it has moved. */
  on?: string;
  note?: string;
  /** Stayed because its home is another node now, not because it couldn't come back. */
  elsewhere?: boolean;
  /** Its own HA rule prefers this node: HA moves it at the restart and brings it back after, not BossMox (0.3.6 patch 3). */
  byHa?: true;
  /** Discs taken out so it could move, put back once it's home (0.3.7, ADR 0026's later item). */
  discs?: { slot: string; value: string }[];
}
export interface RunNode {
  name: string;
  install: boolean;
  restart: boolean;
  updates: number;
  phase: Phase;
  vms: RunVm[];
  note: string | null;
  /** Config files apt kept the old version of; the new one is beside each. */
  keptConfig: string[];
  /**
   * Upgraded to the next Proxmox VE major version in place of the install and restart (ADR 0042, piece 6): sources,
   * packages, checker, pins, restart and check, all by the one-node upgrade. Absent on update and restart runs.
   */
  upgrade?: { to: number; finishing: boolean; version?: string | null; kernel?: string | null };
  /** Shut down in place of the restart, and left off (ADR 0045). Only on shutdown runs. */
  shutdown?: boolean;
  /** Installed only: the restart it needs is left to a separate confirm, because BossMox runs on it (ADR 0045). */
  restartLater?: boolean;
  /** That restart was asked for: Restart now isn't offered again (review 0.3.3 N M4). */
  restartAsked?: boolean;
  /** The wait under way on this node, drawn as a bar (ADR 0051); gone once it ends. */
  wait?: Wait;
}
export interface Run {
  id: string;
  kind: "update" | "restart" | "upgrade" | "shutdown";
  by: string;
  startedAt: number;
  finishedAt: number | null;
  running: boolean;
  /** Set by Stop or sign-out: the step under way finishes and nothing new starts. */
  stop: string | null;
  error: string | null;
  current: number;
  nodes: RunNode[];
  /** Keep free for this run only, when the person chose one on its plan (ADR 0044); the saved setting is unchanged. */
  keepFreePct?: number;
  /** The one node a one-node update or upgrade was for, so Start again asks for the same (review 0.3.3 G L4). */
  only?: string;
}

/** What one person may see of the cluster: everything, or only the nodes and guests Proxmox shows them. */
export interface Viewer {
  full: boolean;
  nodes: Set<string>;
  guests: Set<number>;
}
const HIDDEN = "Someone else";

/**
 * A run as this person may see it (review S6). Someone who can change the cluster, or who started it, sees all of
 * it. Anyone else sees only the nodes and guests Proxmox already shows them, and no names they couldn't see: not
 * who started it, and not the error or node notes, which can name hidden guests.
 */
export function runFor(run: Run | null, who: Viewer): Run | null {
  if (!run || who.full) return run;
  // An allowed list, field by field (rule R11): anything added to a run later stays hidden here until chosen on purpose.
  const shown = run.nodes.filter((n) => who.nodes.has(n.name));
  // A run on nodes this account can't see isn't theirs to know about (R11, 0.3.5 review round 2).
  if (!shown.length) return null;
  return {
    id: run.id,
    kind: run.kind,
    by: HIDDEN,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    running: run.running,
    ...(run.only && who.nodes.has(run.only) ? { only: run.only } : {}),
    // Who pressed Stop is a username too (review 2, S6).
    stop: run.stop ? "Someone pressed Stop." : null,
    error: run.error ? "It stopped before finishing." : null,
    // The running node's place among the nodes this person sees, so "node X of Y", the steps and the Stop words name
    // the right one; -1 while it's one they can't see, so none of theirs is shown as busy (review 0.3.3 G L2).
    current: (() => {
      const at = run.nodes[run.current];
      if (!at) return shown.length;
      return who.nodes.has(at.name) ? shown.indexOf(at) : -1;
    })(),
    nodes: shown.map((n) => ({
      name: n.name,
      install: n.install,
      restart: n.restart,
      updates: n.updates,
      phase: n.phase,
      note: null,
      keptConfig: n.keptConfig,
      ...(n.upgrade ? { upgrade: { to: n.upgrade.to, finishing: n.upgrade.finishing, version: n.upgrade.version, kernel: n.upgrade.kernel } } : {}),
      ...(n.shutdown ? { shutdown: true } : {}),
      ...(n.restartLater ? { restartLater: true } : {}),
      ...(n.restartAsked ? { restartAsked: true } : {}),
      // Times only: a wait names no guest and no other node.
      ...(n.wait ? { wait: { what: n.wait.what, since: n.wait.since, expectMs: n.wait.expectMs, limitMs: n.wait.limitMs } } : {}),
      // Where a guest went can be a node this person can't see; its note can name one. "elsewhere" names nothing: it
      // keeps the page from counting a guest whose home is another node now as away (0.3.5 review).
      vms: n.vms
        .filter((v) => who.guests.has(v.id))
        .map((v) => ({
          id: v.id,
          name: v.name,
          type: v.type,
          choice: v.choice,
          state: v.state,
          ...(v.on && who.nodes.has(v.on) ? { on: v.on } : {}),
          ...(v.elsewhere ? { elsewhere: true } : {}),
          ...(v.byHa ? { byHa: true } : {}),
        })),
    })),
  };
}

export const runsPath = (settingsFile: string) => path.join(path.dirname(settingsFile), "runs.json");

/** A run that was going when BossMox stopped isn't going any more, and doesn't pick itself back up. */
export function readRun(file: string): Run | null {
  try {
    const run = JSON.parse(readFileSync(file, "utf8")) as Run;
    if (!run || !Array.isArray(run.nodes)) return null;
    if (run.running) {
      const at = run.nodes[run.current];
      run.running = false;
      run.finishedAt = Date.now();
      run.error = `BossMox restarted during the run${at ? `, while ${at.name} was ${at.phase}` : ""}. Nothing more was done. Check that node, then start again if needed.`;
      if (at && at.phase !== "done") at.phase = "failed";
      // No wait goes on once the run has stopped (0.3.5 review).
      for (const n of run.nodes) delete n.wait;
      // A guest caught halfway is shown as that, never left "Moving" for good (ADR 0045, A5).
      for (const n of run.nodes)
        for (const vm of n.vms)
          if (vm.state === "moving" || vm.state === "stopping" || vm.state === "starting") {
            vm.note = `BossMox restarted while it was ${vm.state}: check where it is`;
            vm.state = "failed";
          }
    }
    return run;
  } catch {
    return null;
  }
}

export function writeRun(file: string, run: Run) {
  writeJsonAtomic(file, run);
}

export interface InstallResult {
  exitCode: number;
  keptConfig: string[];
  /** Updates still waiting after the install, or null if BossMox couldn't read them. */
  left: number | null;
}
export interface MoveOffResult {
  went: Record<number, string>;
  error: string | null;
}
export interface UpgradeResult {
  /** The node was asked to restart. Before that, a failure leaves it running as it was. */
  restarted: boolean;
  /**
   * The new version's packages began installing (or a node was being finished). From then the node is part way between
   * versions even if it never restarted, so what was shut down for it stays off (design review 2026-11-19).
   */
  packagesTouched: boolean;
  error: string | null;
  keptConfig: string[];
  version: string | null;
  kernel: string | null;
}
/** What a run needs from Proxmox and the move job, passed in so the run is tested without either. */
export interface RunDeps {
  stopped(): string | null;
  /** Puts a VM's ejected discs back in their drives, each only where the drive is still empty. */
  discsBack(node: string, vm: RunVm): Promise<void>;
  save(run: Run): void;
  wait(ms: number): Promise<void>;
  /** Why the cluster or this node isn't ready right now, or null. */
  notReady(node: string): Promise<string | null>;
  /** The guests running on the node right now. */
  runningOn(node: string): Promise<{ id: number; name: string; type: "qemu" | "lxc" }[]>;
  shutdown(node: string, vm: RunVm): Promise<void>;
  /**
   * Moves these VMs off the node, in batches. Resolves with where each one is now that's no longer on the node,
   * whoever moved it, and why the moves ended early if they did. One missing from `went` is still on the node.
   * Rejects only when it can't tell.
   */
  moveOff(node: string, ids: number[], arrived?: (id: number, on: string) => void, haLater?: number[]): Promise<MoveOffResult>;
  install(node: string): Promise<InstallResult>;
  /** `onWait` hears each wait as it begins: the restart, then HA letting the node back (ADR 0051). */
  restart(node: string, onWait: (w: Wait) => void): Promise<void>;
  /**
   * Shuts the node down and resolves once the cluster lists it offline (ADR 0045). Only shutdown runs ask for it.
   * `asked` runs once Proxmox has taken the request, so a refused one leaves the node on and its guests are started again.
   */
  powerOff?(node: string, asked: () => void, onWait: (w: Wait) => void): Promise<void>;
  /** Upgrades the node to the next major version, switching its sources first. Only upgrade runs ask for it. */
  upgrade?(node: string): Promise<UpgradeResult>;
  start(node: string, vm: RunVm): Promise<void>;
  /**
   * Brings this node's moved VMs home. Resolves with each of `ids` that isn't home afterwards: where it is, and why.
   * `elsewhere` marks one whose home is another node by now, so it isn't waiting to come back here.
   */
  moveHome(node: string, ids: number[]): Promise<Record<number, { on: string; why: string; elsewhere?: boolean }>>;
  /**
   * Read right before a restart that leaves guests to HA (0.3.6 patch 3): why HA won't move them now, or null when its
   * shutdown policy is still Migrate and each still has a node HA can send it to (review L6). Under any other policy
   * HA would stop or freeze them with the node.
   */
  haWillMove(node: string, guests: { id: number; name: string; type: "qemu" | "lxc" }[]): Promise<string | null>;
  /** After that restart: waits for HA to bring them back, and resolves with each of `ids` that isn't back, where it is and why. */
  haReturn(node: string, ids: number[]): Promise<Record<number, { on: string; why: string }>>;
}

const READY_WAIT_MS = 3 * 60 * 1000;
/** Guests a restart leaves to HA: chosen to move, and planned for HA to move (0.3.6 patch 3). */
const leftToHa = (node: RunNode) => node.vms.filter((v) => v.choice === "move" && v.byHa);
const plain = (err: unknown) => (err instanceof Error && err.message ? err.message : "BossMox lost contact with Proxmox.");

/** Records each wait on the node as it begins, so every browser draws the same bar (ADR 0051). */
const waiting = (run: Run, deps: RunDeps, node: RunNode) => (w: Wait) => {
  node.wait = w;
  deps.save(run);
};

/** One phase of a node. It begins only if nobody pressed Stop, unless it finishes something already under way. */
async function step(run: Run, deps: RunDeps, node: RunNode, phase: Phase, work: () => Promise<void>, finishes = false) {
  const stop = deps.stopped();
  if (stop && !finishes) throw new StopError(stop);
  node.phase = phase;
  deps.save(run);
  await work();
  deps.save(run);
}
class StopError extends Error {}

/** Marks a VM moved the moment it lands, so the run shows it then, not when its batch ends (ADR 0045, A5). */
const landed = (run: Run, deps: RunDeps, vms: RunVm[]) => (id: number, on: string) => {
  const vm = vms.find((v) => v.id === id);
  if (!vm) return;
  vm.state = "moved";
  vm.on = on;
  deps.save(run);
};

/**
 * Read again right before the restart or upgrade: a guest may have arrived during the moves or the install (#49).
 * Anything running there that wasn't shut down for it is moved off; one that won't move stops the node here.
 */
async function moveLate(run: Run, deps: RunDeps, node: RunNode, done: "restarted" | "upgraded" | "shut down") {
  // One left to HA is meant to be here until the restart.
  const late = (await deps.runningOn(node.name)).filter((g) => !node.vms.some((v) => v.id === g.id && (v.state === "off" || (v.choice === "move" && v.byHa))));
  if (!late.length) return;
  for (const g of late) if (!node.vms.some((v) => v.id === g.id)) node.vms.push({ ...g, choice: "move", state: "waiting", note: "arrived during the run" });
  const lateVms = node.vms.filter((v) => late.some((g) => g.id === v.id));
  for (const vm of lateVms) vm.state = "moving";
  deps.save(run);
  const result = await deps.moveOff(
    node.name,
    lateVms.map((v) => v.id),
    landed(run, deps, lateVms),
    leftToHa(node).map((v) => v.id),
  );
  for (const vm of lateVms) {
    const on = result.went[vm.id];
    if (on) {
      vm.state = "moved";
      vm.on = on;
    } else {
      vm.state = "failed";
      vm.note = `still on ${node.name}`;
    }
  }
  const left = lateVms.filter((v) => v.state === "failed");
  if (left.length) throw new Error(`${left.map((v) => v.name).join(", ")} arrived on ${node.name} during the run and didn't move off, so it wasn't ${done}.`);
}

/** Drives the run to its end. Never throws: how it ended is written on the run. */
export async function drive(run: Run, deps: RunDeps): Promise<void> {
  run.running = true;
  deps.save(run);
  try {
    for (; run.current < run.nodes.length; run.current++) {
      const node = run.nodes[run.current] as RunNode;
      // Set the moment the reboot is asked for. Before that, ending the node starts again what was shut down (review 2).
      let rebootAsked = false;
      let packagesTouched = false;
      try {
        await step(run, deps, node, "checking", async () => {
          // A node that just came back can look busy or absent for a moment.
          for (const until = Date.now() + READY_WAIT_MS; ; await deps.wait(5000)) {
            const why = await deps.notReady(node.name);
            if (!why) return;
            if (Date.now() > until) throw new Error(why);
          }
        });
        // The list made at the start is out of date by now: a guest that stayed away from an earlier node may be
        // running here. Live 2026-11-11 one did, and went down with the restart. Anything new here is moved off.
        const here = node.restart ? await deps.runningOn(node.name) : [];
        for (const g of here) {
          if (!node.vms.some((v) => v.id === g.id)) node.vms.push({ ...g, choice: "move", state: "waiting", note: "arrived during the run" });
        }
        const running = new Set(here.map((g) => g.id));
        for (const v of node.vms) if (v.choice === "shutdown" && v.state === "waiting" && !running.has(v.id)) v.note = "wasn't running here at its turn";
        if (node.restart && node.vms.length) {
          await step(run, deps, node, "emptying", async () => {
            // One chosen to shut down that isn't running here any more is left alone.
            for (const vm of node.vms.filter((v) => v.choice === "shutdown" && running.has(v.id))) {
              vm.state = "stopping";
              deps.save(run);
              try {
                await deps.shutdown(node.name, vm);
              } catch (err) {
                vm.state = "failed";
                vm.note = plain(err);
                throw new Error(`${vm.name} didn't shut down: ${plain(err)}`);
              }
              vm.state = "off";
              deps.save(run);
            }
            const moving = node.vms.filter((v) => v.choice === "move" && !v.byHa);
            if (!moving.length) return;
            for (const vm of moving) vm.state = "moving";
            deps.save(run);
            let result: MoveOffResult;
            try {
              // The room HA's guests will need at the restart is kept while the others move (review M2).
              result = await deps.moveOff(
                node.name,
                moving.map((v) => v.id),
                landed(run, deps, moving),
                leftToHa(node).map((v) => v.id),
              );
            } catch (err) {
              for (const vm of moving) vm.state = "failed";
              throw err;
            }
            for (const vm of moving) {
              const on = result.went[vm.id];
              if (on) {
                vm.state = "moved";
                vm.on = on;
              } else {
                // Stopped or failed partway: the ones not reached yet are simply still here, running.
                vm.state = result.error ? "waiting" : "failed";
                vm.note = `still on ${node.name}`;
              }
            }
            if (result.error) throw run.stop ? new StopError(run.stop) : new Error(result.error);
            // Never restart a node with a VM on it that was meant to be moved off.
            const left = moving.filter((v) => v.state === "failed");
            if (left.length) throw new Error(`${left.map((v) => v.name).join(", ")} didn't move off ${node.name}, so it wasn't updated or restarted.`);
          });
        }
        if (node.upgrade) {
          const up = node.upgrade;
          // Stop is honoured before it begins, never inside: the packages and the restart run to their end (ADR 0042).
          await step(run, deps, node, "upgrading", async () => {
            await moveLate(run, deps, node, "upgraded");
            if (!deps.upgrade) throw new Error("This BossMox can't upgrade nodes.");
            const r = await deps.upgrade(node.name);
            rebootAsked = r.restarted;
            packagesTouched = r.packagesTouched;
            node.keptConfig = r.keptConfig;
            up.version = r.version;
            up.kernel = r.kernel;
            if (r.error) throw new Error(r.error);
          });
        }
        if (node.install && !node.upgrade) {
          await step(run, deps, node, "installing", async () => {
            const r = await deps.install(node.name);
            node.keptConfig = r.keptConfig;
            if (r.exitCode !== 0) throw new Error(`The install on ${node.name} ended with an error (apt exit code ${r.exitCode}), so it wasn't restarted.`);
            if (r.left === null) throw new Error(`BossMox couldn't confirm the updates installed on ${node.name}, so it wasn't restarted.`);
            if (r.left > 0) throw new Error(`${r.left} ${r.left === 1 ? "update is" : "updates are"} still waiting on ${node.name} after the install, so it wasn't restarted.`);
          });
        }
        if (node.shutdown) {
          // Nothing comes home and nothing starts: the node stays off, and what was shut down stays off with it.
          await step(run, deps, node, "shuttingdown", async () => {
            await moveLate(run, deps, node, "shut down");
            if (!deps.powerOff) throw new Error("This BossMox can't shut nodes down.");
            try {
              await deps.powerOff(
                node.name,
                () => {
                  rebootAsked = true;
                },
                waiting(run, deps, node),
              );
            } finally {
              delete node.wait;
            }
          });
          for (const vm of node.vms.filter((v) => v.state === "off")) vm.note = `off with ${node.name}: start it once the node is back`;
          node.phase = "done";
          node.note = `${node.name} is off.${node.vms.some((v) => v.state === "moved") ? " The guests that moved stay where they went: once it's on again, Move everything back on its Overview brings them home." : ""}`;
          deps.save(run);
          continue;
        }
        if (node.restart) {
          if (!node.upgrade)
            await step(run, deps, node, "restarting", async () => {
              await moveLate(run, deps, node, "restarted");
              // HA moves these at the restart only under its Migrate policy, so it's read again right before (0.3.6 patch 3).
              // Only here, not on the upgrade path: plans leave guests to HA only for update and restart runs (round 2 M2).
              if (leftToHa(node).length) {
                const why = await deps.haWillMove(node.name, leftToHa(node));
                if (why) throw new Error(why);
              }
              rebootAsked = true;
              try {
                await deps.restart(node.name, waiting(run, deps, node));
              } finally {
                delete node.wait;
              }
            });
          // Starting what was shut down finishes this node's restart, so Stop doesn't skip it (#44).
          await step(
            run,
            deps,
            node,
            "starting",
            async () => {
              for (const vm of node.vms.filter((v) => v.state === "off")) {
                vm.state = "starting";
                deps.save(run);
                try {
                  await deps.start(node.name, vm);
                  vm.state = "started";
                } catch (err) {
                  vm.state = "failed";
                  vm.note = `didn't start: ${plain(err)}`;
                }
                deps.save(run);
              }
            },
            true,
          );
          if (node.vms.some((v) => v.state === "moved") || leftToHa(node).length) {
            await step(run, deps, node, "returning", async () => {
              // HA brings these home itself once it lets the node back: BossMox waits and reads where they are.
              const byHa = leftToHa(node);
              if (byHa.length) {
                const away = await deps.haReturn(
                  node.name,
                  byHa.map((v) => v.id),
                );
                for (const vm of byHa) {
                  const a = away[vm.id];
                  if (a) {
                    vm.state = "stayed";
                    vm.on = a.on;
                    vm.note = a.why;
                  } else {
                    vm.state = "home";
                    delete vm.on;
                  }
                }
                deps.save(run);
              }
              const moved = node.vms.filter((v) => v.state === "moved");
              if (!moved.length) return;
              const stayed = await deps.moveHome(
                node.name,
                moved.map((v) => v.id),
              );
              for (const vm of moved) {
                const away = stayed[vm.id];
                if (away) {
                  vm.state = "stayed";
                  vm.on = away.on;
                  vm.note = away.why;
                  if (away.elsewhere) vm.elsewhere = true;
                } else {
                  vm.state = "home";
                  delete vm.on;
                }
              }
            });
          }
        }
        // Discs taken out for the move go back once the VM is home; one not home keeps its drive empty, and says so.
        for (const vm of node.vms.filter((v) => v.discs?.length && (v.state === "home" || v.state === "started" || v.state === "waiting"))) {
          try {
            await deps.discsBack(node.name, vm);
            delete vm.discs;
          } catch (err) {
            // Added to what the VM's line already says, not in place of it.
            vm.note = [vm.note, `its disc wasn't put back: ${plain(err)}`].filter(Boolean).join("; ");
          }
          deps.save(run);
        }
        node.phase = "done";
        if (node.restartLater) {
          node.note = `Installed. ${node.name} needs a restart to finish, and BossMox runs on it with no other node to move to, so the restart is yours to start: BossMox goes away for about two minutes and comes back by itself.`;
          deps.save(run);
          continue;
        }
        const failed = node.vms.filter((v) => v.state === "failed").map((v) => v.name);
        // Guests that couldn't come home are said here too, so "done" never reads as all home (lab 2026-12-11).
        const stayed = node.vms.filter((v) => v.state === "stayed" && !v.elsewhere && !v.byHa).map((v) => v.name);
        // HA brings its own back; Move everything back doesn't know about them (review L5).
        const haAway = node.vms.filter((v) => v.state === "stayed" && v.byHa).map((v) => v.name);
        const discsOut = node.vms.filter((v) => v.discs?.length).map((v) => `${v.name} (${(v.discs ?? []).map((d) => d.slot).join(", ")})`);
        const missing = [
          failed.length ? `not everything started: ${failed.join(", ")}.` : "",
          discsOut.length ? `the discs taken out for the move are still out: ${discsOut.join(", ")}. Change disc on the VM's Hardware tab puts one back.` : "",
          stayed.length ? `not home yet: ${stayed.join(", ")}. Move everything back on ${node.name}'s Overview brings ${stayed.length === 1 ? "it" : "them"} home.` : "",
          haAway.length
            ? `HA hasn't brought ${haAway.join(", ")} back yet. Its HA rule brings ${haAway.length === 1 ? "it" : "them"} home by itself; Proxmox's HA status shows where ${haAway.length === 1 ? "it is" : "they are"}.`
            : "",
        ].filter(Boolean);
        node.note = missing.length ? `Done, but ${missing.join(" And ")}` : null;
        deps.save(run);
      } catch (err) {
        // Ended before the restart: start again what was shut down for it, so nothing stays off for a restart
        // that never came. (Live 2026-11-11, Stop during emptying left a container off.)
        // Restarted for an upgrade that then didn't pass its checks: what was shut down stays off until someone has
        // looked at the node, and each says so.
        if (node.phase === "upgrading" && rebootAsked)
          for (const vm of node.vms.filter((v) => v.state === "off")) vm.note = `still off: ${node.name} restarted but didn't pass its checks; start it once the node looks right`;
        // Asked to switch off, but not seen off: what was shut down for it stays off, and says why (review 0.3.3 N L5).
        else if (node.phase === "shuttingdown" && rebootAsked)
          for (const vm of node.vms.filter((v) => v.state === "off")) vm.note = `still off: ${node.name} was asked to shut down; start it once the node is back`;
        // Packages part way to the new version, no restart: the node isn't as it was, so nothing starts on it by itself.
        else if (node.phase === "upgrading" && packagesTouched)
          for (const vm of node.vms.filter((v) => v.state === "off"))
            vm.note = `still off: the upgrade of ${node.name} stopped after its packages began installing; start it once the node looks right`;
        if (
          node.phase === "emptying" ||
          node.phase === "installing" ||
          (node.phase === "restarting" && !rebootAsked) ||
          (node.phase === "shuttingdown" && !rebootAsked) ||
          (node.phase === "upgrading" && !rebootAsked && !packagesTouched)
        ) {
          for (const vm of node.vms.filter((v) => v.state === "off")) {
            try {
              await deps.start(node.name, vm);
              vm.state = "started";
              vm.note = `started again: ${node.name} wasn't restarted`;
            } catch (e) {
              vm.state = "failed";
              vm.note = `didn't start again: ${plain(e)}`;
            }
            deps.save(run);
          }
        }
        if (err instanceof StopError) {
          run.error = `Stopped: ${err.message} ${node.phase === "checking" ? `${node.name} wasn't touched.` : `${node.name} stopped after ${node.phase}.`}`;
          if (node.phase === "checking") node.phase = "waiting";
        } else {
          node.phase = "failed";
          node.note = plain(err);
          run.error = `${node.name}: ${plain(err)}`;
        }
        deps.save(run);
        break;
      }
    }
    // A run that stopped or failed: discs taken out on nodes it didn't finish go back into the VMs still on their own
    // node, and the run's message lists any still out (review 0.3.7). A finished node already did this above.
    if (run.error) {
      const stillOut: string[] = [];
      for (const node of run.nodes.filter((n) => n.phase !== "done"))
        for (const vm of node.vms.filter((v) => v.discs?.length)) {
          if (vm.state === "waiting" || vm.state === "home" || vm.state === "started" || vm.state === "off" || (vm.state === "failed" && !vm.on)) {
            try {
              await deps.discsBack(node.name, vm);
              delete vm.discs;
              deps.save(run);
              continue;
            } catch (err) {
              vm.note = [vm.note, `its disc wasn't put back: ${plain(err)}`].filter(Boolean).join("; ");
            }
          }
          stillOut.push(`${vm.name} (${(vm.discs ?? []).map((d) => d.slot).join(", ")})`);
        }
      if (stillOut.length) run.error += ` The discs taken out for the move are still out: ${stillOut.join(", ")}. Change disc on the VM's Hardware tab puts one back.`;
      deps.save(run);
    }
  } finally {
    run.running = false;
    run.finishedAt = Date.now();
    deps.save(run);
  }
}
