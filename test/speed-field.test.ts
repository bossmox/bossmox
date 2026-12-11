import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The move speed limit: the usual speeds, plus any typed (0.3.5 C, Rocky: "it should have options, but allow for manual entry").
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const page = (await import(pathToFileURL(path.join(PUBLIC, "features", "speed-field.js")).href)) as {
  speedValid(v: unknown): boolean;
  speedField(v: unknown, presets: string[], o: { input: string; preset: string; label: string; disabled?: boolean; current?: string }): string;
};
const opts = { input: 'id="mfspeed"', preset: "mfpreset", label: "Move speed limit, in MB/s" };

test("speed field: a box for any speed, and the usual ones as buttons", () => {
  const html = page.speedField("175", ["25", "50", "100", "250"], opts);
  assert.match(html, /<input type="number"[^>]*min="1" max="10000" step="1" value="175" id="mfspeed"/);
  assert.equal((html.match(/data-mfpreset=/g) ?? []).length, 4);
  assert.doesNotMatch(html, /class="speedchip on"/, "175 isn't one of the usual speeds");
  assert.match(page.speedField("50", ["25", "50"], opts), /class="speedchip on" data-mfpreset="50" aria-pressed="true"/);
  assert.doesNotMatch(html, /aria-invalid|loginerr/);
});

test("speed field: the same speeds the server takes, and says what's wrong otherwise", () => {
  for (const ok of ["1", "175", "10000"]) assert.equal(page.speedValid(ok), true, ok);
  for (const bad of ["", "0", "10001", "17.5", "-5", "1e3", "abc", undefined, null]) assert.equal(page.speedValid(bad), false, String(bad));
  const html = page.speedField("0", ["25"], opts);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /Enter a speed from 1 to 10,000 MB\/s/);
  assert.match(page.speedField("50", ["25"], { ...opts, disabled: true }), /<input[^>]* disabled>/);
});

// 0.3.5 review: a limit set in Proxmox outside 1-10,000 showed as an error on a setting nobody typed.
test("speed field: the value Proxmox has now isn't marked as a mistake; a typed one still is", () => {
  const html = page.speedField("12000", ["250"], { ...opts, current: "12000" });
  assert.doesNotMatch(html, /aria-invalid|loginerr/);
  assert.match(page.speedField("12001", ["250"], { ...opts, current: "12000" }), /aria-invalid="true"/);
});
