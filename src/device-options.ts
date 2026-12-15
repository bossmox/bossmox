/**
 * Change a VM's devices in place (ADR 0056): a disk's options, a network card, the display, the processor's flags.
 * Each kind names the parts a person may change; everything else in the value stays as Proxmox has it.
 */
import { PVE_SCHEMA } from "./pve-schema.js";
import { changeParts, checkable, fieldsOf, plainText, SchemaError, type SchemaField } from "./schema-check.js";
import { cloudInitDrive, HardwareError } from "./hardware.js";

type Config = Record<string, string | number | undefined>;

interface Kind {
  slot: RegExp;
  /** The schema field a slot of this kind is described by. */
  field: (slot: string) => string;
  /** The parts a person may change, in the order the form shows them, each with its words. */
  parts: [name: string, words: string][];
}

const LIMITS: [string, string][] = [
  ["mbps", "Speed limit, MB/s"],
  ["mbps_rd", "Read limit, MB/s"],
  ["mbps_wr", "Write limit, MB/s"],
  ["mbps_max", "Burst speed, MB/s"],
  ["mbps_rd_max", "Burst read, MB/s"],
  ["mbps_wr_max", "Burst write, MB/s"],
  ["iops", "Operations per second"],
  ["iops_rd", "Reads per second"],
  ["iops_wr", "Writes per second"],
  ["iops_max", "Burst operations per second"],
  ["iops_rd_max", "Burst reads per second"],
  ["iops_wr_max", "Burst writes per second"],
];

export const KINDS: Record<string, Kind> = {
  disk: {
    slot: /^(scsi|virtio|sata|ide)\d+$/,
    field: (slot) => `${slot.replace(/\d+$/, "")}[n]`,
    parts: [
      ["cache", "Write cache"],
      ["discard", "Discard, so thin storage gets freed space back"],
      ["ssd", "Show it to the system inside as an SSD"],
      ["iothread", "Its own IO thread"],
      ["backup", "Included in backups"],
      ["replicate", "Included in replication"],
      ["ro", "Read-only"],
      ["aio", "How it reads and writes (async IO)"],
      ["detect_zeroes", "Detect runs of zeros"],
      ["werror", "On a write error"],
      ["rerror", "On a read error"],
      ...LIMITS,
    ],
  },
  nic: {
    slot: /^net\d+$/,
    field: () => "net[n]",
    parts: [
      ["model", "Model"],
      ["macaddr", "MAC address"],
      ["bridge", "Network"],
      ["tag", "VLAN"],
      ["trunks", "VLANs it can see (trunk), like 10;20;30"],
      ["firewall", "Proxmox firewall on this card"],
      ["link_down", "Disconnected"],
      ["rate", "Speed limit, MB/s"],
      ["queues", "Queues (multiqueue)"],
      ["mtu", "MTU"],
    ],
  },
  display: {
    slot: /^vga$/,
    field: () => "vga",
    parts: [
      ["type", "Display"],
      ["memory", "Video memory, MB"],
      ["clipboard", "Clipboard sharing"],
    ],
  },
  smbios: {
    slot: /^smbios1$/,
    field: () => "smbios1",
    // uuid isn't here: Windows activation and some licences are tied to it, so it is never changed or dropped.
    parts: [
      ["manufacturer", "Manufacturer"],
      ["product", "Product"],
      ["version", "Version"],
      ["serial", "Serial number"],
      ["sku", "SKU"],
      ["family", "Family"],
    ],
  },
  cpu: {
    slot: /^cpu$/,
    field: () => "cpu",
    parts: [
      ["flags", "Extra processor flags"],
      ["hidden", "Hide that it's a VM"],
      ["hv-vendor-id", "Hyper-V vendor ID"],
      ["phys-bits", "Physical address bits"],
      ["guest-phys-bits", "Guest physical address bits"],
    ],
  },
};

const CONFIG_OP = "PUT /nodes/{node}/qemu/{vmid}/config";

function kindOf(kind: string): Kind {
  const k = Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
  if (!k) throw new HardwareError("That request isn't valid.");
  return k;
}

/** The schema field for one slot; a slot whose field the pinned schema lacks is a build mistake. */
function fieldFor(k: Kind, slot: string): SchemaField {
  const fields = fieldsOf(PVE_SCHEMA, CONFIG_OP);
  const name = k.field(slot);
  const f = Object.hasOwn(fields, name) ? fields[name] : undefined;
  if (!f?.parts) throw new Error(`The pinned Proxmox schema has no parts for ${name}.`);
  return f;
}

/** The parts this kind allows that this slot's field has and BossMox can check: ssd isn't a virtio disk's. */
function allowedFor(k: Kind, field: SchemaField) {
  return k.parts.filter(([name]) => {
    const p = field.parts && Object.hasOwn(field.parts, name) ? field.parts[name] : undefined;
    return p && p.alias === undefined && checkable(p);
  });
}

/** What the page draws for one slot: each part with its words, Proxmox's help, and its choices or range. */
export function deviceForm(kind: string, slot: string) {
  const k = kindOf(kind);
  if (!k.slot.test(slot)) throw new HardwareError("That request isn't valid.");
  const field = fieldFor(k, slot);
  return allowedFor(k, field).map(([name, words]) => {
    const p = (field.parts as Record<string, SchemaField>)[name] as SchemaField;
    return {
      name,
      words,
      type: p.type ?? "string",
      help: p.description,
      ...(p.enum ? { choices: p.enum } : {}),
      ...(p.minimum !== undefined ? { min: p.minimum } : {}),
      ...(p.maximum !== undefined ? { max: p.maximum } : {}),
      ...(p.default !== undefined ? { default: p.default } : {}),
    };
  });
}

/** A network card's first part is `model=MAC` (`virtio=BC:24:..`): written as the model and a macaddr part, so either can change. */
function plainNic(value: string): string {
  const [first = "", ...rest] = value.split(",");
  const m = /^([a-z0-9_-]+)=([0-9A-Fa-f:]{17})$/.exec(first);
  return m ? [m[1], `macaddr=${m[2]}`, ...rest].join(",") : value;
}

/** A MAC address Proxmox would accept on a card: not a multicast one, so the first byte's lowest bit is clear. */
const unicastMac = (mac: string) => /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/.test(mac) && (Number.parseInt(mac.slice(0, 2), 16) & 1) === 0;

// Unpadded: BossMox never sends "=" inside a part's value, and Proxmox's pattern ({0,2}) and its decoder both take it without.
const base64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/=+$/, "");

/** The processor a VM with no type set runs as: Proxmox's get_default_cpu_type. */
export function defaultCpuType(config: Config): string {
  const kvm = String(config.kvm ?? "1") !== "0";
  return config.arch === "aarch64" ? (kvm ? "host" : "max") : kvm ? "kvm64" : "qemu64";
}

/**
 * SMBIOS text is written base64 (Proxmox's own pattern allows nothing else past a plain word), so the page sends what a
 * person typed and it is encoded here. A value written plain before is encoded too, and base64=1 set, so every part
 * reads the same way. The uuid is left exactly as it was.
 */
function smbiosBase64(now: string, changes: Record<string, unknown>): [string, Record<string, unknown>] {
  // No prototype: a "__proto__" key stays a key, so the allow-list refuses it like any other (review 0.3.8).
  const out: Record<string, unknown> = Object.create(null);
  for (const [name, value] of Object.entries(changes)) {
    if (typeof value !== "string" || value.length > 200 || !plainText(value)) throw new HardwareError("Each SMBIOS value is plain text, up to 200 characters.");
    out[name] = value ? base64(value) : "";
  }
  const pieces = now.split(",").filter(Boolean);
  if (pieces.includes("base64=1")) return [now, out];
  const encoded = pieces
    .filter((p) => !p.startsWith("base64="))
    .map((p) => {
      const at = p.indexOf("=");
      return at > 0 && p.slice(0, at) !== "uuid" ? `${p.slice(0, at)}=${base64(p.slice(at + 1))}` : p;
    });
  return [[...encoded, "base64=1"].join(","), out];
}

/**
 * The new value for one slot. `shown` is the value the page drew; if the VM has something else now, nothing changes.
 * Disc drives and the cloud-init drive aren't disks here.
 */
export function changeDevice(kind: string, config: Config, slot: string, shown: unknown, changes: unknown, bridges?: readonly string[]): Record<string, string> {
  const k = kindOf(kind);
  // A VM with no display or processor line uses Proxmox's defaults; those two can be set from nothing.
  const optional = kind === "cpu" || kind === "display" || kind === "smbios";
  if (!k.slot.test(slot) || (config[slot] === undefined && !optional)) throw new HardwareError("That isn't on this VM any more.");
  const now = String(config[slot] ?? "");
  if (shown !== now) throw new HardwareError("It changed since BossMox looked. Check again, then change it.");
  if (kind === "disk" && (now.includes("media=cdrom") || slot === cloudInitDrive(config))) throw new HardwareError("That's a drive, not a disk.");
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length) throw new HardwareError("Nothing changed.");
  let c = changes as Record<string, unknown>;
  // A card keeps its MAC: clearing it would give the card a new one and break any DHCP reservation (Rocky 2026-12-15).
  if (kind === "nic" && Object.hasOwn(c, "macaddr") && (c.macaddr === "" || c.macaddr === null)) throw new HardwareError("A card keeps its MAC address. Type another one to change it.");
  if (kind === "nic" && Object.hasOwn(c, "macaddr") && (typeof c.macaddr !== "string" || !unicastMac(c.macaddr)))
    throw new HardwareError("That MAC address can't be used on a card: its first number has to be even, like BC:24:11:…");
  // Only one of the node's own bridges; the page never offers none (review 0.3.8).
  if (kind === "nic" && Object.hasOwn(c, "bridge") && (typeof c.bridge !== "string" || !(bridges ?? []).includes(c.bridge))) throw new HardwareError("Pick one of this node's bridges.");
  const field = fieldFor(k, slot);
  const allowed = allowedFor(k, field).map(([name]) => name);
  // Proxmox won't take flags without a processor type. With no type set a VM runs as Proxmox's default for its
  // architecture (get_default_cpu_type), so that is written, and the processor stays what it was.
  let start = kind === "nic" ? plainNic(now) : now;
  // A type written either way (`host,...` or `cputype=host,...`) counts (review 0.3.8).
  const typed = start.split(",").some((p) => p && (!p.includes("=") || p.startsWith("cputype=")));
  if (kind === "cpu" && !typed) start = start ? `${defaultCpuType(config)},${start}` : defaultCpuType(config);
  if (kind === "smbios") [start, c] = smbiosBase64(start, c);
  try {
    const value = changeParts(field, start, c, allowed, slot);
    if (value === now) throw new HardwareError("Nothing changed.");
    // An optional line left with nothing in it is removed, not written empty (round 1).
    return value === "" && optional ? { delete: slot } : { [slot]: value };
  } catch (err) {
    if (err instanceof SchemaError) throw new HardwareError(err.message);
    throw err;
  }
}
