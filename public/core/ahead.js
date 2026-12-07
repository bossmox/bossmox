/* Loading what each window shows before it's opened. */
import { $ } from "./dom.js";
import { signal } from "./api.js";
import { S, wins } from "./state.js";
import { onlineNodes } from "./live.js";
import { loadTaskLog } from "../apps/tasks/tasks.js";
import { loadAddress } from "../apps/vms/detail.js";
import { checkSnapshots } from "../apps/vms/lifecycle.js";
import { loadCpuTypes, loadWaiting } from "../apps/vms/settings.js";
import { loadServer } from "../apps/nodes/nodes.js";
import { loadDisks, loadStorage, loadStorageMap } from "../apps/storage/pools.js";
import { drawNetwork } from "../apps/network/network.js";
import { loadBackups } from "../apps/backups/backups.js";

export async function loadAhead() {
  if (S.loadingAhead || !S.data) return;
  S.loadingAhead = true;
  const run = S.loadRun;
  const first = !S.loadedAhead;
  S.loadedAhead = true;
  S.aheadRuns = (S.aheadRuns ?? 0) + 1;
  try {
    if (first || wins.monitor) {
      for (const n of S.data.nodes.filter((x) => x.online)) {
        if (run !== S.loadRun) return;
        await loadServer(n.name);
      }
    }
    if (first || wins.network) {
      for (const n of (S.data?.nodes ?? []).filter((x) => x.online)) {
        if (run !== S.loadRun) return;
        const net = await signal(`api/network?server=${encodeURIComponent(n.name)}`).catch(() => null);
        if (!net || run !== S.loadRun) continue;
        const changed = JSON.stringify(net) !== JSON.stringify(S.nets[n.name]);
        S.nets[n.name] = net;
        if (changed && n.name === S.netServer && $("#netdetail")) drawNetwork(net);
      }
    }
    if (first) await loadCpuTypes(onlineNodes()[0]);
    if (first || wins.tasklog) await loadTaskLog();
    if (first || wins.storage) await loadStorage();
    if (first || S.aheadRuns % 10 === 0) {
      for (const node of onlineNodes()) {
        if (run !== S.loadRun) return;
        if (!wins.storage || node !== S.storeNode) await loadStorageMap(node);
      }
    }
    // Disks answer slowly and rarely change, but a failing one should still reach the desktop.
    if (first || wins.storage || S.aheadRuns % 10 === 0) {
      for (const node of onlineNodes()) {
        if (run !== S.loadRun) return;
        await loadDisks(node);
      }
    }
    // Backups mean asking every storage on every node, so this one runs a third as often.
    if (first || (wins.backups && S.aheadRuns % 3 === 0)) await loadBackups();
    if (first || wins.vms) {
      for (const v of S.data?.vms ?? []) {
        if (run !== S.loadRun) return;
        if (v.running) await loadAddress(v);
        if (!v.template) await loadWaiting(v);
        if (!v.template) await checkSnapshots(v);
      }
    }
  } finally {
    S.loadingAhead = false;
  }
}
