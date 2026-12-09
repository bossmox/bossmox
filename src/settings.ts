import { existsSync, readFileSync } from "node:fs";
import { writeJsonAtomic } from "./json-file.js";

export const settingsPath = (env: NodeJS.ProcessEnv) => env.BOSSMOX_SETTINGS ?? "/var/lib/bossmox/settings.json";

/** The settings the wizard is allowed to save. Anything else in the file is ignored. */
const SAVED = ["PVE_URL", "PVE_CA_FILE", "PVE_TLS_NAME", "BOSSMOX_ALLOWED_HOSTS"] as const;
export type Saved = Partial<Record<(typeof SAVED)[number], string>>;

/**
 * Fills in anything the environment doesn't already set, so scripted installs keep working
 * and win over the file. Returns true when there's still no Proxmox to talk to, which means setup mode.
 */
export function applySettings(env: NodeJS.ProcessEnv): boolean {
  const file = settingsPath(env);
  listFromSettings = false;
  if (!env.PVE_URL && existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
    for (const key of SAVED) {
      const value = saved[key];
      if (typeof value === "string" && value && env[key] === undefined) env[key] = value;
    }
    listFromSettings = Boolean(env.PVE_URL);
  }
  return !env.PVE_URL;
}

/** Whether the node list (PVE_URL) came from the saved settings, so BossMox may change it there (ADR 0047). */
let listFromSettings = false;
export const listOwnedBySettings = () => listFromSettings;

/** Changes some saved settings and keeps the rest. */
export function updateSettings(env: NodeJS.ProcessEnv, values: Saved) {
  const file = settingsPath(env);
  const saved = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Saved) : {};
  const next: Saved = {};
  for (const key of SAVED) {
    const value = values[key] ?? saved[key];
    if (typeof value === "string" && value) next[key] = value;
  }
  writeJsonAtomic(file, next);
}

/** Written to a temporary file first, so a power cut can't leave half a settings file. */
export function saveSettings(env: NodeJS.ProcessEnv, values: Saved) {
  const file = settingsPath(env);
  writeJsonAtomic(file, values);
}
