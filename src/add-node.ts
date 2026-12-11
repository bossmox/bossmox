/**
 * Nodes → Add a node (ADR 0047): a fresh Proxmox node joins the cluster from the person's own computer.
 *
 * Trust is the setup wizard's: BossMox reads the new node's certificate and shows it, then signs in with the root
 * password set at its install and checks it is a fresh, empty node of the cluster's version before the cluster's
 * password goes anywhere. Step 1's password is traded for a ticket at once and dropped; step 2's (the cluster's root
 * password, which Proxmox's join needs) is used for the join call and dropped as soon as it returns.
 *
 * The join is followed from the cluster's side: the new node's own sign-in stops working seconds after it joins
 * (lab 2026-12-08). Then BossMox verifies the node's new certificate against the cluster's CA and adds it to its node
 * list live, and to the saved list when BossMox owns that.
 */
import type { Wait } from "./reboot.js";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { Session } from "./auth.js";
import { urlHost } from "./config.js";
import { HttpError } from "./http-error.js";
import { checkNewNode, JoinError, joinTarget, proposeLinks, type JoinInfo, type LinkProposal } from "./join-checks.js";
import { parseAddress, PinError, PveReply, type Peer, type Pinned } from "./pinned.js";
import { PveError, type PveClient } from "./pve.js";

/** How long step 1's result (and the new node's ticket) waits for step 2. */
const PENDING_MS = 10 * 60 * 1000;
const JOIN_WAIT_MS = 4 * 60 * 1000;
/** About how long a joined node takes to be listed online (lab 2026-12-08: well under a minute). */
const JOIN_EXPECT_MS = 60 * 1000;
/** The new node serves the cluster-signed certificate within about a minute of joining (lab 2026-12-08). */
const VERIFY_WAIT_MS = 2 * 60 * 1000;
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export interface AddNodeDeps {
  pve: PveClient;
  probe(host: string, port: number): Promise<Peer>;
  call<T>(to: Pinned, method: "GET" | "POST" | "PUT", path: string, opts?: { ticket?: string; csrf?: string; form?: Record<string, string> }): Promise<T>;
  /** Whether a node's certificate verifies against the cluster's CA by its address. */
  verifies(host: string, port: number, ca: string): Promise<boolean>;
  /** Why the cluster can't take a change now (a run, a move, an upgrade, a sources or heartbeat change), or null. */
  busy(): string | null;
  /** BossMox's own node list, live. */
  nodeList(): { urls: URL[]; tlsName?: string };
  addToList(url: URL): void;
  /** Whether BossMox's saved settings hold the node list (rather than /etc/bossmox/env), and saving the new one there. */
  ownsList(): boolean;
  saveList(urls: string): void;
  audit(event: string, who: string, detail: Record<string, string | number>): void;
  wait(ms: number): Promise<void>;
  now(): number;
}

export interface AddNodeStep {
  text: string;
  state: "doing" | "ok" | "failed";
  /** The wait under way in this step, drawn as a bar (ADR 0051). */
  wait?: Wait;
}
export interface AddNodeJob {
  node: string;
  by: string;
  running: boolean;
  steps: AddNodeStep[];
  /** "listed": joined and in BossMox's node list. "joined": in the cluster, not in the list (says why). "failed". */
  result: "listed" | "joined" | "failed" | null;
  error: string | null;
}

interface Pending {
  token: string;
  by: string;
  until: number;
  to: Pinned;
  ticket: string;
  csrf: string;
  node: string;
  links: LinkProposal[];
}

interface StatusEntry {
  type?: string;
  name?: string;
  ip?: string;
  online?: number;
}

const LOOPBACK = (host: string) => {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127\./.test(h) || h === "0.0.0.0" || h === "::";
};

export function createAddNode(deps: AddNodeDeps) {
  const { pve } = deps;
  let pending: Pending | null = null;
  let job: AddNodeJob | null = null;

  /** Claimed before the first wait, so a second click or tab can't join twice (review 0.3.4 S M1). */
  let starting = false;
  /** The sign-in the join is followed with: its ticket is kept fresh meanwhile (review 0.3.4 G M3). */
  let active: Session | null = null;
  const running = () => (job?.running ? `BossMox is adding ${job.node} to the cluster.` : starting ? "BossMox is starting to add a node." : null);

  function allowed(session: Session) {
    if (session.username !== "root@pam") throw new HttpError(403, "Proxmox only lets root@pam add a node to a cluster. Sign in as root to do this.");
    const other = running() ?? deps.busy();
    if (other) throw new HttpError(409, `${other} Wait for that to finish.`);
  }

  async function clusterNodes(session: Session): Promise<StatusEntry[]> {
    const status = await pve.get<StatusEntry[]>("/cluster/status", session.ticket);
    if (!status.some((e) => e.type === "cluster")) throw new HttpError(400, "This Proxmox isn't a cluster yet. Build one in setup first.");
    return status.filter((e) => e.type === "node");
  }

  /** Refused with the reason before anything is sent to the new node. */
  async function addressProblem(session: Session, host: string): Promise<string | null> {
    if (LOOPBACK(host)) return "That address is this machine. Type the new node's address on your network.";
    const nodes = await clusterNodes(session);
    const known = new Set([...nodes.map((n) => n.ip ?? ""), ...deps.nodeList().urls.map((u) => u.hostname.replace(/^\[|\]$/g, ""))]);
    const bare = host.replace(/^\[|\]$/g, "");
    if (known.has(bare)) return `${bare} is already a node of this cluster.`;
    return null;
  }

  async function refuseTieBreaker(session: Session) {
    // A failed read refuses: Proxmox answers {} when there's none (lab 2026-12-09), so an error is never "none" (review 0.3.4 round 2).
    const q = await pve.get<Record<string, unknown>>("/cluster/config/qdevice", session.ticket);
    if (q && Object.keys(q).length)
      throw new HttpError(
        400,
        "This cluster has a tie-breaker vote. Proxmox lets a node join anyway but leaves the tie-breaker half set up, so BossMox won't. Remove the tie-breaker first (pvecm qdevice remove), then add the node. Set it up again afterwards only if the cluster has an even number of nodes.",
      );
  }

  /** Reads the new node's certificate. Nothing is sent to it. */
  async function look(session: Session, address: string) {
    allowed(session);
    const target = parseAddress(address);
    if (!target) throw new HttpError(400, "That doesn't look like an address. Use something like 192.168.1.20.");
    const problem = await addressProblem(session, target.host);
    if (problem) throw new HttpError(400, problem);
    // Said before anyone types a password, not after one has been sent (0.3.5 review).
    await refuseTieBreaker(session);
    try {
      const peer = await deps.probe(target.host, target.port);
      return { address: `${target.host}:${target.port}`, fingerprint: peer.fingerprint, name: peer.subject };
    } catch {
      throw new HttpError(400, `Nothing answered on ${target.host}:${target.port}. Check the address, and that Proxmox is running there.`);
    }
  }

  async function signInNew(to: Pinned, password: string) {
    try {
      const login = await deps.call<{ ticket: string; CSRFPreventionToken?: string; NeedTFA?: number }>(to, "POST", "/access/ticket", {
        form: { username: "root@pam", password },
      });
      if (login.NeedTFA) throw new HttpError(400, "root@pam on the new node uses a one-time code, which BossMox can't take here. Turn it off on that node until it has joined.");
      return { ticket: login.ticket, csrf: login.CSRFPreventionToken ?? "" };
    } catch (err) {
      if (err instanceof PinError) throw new HttpError(400, err.message);
      if (err instanceof PveReply && (err.status === 401 || err.status === 403))
        // 400, not 401: a mistyped password isn't a sign-out.
        throw new HttpError(400, "That isn't the new node's root password.");
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, "The new node couldn't be reached.");
    }
  }

  /** The checks both steps run against the new node: fresh, empty, the cluster's version, an address on every link. */
  async function checkAgainstCluster(session: Session, to: Pinned, auth: { ticket: string; csrf: string }) {
    const nodes = await clusterNodes(session);
    await refuseTieBreaker(session);
    const [info, version] = await Promise.all([pve.get<JoinInfo>("/cluster/config/join", session.ticket), pve.get<{ version?: string }>("/version", session.ticket)]);
    const read = <T>(p: string) => deps.call<T>(to, "GET", p, auth);
    try {
      const { node } = await checkNewNode(read, { clusterNodes: nodes.map((n) => n.name ?? ""), clusterMajor: Number.parseInt(version.version ?? "", 10) });
      const ifaces = await read<{ cidr?: string }[]>(`/nodes/${encodeURIComponent(node)}/network`);
      const links = proposeLinks(
        info,
        ifaces.flatMap((i) => (i.cidr ? [i.cidr] : [])),
      );
      return { node, links, info };
    } catch (err) {
      if (err instanceof JoinError) throw new HttpError(400, err.message);
      if (err instanceof PinError) throw new HttpError(400, err.message);
      if (err instanceof PveReply) throw new HttpError(502, `The new node refused a check: ${err.reason}`);
      throw err;
    }
  }

  /** Storages the new node won't see: ones the cluster limits to named nodes. */
  async function unseenStorages(session: Session): Promise<string[]> {
    const all = await pve.get<{ storage: string; nodes?: string; disable?: number }[]>("/storage", session.ticket).catch(() => []);
    return all.filter((s) => s.nodes && !s.disable).map((s) => s.storage);
  }

  /** Step 1: sign in to the new node with its root password and check it. Returns what step 2 shows. */
  async function check(session: Session, address: string, fingerprint: string, password: string) {
    allowed(session);
    const target = parseAddress(address);
    if (!target || !FINGERPRINT.test(fingerprint)) throw new HttpError(400, "That request isn't valid.");
    if (!password) throw new HttpError(400, "Type the new node's root password.");
    const problem = await addressProblem(session, target.host);
    if (problem) throw new HttpError(400, problem);
    const to: Pinned = { ...target, fingerprint };
    // A cluster that can't take a node is refused before the new node's root password goes anywhere (0.3.5 review).
    await refuseTieBreaker(session);
    const auth = await signInNew(to, password);
    const { node, links } = await checkAgainstCluster(session, to, auth);
    const token = randomBytes(24).toString("base64url");
    pending = { token, by: session.username, until: deps.now() + PENDING_MS, to, ...auth, node, links };
    return { token, node, links, unseen: await unseenStorages(session) };
  }

  /** Step 2: the join, then the node list, in the background. */
  async function join(session: Session, token: string, clusterPassword: string, confirm: string) {
    allowed(session);
    const p = pending;
    if (!p || p.token !== token || p.by !== session.username || deps.now() > p.until) {
      pending = null;
      throw new HttpError(400, "That check has expired. Start Add a node again.");
    }
    if (confirm.toLowerCase() !== p.node.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
    if (!clusterPassword) throw new HttpError(400, "Type the cluster's root password.");
    starting = true;
    try {
      return await joinClaimed(session, p, clusterPassword);
    } finally {
      starting = false;
    }
  }

  async function joinClaimed(session: Session, p: Pending, clusterPassword: string) {
    // Checked against the cluster first, so a typo is a plain message, not a failed join on the new node.
    try {
      const login = await pve.login("root@pam", clusterPassword);
      // Proxmox's join takes the password alone: root with a one-time code would fail there (review 0.3.4 G L2).
      if (login.needsCode) throw new HttpError(400, "root@pam on this cluster uses a one-time code, which a join can't take. Turn it off for root until the node has joined.");
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof PveError && (err.status === 401 || err.status === 403)) {
        deps.audit("node-join-refused", session.username, { node: p.node, why: "cluster root password" });
        throw new HttpError(400, "That isn't the cluster's root password.");
      }
      throw new HttpError(502, "BossMox couldn't check the cluster's root password.");
    }
    // Things may have changed while the person read step 2.
    const { node, links, info } = await checkAgainstCluster(session, p.to, p);
    if (node !== p.node || JSON.stringify(links) !== JSON.stringify(p.links)) {
      pending = null;
      throw new HttpError(409, "The new node or the cluster changed since the check. Start Add a node again.");
    }
    const through = joinTarget(info);
    pending = null;
    const form: Record<string, string> = { hostname: through.address, fingerprint: through.fingerprint, password: clusterPassword };
    for (const l of links) form[`link${l.link}`] = l.address;
    const j: AddNodeJob = { node, by: session.username, running: true, steps: [], result: null, error: null };
    job = j;
    const step = (text: string) => {
      const s: AddNodeStep = { text, state: "doing" };
      j.steps.push(s);
      return s;
    };
    const s1 = step(`Asking ${node} to join through ${through.name}`);
    try {
      await deps.call<string>(p.to, "POST", "/cluster/config/join", { ticket: p.ticket, csrf: p.csrf, form });
    } catch (err) {
      j.running = false;
      j.result = "failed";
      s1.state = "failed";
      const why = err instanceof PveReply ? err.reason : err instanceof PinError ? err.message : "the new node couldn't be reached";
      j.error = `${node} couldn't join: ${why}`;
      s1.text = j.error;
      deps.audit("node-join-failed", session.username, { node, why });
      throw new HttpError(502, j.error);
    } finally {
      // The join call has returned: the cluster's password goes now, before any waiting.
      form.password = "";
    }
    s1.state = "ok";
    s1.text = `${node} asked to join through ${through.name}`;
    deps.audit("node-join", session.username, { node, address: p.to.host, links: links.map((l) => `${l.link}=${l.address}`).join(",") });
    active = session;
    void follow(session, j, node, p.to, through.name)
      .finally(() => {
        active = null;
      })
      .catch((err: Error) => {
        j.running = false;
        j.result ??= "failed";
        j.error ??= err.message;
      });
    return null;
  }

  async function follow(session: Session, j: AddNodeJob, node: string, to: Pinned, through: string) {
    const fail = (s: AddNodeStep, text: string, result: AddNodeJob["result"]) => {
      s.state = "failed";
      s.text = text;
      j.error = text;
      j.result = result;
      j.running = false;
    };
    let s = { text: `Waiting for ${node} to come online in the cluster`, state: "doing" } as AddNodeStep;
    j.steps.push(s);
    const until = deps.now() + JOIN_WAIT_MS;
    s.wait = { what: "step", since: deps.now(), expectMs: JOIN_EXPECT_MS, limitMs: JOIN_WAIT_MS };
    let online = false;
    while (!online && deps.now() < until) {
      await deps.wait(3000);
      const status = await pve.get<StatusEntry[]>("/cluster/status", session.ticket).catch(() => []);
      online = status.some((e) => e.type === "node" && e.name === node && e.online === 1);
    }
    delete s.wait;
    if (!online) return fail(s, `${node} hasn't come online in the cluster after 4 minutes. Check it in Proxmox before trying anything else.`, "failed");
    s.state = "ok";
    s.text = `${node} is in the cluster and online`;
    deps.audit("node-joined", j.by, { node });
    s = { text: `Adding ${node} to BossMox's node list`, state: "doing" };
    j.steps.push(s);
    const listed = await addToNodeList(session, node, to.host, to.port, through);
    if (listed.error) return fail(s, listed.error, "joined");
    s.state = "ok";
    s.text = listed.note ?? `${node} is in BossMox's node list`;
    j.result = "listed";
    j.running = false;
  }

  /**
   * Verifies the node's certificate against the cluster's CA by its address, then adds it to the live list and, when
   * BossMox owns it, the saved one. Used after a join and by Health's "add to the node list".
   */
  async function addToNodeList(session: Session, node: string, host: string, port: number, caFrom: string): Promise<{ error?: string; note?: string }> {
    const list = deps.nodeList();
    const bare = host.replace(/^\[|\]$/g, "");
    if (list.urls.some((u) => u.hostname.replace(/^\[|\]$/g, "") === bare)) return { note: `${node} was already in BossMox's node list` };
    if (list.tlsName)
      return {
        error: `${node} joined, but BossMox reaches this cluster by the name ${list.tlsName} (PVE_TLS_NAME), which covers one node only. Correct the first node's address on its certificate (pvecm updatecerts --force), remove PVE_TLS_NAME, then add ${node} from Health check.`,
      };
    const info = await pve.get<{ filename?: string; pem?: string }[]>(`/nodes/${encodeURIComponent(caFrom)}/certificates/info`, session.ticket).catch(() => []);
    const ca = info.find((c) => c.filename === "pve-root-ca.pem")?.pem;
    if (!ca) return { error: `${node} joined, but BossMox couldn't read the cluster's certificate authority to check it. Add it from Health check.` };
    const until = deps.now() + VERIFY_WAIT_MS;
    let good = await deps.verifies(host, port, ca);
    while (!good && deps.now() < until) {
      await deps.wait(5000);
      good = await deps.verifies(host, port, ca);
    }
    if (!good)
      return {
        error: `${node} joined, but its certificate doesn't match ${bare} yet. If that address is out of date, correct it in /etc/hosts on ${node}, run pvecm updatecerts --force there, then add it from Health check.`,
      };
    const url = new URL(`https://${urlHost(bare)}:${port}`);
    deps.addToList(url);
    deps.audit("node-list-add", session.username, { node, address: bare });
    const all = deps
      .nodeList()
      .urls.map((u) => u.origin)
      .join(",");
    if (deps.ownsList()) {
      try {
        deps.saveList(all);
      } catch {
        return { note: `${node} is in BossMox's node list until BossMox restarts: saving it failed. Add it from Health check after a restart.` };
      }
      return {};
    }
    return { note: `${node} is in BossMox's node list until BossMox restarts. To keep it, change the PVE_URL line in /etc/bossmox/env to: PVE_URL=${all}` };
  }

  /** Cluster nodes BossMox's node list doesn't have, for Health check (a crash between join and list, or nodes added in Proxmox). */
  async function unlisted(session: Session): Promise<{ name: string; address: string }[]> {
    const nodes = await pve.get<StatusEntry[]>("/cluster/status", session.ticket).catch(() => []);
    const have = new Set(deps.nodeList().urls.map((u) => u.hostname.replace(/^\[|\]$/g, "")));
    return nodes.filter((n) => n.type === "node" && n.ip && isIP(n.ip) && !have.has(n.ip)).map((n) => ({ name: n.name ?? "", address: n.ip as string }));
  }

  /** Health's "Add <node> to BossMox's node list". Confirmed with the node's name. */
  async function list(session: Session, node: string, confirm: string) {
    if (session.username !== "root@pam") throw new HttpError(403, "Changing BossMox's node list needs root@pam.");
    if (confirm.toLowerCase() !== node.toLowerCase()) throw new HttpError(400, "It wasn't confirmed.");
    const n = (await unlisted(session)).find((u) => u.name === node);
    if (!n) throw new HttpError(400, `${node} isn't a cluster node missing from BossMox's node list.`);
    const port = deps.nodeList().urls[0]?.port;
    // The cluster's CA is the same file on every node; the node itself answers for it.
    const r = await addToNodeList(session, node, n.address, Number(port) || 8006, node);
    if (r.error) throw new HttpError(400, r.error);
    return { note: r.note ?? null };
  }

  return { look, check, join, job: () => job, running, unlisted, list, session: () => active };
}
