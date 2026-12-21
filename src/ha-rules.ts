/**
 * HA rules (Proxmox 9, ADR 0057): which nodes guests prefer or must stay on (node-affinity), and which guests stay
 * together or apart (resource-affinity). Every value is checked here against the cluster as it is now: nodes that are
 * members, guests that are in HA. Proxmox checks again and its refusal is shown in words.
 */
import type { Session } from "./auth.js";
import { HttpError } from "./http-error.js";
import { missing } from "./ha-entry.js";
import { type PveClient, PveError } from "./pve.js";

/** Proxmox's pve-configid: a letter, then letters, digits, - and _. */
export const RULE_NAME = /^[A-Za-z][A-Za-z0-9_-]{1,63}$/;

export interface RuleInput {
  rule: string;
  type: "node-affinity" | "resource-affinity";
  resources: string[];
  nodes: { name: string; priority: number }[];
  strict: boolean;
  affinity: "positive" | "negative";
  comment: string;
  disabled: boolean;
}

/** The form Proxmox takes for an add (with rule and type) or a change (type only: the rule is in the path). */
export function ruleForm(input: unknown, members: Set<string>, inHa: Set<string>, adding: boolean): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "That request isn't valid.");
  const v = input as Record<string, unknown>;
  const type = v.type;
  if (type !== "node-affinity" && type !== "resource-affinity") throw new HttpError(400, "Pick what the rule does.");
  const rule = typeof v.rule === "string" ? v.rule : "";
  if (!RULE_NAME.test(rule)) throw new HttpError(400, "The rule's name starts with a letter, then letters, numbers, - and _ (2 to 64).");
  if (!Array.isArray(v.resources) || !v.resources.every((x) => typeof x === "string")) throw new HttpError(400, "Pick the guests the rule is for.");
  const resources = [...new Set(v.resources as string[])];
  if (!resources.length) throw new HttpError(400, "Pick the guests the rule is for.");
  for (const sid of resources) if (!inHa.has(sid)) throw new HttpError(400, `${sid} isn't protected by HA. A rule can only name guests HA looks after.`);
  if (type === "resource-affinity" && resources.length < 2) throw new HttpError(400, "Keeping guests together or apart needs at least two of them.");
  if (v.comment !== undefined && typeof v.comment !== "string") throw new HttpError(400, "That request isn't valid.");
  const comment = typeof v.comment === "string" ? v.comment.trim() : "";
  if (comment.length > 4096 || /[\p{Cc}\u2028\u2029]/u.test(comment)) throw new HttpError(400, "Notes can be plain text up to 4096 characters.");
  if (v.affinity !== "positive" && v.affinity !== "negative") throw new HttpError(400, "That request isn't valid.");
  const form: Record<string, string> = { type, resources: resources.join(","), affinity: v.affinity, disable: v.disabled === true ? "1" : "0" };
  if (adding) form.rule = rule;
  if (comment) form.comment = comment;
  if (type === "node-affinity") {
    const nodes = Array.isArray(v.nodes) ? v.nodes : [];
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const n of nodes) {
      const raw = (n && typeof n === "object" ? n : {}) as Record<string, unknown>;
      const name = typeof raw.name === "string" ? raw.name : "";
      const priority = raw.priority === undefined ? 0 : typeof raw.priority === "number" ? raw.priority : Number.NaN;
      if (!members.has(name)) throw new HttpError(400, `${name || "That node"} isn't in this cluster.`);
      if (seen.has(name)) continue;
      seen.add(name);
      if (!Number.isInteger(priority) || priority < 0 || priority > 1000) throw new HttpError(400, "A node's priority is a whole number from 0 to 1000.");
      parts.push(priority ? `${name}:${priority}` : name);
    }
    if (!parts.length) throw new HttpError(400, "Pick at least one node.");
    form.nodes = parts.join(",");
    form.strict = v.strict === true ? "1" : "0";
  }
  return form;
}

/**
 * Proxmox's own reason a rule can't be kept (it checks every rule against the others): its message's later lines,
 * which only hold the rule's guests, nodes and name, nothing secret (lab 2026-12-21).
 */
export function refusal(err: unknown): unknown {
  // Only Proxmox's "that rule is invalid" (400, or 500 around it); a sign-in or permission answer stays as it is.
  if (!(err instanceof PveError) || !err.detail.length || (err.status !== 400 && err.status !== 500)) return err;
  const why = err.detail.map((l) => l.replace(/^[a-z_-]+:\s*/, "")).join(" ");
  return new HttpError(400, `Proxmox won't keep that rule: ${why}.`.replace(/\.\.$/, "."));
}

export function createHaRules(deps: { pve: PveClient; audit: (event: string, who: string, detail: Record<string, string | number>) => void }) {
  const { pve } = deps;

  async function current(session: Session) {
    const [nodes, resources, rules] = await Promise.all([
      pve.get<{ name?: string }[]>("/cluster/config/nodes", session.ticket).catch(() => [] as { name?: string }[]),
      pve.get<{ sid?: string }[]>("/cluster/ha/resources", session.ticket),
      pve.get<Record<string, unknown>[]>("/cluster/ha/rules", session.ticket).catch((err) => {
        if (missing(err)) throw new HttpError(400, "This version of Proxmox has HA groups, not rules. Rules come with Proxmox VE 9.");
        throw err;
      }),
    ]);
    // A single node has no cluster config; its own name comes from the node list then.
    const members = new Set(nodes.map((n) => n.name ?? "").filter(Boolean));
    if (!members.size) for (const n of await pve.get<{ node?: string }[]>("/nodes", session.ticket)) if (n.node) members.add(n.node);
    return { members, inHa: new Set(resources.map((r) => r.sid ?? "").filter(Boolean)), rules };
  }

  async function save(session: Session, input: unknown, adding: boolean) {
    const now = await current(session);
    const form = ruleForm(input, now.members, now.inHa, adding);
    const name = String((input as Record<string, unknown>).rule);
    const there = now.rules.find((r) => r.rule === name);
    if (adding && there) throw new HttpError(409, `There's already a rule called ${name}.`);
    if (!adding && !there) throw new HttpError(404, `There's no rule called ${name} any more.`);
    // Proxmox won't change a rule's type: the page only offers that when adding.
    if (!adding && there?.type !== form.type) throw new HttpError(400, "A rule's type can't be changed. Delete it and add a new one.");
    try {
      if (adding) await pve.post<null>("/cluster/ha/rules", session, form);
      else {
        // A cleared note is removed, not left as it was.
        if (!form.comment && there?.comment) form.delete = "comment";
        // Proxmox refuses the change when the rules changed since the page read them (review 0.3.9 U).
        const digest = (input as Record<string, unknown>).digest;
        if (typeof digest === "string" && /^[0-9a-f]{40,64}$/.test(digest)) form.digest = digest;
        await pve.put<null>(`/cluster/ha/rules/${encodeURIComponent(name)}`, session, form);
      }
    } catch (err) {
      throw refusal(err);
    }
    deps.audit(adding ? "ha-rule-add" : "ha-rule-change", session.username, { rule: name, ...form });
  }

  async function remove(session: Session, name: string, confirm: string) {
    if (!RULE_NAME.test(name)) throw new HttpError(400, "That request isn't valid.");
    if (confirm !== name) throw new HttpError(400, "That wasn't confirmed.");
    const now = await current(session);
    if (!now.rules.some((r) => r.rule === name)) throw new HttpError(404, `There's no rule called ${name} any more.`);
    await pve.delete<null>(`/cluster/ha/rules/${encodeURIComponent(name)}`, session);
    deps.audit("ha-rule-delete", session.username, { rule: name });
  }

  return { save, remove };
}
