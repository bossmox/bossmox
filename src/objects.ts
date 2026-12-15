/**
 * Frame 1 (ADR 0055): a list of named Proxmox things, described once, listed, added, changed and deleted the same way.
 * A type is a description, not code. Only described types and their described fields reach Proxmox; each value is
 * checked against Proxmox's pinned schema (src/schema-check.ts), and Proxmox still checks the person's permissions.
 */
import { unpack } from "./guest-advanced.js";
import { HttpError } from "./http-error.js";
import { PVE_SCHEMA } from "./pve-schema.js";
import { checkField, checkList, fieldsOf, SchemaError, type SchemaField } from "./schema-check.js";

export interface ObjectField {
  name: string;
  /** What the person sees, in plain words. */
  label: string;
  /** Under the field; Proxmox's own description when left out. */
  help?: string;
  /** For a list of per-node entries: where the page can offer the node's own devices to pick from. */
  pickFrom?: "usb" | "pci";
  /** Plain words for the parts of a packed value; a part not named here shows Proxmox's name. */
  parts?: Record<string, string>;
}
export interface ObjectType {
  kind: string;
  /** "a USB device mapping", for confirms and errors. */
  noun: string;
  list: string;
  item: (id: string) => string;
  add: string;
  edit: string;
  fields: ObjectField[];
  /** Proxmox's name for the ID field when it isn't `id` (a CPU model's is `cputype`). The page always says `id`. */
  idField?: string;
  /** The longest name an add may take, when Proxmox lists it longer than it was given (custom-<name>; review 0.3.8). */
  idMax?: number;
}

/** The field's name as Proxmox has it. */
const pveName = (type: ObjectType, name: string) => (name === "id" ? (type.idField ?? "id") : name);

const mapping = (bus: "usb" | "pci", noun: string, extra: ObjectField[] = []): ObjectType => ({
  kind: `${bus}-mapping`,
  noun,
  list: `/cluster/mapping/${bus}`,
  item: (id) => `/cluster/mapping/${bus}/${encodeURIComponent(id)}`,
  add: `POST /cluster/mapping/${bus}`,
  edit: `PUT /cluster/mapping/${bus}/{id}`,
  fields: [
    { name: "id", label: "Name", help: "What VMs will ask for, such as backup-disk or gpu. Letters, numbers, - and _." },
    { name: "description", label: "Notes" },
    {
      name: "map",
      label: "Where it is on each node",
      help: "The same device on every node it's plugged into, so a VM using it can move between them.",
      pickFrom: bus,
      parts:
        bus === "usb"
          ? { id: "Vendor and product ID", path: "Port, to pick one of two identical devices (optional)", description: "Notes for this node (optional)" }
          : { path: "PCI address", id: "Vendor and device ID", iommugroup: "IOMMU group (optional)", "subsystem-id": "Subsystem ID (optional)", description: "Notes for this node (optional)" },
    },
    ...extra,
  ],
});

export const OBJECT_TYPES: Record<string, ObjectType> = {
  "usb-mapping": mapping("usb", "USB device mapping"),
  "pci-mapping": mapping("pci", "PCI device mapping", [{ name: "mdev", label: "Can be split into mediated devices (some GPUs)" }]),
  // A folder on the nodes a VM can see as a shared folder (virtiofs, 0.3.8).
  "dir-mapping": {
    kind: "dir-mapping",
    noun: "shared folder",
    list: "/cluster/mapping/dir",
    item: (id) => `/cluster/mapping/dir/${encodeURIComponent(id)}`,
    add: "POST /cluster/mapping/dir",
    edit: "PUT /cluster/mapping/dir/{id}",
    fields: [
      { name: "id", label: "Name", help: "What VMs will ask for, such as media or projects. Letters, numbers, - and _." },
      { name: "description", label: "Notes" },
      {
        name: "map",
        label: "Where the folder is on each node",
        help: "The same folder on every node a VM using it can run on, such as a share each node mounts.",
        parts: { node: "Node", path: "Folder on that node, like /mnt/media" },
      },
    ],
  },
  "cpu-model": {
    kind: "cpu-model",
    noun: "processor type",
    list: "/cluster/qemu/custom-cpu-models",
    // Proxmox lists them as custom-<name> and takes either form in the path.
    item: (id) => `/cluster/qemu/custom-cpu-models/${encodeURIComponent(id)}`,
    add: "POST /cluster/qemu/custom-cpu-models",
    edit: "PUT /cluster/qemu/custom-cpu-models/{cputype}",
    idField: "cputype",
    // Listed as custom-<name>: 7 more characters, and a listed ID can be 40 at most to be changed or deleted.
    idMax: 33,
    fields: [
      { name: "id", label: "Name", help: "VMs pick it as custom-<name> in Processor type. Letters, numbers, - and _, up to 33." },
      { name: "reported-model", label: "Reports itself as", help: "The processor the system inside sees. Pick the oldest one every node has, so VMs can move between them." },
      { name: "flags", label: "Processor flags", help: "Added or taken away, like +aes;-pcid. Any flag QEMU knows works here." },
      { name: "hidden", label: "Hide that it's a VM" },
      { name: "hv-vendor-id", label: "Hyper-V vendor ID" },
      { name: "phys-bits", label: "Physical address bits", help: "8 to 64, or host. host stops live moves to nodes with a different processor." },
      { name: "guest-phys-bits", label: "Guest physical address bits" },
      { name: "level", label: "CPUID level", help: "30 works around a Windows Hyper-V start problem on recent Intel nodes." },
    ],
  },
};

export function objectType(kind: unknown): ObjectType {
  const type = typeof kind === "string" && Object.hasOwn(OBJECT_TYPES, kind) ? OBJECT_TYPES[kind] : undefined;
  if (!type) throw new HttpError(400, "That request isn't valid.");
  return type;
}

/** What the page draws for a type: each field's plain words, Proxmox's shape for it, and its parts. */
export function objectForm(type: ObjectType) {
  const schema = fieldsOf(PVE_SCHEMA, type.add);
  return type.fields.map((f) => {
    const s = schema[pveName(type, f.name)] as SchemaField;
    const shape = s.type === "array" ? (s.items as SchemaField) : s;
    return {
      name: f.name,
      label: f.label,
      help: f.help ?? s.description,
      list: s.type === "array",
      required: !s.optional,
      type: shape.parts ? "parts" : (shape.type ?? "string"),
      ...(shape.enum ? { choices: shape.enum } : {}),
      ...(f.pickFrom ? { pickFrom: f.pickFrom } : {}),
      ...(shape.parts
        ? {
            parts: Object.entries(shape.parts)
              .filter(([, p]) => p.alias === undefined)
              .map(([name, p]) => ({ name, label: f.parts?.[name] ?? name, type: p.type ?? "string", required: !p.optional, help: p.description })),
          }
        : {}),
    };
  });
}

/** One item as the page shows it: packed list entries as their parts. */
export function objectView(type: ObjectType, raw: Record<string, unknown>) {
  const schema = fieldsOf(PVE_SCHEMA, type.add);
  const out: Record<string, unknown> = {};
  for (const f of type.fields) {
    const s = schema[pveName(type, f.name)] as SchemaField;
    const v = raw[pveName(type, f.name)];
    if (v === undefined) continue;
    if (s.type === "array" && s.items?.parts) out[f.name] = (Array.isArray(v) ? v : [v]).map((e) => unpack(s.items as SchemaField, String(e)));
    else out[f.name] = v;
  }
  return out;
}

/**
 * The form Proxmox gets for an add or a change. Only described fields; the ID only when adding (a change names it
 * in the path). An empty value on a change goes in `delete`.
 */
export function objectFormFor(type: ObjectType, values: unknown, adding: boolean): Record<string, string | string[]> {
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new HttpError(400, "That request isn't valid.");
  const schema = fieldsOf(PVE_SCHEMA, adding ? type.add : type.edit);
  const allowed = new Map(type.fields.map((f) => [f.name, f]));
  const form: Record<string, string | string[]> = {};
  const remove: string[] = [];
  try {
    for (const [name, value] of Object.entries(values as Record<string, unknown>)) {
      const f = allowed.get(name);
      const s = Object.hasOwn(schema, pveName(type, name)) ? schema[pveName(type, name)] : undefined;
      if (!f || !s || (!adding && name === "id")) throw new SchemaError(`${name} can't be set here.`);
      if (adding && name === "id" && type.idMax !== undefined && typeof value === "string" && value.length > type.idMax) throw new SchemaError(`${f.label} can be ${type.idMax} characters at most.`);
      if (value === "" || value === null || (Array.isArray(value) && !value.length)) {
        if (adding) continue;
        // What adding needs can't be emptied by a change either (a PCI mapping with no devices; review 0.3.7).
        if (!s.optional || !fieldsOf(PVE_SCHEMA, type.add)[name]?.optional) throw new SchemaError(`${f.label} can't be left empty.`);
        remove.push(pveName(type, name));
      } else form[pveName(type, name)] = s.type === "array" ? checkList(s, value, f.label) : checkField(s, value, f.label);
    }
    if (adding)
      for (const f of type.fields) if (!fieldsOf(PVE_SCHEMA, type.add)[pveName(type, f.name)]?.optional && form[pveName(type, f.name)] === undefined) throw new SchemaError(`${f.label} is needed.`);
  } catch (err) {
    if (err instanceof SchemaError) throw new HttpError(400, err.message);
    throw err;
  }
  if (remove.length) form.delete = remove.join(",");
  if (!Object.keys(form).length) throw new HttpError(400, "Nothing changed.");
  return form;
}

const hex = (v: unknown) =>
  String(v ?? "")
    .replace(/^0x/i, "")
    .toLowerCase();
/** A node's USB or PCI devices as a mapping names them. USB hubs (class 9) and PCI bridges (class 0x06...) are left out. */
export function nodeDevices(bus: "usb" | "pci", raw: Record<string, unknown>[]) {
  if (bus === "usb")
    return raw
      .filter((d) => Number(d.class) !== 9 && d.vendid && d.prodid)
      .map((d) => ({ id: `${hex(d.vendid)}:${hex(d.prodid)}`, label: [d.manufacturer, d.product].filter(Boolean).join(" ") || "USB device" }));
  return raw
    .filter((d) => typeof d.id === "string" && !hex(d.class).startsWith("06"))
    .map((d) => ({
      path: String(d.id),
      id: `${hex(d.vendor)}:${hex(d.device)}`,
      ...(d.iommugroup !== null && d.iommugroup !== "" && Number(d.iommugroup) >= 0 ? { iommugroup: Number(d.iommugroup) } : {}),
      label: [d.vendor_name, d.device_name].filter(Boolean).join(" ") || String(d.id),
    }));
}
