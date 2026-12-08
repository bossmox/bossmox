/** Reading the cluster's options and the recommended settings (ADR 0029). (ADR 0046: moved out of server.ts, given what it reads.) */

import type { Session } from "../auth.js";
import { migrationNetwork } from "../cluster-net.js";
import type { Jobs } from "../jobs.js";
import type { Overview } from "../model.js";
import { canChangeCluster } from "../preferences.js";
import type { PveClient } from "../pve.js";
import { buildRecommended, props } from "../recommended.js";

/** The one Proxmox call a loader makes: a read, as the signed-in person. */
type Reader = Pick<PveClient, "get">;

export interface ClusterLoadDeps {
  pve: Reader;
  readNetCheck: (ticket: string) => ReturnType<Jobs["readNetCheck"]>;
  overview: (session: Session) => Promise<Overview>;
}

export function createClusterLoads(d: ClusterLoadDeps) {
  const { pve } = d;
  /** The cluster options the recommended settings read and change, plus the move network judged from them. */
  async function readOptions(ticket: string) {
    const [options, net] = await Promise.all([pve.get<Record<string, unknown>>("/cluster/options", ticket), d.readNetCheck(ticket)]);
    return { options, net: { ...net, current: migrationNetwork(options.migration as string | { network?: string } | undefined) } };
  }

  /** Recommended settings (ADR 0029), read fresh from Proxmox each time the window opens. */
  async function loadRecommended(session: Session) {
    const t = session.ticket;
    const [data, { options, net }, ha, perms, stores] = await Promise.all([
      d.overview(session),
      readOptions(t),
      pve.get<{ sid?: string }[]>("/cluster/ha/resources", t).catch(() => []),
      pve.get<Record<string, Record<string, number>>>("/access/permissions?path=%2F", t).catch((): Record<string, Record<string, number>> => ({})),
      pve.get<{ storage?: string; portal?: string; server?: string; disable?: number }[]>("/storage", t).catch(() => []),
    ]);
    const limit = Number(props(options.bwlimit).migration);
    return buildRecommended({
      nodes: data.nodes.length,
      net,
      moveLimit: Number.isFinite(limit) && limit > 0 ? limit : null,
      haPolicy: props(options.ha).shutdown_policy ?? "conditional",
      haGuests: ha.filter((r) => /^(vm|ct):/.test(r.sid ?? "")).length,
      noBoot: data.vms.filter((v) => v.running && !v.template && !v.startsAtBoot).map((v) => ({ id: v.id, name: v.name })),
      canChange: canChangeCluster(perms),
      // An iSCSI portal ("10.0.100.31:3260") or a NAS address. Host names are left out: nothing to compare.
      storage: stores
        .filter((x) => x.disable !== 1)
        .flatMap((x) => {
          const ip = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec((x.portal ?? x.server ?? "").trim())?.[1];
          return ip && x.storage ? [{ id: x.storage, ip }] : [];
        }),
    });
  }

  return { readOptions, loadRecommended };
}
