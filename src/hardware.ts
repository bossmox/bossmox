import { isIPv6 } from "node:net";

type Config = Record<string, string | number | undefined>;

export class HardwareError extends Error {}

const QEMU_DISK = /^(scsi|virtio|sata|ide)\d+$/;
const LXC_DISK = /^(rootfs|mp\d+)$/;
const NIC = /^net\d+$/;
const NAME_LIMITS: Record<string, number> = { scsi: 31, virtio: 16, sata: 6, ide: 4, mp: 256, net: 32 };
// Dot-only names ("." and "..") are refused: addresses fold them into the path around them (pre-public review 2026-11-09).
const STORAGE = /^(?!\.+$)[\w.-]{1,64}$/;
const MOUNT = /^\/[\w./-]{0,200}$/;
const BRIDGE = /^[\w.-]{1,32}$/;

/** "local:32", "size=32G", "size=512M": Proxmox writes sizes a few ways, and this page only needs gigabytes. */
function sizeGb(value: string): number {
  const m = value.match(/(?:^|,)size=(\d+(?:\.\d+)?)([KMGT]?)/);
  if (!m) return 0;
  const n = Number(m[1]);
  const scale = { "": 1 / 1024 ** 3, K: 1 / 1024 ** 2, M: 1 / 1024, G: 1, T: 1024 }[m[2] as "" | "K" | "M" | "G" | "T"];
  return Math.round(n * scale * 10) / 10;
}
const part = (value: string, key: string) =>
  value
    .split(",")
    .find((p) => p.startsWith(`${key}=`))
    ?.slice(key.length + 1) ?? "";

/**
 * The disk it starts from, which can't be taken away: the first disk in the boot order. Older VMs name it with
 * `bootdisk` instead, and with neither, the first disk is the one a VM boots (#59). Unknown never means none.
 */
export function bootDisk(type: "qemu" | "lxc", config: Config): string {
  if (type === "lxc") return "rootfs";
  const isDisk = (d: string) => QEMU_DISK.test(d) && Object.hasOwn(config, d) && !String(config[d] ?? "").includes("media=cdrom");
  const order =
    String(config.boot ?? "")
      .match(/order=([^,]+)/)?.[1]
      ?.split(";") ?? [];
  const fromOrder = order.find(isDisk);
  if (order.length) return fromOrder ?? "";
  const legacy = String(config.bootdisk ?? "");
  if (isDisk(legacy)) return legacy;
  return (
    ["scsi", "virtio", "sata", "ide"].flatMap((bus) =>
      Object.keys(config)
        .filter((k) => k.startsWith(bus) && isDisk(k))
        .sort((x, y) => Number(x.slice(bus.length)) - Number(y.slice(bus.length))),
    )[0] ?? ""
  );
}

export function readDisks(type: "qemu" | "lxc", config: Config) {
  const boot = bootDisk(type, config);
  const pattern = type === "qemu" ? QEMU_DISK : LXC_DISK;
  return Object.entries(config)
    .filter(([k, v]) => pattern.test(k) && !String(v).includes("media=cdrom") && String(v) !== "none")
    .map(([slot, v]) => ({
      slot,
      storage: String(v).split(":")[0] ?? "",
      sizeGb: sizeGb(String(v)),
      mount: part(String(v), "mp"),
      boot: slot === boot,
    }))
    .sort((a, b) => Number(b.boot) - Number(a.boot) || a.slot.localeCompare(b.slot, undefined, { numeric: true }));
}

const SNAP_POOLS = new Set(["lvmthin", "zfspool", "rbd", "btrfs"]);
const FILE_TYPES = new Set(["dir", "nfs", "cifs", "glusterfs"]);
/**
 * The disks to convert so a VM can be snapshotted (ADR 0016): raw files on a folder or share, which Proxmox made
 * when not asked for qcow2. Only offered when converting them would be enough, so every other disk already can.
 */
export function snapshotFix(config: Config, storageTypes: Record<string, string>): string[] {
  const slots = Object.entries(config).filter(
    ([k, v]) => (QEMU_DISK.test(k) || k === "efidisk0" || k === "tpmstate0") && !String(v).includes("media=cdrom") && String(v) !== "none" && String(v).includes(":"),
  );
  const convert: string[] = [];
  for (const [slot, v] of slots) {
    const volume = String(v).split(",")[0] ?? "";
    const type = storageTypes[volume.split(":")[0] ?? ""] ?? "";
    if (SNAP_POOLS.has(type) || (FILE_TYPES.has(type) && volume.endsWith(".qcow2"))) continue;
    if (FILE_TYPES.has(type) && /\.(raw|vmdk)$/.test(volume)) convert.push(slot);
    else return [];
  }
  return convert;
}

/** Storage that can snapshot a disk of this kind once it's there: a VM's disk moved to a folder or share is made qcow2. */
export function takesSnapshots(type: "qemu" | "lxc", storageType: string): boolean {
  return SNAP_POOLS.has(storageType) || (type === "qemu" && FILE_TYPES.has(storageType));
}

/** The disks whose storage can't take snapshots, offered a move when converting them in place wouldn't do (ADR 0049). */
export function snapshotMoves(type: "qemu" | "lxc", config: Config, storageTypes: Record<string, string>): string[] {
  return readDisks(type, config)
    .filter((d) => d.storage && !takesSnapshots(type, storageTypes[d.storage] ?? ""))
    .map((d) => d.slot);
}

/** A storage on the guest's node, as Proxmox lists it there. */
export interface MoveTarget {
  storage: string;
  type?: string;
  active?: number;
  enabled?: number;
  avail?: number;
}

/**
 * Move one disk to other storage (ADR 0049). Proxmox's own refusals (a running container, a disk with snapshots) are
 * said before anything starts. The old copy is removed after the move, as Proxmox's "Delete source" does.
 */
export function moveDiskForm(type: "qemu" | "lxc", config: Config, slot: string, target: MoveTarget | undefined, state: { running: boolean; snapshots: number }): Record<string, string> {
  const value = String(config[slot] ?? "");
  if (!Object.hasOwn(config, slot) || !(type === "qemu" ? QEMU_DISK : LXC_DISK).test(slot) || value.includes("media=cdrom") || value === "none") throw new HardwareError("That disk doesn't exist.");
  const volume = value.split(",")[0] ?? "";
  if (!volume.includes(":")) throw new HardwareError("That's a folder on the node itself, not a disk Proxmox can move.");
  if (!target || target.enabled === 0) throw new HardwareError("That storage isn't on this guest's node, or it can't hold this kind of disk.");
  if (target.active === 0) throw new HardwareError(`${target.storage} isn't available on this node right now.`);
  if (volume.split(":")[0] === target.storage) throw new HardwareError(`It's already on ${target.storage}.`);
  if (type === "lxc" && state.running) throw new HardwareError("Shut the container down first. Proxmox can't move a running container's disk.");
  if (state.snapshots > 0) throw new HardwareError("It has snapshots, and Proxmox can't move a disk that has them. Delete the snapshots first, or back it up and restore it to the other storage.");
  const size = sizeGb(value);
  if (target.avail !== undefined && size > 0 && target.avail < size * 1024 ** 3)
    throw new HardwareError(`${target.storage} has ${Math.floor(target.avail / 1024 ** 3)} GB free, and the disk is ${size} GB.`);
  if (type === "lxc") return { volume: slot, storage: target.storage, delete: "1" };
  // On a folder or share a raw disk couldn't be snapshotted, so ask for qcow2 as Proxmox's own screen does.
  return { disk: slot, storage: target.storage, delete: "1", ...(FILE_TYPES.has(target.type ?? "") ? { format: "qcow2" } : {}) };
}

export function readNics(type: "qemu" | "lxc", config: Config) {
  return Object.entries(config)
    .filter(([k]) => NIC.test(k))
    .map(([slot, v]) => {
      const value = String(v);
      const first = value.split(",")[0] ?? "";
      return {
        slot,
        model: type === "qemu" ? (first.split("=")[0] ?? "") : part(value, "name"),
        mac: type === "qemu" ? (first.split("=")[1] ?? "") : part(value, "hwaddr"),
        bridge: part(value, "bridge"),
        vlan: part(value, "tag"),
        // A container's address is in its own settings; a VM's is inside the VM, where Proxmox can't set it.
        ...(type === "lxc" ? { ip: part(value, "ip"), gw: part(value, "gw") } : {}),
      };
    })
    .sort((a, b) => a.slot.localeCompare(b.slot, undefined, { numeric: true }));
}

function nextSlot(prefix: string, config: Config): string {
  const limit = NAME_LIMITS[prefix] ?? 32;
  for (let i = 0; i < limit; i++) if (config[`${prefix}${i}`] === undefined) return `${prefix}${i}`;
  throw new HardwareError("This guest has no free slots left for that.");
}

export function growForm(type: "qemu" | "lxc", config: Config, slot: string, addGb: number): Record<string, string> {
  if (!Object.hasOwn(config, slot) || !(type === "qemu" ? QEMU_DISK : LXC_DISK).test(slot)) throw new HardwareError("That disk doesn't exist.");
  if (!Number.isInteger(addGb) || addGb < 1 || addGb > 65536) throw new HardwareError("Add between 1 and 65536 GB.");
  return { disk: slot, size: `+${addGb}G` };
}

export function addDiskForm(type: "qemu" | "lxc", config: Config, v: { storage: string; sizeGb: number; mount: string; fileStorage?: boolean }): Record<string, string> {
  if (!STORAGE.test(v.storage)) throw new HardwareError("Pick a storage.");
  if (!Number.isInteger(v.sizeGb) || v.sizeGb < 1 || v.sizeGb > 65536) throw new HardwareError("A disk is between 1 and 65536 GB.");
  if (type === "lxc") {
    if (!MOUNT.test(v.mount) || v.mount === "/") throw new HardwareError("Enter where it should appear, such as /data.");
    return { [nextSlot("mp", config)]: `${v.storage}:${v.sizeGb},mp=${v.mount}` };
  }
  // Windows has no driver for the fast disk types until someone installs one, so it stays on what it can see.
  const prefix = config.sata0 !== undefined && config.scsi0 === undefined ? "sata" : config.virtio0 !== undefined && config.scsi0 === undefined ? "virtio" : "scsi";
  // On a folder or share, raw disks can't be snapshotted, so ask for qcow2 as Proxmox's own screen does.
  return { [nextSlot(prefix, config)]: `${v.storage}:${v.sizeGb}${v.fileStorage ? ",format=qcow2" : ""}` };
}

/** Only ordinary data disks can go. Losing the boot disk, or a volume with a guest's whole system on it, is never one click. */
export function removeDiskForm(type: "qemu" | "lxc", config: Config, slot: string, shown?: unknown): Record<string, string> {
  if (!Object.hasOwn(config, slot) || !(type === "qemu" ? QEMU_DISK : LXC_DISK).test(slot)) throw new HardwareError("That disk doesn't exist.");
  if (String(config[slot]).includes("media=cdrom")) throw new HardwareError("That's a disc drive, not a disk.");
  if (slot === bootDisk(type, config) || slot === "rootfs") throw new HardwareError("That's the disk it starts from, so it can't be removed.");
  // The disk the page showed, not one put in that slot since (round 1): this one erases data.
  if (shown !== String(config[slot])) throw new HardwareError("That disk changed since BossMox looked. Check again.");
  return { delete: slot };
}

export function addNicForm(type: "qemu" | "lxc", config: Config, v: { bridge: string; vlan: string }): Record<string, string> {
  if (!BRIDGE.test(v.bridge)) throw new HardwareError("Pick a network.");
  if (v.vlan && (!/^\d{1,4}$/.test(v.vlan) || Number(v.vlan) < 1 || Number(v.vlan) > 4094)) throw new HardwareError("A VLAN is a number from 1 to 4094.");
  const slot = nextSlot("net", config);
  const tag = v.vlan ? `,tag=${v.vlan}` : "";
  if (type === "lxc") return { [slot]: `name=eth${slot.slice(3)},bridge=${v.bridge},ip=dhcp${tag}` };
  const model = String(config.net0 ?? "").split("=")[0] || "virtio";
  return { [slot]: `${model},bridge=${v.bridge}${tag}` };
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ipv4 = (s: string) => {
  const m = IPV4.exec(s);
  return m?.slice(1).every((n) => Number(n) <= 255) ? m.slice(1).reduce((a, n) => a * 256 + Number(n), 0) : null;
};
/** True when the gateway sits on the address's own network, the usual mistake being a typo in either. */
export function sameNetwork(address: string, prefix: number, gateway: string) {
  const a = ipv4(address),
    g = ipv4(gateway);
  if (a === null || g === null) return false;
  const size = 2 ** (32 - prefix);
  return Math.floor(a / size) === Math.floor(g / size);
}

/**
 * A container card's new IPv4 address (ADR 0024): automatic, or fixed with a gateway. Everything else on the card
 * (its name, MAC, bridge, VLAN, IPv6, firewall, limits) stays as it was.
 */
export function addressForm(config: Config, slot: string, v: { mode: string; address: string; gateway: string }): Record<string, string> {
  if (!NIC.test(slot) || !Object.hasOwn(config, slot)) throw new HardwareError("That network card doesn't exist.");
  const { ip, gw } = addressParts(v, "container");
  const parts = String(config[slot])
    .split(",")
    .filter((p) => !p.startsWith("ip=") && !p.startsWith("gw="));
  return { [slot]: [...parts, `ip=${ip}`, ...(gw ? [`gw=${gw}`] : [])].join(",") };
}

/** An IPv4 address choice, automatic or fixed, checked the same way for a container's card and a VM's cloud-init. */
function addressParts(v: { mode: string; address: string; gateway: string }, what: string): { ip: string; gw: string } {
  let ip: string, gw: string;
  if (v.mode === "dhcp") {
    ip = "dhcp";
    gw = "";
  } else if (v.mode === "fixed") {
    const [addr = "", bits = ""] = v.address.trim().split("/");
    const prefix = Number(bits);
    if (ipv4(addr) === null || !/^\d{1,2}$/.test(bits) || prefix < 8 || prefix > 32) throw new HardwareError("Type the address with its network size, like 192.168.1.30/24.");
    const gateway = v.gateway.trim();
    if (gateway) {
      if (ipv4(gateway) === null) throw new HardwareError("The gateway is four numbers, like 192.168.1.1.");
      if (gateway === addr) throw new HardwareError(`The gateway can't be the ${what}'s own address.`);
      if (!sameNetwork(addr, prefix, gateway)) throw new HardwareError(`${gateway} isn't on the same network as ${addr}/${prefix}. Check both.`);
    }
    ip = `${addr}/${prefix}`;
    gw = gateway;
  } else throw new HardwareError("Pick automatic or fixed.");
  return { ip, gw };
}

export function removeNicForm(config: Config, slot: string): Record<string, string> {
  if (!NIC.test(slot) || !Object.hasOwn(config, slot)) throw new HardwareError("That network card doesn't exist.");
  return { delete: slot };
}

interface LxcInterface {
  name?: string;
  inet?: string;
  inet6?: string;
}
interface AgentInterface {
  name?: string;
  "ip-addresses"?: { "ip-address"?: string; "ip-address-type"?: string }[];
}

/** The guest's own addresses, leaving out loopback and link-local ones nobody can connect to. */
export function pickAddresses(type: "qemu" | "lxc", raw: unknown): string[] {
  const usable = (a: string) => a && !/^(127\.|::1|fe80:|169\.254\.)/i.test(a);
  if (type === "lxc") {
    return (raw as LxcInterface[])
      .filter((i) => i.name !== "lo")
      .flatMap((i) => [i.inet, i.inet6])
      .map((a) => (a ?? "").split("/")[0] as string)
      .filter(usable);
  }
  const list = (raw as { result?: AgentInterface[] }).result ?? [];
  return list
    .filter((i) => i.name !== "lo")
    .flatMap((i) => (i["ip-addresses"] ?? []).map((a) => a["ip-address"] ?? ""))
    .filter(usable);
}

/*
 * Passed-through devices (0.3.7): a VM gets a USB or PCI device by its cluster mapping (Settings → USB / PCI devices),
 * so the VM can move to any node that has the same device mapped. Raw host devices are root-only in Proxmox and stay
 * shown, not added, here.
 */
const DEVICE_SLOT = /^(usb|hostpci)(\d+)$/;
const MAPPING_ID = /^[a-z][a-z0-9_-]{1,39}$/i;
const SLOTS = { usb: 14, pci: 16 };

export function readDevices(config: Config) {
  return Object.entries(config)
    .filter(([k]) => DEVICE_SLOT.test(k))
    .map(([slot, raw]) => {
      const value = String(raw);
      const mapping = part(value, "mapping");
      return { slot, bus: slot.startsWith("usb") ? "usb" : "pci", ...(mapping ? { mapping } : {}), raw: value };
    })
    .sort((a, b) => a.slot.localeCompare(b.slot, undefined, { numeric: true }));
}

export function addDeviceForm(config: Config, bus: string, mapping: string): Record<string, string> {
  if (bus !== "usb" && bus !== "pci") throw new HardwareError("That request isn't valid.");
  if (!MAPPING_ID.test(mapping)) throw new HardwareError("Pick one of the devices named in Settings.");
  const prefix = bus === "usb" ? "usb" : "hostpci";
  const used = readDevices(config).filter((d) => d.bus === bus);
  if (used.some((d) => d.mapping === mapping)) throw new HardwareError(`${mapping} is already added to this VM.`);
  const free = Array.from({ length: SLOTS[bus] }, (_, i) => `${prefix}${i}`).find((s) => config[s] === undefined);
  if (!free) throw new HardwareError(`This VM has all its ${bus === "usb" ? "USB" : "PCI"} slots in use.`);
  // PCI Express needs the q35 machine type; on the older i440fx type the device goes on the plain PCI bus.
  const q35 = /^(pc-)?q35/.test(String(config.machine ?? "").split(",")[0] ?? "");
  return { [free]: bus === "pci" && q35 ? `mapping=${mapping},pcie=1` : `mapping=${mapping}` };
}

export function removeDeviceForm(config: Config, slot: string, confirm: unknown): Record<string, string> {
  if (!DEVICE_SLOT.test(slot) || config[slot] === undefined) throw new HardwareError("That device isn't on this VM any more.");
  // The device the person saw: if the slot now holds something else, nothing is removed.
  if (confirm !== String(config[slot])) throw new HardwareError("That device has changed since BossMox looked. Check again, then remove it.");
  return { delete: slot };
}

/*
 * Cloud-init (0.3.7): the setup a VM's cloud-init drive hands the system inside on its next start: the account,
 * password, SSH keys, DNS and each card's address. The password is write-only: Proxmox keeps a hash and shows stars.
 */
const CI_DRIVE = /^(ide|sata|scsi)\d+$/;
const CI_USER = /^[a-z_][a-z0-9_.-]{0,31}$/i;
const SSH_KEY = /^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) [A-Za-z0-9+/]+={0,3}( [^\p{Cc}]{0,200})?$/u;
const DNS_LIST = /^[0-9a-fA-F:.]+( [0-9a-fA-F:.]+){0,2}$/;
const DOMAIN_LIST = /^[A-Za-z0-9.-]{1,253}( [A-Za-z0-9.-]{1,253}){0,5}$/;

export function cloudInitDrive(config: Config): string | undefined {
  // Proxmox's own rule (drive_is_cloudinit): the volume's name is cloudinit, at the end. A storage or an ISO with the
  // word in its name is an ordinary disk or disc.
  return Object.keys(config).find((k) => CI_DRIVE.test(k) && /[:/](vm-\d+-)?cloudinit(\.(raw|qcow2|vmdk))?$/.test(String(config[k]).split(",")[0] ?? ""));
}

const SECRET_KEY = "(?:password|passwd|hashed_passwd|plain_text_passwd|admin_pass|crypted_password)";
/**
 * A value: a double-quoted string with escapes, a single-quoted one ('' is a quote), or anything up to the end of a
 * flow map or the line. An unquoted value takes its commas with it: hiding a neighbour is better than showing a tail.
 */
const SECRET_VALUE = `("(?:[^"\\\\]|\\\\.)*"|'(?:[^']|'')*'|[^\\s}\\]][^}\\]\\n]*)`;
/** A secret key anywhere on a line, quoted or not (YAML, a JSON document, a flow map), and its value. */
const SECRET_INLINE = new RegExp(`(["']?\\b${SECRET_KEY}["']?\\s*:\\s*)${SECRET_VALUE}`, "gi");
/** A block value's header: `|`, `>-`, `|2`, `|+` and so on, with an optional comment. */
const BLOCK_HEAD = `([|>][-+\\d]*)?\\s*(#.*)?$`;
/** A secret key whose value starts on the lines below it (`password: |`, `password:` alone). */
const SECRET_BLOCK = new RegExp(`^(\\s*(?:-\\s+)?["']?${SECRET_KEY}["']?\\s*:)\\s*${BLOCK_HEAD}`, "i");
/** A key at the start of a YAML line, quoted or not: the whole rest of the line is its value, commas and all. */
const SECRET_LINE = new RegExp(`^(\\s*(?:-\\s+)?["']?${SECRET_KEY}["']?\\s*:\\s*)\\S.*$`, "i");
/** chpasswd's list: a block of `user:password` lines below it, or a value on its own line. */
const LIST_BLOCK = new RegExp(`^(\\s*["']?list["']?\\s*:)\\s*${BLOCK_HEAD}`, "i");
const LIST_LINE = /^(\s*["']?list["']?\s*:\s*)\S.*$/i;
/** chpasswd written as a flow map or JSON: its list value. */
const LIST_FLOW = new RegExp(`(["']?\\blist["']?\\s*:\\s*)${SECRET_VALUE}`, "gi");
/** A chpasswd key, quoted or not. */
const CHPASSWD = /^\s*["']?chpasswd["']?\s*:\s*(#.*)?$/i;
/** OpenNebula's form (unverified that Proxmox's dump ever uses it): PASSWORD=..., CRYPTED_PASSWORD=... */
const SECRET_SHELL = /^(\s*(?:export\s+)?(?:CRYPTED_)?PASSWORD\s*=\s*).*$/i;
const indentOf = (line: string) => /^\s*/.exec(line)?.[0].length ?? 0;
/** Where a key starts, past a list item's dash: a block's own lines are indented past this, its siblings aren't. */
const keyIndent = (line: string) => /^\s*(?:-\s+)?/.exec(line)?.[0].length ?? 0;
const SHOWN = "(set, not shown)";

/**
 * What Proxmox hands a VM's cloud-init (0.3.8), for reading. A secret keeps its key and loses its value: even hashed,
 * it isn't something to show on a screen anyone can look over. Review 0.3.8: wherever the key sits (a Windows VM's
 * JSON `admin_pass`, a flow map), a value on the lines below it, and the `user:password` lines of a chpasswd list.
 */
export function maskCloudInit(text: string): string {
  const out: string[] = [];
  // While inside a block that holds secrets: lines indented past `under` are masked.
  let under = -1;
  let listOfPairs = false;
  let inChpasswd = -1;
  let inFlow = false;
  // Windows line endings too (review 0.3.8 round 1): a \r left on a line would stop the rules matching it.
  // Every line break YAML knows (round 2): a lone CR or U+2028 left inside a line would stop a rule matching it.
  for (const line of text.split(/\r\n?|\n|\u2028|\u2029/)) {
    const indent = indentOf(line);
    // Inside a block: blank lines, lines indented past its key, and for a list, items at the key's own indent.
    const inside = line.trim() === "" || indent > under || (listOfPairs && indent === under && /^\s*-/.test(line));
    if (under >= 0 && inside) {
      if (line.trim() === "") out.push(line);
      else if (listOfPairs && /^\s*-?\s*[^:\s]+:/.test(line)) out.push(line.replace(/^(\s*-?\s*[^:\s]+:).*$/, `$1${SHOWN}`));
      else out.push(`${" ".repeat(indent)}${SHOWN}`);
      continue;
    }
    under = -1;
    listOfPairs = false;
    if (inChpasswd >= 0 && line.trim() && indent <= inChpasswd) inChpasswd = -1;
    if (CHPASSWD.test(line)) inChpasswd = indent;
    const block = SECRET_BLOCK.exec(line);
    if (block) {
      out.push(block[1] ?? line);
      under = keyIndent(line);
      continue;
    }
    if (inChpasswd >= 0 && LIST_BLOCK.test(line)) {
      out.push(LIST_BLOCK.exec(line)?.[1] ?? line);
      under = keyIndent(line);
      listOfPairs = true;
      continue;
    }
    if (inChpasswd >= 0 && LIST_LINE.test(line)) {
      out.push(line.replace(LIST_LINE, `$1${SHOWN}`));
      // A value can run on below its key (round 2): those lines are hidden too.
      under = keyIndent(line);
      continue;
    }
    // chpasswd as a flow map or JSON, on one line or inside one: {list: 'root:x', expire: false}.
    if (/\bchpasswd["']?\s*:\s*\{/i.test(line)) inFlow = true;
    const flow = inFlow ? line.replace(LIST_FLOW, `$1${SHOWN}`) : line;
    if (inFlow && /\}/.test(line) && !/\bchpasswd["']?\s*:\s*\{[^}]*$/i.test(line)) inFlow = false;
    if (SECRET_LINE.test(flow)) {
      out.push(flow.replace(SECRET_LINE, `$1${SHOWN}`));
      under = keyIndent(flow);
    } else out.push(flow.replace(SECRET_SHELL, `$1${SHOWN}`).replace(SECRET_INLINE, `$1${SHOWN}`));
  }
  return out.join("\n");
}

export function readCloudInit(config: Config) {
  const drive = cloudInitDrive(config);
  if (!drive) return { drive: null };
  const cards = Object.keys(config)
    .filter((k) => NIC.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((slot) => {
      const ipc = String(config[`ipconfig${slot.slice(3)}`] ?? "");
      const ip = part(ipc, "ip");
      return { slot, mode: ip === "dhcp" ? "dhcp" : ip ? "fixed" : "none", address: ip === "dhcp" ? "" : ip, gateway: part(ipc, "gw") };
    });
  let keys = "";
  try {
    keys = decodeURIComponent(String(config.sshkeys ?? ""));
  } catch {
    keys = "";
  }
  return {
    drive,
    user: String(config.ciuser ?? ""),
    password: config.cipassword !== undefined,
    keys,
    dns: String(config.nameserver ?? ""),
    search: String(config.searchdomain ?? ""),
    upgrade: config.ciupgrade === undefined ? true : String(config.ciupgrade) === "1",
    cards,
  };
}

export interface CloudInitChange {
  user?: unknown;
  password?: unknown;
  keys?: unknown;
  dns?: unknown;
  search?: unknown;
  upgrade?: unknown;
  cards?: unknown;
}

/** The form for what changed. Empty clears it, except the password, which is only ever replaced. */
export function cloudInitForm(config: Config, v: CloudInitChange): Record<string, string> {
  if (!cloudInitDrive(config)) throw new HardwareError("This VM has no cloud-init drive. Add one first.");
  const form: Record<string, string> = {};
  const remove: string[] = [];
  const str = (x: unknown, what: string) => {
    if (typeof x !== "string") throw new HardwareError(`${what} isn't valid.`);
    return x.trim();
  };
  const set = (key: string, value: string) => {
    if (value === "") remove.push(key);
    else form[key] = value;
  };
  if (v.user !== undefined) {
    const user = str(v.user, "The account");
    if (user && !CI_USER.test(user)) throw new HardwareError("An account name is letters, numbers, _ . and -, starting with a letter.");
    set("ciuser", user);
  }
  if (v.password !== undefined) {
    const pw = typeof v.password === "string" ? v.password : "";
    if (pw.length < 5 || pw.length > 1024 || !/^\P{Cc}+$/u.test(pw)) throw new HardwareError("A password is 5 to 1024 characters, on one line.");
    form.cipassword = pw;
  }
  if (v.keys !== undefined) {
    const lines = str(v.keys, "The SSH keys")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length > 64) throw new HardwareError("That's more than 64 SSH keys.");
    const bad = lines.findIndex((l) => !SSH_KEY.test(l));
    if (bad >= 0) throw new HardwareError(`Line ${bad + 1} isn't an SSH public key. Each line is one key, like ssh-ed25519 AAAA… you@laptop.`);
    set("sshkeys", lines.length ? encodeURIComponent(lines.join("\n")) : "");
  }
  if (v.dns !== undefined) {
    const dns = str(v.dns, "DNS").replace(/[\s,]+/g, " ");
    if (dns && (!DNS_LIST.test(dns) || dns.split(" ").some((a) => (a.includes(":") ? !isIPv6(a) : ipv4(a) === null))))
      throw new HardwareError("Enter up to 3 DNS servers as addresses separated by spaces.");
    set("nameserver", dns);
  }
  if (v.search !== undefined) {
    const search = str(v.search, "The search domain").replace(/[\s,]+/g, " ");
    if (search && !DOMAIN_LIST.test(search)) throw new HardwareError("That search domain isn't valid.");
    set("searchdomain", search);
  }
  if (v.upgrade !== undefined) {
    if (typeof v.upgrade !== "boolean") throw new HardwareError("That request isn't valid.");
    form.ciupgrade = v.upgrade ? "1" : "0";
  }
  if (v.cards !== undefined) {
    if (!v.cards || typeof v.cards !== "object" || Array.isArray(v.cards)) throw new HardwareError("That request isn't valid.");
    for (const [slot, raw] of Object.entries(v.cards as Record<string, unknown>)) {
      if (!NIC.test(slot) || !Object.hasOwn(config, slot)) throw new HardwareError("That network card doesn't exist.");
      const c = (raw ?? {}) as Record<string, unknown>;
      const key = `ipconfig${slot.slice(3)}`;
      // IPv6 settings made in Proxmox are kept as they were, whatever happens to the IPv4 address.
      const keep = String(config[key] ?? "")
        .split(",")
        .filter((p) => p.startsWith("ip6=") || p.startsWith("gw6="));
      if (c.mode === "none") {
        if (keep.length) form[key] = keep.join(",");
        else remove.push(key);
        continue;
      }
      const { ip, gw } = addressParts({ mode: String(c.mode ?? ""), address: String(c.address ?? ""), gateway: String(c.gateway ?? "") }, "VM");
      form[key] = [`ip=${ip}`, ...(gw ? [`gw=${gw}`] : []), ...keep].join(",");
    }
  }
  if (remove.length) form.delete = remove.join(",");
  if (!Object.keys(form).length) throw new HardwareError("Nothing changed.");
  return form;
}

const CI_SLOTS = ["ide0", "ide1", "ide3", "sata0", "sata1", "sata2", "sata3", "sata4", "sata5"];
export function addCloudInitForm(config: Config, storage: string): Record<string, string> {
  if (cloudInitDrive(config)) throw new HardwareError("This VM already has a cloud-init drive.");
  if (!STORAGE.test(storage)) throw new HardwareError("Pick where the drive goes.");
  const free = CI_SLOTS.find((s) => config[s] === undefined);
  if (!free) throw new HardwareError("This VM has no free drive slot for cloud-init.");
  return { [free]: `${storage}:cloudinit` };
}

export function removeCloudInitForm(config: Config, confirm: unknown): Record<string, string> {
  const drive = cloudInitDrive(config);
  if (!drive) throw new HardwareError("This VM has no cloud-init drive.");
  if (confirm !== drive) throw new HardwareError("That wasn't confirmed.");
  return { delete: drive };
}

/*
 * Boot order (0.3.7): which of a VM's disks, disc drives and network cards it tries, in order. Proxmox keeps it as
 * `boot: order=scsi0;ide2;net0`. Older VMs have the legacy letters form (`boot: cdn`); saving replaces it.
 */
const BOOTABLE = /^((scsi|virtio|sata|ide)\d+|net\d+|hostpci\d+|usb\d+)$/;

export function readBootOrder(config: Config) {
  const ci = cloudInitDrive(config);
  const devices = Object.keys(config)
    .filter((k) => BOOTABLE.test(k) && k !== ci && String(config[k]) !== "none")
    .map((slot) => {
      const value = String(config[slot]);
      const kind = slot.startsWith("net") ? "network" : slot.startsWith("hostpci") || slot.startsWith("usb") ? "device" : value.includes("media=cdrom") ? "disc" : "disk";
      return { slot, kind };
    })
    .sort((a, b) => a.slot.localeCompare(b.slot, undefined, { numeric: true }));
  const raw = String(config.boot ?? "");
  const listed = /(^|,)order=/.test(raw) ? (part(raw, "order") ?? "").split(";").filter(Boolean) : null;
  return { order: listed ? listed.filter((s) => devices.some((d) => d.slot === s)) : null, devices };
}

export function bootOrderForm(config: Config, order: unknown): Record<string, string> {
  if (!Array.isArray(order) || !order.length) throw new HardwareError("Pick at least one thing to start from.");
  if (order.length > 32 || new Set(order).size !== order.length) throw new HardwareError("That request isn't valid.");
  const { devices } = readBootOrder(config);
  for (const s of order) if (typeof s !== "string" || !devices.some((d) => d.slot === s)) throw new HardwareError("That isn't on this VM any more. Check again.");
  return { boot: `order=${order.join(";")}` };
}
