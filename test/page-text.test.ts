import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// 0.3.5: "Show progress" ended in a stray control character (U+0083) where an arrow was meant, from a backslash escape
// eaten on the way into the file. Text people see never holds a control character.
const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === "vendor" ? [] : files(p);
    return /\.(css|js|html)$/.test(f) ? [p] : [];
  });

test("the page's own files hold no control characters", () => {
  // Tab, newline and carriage return are fine; every other C0 or C1 control is not.
  const control = (c: number) => (c < 32 && c !== 9 && c !== 10 && c !== 13) || (c >= 0x7f && c <= 0x9f);
  const bad = files(PUB).filter((p) => [...readFileSync(p, "utf8")].some((ch) => control(ch.charCodeAt(0))));
  assert.deepEqual(bad, []);
});
