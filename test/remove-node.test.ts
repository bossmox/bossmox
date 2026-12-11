import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "../src/auth.js";
import { between, createRemoveNode, diskStorages, guestFates, parseConfigs, withoutNode, type RemoveNodeDeps, type RemoveRecord } from "../src/remove-node.js";
import type { PveClient } from "../src/pve.js";

const root = { username: "root@pam", ticket: "T", csrf: "C" } as Session;
const admin = { username: "bmxadmin@pve", ticket: "A", csrf: "C" } as Session;
const GONE = "bmx8-node4";

/** Storage as bmx8lab has it, plus a local ZFS pool on node4 only and one shared storage node3 can't use. */
const STORAGE = [
  { storage: "local", type: "dir" },
  { storage: "ISCSI_SHARE", type: "lvm", shared: 1 },
  { storage: "local-zfs", type: "zfspool", nodes: "bmx8-node4" },
  { storage: "zfs-rep", type: "zfspool", nodes: "bmx8-node2,bmx8-node4" },
  { storage: "nas", type: "nfs", nodes: "bmx8-node1,bmx8-node4" },
];

const CONFIGS: Record<string, string> = {
  "qemu-server/101.conf": "name: web\nscsi0: ISCSI_SHARE:vm-101-disk-0,size=1G\nide2: local:iso/alpine.iso,media=cdrom\n\n[before]\nscsi0: local-zfs:vm-101-old\n",
  "qemu-server/104.conf": "name: files\nscsi0: local-zfs:vm-104-disk-0,size=8G\n",
  "qemu-server/105.conf": "name: mail\nscsi0: zfs-rep:vm-105-disk-0,size=8G\n",
  "lxc/106.conf": "hostname: proxy\nrootfs: ISCSI_SHARE:vm-106-disk-0,size=1G\nmp0: /srv/data,mp=/data\n",
  "qemu-server/107.conf": "name: backup\nscsi0: nas:107/vm-107-disk-0.qcow2\n",
};

interface Opts {
  online?: boolean;
  answers?: boolean;
  quorate?: boolean;
  qdevice?: boolean;
  ceph?: boolean;
  haStuck?: boolean;
  busy?: string;
  owns?: boolean;
  record?: RemoveRecord | null;
  /** The folder's removal fails this many times. */
  folderFails?: number;
  /** Reads that fail with a 500. */
  replFails?: boolean;
  qdeviceFails?: boolean;
  /** HA turned off for the whole cluster (Shut down everything). */
  haDisarmed?: boolean;
  /** web (101, moves) and files (104, lost) are under HA, frozen on the gone node (lab 2026-12-09). */
  frozen?: boolean;
  /** HA never lets go of a guest whose entry was deleted. */
  haHolds?: boolean | string;
  /** The gone node is online again once backup, the last guest moved, is back in HA. */
  backAfterPutBack?: boolean;
  /** HA has a frozen guest on the gone node whose settings aren't there. */
  orphan?: boolean;
  /** HA is still turning back on. */
  arming?: boolean;
  /** Proxmox refuses the first rule put back. */
  ruleFailsOnce?: boolean;
  /** HA's status doesn't list files (104) for a moment, though Proxmox still has its entry. */
  hide104?: boolean;
  /** web (101) and backup (107) share a resource-affinity rule. */
  pair?: boolean;
}

function lab(o: Opts = {}) {
  let clock = 1_000_000;
  const st = {
    files: Object.fromEntries(Object.entries(CONFIGS).map(([k, v]) => [`/etc/pve/nodes/${GONE}/${k}`, v])) as Record<string, string>,
    folder: true,
    member: true,
    rules: [
      { rule: "web-pref", type: "node-affinity", nodes: "bmx8-node4:2,bmx8-node1" },
      { rule: "only4", type: "node-affinity", nodes: "bmx8-node4" },
      { rule: "apart", type: "resource-affinity", resources: "vm:101,vm:102" },
    ] as { rule: string; type: string; nodes?: string; resources?: string }[],
    storage: STORAGE.map((s) => ({ ...s })) as { storage: string; type: string; nodes?: string; shared?: number }[],
    replication: [
      { id: "105-0", guest: 105, target: "bmx8-node2", last_sync: 1_000 - 5 * 60 },
      { id: "102-0", guest: 102, target: "bmx8-node4" },
      { id: "103-0", guest: 103, target: "bmx8-node3" },
    ],
    urls: [new URL("https://10.0.30.244:8006"), new URL("https://10.0.30.245:8006"), new URL("https://10.0.30.246:8006"), new URL("https://10.0.30.249:8006")],
    saved: null as string | null,
    audits: [] as string[],
    forgotten: [] as string[],
    kept: null as unknown,
    record: o.record ?? null,
    lines: [] as string[],
    folderFails: o.folderFails ?? 0,
    deletes: [] as string[],
    sleeps: 0,
    /** HA's entries, and where HA's status has each guest. */
    ha: (o.frozen
      ? [
          { sid: "vm:101", state: "stopped", max_restart: "2", comment: "web tier" },
          { sid: "vm:102", state: "started" },
          { sid: "vm:104", state: "started" },
          // No state: Proxmox's default, started (review 0.3.4 h L1).
          { sid: "vm:107" },
        ]
      : []) as Record<string, string>[],
    svc: (o.frozen
      ? {
          "vm:101": { node: GONE, state: "freeze" },
          "vm:104": { node: GONE, state: "freeze" },
          "vm:107": { node: GONE, state: "freeze" },
          ...(o.orphan ? { "vm:199": { node: GONE, state: "freeze" } } : {}),
        }
      : {}) as Record<string, { node: string; state: string }>,
  };
  if (o.frozen) st.rules.push({ rule: "web-only", type: "node-affinity", nodes: "bmx8-node1,bmx8-node2", resources: "vm:101" } as (typeof st.rules)[0]);
  if (o.pair) st.rules.push({ rule: "pair", type: "resource-affinity", affinity: "negative", resources: "vm:101,vm:107" } as (typeof st.rules)[0]);
  /** HA's manager, once per read: an entry deleted is let go of; one added is placed where its config is. */
  const crm = () => {
    for (const [sid, v] of Object.entries(st.svc)) if (v.state === "deleting" && !(o.haHolds === true || o.haHolds === sid)) delete st.svc[sid];
  };
  const whereIs = (id: string) =>
    Object.keys(st.files)
      .find((k) => new RegExp(`/(qemu-server|lxc)/${id}\\.conf$`).test(k))
      ?.split("/")[4] ?? "";
  const status = () => [
    { type: "cluster", name: "bmx8lab", quorate: o.quorate === false ? 0 : 1 },
    ...[1, 2, 3].map((n) => ({ type: "node", name: `bmx8-node${n}`, ip: `10.0.30.${243 + n}`, online: 1 })),
    ...(st.member ? [{ type: "node", name: GONE, ip: "10.0.30.249", online: o.online ? 1 : 0 }] : []),
  ];
  const pve = {
    get: async (path: string, ticket?: string) => {
      assert.equal(ticket, "T");
      if (path === "/cluster/status") return status();
      if (path === "/cluster/config/nodes")
        return status()
          .filter((s) => s.type === "node")
          .map((s) => ({ node: s.name, ring0_addr: (s as { ip?: string }).ip }));
      if (path === "/cluster/config/qdevice") {
        if (o.qdeviceFails) throw new Error("500 qdevice unreadable");
        return o.qdevice ? { State: "Connected" } : {};
      }
      if (path === "/cluster/ceph/metadata") {
        if (!o.ceph) throw new Error("binary not installed: /usr/bin/ceph-mon");
        return { mon: { [GONE]: { hostname: GONE } } };
      }
      if (path === "/cluster/ha/status/current") {
        const out = [
          { type: "fencing", "armed-state": o.haDisarmed ? "disarmed" : o.arming ? "arming" : "armed" },
          o.haStuck ? { type: "service", sid: "vm:102", node: GONE } : { type: "service", sid: "vm:102", node: "bmx8-node2" },
          ...Object.entries(st.svc)
            .filter(([sid]) => !(o.hide104 && sid === "vm:104"))
            .map(([sid, v]) => ({ type: "service", sid, ...v })),
        ];
        crm();
        return out;
      }
      if (path === "/cluster/ha/resources") return st.ha.map((x) => ({ ...x }));
      if (path === "/cluster/resources?type=vm") return Object.keys(st.files).map((k) => ({ vmid: Number(/(\d+)\.conf$/.exec(k)?.[1]), node: k.split("/")[4] }));
      if (path.startsWith("/cluster/ha/resources/")) {
        const it = st.ha.find((x) => x.sid === decodeURIComponent(path.slice("/cluster/ha/resources/".length)));
        if (!it) throw new Error("404 no such resource");
        return { ...it, type: "vm", digest: "x" };
      }
      if (path === "/storage") return st.storage.map((s) => ({ ...s }));
      if (path === "/cluster/replication") {
        if (o.replFails) throw new Error("500 replication unreadable");
        return st.replication.map((r) => ({ ...r }));
      }
      if (path === "/cluster/resources?type=node") return [1, 2, 3].map((n) => ({ node: `bmx8-node${n}`, maxmem: 8, mem: n === 3 ? 1 : 6 }));
      if (path === "/cluster/ha/rules") return st.rules.map((r) => ({ ...r }));
      throw new Error(`unexpected ${path}`);
    },
    post: async (path: string, _who: Session, form: Record<string, string>) => {
      if (path === "/cluster/ha/resources") {
        assert.ok(!st.ha.some((x) => x.sid === form.sid), "added once");
        st.ha.push({ ...form } as Record<string, string>);
        if (o.backAfterPutBack && form.sid === "vm:107") o.online = true;
        // Like Proxmox: an entry whose old one HA still has stays where HA had it (lab 2026-12-09).
        const sid = form.sid as string;
        if (!st.svc[sid]) {
          const at = whereIs(sid.split(":")[1] as string);
          st.svc[sid] = { node: at, state: at === GONE ? "freeze" : (form.state ?? "started") };
        } else st.svc[sid].state = "freeze";
        return null;
      }
      if (path === "/cluster/ha/rules") {
        if (o.ruleFailsOnce) {
          o.ruleFailsOnce = false;
          throw new Error("500 rule write failed");
        }
        const members = (form.resources ?? "").split(",").filter(Boolean);
        // Like Proxmox (lab 2026-12-09): only guests in HA, and a resource-affinity rule needs two.
        assert.ok(
          members.every((x) => st.ha.some((h) => h.sid === x)),
          `rule ${form.rule} names a guest not in HA`,
        );
        if (form.type === "resource-affinity" && members.length < 2) throw new Error("400 rule is ineffective as there are less than two resources");
        st.rules.push({ ...form } as (typeof st.rules)[0]);
        return null;
      }
      throw new Error(`unexpected post ${path}`);
    },
    put: async (path: string, _who: Session, form: Record<string, string>) => {
      const m = /^\/(cluster\/ha\/rules|storage)\/(.+)$/.exec(path);
      assert.ok(m, path);
      const list = m[1] === "storage" ? st.storage.map((s) => ({ ...s, id: s.storage })) : st.rules.map((r) => ({ ...r, id: r.rule }));
      const it = list.find((x) => x.id === decodeURIComponent(m[2] as string));
      assert.ok(it);
      if (m[1] === "storage") (st.storage.find((s) => s.storage === it.id) as { nodes?: string }).nodes = form.nodes;
      else {
        const rule = st.rules.find((r) => r.rule === it.id) as { type: string; nodes?: string; resources?: string };
        assert.equal(form.type, rule.type, "a rule is changed with its type");
        if (form.nodes !== undefined) rule.nodes = form.nodes;
        if (form.resources !== undefined) rule.resources = form.resources;
      }
      return null;
    },
    delete: async (path: string) => {
      st.deletes.push(path);
      if (path === `/cluster/config/nodes/${GONE}`) {
        st.member = false;
        throw new Error("Could not kill node (error = CS_ERR_NOT_EXIST)");
      }
      let m = /^\/cluster\/replication\/(.+)\?force=1$/.exec(path);
      if (m) {
        st.replication = st.replication.filter((r) => r.id !== decodeURIComponent(m?.[1] as string));
        return null;
      }
      m = /^\/cluster\/ha\/resources\/(.+)$/.exec(path);
      if (m) {
        const sid = decodeURIComponent(m[1] as string);
        assert.ok(!o.haDisarmed, "Proxmox never finishes a delete with HA turned off");
        if (!st.ha.some((x) => x.sid === sid)) throw new Error(`500 no such resource ${sid}`);
        st.ha = st.ha.filter((x) => x.sid !== sid);
        // Proxmox takes it out of every rule, and deletes a rule left empty (lab 2026-12-09).
        for (const r of st.rules as { resources?: string }[])
          if (r.resources)
            r.resources = r.resources
              .split(",")
              .filter((x) => x !== sid)
              .join(",");
        st.rules = st.rules.filter((r) => (r as { resources?: string }).resources !== "");
        if (st.svc[sid]) st.svc[sid].state = "deleting";
        return null;
      }
      m = /^\/cluster\/ha\/rules\/(.+)$/.exec(path);
      if (m) {
        st.rules = st.rules.filter((r) => r.rule !== m?.[1]);
        return null;
      }
      m = /^\/storage\/(.+)$/.exec(path);
      if (m) {
        st.storage = st.storage.filter((s) => s.storage !== m?.[1]);
        return null;
      }
      throw new Error(`unexpected delete ${path}`);
    },
  } as unknown as PveClient;

  /** A root console on a live node, acting on the fake /etc/pve the way the real lines do. */
  const consoleFake = async (node: string, _s: Session, line: string) => {
    assert.notEqual(node, GONE, "lines run on a live node");
    st.lines.push(line);
    const echo = `${line}\r\n`;
    if (line.includes("__BMX_CONF__")) {
      // The real line only lists once it's inside the node's folder (review 0.3.4 G H5).
      assert.match(line, /cd "\$d" && \{ printf '\\n__BMX_CONF__/);
      const dir = `/etc/pve/nodes/${GONE}/`;
      const rows = Object.entries(st.files)
        .filter(([k]) => k.startsWith(dir))
        .map(([k, v]) => `${k.slice(dir.length)} ${Buffer.from(v).toString("base64")}`)
        // The real line lists qemu-server before lxc.
        .sort((x, y) => Number(x.startsWith("lxc/")) - Number(y.startsWith("lxc/")));
      return { exitCode: 0, output: `${echo}\r\n__BMX_CONF__\r\n${rows.join("\r\n")}${rows.length ? "\r\n" : ""}__BMX_END__\r\n` };
    }
    let m = /^\[ -f (\S+) \] \|\| \{ +\[ -f (\S+) \] && mv \2 \1; \}; \[ -f \1 \] && \[ ! -f \2 \]$/.exec(line);
    if (m) {
      const [, dest, from] = m as unknown as [string, string, string];
      if (!(dest in st.files) && from in st.files) {
        st.files[dest] = st.files[from] as string;
        delete st.files[from];
      }
      return { exitCode: dest in st.files && !(from in st.files) ? 0 : 1, output: echo };
    }
    m = /^d=\/etc\/pve\/nodes\/([\w.-]+); \[ -d "\$d" \] && rm -rf -- "\$d"; \[ ! -e "\$d" \]$/.exec(line);
    if (m) {
      assert.equal(m[1], GONE, "only the gone node's folder");
      if (st.folderFails > 0) {
        st.folderFails -= 1;
        return { exitCode: 1, output: echo };
      }
      for (const k of Object.keys(st.files)) if (k.startsWith(`/etc/pve/nodes/${GONE}/`)) delete st.files[k];
      st.folder = false;
      return { exitCode: 0, output: echo };
    }
    throw new Error(`unexpected line ${line}`);
  };

  const deps: RemoveNodeDeps = {
    pve,
    console: consoleFake,
    answers: async () => !!o.answers,
    busy: () => o.busy ?? null,
    nodeList: () => ({ urls: st.urls }),
    dropFromList: (host) => {
      st.urls = st.urls.filter((u) => u.hostname !== host);
    },
    ownsList: () => o.owns ?? true,
    saveList: (urls) => {
      st.saved = urls;
    },
    forgetNode: (n) => st.forgotten.push(n),
    load: () => st.record,
    save: (r) => {
      st.record = JSON.parse(JSON.stringify(r));
    },
    keepLost: (node, at, lost) => {
      st.kept = { node, at, lost };
    },
    audit: (event, who, detail) => st.audits.push(`${event} ${who} ${JSON.stringify(detail)}`),
    now: () => (clock += 1000),
    sleep: async () => {
      st.sleeps += 1;
    },
  };
  return { st, rn: createRemoveNode(deps), deps };
}

const settle = async (rn: ReturnType<typeof createRemoveNode>) => {
  for (let i = 0; i < 1000 && rn.job()?.running; i++) await new Promise((r) => setImmediate(r));
  assert.equal(rn.job()?.running, false, "the removal ended");
};

test("disks: snapshots, CD drives and empty drives don't count; a path is the node's own", () => {
  assert.deepEqual(diskStorages(CONFIGS["qemu-server/101.conf"] as string), ["ISCSI_SHARE"]);
  assert.deepEqual(diskStorages(CONFIGS["lxc/106.conf"] as string).sort(), ["", "ISCSI_SHARE"]);
  // A detached disk isn't the guest's: it doesn't decide where the guest goes (review 0.3.4 G M7).
  assert.deepEqual(diskStorages("ide0: none,media=cdrom\nefidisk0: nas:vm-1-efi\nunused0: local-zfs:vm-1-old\n").sort(), ["nas"]);
  assert.equal(withoutNode("bmx8-node4:2,bmx8-node1", GONE), "bmx8-node1");
  assert.equal(withoutNode("bmx8-node4", GONE), null);
  assert.equal(between("echo x __BMX_A__; y\r\n__BMX_A__\r\nhello\r\n__BMX_B__\r\n", "__BMX_A__", "__BMX_B__"), "hello");
  assert.deepEqual(parseConfigs(`qemu-server/9.conf ${Buffer.from("name: a").toString("base64")}\nnoise\nlxc/8.conf `), [
    { id: 9, type: "qemu", config: "name: a" },
    { id: 8, type: "lxc", config: "" },
  ]);
});

test("each guest's fate: shared moves where its storage is, a replica goes to the replica, the rest is lost", () => {
  const configs = parseConfigs(
    Object.entries(CONFIGS)
      .map(([k, v]) => `${k} ${Buffer.from(v).toString("base64")}`)
      .join("\n"),
  ).map((c) => ({ ...c, name: String(c.id) }));
  const fates = guestFates(GONE, configs, STORAGE, [{ id: "105-0", guest: 105, target: "bmx8-node2", last_sync: 1000 - 300 }], ["bmx8-node3", "bmx8-node1", "bmx8-node2"], 1_000_000);
  const by = Object.fromEntries(fates.map((f) => [f.id, f]));
  assert.equal(by[101]?.fate, "move");
  assert.deepEqual(by[101]?.targets, ["bmx8-node3", "bmx8-node1", "bmx8-node2"]);
  assert.equal(by[104]?.fate, "lost");
  assert.equal(by[104]?.why, "local-zfs");
  assert.equal(by[105]?.fate, "replica");
  assert.equal(by[105]?.to, "bmx8-node2");
  assert.equal(by[105]?.why, "last replicated 5 minutes ago");
  assert.equal(by[106]?.fate, "lost", "a bind mount is on the node itself");
  assert.equal(by[107]?.fate, "move", "network storage, limited to the nodes that have it");
  assert.deepEqual(by[107]?.targets, ["bmx8-node1"]);
});

test("refused: not root, busy, online, answering, no majority, tie-breaker, Ceph, HA still moving", async () => {
  const cases: [Opts, Session, number, RegExp][] = [
    [{}, admin, 403, /root@pam/],
    [{ busy: "A run is going." }, root, 409, /A run is going/],
    [{ online: true }, root, 400, /is online\. Empty it/],
    [{ answers: true }, root, 400, /still answers at .*10\.0\.30\.249/],
    [{ quorate: false }, root, 400, /lost its majority/],
    [{ qdevice: true }, root, 400, /tie-breaker/],
    [{ ceph: true }, root, 400, /Ceph/],
    [{ haStuck: true }, root, 409, /HA is still bringing vm:102 back/],
  ];
  for (const [o, who, status, why] of cases) {
    const { rn, st } = lab(o);
    await assert.rejects(rn.plan(who, GONE), (e: { status?: number; message: string }) => e.status === status && why.test(e.message), JSON.stringify(o));
    assert.equal(st.lines.length, 0, "nothing ran on a node");
    assert.equal(st.deletes.length, 0);
  }
  const { rn } = lab();
  await assert.rejects(rn.plan(root, "bmx8-node9"), /isn't a node of this cluster/);
  await assert.rejects(rn.plan(root, "../etc"), /isn't valid/);
});

test("the plan says everything it will do, and changes nothing", async () => {
  const { rn, st } = lab();
  const before = JSON.stringify(st.files);
  const p = await rn.plan(root, GONE);
  assert.equal(JSON.stringify(st.files), before);
  assert.deepEqual(p.live, ["bmx8-node3", "bmx8-node1", "bmx8-node2"], "most free memory first");
  assert.deepEqual(
    p.guests.map((g) => [g.id, g.fate, g.to ?? null]),
    [
      [101, "move", "bmx8-node3"],
      [104, "lost", null],
      [105, "replica", "bmx8-node2"],
      [107, "move", "bmx8-node1"],
      [106, "lost", null],
    ],
  );
  assert.deepEqual(p.lost, [
    { id: 104, name: "files" },
    { id: 106, name: "proxy" },
  ]);
  assert.ok(!JSON.stringify(p).includes("vm-104-disk-0"), "configs stay on the server");
  assert.deepEqual(p.rules, [
    { kind: "rule", id: "web-pref", type: "node-affinity", nodes: "bmx8-node1" },
    { kind: "rule", id: "only4", type: "node-affinity", nodes: null },
  ]);
  assert.deepEqual(p.storages, [
    { id: "local-zfs", nodes: null },
    { id: "zfs-rep", nodes: "bmx8-node2" },
    { id: "nas", nodes: "bmx8-node1" },
  ]);
  assert.deepEqual(p.replication, ["105-0", "102-0"]);
});

test("Remove: guests moved, lost configs kept, rules, storage and jobs tidied, node out, folder gone, address dropped", async () => {
  const { rn, st } = lab();
  const p = await rn.plan(root, GONE);
  await assert.rejects(rn.start(root, p.token, "bmx8-node3", {}), /wasn't confirmed/);
  await assert.rejects(rn.start(root, p.token, GONE, { "101": "bmx8-node9" }), /can't go to bmx8-node9/);
  const p2 = await rn.plan(root, GONE);
  assert.equal(await rn.start(root, p2.token, GONE.toUpperCase(), { "101": "bmx8-node1" }), null);
  await settle(rn);
  const j = rn.job();
  assert.equal(j?.result, "removed", j?.error ?? "");
  assert.ok(st.files["/etc/pve/nodes/bmx8-node1/qemu-server/101.conf"], "web went where the person picked");
  assert.ok(st.files["/etc/pve/nodes/bmx8-node1/qemu-server/107.conf"]);
  assert.ok(st.files["/etc/pve/nodes/bmx8-node2/qemu-server/105.conf"], "mail went to its replica");
  assert.equal(st.folder, false);
  assert.equal(Object.keys(st.files).filter((k) => k.includes(GONE)).length, 0);
  assert.equal(st.member, false);
  assert.deepEqual(
    (st.kept as { lost: { id: number; config: string }[] }).lost.map((g) => [g.id, g.config.includes("local-zfs")]),
    [
      [104, true],
      [106, false],
    ],
  );
  assert.deepEqual(
    st.rules.map((r) => [r.rule, r.nodes ?? null]),
    [
      ["web-pref", "bmx8-node1"],
      ["apart", null],
    ],
  );
  assert.deepEqual(
    st.storage.map((s) => [s.storage, s.nodes ?? null]).filter(([, n]) => n !== null),
    [
      ["zfs-rep", "bmx8-node2"],
      ["nas", "bmx8-node1"],
    ],
  );
  assert.ok(!st.storage.some((s) => s.storage === "local-zfs"));
  assert.deepEqual(
    st.replication.map((r) => r.id),
    ["103-0"],
  );
  assert.ok(!st.urls.some((u) => u.hostname === "10.0.30.249"));
  assert.equal(st.saved, "https://10.0.30.244:8006,https://10.0.30.245:8006,https://10.0.30.246:8006");
  assert.deepEqual(st.forgotten, [GONE]);
  assert.ok(st.audits.some((a) => a.startsWith("node-remove root@pam") && a.includes("101>bmx8-node1") && a.includes('"lost":"104,106"')));
  assert.ok(st.audits.some((a) => a.startsWith("node-removed")));
  // The folder only went once the node was out.
  const folderAt = st.lines.findIndex((l) => l.startsWith("d=/etc/pve/nodes/") && l.includes("rm -rf"));
  assert.ok(folderAt > 0 && st.deletes.indexOf(`/cluster/config/nodes/${GONE}`) >= 0);
  assert.equal(st.record?.result, "removed");
});

test("the list lives in /etc/bossmox/env: dropped live, with the line to change", async () => {
  const { rn, st } = lab({ owns: false });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.equal(st.saved, null);
  assert.ok(rn.job()?.steps.some((s) => s.text.includes("PVE_URL=https://10.0.30.244:8006,https://10.0.30.245:8006,https://10.0.30.246:8006")));
});

test("something changed between the plan and Remove: refused, nothing done", async () => {
  const { rn, st } = lab();
  const p = await rn.plan(root, GONE);
  st.files[`/etc/pve/nodes/${GONE}/qemu-server/120.conf`] = "name: new\nscsi0: ISCSI_SHARE:vm-120-disk-0\n";
  await assert.rejects(rn.start(root, p.token, GONE, {}), /changed since you opened this/);
  assert.equal(st.member, true);
  assert.equal(st.deletes.length, 0);
  await assert.rejects(rn.start(root, p.token, GONE, {}), /expired/, "a plan is used once");
});

test("a step that fails stops it with the reason; Finish does the rest, skipping what's done", async () => {
  const { rn, st } = lab({ folderFails: 1 });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.equal(rn.job()?.result, "stopped");
  assert.match(rn.job()?.error ?? "", /folder.*Nothing after it was done/);
  assert.ok(
    st.urls.some((u) => u.hostname === "10.0.30.249"),
    "the step after it wasn't done",
  );
  await assert.rejects(rn.plan(root, "bmx8-node3"), /stopped part way\. Finish that first/);
  const moves = st.lines.filter((l) => l.includes(" mv ")).length;
  assert.equal(await rn.finish(root, GONE), null);
  await settle(rn);
  assert.equal(rn.job()?.result, "removed");
  assert.equal(st.lines.filter((l) => l.includes(" mv ")).length, moves, "moves weren't run again");
  assert.ok(!st.urls.some((u) => u.hostname === "10.0.30.249"));
  await assert.rejects(rn.finish(root, GONE), /no removal waiting/);
});

test("BossMox restarted part way: the record shows it stopped, and Finish takes it up", async () => {
  const first = lab({ folderFails: 99 });
  const p = await first.rn.plan(root, GONE);
  await first.rn.start(root, p.token, GONE, {});
  await settle(first.rn);
  // As if BossMox died while the folder step was going.
  const rec = first.st.record as RemoveRecord;
  rec.running = true;
  rec.result = null;
  (rec.steps.find((s) => s.key === "folder") as { state: string }).state = "doing";
  const again = lab({ record: rec });
  Object.assign(again.st.files, first.st.files);
  for (const k of Object.keys(CONFIGS)) delete again.st.files[`/etc/pve/nodes/${GONE}/${k}`];
  again.st.member = false;
  const rn = createRemoveNode({ ...again.deps, load: () => rec });
  assert.equal(rn.job()?.result, "stopped");
  assert.match(rn.job()?.error ?? "", /restarted part way/);
  assert.equal(rn.job()?.steps.find((s) => s.key === "folder")?.state, "todo");
  await rn.finish(root, GONE);
  await settle(rn);
  assert.equal(rn.job()?.result, "removed");
  assert.equal(again.st.lines.filter((l) => l.includes(" mv ")).length, 0, "nothing moved twice");
});

test("Health: an address in the list no node has and where nothing answers; names are never judged", async () => {
  const { rn, st } = lab();
  st.member = false;
  st.urls.push(new URL("https://pve5.lan:8006"));
  assert.deepEqual(await rn.strays(root), ["10.0.30.249"]);
  await assert.rejects(rn.drop(root, "10.0.30.249", "10.0.30.24"), /wasn't confirmed/);
  await assert.rejects(rn.drop(admin, "10.0.30.249", "10.0.30.249"), /root@pam/);
  await assert.rejects(rn.drop(root, "10.0.30.244", "10.0.30.244"), /without a node/);
  assert.deepEqual(await rn.drop(root, "10.0.30.249", "10.0.30.249"), { note: null });
  assert.ok(!st.urls.some((u) => u.hostname === "10.0.30.249"));
  const answering = lab({ answers: true });
  answering.st.member = false;
  assert.deepEqual(await answering.rn.strays(root), [], "something answers: not judged a leftover");
});

test("Finish never removes the folder of a node that's a member again", async () => {
  const first = lab({ folderFails: 99 });
  const p = await first.rn.plan(root, GONE);
  await first.rn.start(root, p.token, GONE, {});
  await settle(first.rn);
  const rec = first.st.record as RemoveRecord;
  // A node by that name joined again before anyone pressed Finish.
  const again = lab({ record: rec, online: true });
  const rn = createRemoveNode({ ...again.deps, load: () => rec });
  await rn.finish(root, GONE);
  await settle(rn);
  assert.equal(rn.job()?.result, "stopped");
  assert.equal(again.st.folder, true);
  assert.equal(again.st.lines.filter((l) => l.startsWith("d=")).length, 0, "no removal line was sent");
});

// Review 0.3.4 fixes: each test fails with its fix undone.

/** A removal stopped at its first guest: the guest's file is already on the target node, so mv refuses. */
async function stoppedAtFirstGuest() {
  const first = lab();
  first.st.files["/etc/pve/nodes/bmx8-node3/qemu-server/101.conf"] = "name: other\n";
  const p = await first.rn.plan(root, GONE);
  await first.rn.start(root, p.token, GONE, { "101": "bmx8-node3" });
  await settle(first.rn);
  assert.equal(first.rn.job()?.result, "stopped");
  return first.st.record as RemoveRecord;
}

test("Finish checks again that the node is gone, and is confirmed with its name (review 0.3.4 F H1)", async () => {
  const rec = await stoppedAtFirstGuest();
  const back = lab({ record: structuredClone(rec), online: true });
  await assert.rejects(back.rn.finish(root, "nope"), /wasn't confirmed/);
  await assert.rejects(back.rn.finish(root, GONE), /online again.*Discard/);
  const answering = lab({ record: structuredClone(rec), answers: true });
  await assert.rejects(answering.rn.finish(root, GONE), /answers at bmx8-node4's address/);
  assert.equal([...back.st.lines, ...answering.st.lines].length, 0, "nothing was run on any node");
  assert.equal(back.rn.job()?.result, "stopped");
});

test("a stopped removal of a node that came back can be set aside, only while it's still a member (review 0.3.4 F L7)", async () => {
  const rec = await stoppedAtFirstGuest();
  const back = lab({ record: structuredClone(rec), online: true });
  await assert.rejects(back.rn.discard(root, "x"), /wasn't confirmed/);
  assert.equal(await back.rn.discard(root, GONE), null);
  assert.equal(back.rn.job()?.result, "discarded");
  assert.ok(back.st.audits.some((a) => a.startsWith("node-remove-discard root@pam")));
  // Nothing is left blocking: a new plan can be made.
  await assert.rejects(back.rn.plan(root, GONE), /is online/);
  const out = await (async () => {
    const r = structuredClone(rec);
    for (const s of r.steps) if (s.key === "node") s.state = "ok";
    return lab({ record: r });
  })();
  await assert.rejects(out.rn.discard(root, GONE), /already out of the cluster/);
});

test("a second click can't start the removal twice (review 0.3.4 S M1)", async () => {
  const { rn, st } = lab();
  const p = await rn.plan(root, GONE);
  const [a, b] = await Promise.allSettled([rn.start(root, p.token, GONE, {}), rn.start(root, p.token, GONE, {})]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  await settle(rn);
  assert.equal(st.lines.filter((l) => l.includes(" mv ")).length, p.guests.filter((g) => g.fate !== "lost").length, "each guest moved once");
});

test("only ZFS counts as replicated, and a detached disk doesn't decide a guest's fate (review 0.3.4 G M7)", () => {
  const storages = [...STORAGE, { storage: "local-lvm", type: "lvmthin" }];
  const guests = [
    { id: 105, type: "qemu" as const, name: "mixed", config: "scsi0: zfs-rep:vm-105-disk-0\nscsi1: local-lvm:vm-105-disk-1\n" },
    { id: 108, type: "qemu" as const, name: "shared", config: "scsi0: ISCSI_SHARE:vm-108-disk-0\nunused0: local-lvm:vm-108-disk-9\n" },
  ];
  const fates = guestFates(GONE, guests, storages, [{ id: "105-0", guest: 105, target: "bmx8-node2", last_sync: 1 }], ["bmx8-node1", "bmx8-node2"], 0);
  assert.equal(fates[0]?.fate, "lost", "local-lvm isn't replicated: its disk went with the node");
  assert.equal(fates[1]?.fate, "move");
});

test("a tie-breaker or replication list that can't be read refuses, instead of meaning none (review 0.3.4 G M1)", async () => {
  await assert.rejects(lab({ qdeviceFails: true }).rn.plan(root, GONE), /qdevice unreadable/);
  await assert.rejects(lab({ replFails: true }).rn.plan(root, GONE), /replication unreadable/);
});

test("Finish tidies an HA rule from the list as it is now, keeping a node added since (review 0.3.4 G M6)", async () => {
  const rec = await stoppedAtFirstGuest();
  const again = lab({ record: structuredClone(rec) });
  (again.st.rules[0] as { nodes: string }).nodes = "bmx8-node4:2,bmx8-node1,bmx8-node3";
  await again.rn.finish(root, GONE);
  await settle(again.rn);
  assert.equal(again.rn.job()?.result, "removed", again.rn.job()?.error ?? "");
  assert.equal(again.st.rules.find((r) => r.rule === "web-pref")?.nodes, "bmx8-node1,bmx8-node3");
});

test("names and ids from the record file are checked again before they reach a shell line (review 0.3.4 F L6)", async () => {
  const rec = await stoppedAtFirstGuest();
  const bad = structuredClone(rec);
  bad.node = "bmx8-node4;touch /x";
  const again = lab({ record: bad });
  delete again.st.files["/etc/pve/nodes/bmx8-node3/qemu-server/101.conf"];
  await again.rn.finish(root, "bmx8-node4;touch /x");
  await settle(again.rn);
  assert.equal(again.rn.job()?.result, "stopped");
  assert.match(again.rn.job()?.error ?? "", /isn't valid/);
  assert.ok(!again.st.lines.some((l) => l.includes("touch")), "the line was never sent");
});

test("Health judges no address while a member is off, and keeps the only address (review 0.3.4 S L4, G L3)", async () => {
  const { rn, st } = lab();
  st.urls.push(new URL("https://10.0.30.250:8006"));
  assert.deepEqual(await rn.strays(root), [], "bmx8-node4 is off and may use 10.0.30.250");
  const one = lab();
  one.st.member = false;
  one.st.urls = [new URL("https://10.0.30.249:8006")];
  await assert.rejects(one.rn.drop(root, "10.0.30.249", "10.0.30.249"), /only address/);
});

test("signing out stops the removal at its next step (review 0.3.4 G M3)", async () => {
  const { rn } = lab();
  const p = await rn.plan(root, GONE);
  const me = { ...root } as Session;
  await rn.start(me, p.token, GONE, {});
  assert.equal(rn.session(), me);
  (me as { ended?: boolean }).ended = true;
  await settle(rn);
  assert.equal(rn.job()?.result, "stopped");
  assert.match(rn.job()?.error ?? "", /signed out before/);
});

// Review 0.3.4 round 2: each test fails with its fix undone.

test("an emptied node can be planned and removed: no guests left is an answer (review 0.3.4 round 2)", async () => {
  assert.equal(between("x\r\n__BMX_CONF__\r\n__BMX_END__\r\n", "__BMX_CONF__", "__BMX_END__"), "");
  const l = lab();
  l.st.files = {};
  const p = await l.rn.plan(root, GONE);
  assert.equal(p.guests.length, 0);
});

test("the node step checks again it's still off: a node that came back stays a member (review 0.3.4 round 2)", async () => {
  const o: Opts = {};
  const l = lab(o);
  l.st.files = {};
  const p = await l.rn.plan(root, GONE);
  await l.rn.start(root, p.token, GONE, {});
  o.online = true;
  await settle(l.rn);
  assert.equal(l.rn.job()?.result, "stopped");
  assert.match(l.rn.job()?.error ?? "", /online again, so it stays a member/);
  assert.equal(l.st.member, true);
});

test("Discard asks Proxmox whether it's still a member, not the step's mark (review 0.3.4 round 2)", async () => {
  const rec = await stoppedAtFirstGuest();
  const gone = lab({ record: structuredClone(rec) });
  gone.st.member = false;
  await assert.rejects(gone.rn.discard(root, GONE), /already out of the cluster/);
  assert.equal(gone.rn.job()?.result, "stopped");
});

test("HA turned off for the whole cluster: the plan says to turn it back on, not to wait (review 0.3.4 round 2)", async () => {
  await assert.rejects(lab({ haStuck: true, haDisarmed: true }).rn.plan(root, GONE), /HA is turned off for the whole cluster.*Turn HA back on first/);
});

test("Discard claims while it reads: a Finish can't start meanwhile (review 0.3.4 round 3)", async () => {
  const rec = await stoppedAtFirstGuest();
  // The node is gone, so only the claim stops Finish here.
  const gone = lab({ record: structuredClone(rec) });
  const d = gone.rn.discard(root, GONE);
  await assert.rejects(gone.rn.finish(root, GONE), /starting to remove a node/);
  await d;
  assert.equal(gone.rn.job()?.result, "discarded");
});

test("Finish with HA turned off says to turn it back on (review 0.3.4 round 3)", async () => {
  const rec = await stoppedAtFirstGuest();
  const off = lab({ record: structuredClone(rec), haStuck: true, haDisarmed: true });
  await assert.rejects(off.rn.finish(root, GONE), /HA is turned off for the whole cluster.*Turn HA back on first/);
});

test("a guest HA froze on the gone node: moved, stopped, and given back to HA with its settings and rules (lab 2026-12-09)", async () => {
  const { st, rn } = lab({ frozen: true });
  const p = await rn.plan(root, GONE);
  assert.deepEqual(p.guests.find((g) => g.id === 101)?.ha, {
    ha: { state: "stopped", max_restart: "2", comment: "web tier" },
    rules: [
      { rule: "apart", type: "resource-affinity", resources: "vm:101,vm:102" },
      { rule: "web-only", type: "node-affinity", resources: "vm:101", nodes: "bmx8-node1,bmx8-node2" },
    ],
  });
  await rn.start(root, p.token, GONE, { 101: "bmx8-node1" });
  await settle(rn);
  assert.equal(rn.job()?.result, "removed", rn.job()?.error ?? "");
  assert.ok(rn.job()?.steps.some((x) => x.text === "Take web (101) out of HA and move it to bmx8-node1, stopped"));
  assert.ok(rn.job()?.steps.some((x) => x.text === "Put web back in HA as it was"));
  assert.deepEqual(
    st.ha.find((x) => x.sid === "vm:101"),
    { sid: "vm:101", state: "stopped", max_restart: "2", comment: "web tier" },
  );
  assert.deepEqual(st.svc["vm:101"], { node: "bmx8-node1", state: "stopped" }, "HA has it on the node it moved to, not frozen on the gone one");
  assert.deepEqual(
    st.rules
      .find((r) => r.rule === "apart")
      ?.resources?.split(",")
      .sort(),
    ["vm:101", "vm:102"],
  );
  assert.equal(st.rules.find((r) => r.rule === "web-only")?.resources, "vm:101");
  // files had its disk on the gone node: its settings are kept with its HA entry, and it's out of HA (review 0.3.4 h L7).
  assert.ok(!st.ha.some((x) => x.sid === "vm:104"));
  assert.equal(st.svc["vm:104"], undefined);
  assert.deepEqual((st.kept as { lost: { id: number; ha?: unknown }[] }).lost.find((g) => g.id === 104)?.ha, { ha: { state: "started" }, rules: [] });
});

test("a frozen guest HA would start goes back in HA stopped: the gone node was never fenced (review 0.3.4 h H1, L1)", async () => {
  const { st, rn } = lab({ frozen: true });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.equal(rn.job()?.result, "removed", rn.job()?.error ?? "");
  assert.deepEqual(
    st.ha.find((x) => x.sid === "vm:107"),
    { sid: "vm:107", state: "stopped" },
  );
  assert.equal(st.svc["vm:107"]?.state, "stopped");
  assert.ok(rn.job()?.steps.some((x) => x.text === `Put backup back in HA, stopped: set it to started once ${GONE} is powered off`));
});

test("HA that won't let go of a frozen guest stops the removal before its settings move; Finish carries on once it has", async () => {
  const o = { frozen: true, haHolds: true };
  const { st, rn, deps } = lab(o);
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.equal(rn.job()?.result, "stopped");
  assert.match(rn.job()?.error ?? "", /web \(101\).*HA hasn't let go of it yet\. Nothing after it was done/);
  assert.ok(`/etc/pve/nodes/${GONE}/qemu-server/101.conf` in st.files, "its settings stay until HA lets go");
  // Start them again waits for it (review 0.3.4 h L6).
  assert.match(rn.holdsHa() ?? "", /stopped part way, with guests HA had frozen there/);
  // HA lets go now: Finish sees web "deleting" on the node, and that's part of the removal (review 0.3.4 h L8).
  assert.equal(st.svc["vm:101"]?.state, "deleting");
  o.haHolds = false;
  const again = createRemoveNode({ ...deps, load: () => st.record });
  await again.finish(root, GONE);
  for (let i = 0; i < 1000 && again.job()?.running; i++) await new Promise((r) => setImmediate(r));
  assert.equal(again.job()?.result, "removed", again.job()?.error ?? "");
  assert.equal(st.svc["vm:101"]?.node, "bmx8-node3");
  assert.equal(again.holdsHa(), null);
});

test("Discard after a guest was taken out of HA puts it back, with its rules (review 0.3.4 h M1)", async () => {
  const { st, rn } = lab({ frozen: true, haHolds: true });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.ok(!st.ha.some((x) => x.sid === "vm:101"), "taken out of HA");
  assert.equal(
    st.rules.find((r) => r.rule === "web-only"),
    undefined,
    "its rule went with it",
  );
  await rn.discard(root, GONE);
  assert.equal(rn.job()?.result, "discarded");
  assert.deepEqual(
    st.ha.find((x) => x.sid === "vm:101"),
    { sid: "vm:101", state: "stopped", max_restart: "2", comment: "web tier" },
  );
  assert.equal(st.rules.find((r) => r.rule === "web-only")?.resources, "vm:101");
  assert.ok(
    st.rules
      .find((r) => r.rule === "apart")
      ?.resources?.split(",")
      .includes("vm:101"),
  );
});

test("the node back on during the run: a lost guest isn't taken out of HA (review 0.3.4 h M2)", async () => {
  const { st, rn } = lab({ frozen: true, backAfterPutBack: true });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.equal(rn.job()?.result, "stopped");
  assert.ok(
    st.ha.some((x) => x.sid === "vm:104"),
    "files stays in HA",
  );
  assert.equal(st.svc["vm:104"]?.state, "freeze");
});

test("HA has a frozen guest on the node whose settings aren't there: refused, not left behind (review 0.3.4 h M3)", async () => {
  await assert.rejects(lab({ frozen: true, orphan: true }).rn.plan(root, GONE), /HA has vm:199 on bmx8-node4, but its settings aren't in bmx8-node4's folder/);
});

test("a frozen guest with HA turned off: the plan says to turn HA back on, then remove", async () => {
  await assert.rejects(
    lab({ frozen: true, haDisarmed: true }).rn.plan(root, GONE),
    /HA is turned off for the whole cluster, or still turning back on, so vm:101, vm:104, vm:107 can't be taken off bmx8-node4\. Turn HA back on first \(Health check\), or wait a minute if it's turning on, then remove bmx8-node4\./,
  );
});

test("putting a guest back in HA is its own step: when HA moves it after, Finish doesn't move it again (review 0.3.4 h H2)", async () => {
  const o = { frozen: true, ruleFailsOnce: true };
  const { st, rn, deps } = lab(o);
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, { 101: "bmx8-node1" });
  await settle(rn);
  assert.equal(rn.job()?.result, "stopped");
  assert.equal(rn.job()?.steps.find((x) => x.key === "guest:101")?.state, "ok");
  assert.equal(rn.job()?.steps.find((x) => x.key === "ha-back:101")?.state, "failed");
  // HA moves web by its rule meanwhile.
  st.files["/etc/pve/nodes/bmx8-node2/qemu-server/101.conf"] = st.files["/etc/pve/nodes/bmx8-node1/qemu-server/101.conf"] as string;
  delete st.files["/etc/pve/nodes/bmx8-node1/qemu-server/101.conf"];
  const moves = st.lines.filter((l) => l.includes("101.conf")).length;
  const again = createRemoveNode({ ...deps, load: () => st.record });
  await again.finish(root, GONE);
  for (let i = 0; i < 1000 && again.job()?.running; i++) await new Promise((r) => setImmediate(r));
  assert.equal(again.job()?.result, "removed", again.job()?.error ?? "");
  assert.equal(st.lines.filter((l) => l.includes("101.conf")).length, moves, "web's settings aren't moved again");
  assert.equal(st.rules.find((r) => r.rule === "web-only")?.resources, "vm:101");
});

test("a lost guest is taken out of HA even when HA's status doesn't show it for a moment (review 0.3.4 h H3)", async () => {
  const o = { frozen: true };
  const { st, rn } = lab(o);
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  // Hidden once the removal has started: Start reads the plan again.
  (o as { hide104?: boolean }).hide104 = true;
  await settle(rn);
  assert.equal(rn.job()?.result, "removed", rn.job()?.error ?? "");
  assert.ok(!st.ha.some((x) => x.sid === "vm:104"), "files is out of HA");
});

test("two frozen guests sharing a resource-affinity rule: each goes back in it", async () => {
  const { st, rn } = lab({ frozen: true, pair: true });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.equal(rn.job()?.result, "removed", rn.job()?.error ?? "");
  assert.deepEqual(
    st.rules
      .find((r) => r.rule === "pair")
      ?.resources?.split(",")
      .sort(),
    ["vm:101", "vm:107"],
  );
  assert.equal((st.rules.find((r) => r.rule === "pair") as { affinity?: string })?.affinity, "negative");
});

test("HA still turning back on: refused, and HA's wait reads again between tries (review 0.3.4 h M4)", async () => {
  await assert.rejects(lab({ frozen: true, arming: true }).rn.plan(root, GONE), /or still turning back on/);
  const o = { frozen: true, haHolds: true };
  const { st, rn } = lab(o);
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  assert.ok(st.sleeps >= 20, `it waited between reads (${st.sleeps})`);
});

test("Discard with the node still gone puts a guest HA would start back stopped; with it back on, as it was (review 0.3.4 i H1)", async () => {
  for (const back of [false, true]) {
    const o = { frozen: true, haHolds: "vm:107" } as Parameters<typeof lab>[0] & {};
    const { st, rn } = lab(o);
    const p = await rn.plan(root, GONE);
    await rn.start(root, p.token, GONE, {});
    await settle(rn);
    assert.match(rn.job()?.error ?? "", /backup \(107\).*HA hasn't let go/);
    assert.ok(!st.ha.some((x) => x.sid === "vm:107"), "taken out of HA");
    if (back) o.online = true;
    await rn.discard(root, GONE);
    assert.deepEqual(
      st.ha.find((x) => x.sid === "vm:107"),
      back ? { sid: "vm:107" } : { sid: "vm:107", state: "stopped" },
      back ? "node back: as it was" : "node still gone: stopped",
    );
  }
});

test("a frozen guest HA has brought back to another node by itself keeps its HA entry, and isn't moved (review 0.3.4 i M1)", async () => {
  const { st, rn } = lab({ frozen: true });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  // The node came and went; HA fenced it and brought backup to node2.
  st.files["/etc/pve/nodes/bmx8-node2/qemu-server/107.conf"] = st.files[`/etc/pve/nodes/${GONE}/qemu-server/107.conf`] as string;
  delete st.files[`/etc/pve/nodes/${GONE}/qemu-server/107.conf`];
  st.svc["vm:107"] = { node: "bmx8-node2", state: "started" };
  await settle(rn);
  assert.equal(rn.job()?.result, "removed", rn.job()?.error ?? "");
  assert.ok(!st.deletes.includes("/cluster/ha/resources/vm%3A107"), "its entry wasn't deleted");
  assert.equal(st.svc["vm:107"]?.state, "started");
});

test("signing out while HA lets go stops the step (review 0.3.4 h M4)", async () => {
  const { st, rn, deps } = lab({ frozen: true, haHolds: true });
  const p = await rn.plan(root, GONE);
  const me = { ...root } as Session;
  deps.sleep = async () => {
    st.sleeps += 1;
    if (st.sleeps === 3) (me as { ended?: boolean }).ended = true;
  };
  await rn.start(me, p.token, GONE, {});
  await settle(rn);
  assert.match(rn.job()?.error ?? "", /signed out while HA let go of it/);
  assert.ok(st.sleeps < 10);
});

test("Discard skips a frozen guest deleted outside BossMox instead of jamming (review 0.3.4 i, Gemini M2)", async () => {
  const { st, rn } = lab({ frozen: true, haHolds: "vm:107" });
  const p = await rn.plan(root, GONE);
  await rn.start(root, p.token, GONE, {});
  await settle(rn);
  delete st.files[`/etc/pve/nodes/${GONE}/qemu-server/107.conf`];
  await rn.discard(root, GONE);
  assert.equal(rn.job()?.result, "discarded");
  assert.ok(!st.ha.some((x) => x.sid === "vm:107"));
});

// 0.3.5 review: a wait saved mid-step outlived a BossMox restart, and Finish drew hours "so far".
test("a wait saved on a step is dropped when BossMox loads a removal it stopped part way", async () => {
  const rec = await stoppedAtFirstGuest();
  rec.running = true;
  const step = rec.steps.find((s) => s.state !== "ok");
  assert.ok(step);
  step.state = "doing";
  step.wait = { what: "step", since: 1, expectMs: 15_000, limitMs: 90_000 };
  const again = lab({ record: rec });
  assert.ok(
    (again.st.record as RemoveRecord).steps.every((s) => s.wait === undefined),
    "no wait left on any step",
  );
});
