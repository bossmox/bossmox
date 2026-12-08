/** Reading every backup on every node, once per shared storage. (ADR 0046: moved out of server.ts, given what it reads.) */

import { type BackupSource, type RawBackupFile, type RawBackupJob, buildBackups } from "../backups.js";
import type { Overview } from "../model.js";
import { type Preferences, scheduleWarnings } from "../preferences.js";
import type { PveClient } from "../pve.js";
import { type RawStorage, usable } from "./guests.js";

/** The one Proxmox call a loader makes: a read, as the signed-in person. */
type Reader = Pick<PveClient, "get">;

export interface BackupsLoadDeps {
  pve: Reader;
  preferences: () => Preferences;
  loadOverview: (ticket: string) => Promise<Overview>;
}

export function createBackupsLoads(d: BackupsLoadDeps) {
  const { pve } = d;

  async function loadBackups(ticket: string) {
    const data = await d.loadOverview(ticket);
    const online = data.nodes.filter((n) => n.online).map((n) => n.name);
    const sharedSeen = new Set<string>();
    const perNode = await Promise.all(
      online.map(async (node) => {
        const base = `/nodes/${encodeURIComponent(node)}/storage`;
        const storages = (await pve.get<RawStorage[]>(`${base}?content=backup`, ticket)).filter(usable);
        return { node, base, storages };
      }),
    );
    const reads: Promise<BackupSource[]>[] = [];
    for (const { node, base, storages } of perNode) {
      for (const s of storages) {
        // Storage shared between servers holds the same files, so read it once.
        if (s.shared === 1) {
          if (sharedSeen.has(s.storage)) continue;
          sharedSeen.add(s.storage);
        }
        reads.push(
          pve
            .get<RawBackupFile[]>(`${base}/${encodeURIComponent(s.storage)}/content?content=backup`, ticket)
            .then((files) => files.map((file) => ({ node, storage: s.storage, file })))
            .catch(() => []),
        );
      }
    }
    const [files, backupJobs, notBackedUp] = await Promise.all([
      Promise.all(reads),
      pve.get<RawBackupJob[]>("/cluster/backup", ticket).catch(() => []),
      pve.get<{ vmid: number }[]>("/cluster/backup-info/not-backed-up", ticket).catch(() => []),
    ]);
    return {
      ...buildBackups(
        files.flat(),
        data.vms.map((v) => ({ id: v.id, name: v.name })),
        backupJobs,
        scheduleWarnings(d.preferences(), notBackedUp),
      ),
      backupsElsewhere: d.preferences().backupsElsewhere,
    };
  }

  return { usable, loadBackups };
}
