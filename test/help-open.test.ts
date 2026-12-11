import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const page = (await import(pathToFileURL(path.join(PUBLIC, "features", "help-open.js")).href)) as {
  showArticleTopic(state: { open: Set<string>; shownFor?: string }, topicId: string | undefined, article: string): void;
  goingTo(state: { shownFor?: string }): void;
};

test("Help: going to an article opens its topic, and the topic can still be collapsed after", () => {
  const my = { open: new Set<string>() } as { open: Set<string>; shownFor?: string };
  page.showArticleTopic(my, "updating", "update-all-nodes");
  assert.ok(my.open.has("updating"), "the first article's topic opens");
  my.open.delete("updating"); // the person collapses it; the list redraws
  page.showArticleTopic(my, "updating", "update-all-nodes");
  assert.ok(!my.open.has("updating"), "a redraw on the same article keeps it collapsed");
  page.showArticleTopic(my, "moving", "move-a-vm");
  assert.ok(my.open.has("moving"), "going to another article opens that one's topic");
});

// 0.3.6 review: a Help link or a search pick for the article already open brings its collapsed topic back.
test("Help: going to the article already open, on purpose, opens its topic again", () => {
  const my = { open: new Set<string>() } as { open: Set<string>; shownFor?: string };
  page.showArticleTopic(my, "updating", "update-all-nodes");
  my.open.delete("updating");
  page.goingTo(my);
  page.showArticleTopic(my, "updating", "update-all-nodes");
  assert.ok(my.open.has("updating"));
});

test("Help: the window goes through these two, not straight to the open set", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(path.join(PUBLIC, "apps", "help", "help.js"), "utf8");
  assert.match(src, /showArticleTopic\(my, /);
  assert.equal(src.match(/goingTo\(my\)/g)?.length, 2, "the list click and the Help link");
  assert.doesNotMatch(src, /my\.open\.add\(topic/);
});
