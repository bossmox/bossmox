/**
 * Restarts a node and waits until it's back: a fresh uptime, and Proxmox counts it online again. Shared by the update
 * run (ADR 0027) and the major upgrade (ADR 0042), so both wait the same way.
 */
import type { Session } from "./auth.js";
import type { RawResource } from "./model.js";
import type { PveClient } from "./pve.js";
import type { RawStatus } from "./server-detail.js";

export const REBOOT_WAIT_MS = 20 * 60 * 1000;

/** How long a node gets to switch itself off after Proxmox is asked to shut it down. */
export const SHUTDOWN_WAIT_MS = 15 * 60 * 1000;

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
): Promise<void> {
  await pve.post<null>(`/nodes/${encodeURIComponent(node)}/status`, session, { command: "shutdown" });
  // Proxmox took the request: from here the node may go off, whatever happens to the wait (review 0.3.3 N L5).
  asked();
  for (const until = now() + limitMs; ; await pause(5000)) {
    const resources = await pve.get<RawResource[]>("/cluster/resources?type=node", session.ticket).catch(() => null);
    const it = resources?.find((r) => r.node === node);
    if (resources && it && it.status !== "online") return;
    if (now() > until) throw new Error(`${node} was asked to shut down, but it's still listed online after ${Math.round(limitMs / 60000)} minutes. Someone may need to look at the node itself.`);
  }
}

export async function rebootAndWait(
  pve: Pick<PveClient, "get" | "post">,
  session: Session,
  node: string,
  limitMs = REBOOT_WAIT_MS,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = Date.now,
): Promise<void> {
  const enc = encodeURIComponent(node);
  const asked = now();
  await pve.post<null>(`/nodes/${enc}/status`, session, { command: "reboot" });
  for (const until = asked + limitMs; ; await pause(5000)) {
    const s = await pve.get<RawStatus>(`/nodes/${enc}/status`, session.ticket).catch(() => null);
    const back = s?.uptime !== undefined && s.uptime * 1000 < now() - asked;
    if (back) {
      const resources = await pve.get<RawResource[]>("/cluster/resources?type=node", session.ticket).catch(() => []);
      if (resources.some((r) => r.node === node && r.status === "online")) return;
    }
    if (now() > until) throw new Error(`${node} hasn't come back after ${Math.round(limitMs / 60000)} minutes. Someone may need to look at the node itself.`);
  }
}
