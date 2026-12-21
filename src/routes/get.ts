/**
 * Every signed-in GET route, by name (review #61). The server checks the sign-in first and passes the session; a
 * route that isn't listed here doesn't exist. Moved out of server.ts's if-chain, which listed each one twice.
 */
import { HELP_TOPICS } from "../help.js";
import { readHistory, readStatus } from "../ha-status.js";
import type http from "node:http";
import { advancedForm } from "../guest-advanced.js";
import { deviceForm } from "../device-options.js";
import { busDrops } from "../vm-devices.js";
import { agentInside } from "../guest-agent.js";
import { nodeDevices, objectForm, objectType, objectView } from "../objects.js";
import { waitingChanges } from "../guest-settings.js";
import { PVE_SCHEMA } from "../pve-schema.js";
import { buildStorageList, setupPlan, deviceIsValid, StorageError, type RawStorageConfig } from "../storage.js";
import { HardwareError, pickAddresses } from "../hardware.js";
import { PveError } from "../pve.js";
import { awaySince, jobFor, stillAway } from "../moves.js";
import { runFor } from "../run.js";
import { buildUsage, RANGES, type Range, type RawPoint } from "../usage.js";
import { NODE_NAME, UPID } from "../checks.js";
import { maskCloudInit } from "../hardware.js";
import { JOB, jobsFor, replicationPlan, SCHEDULES, type RawJob, type RawStatus } from "../replication.js";
import { KEEP_FREE_CHOICES } from "../preferences.js";
import { moveLimitMb } from "../recommended.js";
import { buildMovePlan, buildRebootPlan, buildTaskLog, section, taskView, type RawBackupStorage, type RawMovePrecondition, type RawTask, type RawTaskStatus } from "../server-detail.js";
import type { Session } from "../auth.js";
import type { RawStorage, RouteContext } from "../server.js";

export type GetRoute = (route: string, session: Session, params: URLSearchParams, req: http.IncomingMessage, res: http.ServerResponse) => Promise<unknown>;

export function getRoutes(c: RouteContext): Record<string, GetRoute> {
  const {
    FULL_LOG,
    HEALTH_CACHE_MS,
    VERSION,
    cache,
    guestPath,
    healthCache,
    jobs,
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
    viewerOf,
    help,
  } = c;
  const routes: Record<string, GetRoute> = {
    // Every article at once: the page never names a file, so nothing in a request reaches the disk (ADR 0044).
    // The topics come with the articles, each listing only the articles this copy has (ADR 0052).
    "/api/help": async (_route, _session, _params, _req, res) =>
      json(res, 200, { articles: help, topics: HELP_TOPICS.map((t) => ({ id: t.id, title: t.title, keys: t.keys.filter((k) => Object.hasOwn(help, k)) })).filter((t) => t.keys.length) }),
    "/api/task": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      const upid = params.get("task") ?? "";
      // A single HA move BossMox follows itself (review 0.3.3 G M3): the same shape as a task, for the same window.
      if (/^bossmox-move-[a-z0-9]+-\d+$/.test(upid)) {
        const view = jobs.singleMove(session, upid);
        if (view?.finished) cache.delete(session);
        return view ? json(res, 200, view) : json(res, 404, { error: "BossMox doesn't know that move." });
      }
      if (!NODE_NAME.test(name) || !UPID.test(upid)) return json(res, 400, { error: "That task isn't valid." });
      const base = `/nodes/${encodeURIComponent(name)}/tasks/${encodeURIComponent(upid)}`;
      // The whole log is only for someone reading it. Following a running task needs just the end.
      const lines = params.get("full") === "1" ? FULL_LOG : 1000;
      const [status, log] = await Promise.all([pve.get<RawTaskStatus>(`${base}/status`, session.ticket), pve.get<{ n?: number; t?: string }[]>(`${base}/log?limit=${lines}`, session.ticket)]);
      const view = taskView(status, log, lines === FULL_LOG ? FULL_LOG : 200);
      // What the task changed should show right away, not after the cache runs out.
      if (view.finished) cache.delete(session);
      return json(res, 200, view);
    },
    "/api/move-plan": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      const id = params.get("guest") ?? "";
      const type = params.get("type");
      if (!NODE_NAME.test(name) || !/^\d+$/.test(id) || (type !== "qemu" && type !== "lxc")) return json(res, 400, { error: "That move request isn't valid." });
      const data = await overview(session);
      const nodes = data.nodes.filter((n) => n.online).map((n) => n.name);
      const raw = type === "qemu" ? await pve.get<RawMovePrecondition>(`/nodes/${encodeURIComponent(name)}/qemu/${id}/migrate`, session.ticket) : {};
      const running = data.vms.find((v) => v.id === Number(id))?.running ?? false;
      return json(res, 200, buildMovePlan(type, name, nodes, raw, running));
    },
    "/api/rolling-plan": async (_route, session, _params, _req, res) => {
      return json(res, 200, await jobs.loadRollingPlan(session.ticket));
    },
    "/api/backups": async (_route, session, _params, _req, res) => {
      return json(res, 200, await loadBackups(session.ticket));
    },
    "/api/ha": async (_route, session, params, _req, res) => {
      const id = Number(params.get("id") ?? "");
      if (params.has("id")) {
        if (!Number.isInteger(id) || id < 1) return json(res, 400, { error: "That guest isn't valid." });
        return json(res, 200, await c.ha.check(session, id));
      }
      return json(res, 200, { guests: await c.ha.list(session.ticket) });
    },
    // The High availability app (ADR 0057): HA's status, guests and rules in one read.
    "/api/ha-status": async (_route, session, _params, _req, res) => json(res, 200, await readStatus(pve, session.ticket)),
    // What HA did: 7 days for the app, the last day for one guest's notice.
    "/api/ha-history": async (_route, session, params, _req, res) => {
      const raw = params.get("id");
      const id = raw === null ? undefined : Number(raw);
      if (id !== undefined && (!Number.isInteger(id) || id < 1)) return json(res, 400, { error: "That guest isn't valid." });
      const days = id === undefined ? 7 : 1;
      return json(res, 200, await readHistory(pve, session.ticket, Date.now() / 1000 - days * 86400, id));
    },
    "/api/alerts": async (_route, session, _params, _req, res) => json(res, 200, await c.alerts.view(session)),
    // Only root@pam can run the checker, and its findings name storage and guests, so only root@pam sees them.
    "/api/upgrade": async (_route, session, _params, _req, res) =>
      session.username === "root@pam"
        ? json(res, 200, { ...c.upgradeReady.view(), fixes: c.upgradeFixes.last(), sources: c.upgradeSources.view(), upgrades: c.nodeUpgrade.view(), now: Date.now() })
        : json(res, 403, { error: "Only root@pam can check the upgrade, because the checker runs in each node's root console." }),
    "/api/email": async (_route, session, _params, _req, res) => json(res, 200, c.email.view({ username: session.username, canChange: await c.alerts.canChange(session) })),
    "/api/tiebreaker": async (_route, session, params, _req, res) => {
      // verify=1 reads pvecm status in a node's console after the person ran the setup there.
      if (params.get("verify") === "1") return json(res, 200, await c.tieBreaker.verify(session));
      const job = c.tieBreaker.job();
      return json(res, 200, { view: await c.tieBreaker.view(session), job: job && { ...job, by: job.by === session.username ? job.by : "Someone else" }, now: Date.now() });
    },
    "/api/heartbeat": async (_route, session, _params, _req, res) => {
      const job = c.heartbeat.job();
      // Who started it is a username; only that person sees it (review 2, S6).
      return json(res, 200, { view: await c.heartbeat.view(session), job: job && { ...job, by: job.by === session.username ? job.by : "Someone else" }, now: Date.now() });
    },
    // Add a node's progress (ADR 0047), and cluster nodes missing from BossMox's node list (for Health check).
    "/api/add-node": async (_route, session, _params, _req, res) => {
      const job = c.addNode.job();
      // The steps name addresses and the node list: root@pam only, like the other two (R11, review 0.3.4 S L1).
      if (session.username !== "root@pam") return json(res, 200, { job: job && { node: job.node, running: job.running, result: job.result }, unlisted: [] });
      return json(res, 200, { job: job && { ...job, by: job.by === session.username ? job.by : "Someone else" }, unlisted: await c.addNode.unlisted(session), now: Date.now() });
    },
    // Remove from the cluster's progress (ADR 0048). What was on the node is shown to root@pam only (R11).
    "/api/remove-node": async (_route, session, _params, _req, res) => {
      const job = c.removeNode.job();
      if (!job) return json(res, 200, { job: null });
      if (session.username !== "root@pam") return json(res, 200, { job: { node: job.node, running: job.running, result: job.result } });
      return json(res, 200, { job: { ...job, by: job.by === session.username ? job.by : "Someone else" }, now: Date.now() });
    },
    // Shut down everything's progress and record (ADR 0050). The guests and steps are shown to root@pam only (R11).
    "/api/shutdown": async (_route, session, _params, _req, res) => {
      const job = c.shutdownAll.job();
      if (!job) return json(res, 200, { job: null });
      const brief = { running: job.running, result: job.result, phase: job.phase, by: job.by === session.username ? job.by : "Someone else", startedAt: job.startedAt };
      if (session.username !== "root@pam") return json(res, 200, { job: brief });
      const waiting = job.result === "off" || job.result === "stopped" ? await c.shutdownAll.waitingFor(session).catch((err: Error) => err.message) : null;
      return json(res, 200, { job: { ...job, ...brief }, waiting, now: Date.now() });
    },
    "/api/recommended": async (_route, session, _params, _req, res) => {
      return json(res, 200, { settings: await loadRecommended(session) });
    },
    "/api/cpu-types": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const list = await pve.get<{ name?: string }[]>(`/nodes/${encodeURIComponent(name)}/capabilities/qemu/cpu`, session.ticket);
      return json(res, 200, { types: list.flatMap((c) => (c.name ? [c.name] : [])).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) });
    },
    "/api/objects": async (_route, session, params, _req, res) => {
      // Frame 1 (ADR 0055): any described type, with the form the page draws for it.
      const type = objectType(params.get("kind"));
      const raw = await pve.get<Record<string, unknown>[]>(type.list, session.ticket);
      return json(res, 200, { form: objectForm(type), noun: type.noun, items: raw.map((r) => objectView(type, r)) });
    },
    "/api/node-devices": async (_route, session, params, _req, res) => {
      // What a node has plugged in, for picking a device in a mapping. Hubs and bridges aren't offered.
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const bus = params.get("bus") === "pci" ? "pci" : "usb";
      const raw = await pve.get<Record<string, unknown>[]>(`/nodes/${encodeURIComponent(name)}/hardware/${bus}`, session.ticket);
      return json(res, 200, { devices: nodeDevices(bus, raw) });
    },
    "/api/several": async (_route, session, _params, _req, res) => {
      // Only the person who started it (or root) sees the names in it.
      return json(res, 200, { job: c.several.current(session) });
    },
    "/api/replication": async (_route, session, params, _req, res) => {
      // A VM's replication jobs with how each last went, whether its disks can be replicated, and where to (0.3.8).
      const name = params.get("server") ?? "";
      const guest = params.get("guest") ?? "";
      if (!NODE_NAME.test(name) || !/^\d{3,9}$/.test(guest)) return json(res, 400, { error: "That request isn't valid." });
      const t = session.ticket;
      const node = encodeURIComponent(name);
      const [config, storages, nodes, jobs, statuses] = await Promise.all([
        pve.get<Record<string, string | number>>(`/nodes/${node}/qemu/${guest}/config`, t),
        pve.get<RawStorage[]>("/storage", t),
        pve.get<{ node: string; status?: string }[]>("/nodes", t),
        pve.get<RawJob[]>("/cluster/replication", t),
        pve.get<RawStatus[]>(`/nodes/${node}/replication?guest=${guest}`, t),
      ]);
      const online = nodes.filter((n) => n.status === "online").map((n) => n.node);
      const own = jobsFor(guest, jobs, statuses);
      // Nodes it's already copied to aren't offered again (review 0.3.8).
      return json(res, 200, {
        jobs: own,
        ...replicationPlan(
          name,
          config,
          storages,
          online,
          own.map((j) => j.target ?? ""),
        ),
        schedules: SCHEDULES,
      });
    },
    "/api/cloudinit-dump": async (_route, session, params, _req, res) => {
      // What cloud-init gets: the user, network and meta parts Proxmox builds from the VM's setup (0.3.8).
      const name = params.get("server") ?? "";
      const guest = params.get("guest") ?? "";
      const part = params.get("part") ?? "";
      if (!NODE_NAME.test(name) || !/^\d{3,9}$/.test(guest) || !["user", "network", "meta"].includes(part)) return json(res, 400, { error: "That request isn't valid." });
      const text = await pve.get<string>(`/nodes/${encodeURIComponent(name)}/qemu/${guest}/cloudinit/dump?type=${part}`, session.ticket);
      return json(res, 200, { text: maskCloudInit(String(text ?? "")) });
    },
    "/api/replication-log": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      const id = params.get("job") ?? "";
      if (!NODE_NAME.test(name) || !JOB.test(id)) return json(res, 400, { error: "That request isn't valid." });
      const lines = await pve.get<{ n: number; t: string }[]>(`/nodes/${encodeURIComponent(name)}/replication/${encodeURIComponent(id)}/log?limit=500`, session.ticket);
      return json(res, 200, { lines: lines.map((l) => l.t) });
    },
    "/api/device-form": async (_route, _session, params, _req, res) => {
      // The parts of one VM device a person may change (ADR 0056), from the pinned schema. The same for everyone.
      try {
        return json(res, 200, { parts: deviceForm(params.get("kind") ?? "", params.get("slot") ?? "") });
      } catch (err) {
        if (err instanceof HardwareError) return json(res, 400, { error: err.message });
        throw err;
      }
    },
    "/api/bus-drops": async (_route, _session, params, _req, res) => {
      // The options of a disk's value another bus doesn't have, by name (review 0.3.8): said before a bus change.
      try {
        const dropped = busDrops((params.get("value") ?? "").slice(0, 2000), params.get("bus") ?? "");
        // In the words the Options form uses where it has them (round 1 L4), else Proxmox's name.
        const words = Object.fromEntries(["scsi0", "virtio0", "sata0", "ide0"].flatMap((s) => deviceForm("disk", s).map((p) => [p.name, p.words])));
        return json(res, 200, { dropped, words: dropped.map((n) => (Object.hasOwn(words, n) ? String(words[n]) : n)) });
      } catch (err) {
        if (err instanceof HardwareError) return json(res, 400, { error: err.message });
        throw err;
      }
    },
    "/api/guest-advanced": async (_route, _session, params, _req, res) => {
      // The Advanced fields for one kind of guest, from Proxmox's pinned schema (ADR 0055). The same for everyone.
      return json(res, 200, { fields: advancedForm(params.get("type") === "lxc" ? "lxc" : "qemu"), source: PVE_SCHEMA.source });
    },
    "/api/guest-waiting": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const type = params.get("type") === "lxc" ? "lxc" : "qemu";
      const { path } = guestPath(name, { guest: params.get("guest"), type });
      return json(res, 200, { waiting: waitingChanges(await pve.get<Parameters<typeof waitingChanges>[0]>(`${path}/pending`, session.ticket)) });
    },
    "/api/storage-list": async (_route, session, _params, _req, res) => {
      const [config, data] = await Promise.all([pve.get<RawStorageConfig[]>("/storage", session.ticket), overview(session)]);
      // Asked of each node directly: the cluster summary takes a while to notice a storage that was just added.
      const online = data.nodes.filter((n) => n.online).map((n) => n.name);
      const lists = await Promise.allSettled(online.map((n) => pve.get<(RawStorage & { total?: number })[]>(`/nodes/${encodeURIComponent(n)}/storage`, session.ticket)));
      const usage = online.flatMap((node, i) => {
        const r = lists[i];
        return r?.status === "fulfilled"
          ? r.value.filter((s) => s.enabled !== 0).map((s) => ({ name: s.storage, node, freeGb: (s.avail ?? 0) / 1024 ** 3, totalGb: (s.total ?? 0) / 1024 ** 3, online: s.active === 1 }))
          : [];
      });
      return json(res, 200, { list: buildStorageList(config, usage) });
    },
    "/api/health": async (_route, session, params, _req, res) => {
      const hit = healthCache.get(session);
      const fresh = params.get("again") !== "1" && hit && hit.epoch === c.epoch() && Date.now() - hit.at <= HEALTH_CACHE_MS;
      if (!fresh && !(hit?.running && hit.epoch === c.epoch())) {
        const value = loadHealth(session);
        healthCache.set(session, { at: Date.now(), value, running: true, epoch: c.epoch() });
        value
          .finally(() => {
            const now = healthCache.get(session);
            if (now?.value === value) now.running = false;
          })
          .catch(() => healthCache.delete(session));
      }
      return json(res, 200, { checks: await healthCache.get(session)!.value });
    },
    "/api/setup-plan": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const disks = await nodeDisks(name, session.ticket, await overview(session));
      try {
        const devices = (params.get("devices") ?? "").split(",").filter((d) => deviceIsValid(d));
        return json(res, 200, setupPlan(disks, devices, params.get("purpose") ?? "", params.get("name") ?? ""));
      } catch (err) {
        if (err instanceof StorageError) return json(res, 400, { error: err.message });
        throw err;
      }
    },
    "/api/usage": async (_route, session, params, _req, res) => {
      // Proxmox's own usage history, with the person's own rights: Sys.Audit for a node, VM.Audit for a guest.
      const name = params.get("server") ?? "";
      const range = params.get("range") ?? "";
      const vmid = params.get("vmid");
      const type = params.get("type");
      if (!NODE_NAME.test(name) || !(RANGES as readonly string[]).includes(range)) return json(res, 400, { error: "That usage request isn't valid." });
      if (vmid !== null && (!/^\d{1,9}$/.test(vmid) || (type !== "qemu" && type !== "lxc"))) return json(res, 400, { error: "That usage request isn't valid." });
      const base = `/nodes/${encodeURIComponent(name)}${vmid === null ? "" : `/${type}/${vmid}`}`;
      const raw = await pve.get<RawPoint[]>(`${base}/rrddata?timeframe=${range}&cf=AVERAGE`, session.ticket);
      return json(res, 200, buildUsage(Array.isArray(raw) ? raw : [], vmid === null ? "node" : "guest", range as Range));
    },
    "/api/storage-map": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      return json(res, 200, await loadStorageMap(name, session));
    },
    "/api/disks": async (route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      if (route === "/api/disks") return json(res, 200, { disks: await nodeDisks(name, session.ticket, await overview(session)) });
      const disk = params.get("disk") ?? "";
      if (!deviceIsValid(disk)) return json(res, 400, { error: "That disk isn't valid." });
      return json(res, 200, await pve.get<unknown>(`/nodes/${encodeURIComponent(name)}/disks/smart?disk=${encodeURIComponent(disk)}`, session.ticket));
    },
    "/api/disk-smart": (...a) => routes["/api/disks"]!(...a),
    "/api/tasks": async (_route, session, params, _req, res) => {
      const asked = Number(params.get("limit"));
      const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 2000) : 200;
      const data = await overview(session);
      const online = data.nodes.filter((n) => n.online).map((n) => n.name);
      const lists = await Promise.allSettled(online.map((n) => pve.get<RawTask[]>(`/nodes/${encodeURIComponent(n)}/tasks?source=all&limit=${limit}`, session.ticket)));
      const perNode = online.flatMap((node, i) => {
        const r = lists[i];
        return r?.status === "fulfilled" ? [{ node, tasks: r.value }] : [];
      });
      const unreachable = online.filter((_, i) => lists[i]?.status !== "fulfilled").concat(data.nodes.filter((n) => !n.online).map((n) => n.name));
      return json(res, 200, buildTaskLog(perNode, unreachable, data.vms, limit));
    },
    "/api/templates": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const list = await pve.get<{ template?: string; headline?: string; section?: string; package?: string }[]>(`/nodes/${encodeURIComponent(name)}/aplinfo`, session.ticket);
      return json(res, 200, { templates: list.filter((t) => t.section === "system" && t.template).map((t) => ({ template: t.template, title: t.headline || t.package || t.template })) });
    },
    "/api/guest-addresses": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const type = params.get("type") === "lxc" ? "lxc" : "qemu";
      const { path } = guestPath(name, { guest: params.get("guest"), type });
      try {
        const raw = await pve.get<unknown>(type === "lxc" ? `${path}/interfaces` : `${path}/agent/network-get-interfaces`, session.ticket);
        // The inside is asked for only when the page says its Overview is open: three more agent calls per VM otherwise.
        if (type === "lxc" || params.get("inside") !== "1") return json(res, 200, { addresses: pickAddresses(type, raw), known: true });
        // The agent answered, so the inside of the VM is asked for too; each piece may be missing.
        const [os, host, fs] = await Promise.allSettled(["get-osinfo", "get-host-name", "get-fsinfo"].map((q) => pve.get<unknown>(`${path}/agent/${q}`, session.ticket)));
        return json(res, 200, {
          addresses: pickAddresses(type, raw),
          known: true,
          inside: agentInside(os as PromiseSettledResult<unknown>, host as PromiseSettledResult<unknown>, fs as PromiseSettledResult<unknown>),
        });
      } catch (err) {
        if (err instanceof PveError && err.status !== 401) return json(res, 200, { addresses: [], known: false });
        throw err;
      }
    },
    "/api/network": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      return json(res, 200, await loadNetwork(name, session.ticket));
    },
    "/api/create-plan": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      const kind = params.get("kind");
      if (!NODE_NAME.test(name) || (kind !== "qemu" && kind !== "lxc")) return json(res, 400, { error: "That request isn't valid." });
      return json(res, 200, await loadCreatePlan(name, kind, session.ticket));
    },
    "/api/restore-plan": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      const type = params.get("type");
      if (!NODE_NAME.test(name) || (type !== "qemu" && type !== "lxc")) return json(res, 400, { error: "That request isn't valid." });
      return json(res, 200, await loadRestorePlan(name, type, session.ticket));
    },
    "/api/snapshot-support": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const { path } = guestPath(name, { guest: params.get("guest"), type: params.get("type") });
      const feature = await pve.get<{ hasFeature?: number }>(`${path}/feature?feature=snapshot`, session.ticket);
      if (feature.hasFeature === 1) return json(res, 200, { supported: true, fix: [], move: [] });
      const fix = params.get("type") === "qemu" ? await snapshotFixFor(name, path, session.ticket) : [];
      // Converting in place isn't enough: offer moving the disks that sit on storage that can't snapshot (ADR 0049).
      return json(res, 200, { supported: false, fix, move: fix.length ? [] : await snapshotMovesFor(name, path, params.get("type") === "lxc" ? "lxc" : "qemu", session.ticket) });
    },
    "/api/reboot-plan": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const base = `/nodes/${encodeURIComponent(name)}`;
      const [active, storages, evacuate] = await Promise.all([
        section(pve.get<RawTask[]>(`${base}/tasks?source=active`, session.ticket)),
        section(pve.get<RawBackupStorage[]>(`${base}/storage?content=backup`, session.ticket)),
        jobs.planEvacuation(session.ticket, name),
      ]);
      return json(res, 200, { ...buildRebootPlan(active, storages, evacuate.problems), evacuate });
    },
    // Read with the viewer's own sign-in: one that can't read the cluster's options gets nothing (ADR 0045, A8).
    // What Keep this address would write, for its confirm (#35), read with the viewer's own sign-in.
    "/api/own-address": async (_route, session, _params, _req, res) => {
      return json(res, 200, { address: c.ownAddressFromDhcp() === true ? ((await c.ownAddressFor(session)) ?? null) : null });
    },
    "/api/move-limit": async (_route, session, _params, _req, res) => {
      const options = await pve.get<{ bwlimit?: unknown }>("/cluster/options", session.ticket).catch(() => null);
      return json(res, 200, { mb: options ? moveLimitMb(options) : null });
    },
    "/api/run": async (_route, session, _params, _req, res) => {
      // The server's time, so a wait's bar counts from the server's clock, not the browser's (ADR 0051).
      return json(res, 200, { run: runFor(jobs.currentRun, await viewerOf(session, jobs.currentRun?.by)), now: Date.now() });
    },
    "/api/run-plan": async (_route, session, params, _req, res) => {
      const asked = params.get("kind");
      const kind = asked === "restart" ? "restart" : asked === "upgrade" ? "upgrade" : asked === "shutdown" ? "shutdown" : "update";
      const name = params.get("server") ?? "";
      if ((kind === "restart" || kind === "shutdown") && !NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const only = params.get("only") ?? "";
      if (only && ((kind !== "upgrade" && kind !== "update") || !NODE_NAME.test(only))) return json(res, 400, { error: "That server name isn't valid." });
      // Keep free for this run only, to see the plan with it; starting it checks the permission (ADR 0044).
      const keepAsked = params.get("keep");
      const keep = keepAsked === null ? undefined : Number(keepAsked);
      if (keep !== undefined && !KEEP_FREE_CHOICES.includes(keep)) return json(res, 400, { error: "That Keep free value isn't one of the choices." });
      return json(res, 200, await jobs.runPlan(session, kind, name, [], only, keep));
    },
    // What Restart now's confirm lists after a one-node update (review 0.3.3 N M4).
    "/api/restart-now": async (_route, session, params, _req, res) => {
      const name = params.get("server") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      return json(res, 200, await jobs.restartNowView(session, name));
    },
    "/api/moves": async (_route, session, _params, _req, res) => {
      // Only what's still where BossMox left it can go home; the rest was moved by someone since.
      const data = await overview(session);
      const where = new Map(data.vms.map((v) => [v.id, v.node]));
      // Another person's username only goes to someone who can change the whole cluster (review 2, S6).
      const admin = (await viewerOf(session, undefined)).full;
      const away = Object.fromEntries(
        Object.entries(jobs.moveRecord.away)
          .map(([node, a]) => {
            const guests = stillAway(jobs.moveRecord, node, where);
            return [node, { by: admin || a.by === session.username ? a.by : "Someone else", at: awaySince(a, guests), guests }] as const;
          })
          .filter(([, a]) => a.guests.length > 0),
      );
      // Nodes down on purpose (ADR 0045): BossMox's record, plus any node Proxmox has in maintenance that it didn't record.
      const [down, maint] = await Promise.all([jobs.downOnPurpose(session.ticket), jobs.haMaintenance(session.ticket)]);
      // Only nodes this person can see (R11, review 0.3.3 N L8, G M2).
      const sees = new Set(data.nodes.map((n) => n.name));
      const downView: Record<string, { why: string; by: string | null; at: number | null }> = {};
      for (const [node, d] of down) if (sees.has(node)) downView[node] = { why: d.why, by: admin || d.by === session.username ? d.by : "Someone else", at: d.at };
      for (const node of maint ?? []) if (sees.has(node)) downView[node] ??= { why: "maintenance", by: null, at: null };
      // Guests a restart or shutdown left off (review 0.3.3 G M5): only the ones this person can see, on nodes they see.
      const seesGuest = new Set(data.vms.map((v) => v.id));
      const leftOff: Record<string, { why: string; by: string; at: number; guests: { id: number; name: string }[] }> = {};
      for (const [node, l] of Object.entries(await jobs.leftOffNow(session.ticket))) {
        const guests = l.guests.filter((g) => seesGuest.has(g.id)).map((g) => ({ id: g.id, name: g.name }));
        if (sees.has(node) && guests.length) leftOff[node] = { why: l.why, by: admin || l.by === session.username ? l.by : "Someone else", at: l.at, guests };
      }
      return json(res, 200, { away, down: downView, leftOff, job: jobFor(jobs.moveRecord.job, await viewerOf(session, jobs.moveRecord.job?.by)) });
    },
    "/api/server": async (_route, session, params, _req, res) => {
      const name = params.get("name") ?? "";
      if (!NODE_NAME.test(name)) return json(res, 400, { error: "That server name isn't valid." });
      const detail = await loadServerDetail(name, session.ticket);
      const known = detail.summary || detail.updates || detail.services || detail.tasks;
      return known ? json(res, 200, detail) : json(res, 404, { error: "BossMox can't find that node, or your account can't see it." });
    },
    "/api/overview": async (_route, session, _params, _req, res) => {
      // Only after sign-in: the exact version tells an attacker what to try.
      return json(res, 200, { ...(await overview(session)), username: session.username, version: VERSION, update: updateView(), proxmox: c.proxmoxNotice.get(session) });
    },
  };
  return routes;
}
