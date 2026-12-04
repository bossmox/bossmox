/**
 * Keep this address (#35, ADR 0045): BossMox's VM gets its address from the router by default, which can hand it a
 * different one after a restart. This writes the address it uses now into the VM's cloud-init settings, through
 * Proxmox's API with the person's own sign-in, so the VM keeps it from its next start. No shell (R2). The request
 * carries no address: BossMox reads its own (design review F M13).
 */
import { networkInterfaces } from "node:os";
import { readFileSync } from "node:fs";
import { HttpError } from "./http-error.js";
import type { Identity } from "./pve.js";
import type { RawConfig } from "./model.js";

interface Pve {
  get<T>(path: string, ticket: string): Promise<T>;
  put<T>(path: string, who: Identity, form?: Record<string, string>): Promise<T>;
}
interface RawResource {
  vmid?: number | string;
  node?: string;
  name?: string;
  type?: string;
  status?: string;
  template?: number;
}
/** One entry of `GET .../cloudinit`: what the drive holds, and what it will hold once regenerated. */
export interface RawCloudInit {
  key?: string;
  value?: string;
  pending?: string;
  delete?: number;
}

/** What BossMox uses now, read from inside its own VM. */
export interface OwnNet {
  iface: string;
  mac: string;
  address: string;
  prefix: number;
  gateway: string;
  dns: string[];
  search: string;
}
export interface SelfVm {
  id: number;
  node: string;
  name: string;
  type: "qemu" | "lxc";
}

/** The default route's gateway and interface from `/proc/net/route`. Addresses there are little-endian hex. */
export function defaultRoute(table: string): { iface: string; gateway: string } | null {
  for (const line of table.split("\n").slice(1)) {
    const [iface, dest, gw, flags] = line.trim().split(/\s+/);
    if (!iface || dest !== "00000000" || !gw || !/^[0-9A-Fa-f]{8}$/.test(gw)) continue;
    // RTF_UP (1) and RTF_GATEWAY (2).
    if ((Number.parseInt(flags ?? "0", 16) & 3) !== 3) continue;
    const n = Number.parseInt(gw, 16);
    return { iface, gateway: [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join(".") };
  }
  return null;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-fA-F:]+$/;

/** The DNS servers and search domain in use, from resolv.conf. A local resolver (127.x, ::1) isn't one to keep. */
export function resolvers(text: string): { dns: string[]; search: string } {
  const dns: string[] = [];
  let search = "";
  for (const line of text.split("\n")) {
    const [k, ...rest] = line.trim().split(/\s+/);
    if (k === "nameserver" && rest[0] && (IPV4.test(rest[0]) || (IPV6.test(rest[0]) && rest[0].includes(":"))) && !rest[0].startsWith("127.") && rest[0] !== "::1") dns.push(rest[0]);
    if ((k === "search" || k === "domain") && rest[0] && /^[A-Za-z0-9.-]+$/.test(rest[0])) search = rest[0];
  }
  return { dns: dns.slice(0, 3), search };
}

/** The address, prefix and gateway BossMox reaches the network with now, or why it can't tell. */
export function ownNet(ifaces = networkInterfaces(), read: (path: string) => string = (p) => readFileSync(p, "utf8")): OwnNet | string {
  let table = "";
  try {
    table = read("/proc/net/route");
  } catch {
    return "BossMox can't read its own network routes here, so it can't tell which address to keep.";
  }
  const route = defaultRoute(table);
  if (!route) return "BossMox has no default gateway, so it can't tell which address to keep.";
  const v4 = (ifaces[route.iface] ?? []).filter((i) => i.family === "IPv4" && !i.internal);
  if (v4.length !== 1 || !v4[0]) return `BossMox has ${v4.length ? "more than one address" : "no address"} on ${route.iface}, so it can't tell which one to keep.`;
  const prefix = Number(v4[0].cidr?.split("/")[1]);
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32) return "BossMox can't read its own network prefix.";
  const mac = v4[0].mac.toLowerCase();
  // An interface without a real MAC would match every guest's network card (review 0.3.3, G L3).
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) || mac === "00:00:00:00:00:00") return `BossMox can't read the network card address of ${route.iface}, so it can't find its own VM.`;
  let dns = { dns: [] as string[], search: "" };
  try {
    dns = resolvers(read("/etc/resolv.conf"));
  } catch {
    /* none kept: the VM then takes the node's */
  }
  return { iface: route.iface, mac, address: v4[0].address, prefix, gateway: route.gateway, ...dns };
}

/** The network slot (net0, net1...) in a guest's settings that carries this MAC, or null. */
export function slotWithMac(config: RawConfig, mac: string): string | null {
  for (const [k, v] of Object.entries(config)) if (/^net\d+$/.test(k) && String(v).toLowerCase().includes(mac)) return k;
  return null;
}

/** A cloud-init address setting that keeps the address; an existing IPv6 part stays as it was. */
export function fixedIpconfig(current: string | undefined, n: Pick<OwnNet, "address" | "prefix" | "gateway">): string {
  const ip6 = (current ?? "").split(",").filter((p) => /^(ip6|gw6)=/.test(p));
  return [`ip=${n.address}/${n.prefix}`, `gw=${n.gateway}`, ...ip6].join(",");
}

/** True when a cloud-init address setting names a fixed IPv4 address rather than DHCP. */
export const isFixed = (ipconfig: string | undefined) => /(^|,)ip=\d+\.\d+\.\d+\.\d+\/\d+/.test(ipconfig ?? "");

/** True when a cloud-init address setting holds this very address, not just any fixed one (review 0.3.3 L4). */
export const holds = (ipconfig: string | undefined, n: Pick<OwnNet, "address" | "prefix">) => (ipconfig ?? "").split(",").includes(`ip=${n.address}/${n.prefix}`);

/**
 * BossMox's own guest, among the running ones this sign-in can see: exactly one with BossMox's MAC, or a refusal
 * (design review F M13). Null when this account can't see it. Every running guest is read every time: nothing is
 * remembered between sign-ins, so one account can't steer what another's finds (review 0.3.3 M1). A guest whose
 * settings can't be read could be a second match, so `strict` (before a write) refuses then, and so does finding
 * none at all.
 */
export async function findSelf(pve: Pve, ticket: string, mac: string, strict = false): Promise<{ vm: SelfVm; config: RawConfig } | null> {
  const all = await pve.get<RawResource[]>("/cluster/resources?type=vm", ticket);
  const running = all.filter((r) => r.status === "running" && r.template !== 1 && r.node && Number.isInteger(Number(r.vmid)));
  const found: { vm: SelfVm; config: RawConfig }[] = [];
  const unread: number[] = [];
  for (const r of running) {
    const type = r.type === "lxc" ? "lxc" : "qemu";
    const config = await pve.get<RawConfig>(`/nodes/${encodeURIComponent(r.node as string)}/${type}/${Number(r.vmid)}/config?current=1`, ticket).catch(() => null);
    if (!config) unread.push(Number(r.vmid));
    else if (slotWithMac(config, mac)) found.push({ vm: { id: Number(r.vmid), node: r.node as string, name: r.name ?? `VM ${r.vmid}`, type }, config });
  }
  if (found.length > 1) throw new HttpError(400, `More than one running guest has BossMox's network card (${found.map((f) => f.vm.id).join(", ")}), so BossMox can't tell which one it is.`);
  if (unread.length && (strict || !found.length))
    throw new HttpError(
      502,
      `BossMox couldn't read the settings of ${unread.length === 1 ? "guest" : "guests"} ${unread.join(", ")}, so it can't be sure which guest is its own. Try again in a moment.`,
    );
  return found[0] ?? null;
}

export type SavedState = "dhcp" | "pending" | "saved";

/**
 * What Proxmox will give the VM at its next start: DHCP, a fixed address not yet on the drive, or on it (R4). The
 * address is read from the VM's settings: Proxmox's cloud-init list names an ipconfig only while it's newly added and
 * not yet on the drive, never once it is (read in Proxmox 9.2's own code, lab 2026-12-04).
 */
export function savedState(entries: RawCloudInit[], slot: string, configured: string | undefined, net: Pick<OwnNet, "address" | "prefix">): SavedState {
  const key = `ipconfig${slot.slice(3)}`;
  const e = entries.find((x) => x.key === key);
  // Another fixed address isn't "kept": at the next start BossMox would move to it, and be locked out there (L4).
  if (e && (e.pending !== undefined || e.delete)) return holds(e.pending, net) ? "pending" : "dhcp";
  return holds(configured, net) ? "saved" : "dhcp";
}

export interface AddressView {
  vm: SelfVm;
  slot: string;
  net: OwnNet;
  saved: SavedState;
  /** What would be written, shown in the confirm. */
  ipconfig: string;
}

/** Everything the Health item and the confirm show, read with the viewer's own sign-in. Null: this account can't see BossMox's VM. */
export async function addressView(pve: Pve, ticket: string, net: OwnNet, strict = false): Promise<AddressView | null> {
  const self = await findSelf(pve, ticket, net.mac, strict);
  if (!self) return null;
  const slot = slotWithMac(self.config, net.mac) as string;
  const key = `ipconfig${slot.slice(3)}`;
  if (self.vm.type === "lxc") return { vm: self.vm, slot, net, saved: "dhcp", ipconfig: "" };
  const entries = await pve.get<RawCloudInit[]>(`/nodes/${encodeURIComponent(self.vm.node)}/qemu/${self.vm.id}/cloudinit`, ticket).catch(() => [] as RawCloudInit[]);
  const configured = self.config[key] === undefined ? undefined : String(self.config[key]);
  return { vm: self.vm, slot, net, saved: savedState(entries, slot, configured, net), ipconfig: fixedIpconfig(configured, net) };
}

/**
 * Writes the address into the VM's cloud-init settings, regenerates its cloud-init drive, and reads it back: done
 * only when the drive holds the fixed address and nothing is left pending (R4). Takes VM.Config.Network and
 * VM.Config.Cloudinit on BossMox's VM; Proxmox refuses otherwise. `confirmed` is the VM id the person saw in the
 * confirm: anything else found now is refused (review 0.3.3 L3). `written` runs once the settings have changed, so
 * the change is recorded even if what follows fails (L2).
 */
export async function keepAddress(pve: Pve, who: Identity, net: OwnNet, confirmed: number, written?: (view: AddressView) => void): Promise<AddressView> {
  const view = await addressView(pve, who.ticket, net, true);
  if (!view) throw new HttpError(403, "Your account can't see BossMox's own VM, so it can't change its settings.");
  if (view.vm.id !== confirmed) throw new HttpError(409, `BossMox's own VM is now ${view.vm.id}, not the VM ${confirmed} you confirmed. Nothing was changed. Open Health again to see it.`);
  if (view.vm.type === "lxc")
    throw new HttpError(400, "BossMox runs in a container here. Keeping its address from BossMox is only offered for the VM install: reserve the address in your router instead.");
  if (view.saved === "saved") return view;
  const path = `/nodes/${encodeURIComponent(view.vm.node)}/qemu/${view.vm.id}`;
  const config = await pve.get<RawConfig>(`${path}/config`, who.ticket);
  const form: Record<string, string> = { [`ipconfig${view.slot.slice(3)}`]: view.ipconfig };
  // DNS comes from the node when cloud-init holds none, which may not be what the router handed out: keep what's in use.
  if (!config.nameserver && net.dns.length) form.nameserver = net.dns.join(" ");
  if (!config.searchdomain && net.search) form.searchdomain = net.search;
  await pve.put(`${path}/config`, who, form);
  written?.(view);
  await pve.put(`${path}/cloudinit`, who);
  const [entries, now] = await Promise.all([pve.get<RawCloudInit[]>(`${path}/cloudinit`, who.ticket), pve.get<RawConfig>(`${path}/config`, who.ticket)]);
  const key = `ipconfig${view.slot.slice(3)}`;
  const left = entries.filter((e) => e.pending !== undefined || e.delete).map((e) => e.key);
  if (String(now[key] ?? "") !== view.ipconfig)
    throw new HttpError(502, `Proxmox accepted the change, but reading VM ${view.vm.id}'s settings back, ${key} isn't the fixed address. Check its Cloud-Init tab in Proxmox.`);
  if (left.length)
    throw new HttpError(
      502,
      `Proxmox took the setting, but reading it back, VM ${view.vm.id}'s cloud-init drive still has ${left.join(", ")} waiting. Open the VM's Cloud-Init tab in Proxmox and choose Regenerate Image.`,
    );
  const after = savedState(entries, view.slot, now[key] === undefined ? undefined : String(now[key]), net);
  return { ...view, saved: after };
}
