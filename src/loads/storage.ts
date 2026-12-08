/** Reading disks and storage: one node's map (ADR 0014), its disks, and leftover disks. (ADR 0046: moved out of server.ts, given what it reads.) */

import type { Session } from "../auth.js";
import type { Leftover } from "../health.js";
import type { Overview } from "../model.js";
import { seesAllGuestsFrom } from "../preferences.js";
import { type PveClient, PveError } from "../pve.js";
import { type GuestRefs, type RawLvm, type RawMount, type RawStorageStatus, type RawVolume, type RawZfsDetail, buildStorageMap } from "../storage-map.js";
import { type RawDisk, type RawStorageConfig, eraseBlocker, readHardDisks } from "../storage.js";

/** The one Proxmox call a loader makes: a read, as the signed-in person. */
type Reader = Pick<PveClient, "get">;

export interface StorageLoadDeps {
  pve: Reader;
  overview: (session: Session) => Promise<Overview>;
}

export function createStorageLoads(d: StorageLoadDeps) {
  const { pve } = d;
  /** Drives guests on this node use directly, by device path, so they never look free to wipe. */
  const passedThrough = (name: string, data: Overview) => data.vms.filter((v) => v.node === name).flatMap((v) => v.devices.map((device) => ({ device, guest: v.name })));

  /**
   * The node's drives. Anything that can erase one passes a fresh overview, so a guest added a moment ago counts, and
   * every drive is blocked when BossMox can't be sure no guest uses it (review S1).
   */
  const nodeDisks = async (name: string, ticket: string, data: Overview) => {
    const [raw, seesAll] = await Promise.all([pve.get<RawDisk[]>(`/nodes/${encodeURIComponent(name)}/disks/list?include-partitions=1`, ticket), seesAllGuests(ticket)]);
    return readHardDisks(raw, passedThrough(name, data), eraseBlocker(guestRefs(data), seesAll));
  };

  /** Every leftover disk with its size, asked of the storage that holds it. A size it can't read is left as unknown. */
  async function leftoverDisks(vms: Overview["vms"], ticket: string): Promise<Leftover[]> {
    const list = vms.flatMap((v) =>
      v.leftover.map((d) => ({ vmid: v.id, guest: v.name, node: v.node, type: (v.type === "lxc" ? "lxc" : "qemu") as Leftover["type"], slot: d.slot, volume: d.volume })),
    );
    return Promise.all(
      list.map(async (d) => {
        const storage = d.volume.split(":")[0] ?? "";
        const info = await pve.get<{ size?: number }>(`/nodes/${encodeURIComponent(d.node)}/storage/${encodeURIComponent(storage)}/content/${encodeURIComponent(d.volume)}`, ticket).catch(() => null);
        return { ...d, sizeGb: info?.size ? Math.round((info.size / 1024 ** 3) * 10) / 10 : null };
      }),
    );
  }

  /**
   * Everything one node says about its disks and storage, asked in parallel (ADR 0014). A part the person's account
   * can't read comes back empty, so the map still shows what it can, with those pools under "disk not identified".
   */
  async function loadStorageMap(name: string, session: Session) {
    return storageMapFor(name, session.ticket, await d.overview(session));
  }

  async function storageMapFor(name: string, t: string, data: Overview) {
    const base = `/nodes/${encodeURIComponent(name)}`;
    const quiet = <T>(p: Promise<T>, fallback: T) =>
      p.catch((err) => {
        if (err instanceof PveError && err.status === 401) throw err;
        return fallback;
      });
    const [disks, lvm, zfsList, directory, config, status, nodeStatus, seesAll] = await Promise.all([
      quiet(pve.get<RawDisk[]>(`${base}/disks/list?include-partitions=1`, t), []),
      quiet(pve.get<RawLvm>(`${base}/disks/lvm`, t), null),
      quiet(pve.get<{ name: string }[]>(`${base}/disks/zfs`, t), []),
      quiet(pve.get<RawMount[]>(`${base}/disks/directory`, t), []),
      pve.get<RawStorageConfig[]>("/storage", t),
      pve.get<RawStorageStatus[]>(`${base}/storage`, t),
      quiet(pve.get<{ rootfs?: { total?: number } }>(`${base}/status`, t), {}),
      seesAllGuests(t),
    ]);
    const zfsEntries = await Promise.all(zfsList.map(async (z) => [z.name, await quiet(pve.get<RawZfsDetail>(`${base}/disks/zfs/${encodeURIComponent(z.name)}`, t), {})] as const));
    const active = status.filter((s) => s.enabled !== 0 && s.active === 1);
    const unreadable: string[] = [];
    const contentEntries = await Promise.all(
      active.map(
        async (s) =>
          [
            s.storage,
            await quiet(pve.get<RawVolume[]>(`${base}/storage/${encodeURIComponent(s.storage)}/content`, t), null).then((v) => {
              if (v === null) unreadable.push(s.storage);
              return v ?? [];
            }),
          ] as const,
      ),
    );
    const map = buildStorageMap(
      {
        node: name,
        disks,
        lvm,
        zfs: Object.fromEntries(zfsEntries),
        directory,
        config,
        status,
        rootfs: nodeStatus.rootfs ?? null,
        content: Object.fromEntries(contentEntries),
        contentUnknown: unreadable,
        passedThrough: passedThrough(name, data),
        guests: guestRefs(data),
        allNodesOnline: data.nodes.every((n) => n.online),
        seesAllGuests: seesAll,
      },
      data.nodes.length > 1,
    );
    return { map, diskList: readHardDisks(disks, passedThrough(name, data), eraseBlocker(guestRefs(data), seesAll)), config, directory };
  }

  /** Whether this account can see every guest. Without it, a guest it can't see looks like a deleted one. */
  async function seesAllGuests(ticket: string): Promise<boolean> {
    // Every path, not only /vms: a NoAccess further down hides guests (review 2, S1).
    const perms = await pve.get<Record<string, Record<string, number>>>("/access/permissions", ticket).catch((): Record<string, Record<string, number>> => ({}));
    return seesAllGuestsFrom(perms);
  }

  const guestRefs = (data: Overview): GuestRefs[] => data.vms.map((v) => ({ vmid: v.id, name: v.name, known: v.configLoaded, refs: v.refs }));

  return { passedThrough, nodeDisks, leftoverDisks, loadStorageMap, storageMapFor, seesAllGuests, guestRefs };
}
