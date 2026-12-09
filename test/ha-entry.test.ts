import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "../src/auth.js";
import { putBackInHa } from "../src/ha-entry.js";
import type { PveClient } from "../src/pve.js";

const root = { username: "root@pam", ticket: "T", csrf: "C" } as Session;

test("a resource-affinity rule isn't recreated with one guest in HA: Proxmox refuses that, so it waits for the next (lab 2026-12-09)", async () => {
  const ha: { sid: string }[] = [];
  const rules: Record<string, string>[] = [];
  const pve = {
    get: async (path: string) => (path === "/cluster/ha/resources" ? ha.map((x) => ({ ...x })) : rules.map((x) => ({ ...x }))),
    post: async (path: string, _s: Session, form: Record<string, string>) => {
      if (path === "/cluster/ha/resources") ha.push({ sid: form.sid as string });
      else {
        if (form.type === "resource-affinity" && (form.resources ?? "").split(",").length < 2) throw new Error("400 rule is ineffective as there are less than two resources");
        rules.push({ ...form });
      }
      return null;
    },
    put: async () => null,
  } as unknown as PveClient;
  const entry = () => ({ ha: { state: "stopped" }, rules: [{ rule: "pair", type: "resource-affinity", affinity: "negative", resources: "vm:101,vm:107" }] });
  assert.equal(await putBackInHa(pve, root, "vm:101", entry()), null);
  assert.equal(rules.length, 0, "not yet: only web is in HA");
  assert.equal(await putBackInHa(pve, root, "vm:107", entry()), null);
  assert.deepEqual(rules, [{ rule: "pair", type: "resource-affinity", affinity: "negative", resources: "vm:101,vm:107" }]);
});
