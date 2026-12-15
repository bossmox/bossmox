/**
 * Frame 3 (ADR 0055): one power action on several guests at once, with a result for each.
 * One Proxmox call per guest, a few at a time, on the person's own ticket, so Proxmox still checks each guest's
 * permissions. Not Proxmox 9's /cluster/bulk-action: BossMox also runs on Proxmox 8, and this gives a line per guest.
 * Held in memory only. If BossMox restarts part way, what Proxmox already started carries on; the rest isn't sent.
 */
import { randomBytes } from "node:crypto";
import type { Session } from "./auth.js";
import { HttpError } from "./http-error.js";

export type SeveralAction = "start" | "shutdown" | "reboot" | "suspend" | "hibernate" | "resume";

interface GuestNow {
  id: number;
  node: string;
  type: "qemu" | "lxc";
  name: string;
  running: boolean;
  paused?: boolean;
  hibernated?: boolean;
  template?: boolean;
  /** Proxmox's start order (Settings → Start order), if set. */
  startOrder?: number | null;
}

/** What each action needs a guest to be, and how long Proxmox's task may take. */
const ACTIONS: Record<SeveralAction, { vmOnly?: true; seconds: number; skip(g: GuestNow): string | null }> = {
  start: { seconds: 180, skip: (g) => (g.running ? "already running" : null) },
  shutdown: { seconds: 300, skip: (g) => (!g.running ? "already off" : g.paused ? "paused: resume it first" : null) },
  reboot: { seconds: 300, skip: (g) => (!g.running ? "not running" : g.paused ? "paused: resume it first" : null) },
  suspend: { vmOnly: true, seconds: 120, skip: (g) => (!g.running ? "not running" : g.paused ? "already paused" : null) },
  hibernate: { vmOnly: true, seconds: 900, skip: (g) => (!g.running ? "not running" : null) },
  resume: { vmOnly: true, seconds: 180, skip: (g) => (g.paused ? null : g.hibernated ? null : "not paused or hibernated") },
};
export const SEVERAL_ACTIONS = Object.keys(ACTIONS) as SeveralAction[];

/** Why the action would skip this guest, or null if it would act on it. The page keeps the same rules (several-rules.js). */
export function severalSkip(what: SeveralAction, g: Omit<GuestNow, "id" | "node" | "name">): string | null {
  if (g.template) return "a template";
  if (ACTIONS[what].vmOnly && g.type !== "qemu") return "VMs only";
  return ACTIONS[what].skip(g as GuestNow);
}

/** How many guests are worked on at the same time, and the most one request may name. */
const AT_ONCE = 3;
const MOST = 200;

export interface SeveralGuest {
  id: number;
  name: string;
  node: string;
  state: "waiting" | "doing" | "done" | "failed" | "skipped";
  why?: string;
}
export interface SeveralJob {
  id: string;
  action: SeveralAction;
  by: string;
  started: number;
  finished: number | null;
  guests: SeveralGuest[];
}

export interface SeveralDeps {
  /** The guests this person can see now, as the VMs window shows them. */
  guests(session: Session): Promise<GuestNow[]>;
  post(path: string, who: Session, form: Record<string, string>): Promise<string>;
  finishTask(node: string, upid: string, who: Session, seconds: number): Promise<void>;
  /** Why the cluster can't take a change now (a run, Shut down everything...), or null. */
  busy(): string | null;
  now(): number;
}

export function createSeveral(deps: SeveralDeps) {
  let job: SeveralJob | null = null;
  // Claimed before the first wait, so two requests at the same moment can't both start (review 0.3.7).
  let starting = false;
  let jobSession: Session | null = null;

  async function one(session: Session, g: SeveralGuest, type: "qemu" | "lxc", action: SeveralAction, hibernated: boolean) {
    g.state = "doing";
    try {
      const path = `/nodes/${encodeURIComponent(g.node)}/${type}/${g.id}/status`;
      // Starting a hibernated VM is what resumes it (checked on the lab, 0.3.7).
      const upid =
        action === "hibernate"
          ? await deps.post(`${path}/suspend`, session, { todisk: "1" })
          : action === "resume" && hibernated
            ? await deps.post(`${path}/start`, session, {})
            : await deps.post(`${path}/${action}`, session, {});
      await deps.finishTask(g.node, upid, session, ACTIONS[action].seconds);
      g.state = "done";
    } catch (err) {
      g.state = "failed";
      g.why = err instanceof Error ? err.message : "Proxmox didn't answer.";
    }
  }

  return {
    /** In words while a job is going or starting, for every other action that changes the cluster; else null. */
    running(): string | null {
      return starting || (job && job.finished === null) ? "BossMox is working on several guests." : null;
    },
    /** The person whose job is going: their Proxmox login is kept fresh until it ends. */
    session(): Session | null {
      return job && job.finished === null ? jobSession : null;
    },

    current(session: Session): SeveralJob | null {
      if (!job) return null;
      return job.by === session.username || session.username === "root@pam" ? job : null;
    },

    async start(session: Session, action: unknown, ids: unknown, confirm: unknown): Promise<SeveralJob> {
      if (typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) throw new HttpError(400, "That request isn't valid.");
      const what = action as SeveralAction;
      if (!Array.isArray(ids) || !ids.length || ids.length > MOST || !ids.every((i) => Number.isInteger(i) && i > 0) || new Set(ids).size !== ids.length)
        throw new HttpError(400, "That request isn't valid.");
      // The confirm is the guests the dialog said it would act on, by ID.
      if (!Array.isArray(confirm) || !confirm.length || !confirm.every((i) => Number.isInteger(i) && ids.includes(i))) throw new HttpError(400, "That wasn't confirmed.");
      if (starting || (job && job.finished === null)) throw new HttpError(409, "Several guests are already being worked on. Wait for that to finish.");
      const busy = deps.busy();
      if (busy) throw new HttpError(409, busy);
      starting = true;
      try {
        return await begin(session, what, ids as number[], confirm as number[]);
      } finally {
        starting = false;
      }
    },
  };

  async function begin(session: Session, what: SeveralAction, ids: number[], confirm: number[]): Promise<SeveralJob> {
    const seen = new Map((await deps.guests(session)).map((g) => [g.id, g]));
    const types = new Map<number, "qemu" | "lxc">();
    const hibernated = new Set<number>();
    const guests: SeveralGuest[] = ids.map((id) => {
      const g = seen.get(id);
      if (!g) return { id, name: String(id), node: "", state: "skipped", why: "not found, or you can't see it" };
      types.set(id, g.type);
      const base = { id, name: g.name, node: g.node };
      const skip = severalSkip(what, g);
      if (skip) return { ...base, state: "skipped", why: skip };
      if (g.hibernated && !g.paused) hibernated.add(id);
      return { ...base, state: "waiting" };
    });
    // The dialog named the guests it would act on, from what the page knew. If the server would act on any other set
    // now, the guests changed under the person: nothing is done, and they look again.
    const acting = guests.filter((g) => g.state === "waiting").map((g) => g.id);
    const named = new Set(confirm);
    if (acting.length !== named.size || !acting.every((id) => named.has(id)))
      throw new HttpError(409, "The guests changed since you looked. Look again, then try once more.");
    const mine: SeveralJob = { id: randomBytes(6).toString("hex"), action: what, by: session.username, started: deps.now(), finished: null, guests };
    job = mine;
    jobSession = session;
    // Start order as Proxmox keeps it: a guest without one counts as last. Lowest first going up, highest first going
    // down (so unordered guests go down first). One order at a time, a few guests of the same order at once.
    const down = what === "shutdown" || what === "suspend" || what === "hibernate";
    const groups = new Map<number, SeveralGuest[]>();
    for (const g of guests.filter((x) => x.state === "waiting")) {
      const key = seen.get(g.id)?.startOrder ?? Number.POSITIVE_INFINITY;
      groups.set(key, [...(groups.get(key) ?? []), g]);
    }
    const order = [...groups.keys()].sort((a, b) => (down ? b - a : a - b));
    void (async () => {
      try {
        for (const key of order) {
          const queue = [...(groups.get(key) ?? [])];
          const worker = async () => {
            for (let g = queue.shift(); g; g = queue.shift()) {
              // Someone who signed out isn't acting any more (#59): what's left is skipped, not sent on their old login.
              if (session.ended) {
                g.state = "skipped";
                g.why = "you signed out";
                continue;
              }
              await one(session, g, types.get(g.id) ?? "qemu", what, hibernated.has(g.id));
            }
          };
          await Promise.all(Array.from({ length: AT_ONCE }, worker));
        }
      } finally {
        mine.finished = deps.now();
      }
    })();
    return mine;
  }
}
