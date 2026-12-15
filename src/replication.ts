/**
 * Replication (0.3.8): Proxmox copies a VM's disks to another node on a schedule, so it can be started there (by a
 * person or by HA) with at most one schedule's worth of changes lost. It works only for disks on ZFS storage that the
 * target node has too; that is checked here first, in plain words, rather than left to a Proxmox error at the first run.
 */
import { HardwareError } from "./hardware.js";
import { plainText } from "./schema-check.js";

type Config = Record<string, string | number | undefined>;

export interface RawJob {
  id: string;
  guest?: number | string;
  target?: string;
  source?: string;
  schedule?: string;
  rate?: number | string;
  comment?: string;
  disable?: number | string | boolean;
  remove_job?: string;
}
export interface RawStatus {
  id: string;
  last_sync?: number;
  next_sync?: number;
  last_try?: number;
  duration?: number;
  fail_count?: number;
  error?: string;
}
export interface RawStorage {
  storage: string;
  type?: string;
  nodes?: string;
  disable?: number | string;
}

/** The schedules offered, as Proxmox calendar events. Proxmox's own default is every 15 minutes. */
export const SCHEDULES: [string, string][] = [
  ["*/1", "Every minute"],
  ["*/5", "Every 5 minutes"],
  ["*/15", "Every 15 minutes"],
  ["*/30", "Every 30 minutes"],
  ["hourly", "Every hour"],
  ["*/2:00", "Every 2 hours"],
  ["*/6:00", "Every 6 hours"],
  ["*/12:00", "Every 12 hours"],
  ["daily", "Every day at midnight"],
];

/** A job's ID is the VM's ID, a dash and a number: 191-0. */
export const JOB = /^([1-9]\d{2,8})-(\d{1,9})$/;
// Unused disks count too (review 0.3.8, unverified that Proxmox copies them): better a warning than a failed first run.
const DISK = /^((scsi|virtio|sata|ide|unused)\d+|efidisk0|tpmstate0)$/;

/** The storages a VM's disks are on, leaving out drives and disks marked not to be replicated. */
function storagesOf(config: Config): string[] {
  const used = Object.entries(config)
    .filter(([k, v]) => DISK.test(k) && String(v).includes(":") && !String(v).includes("media=cdrom") && !/(^|,)replicate=0(,|$)/.test(String(v)))
    .map(([, v]) => String(v).split(":")[0] as string);
  return [...new Set(used)];
}

/** Whether a VM can be replicated, which of its storages aren't ZFS, and the nodes it could be copied to. */
export function replicationPlan(node: string, config: Config, storages: RawStorage[], nodes: string[], taken: readonly string[] = []) {
  const used = storagesOf(config);
  const find = (s: string) => storages.find((x) => x.storage === s);
  const notZfs = used.filter((s) => find(s)?.type !== "zfspool");
  const targets = nodes.filter(
    (n) =>
      n !== node &&
      // A node it's already copied to isn't offered again (review 0.3.8).
      !taken.includes(n) &&
      used.every((s) => {
        const st = find(s);
        return st && String(st.disable ?? "0") !== "1" && (!st.nodes || st.nodes.split(",").includes(n));
      }),
  );
  return { ready: used.length > 0 && !notZfs.length, noDisks: !used.length, notZfs, targets };
}

/** 2001-09-09: any real time Proxmox gives is after it. */
const EPOCH = 1_000_000_000;

const ownJob = (guest: string, j: RawJob) => String(j.guest ?? JOB.exec(j.id)?.[1] ?? "") === guest;

/** A VM's jobs with how each last went. */
export function jobsFor(guest: string, jobs: RawJob[], statuses: RawStatus[]) {
  return jobs
    .filter((j) => ownJob(guest, j))
    .map((j) => {
      const s = statuses.find((x) => x.id === j.id);
      return {
        id: j.id,
        target: j.target ?? "",
        schedule: j.schedule ?? "*/15",
        ...(j.rate !== undefined ? { rate: Number(j.rate) } : {}),
        comment: j.comment ?? "",
        disabled: [1, "1", true].includes(j.disable as never),
        removing: Boolean(j.remove_job),
        // Before a job's first run Proxmox's times are small counts, not dates (the page said "Jan 1, 1970").
        ...(s?.last_sync && s.last_sync > EPOCH ? { lastSync: s.last_sync } : {}),
        ...(s?.next_sync && s.next_sync > EPOCH ? { nextSync: s.next_sync } : {}),
        ...(s?.duration !== undefined ? { duration: s.duration } : {}),
        failCount: s?.fail_count ?? 0,
        ...(s?.error ? { error: String(s.error).slice(0, 400) } : {}),
      };
    });
}

function schedule(v: unknown): string {
  if (typeof v !== "string" || !SCHEDULES.some(([k]) => k === v)) throw new HardwareError("Pick how often it copies.");
  return v;
}
/** MB/s, blank for no limit. */
function rate(v: unknown): string {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,5}(\.\d{1,2})?$/.test(v.trim()) ? Number(v) : Number.NaN;
  if (!Number.isFinite(n) || n < 1 || n > 10000) throw new HardwareError("The speed limit is a number of MB/s from 1 to 10000, or blank for none.");
  return String(n);
}
function comment(v: unknown): string {
  // The same plain-text rule as everywhere else in BossMox (review 0.3.8).
  if (typeof v !== "string" || v.length > 200 || !plainText(v)) throw new HardwareError("Notes are one line of plain text, up to 200 characters.");
  return v.trim();
}

/** The form for a new job: the next free job number, and one job per target, as Proxmox allows. */
export function addJobForm(guest: string, node: string, plan: ReturnType<typeof replicationPlan>, jobs: RawJob[], body: Record<string, unknown>) {
  // The same shape a job ID takes, so "0191" can't make a job "0191-0" (review 0.3.8).
  if (!/^[1-9]\d{2,8}$/.test(guest)) throw new HardwareError("That request isn't valid.");
  if (plan.noDisks) throw new HardwareError("It has no disks to copy.");
  if (!plan.ready) throw new HardwareError(`Replication needs every disk on ZFS storage. ${plan.notZfs.join(", ")} ${plan.notZfs.length === 1 ? "isn't" : "aren't"} ZFS: move those disks first.`);
  const target = typeof body.target === "string" ? body.target : "";
  if (target === node) throw new HardwareError("Pick another node: it already runs there.");
  const own = jobs.filter((j) => ownJob(guest, j));
  if (own.some((j) => j.target === target)) throw new HardwareError(`It's already copied to ${target}.`);
  if (!plan.targets.includes(target)) throw new HardwareError("That node doesn't have the same ZFS storage, so it can't take the copy.");
  const used = new Set(own.map((j) => Number(JOB.exec(j.id)?.[2])));
  let n = 0;
  while (used.has(n)) n++;
  const form: Record<string, string> = { id: `${guest}-${n}`, type: "local", target, schedule: schedule(body.schedule) };
  if (body.rate !== undefined && body.rate !== "") form.rate = rate(body.rate);
  if (body.comment !== undefined && body.comment !== "" && comment(body.comment)) form.comment = comment(body.comment);
  return form;
}

/** A change to a job: only what's given; an emptied speed limit or notes goes back to none. */
export function editJobForm(job: RawJob, body: Record<string, unknown>) {
  const form: Record<string, string> = {};
  const remove: string[] = [];
  if (body.schedule !== undefined) form.schedule = schedule(body.schedule);
  if (body.rate === "") remove.push("rate");
  else if (body.rate !== undefined) form.rate = rate(body.rate);
  // Notes of only spaces are no notes (review 0.3.8).
  if (body.comment !== undefined && (body.comment === "" || comment(body.comment) === "")) remove.push("comment");
  else if (body.comment !== undefined) form.comment = comment(body.comment);
  if (body.disable !== undefined) {
    if (typeof body.disable !== "boolean") throw new HardwareError("That request isn't valid.");
    if (body.disable) form.disable = "1";
    else remove.push("disable");
  }
  // Only what's really there goes in delete: Proxmox refuses to delete a setting a job doesn't have.
  const has = (k: string) => (job as unknown as Record<string, unknown>)[k] !== undefined;
  const del = remove.filter(has);
  if (del.length) form.delete = del.join(",");
  if (!Object.keys(form).length) throw new HardwareError("Nothing changed.");
  return form;
}

/** The job a request names, checked to belong to the VM the dialog was drawn for. */
export function jobOf(guest: string, id: unknown, jobs: RawJob[]): RawJob {
  if (typeof id !== "string" || !JOB.test(id) || JOB.exec(id)?.[1] !== guest) throw new HardwareError("That request isn't valid.");
  const job = jobs.find((j) => j.id === id);
  if (!job) throw new HardwareError("That replication job isn't there any more.");
  return job;
}
