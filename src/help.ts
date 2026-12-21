/**
 * Help articles (ADR 0044): Markdown files in docs/help, read once at startup into a fixed list. A request never names
 * a file: the page asks for all of them at once, and only the keys BossMox knows are read, so nothing in a request
 * can reach the file system.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { UPGRADE_HELP } from "./upgrade-check.js";

/**
 * The Help window's topics, each with its articles in reading order (ADR 0052, Rocky 2026-12-10: "we should have
 * topics, with documents under the topics - like a normal help menu would have"). The server's fixed table: a request
 * still never names a file (ADR 0044).
 */
export const HELP_TOPICS: readonly { id: string; title: string; keys: readonly string[] }[] = [
  { id: "updates", title: "Updating and restarting nodes", keys: ["update-all-nodes", "restart-a-node", "move-everything-back"] },
  {
    id: "guests",
    title: "VMs and containers",
    keys: ["several-at-once", "console", "pause-and-hibernate", "advanced-settings", "usb-and-pci-devices", "guest-agent", "cloud-init", "boot-order", "vm-hardware", "replication"],
  },
  { id: "moves", title: "Moving VMs and containers", keys: ["moving-a-guest", "move-network", "move-a-disk"] },
  { id: "ha", title: "High availability (HA)", keys: ["ha-basics", "ha-turning-off", "ha-and-restarts", "ha-rules"] },
  { id: "shutdown", title: "Shut down everything", keys: ["shut-down-everything", "start-them-again"] },
  { id: "nodes", title: "Nodes in the cluster", keys: ["add-a-node", "remove-a-node"] },
  { id: "health", title: "Health check and Settings", keys: ["health-check", "settings"] },
  // In the order the upgrade checker shows them.
  { id: "upgrade", title: "Upgrading Proxmox VE 8 to 9", keys: UPGRADE_HELP },
];

/** Every article BossMox ships. A key here with no file is logged and left out; the page says it isn't available. */
export const HELP_KEYS: readonly string[] = HELP_TOPICS.flatMap((t) => t.keys);

/** Articles longer than this are a mistake, not an article. */
const MAX_BYTES = 64 * 1024;

export function loadHelp(dir: string, warn: (msg: string) => void = console.warn): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of HELP_KEYS) {
    try {
      const text = readFileSync(path.join(dir, `${key}.md`), "utf8");
      if (Buffer.byteLength(text) > MAX_BYTES) warn(`Help article ${key} is too long; left out.`);
      else out[key] = text;
    } catch {
      warn(`Help article ${key} is missing; left out.`);
    }
  }
  return out;
}
