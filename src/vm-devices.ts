/**
 * 0.3.8, every VM tool: moving a disk between slots (detach, attach, another bus), disc drives, the EFI disk and TPM,
 * serial ports and shared folders. Each returns the form for Proxmox's config call; checks a person can read come
 * out as HardwareError.
 */
import { bootDisk, cloudInitDrive, HardwareError } from "./hardware.js";
import { PVE_SCHEMA } from "./pve-schema.js";
import { checkField, fieldsOf, SchemaError, type SchemaField } from "./schema-check.js";

type Config = Record<string, string | number | undefined>;

const DISK = /^(scsi|virtio|sata|ide)\d+$/;
const BUSES: Record<string, number> = { scsi: 31, virtio: 16, sata: 6, ide: 4 };
const UNUSED = /^unused\d+$/;
const STORAGE = /^(?!\.+$)[\w.-]{1,64}$/;
const VOLUME = /^[\w.-]{1,64}:[\w./+-]{1,200}$/;

const isDisc = (v: unknown) => String(v ?? "").includes("media=cdrom");
const volumeOf = (v: unknown) => String(v ?? "").split(",")[0] ?? "";

/** The first free slot on a bus. ide2 is where a VM's disc usually is, so a disk goes there last. */
function freeSlot(bus: string, config: Config): string {
  const limit = Object.hasOwn(BUSES, bus) ? BUSES[bus] : undefined;
  if (!limit) throw new HardwareError("Pick scsi, virtio, sata or ide.");
  const order = Array.from({ length: limit }, (_, i) => `${bus}${i}`);
  if (bus === "ide") order.push(...order.splice(2, 1));
  const free = order.find((s) => config[s] === undefined);
  if (!free) throw new HardwareError(`This VM has no free ${bus} slot.`);
  return free;
}

/** A disk the person can move about: a real disk on this VM, not a disc drive or the cloud-init drive. */
function aDisk(config: Config, slot: string) {
  if (!DISK.test(slot) || config[slot] === undefined) throw new HardwareError("That disk isn't on this VM any more.");
  if (isDisc(config[slot])) throw new HardwareError("That's a disc drive, not a disk.");
  if (slot === cloudInitDrive(config)) throw new HardwareError("That's the cloud-init drive, not a disk.");
}

/**
 * The slot still holds what the page showed (review 0.3.8): if someone else swapped the device meanwhile, the confirm
 * named the old one, so nothing is done.
 */
function sameAsShown(config: Config, slot: string, shown: unknown) {
  if (shown !== String(config[slot] ?? "")) throw new HardwareError("That changed since BossMox looked. Check again.");
}

/**
 * Proxmox's config digest goes with a write, so Proxmox itself refuses it if the config changed after BossMox read it
 * (review 0.3.8). A digest that isn't one is left off rather than sent.
 */
export function withDigest(form: Record<string, string>, config: Config): Record<string, string> {
  const digest = String(config.digest ?? "");
  return /^[0-9a-f]{40,64}$/.test(digest) ? { ...form, digest } : form;
}

/** Detach: Proxmox keeps the disk as an unused disk of this VM, so it can be attached again. */
export function detachDiskForm(config: Config, slot: string, confirm: unknown, shown: unknown): Record<string, string> {
  aDisk(config, slot);
  if (confirm !== slot) throw new HardwareError("That wasn't confirmed.");
  sameAsShown(config, slot, shown);
  if (slot === bootDisk("qemu", config)) throw new HardwareError("That's the disk it starts from. Change what it starts from first, on the Hardware tab.");
  return { delete: slot };
}

/** Attach an unused disk on the bus asked for. The person confirms the volume they saw. */
export function attachDiskForm(config: Config, unused: string, bus: string, confirm: unknown): Record<string, string> {
  if (!UNUSED.test(unused) || config[unused] === undefined) throw new HardwareError("That unused disk isn't on this VM any more.");
  const volume = volumeOf(config[unused]);
  if (confirm !== volume || !VOLUME.test(volume)) throw new HardwareError("That disk has changed since BossMox looked. Check again.");
  return { [freeSlot(bus, config)]: volume };
}

/**
 * Move a disk to another bus (for example IDE to SCSI after installing drivers). The options that bus has go with it;
 * the rest stay behind, as Proxmox can't set them there. Where the disk sat in the boot order, the new slot takes its
 * place. Done in two steps by the action: detach, then attach.
 */
export function busPlan(config: Config, slot: string, bus: string, shown: unknown) {
  aDisk(config, slot);
  if (shown !== String(config[slot])) throw new HardwareError("That disk changed since BossMox looked. Check again.");
  if (slot.replace(/\d+$/, "") === bus) throw new HardwareError(`It's already on ${bus}.`);
  const to = freeSlot(bus, config);
  const dropped = busDrops(String(config[slot]), bus);
  const pieces = String(config[slot]).split(",");
  const kept = pieces.filter((p, i) => i === 0 || !dropped.includes(p.split("=")[0] ?? ""));
  const boot = String(config.boot ?? "");
  const order = /(^|,)order=([^,]*)/.exec(boot)?.[2];
  const newBoot = order?.split(";").includes(slot)
    ? boot.replace(
        `order=${order}`,
        `order=${order
          .split(";")
          .map((s) => (s === slot ? to : s))
          .join(";")}`,
      )
    : null;
  return { from: slot, to, volume: volumeOf(config[slot]), value: kept.join(","), dropped, boot: newBoot };
}

/**
 * The options of a disk's value that another bus doesn't have, by name: the dialog says them before the move
 * (review 0.3.8). Names only, never their values.
 */
export function busDrops(value: string, bus: string): string[] {
  if (!Object.hasOwn(BUSES, bus)) throw new HardwareError("Pick scsi, virtio, sata or ide.");
  const target = fieldsOf(PVE_SCHEMA, "PUT /nodes/{node}/qemu/{vmid}/config")[`${bus}[n]`] as SchemaField;
  return value
    .split(",")
    .slice(1)
    .map((p) => p.split("=")[0] ?? "")
    .filter((k) => k && !Object.hasOwn(target.parts ?? {}, k));
}

/** A new, empty disc drive. */
export function addDiscDriveForm(config: Config, bus: string): Record<string, string> {
  if (bus !== "ide" && bus !== "sata" && bus !== "scsi") throw new HardwareError("A disc drive goes on ide, sata or scsi.");
  const slot = bus === "ide" && config.ide2 === undefined ? "ide2" : freeSlot(bus, config);
  return { [slot]: "none,media=cdrom" };
}

export function removeDiscDriveForm(config: Config, slot: string, confirm: unknown, shown: unknown): Record<string, string> {
  if (!DISK.test(slot) || !isDisc(config[slot]) || slot === cloudInitDrive(config)) throw new HardwareError("That disc drive isn't on this VM any more.");
  if (confirm !== slot) throw new HardwareError("That wasn't confirmed.");
  sameAsShown(config, slot, shown);
  return { delete: slot };
}

/** The EFI disk UEFI keeps its settings on, made as Create makes it (4 MB, Microsoft's keys enrolled). */
export function addEfiDiskForm(config: Config, storage: string, fileStorage: boolean): Record<string, string> {
  if (config.efidisk0 !== undefined) throw new HardwareError("This VM already has an EFI disk.");
  if (!STORAGE.test(storage)) throw new HardwareError("Pick where it goes.");
  return { efidisk0: `${storage}:1,efitype=4m,pre-enrolled-keys=1${fileStorage ? ",format=qcow2" : ""}` };
}

/** A TPM 2.0, which Windows 11 needs. */
export function addTpmForm(config: Config, storage: string, fileStorage: boolean): Record<string, string> {
  if (config.tpmstate0 !== undefined) throw new HardwareError("This VM already has a TPM.");
  if (!STORAGE.test(storage)) throw new HardwareError("Pick where it goes.");
  return { tpmstate0: `${storage}:1,version=v2.0${fileStorage ? ",format=qcow2" : ""}` };
}

/** Removing the EFI disk or TPM erases it: the action clears the unused disk Proxmox leaves. */
export function removeFirmwareForm(config: Config, slot: string, confirm: unknown, shown: unknown): Record<string, string> {
  if (slot !== "efidisk0" && slot !== "tpmstate0") throw new HardwareError("That request isn't valid.");
  if (config[slot] === undefined) throw new HardwareError(`This VM has no ${slot === "efidisk0" ? "EFI disk" : "TPM"}.`);
  if (confirm !== "erase") throw new HardwareError("That wasn't confirmed.");
  sameAsShown(config, slot, shown);
  return { delete: slot };
}

const SERIAL = /^serial[0-3]$/;
/** A serial port BossMox can open a console on: a socket, never one of the node's own ports. */
export function addSerialForm(config: Config): Record<string, string> {
  const free = ["serial0", "serial1", "serial2", "serial3"].find((s) => config[s] === undefined);
  if (!free) throw new HardwareError("This VM has all four serial ports in use.");
  return { [free]: "socket" };
}

export function removeSerialForm(config: Config, slot: string, confirm: unknown, shown: unknown): Record<string, string> {
  if (!SERIAL.test(slot) || config[slot] === undefined) throw new HardwareError("That serial port isn't on this VM any more.");
  if (confirm !== slot) throw new HardwareError("That wasn't confirmed.");
  sameAsShown(config, slot, shown);
  return { delete: slot };
}

/** A shared folder (virtiofs) from one of the cluster's folder mappings, with Proxmox's own options checked. */
export function addSharedFolderForm(config: Config, v: unknown): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HardwareError("That request isn't valid.");
  const free = Array.from({ length: 10 }, (_, i) => `virtiofs${i}`).find((s) => config[s] === undefined);
  if (!free) throw new HardwareError("This VM has all its shared folders in use.");
  const field = fieldsOf(PVE_SCHEMA, "PUT /nodes/{node}/qemu/{vmid}/config")["virtiofs[n]"] as SchemaField;
  const given = v as Record<string, unknown>;
  if (typeof given.dirid !== "string" || !given.dirid) throw new HardwareError("Pick one of the folders named in Settings.");
  if (Object.entries(config).some(([k, x]) => /^virtiofs\d$/.test(k) && /^(dirid=)?([^,]+)/.exec(String(x))?.[2] === given.dirid))
    throw new HardwareError(`${given.dirid} is already shared with this VM.`);
  try {
    return { [free]: checkField(field, given, "The shared folder") };
  } catch (err) {
    if (err instanceof SchemaError) throw new HardwareError(err.message);
    throw err;
  }
}

export function removeSharedFolderForm(config: Config, slot: string, confirm: unknown, shown: unknown): Record<string, string> {
  if (!/^virtiofs\d$/.test(slot) || config[slot] === undefined) throw new HardwareError("That shared folder isn't on this VM any more.");
  if (confirm !== slot) throw new HardwareError("That wasn't confirmed.");
  sameAsShown(config, slot, shown);
  return { delete: slot };
}

/** Everything else a VM has that the Hardware tab lists: firmware disks, serial ports, sound, folders, watchdog, RNG. */
export function readOtherDevices(config: Config) {
  const list: { slot: string; value: string }[] = [];
  for (const [k, v] of Object.entries(config)) if (/^(efidisk0|tpmstate0|serial[0-3]|parallel[0-2]|audio0|virtiofs\d|watchdog|rng0|ivshmem)$/.test(k)) list.push({ slot: k, value: String(v) });
  return list.sort((a, b) => a.slot.localeCompare(b.slot, undefined, { numeric: true }));
}
