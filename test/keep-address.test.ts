import assert from "node:assert/strict";
import { test } from "node:test";
import type { NetworkInterfaceInfo } from "node:os";
import { addressView, defaultRoute, fixedIpconfig, keepAddress, ownNet, resolvers, savedState, type RawCloudInit } from "../src/keep-address.js";

const ROUTES = `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
eth0\t00000000\t01001E0A\t0003\t0\t0\t0\t00000000\t0\t0\t0
eth0\t00001E0A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0
`;
const MAC = "bc:24:11:aa:bb:cc";
const eth0 = [{ address: "10.30.0.247", netmask: "255.255.255.0", family: "IPv4", mac: MAC.toUpperCase(), internal: false, cidr: "10.30.0.247/24" }] as NetworkInterfaceInfo[];
const files =
  (resolv = "nameserver 10.30.0.1\nnameserver 127.0.0.53\nsearch lab.example\n") =>
  (p: string) => {
    if (p === "/proc/net/route") return ROUTES;
    if (p === "/etc/resolv.conf") return resolv;
    throw new Error("no such file");
  };

test("BossMox reads its own address, prefix, gateway and DNS without a shell (#35, F M13)", () => {
  assert.deepEqual(defaultRoute(ROUTES), { iface: "eth0", gateway: "10.30.0.1" });
  assert.equal(defaultRoute("Iface\tDestination\n"), null);
  assert.deepEqual(resolvers("nameserver 127.0.0.53\nnameserver ::1\nnameserver 1.1.1.1\nnameserver bad;rm\nsearch a.b\n"), { dns: ["1.1.1.1"], search: "a.b" });
  assert.deepEqual(ownNet({ eth0 }, files()), { iface: "eth0", mac: MAC, address: "10.30.0.247", prefix: 24, gateway: "10.30.0.1", dns: ["10.30.0.1"], search: "lab.example" });
  assert.match(ownNet({ eth0: [...eth0, { ...eth0[0]!, address: "10.30.0.9", cidr: "10.30.0.9/24" }] }, files()) as string, /more than one address/);
  assert.match(ownNet({ eth0 }, () => "Iface\tDestination\n") as string, /no default gateway/);
});

test("the fixed setting keeps an existing IPv6 part, and the drive is read as DHCP, waiting or saved (R4)", () => {
  const n = { address: "10.30.0.247", prefix: 24, gateway: "10.30.0.1" };
  assert.equal(fixedIpconfig("ip=dhcp", n), "ip=10.30.0.247/24,gw=10.30.0.1");
  assert.equal(fixedIpconfig("ip=dhcp,ip6=auto", n), "ip=10.30.0.247/24,gw=10.30.0.1,ip6=auto");
  const fixed = "ip=10.30.0.247/24,gw=10.30.0.1";
  // Proxmox's real answer once the drive holds it: the ipconfig isn't listed at all (lab, Proxmox 9.2).
  const onDrive: RawCloudInit[] = [
    { key: "nameserver", value: "10.30.0.1" },
    { key: "ciuser", value: "alpine" },
  ];
  assert.equal(savedState(onDrive, "net0", fixed, n), "saved");
  assert.equal(savedState(onDrive, "net0", "ip=dhcp", n), "dhcp");
  assert.equal(savedState(onDrive, "net0", undefined, n), "dhcp");
  assert.equal(savedState([...onDrive, { key: "ipconfig0", pending: fixed }], "net0", fixed, n), "pending", "added, not yet on the drive");
  assert.equal(savedState([{ key: "ipconfig1", pending: fixed }], "net0", "ip=dhcp", n), "dhcp", "another card's setting");
});

/** A cluster with BossMox's VM 100 on n1 and its cloud-init drive, recording every write. */
function fakePve(opts: { twins?: boolean; lxc?: boolean; regenerates?: boolean; nameserver?: string; only?: number[]; unreadable?: number; ipconfig?: string } = {}) {
  let ipconfig = opts.ipconfig ?? "ip=dhcp";
  let pending: string | undefined;
  const writes: [string, Record<string, string> | undefined][] = [];
  const net0 = `virtio=${MAC.toUpperCase()},bridge=vmbr0`;
  const pve = {
    async get<T>(p: string): Promise<T> {
      if (p === "/cluster/resources?type=vm")
        return [
          { vmid: 100, node: "n1", name: "bossmox", type: opts.lxc ? "lxc" : "qemu", status: "running" },
          { vmid: 101, node: "n2", name: "web", type: "qemu", status: "running" },
          ...(opts.twins ? [{ vmid: 102, node: "n2", name: "clone", type: "qemu", status: "running" }] : []),
        ].filter((r) => !opts.only || opts.only.includes(r.vmid)) as T;
      if (opts.unreadable && p.includes(`/${opts.unreadable}/config`)) throw new Error("timed out");
      if (/\/(qemu|lxc)\/100\/config/.test(p) || (opts.twins && /\/102\/config/.test(p))) return { net0, ipconfig0: ipconfig, ...(opts.nameserver ? { nameserver: opts.nameserver } : {}) } as T;
      if (/\/101\/config/.test(p)) return { net0: "virtio=BC:24:11:00:00:01,bridge=vmbr0" } as T;
      // As Proxmox answers: an ipconfig is listed only while added and not yet on the drive.
      if (p.endsWith("/qemu/100/cloudinit")) return [{ key: "ciuser", value: "alpine" }, ...(pending ? [{ key: "ipconfig0", pending }] : [])] as T;
      throw new Error(`unexpected GET ${p}`);
    },
    async put<T>(p: string, _who: unknown, form?: Record<string, string>): Promise<T> {
      writes.push([p, form]);
      if (p.endsWith("/config") && form?.ipconfig0) {
        pending = form.ipconfig0;
        ipconfig = form.ipconfig0;
      }
      if (p.endsWith("/cloudinit") && opts.regenerates !== false) pending = undefined;
      return null as T;
    },
  };
  return { pve, writes };
}
const who = { ticket: "t", csrf: "c" };
const net = { iface: "eth0", mac: MAC, address: "10.30.0.247", prefix: 24, gateway: "10.30.0.1", dns: ["10.30.0.1"], search: "lab.example" };

test("Keep this address writes the VM's cloud-init setting and the DNS in use, regenerates the drive and reads it back (#35, R4)", async () => {
  const { pve, writes } = fakePve();
  const view = await keepAddress(pve, who, net, 100);
  assert.equal(view.saved, "saved");
  assert.deepEqual(view.vm, { id: 100, node: "n1", name: "bossmox", type: "qemu" });
  assert.deepEqual(writes, [
    ["/nodes/n1/qemu/100/config", { ipconfig0: "ip=10.30.0.247/24,gw=10.30.0.1", nameserver: "10.30.0.1", searchdomain: "lab.example" }],
    ["/nodes/n1/qemu/100/cloudinit", undefined],
  ]);
  const again = await keepAddress(pve, who, net, 100);
  assert.equal(again.saved, "saved");
  assert.equal(writes.length, 2, "already kept: nothing written twice");

  const own = fakePve({ nameserver: "9.9.9.9" });
  await keepAddress(own.pve, who, net, 100);
  assert.equal(own.writes[0]?.[1]?.nameserver, undefined, "DNS someone set in Proxmox stays theirs");
});

test("Keep this address refuses two guests with BossMox's card, a container, and a drive that didn't take it (#35)", async () => {
  const twins = fakePve({ twins: true });
  await assert.rejects(keepAddress(twins.pve, who, net, 100), /More than one running guest has BossMox's network card \(100, 102\)/);
  assert.equal(twins.writes.length, 0);
  const ct = fakePve({ lxc: true });
  await assert.rejects(keepAddress(ct.pve, who, net, 100), /runs in a container/);
  assert.equal(ct.writes.length, 0);
  const stuck = fakePve({ regenerates: false });
  await assert.rejects(keepAddress(stuck.pve, who, net, 100), /still has ipconfig0 waiting.*Regenerate Image/);
});

test("Keep this address: one account can't steer which VM another's button changes, and the confirm names the VM (review 0.3.3 S M1, S L3)", async () => {
  // A limited account sees only its own VM 102, which carries BossMox's MAC. Then an admin, who sees both, asks.
  assert.equal((await addressView(fakePve({ twins: true, only: [102] }).pve, "t", net))?.vm.id, 102);
  const admin = fakePve({ twins: true });
  await assert.rejects(keepAddress(admin.pve, who, net, 102), /More than one running guest/);
  assert.equal(admin.writes.length, 0, "nothing written to the look-alike");
  // A guest whose settings can't be read could be a second match: refused before writing.
  const blind = fakePve({ unreadable: 101 });
  await assert.rejects(keepAddress(blind.pve, who, net, 100), /couldn't read the settings of guest 101/);
  assert.equal(blind.writes.length, 0);
  // The VM found now has to be the one the confirm showed.
  const moved = fakePve();
  await assert.rejects(keepAddress(moved.pve, who, net, 105), /not the VM 105 you confirmed/);
  assert.equal(moved.writes.length, 0);
});

test("Keep this address: another fixed address isn't 'kept', and the write is recorded before what follows can fail (review 0.3.3 S L4, S L2)", async () => {
  const other = fakePve({ ipconfig: "ip=10.30.0.99/24,gw=10.30.0.1" });
  const view = await keepAddress(other.pve, who, net, 100);
  assert.equal(other.writes[0]?.[1]?.ipconfig0, "ip=10.30.0.247/24,gw=10.30.0.1", "the address in use is written over the other one");
  assert.equal(view.saved, "saved");
  const seen: number[] = [];
  await assert.rejects(
    keepAddress(fakePve({ regenerates: false }).pve, who, net, 100, (v) => void seen.push(v.vm.id)),
    /Regenerate Image/,
  );
  assert.deepEqual(seen, [100], "recorded although the regenerate didn't take");
  assert.match(ownNet({ eth0: [{ ...eth0[0]!, mac: "00:00:00:00:00:00" }] }, files()) as string, /network card address/);
});
