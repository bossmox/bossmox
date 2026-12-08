// Screen check compare (ADR 0046): node compare.mjs <old dir> <new dir> [--all]. Lists every step whose screen, API
// calls, script errors or found controls differ, with the first place the screens part. Exit 1 if any differ.
//
// Script tags are left out of the screen: how the page loads its code is what ADR 0046 changes. API calls are
// compared as a set with counts, not in order: pieces that each load their own data may ask in a different order.
// --all prints every difference, not just the first 40.
import { readFileSync } from "node:fs";
import path from "node:path";

const load = (dir) => JSON.parse(readFileSync(path.join(dir, "results.json"), "utf8"));
const key = (r) => `${r.app} ${r.steps.map((s) => `${s.sig}#${s.nth}`).join(" > ")}`;
const [a, b] = [load(process.argv[2]), load(process.argv[3])];
const ALL = process.argv.includes("--all");
// The exact tags each version loads its own code with; nothing else is taken out.
const LOADERS = ['<script src="guest-list.js"></script>', '<script src="help.js"></script>', '<script src="app.js"></script>', '<script type="module" src="main.js"></script>'];
const screen = (html) => LOADERS.reduce((h, tag) => h.split(`${tag}\n`).join("").split(tag).join(""), html);
const calls = (api) => [...api].sort().join("\n");
const nb = new Map(b.map((r) => [key(r), r]));
let differ = 0;
let errors = 0;
for (const r of a) {
  const k = key(r);
  const s = nb.get(k);
  const why = [];
  if (!s) why.push("step missing from the new run");
  else {
    const [ho, hn] = [screen(r.html), screen(s.html)];
    if (ho !== hn) {
      let i = 0;
      while (i < ho.length && ho[i] === hn[i]) i++;
      why.push(`screen differs at ${i}:\n    old: ${JSON.stringify(ho.slice(Math.max(0, i - 80), i + 120))}\n    new: ${JSON.stringify(hn.slice(Math.max(0, i - 80), i + 120))}`);
    }
    if (calls(s.api) !== calls(r.api)) why.push(`API calls differ:\n    old: ${r.api.join(" | ")}\n    new: ${s.api.join(" | ")}`);
    if (JSON.stringify(s.found) !== JSON.stringify(r.found)) why.push(`controls found: old ${r.found}, new ${s.found}`);
    if (s.errors.length) {
      errors++;
      why.push(`script errors in new: ${s.errors.join("; ")}`);
    }
  }
  if (why.length) {
    differ++;
    if (ALL || differ <= 40) console.log(`\n${k}\n  ${why.join("\n  ")}`);
  }
}
console.log(`\n${a.length} steps, ${differ} differ (${errors} with script errors in the new run)`);
process.exit(differ ? 1 : 0);
