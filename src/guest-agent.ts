/**
 * What the QEMU guest agent tells about the inside of a VM (0.3.7): its system, name and disk space. Each piece is
 * optional, since an agent may answer some questions and not others (Windows agents differ from Linux ones).
 */
import { HttpError } from "./http-error.js";

const GB = 1024 ** 3;
const round = (n: number) => Math.round(n * 10) / 10;
/** Pseudo filesystems that aren't disks a person would care about. */
const SKIP_FS = /^(tmpfs|devtmpfs|overlay|squashfs|proc|sysfs|cgroup2?|efivarfs|vfat)$/i;

export interface Inside {
  os?: string;
  host?: string;
  disks: { mount: string; type: string; usedGb: number; totalGb: number }[];
}

const result = (r: PromiseSettledResult<unknown>) => (r.status === "fulfilled" ? ((r.value as { result?: unknown })?.result ?? r.value) : undefined);

export function agentInside(os: PromiseSettledResult<unknown>, host: PromiseSettledResult<unknown>, fs: PromiseSettledResult<unknown>): Inside {
  const o = result(os) as Record<string, unknown> | undefined;
  const h = result(host) as Record<string, unknown> | undefined;
  const f = result(fs);
  const name = typeof o?.["pretty-name"] === "string" ? o["pretty-name"] : typeof o?.name === "string" ? `${o.name}${typeof o["version"] === "string" ? ` ${o["version"]}` : ""}` : undefined;
  const disks = (Array.isArray(f) ? f : [])
    .filter((d) => d && typeof d.mountpoint === "string" && typeof d.type === "string" && !SKIP_FS.test(d.type) && Number(d["total-bytes"]) > 0)
    .map((d) => ({ mount: String(d.mountpoint).slice(0, 200), type: String(d.type).slice(0, 20), usedGb: round(Number(d["used-bytes"] ?? 0) / GB), totalGb: round(Number(d["total-bytes"]) / GB) }))
    .slice(0, 20);
  return {
    ...(name ? { os: String(name).slice(0, 120) } : {}),
    ...(typeof h?.["host-name"] === "string" ? { host: String(h["host-name"]).slice(0, 120) } : {}),
    disks,
  };
}

/** A user name the agent passes to the guest's own password tool: Linux names, Windows names with spaces or a dot. */
const USER = /^[A-Za-z0-9_.][A-Za-z0-9_. @-]{0,63}$/;
const NO_CONTROL = /^\P{Cc}+$/u;

export function passwordForm(body: Record<string, unknown>, id: string): { username: string; password: string } {
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!USER.test(username)) throw new HttpError(400, "That user name isn't valid.");
  // The confirm names the VM, as every other action on a guest does (rule 3, review 0.3.7): a dialog drawn for one VM
  // can't set a password in another.
  if (body.confirm !== id) throw new HttpError(400, "That wasn't confirmed.");
  if (password.length < 5 || password.length > 1024 || !NO_CONTROL.test(password)) throw new HttpError(400, "A password is 5 to 1024 characters, on one line.");
  return { username, password };
}
