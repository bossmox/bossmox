/**
 * Frame 2 (ADR 0055): every VM and container option, from Proxmox's schema, under Advanced in guest settings.
 * The hand-written settings (src/guest-settings.ts) stay on top; this offers the rest.
 */
import { PVE_SCHEMA } from "./pve-schema.js";
import { checkable, checkField, fieldsOf, SchemaError, type SchemaField } from "./schema-check.js";

export type GuestKind = "qemu" | "lxc";

const OPERATION: Record<GuestKind, string> = {
  qemu: "PUT /nodes/{node}/qemu/{vmid}/config",
  lxc: "PUT /nodes/{node}/lxc/{vmid}/config",
};

/**
 * Never offered under Advanced, and refused if sent:
 * - set by BossMox's own settings screen (src/guest-settings.ts) or its own disk, network and device screens;
 * - Proxmox's request controls, not settings;
 * - settings that run code on the node itself;
 * - one-way or create-time settings.
 */
export const LEFT_OUT: Record<GuestKind, ReadonlySet<string>> = {
  qemu: new Set([
    // BossMox's own screens
    "name",
    "description",
    "tags",
    "onboot",
    "protection",
    "startup",
    "cores",
    "cpulimit",
    "memory",
    "sockets",
    "cpu",
    "numa",
    // Proxmox's old name for sockets: offered here it got around the Settings screen's limit (review 0.3.7)
    "smp",
    "balloon",
    "ostype",
    "machine",
    "bios",
    "scsihw",
    "vga",
    "agent",
    "tablet",
    "acpi",
    "kvm",
    // boot order screen (0.3.7); bootdisk and cdrom are Proxmox's old names for parts of it
    "boot",
    "bootdisk",
    "cdrom",
    // cloud-init screen (0.3.7)
    "nameserver",
    "searchdomain",
    "ciuser",
    "cipassword",
    "sshkeys",
    "cicustom",
    "citype",
    "ciupgrade",
    // SMBIOS has its own form, which writes the text as Proxmox's base64 (0.3.8)
    "smbios1",
    // disks with their own screens
    "efidisk0",
    "tpmstate0",
    // request controls
    "delete",
    "digest",
    "revert",
    "skiplock",
    "force",
    "node",
    "vmid",
    // runs code on the node
    "args",
    "hookscript",
    // one-way or create-time
    "template",
    "lock",
    "arch",
    "vmgenid",
  ]),
  lxc: new Set([
    "hostname",
    "description",
    "tags",
    "onboot",
    "protection",
    "startup",
    "cores",
    "cpulimit",
    "memory",
    "swap",
    "nameserver",
    "searchdomain",
    "features",
    "ostype",
    "unprivileged",
    "rootfs",
    "delete",
    "digest",
    "revert",
    "node",
    "vmid",
    "hookscript",
    "entrypoint",
    "env",
    "template",
    "lock",
    "arch",
  ]),
};

/** Numbered fields (disks, network cards, passthrough, mount points) belong to their own screens. */
const numbered = (name: string) => name.endsWith("[n]");

/** The fields offered under Advanced for one kind of guest, in name order. */
export function advancedFields(kind: GuestKind): [string, SchemaField][] {
  return Object.entries(fieldsOf(PVE_SCHEMA, OPERATION[kind])).filter(([name, f]) => !numbered(name) && !LEFT_OUT[kind].has(name) && f.type !== "array" && checkable(f));
}

/** What a settings screen shows for each Advanced field: its kind of input and Proxmox's own help. */
export function advancedForm(kind: GuestKind) {
  return advancedFields(kind).map(([name, f]) => ({
    name,
    type: f.parts ? "parts" : (f.type ?? "string"),
    help: f.description,
    ...(f.enum ? { choices: f.enum } : {}),
    ...(f.minimum !== undefined ? { min: f.minimum } : {}),
    ...(f.maximum !== undefined ? { max: f.maximum } : {}),
    ...(f.default !== undefined ? { default: f.default } : {}),
    ...(f.parts
      ? {
          parts: Object.entries(f.parts)
            .filter(([, p]) => p.alias === undefined)
            .map(([pn, p]) => ({
              name: pn,
              type: p.type ?? "string",
              help: p.description,
              ...(p.enum ? { choices: p.enum } : {}),
              ...(p.minimum !== undefined ? { min: p.minimum } : {}),
              ...(p.maximum !== undefined ? { max: p.maximum } : {}),
              ...(p.default !== undefined ? { default: p.default } : {}),
            })),
        }
      : {}),
  }));
}

/**
 * Turns Advanced changes into Proxmox's form. Only offered fields get through; an empty value means "back to
 * Proxmox's default" and goes in `delete`.
 */
export function advancedChanges(kind: GuestKind, changes: Record<string, unknown>) {
  const offered = new Map(advancedFields(kind));
  const form: Record<string, string> = {};
  const remove: string[] = [];
  for (const [name, value] of Object.entries(changes)) {
    const field = offered.get(name);
    if (!field) throw new SchemaError(`${name} can't be changed here.`);
    if (value === "" || value === null) remove.push(name);
    else {
      // A packed field with every part empty is no value at all: it goes back to Proxmox's default.
      const checked = checkField(field, value, name);
      if (checked === "") remove.push(name);
      else form[name] = checked;
    }
  }
  return { form, remove };
}

/** A packed value from a guest's config, as its parts. The part written without a key is the field's default key. */
export function unpack(field: SchemaField, value: string): Record<string, string> {
  const keyless = Object.entries(field.parts ?? {}).find(([, p]) => p.default_key)?.[0];
  const out: Record<string, string> = {};
  for (const piece of value.split(",")) {
    if (!piece) continue;
    const at = piece.indexOf("=");
    if (at < 0) {
      if (keyless) out[keyless] = piece;
    } else out[piece.slice(0, at)] = piece.slice(at + 1);
  }
  return out;
}

/** The current value of each Advanced field a guest has set; a field not listed is on Proxmox's default. */
export function advancedValues(kind: GuestKind, config: Record<string, unknown>) {
  const out: Record<string, string | Record<string, string>> = {};
  for (const [name, field] of advancedFields(kind)) {
    if (!Object.hasOwn(config, name) || config[name] === undefined) continue;
    const raw = String(config[name]);
    out[name] = field.parts ? unpack(field, raw) : raw;
  }
  return out;
}
