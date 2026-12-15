/**
 * Replication (0.3.8): add, change, remove and run now. VMs only (containers are out of 0.3.8's scope); Proxmox checks
 * the person's own rights on every call. Each request names a job of the VM its dialog was drawn for.
 */
import type { RawConfig } from "../model.js";
import { addJobForm, editJobForm, JOB, jobOf, replicationPlan, type RawJob, type RawStorage } from "../replication.js";
import { HardwareError } from "../hardware.js";
import type { ActionContext } from "../server.js";
import type { Action } from "./action.js";
import { HttpError } from "../http-error.js";

export function replicationActions(c: ActionContext): Record<string, Action> {
  const { guestPath, kindOf, pve } = c;
  const vm = (name: string, body: Record<string, unknown>) => {
    if (kindOf(body) !== "qemu") throw new HttpError(400, "That's for VMs only.");
    return guestPath(name, body);
  };
  /** VMs only, checked against Proxmox rather than the request's word (review 0.3.8). */
  const aVm = async (name: string, who: Parameters<Action>[1], body: Record<string, unknown>) => {
    const g = vm(name, body);
    const all = await pve.get<{ vmid?: number; type?: string }[]>("/cluster/resources?type=vm", who.ticket);
    if (all.find((r) => String(r.vmid) === g.id)?.type !== "qemu") throw new HttpError(400, "That's for VMs only.");
    return g;
  };
  const jobs = (who: Parameters<Action>[1]) => pve.get<RawJob[]>("/cluster/replication", who.ticket);
  /** A refusal in plain words is the person's to read, as a 400. */
  const plain = <T>(run: () => T): T => {
    try {
      return run();
    } catch (err) {
      if (err instanceof HardwareError) throw new HttpError(400, err.message);
      throw err;
    }
  };
  return {
    "replication-add": async (name, who, body) => {
      const { id, path } = vm(name, body);
      const [config, storages, nodes, all] = await Promise.all([
        pve.get<RawConfig>(`${path}/config`, who.ticket),
        pve.get<RawStorage[]>("/storage", who.ticket),
        pve.get<{ node: string; status?: string }[]>("/nodes", who.ticket),
        jobs(who),
      ]);
      const online = nodes.filter((n) => n.status === "online").map((n) => n.node);
      const taken = all.filter((j) => JOB.exec(j.id)?.[1] === id).map((j) => j.target ?? "");
      const form = plain(() => addJobForm(id, name, replicationPlan(name, config, storages, online, taken), all, body));
      await pve.post<null>("/cluster/replication", who, form);
      return null;
    },
    "replication-edit": async (name, who, body) => {
      const { id } = await aVm(name, who, body);
      const all = await jobs(who);
      const job = plain(() => jobOf(id, body.job, all));
      await pve.put<null>(
        `/cluster/replication/${encodeURIComponent(job.id)}`,
        who,
        plain(() => editJobForm(job, body)),
      );
      return null;
    },
    "replication-remove": async (name, who, body) => {
      const { id } = await aVm(name, who, body);
      const all = await jobs(who);
      const job = plain(() => jobOf(id, body.job, all));
      // The confirm names the job (rule 3). Proxmox removes the copy on the target too, at the job's next run.
      if (body.confirm !== job.id) throw new HttpError(400, "That wasn't confirmed.");
      await pve.delete<null>(`/cluster/replication/${encodeURIComponent(job.id)}`, who);
      return null;
    },
    "replication-now": async (name, who, body) => {
      const { id } = await aVm(name, who, body);
      const all = await jobs(who);
      const job = plain(() => jobOf(id, body.job, all));
      await pve.post<string>(`/nodes/${encodeURIComponent(name)}/replication/${encodeURIComponent(job.id)}/schedule_now`, who);
      return null;
    },
  };
}
