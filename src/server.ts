import { consoleFromElsewhere } from "./console-link.js";
import { readFileSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AuthError, Sessions, type LoginOutcome, type Session } from "./auth.js";
import { clientAddress, loadConfig, sameOrigin } from "./config.js";
import { Terminals, type TermProxy } from "./terminal.js";
import type { RawConfig, RawResource } from "./model.js";
import { FILE_STORAGE } from "./create.js";
import { hostIsValid, StorageError } from "./storage.js";
import { pickAddresses, snapshotFix, snapshotMoves, HardwareError } from "./hardware.js";
import { networkInterfaces } from "node:os";
import { PveClient, PveError, type Identity } from "./pve.js";
import { plainError } from "./plain-errors.js";
import { buildHealth, type HealthInput } from "./health.js";
import { canChangeCluster, preferencesPath, readPreferences, type Preferences } from "./preferences.js";
import { listOwnedBySettings, settingsPath, updateSettings } from "./settings.js";
import { createAddNode } from "./add-node.js";
import { createRemoveNode, keepLostIn, readRemoveRecord } from "./remove-node.js";
import { createSeveral } from "./several.js";
import { createShutdownAll, readShutdownRecord } from "./shutdown-all.js";
import { writeJsonAtomic } from "./json-file.js";
import { call as pinnedCall, probe, tlsTarget } from "./pinned.js";
import tls from "node:tls";
import { movesPath } from "./moves.js";
import { createJobs, ownMacs } from "./jobs.js";
import { props } from "./recommended.js";
import { runsPath } from "./run.js";
import { pageModules } from "./page-files.js";
import { createGuestsLoads, type Loaded } from "./loads/guests.js";
import { createNodesLoads } from "./loads/nodes.js";
import { createBackupsLoads } from "./loads/backups.js";
import { createClusterLoads } from "./loads/cluster.js";
import { createStorageLoads } from "./loads/storage.js";
import { UPDATE_COMMAND, UpdateChecker, versionNumbers } from "./update-check.js";
import { auditLine } from "./audit.js";
import { sharedLoad } from "./shared-load.js";
import { readJsonBody } from "./body.js";
import { tieBreakerVotes, type RawRepositories, type RawTask, type RawTaskStatus } from "./server-detail.js";
import { hostName, requestPath } from "./config.js";
import { NODE_NAME, STORAGE, SNAPSHOT_NAME, text } from "./checks.js";
import type { Action } from "./actions/action.js";
import { clusterActions } from "./actions/cluster.js";
import { guestActions } from "./actions/guests.js";
import { objectActions } from "./actions/objects.js";
import { vmToolActions, vmToolAudit } from "./actions/vm-tools.js";
import { replicationActions } from "./actions/replication.js";
import { hasSpice, spiceFile } from "./spice.js";
import { storageActions } from "./actions/storage.js";
import { backupActions } from "./actions/backups.js";
import { createAlerts } from "./alerts.js";
import { releaseMismatch } from "./release-guard.js";
import { createEmail, emailPath } from "./email.js";
import { CLIENT_ID, createOutlook } from "./outlook.js";
import { keyPath, readKey } from "./sealed.js";
import { createAlertLink, INBOUND_PATH } from "./alert-link.js";
import { createProxmoxNotice } from "./proxmox-notice.js";
import { createUpgradeReady } from "./upgrade-ready.js";
import { createUpgradeFixes } from "./upgrade-fixes.js";
import { createUpgradeSources } from "./upgrade-sources.js";
import { createNodeUpgrade, createRunUpgrade } from "./upgrade-node.js";
import { rebootAndWait } from "./reboot.js";
import { X509Certificate } from "node:crypto";
import { createHa } from "./ha.js";
import { createHaRules } from "./ha-rules.js";
import { createTieBreaker } from "./qdevice.js";
import { createHeartbeat, nodeConsole } from "./heartbeat.js";
import { getRoutes, type GetRoute } from "./routes/get.js";
import { loadHelp } from "./help.js";
import { HttpError } from "./http-error.js";
import { addressView, keepAddress, ownNet, type AddressView } from "./keep-address.js";

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public");
/** Help articles, read once at startup (ADR 0044). The release carries docs/help beside public/. */
const HELP = loadHelp(path.resolve(PUBLIC, "../docs/help"));
/** Written into a release. A copy run from the repo has none, and the page then shows nothing. */
const VERSION = (() => {
  try {
    return readFileSync(path.resolve(PUBLIC, "../VERSION"), "utf8").trim();
  } catch {
    return "";
  }
})();
const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  ...pageModules(PUBLIC),
  "/vendor/xterm.js": ["vendor/xterm.js", "text/javascript; charset=utf-8"],
  "/vendor/addon-fit.js": ["vendor/addon-fit.js", "text/javascript; charset=utf-8"],
  "/vendor/xterm.css": ["vendor/xterm.css", "text/css; charset=utf-8"],
  "/vendor/novnc.js": ["vendor/novnc.js", "text/javascript; charset=utf-8"],
  "/vendor/figtree.woff2": ["vendor/figtree.woff2", "font/woff2"],
  "/vendor/manrope.woff2": ["vendor/manrope.woff2", "font/woff2"],
  "/vendor/ibm-plex-sans.woff2": ["vendor/ibm-plex-sans.woff2", "font/woff2"],
  "/favicon.ico": ["icons/favicon.ico", "image/x-icon"],
  "/icons/icon-32.png": ["icons/icon-32.png", "image/png"],
  "/icons/icon-180.png": ["icons/icon-180.png", "image/png"],
  "/icons/icon-64.png": ["icons/icon-64.png", "image/png"],
  "/icons/logo-240.png": ["icons/logo-240.png", "image/png"],
};
const HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  // A site that opened a BossMox tab keeps no handle on it, so it can't send it somewhere else later (review 0.3.10 B).
  "Cross-Origin-Opener-Policy": "same-origin",
};
const CACHE_MS = 4000;
const MAX_BODY = 8 * 1024;

const config = loadConfig();
const pve = new PveClient(config);
const sessions = new Sessions(pve);
const terminals = new Terminals({
  get pveUrl() {
    return pve.activeUrl;
  },
  consoleIdleMs: config.consoleIdleMs,
  pveCa: config.pveCa,
  pveTlsName: config.pveTlsName,
} as ConstructorParameters<typeof Terminals>[0]);
sessions.onEnd = (session) => {
  terminals.closeSession(session);
  if (session === jobs.moveJob.session) jobs.moveJob.stop = `${session.username} signed out.`;
  if (session === jobs.runState.session && jobs.currentRun?.running) {
    jobs.currentRun.stop = `${session.username} signed out.`;
    // Written down like a pressed Stop, so a BossMox restart right after still knows why it stopped (design review L3).
    jobs.saveRun(jobs.currentRun);
  }
};
// A move job keeps its person's Proxmox login renewed, like an open console does.
// So does a one-node upgrade: it carries on after its person signs out, like a run's node under way, and must not fail
// part way because nobody kept the login fresh.
sessions.isBusy = (session) =>
  terminals.hasOpen(session) ||
  session === jobs.moveJob.session ||
  session === jobs.runState.session ||
  session === nodeUpgrade.session() ||
  // Add, Remove and Shut down everything keep working with the page closed (review 0.3.4 G M3).
  session === addNode.session() ||
  session === removeNode.session() ||
  session === shutdownAll.session() ||
  // Several at once keeps going with the page closed too (review 0.3.7).
  session === several.session();
/**
 * Add, Remove or Shut down everything going, in words, or null. Every other action that changes the cluster refuses
 * while one is (R5 both ways, review 0.3.4 S M2); those three check the others themselves.
 */
function clusterChanging(): string | null {
  // Several at once is in here too, so a run or Shut down everything can't start part way through it (review 0.3.7).
  return addNode.running() ?? removeNode.running() ?? shutdownAll.running() ?? several.running();
}
setInterval(() => void sessions.tick().catch((err: Error) => console.error("Session check failed:", err.message)), 60 * 1000).unref();
const secureCookie = Boolean(config.tls) || config.behindProxy;
// The __Host- prefix stops a sibling site or another port from setting this cookie over the real one.
const COOKIE = secureCookie ? "__Host-bossmox_session" : "bossmox_session";
// A proxy on a custom port often drops that port from Host, so behind one the configured names are enough.
const proxiedNames = config.behindProxy || config.trustedProxies.size > 0 ? config.publicNames : new Set<string>();
const cache = new WeakMap<Session, { at: number; value: Promise<Loaded>; epoch: number }>();

/** Cluster-wide preferences (ADR 0018), read once at start. A change bumps the epoch, so no cached view outlives it. */
const PREFERENCES_FILE = preferencesPath(settingsPath(process.env));
let preferences: Preferences = readPreferences(PREFERENCES_FILE);
let preferencesEpoch = 0;

/** The heartbeat's backup link (ADR 0035): changed in a node's root console, like installs. */
const heartbeat = createHeartbeat({
  pve,
  console: nodeConsole(pve, () => ({ pveUrl: pve.activeUrl, pveCa: config.pveCa, pveTlsName: config.pveTlsName })),
  audit: (event, who, detail) => audit(event, who, "settings", detail),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
});

/** A tie-breaker vote for two-node clusters (ADR 0037): checks and installs in the nodes' consoles, like the heartbeat link. */
const tieBreaker = createTieBreaker({
  pve,
  console: nodeConsole(pve, () => ({ pveUrl: pve.activeUrl, pveCa: config.pveCa, pveTlsName: config.pveTlsName })),
  // Addresses BossMox knows for each running guest, so the vote machine isn't one of them.
  guestAddresses: async (session) => {
    const vms = (await pve.get<RawResource[]>("/cluster/resources?type=vm", session.ticket)).filter((r) => r.status === "running" && r.node);
    const out: Record<string, string[]> = {};
    await Promise.all(
      vms.map(async (r) => {
        const type = r.type === "lxc" ? "lxc" : "qemu";
        const path = `/nodes/${encodeURIComponent(r.node as string)}/${type}/${r.vmid}`;
        const raw = await pve.get<unknown>(type === "lxc" ? `${path}/interfaces` : `${path}/agent/network-get-interfaces`, session.ticket).catch(() => null);
        if (raw) out[r.name ?? `VM ${r.vmid}`] = pickAddresses(type, raw);
      }),
    );
    return out;
  },
  audit: (event, who, detail) => audit(event, who, "settings", detail),
});

/** Alerts through Proxmox's own notifications (ADR 0038). */
const alerts = createAlerts({ pve, viaProxy: config.behindProxy, audit: (event, who, detail) => audit(event, who, "settings", detail) });
const email = createEmail({
  file: emailPath(process.env),
  key: readKey(keyPath(process.env)),
  outlook: createOutlook(process.env.BOSSMOX_OUTLOOK_CLIENT_ID || CLIENT_ID),
  canChange: alerts.canChange,
  audit: (event, who, detail) => audit(event, who, "settings", detail),
});
setInterval(() => void email.keepAlive(), 6 * 60 * 60 * 1000).unref();
const certDir = path.dirname(keyPath(process.env));
const alertLink = createAlertLink({
  file: path.join(path.dirname(emailPath(process.env)), "alert-link.json"),
  caFile: path.join(certDir, "ca.crt"),
  namesFile: path.join(certDir, "cert-names"),
  port: config.port,
  hostAllowed: (host) => config.allowedHosts.has(host),
  pve,
  console: nodeConsole(pve, () => ({ pveUrl: pve.activeUrl, pveCa: config.pveCa, pveTlsName: config.pveTlsName })),
  email,
  audit: (event, who, detail) => audit(event, who, "settings", detail),
});
/** Days until BossMox's own certificate runs out, for Health check: the daily job renews it with 60 left (ADR 0040). */
function certDaysLeft(): number | null {
  const file = process.env.TLS_CERT_FILE;
  if (!file) return null;
  try {
    return Math.floor((new Date(new X509Certificate(readFileSync(file)).validTo).getTime() - Date.now()) / 86_400_000);
  } catch {
    return null;
  }
}
void email.keepAlive();

/** Keep this guest running (ADR 0036). Where a guest could go comes from the same planning moves use. */
const ha = createHa({
  pve,
  cantMove: async (t, node, id) => {
    const plan = await jobs.planEvacuation(t, node, [id]);
    return plan.unplaced?.find((u) => u.id === id)?.why ?? (plan.problems.length ? plan.problems.join(" ") : null);
  },
  heartbeat: (s) => heartbeat.view(s),
  netCheck: (t) => jobs.readNetCheck(t),
  audit: (event, who, detail) => audit(event, who, "guest", detail),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  // Looked up when used: the root console is set up further down.
  console: (node, session, line) => rootConsole(node, session, line),
  busy: () => {
    if (jobs.currentRun?.running || jobs.runState.starting) return "A run";
    if (jobs.moveRecord.job?.running || jobs.moveJob.starting) return "A move";
    const node = nodeUpgrade.running();
    if (node) return `The upgrade of ${node}`;
    return clusterChanging();
  },
});

/** HA rules (ADR 0057). */
const haRules = createHaRules({ pve, audit: (event, who, detail) => audit(event, who, "settings", detail) });

/** Moves and runs (ADR 0025, 0027), in their own module; the server hands them Proxmox and its settings. */
const jobs = createJobs({
  pve,
  rootForRun: (password, address, expiresAt) => sessions.rootForRun(password, address, expiresAt),
  keepFresh: (s) => sessions.keepFresh(s),
  preferences: () => preferences,
  loadOverview: (ticket) => loadOverview(ticket),
  audit: (event, who, address, detail) => audit(event, who, address, detail),
  jobEnded: (session) => cache.delete(session),
  shell: () => ({ pveUrl: pve.activeUrl, pveCa: config.pveCa, pveTlsName: config.pveTlsName }),
  movesFile: movesPath(settingsPath(process.env)),
  runsFile: runsPath(settingsPath(process.env)),
  // Made further down with the other upgrade pieces; only called once a run starts.
  upgrade: { plan: (s) => runUpgrade.plan(s), run: (s, n) => runUpgrade.run(s, n) },
  // Called only once someone acts, after nodeUpgrade below exists.
  upgrading: () => nodeUpgrade.running(),
  changing: () => clusterChanging(),
});

/** Checks GitHub for a newer BossMox every 6 hours while it's on (ADR 0019). A copy with no version never checks. */
const updates = new UpdateChecker(VERSION, preferences.updateCheck);
const proxmoxNotice = createProxmoxNotice(pve);
const rootConsole = nodeConsole(pve, () => ({ pveUrl: pve.activeUrl, pveCa: config.pveCa, pveTlsName: config.pveTlsName }));
const upgradeReady = createUpgradeReady({ pve, console: rootConsole });
const upgradeSources = createUpgradeSources({
  pve,
  console: rootConsole,
  audit: (event, who, detail) => audit(event, who, "settings", detail),
  upgrading: () => nodeUpgrade.running(),
});
const upgradeFixes = createUpgradeFixes({
  console: rootConsole,
  onlineNodes: async (session) =>
    (await pve.get<{ node?: string; status?: string }[]>("/cluster/resources?type=node", session.ticket))
      .filter((r) => r.node && r.status === "online")
      .map((r) => r.node as string)
      .sort(),
  audit: (event, who, detail) => audit(event, who, "settings", detail),
  upgrading: () => nodeUpgrade.running(),
});
const nodeUpgrade = createNodeUpgrade({
  pve,
  console: rootConsole,
  pin: (session, node) => upgradeFixes.pinForUpgrade(session, node),
  reboot: async (session, node, onWait) => {
    // Upgrades restart nodes too, so they keep the measurement as well (0.3.5 review).
    jobs.noteRestart(node, await rebootAndWait(pve, session, node, undefined, undefined, undefined, { expectMs: jobs.moveRecord.restartMs?.[node], onWait }));
  },
  sources: upgradeSources,
  audit: (event, who, detail) => audit(event, who, "settings", detail),
  busy: () => jobs.busy() ?? clusterChanging(),
});
const runUpgrade = createRunUpgrade({ pve, sources: upgradeSources, nodes: nodeUpgrade, ready: () => upgradeReady.view() });
updates.start();
const HAS_VERSION = versionNumbers(VERSION) !== null;
const SHORT_VERSION = VERSION.replace(/^(\d+\.\d+\.\d+(?:-[a-z]+)?).*$/, "$1");
const { loadOverview, loadRestorePlan, loadCreatePlan } = createGuestsLoads({ pve, preferences: () => preferences });
const { loadServerDetail, loadNetwork } = createNodesLoads({ pve, loadOverview });
const { loadBackups } = createBackupsLoads({ pve, preferences: () => preferences, loadOverview });
const { readOptions, loadRecommended } = createClusterLoads({ pve, readNetCheck: (t) => jobs.readNetCheck(t), overview });
const { nodeDisks, leftoverDisks, loadStorageMap, storageMapFor, seesAllGuests, guestRefs } = createStorageLoads({ pve, overview });
const updateView = () => (HAS_VERSION ? { on: updates.state.on, available: updates.state.available, command: UPDATE_COMMAND } : null);

function overview(session: Session): Promise<Loaded> {
  const hit = cache.get(session);
  if (hit && hit.epoch === preferencesEpoch && Date.now() - hit.at <= CACHE_MS) return hit.value;
  const value = loadOverview(session.ticket);
  cache.set(session, { at: Date.now(), value, epoch: preferencesEpoch });
  value.catch(() => cache.delete(session));
  return value;
}

/** Frame 3 (ADR 0055): one power action on several guests. Reads the guests fresh, not from the page's cache. */
const several = createSeveral({
  guests: async (session) => (await loadOverview(session.ticket)).vms.map((v) => ({ ...v, type: v.type === "lxc" ? ("lxc" as const) : ("qemu" as const), startOrder: v.settings?.startOrder ?? null })),
  post: (path, who, form) => pve.post<string>(path, who, form),
  finishTask: (node, upid, who, seconds) => finishTask(node, upid, who, seconds),
  // Not while a node is being upgraded either: it is about to restart under the guests (review 0.3.7 fixes).
  busy: () => {
    const node = nodeUpgrade.running();
    if (node) return `${node} is being upgraded.`;
    if (upgradeSources.busy()) return "BossMox is changing a node's update sources.";
    if (heartbeat.job()?.running) return "BossMox is adding a backup heartbeat link.";
    return jobs.busy() ?? clusterChanging();
  },
  now: () => Date.now(),
});

export type { RawStorage } from "./loads/guests.js";

const _enc = encodeURIComponent;

/** The sign-in realms. Anyone can ask for them, so one load a minute is shared by everyone (#59). */
const realms = sharedLoad(60 * 1000, () => pve.get<{ realm: string; comment?: string; default?: number }[]>("/access/domains"));

function send(res: http.ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) {
  res.writeHead(status, { ...HEADERS, ...(secureCookie ? { "Strict-Transport-Security": "max-age=31536000" } : {}), "Content-Type": type, "Cache-Control": "no-store", ...extra });
  res.end(body);
}
const json = (res: http.ServerResponse, status: number, value: unknown, extra?: Record<string, string>) => send(res, status, "application/json; charset=utf-8", JSON.stringify(value), extra);

const MAX_UPLOAD = 200 * 1024 ** 3;
const FULL_LOG = 20000;
const BODY_WAIT_MS = 30_000;
const UPLOAD_NAME = /^[\w.-]{1,200}\.(iso|img)$/i;

/** Turns a hardware rule into a plain 400, and reads the guest's settings the rule needs. */
/** The IPv4 addresses BossMox answers on from the network. Loopback (127.0.0.1) is left out: every guest has it too. */
function ownAddresses(): Set<string> {
  return new Set(
    Object.values(networkInterfaces())
      .flat()
      .filter((i) => i && i.family === "IPv4" && !i.internal && !i.address.startsWith("127."))
      .map((i) => i!.address),
  );
}
const part = (value: string, key: string) =>
  value
    .split(",")
    .find((p) => p.startsWith(`${key}=`))
    ?.slice(key.length + 1) ?? "";
async function withConfig<T>(path: string, who: Identity, run: (config: RawConfig) => T): Promise<T> {
  const config = await pve.get<RawConfig>(`${path}/config`, who.ticket);
  try {
    return run(config);
  } catch (err) {
    if (err instanceof HardwareError) throw new HttpError(400, err.message);
    throw err;
  }
}
/** Turns a storage rule into a plain 400 rather than a failure. */
function rule<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (err instanceof StorageError) throw new HttpError(400, err.message);
    throw err;
  }
}
const usesStorageNames = (body: unknown) => (Array.isArray(body) ? body.filter((d): d is string => typeof d === "string").slice(0, 32) : []);
const kindOf = (body: Record<string, unknown>) => (body.type === "lxc" ? ("lxc" as const) : ("qemu" as const));
// Dot-only names ("." and "..") are refused: addresses fold them into the path around them (pre-public review 2026-11-09).

/** The address of one VM or container, checked, for actions that take one. */
function guestPath(name: string, body: Record<string, unknown>): { id: string; path: string } {
  const id = text(body.guest, 12);
  const type = body.type;
  if (!/^\d+$/.test(id) || (type !== "qemu" && type !== "lxc")) throw new HttpError(400, "That request isn't valid.");
  return { id, path: `/nodes/${encodeURIComponent(name)}/${type}/${id}` };
}
function snapshotName(body: Record<string, unknown>): string {
  const snap = text(body.snapshot, 40);
  if (!SNAPSHOT_NAME.test(snap)) throw new HttpError(400, "A snapshot name starts with a letter, then letters, numbers, dashes or underscores.");
  return snap;
}

/** The health check reads a lot of Proxmox, so each person's result is kept briefly (security review L8). */
const HEALTH_CACHE_MS = 45_000;
const healthCache = new WeakMap<Session, { at: number; value: Promise<ReturnType<typeof buildHealth>>; running: boolean; epoch: number }>();

/** BossMox's own address comes from DHCP when its VM's network file says so. Null when it isn't running in its VM. */
function ownAddressFromDhcp(): boolean | null {
  try {
    const text = readFileSync("/etc/network/interfaces", "utf8");
    return /^\s*iface\s+eth0\s+inet\s+dhcp/m.test(text) ? true : /^\s*iface\s+eth0\s+inet\s+static/m.test(text) ? false : null;
  } catch {
    return null;
  }
}

/** What Keep this address would do, as this account sees it (#35). A failed read leaves the advice without a button. */
async function ownAddressFor(session: Session): Promise<HealthInput["ownAddress"]> {
  const net = ownNet();
  if (typeof net === "string") return { state: "unknown" };
  try {
    const view = await addressView(pve, session.ticket, net);
    return view ? addressState(view) : { state: "hidden" };
  } catch {
    return { state: "unknown" };
  }
}
function addressState(view: AddressView): NonNullable<HealthInput["ownAddress"]> {
  const vm = { id: view.vm.id, node: view.vm.node, name: view.vm.name };
  if (view.vm.type === "lxc") return { state: "container", vm };
  return { state: view.saved === "saved" ? "saved" : "fix", vm, address: `${view.net.address}/${view.net.prefix}`, gateway: view.net.gateway, dns: view.net.dns };
}

/** Everything the health check looks at (ADR 0017), asked in parallel. A part that can't be read is left out, not failed. */
async function loadHealth(session: Session) {
  const t = session.ticket;
  const data = await overview(session);
  const online = data.nodes.filter((n) => n.online).map((n) => n.name);
  const weekAgo = Date.now() / 1000 - 7 * 86400;
  const [status, nodeConfig, qdevice, backupJobs, tasks, details, maps, network, options, haResources, leftover, haArmed, heartbeatView, alertsView] = await Promise.all([
    pve.get<{ type?: string; quorate?: number }[]>("/cluster/status", t).catch(() => []),
    pve.get<{ node?: string; quorum_votes?: string | number }[]>("/cluster/config/nodes", t).catch(() => []),
    pve.get<Record<string, unknown>>("/cluster/config/qdevice", t).catch(() => ({})),
    pve.get<{ id?: string; storage?: string; enabled?: number }[]>("/cluster/backup", t).catch(() => []),
    pve.get<(RawTask & { node?: string })[]>("/cluster/tasks", t).catch(() => []),
    Promise.all(online.map((n) => loadServerDetail(n, t).catch(() => null))),
    Promise.all(
      online.map((n) =>
        storageMapFor(n, t, data)
          .then((r) => r.map)
          .catch(() => null),
      ),
    ),
    jobs.readNetCheck(t),
    pve.get<Record<string, unknown>>("/cluster/options", t).catch((): Record<string, unknown> => ({})),
    pve.get<{ sid?: string }[]>("/cluster/ha/resources", t).catch(() => []),
    leftoverDisks(data.vms, t),
    pve
      .get<{ type?: string; "armed-state"?: string }[]>("/cluster/ha/status/current", t)
      .then((all) => all.find((x) => x.type === "fencing")?.["armed-state"] ?? null)
      .catch(() => null),
    heartbeat.view(session).catch(() => null),
    alerts.view(session).catch(() => null),
  ]);
  const cluster = status.find((x) => x.type === "cluster");
  const names = new Map(data.vms.map((v) => [String(v.id), v.name]));
  const ownDhcp = ownAddressFromDhcp();
  const ownAddress = ownDhcp === true ? await ownAddressFor(session) : undefined;
  return buildHealth({
    nodes: data.nodes.map((n) => ({ name: n.name, online: n.online })),
    ...(cluster ? { cluster: { quorate: cluster.quorate === 1 } } : {}),
    votes: nodeConfig.map((n) => ({ node: n.node ?? "", votes: Number(n.quorum_votes ?? 1) })),
    tieBreaker: tieBreakerVotes(qdevice as { State?: string }),
    tieBreakerDown: Object.keys(qdevice ?? {}).length > 0 && !tieBreakerVotes(qdevice as { State?: string }),
    network,
    ha: { policy: props(options.ha).shutdown_policy ?? "conditional", guests: haResources.filter((r) => /^(vm|ct):/.test(r.sid ?? "")).length },
    leftover,
    heartbeat: heartbeatView,
    alerts: alertsView,
    emailFailed:
      email.status().failed ??
      (alertsView?.kind === "email" && !email.status().account
        ? "Proxmox sends alerts to BossMox for email, but no Outlook account is connected, so they go nowhere. Set up email again in Settings."
        : null),
    linkMissing: alertsView?.kind === "email" ? alertLink.missing(data.nodes.map((n) => n.name)) : [],
    certDaysLeft: certDaysLeft(),
    // Fixed by root@pam only, and they name node addresses (review 0.3.4 G M2).
    unlisted: session.username === "root@pam" ? await addNode.unlisted(session).catch(() => []) : [],
    strays: session.username === "root@pam" ? await removeNode.strays(session).catch(() => []) : [],
    // The step's own words name guests, nodes and volumes: root sees them, other accounts only the state (review 0.3.4 S L2).
    removeStopped: (() => {
      const r = removeNode.job();
      return r?.result === "stopped" ? { node: r.node, error: session.username === "root@pam" ? (r.error ?? "") : "" } : null;
    })(),
    shutdown: (() => {
      const r = shutdownAll.job();
      if (r?.result !== "off" && r?.result !== "stopped") return null;
      const root = session.username === "root@pam";
      // Other accounts see that it happened, not who did it or what ran (review 0.3.4 round 2), as /api/shutdown shows them.
      return {
        result: r.result,
        phase: r.phase,
        by: root || r.by === session.username ? r.by : "someone else",
        at: r.startedAt,
        running: root ? r.plan.guests.filter((g) => g.running).length : -1,
        error: root ? (r.error ?? "") : "",
        // root@pam only: it comes with a root-only fix (review 0.3.4 round 3).
        away: root ? r.plan.nodes.filter((n) => data.nodes.some((x) => x.name === n && !x.online)) : [],
      };
    })(),
    // Not while Shut down everything runs: it turned HA off on purpose (review 0.3.4 round 2).
    haDisarmed: !shutdownAll.running() && (haArmed === "disarmed" || haArmed === "disarming"),
    versions: details.flatMap((d) => (d?.summary && d.summary.proxmoxVersion !== "Unknown" ? [{ node: d.name, version: d.summary.proxmoxVersion }] : [])),
    channels: details.flatMap((d) => (d?.channel ? [{ node: d.name, ...d.channel }] : [])),
    updates: details.flatMap((d) => (d?.updates ? [{ node: d.name, total: d.updates.total }] : [])),
    guests: data.vms,
    unscheduled: data.vms.filter((v) => v.issues.some((i) => i.kind === "no-backup")).map((v) => v.id),
    backupsElsewhere: preferences.backupsElsewhere,
    jobs: backupJobs.map((j) => ({ id: j.id ?? "", storage: j.storage ?? "", enabled: j.enabled !== 0 })),
    failedBackups: tasks
      .filter((x) => x.type === "vzdump" && x.status && x.status !== "OK" && (x.endtime ?? 0) > weekAgo)
      .sort((a, b) => (b.endtime ?? 0) - (a.endtime ?? 0))
      .map((x) => ({ node: x.node ?? "", guest: names.get(x.id ?? "") ?? "", at: x.endtime ?? 0 })),
    maps: maps.filter((m): m is NonNullable<typeof m> => m !== null),
    ownDhcp,
    ...(ownAddress ? { ownAddress } : {}),
    ...(HAS_VERSION ? { update: { ...updates.state, running: `version ${SHORT_VERSION}` } } : {}),
  });
}

/** Waits for a Proxmox task to finish, and fails with its own words if it didn't end OK. */
/** A SPICE viewer file for a running VM whose display is SPICE (0.3.8). */
async function openSpice(res: http.ServerResponse, body: Record<string, unknown>, session: Session) {
  const name = text(body.server, 64);
  if (!NODE_NAME.test(name) || kindOf(body) !== "qemu") return json(res, 400, { error: "That request isn't valid." });
  const { path } = guestPath(name, body);
  // The running settings, not ones waiting for a restart (review 0.3.8).
  const [config, status] = await Promise.all([pve.get<RawConfig>(`${path}/config?current=1`, session.ticket), pve.get<{ status?: string }>(`${path}/status/current`, session.ticket)]);
  if (status.status !== "running") return json(res, 409, { error: "Start it first: a SPICE viewer connects to a running VM." });
  if (!hasSpice(config.vga)) return json(res, 409, { error: "Its display isn't SPICE. Set Display to SPICE (qxl) in Settings, then shut it down and start it." });
  // Proxmox would name the proxy by the node's own host name, which the viewer's computer often can't resolve. Its
  // own interface sends the address the browser used; behind BossMox that is the node's cluster address.
  const nodes = await pve.get<{ type?: string; name?: string; ip?: string }[]>("/cluster/status", session.ticket).catch(() => []);
  const ip = nodes.find((n) => n.type === "node" && n.name === name)?.ip ?? "";
  const proxy = /^[\d.]{7,15}$/.test(ip) || /^[\da-f:]{2,39}$/i.test(ip) ? { proxy: ip } : undefined;
  const ticket = await pve.post<Record<string, unknown>>(`${path}/spiceproxy`, session, proxy);
  return json(res, 200, { file: spiceFile(ticket) });
}

async function finishTask(node: string, upid: string, who: Identity, seconds: number) {
  const path = `/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/status`;
  for (let i = 0; i < seconds; i++) {
    // Someone who signed out isn't acting any more: an action with more steps stops here, not on their old ticket (#59).
    if ((who as Partial<Session>).ended) throw new AuthError(401, "You signed out, so BossMox stopped here. What Proxmox had already started carries on.");
    const status = await pve.get<RawTaskStatus>(path, who.ticket);
    if (status.status === "stopped") {
      if (status.exitstatus !== "OK") throw new HttpError(400, `Proxmox stopped: ${status.exitstatus ?? "it didn't finish"}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new HttpError(504, "Proxmox is taking a long time. Check the node's activity, then look again.");
}

/** What this person may see of a run or move job: all of it if they started it or can change the cluster (review S6). */
async function viewerOf(session: Session, startedBy: string | undefined) {
  const data = await overview(session);
  const view = { nodes: new Set(data.nodes.map((n) => n.name)), guests: new Set(data.vms.map((v) => v.id)) };
  if (startedBy === session.username) return { full: true, ...view };
  const perms = await pve.get<Record<string, Record<string, number>>>("/access/permissions?path=%2F", session.ticket).catch((): Record<string, Record<string, number>> => ({}));
  return { full: canChangeCluster(perms), ...view };
}

async function snapshotFixFor(node: string, path: string, ticket: string): Promise<string[]> {
  const [config, storages] = await Promise.all([pve.get<RawConfig>(`${path}/config`, ticket), pve.get<{ storage: string; type?: string }[]>(`/nodes/${encodeURIComponent(node)}/storage`, ticket)]);
  return snapshotFix(config as Parameters<typeof snapshotFix>[0], Object.fromEntries(storages.map((s) => [s.storage, s.type ?? ""])));
}

async function snapshotMovesFor(node: string, path: string, type: "qemu" | "lxc", ticket: string): Promise<string[]> {
  const [config, storages] = await Promise.all([pve.get<RawConfig>(`${path}/config`, ticket), pve.get<{ storage: string; type?: string }[]>(`/nodes/${encodeURIComponent(node)}/storage`, ticket)]);
  return snapshotMoves(type, config as Parameters<typeof snapshotMoves>[1], Object.fromEntries(storages.map((s) => [s.storage, s.type ?? ""])));
}

/** Whether a storage keeps VM disks as files, from the node's own list, which only shows what the person can use. */
async function keepsFiles(node: string, storage: string, ticket: string): Promise<boolean> {
  const list = await pve.get<{ storage: string; type?: string }[]>(`/nodes/${encodeURIComponent(node)}/storage`, ticket);
  return FILE_STORAGE.has(list.find((s) => s.storage === storage)?.type ?? "");
}

/**
 * Nodes → Add a node (ADR 0047). Refused while anything else is changing the cluster (R5); the node list it adds to is
 * this process's own, so the new node is used at once, and saved where BossMox owns the list.
 */
const addNode = createAddNode({
  pve,
  probe,
  call: pinnedCall,
  verifies: (host, port, ca) =>
    new Promise((resolve) => {
      const socket = tls.connect({ ...tlsTarget(host), port, ca, timeout: 8000 }, () => {
        socket.destroy();
        resolve(socket.authorized);
      });
      socket.once("error", () => resolve(false));
      socket.once("timeout", () => resolve(false));
    }),
  busy: () => {
    const other = jobs.busy();
    if (other) return other;
    const node = nodeUpgrade.running();
    if (node) return `${node} is being upgraded.`;
    if (upgradeSources.busy()) return "BossMox is changing a node's update sources.";
    if (heartbeat.job()?.running) return "BossMox is adding a backup heartbeat link.";
    return removeNode.running() ?? shutdownAll.running() ?? several.running();
  },
  nodeList: () => ({ urls: config.pveUrls, tlsName: config.pveTlsName }),
  addToList: (url) => {
    // Two adds of one node at once (Health and a join) mustn't list it twice (review 0.3.4 G L3).
    if (!config.pveUrls.some((u) => u.origin === url.origin)) config.pveUrls.push(url);
  },
  ownsList: listOwnedBySettings,
  saveList: (urls) => updateSettings(process.env, { PVE_URL: urls }),
  audit: (event, who, detail) => audit(event, who, "settings", detail),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
});

/**
 * Nodes → Remove from the cluster (ADR 0048). Refused while anything else is changing the cluster (R5). Its record and
 * the configs of guests lost with a node sit beside BossMox's settings.
 */
const REMOVE_FILE = path.join(path.dirname(settingsPath(process.env)), "remove-node.json");
const LOST_FILE = path.join(path.dirname(settingsPath(process.env)), "removed-guests.json");
const removeNode = createRemoveNode({
  pve,
  console: (node, session, line) => rootConsole(node, session, line),
  answers: (host, port) =>
    probe(host, port).then(
      () => true,
      () => false,
    ),
  busy: () => {
    const other = jobs.busy();
    if (other) return other;
    const node = nodeUpgrade.running();
    if (node) return `${node} is being upgraded.`;
    if (upgradeSources.busy()) return "BossMox is changing a node's update sources.";
    if (heartbeat.job()?.running) return "BossMox is adding a backup heartbeat link.";
    return addNode.running() ?? shutdownAll.running() ?? several.running();
  },
  nodeList: () => ({ urls: config.pveUrls }),
  dropFromList: (host) => {
    const i = config.pveUrls.findIndex((u) => u.hostname.replace(/^\[|\]$/g, "") === host);
    if (i >= 0) config.pveUrls.splice(i, 1);
    pve.listChanged();
  },
  ownsList: listOwnedBySettings,
  saveList: (urls) => updateSettings(process.env, { PVE_URL: urls }),
  forgetNode: (node) => jobs.forgetNode(node),
  load: () => readRemoveRecord(REMOVE_FILE),
  save: (r) => writeJsonAtomic(REMOVE_FILE, r),
  keepLost: (node, at, lost) => keepLostIn(LOST_FILE, node, at, lost),
  audit: (event, who, detail) => audit(event, who, "settings", detail),
  now: () => Date.now(),
});

/**
 * Nodes → Shut down everything (ADR 0050). Refused while anything else is changing the cluster (R5). Its record sits
 * beside BossMox's settings, so Start them again has it when BossMox comes back with its node.
 */
const SHUTDOWN_FILE = path.join(path.dirname(settingsPath(process.env)), "shutdown.json");
const shutdownAll = createShutdownAll({
  pve,
  busy: () => {
    const other = jobs.busy();
    if (other) return other;
    const node = nodeUpgrade.running();
    if (node) return `${node} is being upgraded.`;
    if (upgradeSources.busy()) return "BossMox is changing a node's update sources.";
    if (heartbeat.job()?.running) return "BossMox is adding a backup heartbeat link.";
    return addNode.running() ?? removeNode.running() ?? several.running();
  },
  restoreHeld: () => removeNode.holdsHa(),
  macs: ownMacs,
  listHosts: () => config.pveUrls.map((u) => u.hostname),
  lookup: async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address),
  offOnPurpose: async (ticket) => new Set((await jobs.downOnPurpose(ticket)).keys()),
  load: () => readShutdownRecord(SHUTDOWN_FILE),
  save: (r) => writeJsonAtomic(SHUTDOWN_FILE, r),
  audit: (event, who, detail) => audit(event, who, "settings", detail),
  now: () => Date.now(),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
});

/** What the action modules get from the server (review #61). The preferences live here, so they're read and set through it. */
const actionContext = {
  pve,
  jobs,
  several,
  clusterChanging,
  addNode,
  removeNode,
  shutdownAll,
  heartbeat,
  ha,
  haRules,
  tieBreaker,
  alerts,
  email,
  alertLink,
  upgradeReady,
  upgradeFixes,
  upgradeSources,
  nodeUpgrade,
  updates,
  preferences: () => preferences,
  setPreferences: (next: Preferences) => {
    preferences = next;
  },
  bumpEpoch: () => {
    preferencesEpoch += 1;
  },
  preferencesFile: PREFERENCES_FILE,
  audit,
  finishTask,
  guestPath,
  guestRefs,
  keepsFiles,
  kindOf,
  loadOverview,
  nodeDisks,
  overview,
  ownAddresses,
  keepOwnAddress: async (session: Session, confirmed: number) => {
    // Only offered while the VM takes its address from DHCP; a direct request can't skip that (review 0.3.3 L3).
    if (ownAddressFromDhcp() !== true) throw new HttpError(400, "BossMox's address doesn't come from DHCP here, so there's nothing to keep.");
    const net = ownNet();
    if (typeof net === "string") throw new HttpError(400, net);
    const view = await keepAddress(pve, session, net, confirmed, (v) =>
      // Recorded as soon as Proxmox holds the change, naming the VM and what was written (L2).
      audit("keep-address-written", session.username, "server", { node: v.vm.node, guest: v.vm.id, ipconfig: v.ipconfig }),
    );
    healthCache.delete(session);
    return addressState(view);
  },
  part,
  readOptions,
  rule,
  seesAllGuests,
  snapshotFixFor,
  snapshotName,
  storageMapFor,
  usesStorageNames,
  withConfig,
};
export type ActionContext = typeof actionContext;

/** Everything BossMox can change on Proxmox is listed in src/actions. There is no general pass-through. */
const ACTIONS: Record<string, Action> = {
  ...clusterActions(actionContext),
  ...guestActions(actionContext),
  ...storageActions(actionContext),
  ...backupActions(actionContext),
  ...objectActions(actionContext),
  ...vmToolActions(actionContext),
  ...replicationActions(actionContext),
};

async function openNodeTerminal(res: http.ServerResponse, name: string, session: Session, form: Record<string, string>) {
  const proxy = await pve.post<TermProxy>(`/nodes/${encodeURIComponent(name)}/termproxy`, session, form);
  return json(res, 200, { terminal: terminals.prepare(name, session, proxy, { outputCounts: form.cmd === "upgrade" }) });
}

async function openConsole(res: http.ServerResponse, body: Record<string, unknown>, session: Session) {
  const name = text(body.server, 64);
  if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
  const { path } = guestPath(name, body);
  // A VM's serial port (0.3.8) is a text console, like a container's.
  // A serial port named at all has to be a real one: a bad name is refused, not opened as the screen (review 0.3.8).
  if (body.serial !== undefined) {
    const serial = typeof body.serial === "string" ? body.serial : "";
    if (!/^serial[0-3]$/.test(serial) || body.type === "lxc") return json(res, 400, { error: "That request isn't valid." });
    const running = await pve.get<RawConfig>(`${path}/config?current=1`, session.ticket);
    if (running[serial] === undefined) return json(res, 409, { error: `${serial} is waiting for the VM's next start. Shut it down and start it, then open its console.` });
    const proxy = await pve.post<TermProxy>(`${path}/termproxy`, session, { serial });
    return json(res, 200, { terminal: terminals.prepare(name, session, proxy, { path }) });
  }
  if (body.type === "lxc") {
    const proxy = await pve.post<TermProxy>(`${path}/termproxy`, session);
    return json(res, 200, { terminal: terminals.prepare(name, session, proxy, { path }) });
  }
  // The VNC ticket is the one Proxmox secret the browser sees: noVNC needs it as the screen's password. It works
  // only with this session's cookie, for this VM, and expires in seconds.
  const proxy = await pve.post<TermProxy>(`${path}/vncproxy`, session, { websocket: "1" });
  return json(res, 200, { screen: terminals.prepare(name, session, proxy, { path, raw: true }), password: proxy.ticket });
}

/**
 * Answers a Proxmox refusal the same way for every write: no permission, signed out (which ends the BossMox session
 * too), or Proxmox's reason in plain words. Returns false for anything else, which the caller rethrows.
 */
function answerPveError(res: http.ServerResponse, sessionId: string | undefined, err: unknown) {
  if (!(err instanceof PveError)) return false;
  if (err.status === 403) return json(res, 403, { error: "Your Proxmox account doesn't have permission to do that." });
  if (err.status === 401) {
    sessions.end(sessionId);
    return json(res, 401, { error: "Sign in to continue." });
  }
  if (err.reason) {
    const plain = plainError(err.reason);
    return json(res, 400, { error: plain === err.reason.trim() ? `Proxmox refused: ${plain}` : plain });
  }
  return false;
}

async function runAction(req: http.IncomingMessage, res: http.ServerResponse, action: string) {
  // The body comes first. A slow upload shouldn't leave a checked session in hand while it's signed out.
  const body = await readJson(req);
  const id = cookieId(req);
  const session = await sessions.get(id);
  if (!session) return json(res, 401, { error: "Sign in to continue." });
  try {
    if (action === "guest-console") {
      audit("console", session.username, addressOf(req), { node: text(body.server, 64), guest: text(body.guest, 12), ...(body.serial !== undefined ? { serial: text(body.serial, 8) } : {}) });
      return await openConsole(res, body, session);
    }
    if (action === "guest-spice") {
      // The file carries a one-time ticket: it goes to the page and nowhere else, never into a log.
      audit("spice", session.username, addressOf(req), { node: text(body.server, 64), guest: text(body.guest, 12) });
      return await openSpice(res, body, session);
    }
    const name = text(body.server, 64);
    if (action === "install-updates" || action === "node-console") {
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      if (action === "install-updates") {
        // Proxmox's own updater would carry out a major upgrade just the same (ADR 0039).
        const mismatch = releaseMismatch(name, await pve.get<RawRepositories>(`/nodes/${encodeURIComponent(name)}/apt/repositories`, session.ticket).catch(() => null));
        if (mismatch) return json(res, 400, { error: mismatch });
      }
      audit(action === "install-updates" ? "updater" : "console", session.username, addressOf(req), { node: name });
      return await openNodeTerminal(res, name, session, action === "install-updates" ? { cmd: "upgrade" } : {});
    }
    const run = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
    if (!run) return json(res, 404, { error: "BossMox doesn't have that action." });
    if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
    const task = await run(name, session, body, addressOf(req));
    // No task means it's already done, so nothing else will clear the old view of it.
    if (!task) cache.delete(session);
    // A run is recorded by what it is, not the node the request happened to name (review 0.3.2).
    const runDetail =
      action === "run-start"
        ? {
            kind: text(body.kind, 12),
            ...(text(body.only, 64) ? { only: text(body.only, 64) } : {}),
            ...(body.keepFreePct !== undefined ? { keep: Number(body.keepFreePct) } : {}),
            // Only that root's password was typed, never the password itself (R13).
            ...(body.rootPassword !== undefined ? { root: "this-run" } : {}),
          }
        : {};
    audit(action, session.username, addressOf(req), {
      // A shutdown names its node in the request: the audit says which one went off (review 0.3.3 S L6).
      node: action === "run-start" ? text(body.only, 64) || (body.kind === "shutdown" ? name : "cluster") : name,
      ...runDetail,
      ...(text(body.guest, 12) ? { guest: text(body.guest, 12) } : {}),
      // Which mapping, and which device on a VM (review 0.3.7): the request's own values, already checked by the action.
      ...(action.startsWith("object-")
        ? {
            kind: text(body.kind, 24),
            // An add takes its name from values, the only place the action reads it; a top-level id there is ignored.
            id: action === "object-add" ? (body.values && typeof body.values === "object" ? text((body.values as Record<string, unknown>).id, 64) : "") : text(body.id, 64),
          }
        : {}),
      ...(action === "device-add" ? { bus: text(body.bus, 4), mapping: text(body.mapping, 64) } : {}),
      ...(action === "device-remove" ? { slot: text(body.slot, 12) } : {}),
      // Every VM tool (0.3.8): which slot, and the kind, bus or what where the action has one.
      ...(VM_TOOLS.has(action) ? vmToolAudit(action, body) : {}),
      // An add's job ID is the server's to pick, so the request's isn't logged (review 0.3.8).
      ...(action.startsWith("replication-")
        ? { ...(action === "replication-add" ? {} : { job: text(body.job, 24) }), ...(action === "replication-add" && text(body.target, 64) ? { target: text(body.target, 64) } : {}) }
        : {}),
      // Whose password was reset, never the password.
      ...(action === "guest-password" ? { account: text(body.username, 64) } : {}),
      // Several at once names what and which guests (ADR 0055).
      ...(action === "several-start" && Array.isArray(body.guests) ? { what: text(body.what, 16), guests: body.guests.slice(0, 200).map(Number).join(",") } : {}),
    });
    return json(res, 200, { task });
  } catch (err) {
    // A bus change that detached the disk but couldn't attach it changed the VM: that is recorded too (review 0.3.8).
    const detached = (err instanceof HttpError && err.status === 502) || (err instanceof PveError && (err as { detached?: boolean }).detached === true);
    if (action === "disk-bus" && detached) {
      cache.delete(session);
      audit("disk-bus", session.username, addressOf(req), { node: text(body.server, 64), guest: text(body.guest, 12), ...vmToolAudit(action, body), result: "detached-only" });
    }
    if (answerPveError(res, id, err) === false) throw err;
  }
}

const stripPort = hostName;
const hostAllowed = (header = "") => config.allowedHosts.has(stripPort(header));

/** Only this app's own pages can post here: browsers won't add this header across sites without permission. */
function sameSite(req: http.IncomingMessage): boolean {
  if (req.headers["x-bossmox"] !== "1") return false;
  const origin = req.headers.origin;
  // Browsers always send Origin on these requests, so a request without one isn't coming from a web page.
  if (!origin) return true;
  return sameOrigin(origin, req.headers.host, secureCookie, proxiedNames);
}

function cookieId(req: http.IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === COOKIE) return v;
  }
  return undefined;
}
function setCookie(id: string, maxAge: number): Record<string, string> {
  return { "Set-Cookie": `${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureCookie ? "; Secure" : ""}` };
}

const readJson = (req: http.IncomingMessage) => readJsonBody(req, { maxBytes: MAX_BODY, waitMs: BODY_WAIT_MS });

/** Who did what, for anyone looking into an incident. Names and addresses only, never tickets, passwords or request bodies. */
const VM_TOOLS = new Set([
  "device-change",
  "disk-detach",
  "disk-attach",
  "disk-bus",
  "disc-drive-add",
  "disc-drive-remove",
  "firmware-add",
  "firmware-remove",
  "serial-add",
  "serial-remove",
  "folder-add",
  "folder-remove",
]);

function audit(event: string, who: string, address: string, fields: Record<string, string | number> = {}) {
  console.log(auditLine(new Date(), event, who, address, fields));
}
let lastLockoutLog = 0;
const INBOUND_MAX_BODY = 64 * 1024;
const lastInboundLog = new Map<string, number>();
/** A refused alert, at most one line per address every 10 seconds: anyone can knock on this route. */
function auditInbound(address: string, status: number) {
  const at = Date.now();
  if (at - (lastInboundLog.get(address) ?? 0) < 10_000) return;
  if (lastInboundLog.size > 1000) lastInboundLog.clear();
  lastInboundLog.set(address, at);
  audit("alert-refused", "proxmox", address, { status });
}
/** A lockout can be hammered, and one line every 10 seconds says all it needs to without filling a small disk. */
function auditRefused(event: string, who: string, address: string, status: number) {
  if (status === 429) {
    if (Date.now() - lastLockoutLog < 10000) return;
    lastLockoutLog = Date.now();
  }
  audit(event, who, address, { status });
}
function addressOf(req: http.IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  return clientAddress(req.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.join(",") : forwarded, config.trustedProxies);
}

function finishLogin(res: http.ServerResponse, out: LoginOutcome, address: string) {
  if (out.kind === "code") return json(res, 200, { needsCode: true, challenge: out.id });
  audit("sign-in", out.username, address);
  return json(res, 200, { username: out.username }, setCookie(out.id, 12 * 60 * 60));
}

/**
 * A POST because SMB needs a password. Proxmox's own scan takes it in the address, which lands in that node's
 * access log, but only root can read that log, and root can already read the saved storage passwords.
 */
async function scanShares(req: http.IncomingMessage, res: http.ServerResponse) {
  const body = await readJson(req);
  const id = cookieId(req);
  const session = await sessions.get(id);
  if (!session) return json(res, 401, { error: "Sign in to continue." });
  const name = text(body.server, 64);
  const host = text(body.host, 253);
  const kind = text(body.kind, 8);
  if (!NODE_NAME.test(name) || !hostIsValid(host) || (kind !== "nfs" && kind !== "smb")) return json(res, 400, { error: "That address isn't valid." });
  const base = `/nodes/${encodeURIComponent(name)}/scan`;
  const query = new URLSearchParams({ server: host });
  if (text(body.username, 64)) query.set("username", text(body.username, 64));
  if (text(body.password, 256)) query.set("password", text(body.password, 256));
  if (text(body.domain, 64)) query.set("domain", text(body.domain, 64));
  try {
    if (kind === "nfs") {
      const found = await pve.get<{ path: string }[]>(`${base}/nfs?${query}`, session.ticket);
      return json(res, 200, { shares: found.map((f) => f.path) });
    }
    const found = await pve.get<{ share: string }[]>(`${base}/cifs?${query}`, session.ticket);
    return json(res, 200, { shares: found.map((f) => f.share).filter((s) => !s.endsWith("$")) });
  } catch (err) {
    // Signed out is answered like any other action (#53). Any other refusal means nothing was found there.
    if (err instanceof PveError && err.status === 401) return answerPveError(res, id, err);
    if (err instanceof PveError) return json(res, 200, { shares: null });
    throw err;
  }
}

/** The one POST that isn't JSON: a file, passed straight through to Proxmox as it arrives. */
async function upload(req: http.IncomingMessage, res: http.ServerResponse) {
  const id = cookieId(req);
  const session = await sessions.get(id);
  if (!session) return json(res, 401, { error: "Sign in to continue." });
  const params = new URL(req.url ?? "/", "http://local").searchParams;
  const name = params.get("server") ?? "";
  const storage = params.get("storage") ?? "";
  const filename = params.get("filename") ?? "";
  const size = Number(req.headers["content-length"]);
  if (!NODE_NAME.test(name) || !STORAGE.test(storage)) return json(res, 400, { error: "That upload isn't valid." });
  if (!UPLOAD_NAME.test(filename)) return json(res, 400, { error: "That has to be an .iso or .img file, with a plain file name." });
  if (!Number.isInteger(size) || size < 1 || size > MAX_UPLOAD) return json(res, 400, { error: "That file is too large." });
  audit("upload", session.username, addressOf(req), { node: name, storage, file: filename, bytes: size });
  try {
    const task = await pve.upload(`/nodes/${encodeURIComponent(name)}/storage/${encodeURIComponent(storage)}/upload`, session, { content: "iso" }, { name: filename, size, stream: req });
    return json(res, 200, { task });
  } catch (err) {
    // An expired sign-in ends the session here too, instead of a 502 that leaves it looking alive (#53).
    if (answerPveError(res, id, err) === false) throw err;
  }
}

async function handlePost(req: http.IncomingMessage, res: http.ServerResponse, route: string) {
  if (!sameSite(req)) return json(res, 403, { error: "This request didn't come from BossMox." });
  const address = addressOf(req);
  if (route === "/api/login") {
    const body = await readJson(req);
    const user = text(body.username, 128);
    const realm = text(body.realm, 64);
    const password = text(body.password, 512);
    if (!user || !realm || !password) return json(res, 400, { error: "Enter your username and password." });
    if (!/^[\w.@+-]+$/.test(user) || !/^[\w.-]+$/.test(realm)) return json(res, 401, { error: "Wrong username or password." });
    try {
      return finishLogin(res, await sessions.login(`${user}@${realm}`, password, address), address);
    } catch (err) {
      if (err instanceof AuthError) auditRefused("sign-in-refused", `${user}@${realm}`, address, err.status);
      throw err;
    }
  }
  if (route === "/api/login/code") {
    const body = await readJson(req);
    const code = text(body.code, 32).replace(/\s/g, "");
    const challenge = text(body.challenge, 128);
    if (!/^\d{6,8}$/.test(code) || !challenge) return json(res, 400, { error: "Enter the code from your authenticator app." });
    try {
      return finishLogin(res, await sessions.submitCode(challenge, code, address), address);
    } catch (err) {
      if (err instanceof AuthError) auditRefused("code-refused", "unknown", address, err.status);
      throw err;
    }
  }
  if (route === "/api/logout") {
    audit("sign-out", sessions.end(cookieId(req)) ?? "unknown", address);
    return json(res, 200, { ok: true }, setCookie("", 0));
  }
  if (route === "/api/upload") return upload(req, res);
  if (route === "/api/storage-scan") return scanShares(req, res);
  if (route.startsWith("/api/action/")) return runAction(req, res, route.slice("/api/action/".length));
  return json(res, 404, { error: "Not found." });
}

/** What the GET routes get from the server (review #61). */
const routeContext = {
  several,
  addNode,
  removeNode,
  shutdownAll,
  ownAddressFor,
  ownAddressFromDhcp,
  FULL_LOG,
  HEALTH_CACHE_MS,
  VERSION,
  cache,
  guestPath,
  alerts,
  email,
  healthCache,
  ha,
  heartbeat,
  jobs,
  tieBreaker,
  json,
  loadBackups,
  loadCreatePlan,
  loadHealth,
  loadNetwork,
  loadRecommended,
  loadRestorePlan,
  loadServerDetail,
  loadStorageMap,
  nodeDisks,
  overview,
  pve,
  snapshotFixFor,
  snapshotMovesFor,
  updateView,
  proxmoxNotice,
  upgradeReady,
  upgradeFixes,
  upgradeSources,
  nodeUpgrade,
  viewerOf,
  help: HELP,
  epoch: () => preferencesEpoch,
};
export type RouteContext = typeof routeContext;
const GET_ROUTES = getRoutes(routeContext);

const handler: http.RequestListener = async (req, res) => {
  try {
    if (!hostAllowed(req.headers.host)) {
      return json(res, 403, { error: "This host name isn't allowed. Add it to BOSSMOX_ALLOWED_HOSTS." });
    }
    // A target that can't be read as a path ("//") is the client's mistake, not Proxmox's: 400, not 502.
    const route = requestPath(req.url);
    if (route === null) return json(res, 400, { error: "That address isn't valid." });
    // Proxmox's webhook, not a browser: no cookie and no BossMox header. Its own key and address check it (ADR 0040).
    if (req.method === "POST" && route === INBOUND_PATH) {
      const from = addressOf(req);
      // Proxmox's backup reports can run long, so this route takes more than the pages' 8 KB.
      const body = await readJsonBody(req, { maxBytes: INBOUND_MAX_BODY, waitMs: BODY_WAIT_MS }).catch((err: Error) => {
        auditInbound(from, err instanceof HttpError ? err.status : 400);
        throw err;
      });
      const auth = req.headers.authorization;
      const r = await alertLink.receive(Array.isArray(auth) ? auth[0] : auth, from, body);
      if (r.status !== 200) auditInbound(from, r.status);
      return json(res, r.status, r.error ? { error: r.error } : { ok: true });
    }
    if (req.method === "POST") return await handlePost(req, res, route);
    if (req.method !== "GET") return json(res, 405, { error: "That method isn't allowed." });
    if (route === "/healthz") return json(res, 200, { ok: true });
    if (route === "/api/login-info") {
      return json(res, 200, { realms: await realms() });
    }
    if (Object.hasOwn(GET_ROUTES, route)) {
      const id = cookieId(req);
      const session = await sessions.get(id);
      if (!session) return json(res, 401, { error: "Sign in to continue." });
      try {
        const params = new URL(req.url ?? "/", "http://local").searchParams;
        return await (GET_ROUTES[route] as GetRoute)(route, session, params, req, res);
      } catch (err) {
        if (err instanceof PveError && err.status === 401) {
          sessions.end(id);
          return json(res, 401, { error: "Sign in to continue." });
        }
        throw err;
      }
    }
    const file = STATIC[route];
    if (!file) return json(res, 404, { error: "Not found." });
    if (consoleFromElsewhere(route, req.url, req.headers["sec-fetch-site"])) {
      res.writeHead(303, { ...HEADERS, Location: "/", "Cache-Control": "no-store" });
      return res.end();
    }
    return send(res, 200, file[1], await readFile(path.join(PUBLIC, file[0])));
  } catch (err) {
    if (err instanceof HttpError) return json(res, err.status, { error: err.message });
    // The detail can name internal addresses, and some of these routes are open to anyone, so it stays in the log.
    console.error("Request failed:", err instanceof Error ? err.message : err);
    return json(res, 502, { error: "BossMox couldn't get an answer from Proxmox." });
  }
};

const serving = config.tls ? "https" : "http";
const server = config.tls ? https.createServer(config.tls, handler) : http.createServer(handler);
// OpenSSL holds its own copy now, so this one doesn't need to stay in ordinary memory.
config.tls?.key.fill(0);
delete config.tls;

// Node's default would cut off a big ISO upload after 5 minutes. Other requests' bodies have their own limit (readJson).
server.requestTimeout = 6 * 60 * 60 * 1000;

server.on("upgrade", async (req, socket, head) => {
  // Without this, a client dropping the connection during the checks below could take the whole process down.
  socket.on("error", () => socket.destroy());
  const refuse = () => {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
  };
  try {
    const url = new URL(req.url ?? "/", "http://local");
    const origin = req.headers.origin ?? "";
    // Browsers don't apply same-origin rules to WebSockets, so the Origin check here is required.
    if (url.pathname !== "/api/terminal" || !hostAllowed(req.headers.host) || !origin || !sameOrigin(origin, req.headers.host, secureCookie, proxiedNames)) return refuse();
    const session = await sessions.get(cookieId(req));
    const term = session && terminals.claim(url.searchParams.get("id") ?? "", session);
    if (!term) return refuse();
    terminals.connect(req, socket, head, term);
  } catch {
    refuse();
  }
});
if (config.allowHttp && !config.behindProxy && !config.tlsConfigured && config.host !== "127.0.0.1") {
  console.warn("WARNING: BOSSMOX_ALLOW_HTTP is on and BossMox is listening beyond this machine. Unless only this machine can reach the port, passwords travel in the clear.");
}
if (config.behindProxy && config.trustedProxies.size === 0) {
  console.warn("BOSSMOX_BEHIND_HTTPS_PROXY is on but BOSSMOX_TRUSTED_PROXY isn't set, so every visitor looks like one address and a few failed sign-ins lock everyone out.");
}
server.listen(config.port, config.host, () => {
  console.log(`BossMox is running at ${serving}://${config.host}:${config.port}`);
});
