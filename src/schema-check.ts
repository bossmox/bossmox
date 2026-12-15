/**
 * Checks a value against a field from Proxmox's own API schema (ADR 0055) and turns it into what Proxmox expects.
 * The schema copy is pinned in src/pve-schema.ts. Anything this file can't check is refused, never passed through:
 * a named format it doesn't know, a pattern it can't compile, a part of a packed value that isn't listed.
 */

export interface SchemaField {
  description: string;
  type?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  pattern?: string;
  maxLength?: number;
  optional?: number;
  default?: unknown;
  default_key?: number;
  alias?: string;
  keyAlias?: string;
  typetext?: string;
  format?: string;
  format_description?: string;
  /** A packed value (`virtio,bridge=vmbr0`): its parts, each a field of its own. */
  parts?: Record<string, SchemaField>;
  /** A list: what each entry is. */
  items?: SchemaField;
}

export interface PveSchema {
  source: string;
  operations: Record<string, { permissions: unknown; fields: Record<string, SchemaField> }>;
}

export class SchemaError extends Error {}

/** Named formats BossMox can check. A field with any other named format can't be offered or sent. */
const FORMATS: Record<string, RegExp> = {
  "dns-name": /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/,
  "pve-tag-list": /^[\w+.-]{1,64}(;[\w+.-]{1,64})*$/,
  "pve-node": /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/,
  "pve-storage-id": /^[a-z][a-z0-9._-]{1,99}$/i,
  "pve-configid": /^[a-z][a-z0-9_-]{1,39}$/i,
  "mac-addr": /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/,
  ipv4: /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/,
  ipv6: /^[0-9A-Fa-f:.]{2,45}$/,
  "pve-bridge-id": /^[A-Za-z][A-Za-z0-9_.-]{0,14}$/,
  "pve-hotplug-features": /^(0|1|(network|disk|cpu|memory|usb|cloudinit)(,(network|disk|cpu|memory|usb|cloudinit))*)$/,
  "pve-cpuset": /^\d{1,4}(-\d{1,4})?(,\d{1,4}(-\d{1,4})?)*$/,
  "pve-ct-timezone": /^(host|[A-Za-z][A-Za-z0-9_+/-]{0,63})$/,
  // A VM's physical address bits: "host" or 8 to 64.
  "pve-phys-bits": /^(host|[89]|[1-5]\d|6[0-4])$/,
  // A folder on a node (dir mappings, review 0.3.8): absolute, no ".." step, none of ; ( ) as Proxmox's pve_verify_path
  // refuses them. PIECE already keeps out "," and "=".
  "pve-storage-path-in-property-string": /^\/(?!(.*\/)?\.\.(\/|$))[^\p{Cc};()]{1,4095}$/u,
};

/**
 * No control characters anywhere: Proxmox's config files are one setting per line. Direction switches, the zero-width
 * space and Unicode line breaks are refused too, so a note shows what it is. The joiners emoji and some scripts need stay.
 */
const PLAIN = /^[^\p{Cc}\u202A-\u202E\u2066-\u2069\u200B\u2028\u2029\uFEFF\u2060-\u2064\u00AD\u180E\u206A-\u206F\u{E0001}\u{E0020}-\u{E007F}]*$/u;
/** The same rule for text checked outside a schema field (SMBIOS words, replication notes; review 0.3.8). */
export const plainText = (s: string) => PLAIN.test(s);
/** A piece of a packed value can't carry the separators that would start another piece. */
const PIECE = /^[^\p{Cc}\u202A-\u202E\u2066-\u2069\u200B\u2028\u2029\uFEFF\u2060-\u2064\u00AD\u180E\u206A-\u206F\u{E0001}\u{E0020}-\u{E007F},=]*$/u;
/** A number as a person types it: no hex, no exponent, no spaces. */
const NUMBER = /^-?\d+(\.\d+)?$/;
/** A string field with no length of its own is still capped. */
const MAX_TEXT = 1024;

const fail = (line: string): never => {
  throw new SchemaError(line);
};

/**
 * Proxmox writes its patterns in Perl. Three Perl forms it uses have a JavaScript twin: `(?^:` and `(?^u:` (a group with
 * default flags), `\z` (end of input) and `{,n}` (up to n). Anything else JavaScript can't compile is refused.
 */
export function perlToJs(pattern: string) {
  return pattern
    .replaceAll("(?^:", "(?:")
    .replaceAll("(?^u:", "(?:")
    .replaceAll("\\z", "$")
    .replace(/\{,(\d+)\}/g, "{0,$1}");
}

/**
 * Perl forms JavaScript compiles without complaint but reads as something else (`\A`, `\Z`, `\h`, `\R`, `\K`, `\G`,
 * `\x{..}`, POSIX classes, inline flags like `(?i)`): a pattern with one is refused, not misread.
 */
const PERL_ONLY = /\\(?=[A-Za-z])(?![dDsSwWbBnrtfxz])|\\x\{|\[\[:|\(\?(?![:=!<])/;

function compiled(pattern: string) {
  if (PERL_ONLY.test(perlToJs(pattern))) return null;
  try {
    // Proxmox's patterns match the whole value.
    return new RegExp(`^(?:${perlToJs(pattern)})$`);
  } catch {
    return null;
  }
}

/** True when checkField can check this field, so a screen may offer it. */
export function checkable(field: SchemaField): boolean {
  if (field.alias) return false;
  if (field.type === "array") return Boolean(field.items) && checkable(field.items as SchemaField);
  if (field.parts) return Object.values(field.parts).every((p) => p.alias !== undefined || (!p.parts && checkable(p)));
  if (field.format && !Object.hasOwn(FORMATS, field.format)) return false;
  if (field.pattern && !compiled(field.pattern)) return false;
  return ["boolean", "integer", "number", "string"].includes(field.type ?? "");
}

function checkPlain(field: SchemaField, value: unknown, label: string, piece: boolean): string {
  if (!checkable(field) || field.parts) fail(`BossMox can't check ${label}, so it wasn't sent.`);
  switch (field.type) {
    case "boolean":
      if (value === true || value === "1" || value === 1) return "1";
      if (value === false || value === "0" || value === 0) return "0";
      return fail(`${label} is on or off.`);
    case "integer":
    case "number": {
      const n = typeof value === "number" ? value : typeof value === "string" && NUMBER.test(value.trim()) ? Number(value) : Number.NaN;
      // A number JavaScript would write with an exponent isn't one Proxmox reads the same way.
      if (Number.isFinite(n) && /e/i.test(String(n))) return fail(`${label} is out of range.`);
      // Whole numbers stay where JavaScript writes them as digits (1e21 would go to Proxmox as "1e+21").
      if (!Number.isFinite(n) || (field.type === "integer" && !Number.isSafeInteger(n))) return fail(`${label} is a ${field.type === "integer" ? "whole number" : "number"}.`);
      if (field.minimum !== undefined && n < field.minimum) return fail(`${label} is at least ${field.minimum}.`);
      if (field.maximum !== undefined && n > field.maximum) return fail(`${label} is at most ${field.maximum}.`);
      return String(n);
    }
    default: {
      if (typeof value !== "string") return fail(`${label} isn't valid.`);
      if (!(piece ? PIECE : PLAIN).test(value)) return fail(`${label} has characters Proxmox won't take here.`);
      if (value.length > (field.maxLength ?? MAX_TEXT)) return fail(`${label} is too long.`);
      if (field.enum && !field.enum.includes(value)) return fail(`${label} has to be one of: ${field.enum.join(", ")}.`);
      if (field.format && !(Object.hasOwn(FORMATS, field.format) && (FORMATS[field.format] as RegExp).test(value))) return fail(`${label} isn't valid.`);
      if (field.pattern && !(compiled(field.pattern) as RegExp).test(value)) return fail(`${label} isn't valid.`);
      return value;
    }
  }
}

/**
 * The value to send for one field. A packed field takes an object of its parts and writes them in Proxmox's form
 * (`value,key=value`); parts left empty are left out. Throws SchemaError with a line a person can read.
 */
export function checkField(field: SchemaField, value: unknown, label: string): string {
  if (!field.parts) return checkPlain(field, value, label, false);
  if (!checkable(field)) fail(`BossMox can't check ${label}, so it wasn't sent.`);
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail(`${label} isn't valid.`);
  const given = value as Record<string, unknown>;
  const out: string[] = [];
  for (const key of Object.keys(given)) {
    const part = Object.hasOwn(field.parts, key) ? field.parts[key] : undefined;
    if (!part || part.alias !== undefined) fail(`${label} has no part called ${key}.`);
  }
  for (const [key, part] of Object.entries(field.parts)) {
    if (part.alias !== undefined || !Object.hasOwn(given, key)) continue;
    const v = given[key];
    if (v === "" || v === null || v === undefined) {
      if (!part.optional && part.default === undefined) fail(`${label} needs ${key}.`);
      continue;
    }
    const checked = checkPlain(part, v, `${label} (${key})`, true);
    out.push(part.default_key ? checked : `${key}=${checked}`);
  }
  for (const [key, part] of Object.entries(field.parts)) {
    const missing = !Object.hasOwn(given, key) || given[key] === "" || given[key] === null || given[key] === undefined;
    if (part.alias === undefined && !part.optional && part.default === undefined && missing) fail(`${label} needs ${key}.`);
  }
  // The part written without its key has to come first.
  out.sort((a, b) => Number(a.includes("=")) - Number(b.includes("=")));
  return withinLength(field, out.join(","), label);
}

/** The whole packed value has its own limit (smbios1: 512), beyond each part's (review 0.3.8). */
function withinLength(field: SchemaField, value: string, label: string): string {
  if (field.maxLength !== undefined && value.length > field.maxLength) fail(`${label} is too long for Proxmox: ${field.maxLength} characters at most.`);
  return value;
}

/**
 * Changes some parts of a packed value and keeps the rest exactly as it was, in place (ADR 0056). Only the parts named
 * in `allowed` can change; parts BossMox can't check (a volume, its size) are kept, never rewritten. An emptied part is
 * removed if Proxmox lets it be missing.
 */
export function changeParts(field: SchemaField, current: string, changes: Record<string, unknown>, allowed: readonly string[], label: string): string {
  if (!field.parts) return fail(`BossMox can't check ${label}, so it wasn't sent.`);
  const parts = field.parts;
  const keyless = Object.entries(parts).find(([, p]) => p.default_key)?.[0];
  const pieces = current.split(",").filter(Boolean);
  const keyOf = (piece: string) => (piece.includes("=") ? piece.slice(0, piece.indexOf("=")) : keyless);
  for (const [key, value] of Object.entries(changes)) {
    const part = allowed.includes(key) && Object.hasOwn(parts, key) ? parts[key] : undefined;
    if (!part || part.alias !== undefined) fail(`${label} (${key}) can't be changed here.`);
    const at = pieces.findIndex((piece) => keyOf(piece) === key);
    if (value === "" || value === null || value === undefined) {
      if (part?.default_key || (!part?.optional && part?.default === undefined)) fail(`${label} needs ${key}.`);
      if (at >= 0) pieces.splice(at, 1);
      continue;
    }
    const checked = checkPlain(part as SchemaField, value, `${label} (${key})`, true);
    const piece = part?.default_key ? checked : `${key}=${checked}`;
    // The part written without its key is read from the front, so it goes there even if it sat later (review 0.3.8).
    if (part?.default_key) {
      if (at >= 0) pieces.splice(at, 1);
      pieces.unshift(piece);
    } else if (at >= 0) pieces[at] = piece;
    else pieces.push(piece);
  }
  return withinLength(field, pieces.join(","), label);
}

/** The most entries a list may have: a mapping names one device per node. */
const MAX_LIST = 64;

/** The entries to send for a list field (each checked as the list's item), sent as the same name repeated. */
export function checkList(field: SchemaField, value: unknown, label: string): string[] {
  if (field.type !== "array" || !field.items || !checkable(field)) return fail(`BossMox can't check ${label}, so it wasn't sent.`);
  if (!Array.isArray(value) || value.length > MAX_LIST) return fail(`${label} isn't valid.`);
  return value.map((v, i) => checkField(field.items as SchemaField, v, `${label} ${i + 1}`));
}

/** One operation's fields, or an error if the pinned schema doesn't have it (a missing entry is a build mistake). */
export function fieldsOf(schema: PveSchema, operation: string) {
  const op = Object.hasOwn(schema.operations, operation) ? schema.operations[operation] : undefined;
  if (!op) throw new Error(`The pinned Proxmox schema has no ${operation}.`);
  return op.fields;
}
