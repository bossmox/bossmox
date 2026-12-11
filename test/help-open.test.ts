import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const page = (await import(pathToFileURL(path.join(PUBLIC, "features", "help-open.js")).href)) as {
  showArticleTopic(state: { open: Set<string>; shownFor?: string }, topicId: string | undefined, article: string): void;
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
