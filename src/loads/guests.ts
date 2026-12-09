/** Reading guests: the overview every window starts from, and what a restore or a new guest can use. (ADR 0046: moved out of server.ts, given what it reads.) */

import { installerLabel } from "../create.js";
import { takesSnapshots } from "../hardware.js";
import { type Guest, type Overview, type RawConfig, type RawResource, type RawSnapshot, buildOverview } from "../model.js";
import { type Preferences, scheduleWarnings } from "../preferences.js";
import type { PveClient } from "../pve.js";
import { type RawStatus, type RawTask, type TaskFeed, buildTaskFeed } from "../server-detail.js";

/** The one Proxmox call a loader makes: a read, as the signed-in person. */
type Reader = Pick<PveClient, "get">;

export type Loaded = Overview & { tasks: TaskFeed; preferences: Preferences };

export interface RawStorage {
  storage: string;
  active?: number;
  enabled?: number;
  avail?: number;
  shared?: number;
  type?: string;
}
export const usable = (s: RawStorage) => s.active !== 0 && s.enabled !== 0;

export interface GuestsLoadDeps {
  pve: Reader;
  /** The cluster-wide preferences as they are now (they can change while BossMox runs). */
  preferences: () => Preferences;
}

export function createGuestsLoads(d: GuestsLoadDeps) {
  const { pve } = d;
  async function fetchGuest(r: RawResource, ticket: string): Promise<[number, Guest]> {
    const base = `/nodes/${encodeURIComponent(r.node ?? "")}/${r.type}/${r.vmid}`;
    const [cfg, snaps] = await Promise.allSettled([pve.get<RawConfig>(`${base}/config`, ticket), pve.get<RawSnapshot[]>(`${base}/snapshot`, ticket)]);
    const guest: Guest = {};
    if (cfg.status === "fulfilled") guest.config = cfg.value;
    if (snaps.status === "fulfilled") guest.snapshots = snaps.value;
    return [Number(r.vmid ?? 0), guest];
  }

  async function loadOverview(ticket: string): Promise<Loaded> {
    const resources = await pve.get<RawResource[]>("/cluster/resources", ticket);
    const guests = resources.filter((r) => (r.type === "qemu" || r.type === "lxc") && r.status !== "unknown");
    const [details, notBackedUp, tasks] = await Promise.all([
      Promise.all(guests.map((g) => fetchGuest(g, ticket))),
      // Limited accounts can't read this report, and that shouldn't blank the whole screen.
      pve.get<{ vmid: number }[]>("/cluster/backup-info/not-backed-up", ticket).catch(() => []),
      pve.get<(RawTask & { node?: string })[]>("/cluster/tasks", ticket).catch(() => []),
    ]);
    // With backups done another way, nobody is warned about guests missing a Proxmox schedule (ADR 0018).
    const view = buildOverview(resources, new Map(details), scheduleWarnings(d.preferences(), notBackedUp));
    return { ...view, tasks: buildTaskFeed(tasks, view.vms), preferences: d.preferences() };
  }

  async function loadRestorePlan(name: string, type: "qemu" | "lxc", ticket: string) {
    const content = type === "qemu" ? "images" : "rootdir";
    const [storages, nextId] = await Promise.all([pve.get<RawStorage[]>(`/nodes/${encodeURIComponent(name)}/storage?content=${content}`, ticket), pve.get<string | number>("/cluster/nextid", ticket)]);
    return { nextId: Number(nextId), storages: storages.filter(usable).map((s) => s.storage) };
  }

  async function loadCreatePlan(name: string, kind: "qemu" | "lxc", ticket: string) {
    const base = `/nodes/${encodeURIComponent(name)}`;
    const content = kind === "qemu" ? "iso" : "vztmpl";
    const [disks, media, bridges, status, nextId] = await Promise.all([
      pve.get<RawStorage[]>(`${base}/storage?content=${kind === "qemu" ? "images" : "rootdir"}`, ticket),
      pve.get<RawStorage[]>(`${base}/storage?content=${content}`, ticket),
      pve.get<{ iface: string }[]>(`${base}/network?type=any_bridge`, ticket),
      pve.get<RawStatus>(`${base}/status`, ticket),
      pve.get<string | number>("/cluster/nextid", ticket),
    ]);
    const files = await Promise.all(
      media.filter(usable).map((s) => pve.get<{ volid: string }[]>(`${base}/storage/${encodeURIComponent(s.storage)}/content?content=${content}`, ticket).catch(() => [])),
    );
    return {
      nextId: String(nextId),
      storages: disks.filter(usable).map((s) => ({ name: s.storage, freeGb: Math.round((s.avail ?? 0) / 1024 ** 3), shared: s.shared === 1, snapshots: takesSnapshots(kind, s.type ?? "") })),
      installers: files.flat().map((f) => ({ volid: f.volid, label: installerLabel(f.volid) })),
      mediaStorages: media.filter(usable).map((s) => s.storage),
      bridges: bridges.map((b) => b.iface),
      cores: Number(status.cpuinfo?.cpus ?? 0),
      memoryGb: Math.floor((status.memory?.total ?? 0) / 1024 ** 3),
    };
  }

  return { loadOverview, loadRestorePlan, loadCreatePlan };
}
