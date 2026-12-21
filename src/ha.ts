/**
 * Keep this guest running (ADR 0036): Proxmox HA for one guest, with every requirement checked first, a plain warning
 * about the restarts HA can make that weren't needed, and a way back for a guest HA gave up on.
 */
import type { Session } from "./auth.js";
import type { NetCheck } from "./cluster-net.js";
import { HttpError } from "./http-error.js";
import type { RawConfig, RawResource } from "./model.js";
import { type PveClient, PveError } from "./pve.js";
import type { HeartbeatState } from "./redundancy.js";
import { tieBreakerVotes, type RawTask } from "./server-detail.js";

export interface HaProblem {
  text: string;
  /** A fix BossMox already has: take the disc out, or move the disk to storage every node shares (ADR 0049). */
  fix?: "eject" | "move";
  /** The disk to move, for the move fix. */
  slot?: string;
}

const QEMU_DISK = /^(scsi|virtio|sata|ide)\d+$|^(efidisk|tpmstate)0$/;
const LXC_DISK = /^rootfs$|^mp\d+$/;
const MOVABLE = /^(scsi|virtio|sata|ide)\d+$|^rootfs$|^mp\d+$/;

/** Every disk and disc must be on storage every node can reach; a disc on a node's own storage can be ejected. */
export function diskProblems(type: "qemu" | "lxc", config: RawConfig, shared: Set<string>, node: string): HaProblem[] {
  const out: HaProblem[] = [];
  for (const [slot, raw] of Object.entries(config)) {
    if (!(type === "qemu" ? QEMU_DISK : LXC_DISK).test(slot)) continue;
    const value = String(raw ?? "");
    const vol = value.split(",")[0] ?? "";
    if (!vol || vol === "none" || value.includes("cloudinit")) continue;
    const cdrom = value.includes("media=cdrom");
    if (!vol.includes(":")) {
      // A container mount point given as a path is a folder on this node.
      out.push({ text: `${slot} is a folder on ${node} itself, which no other node has.` });
      continue;
    }
    const storage = vol.split(":")[0] as string;
    if (shared.has(storage)) continue;
    if (cdrom) out.push({ text: `The disc ${vol.split(/[:/]/).pop()} is on ${storage}, which only ${node} has. Take it out first.`, fix: "eject" });
    else {
      const text = `Its disk ${slot} is on ${storage}, which only ${node} has. HA needs every disk on storage all the nodes share.`;
      // Firmware and TPM disks aren't on the Hardware tab, so only ordinary disks get the button.
      out.push(MOVABLE.test(slot) ? { text, fix: "move", slot } : { text });
    }
  }
  return out;
}

/** HA needs a majority left when one node fails: three votes, or two nodes and a working tie-breaker. */
export function voteProblem(votes: number, nodes: number): HaProblem | null {
  if (nodes < 2) return { text: "HA needs a cluster: with one node, there's nowhere else to start it." };
  if (votes >= 3) return null;
  return { text: `This cluster has only ${votes} votes. When one node fails, the other loses its majority and can't start anything, so HA can't help. A tie-breaker gives it a third vote.` };
}

/**
 * The first time HA is turned on: what fencing is, aimed at the restarts that weren't needed (Rocky, 2026-11-12: "the
 * problem we ran into though was that the server restarted on another host when it didn't need to"), and what this
 * cluster has against them.
 */
export function fencingWarnings(heartbeat: HeartbeatState | null, net: NetCheck | null): { lines: string[]; safe: boolean } {
  const lines: string[] = [];
  if (heartbeat?.state === "offer")
    lines.push(
      `The heartbeat has one network. If that network has a hiccup, HA can restart guests that didn't need it. Give it a backup network first: every node has ${heartbeat.network} on a second port (Settings, Redundancy).`,
    );
  else if (heartbeat?.state === "no-port")
    lines.push("The heartbeat has one network, and not every node has a second port for a backup. If that network has a hiccup, HA can restart guests that didn't need it.");
  else if (heartbeat?.state === "unknown") lines.push(`BossMox can't tell whether the heartbeat has a backup network: ${heartbeat.why}`);
  if (net?.known && net.shared)
    lines.push(`VM moves run on ${net.moveNet}, the heartbeat's only network. Moves can fill it, and that's what restarted guests that didn't need it on 2026-11-10. Health check has the fix.`);
  const safe = heartbeat?.state === "backed-up" && !(net?.known && net.shared);
  if (safe) lines.push("The heartbeat has a backup network, and moves don't share its only one. That's what keeps HA from restarting guests that didn't need it.");
  return { lines, safe };
}

export interface HaCheck {
  id: number;
  type: "qemu" | "lxc";
  name: string;
  node: string;
  running: boolean;
  /** HA's state when it already manages this guest. */
  state: string | null;
  problems: HaProblem[];
  /** No guest is protected yet: turning this on arms fencing on every node. */
  firstTime: boolean;
  warnings: string[];
  safe: boolean;
}

export interface HaDeps {
  pve: PveClient;
  /** Proxmox's migrate precheck and BossMox's placement for one guest: why it couldn't go anywhere, if so. */
  cantMove: (ticket: string, node: string, id: number) => Promise<string | null>;
  heartbeat: (session: Session) => Promise<HeartbeatState | null>;
  netCheck: (ticket: string) => Promise<NetCheck | null>;
  audit: (event: string, who: string, detail: Record<string, string | number>) => void;
  wait: (ms: number) => Promise<void>;
  /** The node's root console, for Proxmox's own pct unlock: the container config call can't clear a lock (ADR 0044). */
  console?: (node: string, session: Session, line: string) => Promise<{ exitCode: number | null; output: string }>;
  /**
   * A BossMox run, move or node upgrade that's going or starting, if any: Fix this waits for it, so HA doesn't start a
   * guest on a node about to restart, or clear a lock BossMox's own move holds (review 0.3.2).
   */
  busy?: () => string | null;
}

const sidOf = (type: "qemu" | "lxc", id: number) => `${type === "lxc" ? "ct" : "vm"}:${id}`;

/**
 * The only locks BossMox clears: ones a backup, move or snapshot task leaves behind when it stops part way. The others
 * mean something is half done (a guest being created, deleted or cloned, a disk being changed or mounted, memory being
 * saved) and clearing them could damage the guest (review 0.3.2, Gemini H1).
 */
export const CLEARABLE_LOCKS = new Set(["backup", "migrate", "snapshot", "snapshot-delete"]);

export function createHa(deps: HaDeps) {
  const { pve } = deps;

  async function guest(ticket: string, id: number) {
    const all = await pve.get<RawResource[]>("/cluster/resources?type=vm", ticket);
    const r = all.find((x) => Number(x.vmid) === id);
    if (!r?.node) throw new HttpError(404, "That guest isn't there anymore.");
    return { r, type: r.type === "lxc" ? ("lxc" as const) : ("qemu" as const), node: r.node };
  }

  /** Everything the switch needs, read fresh. */
  async function check(session: Session, id: number): Promise<HaCheck> {
    const t = session.ticket;
    const { r, type, node } = await guest(t, id);
    const [config, storages, members, qdevice, resources] = await Promise.all([
      pve.get<RawConfig>(`/nodes/${encodeURIComponent(node)}/${type}/${id}/config`, t),
      pve.get<RawResource[]>("/cluster/resources?type=storage", t),
      pve.get<{ quorum_votes?: string | number }[]>("/cluster/config/nodes", t).catch(() => []),
      pve.get<{ State?: string }>("/cluster/config/qdevice", t).catch(() => null),
      pve.get<{ sid?: string }[]>("/cluster/ha/resources", t),
    ]);
    const shared = new Set(storages.filter((s) => s.node === node && s.shared === 1).map((s) => s.storage ?? ""));
    const votes = members.reduce((a, m) => a + Number(m.quorum_votes ?? 1), 0) + (qdevice && tieBreakerVotes(qdevice) ? 1 : 0);
    const problems: HaProblem[] = [];
    const vote = voteProblem(votes, members.length);
    if (vote) problems.push(vote);
    problems.push(...diskProblems(type, config, shared, node));
    // Where it could go, once its disks are fine: a disk problem would only be said twice.
    if (!problems.length) {
      const why = await deps.cantMove(t, node, id).catch((err: unknown) => {
        // A sign-in that ran out signs out; anything else in plain words, never a connection error's address.
        if (err instanceof PveError && err.status === 401) throw err;
        return err instanceof HttpError ? `BossMox couldn't check where it could go: ${err.message}` : "BossMox couldn't check where it could go.";
      });
      if (why) problems.push({ text: why });
    }
    const firstTime = !resources.some((x) => /^(vm|ct):/.test(x.sid ?? ""));
    const { lines, safe } = firstTime ? fencingWarnings(await deps.heartbeat(session).catch(() => null), await deps.netCheck(t).catch(() => null)) : { lines: [], safe: true };
    return { id, type, name: r.name ?? `VM ${id}`, node, running: r.status === "running" || r.status === "paused", state: r.hastate ?? null, problems, firstTime, warnings: lines, safe };
  }

  async function protect(session: Session, id: number) {
    const c = await check(session, id);
    if (c.state) throw new HttpError(400, `${c.name} is already protected.`);
    if (c.problems.length) throw new HttpError(400, (c.problems[0] as HaProblem).text);
    await pve.post<null>("/cluster/ha/resources", session, { sid: sidOf(c.type, id), state: "started" });
    deps.audit("ha-protect", session.username, { guest: id });
  }

  async function unprotect(session: Session, id: number) {
    const { type } = await guest(session.ticket, id);
    await pve.delete<null>(`/cluster/ha/resources/${encodeURIComponent(sidOf(type, id))}`, session);
    deps.audit("ha-unprotect", session.username, { guest: id });
  }

  /**
   * Nothing may still be holding the guest's lock: a Proxmox task naming it on any node, a backup on its node (a whole
   * backup job's task may not name each guest), or a BossMox run or move that includes it. A task list that can't be
   * read is a refusal (design review H2, rule R12).
   */
  async function notHeld(session: Session, node: string, id: number, name: string) {
    const [cluster, local, nodes] = await Promise.all([
      pve.get<RawTask[]>("/cluster/tasks", session.ticket).catch(() => null),
      // The node's own list of what runs now: the cluster's list can lag by a few seconds.
      pve.get<RawTask[]>(`/nodes/${encodeURIComponent(node)}/tasks?source=active`, session.ticket).catch(() => null),
      pve.get<RawResource[]>("/cluster/resources?type=node", session.ticket).catch(() => null),
    ]);
    if (!cluster || !local || !nodes) throw new HttpError(503, `BossMox couldn't read Proxmox's task lists, so it can't tell whether something is still using ${name}. Try again.`);
    // An offline node's tasks may be missing from the list, so the list can't vouch for anything (rule R12).
    const off = nodes.filter((n) => n.status !== "online").map((n) => n.node);
    if (off.length)
      throw new HttpError(
        409,
        `${off.join(", ")} ${off.length === 1 ? "is" : "are"} offline, so BossMox can't see every task that might hold ${name}'s lock. Try again once ${off.length === 1 ? "it's" : "they're"} back.`,
      );
    const running = [...cluster.filter((t) => !t.endtime && t.status !== "OK"), ...local];
    const own = running.find((t) => t.id === String(id));
    if (own) throw new HttpError(409, `A Proxmox task for ${name} is still running (${own.type ?? "a task"}). Its lock is in use; wait for it to finish.`);
    if (running.some((t) => t.type === "vzdump" && t.upid.startsWith(`UPID:${node}:`)))
      throw new HttpError(409, `A backup is running on ${node}. It may be holding ${name}'s lock; wait for it to finish.`);
  }

  /** One Fix this per guest at a time: two at once would unlock and set HA states over each other. */
  const fixing = new Set<number>();

  /**
   * A guest HA gave up on: unlock it if it's locked, then disabled and started again under HA. The person confirms the
   * lock they saw; a different one now is refused (ADR 0044).
   */
  async function recover(session: Session, id: number, sawLock = "") {
    const bossmox = deps.busy?.();
    if (bossmox) throw new HttpError(409, `${bossmox} is going. Use Fix this once it has finished.`);
    if (fixing.has(id)) throw new HttpError(409, "Fix this is already working on that guest.");
    fixing.add(id);
    try {
      await recoverOne(session, id, sawLock);
    } finally {
      fixing.delete(id);
    }
  }

  async function recoverOne(session: Session, id: number, sawLock: string) {
    const { r, type, node } = await guest(session.ticket, id);
    const name = r.name ?? String(id);
    if (r.hastate !== "error") throw new HttpError(400, `HA hasn't given up on ${name}.`);
    const path = `/nodes/${encodeURIComponent(node)}/${type}/${id}/config`;
    const config = await pve.get<RawConfig>(path, session.ticket);
    if (config.lock) {
      const lock = String(config.lock);
      if (session.username !== "root@pam") throw new HttpError(403, `${name} is locked (${lock}). Only root@pam can clear a lock: sign in as root@pam and use Fix this again.`);
      if (sawLock !== lock) throw new HttpError(409, `${name} is locked (${lock}). Look at what holds it, then confirm that lock to clear it.`);
      // A hibernated VM keeps its memory on disk under this lock; starting it resumes it, clearing the lock could lose that.
      if (lock === "suspended") throw new HttpError(409, `${name} is hibernated. Start it to resume it; BossMox won't clear that lock, which could lose its saved memory.`);
      if (!CLEARABLE_LOCKS.has(lock))
        throw new HttpError(
          409,
          `${name} is locked (${lock}): something was half done to it. BossMox only clears locks a stopped backup, move or snapshot leaves behind, so this one needs checking in Proxmox first.`,
        );
      await notHeld(session, node, id, name);
      if (type === "qemu") await pve.put<null>(path, session, { delete: "lock", skiplock: "1" });
      else {
        if (!deps.console) throw new HttpError(400, "This BossMox can't unlock containers.");
        // Proxmox's own command, with a guest number checked as a whole number; nothing else reaches the line (rule R2).
        const out = await deps.console(node, session, `pct unlock ${Number(id)}`);
        if (out.exitCode !== 0) throw new HttpError(502, `Proxmox didn't unlock ${name} (exit code ${out.exitCode ?? "unknown"}).`);
      }
      // Said only once Proxmox shows it (rule R4).
      const after = await pve.get<RawConfig>(path, session.ticket);
      if (after.lock) throw new HttpError(502, `${name} is still locked (${String(after.lock)}).`);
      // Recorded on its own, so it's on record even if the HA steps after it fail.
      deps.audit("ha-unlock", session.username, { guest: id, type, lock });
    }
    const sid = encodeURIComponent(sidOf(type, id));
    await pve.put<null>(`/cluster/ha/resources/${sid}`, session, { state: "disabled" });
    // HA takes a cycle (about 10 s) to leave its error state; started before then is refused. Proxmox then reports HA's
    // own state ("stopped"), not the word disabled, so the wait is for "no longer error" (lab, 2026-11-12).
    for (let i = 0; ; i++) {
      await deps.wait(3000);
      if ((await guest(session.ticket, id)).r.hastate !== "error") break;
      if (i >= 20) throw new HttpError(502, `HA didn't take ${r.name ?? id} out of its error state within a minute. It's unlocked and set to disabled; try Fix this again shortly.`);
    }
    await pve.put<null>(`/cluster/ha/resources/${sid}`, session, { state: "started" });
    deps.audit("ha-recover", session.username, { guest: id, type, unlocked: config.lock ? String(config.lock) : "" });
  }

  /** The guest's HA entry as Proxmox has it now; refused for a guest that isn't in HA. */
  async function entry(session: Session, id: number) {
    const { r, type, node } = await guest(session.ticket, id);
    const name = r.name ?? String(id);
    if (!r.hastate) throw new HttpError(400, `${name} isn't protected by HA.`);
    const sid = sidOf(type, id);
    const conf = await pve.get<Record<string, unknown>>(`/cluster/ha/resources/${encodeURIComponent(sid)}`, session.ticket);
    return { r, type, node, name, sid, conf };
  }

  /**
   * Pause HA (state ignored): HA leaves the guest alone until it's resumed, so it can be shut down any way, even from
   * inside, and stay off (lab 2026-12-21). Resume puts it back as it is now: started if running, stopped if off, so
   * resuming never starts a guest someone switched off on purpose (ADR 0057).
   */
  async function pause(session: Session, id: number, on: boolean) {
    const { node, type, sid, name, conf } = await entry(session, id);
    if (on) {
      if (conf.state === "ignored") throw new HttpError(400, `HA is already paused for ${name}.`);
      await pve.put<null>(`/cluster/ha/resources/${encodeURIComponent(sid)}`, session, { state: "ignored" });
      deps.audit("ha-pause", session.username, { guest: id });
      return;
    }
    if (conf.state !== "ignored") throw new HttpError(400, `HA isn't paused for ${name}.`);
    // The guest's own status, not the cluster's list, which lags by seconds: shut down just now must stay off. A VM
    // paused in memory is still on (review 0.3.9 H).
    const live = await pve.get<{ status?: string }>(`/nodes/${encodeURIComponent(node)}/${type}/${id}/status/current`, session.ticket);
    const state = live.status === "running" || live.status === "paused" ? "started" : "stopped";
    await pve.put<null>(`/cluster/ha/resources/${encodeURIComponent(sid)}`, session, { state });
    deps.audit("ha-resume", session.username, { guest: id, state });
  }

  /** How many times HA restarts or moves a guest that fails to start, its notes, and (Proxmox 9) failback and rebalancing. */
  async function settings(session: Session, id: number, values: Record<string, unknown>) {
    const { sid, name, conf } = await entry(session, id);
    const form: Record<string, string> = {};
    const remove: string[] = [];
    const count = (v: unknown, label: string) => {
      const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,3}$/.test(v) ? Number(v) : Number.NaN;
      if (!Number.isInteger(n) || n < 0 || n > 100) throw new HttpError(400, `${label} is a whole number from 0 to 100.`);
      return String(n);
    };
    if (values.maxRestart !== undefined) form.max_restart = count(values.maxRestart, "Restarts on the same node");
    if (values.maxRelocate !== undefined) form.max_relocate = count(values.maxRelocate, "Moves to another node");
    if (values.comment !== undefined) {
      if (typeof values.comment !== "string") throw new HttpError(400, "That request isn't valid.");
      const c = values.comment.trim();
      if (c.length > 4096 || /[\p{Cc}\u2028\u2029]/u.test(c)) throw new HttpError(400, "Notes can be plain text up to 4096 characters.");
      if (c) form.comment = c;
      else if (conf.comment !== undefined) remove.push("comment");
    }
    // Asked of Proxmox 9 only: a version without the setting would refuse it (the status lists what it has).
    const current = (await pve.get<Record<string, unknown>[]>("/cluster/ha/status/current", session.ticket)).find((x) => x.sid === sid) ?? {};
    for (const [key, field] of [
      ["failback", "failback"],
      ["autoRebalance", "auto-rebalance"],
    ] as const) {
      if (values[key] === undefined) continue;
      if (typeof values[key] !== "boolean") throw new HttpError(400, "That request isn't valid.");
      if (current[field] === undefined) throw new HttpError(400, "This version of Proxmox doesn't have that setting.");
      form[field] = values[key] ? "1" : "0";
    }
    if (remove.length) form.delete = remove.join(",");
    if (!Object.keys(form).length) throw new HttpError(400, "Nothing changed.");
    await pve.put<null>(`/cluster/ha/resources/${encodeURIComponent(sid)}`, session, form);
    deps.audit("ha-settings", session.username, { guest: id, name, ...form });
  }

  /** Move through HA: migrate (live for a VM) or relocate (stopped here, started there). */
  async function move(session: Session, id: number, target: string, how: "migrate" | "relocate") {
    const { node, sid, name } = await entry(session, id);
    if (target === node) throw new HttpError(400, `${name} is already on ${target}.`);
    const nodes = await pve.get<RawResource[]>("/cluster/resources?type=node", session.ticket);
    const to = nodes.find((n) => n.node === target);
    if (!to) throw new HttpError(400, "Pick one of the cluster's nodes.");
    if (to.status !== "online") throw new HttpError(409, `${target} is offline.`);
    await pve.post<unknown>(`/cluster/ha/resources/${encodeURIComponent(sid)}/${how}`, session, { node: target });
    deps.audit("ha-move", session.username, { guest: id, to: target, how });
  }

  /** Protect several, each with the same checks as one; what was refused is said per guest, and the rest still go ahead. */
  async function protectMany(session: Session, ids: number[]) {
    const done: string[] = [];
    const refused: { name: string; why: string }[] = [];
    for (const id of ids) {
      let name = `Guest ${id}`;
      try {
        const c = await check(session, id);
        name = c.name;
        if (c.state) refused.push({ name, why: "It's already protected." });
        else if (c.problems.length) refused.push({ name, why: (c.problems[0] as HaProblem).text });
        else {
          await pve.post<null>("/cluster/ha/resources", session, { sid: sidOf(c.type, id), state: "started" });
          deps.audit("ha-protect", session.username, { guest: id });
          done.push(name);
        }
      } catch (err) {
        // A sign-in that ran out ends the run and signs out, as everywhere else; other errors in plain words only,
        // never a connection error's address (review 0.3.9 I).
        if (err instanceof PveError && err.status === 401) throw err;
        const why =
          err instanceof HttpError
            ? err.message
            : err instanceof PveError && err.status === 403
              ? "Your Proxmox account doesn't have permission to do that."
              : err instanceof PveError && err.reason
                ? `Proxmox refused it: ${err.reason.slice(0, 200)}`
                : "BossMox couldn't reach Proxmox to check it.";
        refused.push({ name, why });
      }
    }
    return { done, refused };
  }

  /** The protected guests with HA's state each, for Settings. */
  async function list(ticket: string) {
    const all = await pve.get<RawResource[]>("/cluster/resources?type=vm", ticket);
    return all
      .filter((r) => r.hastate)
      .map((r) => ({ id: Number(r.vmid), name: r.name ?? `VM ${r.vmid}`, node: r.node ?? "", state: r.hastate as string }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  return { check, protect, unprotect, recover, list, pause, settings, move, protectMany };
}
