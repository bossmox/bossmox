// Screen check compare (ADR 0046): node compare.mjs <old dir> <new dir>. Lists every step whose screen, API calls,
// script errors or found controls differ, with the first place the screens part. Exit 1 if any differ.
import { readFileSync } from "node:fs";
import path from "node:path";

const load = (dir) => JSON.parse(readFileSync(path.join(dir, "results.json"), "utf8"));
const key = (r) => `${r.app} ${r.steps.map((s) => `${s.sig}#${s.nth}`).join(" > ")}`;
const [a, b] = [load(process.argv[2]), load(process.argv[3])];
const nb = new Map(b.map((r) => [key(r), r]));
let differ = 0;
let errors = 0;
for (const r of a) {
  const k = key(r);
  const s = nb.get(k);
  const why = [];
  if (!s) why.push("step missing from the new run");
  else {
    if (s.html !== r.html) {
      let i = 0;
      while (i < r.html.length && r.html[i] === s.html[i]) i++;
      why.push(`screen differs at ${i}:\n    old: ${JSON.stringify(r.html.slice(Math.max(0, i - 80), i + 120))}\n    new: ${JSON.stringify(s.html.slice(Math.max(0, i - 80), i + 120))}`);
    }
    if (JSON.stringify(s.api) !== JSON.stringify(r.api)) why.push(`API calls differ:\n    old: ${r.api.join(" | ")}\n    new: ${s.api.join(" | ")}`);
    if (JSON.stringify(s.found) !== JSON.stringify(r.found)) why.push(`controls found: old ${r.found}, new ${s.found}`);
    if (s.errors.length) {
      errors++;
      why.push(`script errors in new: ${s.errors.join("; ")}`);
    }
  }
  if (why.length) {
    differ++;
    if (differ <= 40) console.log(`\n${k}\n  ${why.join("\n  ")}`);
  }
}
console.log(`\n${a.length} steps, ${differ} differ (${errors} with script errors in the new run)`);
process.exit(differ ? 1 : 0);
