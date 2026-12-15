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
} from "../vm-devices.js";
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
    if (unused) await pve.put<null>(`${path}/config`, who, { delete: unused });
  };
  const stopped = async (path: string, who: Parameters<Action>[1], why: string) => {
    const status = await pve.get<{ status?: string }>(`${path}/status/current`, who.ticket);
    if (status.status !== "stopped") throw new HttpError(409, `Shut it down first: ${why}`);
  };
  return {
    "device-change": async (name, who, body) => {
      const { path } = vm(name, body);
      const form = await withConfig(path, who, (cfg) => changeDevice(text(body.kind, 12), cfg, text(body.slot, 16), body.shown, body.changes));
      await put(path, who, form);
      return null;
    },
    "disk-detach": async (name, who, body) => {
      const { path } = vm(name, body);
      const form = await withConfig(path, who, (cfg) => detachDiskForm(cfg, text(body.disk, 16), body.confirm));
      await put(path, who, form);
      return null;
    },
    "disk-attach": async (name, who, body) => {
      const { path } = vm(name, body);
      const form = await withConfig(path, who, (cfg) => attachDiskForm(cfg, text(body.unused, 12), text(body.bus, 8), body.confirm));
      await put(path, who, form);
      return null;
    },
    "disk-bus": async (name, who, body) => {
      const { path } = vm(name, body);
      await stopped(path, who, "a disk can't change bus while the VM runs.");
      const plan = await withConfig(path, who, (cfg) => busPlan(cfg, text(body.disk, 16), text(body.bus, 8), body.shown));
      await put(path, who, { delete: plan.from });
      // Proxmox now keeps it as an unused disk; attaching it on the new slot takes it from there.
      try {
        await put(path, who, { [plan.to]: plan.value, ...(plan.boot ? { boot: plan.boot } : {}) });
      } catch (err) {
        const why = err instanceof Error ? err.message : "Proxmox didn't answer.";
        throw new HttpError(502, `${plan.from} was detached, but attaching it as ${plan.to} failed (${why}). It's kept as an unused disk: attach it again from the Hardware tab.`);
      }
      return plan.dropped.length ? { dropped: plan.dropped } : null;
    },
    "disc-drive-add": async (name, who, body) => {
      const { path } = vm(name, body);
      const form = await withConfig(path, who, (cfg) => addDiscDriveForm(cfg, text(body.bus, 8)));
      await put(path, who, form);
      return null;
    },
    "disc-drive-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      const form = await withConfig(path, who, (cfg) => removeDiscDriveForm(cfg, text(body.slot, 12), body.confirm));
      await put(path, who, form);
      return null;
    },
    "firmware-add": async (name, who, body) => {
      const { path } = vm(name, body);
      const storage = text(body.storage, 64);
      const fileStorage = await keepsFiles(name, storage, who.ticket);
      const what = text(body.what, 8);
      if (what !== "efi" && what !== "tpm") throw new HttpError(400, "That request isn't valid.");
      const form = await withConfig(path, who, (cfg) => (what === "efi" ? addEfiDiskForm(cfg, storage, fileStorage) : addTpmForm(cfg, storage, fileStorage)));
      await put(path, who, form);
      return null;
    },
    "firmware-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      const slot = text(body.slot, 12);
      const before = await withConfig(path, who, (cfg) => ({ volume: String(cfg[slot] ?? "").split(",")[0] ?? "", form: removeFirmwareForm(cfg, slot, body.confirm) }));
      await put(path, who, before.form);
      await eraseLeftover(path, who, before.volume);
      return null;
    },
    "serial-add": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await withConfig(path, who, (cfg) => addSerialForm(cfg)));
      return null;
    },
    "serial-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await withConfig(path, who, (cfg) => removeSerialForm(cfg, text(body.slot, 12), body.confirm)));
      return null;
    },
    "folder-add": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await withConfig(path, who, (cfg) => addSharedFolderForm(cfg, body.folder)));
      return null;
    },
    "folder-remove": async (name, who, body) => {
      const { path } = vm(name, body);
      await put(path, who, await withConfig(path, who, (cfg) => removeSharedFolderForm(cfg, text(body.slot, 12), body.confirm)));
      return null;
    },
  };
}
