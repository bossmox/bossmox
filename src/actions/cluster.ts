import { AuthError } from "../auth.js";
import { KINDS, type AlertKind } from "../alerts.js";
import { RELEASES } from "../lifecycle.js";
import { applyChannel, ChannelError } from "../update-channel.js";
import { canChangeCluster, KEEP_FREE_CHOICES, writePreferences } from "../preferences.js";
import { HA_MOVING, runMoveHome, runMoveOff } from "../moves.js";
import { PveError } from "../pve.js";
import { haHolds } from "../reboot.js";
import { optionsForm, props, RecommendedError } from "../recommended.js";
import { NODE_NAME, text } from "../checks.js";
import type { ActionContext } from "../server.js";
import type { Action } from "./action.js";
import { HttpError } from "../http-error.js";

/** Proxmox's four HA shutdown policies; conditional is its default. */
export const HA_POLICIES = ["conditional", "freeze", "failover", "migrate"];

/** A guest's number, as a number or a string of digits: never true, null, [5] or "0x65" (review 0.3.9 Q). */
export const guestId = (v: unknown) => {
  const id = typeof v === "number" ? v : typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : Number.NaN;
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "That guest isn't valid.");
  return id;
};

/**
 * The /cluster/options form for a new shutdown policy: the other ha= settings kept as they are; Proxmox's default
 * (conditional) written by leaving it out, and with nothing else left, by deleting ha= as Settings' recommended form does.
 */
export function policyForm(ha: Record<string, string>, policy: string): Record<string, string> {
  const rest = Object.entries(ha).filter(([k]) => k !== "shutdown_policy");
  const parts = [...rest, ...(policy === "conditional" ? [] : [["shutdown_policy", policy]])].map(([k, v]) => (k ? `${k}=${v}` : String(v)));
  return parts.length ? { ha: parts.join(",") } : { delete: "ha" };
}

export function clusterActions(c: ActionContext): Record<string, Action> {
  const { audit, readOptions, pve, jobs, updates } = c;
  /**
   * A channel switch or an update check rewrites or reads a node's package lists, which a run's install or an upgrade
   * is using: refuse with the reason rather than collide (design rule R5, 2026-11-19).
   */
  let switching = 0;
  const notWhileChanging = () => {
    if (jobs.currentRun?.running || jobs.runState.starting) throw new HttpError(409, "A run is going. Wait for it to finish, or stop it first.");
    const node = c.nodeUpgrade.running();
    if (node) throw new HttpError(409, `${node} is being upgraded. Wait for that to finish.`);
    if (c.upgradeSources.busy()) throw new HttpError(409, "BossMox is changing a node's update sources. Wait for that to finish.");
    // Several at once is in clusterChanging too (review 0.3.7).
    const adding = c.clusterChanging();
    if (adding) throw new HttpError(409, `${adding} Wait for that to finish.`);
  };
  /** Add, Remove or Shut down everything going: anything else that changes the cluster waits (R5, review 0.3.4 S M2). */
  const notWhileNodesChange = () => {
    const other = c.clusterChanging();
    if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
  };
  /** A run or move of BossMox's own plans where guests go; HA changing under it would undo that (R5, review 0.3.9 R). */
  const notWhileMoving = () => {
    const moving = c.jobs.busy();
    if (moving) throw new HttpError(409, `${moving} Wait for that to finish.`);
  };

  /** And those three don't start under a channel switch (review 0.3.4 G H6). */
  const notWhileSwitching = () => {
    if (switching) throw new HttpError(409, "BossMox is switching a node's update channel. Wait for that to finish.");
  };
  /** Passwords for Add a node: a string, at most 512 characters, never kept (R13). */
  const secret = (v: unknown) => (typeof v === "string" && v.length <= 512 ? v : "");
  return {
    "ha-protect": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      await c.ha.protect(who, guestId(body.id));
      return null;
    },
    "ha-unprotect": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      await c.ha.unprotect(who, guestId(body.id));
      return null;
    },
    "ha-recover": async (_name, who, body) => {
      notWhileNodesChange();
      await c.ha.recover(who, guestId(body.id), text(body.lock, 32));
      return null;
    },
    // The High availability app and the guest's HA panel (ADR 0057).
    "ha-pause": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      if (typeof body.on !== "boolean") throw new HttpError(400, "That request isn't valid.");
      await c.ha.pause(who, guestId(body.id), body.on);
      return null;
    },
    "ha-settings": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      const values = body.values && typeof body.values === "object" && !Array.isArray(body.values) ? (body.values as Record<string, unknown>) : null;
      if (!values) throw new HttpError(400, "That request isn't valid.");
      await c.ha.settings(who, guestId(body.id), values);
      return null;
    },
    "ha-move": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      const id = guestId(body.id);
      // A relocate shuts the guest down: bound to the guest the dialog was drawn for, like guest-power.
      if (body.confirm !== String(id)) throw new HttpError(400, "That wasn't confirmed.");
      const target = text(body.node, 64);
      if (!NODE_NAME.test(target)) throw new HttpError(400, "Pick one of the cluster's nodes.");
      if (body.how !== "migrate" && body.how !== "relocate") throw new HttpError(400, "That request isn't valid.");
      await c.ha.move(who, id, target, body.how);
      return null;
    },
    "ha-protect-many": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(guestId))] : [];
      if (!ids.length || ids.length > 100) throw new HttpError(400, "Pick between 1 and 100 guests.");
      return await c.ha.protectMany(who, ids);
    },
    "ha-rule-save": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      await c.haRules.save(who, body.rule, body.adding === true);
      return null;
    },
    "ha-rule-delete": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      await c.haRules.remove(who, text(body.rule, 64), text(body.confirm, 64));
      return null;
    },
    // What HA does with a node's guests when the node shuts down: all four of Proxmox's choices.
    "ha-policy": async (_name, who, body) => {
      notWhileNodesChange();
      notWhileMoving();
      const policy = text(body.policy, 16);
      if (!HA_POLICIES.includes(policy)) throw new HttpError(400, "Pick one of the choices shown.");
      const options = await pve.get<Record<string, unknown>>("/cluster/options", who.ticket);
      const ha = props(options.ha);
      if ((ha.shutdown_policy ?? "conditional") === policy) throw new HttpError(400, "Nothing changed.");
      await pve.put<null>("/cluster/options", who, policyForm(ha, policy));
      audit("cluster-option", who.username, "settings", { "ha-shutdown": policy });
      c.bumpEpoch();
      return null;
    },
    "alerts-save": async (_name, who, body) => {
      const kind = text(body.kind, 16) as AlertKind;
      if (!KINDS.includes(kind)) throw new HttpError(400, "Pick where alerts go.");
      const choices = { updates: body.updates === true, allBackups: body.allBackups === true };
      if (kind === "email") {
        // Each node gets BossMox's CA first, then Proxmox gets the address and key, then BossMox records the key
        // (ADR 0040). A failed save leaves the old key working.
        if (!c.email.status().account) throw new HttpError(400, "Connect an Outlook account first.");
        const { url, key, keep } = await c.alertLink.connect(who);
        await c.alerts.save(who, { kind, server: url, token: key, ...choices });
        keep();
        return null;
      }
      await c.alerts.save(who, {
        kind,
        server: text(body.alertServer, 256),
        topic: text(body.topic, 64),
        link: text(body.link, 1024),
        token: text(body.token, 512),
        ...choices,
      });
      // Saved somewhere else: the Outlook sign-in and the key for it aren't needed any more.
      c.alertLink.forget();
      if (c.email.status().account) await c.email.remove(who);
      return null;
    },
    "alerts-test": async (_name, who) => {
      await c.alerts.test(who);
      return null;
    },
    "alerts-confirm": async (_name, who) => {
      await c.alerts.confirm(who);
      return null;
    },
    "alerts-remove": async (_name, who) => {
      await c.alerts.remove(who);
      c.alertLink.forget();
      if (c.email.status().account) await c.email.remove(who);
      return null;
    },
    "upgrade-check": async (_name, who) => {
      await c.upgradeReady.start(who);
      return null;
    },
    "upgrade-fix-lvm": async (_name, who, body) => {
      notWhileNodesChange();
      await c.upgradeFixes.lvm(who, text(body.confirm, 64));
      return null;
    },
    "upgrade-sources": async (name, who, body) => {
      notWhileNodesChange();
      // Refused before anything is read from Proxmox, like every other upgrade action.
      if (who.username !== "root@pam") throw new HttpError(403, "This runs in the node's root console. Sign in as root@pam.");
      const version = await pve.get<{ version?: string }>(`/nodes/${encodeURIComponent(name)}/version`, who.ticket);
      const major = Number.parseInt(version.version ?? "", 10);
      const from = RELEASES.find((r) => r.major === major)?.codename;
      const to = RELEASES.find((r) => r.major === major + 1)?.codename;
      if (!from || !to) throw new HttpError(400, `BossMox doesn't know which release comes after Proxmox VE ${version.version ?? "this version"}.`);
      const r = await c.upgradeSources.switchNode(who, name, text(body.confirm, 64), from, to);
      if (r.error) throw new HttpError(400, r.error);
      return null;
    },
    "upgrade-sources-undo": async (name, who, body) => {
      notWhileNodesChange();
      const r = await c.upgradeSources.undo(who, name, text(body.confirm, 64));
      if (r.error) throw new HttpError(400, r.error);
      return null;
    },
    // No "upgrade-node" here: one node is upgraded by a run of one node, with the run's checks (ADR 0044).
    "upgrade-pin": async (name, who, body) => {
      notWhileNodesChange();
      await c.upgradeFixes.pin(who, name, text(body.confirm, 64));
      return null;
    },
    "email-start": async (_name, who) => {
      await c.email.start(who);
      return null;
    },
    "email-cancel": async (_name, who) => {
      await c.email.cancel(who);
      return null;
    },
    "email-recipients": async (_name, who, body) => {
      await c.email.recipients(who, text(body.to, 4096));
      return null;
    },
    "email-test": async (_name, who) => {
      await c.email.test(who);
      return null;
    },
    "email-remove": async (_name, who) => {
      await c.email.remove(who);
      return null;
    },
    "tiebreaker-prepare": async (_name, who, body) => {
      notWhileNodesChange();
      await c.tieBreaker.prepare(who, text(body.address, 64), text(body.confirm, 64));
      return null;
    },
    // Nodes → Add a node (ADR 0047): read the certificate, check the node with its root password, then join.
    "add-node-look": (_name, who, body) => c.addNode.look(who, text(body.address, 300)),
    "add-node-check": (_name, who, body) => c.addNode.check(who, text(body.address, 300), text(body.fingerprint, 95), secret(body.nodePassword)),
    "add-node-join": (_name, who, body) => {
      notWhileSwitching();
      return c.addNode.join(who, text(body.token, 64), secret(body.clusterPassword), text(body.confirm, 64));
    },
    // Health check: a cluster node BossMox's node list is missing. Confirmed with its name.
    "node-list-add": (_name, who, body) => c.addNode.list(who, text(body.node, 64), text(body.confirm, 64)),
    // Remove from the cluster (ADR 0048): the plan, then the removal confirmed with the node's name.
    "remove-node-plan": (_name, who, body) => c.removeNode.plan(who, text(body.node, 64)),
    "remove-node-start": (_name, who, body) => {
      const raw = body.to && typeof body.to === "object" && !Array.isArray(body.to) ? (body.to as Record<string, unknown>) : {};
      const to: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw).slice(0, 500)) if (/^\d{1,9}$/.test(k) && typeof v === "string" && NODE_NAME.test(v)) to[k] = v;
      notWhileSwitching();
      return c.removeNode.start(who, text(body.token, 64), text(body.confirm, 64), to);
    },
    "remove-node-finish": (_name, who, body) => {
      notWhileSwitching();
      return c.removeNode.finish(who, text(body.confirm, 64));
    },
    // A stopped removal of a node that came back: set aside, confirmed with the node's name (review 0.3.4 F L7).
    "remove-node-discard": (_name, who, body) => c.removeNode.discard(who, text(body.confirm, 64)),
    // Nodes → Shut down everything (ADR 0050): root@pam only, confirmed with the cluster's name.
    "shutdown-plan": (_name, who) => c.shutdownAll.plan(who),
    "shutdown-start": (_name, who, body) => {
      notWhileSwitching();
      return c.shutdownAll.start(who, text(body.token, 64), text(body.confirm, 64));
    },
    "shutdown-finish": (_name, who, body) => {
      notWhileSwitching();
      return c.shutdownAll.finish(who, text(body.confirm, 64));
    },
    "shutdown-restore": (_name, who) => {
      notWhileSwitching();
      return c.shutdownAll.restore(who);
    },
    // Health check: HA turned off for the whole cluster with no shutdown record to put it back (review 0.3.4 F L12).
    "ha-arm": async (_name, who, body) => {
      if (who.username !== "root@pam") throw new HttpError(403, "Turning HA back on for the whole cluster needs root@pam.");
      if (body.confirm !== "arm") throw new HttpError(400, "It wasn't confirmed.");
      notWhileChanging();
      notWhileNodesChange();
      // Nor under a move, maintenance or Start left off (review 0.3.4 round 3).
      const moving = c.jobs.busy();
      if (moving) throw new HttpError(409, `${moving} Wait for that to finish.`);
      const r = c.shutdownAll.job();
      // With a shutdown record, only for a node that isn't coming back: HA has to move its guests before it can be removed (review 0.3.4 round 2).
      if ((r?.result === "off" || r?.result === "stopped") && !(await c.shutdownAll.away(who)).length) throw new HttpError(409, "Start them again turns HA back on with the rest. Use that instead.");
      // Checked again after that read: a Finish or Start them again may have begun meanwhile (review 0.3.4 round 3).
      notWhileNodesChange();
      // Audited by the action route, like every action.
      await pve.post<null>("/cluster/ha/status/arm-ha", who, {});
      return null;
    },
    "node-list-drop": (_name, who, body) => c.removeNode.drop(who, text(body.address, 64), text(body.confirm, 64)),
    "heartbeat-link-add": async (_name, who, body) => {
      notWhileChanging();
      await c.heartbeat.start(who, text(body.network, 32), text(body.confirm, 64));
      return null;
    },
    "check-updates": (name, who) => {
      notWhileChanging();
      return pve.post<string>(`/nodes/${encodeURIComponent(name)}/apt/update`, who);
    },
    "update-channel": async (name, who, body) => {
      const target = body.channel;
      if (target !== "free" && target !== "enterprise") throw new HttpError(400, "That request isn't valid.");
      notWhileChanging();
      switching++;
      try {
        return await applyChannel(
          {
            get: (p) => pve.get(p, who.ticket),
            put: (p, form) => pve.put(p, who, form),
            post: (p, form) => pve.post(p, who, form),
          },
          name,
          target,
        );
      } catch (err) {
        if (err instanceof ChannelError) throw new HttpError(400, err.message);
        throw err;
      } finally {
        switching--;
      }
    },
    "restart-server": async (name, who, body) => {
      // The browser only sends this after the person types "reboot", so a stray click can't restart a server.
      if (body.confirm !== "reboot") throw new HttpError(400, "The restart wasn't confirmed.");
      // Not under a run or a move that's planning around this node (review 0.3.3 G M4).
      notWhileNodesChange();
      const other = jobs.busy();
      if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
      return pve.post<null>(`/nodes/${encodeURIComponent(name)}/status`, who, { command: "reboot" });
    },
    // The restart a one-node update left (ADR 0045, review 0.3.3 N M4): checked and recorded on the server.
    "restart-now": async (name, who, body) => {
      if (body.confirm !== "reboot") throw new HttpError(400, "The restart wasn't confirmed.");
      await jobs.restartNow(who, name);
      return null;
    },
    // Start the guests a node's restart or shutdown left off (review 0.3.3 G M5). Confirmed with the node's name.
    "start-left-off": async (name, who, body) => {
      if (text(body.confirm, 64).toLowerCase() !== name.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
      await jobs.startLeftOff(who, name);
      return null;
    },
    "move-guest": async (name, who, body) => {
      const id = text(body.guest, 12);
      const target = text(body.target, 64);
      const type = body.type;
      if (!/^\d+$/.test(id) || !NODE_NAME.test(target) || (type !== "qemu" && type !== "lxc")) throw new HttpError(400, "That move request isn't valid.");
      if (body.confirm !== id) throw new HttpError(400, "The move wasn't confirmed.");
      notWhileNodesChange();
      // HA drops a move request for a guest it's still moving, without a word (lab 2026-12-04, 0.3.3 re-proof): refused
      // here instead. If HA's status can't be read, the move goes ahead as before; the follow below still reports what
      // happened. Only a lost sign-in stops it (fix review 0.3.3, F L).
      const sid = `${type === "qemu" ? "vm" : "ct"}:${id}`;
      const ha = await pve
        .get<{ type?: string; sid?: string; state?: string }[]>("/cluster/ha/status/current", who.ticket)
        .then((all) => all.find((e) => e.type === "service" && e.sid === sid))
        .catch((err) => {
          if (err instanceof PveError && err.status === 401) throw err;
          return undefined;
        });
      if (ha?.state && HA_MOVING.has(ha.state)) throw new HttpError(409, "Proxmox's HA is still finishing a move of this guest. Try again in a minute.");
      const form: Record<string, string> = type === "qemu" ? { target, online: "1", "with-local-disks": "1" } : { target, restart: "1" };
      const upid = await pve.post<string>(`/nodes/${encodeURIComponent(name)}/${type}/${id}/migrate`, who, form);
      // An HA guest's move is followed on the server through the real move (review 0.3.3 G M3).
      return jobs.followSingleMove(who, name, { id: Number(id), name: text(body.name, 64) || `guest ${id}`, type, target }, upid);
    },
    "move-off": async (name, who, body) => {
      // Empty this node (ADR 0044): the browser sends this after the person has seen the plan and typed the node's name.
      if (text(body.confirm, 64).toLowerCase() !== name.toLowerCase()) throw new HttpError(400, "The move wasn't confirmed.");
      // "Empty" has to mean empty: an account that can't see every guest would leave some behind without knowing.
      if (!(await c.seesAllGuests(who.ticket)))
        throw new HttpError(403, `Your Proxmox account can't see every guest, so BossMox can't empty ${name} for you. Sign in with an account that can see the whole cluster.`);
      return jobs.startMoveJob(who, async () => {
        const plan = await jobs.planEvacuation(who.ticket, name);
        if (plan.problems.length) throw new HttpError(400, plan.problems.join(" "));
        if (!plan.moves.length) return null;
        // BossMox's own guest, as in a run (#46): a container can only move by stopping, which would stop BossMox part way;
        // its VM moves live, last, so everything else is already moving when BossMox's own address changes.
        const self = await jobs.selfGuest(who.ticket, name, plan.moves);
        if (self?.type === "lxc")
          throw new HttpError(
            400,
            `BossMox runs in the container ${self.name} on ${name}. A container can't move without stopping, and that would stop BossMox part way. Move the other guests one at a time instead.`,
          );
        const moves = self ? [...plan.moves.filter((m) => m.id !== self.id), self] : plan.moves;
        const batch = await jobs.batchFor(who.ticket);
        return (deps) => runMoveOff(jobs.moveRecord, deps, name, who.username, moves, batch, self?.id);
      });
    },
    // Mark a node down for maintenance, and end it (ADR 0045): confirmed with the node's name, root@pam only (in jobs).
    // #35: the request carries nothing to write; the server reads its own address (design review F M13).
    "keep-address": async (_name, who, body) => {
      // Confirmed with the VM id the confirm named, so the write can't land on another (review 0.3.3 L3).
      const vm = Number(body.confirm);
      if (!Number.isInteger(vm) || vm < 100) throw new HttpError(400, "It wasn't confirmed.");
      await c.keepOwnAddress(who, vm);
      return null;
    },
    "maintenance-on": async (name, who, body) => {
      if (text(body.confirm, 64).toLowerCase() !== name.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
      await jobs.startMaintenance(who, name);
      return null;
    },
    "maintenance-off": async (name, who, body) => {
      if (text(body.confirm, 64).toLowerCase() !== name.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
      await jobs.endMaintenance(who, name);
      return null;
    },
    "move-home": async (name, who, body) => {
      if (text(body.confirm, 64).toLowerCase() !== name.toLowerCase()) throw new HttpError(400, "The move wasn't confirmed.");
      // The record of what's away is rewritten from what this account can see: one that can't see every guest would
      // drop the others from it, and they'd never come home (design review, Gemini M4).
      if (!(await c.seesAllGuests(who.ticket)))
        throw new HttpError(403, `Your Proxmox account can't see every guest, so BossMox can't bring ${name}'s guests home for you. Sign in with an account that can see the whole cluster.`);
      return jobs.startMoveJob(who, async () => {
        const away = jobs.moveRecord.away[name]?.guests ?? [];
        if (!away.length) throw new HttpError(400, `BossMox has nothing recorded as moved off ${name}.`);
        // HA's own maintenance after a restart (ADR 0051): say so, rather than each guest's "nowhere to go" (0.3.5 review).
        if ((await haHolds(pve, who.ticket, name)) === true)
          throw new HttpError(409, `HA still holds ${name} in maintenance, so nothing can move onto it yet. Try again once HA lets it go: after a restart that's usually within a minute.`);
        const batch = await jobs.batchFor(who.ticket);
        // BossMox's own guest comes home last, as it leaves last (ADR 0045, A7). Unreadable settings refuse (R12).
        const self = await jobs.selfAway(who.ticket, away);
        return (deps) => runMoveHome(jobs.moveRecord, deps, name, who.username, batch, 0, self ?? undefined);
      });
    },
    "run-start": async (_name, who, body, address) => {
      const kind = body.kind === "restart" ? "restart" : body.kind === "update" ? "update" : body.kind === "upgrade" ? "upgrade" : body.kind === "shutdown" ? "shutdown" : null;
      if (!kind) throw new HttpError(400, "That request isn't valid.");
      const server = text(body.server, 64);
      if ((kind === "restart" || kind === "shutdown") && !NODE_NAME.test(server)) throw new HttpError(400, "That server name isn't valid.");
      const choices = (body.choices && typeof body.choices === "object" ? body.choices : {}) as Record<string, unknown>;
      // Upgrade this node (ADR 0044): the node comes from its own field, never from `server`, and the confirm is its name.
      if (body.only !== undefined && (typeof body.only !== "string" || (body.only !== "" && !NODE_NAME.test(body.only)))) throw new HttpError(400, "That request isn't valid.");
      const only = text(body.only, 64);
      if (only && kind !== "upgrade" && kind !== "update") throw new HttpError(400, "That request isn't valid.");
      // A node's name confirms without regard to case, as for every other node action.
      if (switching) throw new HttpError(409, "BossMox is switching a node's update channel. Wait a moment, then start it.");
      const adding = c.clusterChanging();
      if (adding) throw new HttpError(409, `${adding} Wait for that to finish.`);
      // Shut down a node is confirmed with that node's name (ADR 0045).
      const confirmed = only
        ? text(body.confirm, 64).toLowerCase() === only.toLowerCase()
        : kind === "shutdown"
          ? text(body.confirm, 64).toLowerCase() === server.toLowerCase()
          : body.confirm === (kind === "restart" ? "reboot" : "confirm");
      // Keep free for this run only (ADR 0044): one of the setting's own choices, and the same permission as the setting.
      let keep: number | undefined;
      if (body.keepFreePct !== undefined) {
        keep = Number(body.keepFreePct);
        if (!KEEP_FREE_CHOICES.includes(keep)) throw new HttpError(400, "That Keep free value isn't one of the choices.");
        const perms = await pve.get<Record<string, Record<string, number>>>("/access/permissions?path=%2F", who.ticket).catch((): Record<string, Record<string, number>> => ({}));
        if (!canChangeCluster(perms)) throw new AuthError(403, "Changing Keep free needs the Sys.Modify permission on the whole cluster (/).");
      }
      // Sign in as root for this run (ADR 0045, R13): used once to get root's ticket, never kept, logged or echoed.
      const rootPassword = typeof body.rootPassword === "string" && body.rootPassword.length <= 512 ? body.rootPassword : "";
      if (body.rootPassword !== undefined && !rootPassword) throw new HttpError(400, "That request isn't valid.");
      return jobs.startRun(who, kind, server, confirmed, choices, only, keep, rootPassword ? { password: rootPassword, address: address ?? "" } : undefined);
    },
    "run-stop": async (_name, who) => {
      if (!jobs.currentRun?.running) return null;
      // The person who started it, or anyone who can change the cluster's settings.
      if (jobs.currentRun.by !== who.username) {
        const perms = await pve.get<Record<string, Record<string, number>>>("/access/permissions?path=%2F", who.ticket).catch((): Record<string, Record<string, number>> => ({}));
        if (!canChangeCluster(perms)) throw new AuthError(403, "Only the person who started it, or someone who can change the cluster's settings, can stop it.");
      }
      jobs.currentRun.stop = `${who.username} pressed Stop.`;
      jobs.saveRun(jobs.currentRun);
      return null;
    },
    "move-stop": async (_name, who) => {
      const job = jobs.moveRecord.job;
      if (!job?.running) return null;
      if (job.by !== who.username) throw new AuthError(403, `Only ${job.by}, who started these moves, can stop them.`);
      // The move under way finishes; nothing new starts.
      jobs.moveJob.stop = `${who.username} pressed Stop.`;
      return null;
    },
    "update-check-now": async () => {
      // Anyone signed in may ask; the checker answers from its last look if that was under a minute ago.
      await updates.checkNow();
      return null;
    },
    "preferences-set": async (_name, who, body) => {
      const elsewhere = body.backupsElsewhere,
        check = body.updateCheck,
        keep = body.keepFreePct;
      if (
        (elsewhere !== undefined && typeof elsewhere !== "boolean") ||
        (check !== undefined && typeof check !== "boolean") ||
        (keep !== undefined && !(typeof keep === "number" && KEEP_FREE_CHOICES.includes(keep))) ||
        (elsewhere === undefined && check === undefined && keep === undefined)
      )
        throw new HttpError(400, "That request isn't valid.");
      // A cluster-wide choice needs the right to change the cluster's own settings in Proxmox (ADR 0018).
      const perms = await pve.get<Record<string, Record<string, number>>>("/access/permissions?path=%2F", who.ticket).catch((): Record<string, Record<string, number>> => ({}));
      if (!canChangeCluster(perms)) throw new AuthError(403, "Your Proxmox account can't change settings for the whole cluster. That needs the Sys.Modify permission on the whole cluster (/).");
      const next = {
        ...c.preferences(),
        ...(typeof elsewhere === "boolean" ? { backupsElsewhere: elsewhere } : {}),
        ...(typeof check === "boolean" ? { updateCheck: check } : {}),
        ...(typeof keep === "number" ? { keepFreePct: keep } : {}),
      };
      try {
        writePreferences(c.preferencesFile, next);
      } catch {
        throw new HttpError(500, "BossMox couldn't save that setting. Nothing changed.");
      }
      const turned = next.updateCheck !== c.preferences().updateCheck;
      c.setPreferences(next);
      if (turned) await updates.setOn(next.updateCheck);
      c.bumpEpoch();
      return null;
    },
    "recommended-set": async (_name, who, body) => {
      const id = body.id;
      if ((id !== "move-network" && id !== "move-limit" && id !== "ha-shutdown") || typeof body.on !== "boolean") throw new HttpError(400, "That request isn't valid.");
      const { options, net } = await readOptions(who.ticket);
      let form: Record<string, string>;
      try {
        form = optionsForm(id, body.on, text(body.choice, 43), options, net);
      } catch (err) {
        if (err instanceof RecommendedError) throw new HttpError(400, err.message);
        throw err;
      }
      await pve.put<null>("/cluster/options", who, form);
      audit("cluster-option", who.username, "settings", { [id]: body.on ? "on" : "off", ...form });
      // Health check reads these too, so its kept answer is out of date now.
      c.bumpEpoch();
      return null;
    },
  };
}
