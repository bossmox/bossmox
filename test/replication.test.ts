import { test } from "node:test";
import assert from "node:assert/strict";
import { addJobForm, editJobForm, jobOf, jobsFor, replicationPlan } from "../src/replication.js";

const storages = [
  { storage: "zfs", type: "zfspool" },
  { storage: "zfs2", type: "zfspool", nodes: "n1,n2" },
  { storage: "lvm", type: "lvm" },
];
const nodes = ["n1", "n2", "n3"];

test("Replication needs every disk on ZFS that the target has too; drives and replicate=0 disks don't count", () => {
  const ok = replicationPlan("n1", { scsi0: "zfs:vm-191-disk-0,size=1G", ide2: "lvm:iso/x.iso,media=cdrom", sata0: "lvm:vm-191-disk-1,replicate=0" }, storages, nodes);
  assert.deepEqual(ok, { ready: true, noDisks: false, notZfs: [], targets: ["n2", "n3"] });
  // A storage only some nodes have limits the targets.
  assert.deepEqual(replicationPlan("n1", { scsi0: "zfs2:vm-191-disk-0" }, storages, nodes).targets, ["n2"]);
  const bad = replicationPlan("n1", { scsi0: "zfs:vm-191-disk-0", efidisk0: "lvm:vm-191-disk-2,efitype=4m" }, storages, nodes);
  assert.equal(bad.ready, false);
  assert.deepEqual(bad.notZfs, ["lvm"]);
  assert.equal(replicationPlan("n1", {}, storages, nodes).noDisks, true);
});

test("A new job takes the next free number, one per target, on a schedule from the list", () => {
  const plan = replicationPlan("n1", { scsi0: "zfs:vm-191-disk-0" }, storages, nodes);
  const jobs = [
    { id: "191-0", guest: 191, target: "n2" },
    { id: "192-1", guest: 192, target: "n3" },
  ];
  assert.deepEqual(addJobForm("191", "n1", plan, jobs, { target: "n3", schedule: "*/15", rate: "50", comment: "nightly" }), {
    id: "191-1",
    type: "local",
    target: "n3",
    schedule: "*/15",
    rate: "50",
    comment: "nightly",
  });
  assert.throws(() => addJobForm("191", "n1", plan, jobs, { target: "n2", schedule: "*/15" }), /already copied to n2/);
  assert.throws(() => addJobForm("191", "n1", plan, jobs, { target: "n1", schedule: "*/15" }), /already runs there/);
  assert.throws(() => addJobForm("191", "n1", plan, jobs, { target: "n3", schedule: "* * * * *; rm" }), /how often/);
  assert.throws(() => addJobForm("191", "n1", plan, jobs, { target: "n3", schedule: "*/15", rate: "0" }), /speed limit/);
  assert.throws(() => addJobForm("191", "n1", plan, jobs, { target: "n3", schedule: "*/15", comment: "a\nb" }), /one line/);
  const lvm = replicationPlan("n1", { scsi0: "lvm:vm-191-disk-0" }, storages, nodes);
  assert.throws(() => addJobForm("191", "n1", lvm, [], { target: "n2", schedule: "*/15" }), /lvm isn't ZFS/);
});

test("A change sends only what changed, and deletes only what the job has", () => {
  assert.deepEqual(editJobForm({ id: "191-0", rate: 50 }, { rate: "", schedule: "hourly", comment: "" }), { schedule: "hourly", delete: "rate" });
  assert.deepEqual(editJobForm({ id: "191-0" }, { disable: true }), { disable: "1" });
  assert.deepEqual(editJobForm({ id: "191-0", disable: 1 }, { disable: false }), { delete: "disable" });
  assert.throws(() => editJobForm({ id: "191-0" }, { comment: "" }), /Nothing changed/);
});

test("A request names a job of the VM its dialog was for", () => {
  const jobs = [{ id: "191-0" }, { id: "192-0" }];
  assert.equal(jobOf("191", "191-0", jobs).id, "191-0");
  assert.throws(() => jobOf("191", "192-0", jobs), /isn't valid/);
  assert.throws(() => jobOf("191", "191-7", jobs), /isn't there/);
  assert.throws(() => jobOf("191", "191-0/../x", jobs), /isn't valid/);
});

test("A VM's jobs come with how each last went", () => {
  const out = jobsFor(
    "191",
    [
      { id: "191-0", guest: 191, target: "n2", schedule: "*/5", disable: 1 },
      { id: "19-0", guest: 19 },
    ],
    [{ id: "191-0", last_sync: 100, fail_count: 2, error: "no space" }],
  );
  assert.deepEqual(out, [{ id: "191-0", target: "n2", schedule: "*/5", comment: "", disabled: true, removing: false, failCount: 2, error: "no space" }]);
  // Real times come through; a not-yet-run job's small numbers don't.
  assert.deepEqual(jobsFor("191", [{ id: "191-0" }], [{ id: "191-0", last_sync: 1797358142, next_sync: 300 }])[0]?.lastSync, 1797358142);
  assert.equal(jobsFor("191", [{ id: "191-0" }], [{ id: "191-0", next_sync: 300 }])[0]?.nextSync, undefined);
});
