/**
 * 0.3.8, every VM tool (ADR 0056): change a device in place, move a disk between slots, disc drives, the EFI disk
 * and TPM, serial ports and shared folders. VMs only; Proxmox checks the person's own rights on every call.
 */
import type { RawConfig } from "../model.js";
import { changeDevice } from "../device-options.js";
import {
  addDiscDriveForm,
  addEfiDiskForm,
  addSerialForm,
  addSharedFolderForm,
  addTpmForm,
  attachDiskForm,
  busPlan,
  detachDiskForm,
  removeDiscDriveForm,
  removeFirmwareForm,
  removeSerialForm,
  removeSharedFolderForm,
  withDigest,
} from "../vm-devices.js";
import { PveError } from "../pve.js";
import { text } from "../checks.js";
import type { ActionContext } from "../server.js";
import type { Action } from "./action.js";
import { HttpError } from "../http-error.js";

export function vmToolActions(c: ActionContext): Record<string, Action> {
  const { guestPath, keepsFiles, kindOf, withConfig, pve } = c;
  /** Every action here is for a VM: a container's devices are other kinds of thing. */
  const vm = (name: string, body: Record<string, unknown>) => {
    if (kindOf(body) !== "qemu") throw new HttpError(400, "That's for VMs only.");
    return guestPath(name, body);
  };
  const put = (path: string, who: Parameters<Action>[1], form: Record<string, string>) => pve.put<string | null>(`${path}/config`, who, form);
  /** Proxmox keeps a removed disk as unused; when the person chose erase, that copy goes too. */
  const eraseLeftover = async (path: string, who: Parameters<Action>[1], volume: string) => {
    const after = await pve.get<RawConfig>(`${path}/config`, who.ticket);
    const unused = Object.entries(after).find(([k, v]) => /^unused\d+$/.test(k) && String(v).split(",")[0] === volume)?.[0];
    if (unused) await pve.put<null>(`${path}/config`, who, withDigest({ delete: unused }, after));
  };
  /** The form, built from the config as read, carrying that config's digest (review 0.3.8). */
  const formOf = (path: string, who: Parameters<Action>[1], build: (cfg: RawConfig) => Record<string, string>) => withConfig(path, who, (cfg) => withDigest(build(cfg), cfg));
  const stopped = async (path: string, who: Parameters<Action>[1], why: string) => {
    const status = await pve.get<{ status?: string }>(`${path}/status/current`, who.ticket);
    if (status.status !== "stopped") throw new HttpError(409, `Shut it down first: ${why}`);
  };
  return {
    "device-change": async (name, who, body) => {
      const { path } = vm(name, body);
      const kind = text(body.kind, 12);
      const changes = body.changes && typeof body.changes === "object" ? (body.changes as Record<string, unknown>) : {};
      // A card's bridge has to be one this node has (review 0.3.8).
      const bridges =
        kind === "nic" && Object.hasOwn(changes, "bridge")
          ? (await pve.get<{ iface?: string }[]>(`/nodes/${encodeURIComponent(name)}/network?type=any_bridge`, who.ticket)).map((b) => String(b.iface ?? "")).filter(Boolean)
          : [];
      await put(path, who, await formOf(path, who, (cfg) => changeDevice(kind, cfg, text(body.slot, 16), body.shown, body.changes, bridges)));
      return null;
    },
    "disk-detach": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => detachDiskForm(cfg, text(body.disk, 16), body.confirm, body.shown)));
      return null;
    },
    "disk-attach": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => attachDiskForm(cfg, text(body.unused, 12), text(body.bus, 8), body.confirm)));
      return null;
    },
    "disk-bus": async (name, who, body) => {
      const { path } = vm(name, body);
      await stopped(path, who, "a disk can't change bus while the VM runs.");
      const plan = await withConfig(path, who, (cfg) => ({ ...busPlan(cfg, text(body.disk, 16), text(body.bus, 8), body.shown), first: withDigest({ delete: text(body.disk, 16) }, cfg) }));
      await put(path, who, plan.first);
      // Proxmox now keeps it as an unused disk; attaching it on the new slot takes it from there.
      try {
        await put(path, who, { [plan.to]: plan.value, ...(plan.boot ? { boot: plan.boot } : {}) });
      } catch (err) {
        // Signed out or not allowed is said as such; otherwise Proxmox's own reason (review 0.3.8).
        // Signed out is said as such. Anything else, "not allowed" included, still says the disk was detached.
        if (err instanceof PveError && err.status === 401) throw err;
        const why =
          err instanceof PveError && err.status === 403
            ? "your Proxmox account isn't allowed to"
            : err instanceof PveError && err.reason
              ? err.reason
              : err instanceof Error
                ? err.message
                : "Proxmox didn't answer.";
        throw new HttpError(502, `${plan.from} was detached, but attaching it as ${plan.to} failed (${why}). It's kept as an unused disk: attach it again from the Hardware tab.`);
      }
      // What the new bus doesn't have was said in the dialog before the move (review 0.3.8).
      return null;
    },
    "disc-drive-add": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => addDiscDriveForm(cfg, text(body.bus, 8))));
      return null;
    },
    "disc-drive-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => removeDiscDriveForm(cfg, text(body.slot, 12), body.confirm, body.shown)));
      return null;
    },
    "firmware-add": async (name, who, body) => {
      const { path } = vm(name, body);
      const storage = text(body.storage, 64);
      const fileStorage = await keepsFiles(name, storage, who.ticket);
      const what = text(body.what, 8);
      if (what !== "efi" && what !== "tpm") throw new HttpError(400, "That request isn't valid.");
      await put(path, who, await formOf(path, who, (cfg) => (what === "efi" ? addEfiDiskForm(cfg, storage, fileStorage) : addTpmForm(cfg, storage, fileStorage))));
      return null;
    },
    "firmware-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      // On a running VM Proxmox only queues the removal, so the volume would survive as an unused disk (review 0.3.8).
      await stopped(path, who, "an EFI disk or TPM can only be erased while the VM is off.");
      const slot = text(body.slot, 12);
      const before = await withConfig(path, who, (cfg) => ({ volume: String(cfg[slot] ?? "").split(",")[0] ?? "", form: withDigest(removeFirmwareForm(cfg, slot, body.confirm, body.shown), cfg) }));
      await put(path, who, before.form);
      await eraseLeftover(path, who, before.volume);
      return null;
    },
    "serial-add": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => addSerialForm(cfg)));
      return null;
    },
    "serial-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => removeSerialForm(cfg, text(body.slot, 12), body.confirm, body.shown)));
      return null;
    },
    "folder-add": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => addSharedFolderForm(cfg, body.folder)));
      return null;
    },
    "folder-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await formOf(path, who, (cfg) => removeSharedFolderForm(cfg, text(body.slot, 12), body.confirm, body.shown)));
      return null;
    },
  };
}

/**
 * What the audit line names for each VM tool: the field that action reads, and nothing it doesn't (review 0.3.8). The
 * request's own words, cut to size; auditLine cleans them.
 */
export function vmToolAudit(action: string, body: Record<string, unknown>): Record<string, string> {
  const t = (v: unknown, n: number) => text(v, n);
  const folder = body.folder && typeof body.folder === "object" ? (body.folder as Record<string, unknown>).dirid : undefined;
  const pick: Record<string, Record<string, string>> = {
    "device-change": { slot: t(body.slot, 16), kind: t(body.kind, 12) },
    "disk-detach": { slot: t(body.disk, 16) },
    "disk-bus": { slot: t(body.disk, 16), bus: t(body.bus, 8) },
    "disk-attach": { slot: t(body.unused, 12), bus: t(body.bus, 8) },
    "disc-drive-add": { bus: t(body.bus, 8) },
    "disc-drive-remove": { slot: t(body.slot, 12) },
    "firmware-add": { what: t(body.what, 8) },
    "firmware-remove": { slot: t(body.slot, 12) },
    "serial-add": {},
    "serial-remove": { slot: t(body.slot, 12) },
    "folder-add": { folder: t(folder, 40) },
    "folder-remove": { slot: t(body.slot, 12) },
  };
  const out = Object.hasOwn(pick, action) ? pick[action] : {};
  return Object.fromEntries(Object.entries(out ?? {}).filter(([, v]) => v));
}
