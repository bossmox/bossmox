/**
 * A guest's HA entry and the HA rules that name it: read to keep, and put back. Deleting a guest's HA entry takes it out
 * of every rule too, and Proxmox deletes a rule left empty (lab 2026-12-09), so the rules are kept with the entry.
 * Used by Shut down everything (BossMox's own entry) and Remove from the cluster (guests frozen on a gone node).
 */
import type { Session } from "./auth.js";
import { type PveClient, PveError } from "./pve.js";

/** HA resource and rule settings BossMox puts back: what Proxmox's create calls take. */
export const HA_FIELDS = ["state", "max_restart", "max_relocate", "comment", "group", "failback", "auto-rebalance"];
export const RULE_FIELDS = ["type", "resources", "nodes", "strict", "affinity", "comment", "disable"];

export interface HaEntry {
  /** The HA resource's own settings. */
  ha: Record<string, string>;
  /** Every rule that names the guest, as it was, sorted by name. */
  rules: Record<string, string>[];
}

const enc = encodeURIComponent;
/** Proxmox VE 8 answers 501 (or 404) for a path it doesn't have, like /cluster/ha/rules. Any other failure is a failure. */
export const missing = (err: unknown) => err instanceof PveError && (err.status === 404 || err.status === 501);
export const listOf = (s: unknown) =>
  String(s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
export const pick = (from: Record<string, unknown>, keys: string[]): Record<string, string> =>
  Object.fromEntries(keys.filter((k) => from[k] !== undefined && from[k] !== "").map((k) => [k, String(from[k])]));

/** The entry and its rules, to put back later. */
export async function readHaEntry(pve: PveClient, ticket: string, sid: string): Promise<HaEntry> {
  const ha = pick(await pve.get<Record<string, unknown>>(`/cluster/ha/resources/${enc(sid)}`, ticket), HA_FIELDS);
  // Proxmox VE 8 has groups instead of rules: the group is a setting of the resource, kept above.
  const all = await pve.get<Record<string, unknown>[]>("/cluster/ha/rules", ticket).catch((err) => {
    if (missing(err)) return [];
    throw err;
  });
  const rules = all
    .filter((r) => listOf(r.resources).includes(sid))
    .map((r) => ({ rule: String(r.rule), ...pick(r, RULE_FIELDS) }))
    .sort((a, b) => a.rule.localeCompare(b.rule));
  return { ha, rules };
}

/**
 * Puts the entry back and the guest back in its rules; null once Proxmox has both. Can run twice. A resource-affinity
 * rule needs two guests in HA: Proxmox refuses one with fewer (lab 2026-12-09), so it waits for the next guest of it.
 */
export async function putBackInHa(pve: PveClient, session: Session, sid: string, entry: HaEntry): Promise<string | null> {
  const resources = await pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket);
  if (!resources.some((x) => x.sid === sid)) await pve.post<null>("/cluster/ha/resources", session, { sid, ...entry.ha });
  const inHa = new Set((await pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket)).map((x) => x.sid ?? ""));
  if (!inHa.has(sid)) return "Proxmox doesn't have it in HA";
  if (!entry.rules.length) return null;
  const waiting = new Set<string>();
  for (const rule of entry.rules) {
    const now = (await pve.get<Record<string, unknown>[]>("/cluster/ha/rules", session.ticket)).find((x) => x.rule === rule.rule);
    if (!now) {
      // Recreated with the guests still in HA only: Proxmox refuses a rule naming one that isn't (review 0.3.4 G L6).
      const members = listOf(rule.resources).filter((x) => x === sid || inHa.has(x));
      if (rule.type === "resource-affinity" && members.length < 2) {
        waiting.add(rule.rule as string);
        continue;
      }
      await pve.post<null>("/cluster/ha/rules", session, { ...rule, resources: members.join(",") });
    } else if (!listOf(now.resources).includes(sid))
      await pve.put<null>(`/cluster/ha/rules/${enc(String(rule.rule))}`, session, { type: String(now.type ?? rule.type), resources: [...listOf(now.resources), sid].join(",") });
  }
  const rules = await pve.get<Record<string, unknown>[]>("/cluster/ha/rules", session.ticket).catch(() => []);
  const left = entry.rules.filter((x) => !waiting.has(x.rule as string) && !rules.some((y) => y.rule === x.rule && listOf(y.resources).includes(sid))).map((x) => x.rule);
  return left.length ? `it isn't in ${left.join(", ")}` : null;
}
