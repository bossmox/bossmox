/** Reading one node: its detail page and its network. (ADR 0046: moved out of server.ts, given what it reads.) */

import type { Overview } from "../model.js";
import { type RawDns, type RawInterface, buildNetwork } from "../network.js";
import type { PveClient } from "../pve.js";
import { type RawRepositories, type RawService, type RawStatus, type RawSubscription, type RawTask, type RawUpdate, type ServerDetail, buildServerDetail, section } from "../server-detail.js";

/** The one Proxmox call a loader makes: a read, as the signed-in person. */
type Reader = Pick<PveClient, "get">;

export interface NodesLoadDeps {
  pve: Reader;
  loadOverview: (ticket: string) => Promise<Overview>;
}

export function createNodesLoads(d: NodesLoadDeps) {
  const { pve } = d;
  async function loadServerDetail(name: string, ticket: string): Promise<ServerDetail> {
    const base = `/nodes/${encodeURIComponent(name)}`;
    const [status, updates, repos, subscription, services, tasks, clusterStatus] = await Promise.all([
      section(pve.get<RawStatus>(`${base}/status`, ticket)),
      section(pve.get<RawUpdate[]>(`${base}/apt/update`, ticket)),
      section(pve.get<RawRepositories>(`${base}/apt/repositories`, ticket)),
      section(pve.get<RawSubscription>(`${base}/subscription`, ticket)),
      section(pve.get<RawService[]>(`${base}/services`, ticket)),
      section(pve.get<RawTask[]>(`${base}/tasks?limit=25`, ticket)),
      section(pve.get<{ type?: string }[]>("/cluster/status", ticket)),
    ]);
    return buildServerDetail(name, status, updates, repos, subscription, services, tasks, clusterStatus);
  }

  async function loadNetwork(name: string, ticket: string) {
    const base = `/nodes/${encodeURIComponent(name)}`;
    const [data, interfaces, dns] = await Promise.all([d.loadOverview(ticket), pve.get<RawInterface[]>(`${base}/network`, ticket), pve.get<RawDns>(`${base}/dns`, ticket).catch(() => null)]);
    return buildNetwork(name, interfaces, dns, data.vms);
  }

  return { loadServerDetail, loadNetwork };
}
