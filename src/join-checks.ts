/**
 * What has to be true of a node before it joins a cluster, and the heartbeat addresses it joins with (ADR 0047).
 * Shared by the setup wizard and Nodes → Add a node, so both refuse the same things in the same words.
 */
import { inNetwork, networkOf } from "./cluster-net.js";

export class JoinError extends Error {}

/** Reads from the new node, already signed in to it as root@pam. */
export type NodeReader = <T>(path: string) => Promise<T>;

interface ClusterEntry {
  type?: string;
  name?: string;
}

/**
 * Checks the new node: not in a cluster, no guests, a name no cluster node has, and (when given) the cluster's major
 * version of Proxmox VE. Returns its name and version.
 */
export async function checkNewNode(read: NodeReader, opts: { clusterNodes: string[]; clusterMajor?: number }): Promise<{ node: string; version: string }> {
  const [{ node } = { node: "" }] = await read<{ node: string }[]>("/nodes");
  if (!node) throw new JoinError("That node didn't say its name.");
  if (opts.clusterNodes.includes(node)) throw new JoinError(`A node called ${node} is already in this cluster. Each node needs its own name.`);
  const status = await read<ClusterEntry[]>("/cluster/status");
  const other = status.find((e) => e.type === "cluster");
  if (other) throw new JoinError(`${node} is already in the cluster ${other.name}. Remove it from there first.`);
  const base = `/nodes/${encodeURIComponent(node)}`;
  const [vms, cts] = await Promise.all([read<unknown[]>(`${base}/qemu`), read<unknown[]>(`${base}/lxc`)]);
  if (vms.length + cts.length > 0) {
    const n = vms.length + cts.length;
    throw new JoinError(`${node} has ${n === 1 ? "a guest" : `${n} guests`} on it. A node has to be empty to join a cluster. Move or remove ${n === 1 ? "it" : "them"} first.`);
  }
  let version = "";
  if (opts.clusterMajor !== undefined) {
    version = (await read<{ version?: string }>("/version")).version ?? "";
    const major = Number.parseInt(version, 10);
    if (major !== opts.clusterMajor)
      throw new JoinError(`${node} runs Proxmox VE ${version || "an unknown version"}, and the cluster runs Proxmox VE ${opts.clusterMajor}. Upgrade it to ${opts.clusterMajor} first.`);
  }
  return { node, version };
}

/** What `GET /cluster/config/join` gives, as far as joining needs it. */
export interface JoinInfo {
  preferred_node?: string;
  nodelist?: Record<string, string | undefined>[];
  totem?: { interface?: Record<string, { linknumber?: string }> };
}

export interface JoinTarget {
  /** The cluster node the new one joins through, and the certificate fingerprint Proxmox checks it by. */
  name: string;
  address: string;
  fingerprint: string;
}

/** The node to join through: Proxmox's preferred one, as its own join screen uses. */
export function joinTarget(info: JoinInfo): JoinTarget {
  const list = info.nodelist ?? [];
  const n = list.find((e) => e.name === info.preferred_node) ?? list[0];
  if (!n?.pve_addr || !n.pve_fp) throw new JoinError("BossMox couldn't read how to join this cluster from Proxmox.");
  return { name: n.name ?? "", address: n.pve_addr, fingerprint: n.pve_fp };
}

/** The cluster's heartbeat links, by number. */
export function clusterLinks(info: JoinInfo): number[] {
  const links = Object.values(info.totem?.interface ?? {})
    .map((i) => Number(i.linknumber))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 7);
  return [...new Set(links.length ? links : [0])].sort((a, b) => a - b);
}

export interface LinkProposal {
  link: number;
  /** The network the cluster uses for this link, from the new node's side, like "10.0.31.0/24". */
  network: string;
  address: string;
}

/**
 * For each heartbeat link, the new node's address on the network the cluster uses for it. The network is found from
 * the join-through node's address on that link and the new node's own addresses. A link the new node has no address
 * on is a refusal: joining without it would leave the cluster's backup link missing a node.
 */
export function proposeLinks(info: JoinInfo, newNodeCidrs: string[]): LinkProposal[] {
  const target = joinTarget(info);
  const node = (info.nodelist ?? []).find((e) => e.name === target.name) ?? {};
  return clusterLinks(info).map((link) => {
    const theirs = node[`ring${link}_addr`] ?? (link === 0 ? target.address : undefined);
    if (!theirs) throw new JoinError(`BossMox couldn't read the address ${target.name} uses for heartbeat link ${link}.`);
    for (const cidr of newNodeCidrs) {
      const net = networkOf(cidr);
      if (net && inNetwork(theirs, net)) return { link, network: net, address: cidr.split("/")[0] as string };
    }
    throw new JoinError(`The new node has no address on the network the cluster uses for heartbeat link ${link} (the one ${target.name} reaches on ${theirs}). Give it an address there first.`);
  });
}
