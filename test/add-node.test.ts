import assert from "node:assert/strict";
import { test } from "node:test";
import { createAddNode, type AddNodeDeps } from "../src/add-node.js";
import type { Session } from "../src/auth.js";
import { clusterLinks, JoinError, proposeLinks, type JoinInfo } from "../src/join-checks.js";
import { PveReply, type Pinned } from "../src/pinned.js";
import { PveError, type PveClient } from "../src/pve.js";

const root = { username: "root@pam", ticket: "T", csrf: "C" } as Session;
const admin = { username: "bmxadmin@pve", ticket: "A", csrf: "C" } as Session;
const FP = (n: number) => Array.from({ length: 32 }, () => n.toString(16).padStart(2, "0").toUpperCase()).join(":");
/** Planted as both passwords: it must never come back in a reply, an error, the job view or the audit. */
const MARKER = "MARKER-pw-7f3a";
const CLUSTER_PW = `${MARKER}-cluster`;
const NODE_PW = `${MARKER}-node`;

/** `GET /cluster/config/join` as bmx8lab answered it on 2026-12-08, after its backup link went back in. */
const JOIN_INFO: JoinInfo = {
  preferred_node: "bmx8-node1",
  nodelist: [
    { name: "bmx8-node2", nodeid: "2", pve_addr: "10.0.30.245", pve_fp: FP(2), ring0_addr: "10.0.30.245", ring1_addr: "10.0.31.245" },
    { name: "bmx8-node1", nodeid: "1", pve_addr: "10.0.30.244", pve_fp: FP(1), ring0_addr: "10.0.30.244", ring1_addr: "10.0.31.244" },
    { name: "bmx8-node3", nodeid: "3", pve_addr: "10.0.30.246", pve_fp: FP(3), ring0_addr: "10.0.30.246", ring1_addr: "10.0.31.246" },
  ],
  totem: { interface: { "0": { linknumber: "0" }, "1": { linknumber: "1" } } },
};

interface Opts {
  qdevice?: boolean;
  newVersion?: string;
  newGuests?: number;
  newInCluster?: boolean;
  newName?: string;
  newCidrs?: string[];
  joinRefused?: string;
  owns?: boolean;
  tlsName?: string;
  /** Checks of the new certificate that fail before it verifies (the lab took under a minute). */
  certAfter?: number;
  busy?: string;
  neverOnline?: boolean;
  /** The cluster's root@pam uses a one-time code. */
  needsCode?: boolean;
  /** The tie-breaker read fails. */
  qdeviceFails?: boolean;
}

function lab(o: Opts = {}) {
  let clock = 0;
  const st = {
    joined: false,
    joinForm: null as Record<string, string> | null,
    newCallsAfterJoin: 0,
    newSignIns: 0,
    audits: [] as string[],
    saved: null as string | null,
    urls: [new URL("https://10.0.30.244:8006"), new URL("https://10.0.30.245:8006"), new URL("https://10.0.30.246:8006")],
    verifyTries: 0,
    clusterLogins: [] as string[],
  };
  const name = o.newName ?? "bmx8-node4";
  const clusterNodes = () => [
    { type: "cluster", name: "bmx8lab", quorate: 1 },
    ...[1, 2, 3].map((n) => ({ type: "node", name: `bmx8-node${n}`, ip: `10.0.30.${243 + n}`, online: 1 })),
    ...(st.joined ? [{ type: "node", name, ip: "10.0.30.249", online: o.neverOnline ? 0 : 1 }] : []),
  ];
  const pve = {
    get: async (path: string, ticket?: string) => {
      assert.equal(ticket, "T", "cluster reads use the signed-in session");
      if (path === "/cluster/status") return clusterNodes();
      if (path === "/cluster/config/qdevice" && o.qdeviceFails) throw new PveError(500, "qdevice unreadable");
      if (path === "/cluster/config/qdevice") return o.qdevice ? { State: "Connected", Model: "Net" } : {};
      if (path === "/cluster/config/join") return JOIN_INFO;
      if (path === "/version") return { version: "9.3.1" };
      if (path === "/storage") return [{ storage: "local" }, { storage: "local-lvm" }, { storage: "tank", nodes: "bmx8-node1,bmx8-node2" }];
      if (path.endsWith("/certificates/info")) return [{ filename: "pve-root-ca.pem", pem: "CA" }];
      throw new Error(`unexpected ${path}`);
    },
    login: async (user: string, password: string) => {
      st.clusterLogins.push(user);
      if (password !== CLUSTER_PW) throw new PveError(401, "Proxmox answered 401 for /access/ticket");
      return { username: user, ticket: "R", csrf: "", needsCode: !!o.needsCode };
    },
  } as unknown as PveClient;
  const call = async <T>(to: Pinned, method: string, path: string, opts: { ticket?: string; form?: Record<string, string> } = {}): Promise<T> => {
    assert.equal(to.host, "10.0.30.249");
    if (to.fingerprint !== FP(9)) throw new PveReply(500, "wrong fingerprint");
    if (st.joined) {
      st.newCallsAfterJoin++;
      throw new PveReply(401, "authentication failure");
    }
    if (path === "/access/ticket") {
      st.newSignIns++;
      if (opts.form?.password !== NODE_PW) throw new PveReply(401, "authentication failure");
      return { ticket: "N", CSRFPreventionToken: "NC", username: "root@pam" } as T;
    }
    assert.equal(opts.ticket, "N", "the new node is read with its own ticket");
    if (path === "/nodes") return [{ node: name }] as T;
    if (path === "/cluster/status") return (o.newInCluster ? [{ type: "cluster", name: "other" }] : []) as T;
    if (path.endsWith("/qemu")) return Array.from({ length: o.newGuests ?? 0 }) as T;
    if (path.endsWith("/lxc")) return [] as T;
    if (path === "/version") return { version: o.newVersion ?? "9.3.1" } as T;
    if (path.endsWith("/network")) return (o.newCidrs ?? ["10.0.30.249/24", "10.0.31.249/24"]).map((cidr) => ({ cidr })) as T;
    if (path === "/cluster/config/join" && method === "POST") {
      if (o.joinRefused) throw new PveReply(500, o.joinRefused);
      st.joinForm = { ...(opts.form ?? {}) };
      st.joined = true;
      return "UPID:bmx8-node4:000005C1:00004B16:6B184341:clusterjoin::root@pam:" as T;
    }
    throw new Error(`unexpected new-node ${method} ${path}`);
  };
  const deps: AddNodeDeps = {
    pve,
    probe: async () => ({ fingerprint: FP(9), subject: "bmx8-node4.bench.test" }),
    call,
    verifies: async (host) => {
      assert.equal(host, "10.0.30.249");
      st.verifyTries++;
      return st.verifyTries > (o.certAfter ?? 0);
    },
    busy: () => o.busy ?? null,
    nodeList: () => ({ urls: st.urls, ...(o.tlsName ? { tlsName: o.tlsName } : {}) }),
    addToList: (url) => st.urls.push(url),
    ownsList: () => o.owns ?? true,
    saveList: (urls) => {
      st.saved = urls;
    },
    audit: (event, who, detail) => st.audits.push(`${event} ${who} ${JSON.stringify(detail)}`),
    wait: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  };
  return { st, add: createAddNode(deps), tick: (ms: number) => (clock += ms) };
}

/** Waits for the background follow to finish (its waits are instant here). */
async function settled(add: ReturnType<typeof createAddNode>) {
  for (let i = 0; i < 1000 && add.job()?.running; i++) await new Promise((r) => setImmediate(r));
  return add.job();
}

async function steps(l: ReturnType<typeof lab>) {
  const seen = await l.add.look(root, "10.0.30.249");
  const checked = await l.add.check(root, seen.address, seen.fingerprint, NODE_PW);
  return { seen, checked };
}

test("adds a node: links from the cluster's join information, followed from the cluster, verified, listed and saved", async () => {
  const l = lab({ certAfter: 3 });
  const { seen, checked } = await steps(l);
  assert.deepEqual(seen, { address: "10.0.30.249:8006", fingerprint: FP(9), name: "bmx8-node4.bench.test" });
  assert.equal(checked.node, "bmx8-node4");
  assert.deepEqual(checked.links, [
    { link: 0, network: "10.0.30.0/24", address: "10.0.30.249" },
    { link: 1, network: "10.0.31.0/24", address: "10.0.31.249" },
  ]);
  assert.deepEqual(checked.unseen, ["tank"]);
  assert.equal(await l.add.join(root, checked.token, CLUSTER_PW, "BMX8-NODE4"), null);
  const job = await settled(l.add);
  assert.equal(job?.result, "listed", JSON.stringify(job));
  // Joined through Proxmox's preferred node, by its fingerprint, with both links.
  assert.deepEqual({ ...l.st.joinForm, password: "" }, { hostname: "10.0.30.244", fingerprint: FP(1), password: "", link0: "10.0.30.249", link1: "10.0.31.249" });
  // The new node's sign-in dies on joining: nothing was asked of it afterwards.
  assert.equal(l.st.newCallsAfterJoin, 0);
  assert.equal(l.st.verifyTries, 4, "the certificate check waits for the cluster-signed one");
  assert.equal(l.st.urls.at(-1)?.href, "https://10.0.30.249:8006/");
  assert.equal(l.st.saved, "https://10.0.30.244:8006,https://10.0.30.245:8006,https://10.0.30.246:8006,https://10.0.30.249:8006");
  assert.deepEqual(
    l.st.audits.map((a) => a.split(" ")[0]),
    ["node-join", "node-joined", "node-list-add"],
  );
});

test("the passwords never come back: replies, errors, the job view and the audit", async () => {
  const seenText: string[] = [];
  const keep = (v: unknown) => seenText.push(JSON.stringify(v) ?? "");
  const catchText = async (p: Promise<unknown>) => {
    try {
      keep(await p);
    } catch (err) {
      keep((err as Error).message);
    }
  };
  // Wrong node password, wrong cluster password, a join Proxmox refuses, and a good run.
  for (const o of [{}, { joinRefused: "unable to join, corosync not quorate" }]) {
    const l = lab(o);
    const seen = await l.add.look(root, "10.0.30.249");
    await catchText(l.add.check(root, seen.address, seen.fingerprint, `${MARKER}-wrong`));
    const checked = await l.add.check(root, seen.address, seen.fingerprint, NODE_PW);
    keep(checked);
    await catchText(l.add.join(root, checked.token, `${MARKER}-not-cluster`, "bmx8-node4"));
    await catchText(l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4"));
    keep(await settled(l.add));
    keep(l.st.audits);
  }
  const all = seenText.join("\n");
  assert.ok(all.includes("couldn't join: unable to join"), "the refusal itself is shown");
  assert.ok(!all.includes(MARKER), `a password came back: ${all.slice(all.indexOf(MARKER) - 80, all.indexOf(MARKER) + 40)}`);
});

test("refusals, before anything reaches the new node", async () => {
  const look = (o: Opts, who = root, address = "10.0.30.249") => lab(o).add.look(who, address);
  await assert.rejects(look({}, admin), /root@pam/);
  await assert.rejects(look({ busy: "A run is going." }), /A run is going\. Wait/);
  await assert.rejects(look({}, root, "127.0.0.1"), /this machine/);
  await assert.rejects(look({}, root, "localhost:8006"), /this machine/);
  await assert.rejects(look({}, root, "10.0.30.245"), /already a node/);
  await assert.rejects(look({}, root, "not an address!"), /doesn't look like an address/);
});

test("refusals after signing in to the new node: tie-breaker, version, guests, a cluster, its name, a missing link address", async () => {
  const check = async (o: Opts) => {
    const l = lab(o);
    const seen = await l.add.look(root, "10.0.30.249");
    return l.add.check(root, seen.address, seen.fingerprint, NODE_PW);
  };
  await assert.rejects(check({ qdevice: true }), /tie-breaker.*half set up/);
  await assert.rejects(check({ newVersion: "8.4.1" }), /runs Proxmox VE 8\.4\.1.*Proxmox VE 9/);
  await assert.rejects(check({ newGuests: 2 }), /has 2 guests/);
  await assert.rejects(check({ newInCluster: true }), /already in the cluster other/);
  await assert.rejects(check({ newName: "bmx8-node2" }), /already in this cluster/);
  await assert.rejects(check({ newCidrs: ["10.0.30.249/24"] }), /heartbeat link 1/);
  const l = lab();
  const seen = await l.add.look(root, "10.0.30.249");
  await assert.rejects(l.add.check(root, seen.address, seen.fingerprint, "wrong"), /isn't the new node's root password/);
  await assert.rejects(l.add.check(root, seen.address, FP(8), NODE_PW), /refused|couldn't be reached|isn't valid|fingerprint/);
});

test("step 2 refuses a wrong confirm, a wrong cluster password, an expired check and another person's check", async () => {
  const l = lab();
  const { checked } = await steps(l);
  await assert.rejects(l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node3"), /wasn't confirmed/);
  await assert.rejects(l.add.join(root, checked.token, "nope", "bmx8-node4"), /isn't the cluster's root password/);
  assert.equal(l.st.joined, false);
  await assert.rejects(l.add.join(root, "other-token", CLUSTER_PW, "bmx8-node4"), /expired/);
  // The bad token threw the check away: the real one is gone too.
  await assert.rejects(l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4"), /expired/);
  const late = lab();
  const second = await steps(late);
  late.tick(11 * 60 * 1000);
  await assert.rejects(late.add.join(root, second.checked.token, CLUSTER_PW, "bmx8-node4"), /expired/);
  assert.equal(late.st.joined, false);
});

test("a cluster change between the steps stops the join", async () => {
  const o: Opts = {};
  const l = lab(o);
  const { checked } = await steps(l);
  o.qdevice = true;
  await assert.rejects(l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4"), /tie-breaker/);
  assert.equal(l.st.joined, false);
});

test("while a join is going, another can't start, and the busy reason names it", async () => {
  const l = lab({ certAfter: 1000 });
  const { checked } = await steps(l);
  await l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4");
  assert.match(l.add.running() ?? "", /adding bmx8-node4/);
  await assert.rejects(l.add.look(root, "10.0.30.250"), /adding bmx8-node4/);
  await settled(l.add);
  assert.equal(l.add.running(), null);
});

test("a list BossMox doesn't own: in the live list, and the line to change in /etc/bossmox/env", async () => {
  const l = lab({ owns: false });
  const { checked } = await steps(l);
  await l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4");
  const job = await settled(l.add);
  assert.equal(job?.result, "listed");
  assert.equal(l.st.saved, null);
  assert.match(job?.steps.at(-1)?.text ?? "", /PVE_URL line in \/etc\/bossmox\/env to: PVE_URL=https:\/\/10\.0\.30\.244:8006,.*https:\/\/10\.0\.30\.249:8006/);
});

test("PVE_TLS_NAME: joined, not listed, and says what to fix", async () => {
  const l = lab({ tlsName: "bmx8-node1" });
  const { checked } = await steps(l);
  await l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4");
  const job = await settled(l.add);
  assert.equal(job?.result, "joined");
  assert.match(job?.error ?? "", /PVE_TLS_NAME/);
  assert.equal(l.st.urls.length, 3);
});

test("a certificate that never verifies: joined, not listed, with the fix", async () => {
  const l = lab({ certAfter: 10_000 });
  const { checked } = await steps(l);
  await l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4");
  const job = await settled(l.add);
  assert.equal(job?.result, "joined");
  assert.match(job?.error ?? "", /pvecm updatecerts --force/);
  assert.equal(l.st.urls.length, 3);
});

test("a node that never comes online: failed, and nothing added", async () => {
  const l = lab({ neverOnline: true });
  const { checked } = await steps(l);
  await l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4");
  const job = await settled(l.add);
  assert.equal(job?.result, "failed");
  assert.match(job?.error ?? "", /hasn't come online/);
  assert.equal(l.st.urls.length, 3);
});

test("Health: a cluster node missing from the list is found, and added after confirming its name", async () => {
  const l = lab();
  l.st.urls.pop();
  assert.deepEqual(await l.add.unlisted(root), [{ name: "bmx8-node3", address: "10.0.30.246" }]);
  await assert.rejects(l.add.list(admin, "bmx8-node3", "bmx8-node3"), /root@pam/);
  await assert.rejects(l.add.list(root, "bmx8-node3", "node3"), /wasn't confirmed/);
  await assert.rejects(l.add.list(root, "bmx8-node1", "bmx8-node1"), /isn't a cluster node missing/);
});

test("join checks: links by number, and a cluster with one link proposes only link0", () => {
  assert.deepEqual(clusterLinks(JOIN_INFO), [0, 1]);
  const one: JoinInfo = { ...JOIN_INFO, totem: { interface: { "0": { linknumber: "0" } } } };
  assert.deepEqual(proposeLinks(one, ["10.0.30.249/24", "10.0.31.249/24"]), [{ link: 0, network: "10.0.30.0/24", address: "10.0.30.249" }]);
  assert.throws(() => proposeLinks(JOIN_INFO, ["192.168.1.5/24"]), JoinError);
});

// Review 0.3.4 fixes: each test fails with its fix undone.

test("a second click can't send the join twice (review 0.3.4 S M1)", async () => {
  const l = lab({ certAfter: 1000 });
  const { checked } = await steps(l);
  const [a, b] = await Promise.allSettled([l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4"), l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4")]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.equal(l.st.clusterLogins.length, 1, "the cluster's password was checked once");
  await settled(l.add);
});

test("root with a one-time code is refused before the join; refused passwords and failed joins are audited (review 0.3.4 G L2, S L7)", async () => {
  const l = lab();
  const { checked } = await steps(l);
  await assert.rejects(l.add.join(root, checked.token, "nope", "bmx8-node4"), /isn't the cluster's root password/);
  assert.ok(
    l.st.audits.some((a) => a.startsWith("node-join-refused")),
    "the refused password is audited, without it",
  );
  assert.ok(!l.st.audits.some((a) => a.includes("nope")));
  const code = lab({ needsCode: true });
  const second = await steps(code);
  await assert.rejects(code.add.join(root, second.checked.token, CLUSTER_PW, "bmx8-node4"), /one-time code/);
  assert.equal(code.st.joined, false);
  const refused = lab({ joinRefused: "corosync says no" });
  const third = await steps(refused);
  await assert.rejects(refused.add.join(root, third.checked.token, CLUSTER_PW, "bmx8-node4"), /couldn't join/);
  assert.ok(refused.st.audits.some((a) => a.startsWith("node-join-failed")));
});

test("a tie-breaker read that fails refuses, never counts as none (review 0.3.4 round 2)", async () => {
  const o: Opts = {};
  const l = lab(o);
  const { checked } = await steps(l);
  o.qdeviceFails = true;
  await assert.rejects(l.add.join(root, checked.token, CLUSTER_PW, "bmx8-node4"), /qdevice unreadable/);
  assert.equal(l.st.joined, false);
});

// 0.3.5 review: add-a-node.md says the tie-breaker refusal comes "before any password goes anywhere"; the new node's
// root password was sent first.
test("a cluster with a tie-breaker is refused before the new node's root password is sent", async () => {
  await assert.rejects(lab({ qdevice: true }).add.look(root, "10.0.30.249"), /tie-breaker/);
  const o: Opts = {};
  const l = lab(o);
  const seen = await l.add.look(root, "10.0.30.249");
  o.qdevice = true;
  await assert.rejects(l.add.check(root, seen.address, seen.fingerprint, NODE_PW), /tie-breaker/);
  assert.equal(l.st.newSignIns, 0, "nothing was sent to the new node");
});
