/**
 * Restarts a node and waits until it's back: a fresh uptime, and Proxmox counts it online again. Shared by the update
 * run (ADR 0027) and the major upgrade (ADR 0042), so both wait the same way.
 */
import type { Session } from "./auth.js";
import type { RawResource } from "./model.js";
import type { PveClient } from "./pve.js";
import type { RawStatus } from "./server-detail.js";

export const REBOOT_WAIT_MS = 20 * 60 * 1000;
/** A measured restart worth keeping and showing as "usually": a clock jump can make one zero, negative or huge (0.3.5 review). */
export const saneRestartMs = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 5000 && v < REBOOT_WAIT_MS;

/** How long a node gets to switch itself off after Proxmox is asked to shut it down. */
export const SHUTDOWN_WAIT_MS = 15 * 60 * 1000;
/** About how long a node usually takes to switch off, once its guests are off it. */
export const SHUTDOWN_EXPECT_MS = 60_000;

/**
 * Shut down a node (ADR 0045): asks Proxmox, then waits until the cluster lists it offline, so "off" is read back,
 * never assumed (R4).
 */
export async function shutdownAndWait(
  pve: Pick<PveClient, "get" | "post">,
  session: Session,
  node: string,
  limitMs = SHUTDOWN_WAIT_MS,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = Date.now,
  asked: () => void = () => {},
  onWait?: (w: Wait) => void,
): Promise<void> {
  await pve.post<null>(`/nodes/${encodeURIComponent(node)}/status`, session, { command: "shutdown" });
  // Proxmox took the request: from here the node may go off, whatever happens to the wait (review 0.3.3 N L5).
  asked();
  onWait?.({ what: "shutdown", since: now(), expectMs: SHUTDOWN_EXPECT_MS, limitMs });
  for (const until = now() + limitMs; ; await pause(5000)) {
    const resources = await pve.get<RawResource[]>("/cluster/resources?type=node", session.ticket).catch(() => null);
    const it = resources?.find((r) => r.node === node);
    if (resources && it && it.status !== "online") return;
    if (now() > until) throw new Error(`${node} was asked to shut down, but it's still listed online after ${Math.round(limitMs / 60000)} minutes. Someone may need to look at the node itself.`);
  }
}

/**
 * A wait the page draws as a bar (ADR 0051, Rocky 2026-12-11: "any timers need a visual representation - or a
 * percentage graph so people know what to expect"): what is being waited for, since when, about how long it usually
 * takes and the most BossMox will wait.
 */
export interface Wait {
  /** A step of a longer job ("step") says what it waits for in `label`; the others are named by the page. */
  what: "restart" | "ha" | "shutdown" | "step";
  label?: string;
  since: number;
  /** About how long it usually takes; the same as `limitMs` when nobody knows, and the bar then counts to the limit. */
  expectMs: number;
  limitMs: number;
}

/** A restart's usual length when BossMox hasn't timed one on this node yet. */
export const RESTART_EXPECT_MS = 150_000;
/** How long HA usually takes to let a node back after it's online again, and the most BossMox waits for it. */
export const HA_RELEASE_EXPECT_MS = 30_000;
export const HA_RELEASE_WAIT_MS = 3 * 60 * 1000;

/**
 * Whether HA still holds this node in the maintenance it started itself (ADR 0051). Under the HA shutdown policy
 * "migrate", a node going down is put in maintenance, and HA lets it out only once its manager notices the node is
 * back: seconds after Proxmox lists it online (lab 2026-12-11: 24 s; Maverick 2026-12-10: 3 s and 8 s). Maintenance a
 * person asked for (Proxmox's node-maintenance, which BossMox's Maintenance uses) carries `node_request.maintenance`
 * and is not HA's to end, so it isn't this. Null when HA's status can't be read: then there's nothing to wait for.
 */
export async function haHolds(pve: Pick<PveClient, "get">, ticket: string, node: string): Promise<boolean | null> {
  const r = await pve
    .get<{ manager_status?: { node_status?: Record<string, string>; node_request?: Record<string, { maintenance?: unknown }> } }>("/cluster/ha/status/manager_status", ticket)
    .catch(() => null);
  if (!r) return null;
  const m = r.manager_status;
  if (!(m?.node_status?.[node] === "maintenance" && !m.node_request?.[node]?.maintenance)) return false;
  // HA stops rewriting its status once it has nothing to look after, so a node's last "maintenance" can outlive it
  // (0.3.5 review): with no guests under HA, there's nothing it holds the node for.
  const resources = await pve.get<unknown[]>("/cluster/ha/resources", ticket).catch(() => null);
  if (!Array.isArray(resources)) return null;
  return resources.length > 0;
}

/**
 * Restarts a node and waits until it's back and HA lets it back (ADR 0051). Resolves with how long the restart took,
 * asked to online, so the next one on this node can say what to expect. HA still holding it after its wait isn't an
 * error: the node restarted, and the run says which guests couldn't come home and why.
 */
export async function rebootAndWait(
  pve: Pick<PveClient, "get" | "post">,
  session: Session,
  node: string,
  limitMs = REBOOT_WAIT_MS,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = Date.now,
  opts: { expectMs?: number; haLimitMs?: number; onWait?: (w: Wait) => void } = {},
): Promise<number> {
  const enc = encodeURIComponent(node);
  const asked = now();
  await pve.post<null>(`/nodes/${enc}/status`, session, { command: "reboot" });
  opts.onWait?.({ what: "restart", since: asked, expectMs: saneRestartMs(opts.expectMs) && opts.expectMs < limitMs ? opts.expectMs : RESTART_EXPECT_MS, limitMs });
  let took = 0;
  for (const until = asked + limitMs; ; await pause(5000)) {
    const s = await pve.get<RawStatus>(`/nodes/${enc}/status`, session.ticket).catch(() => null);
    const back = s?.uptime !== undefined && s.uptime * 1000 < now() - asked;
    if (back) {
      const resources = await pve.get<RawResource[]>("/cluster/resources?type=node", session.ticket).catch(() => []);
      if (resources.some((r) => r.node === node && r.status === "online")) {
        took = now() - asked;
        break;
      }
    }
    if (now() > until) throw new Error(`${node} hasn't come back after ${Math.round(limitMs / 60000)} minutes. Someone may need to look at the node itself.`);
  }
  // A read that fails is no answer (0.3.5 review: one failed read ended the wait, the Maverick stop again). The first
  // check reads up to 3 times; if HA's status can't be read at all, there's nothing BossMox can wait on.
  let held: boolean | null = null;
  for (let i = 0; i < 3 && held === null && !session.ended; i++) {
    if (i) await pause(3000);
    held = await haHolds(pve, session.ticket, node);
  }
  if (held !== true) return took;
  const haLimit = opts.haLimitMs ?? HA_RELEASE_WAIT_MS;
  const since = now();
  opts.onWait?.({ what: "ha", since, expectMs: HA_RELEASE_EXPECT_MS, limitMs: haLimit });
  for (const until = since + haLimit; ; ) {
    await pause(3000);
    // Only HA's own answer ends the wait early; a failed read is read again, up to the limit.
    // A sign-out ends it too: the run stops after this step anyway (0.3.5 review round 2).
    if (session.ended || (await haHolds(pve, session.ticket, node)) === false || now() > until) return took;
  }
}
