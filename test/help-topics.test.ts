import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HELP_KEYS, HELP_TOPICS } from "../src/help.js";
import { UPGRADE_HELP } from "../src/upgrade-check.js";

// Help with topics (ADR 0052, Rocky 2026-12-10: "we should have topics, with documents under the topics").
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIR = path.join(ROOT, "docs", "help");
const files = readdirSync(DIR).filter((f) => f.endsWith(".md"));
const page = (await import(pathToFileURL(path.join(ROOT, "public", "features", "help-text.js")).href)) as {
  searchHelp(a: Record<string, string>, t: { title: string; keys: string[] }[], q: string): { key: string; topic: string; snippet: string }[];
};

test("help topics: every article is in exactly one topic, every topic's articles exist, and nothing is left over", () => {
  const all = HELP_TOPICS.flatMap((t) => t.keys);
  assert.equal(new Set(all).size, all.length, "no article in two topics");
  assert.deepEqual([...HELP_KEYS], all);
  for (const k of all) assert.ok(files.includes(`${k}.md`), `${k}.md`);
  for (const f of files) assert.ok(all.includes(f.replace(/\.md$/, "")), `${f} is in a topic`);
  assert.equal(new Set(HELP_TOPICS.map((t) => t.id)).size, HELP_TOPICS.length);
});

test("help topics: the upgrade articles keep the checker's order, as their own topic", () => {
  assert.deepEqual([...(HELP_TOPICS.find((t) => t.id === "upgrade")?.keys ?? [])], [...UPGRADE_HELP]);
});

test("feature articles answer the same questions, in order", () => {
  const SECTIONS = ["What it does", "How to use it", "What BossMox checks first", "If something goes wrong", "Proxmox's own page"];
  for (const k of HELP_TOPICS.filter((t) => t.id !== "upgrade").flatMap((t) => t.keys)) {
    const text = readFileSync(path.join(DIR, `${k}.md`), "utf8");
    assert.match(text, /^# \S/, `${k}: title first`);
    assert.deepEqual(
      [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]),
      SECTIONS,
      k,
    );
  }
});

test("help search: every word must be there, titles first, with the topic and a piece of text", () => {
  const articles = {
    a: "# Move a disk\n\nMoves one disk to other storage while the VM runs.",
    b: "# Moving a VM\n\nA move copies memory, and any local disk, to the other node.",
    c: "# Settings\n\nNothing about it.",
  };
  const topics = [
    { title: "Moving", keys: ["a", "b"] },
    { title: "Settings", keys: ["c"] },
  ];
  const hits = page.searchHelp(articles, topics, "disk");
  assert.deepEqual(
    hits.map((h) => h.key),
    ["a", "b"],
    "the title match first",
  );
  assert.equal(hits[0]?.topic, "Moving");
  assert.match(hits[1]?.snippet ?? "", /local disk/);
  assert.deepEqual(
    page.searchHelp(articles, topics, "disk storage").map((h) => h.key),
    ["a"],
  );
  assert.deepEqual(page.searchHelp(articles, topics, "   "), []);
  assert.deepEqual(page.searchHelp(articles, topics, "proxmox.com"), [], "link addresses aren't searched");
});
