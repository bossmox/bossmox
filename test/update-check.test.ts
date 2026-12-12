import assert from "node:assert/strict";
import { test } from "node:test";
import { newerRelease, ODD_ANSWER, oddAnswer, RELEASES_API, UpdateChecker, versionNumbers } from "../src/update-check.js";

const rel = (tag: string, extra: Record<string, unknown> = {}) => ({ tag_name: tag, html_url: `https://github.com/bossmox/bossmox/releases/tag/${tag}`, ...extra });
const running = "0.1.0-preview.20261109.b55906c";

test("a version's numbers come from a release tag or a running build alike", () => {
  assert.deepEqual(versionNumbers("v0.1.1-preview"), [0, 1, 1]);
  assert.deepEqual(versionNumbers(running), [0, 1, 0]);
  assert.equal(versionNumbers(""), null, "a copy run from the repo has no version");
});

test("only a higher version number counts as an update", () => {
  assert.deepEqual(newerRelease(running, rel("v0.1.1-preview")), { version: "0.1.1-preview", url: "https://github.com/bossmox/bossmox/releases/tag/v0.1.1-preview" });
  assert.deepEqual(newerRelease(running, rel("v0.2.0"))?.version, "0.2.0");
  assert.equal(newerRelease(running, rel("v0.1.0-preview")), null, "the release it's running");
  assert.equal(newerRelease("0.2.0", rel("v0.1.9")), null, "an older release");
  assert.equal(newerRelease("0.1.9", rel("v0.1.10"))?.version, "0.1.10", "numbers, not text: 10 is more than 9");
  assert.equal(newerRelease("", rel("v9.0.0")), null);
});

test("drafts, pre-releases and links outside the project are ignored", () => {
  assert.equal(newerRelease(running, rel("v0.2.0", { draft: true })), null);
  assert.equal(newerRelease(running, rel("v0.2.0", { prerelease: true })), null);
  assert.equal(newerRelease(running, { tag_name: "v0.2.0", html_url: "https://evil.example/bossmox" }), null);
  assert.equal(newerRelease(running, { tag_name: 2, html_url: "x" }), null);
});

const answer = (status: number, body: unknown) => async () => ({ ok: status === 200, status, json: async () => body });

test("a check asks GitHub's latest release, names itself, and keeps what it found", async () => {
  const asked: { url: string; ua: string }[] = [];
  const checker = new UpdateChecker(running, true, async (url, init) => {
    asked.push({ url, ua: init.headers["User-Agent"]! });
    return answer(200, rel("v0.1.1-preview"))();
  });
  const s = await checker.check();
  assert.deepEqual(asked, [{ url: RELEASES_API, ua: `BossMox/${running}` }]);
  assert.equal(s.available?.version, "0.1.1-preview");
  assert.equal(s.failed, null);
  assert.ok(s.checkedAt);
});

test("a failed check says why in plain words and never throws", async () => {
  const limited = await new UpdateChecker(running, true, answer(403, {})).check();
  assert.equal(limited.failed, "GitHub asked BossMox to slow down");
  const offline = await new UpdateChecker(running, true, async () => {
    throw new TypeError("fetch failed");
  }).check();
  assert.equal(offline.failed, "BossMox couldn't reach GitHub");
});

test("turned off, or with no version, it never contacts GitHub; turning it off forgets the notice", async () => {
  let calls = 0;
  const count = async () => {
    calls++;
    return answer(200, rel("v0.1.1-preview"))();
  };
  await new UpdateChecker(running, false, count).check();
  await new UpdateChecker("", true, count).check();
  assert.equal(calls, 0);
  const checker = new UpdateChecker(running, true, count);
  await checker.check();
  assert.ok(checker.state.available);
  await checker.setOn(false);
  assert.deepEqual(checker.state, { on: false, checkedAt: null, available: null, failed: null });
  const back = await checker.setOn(true);
  checker.stop();
  assert.equal(back.available?.version, "0.1.1-preview", "turning it back on checks straight away");
});

test("Check now asks GitHub at once, but not twice inside a minute", async () => {
  let calls = 0;
  const checker = new UpdateChecker(running, true, async () => {
    calls++;
    return answer(200, rel("v0.1.1-preview"))();
  });
  await checker.checkNow();
  assert.equal(calls, 1, "the first ask goes to GitHub");
  const at = checker.state.checkedAt as number;
  await checker.checkNow(60_000, at + 30_000);
  assert.equal(calls, 1, "30 seconds later it answers from what it has");
  await checker.checkNow(60_000, at + 61_000);
  assert.equal(calls, 2, "after a minute it asks again");
  await new UpdateChecker(running, false, async () => {
    calls++;
    return answer(200, {})();
  }).checkNow();
  assert.equal(calls, 2, "turned off, it never asks");
});

// ADR 0053: a patch keeps the numbers and carries a newer build, named on its bossmox.tgz's label.
const patched = (build: string) => rel("v0.3.6-preview", { assets: [{ name: "install.sh" }, { name: "bossmox.tgz", label: `bossmox.tgz (${build})` }] });

test("a newer build of the same release is offered as a patch; the same or an older one isn't", () => {
  const mine = "0.3.6-preview.20261212.1530.abc1234";
  assert.deepEqual(newerRelease(mine, patched("0.3.6-preview.20261213.0910.def5678")), {
    version: "0.3.6-preview, patched 2026-12-13 09:10 UTC",
    url: "https://github.com/bossmox/bossmox/releases/tag/v0.3.6-preview",
  });
  // Two patches the same day read differently, so dismissing the first doesn't hide the second (0.3.6 review).
  assert.equal(newerRelease(mine, patched("0.3.6-preview.20261212.1745.def5678"))?.version, "0.3.6-preview, patched 2026-12-12 17:45 UTC", "later the same day counts");
  assert.equal(newerRelease(mine, patched(mine)), null, "the build that's running");
  assert.equal(newerRelease(mine, patched("0.3.6-preview.20261212.1200.def5678")), null, "an older build");
  assert.equal(newerRelease(mine, rel("v0.3.6-preview")), null, "a release with no label, as before 0.3.6");
  assert.equal(newerRelease(mine, patched("0.3.7-preview.20261213.0910.def5678")), null, "a label whose numbers aren't the tag's");
  assert.equal(newerRelease(mine, rel("v0.3.6-preview", { assets: [{ name: "bossmox.tgz", label: "something else" }] })), null);
  // A build from before 0.3.6 has no time in its stamp: it counts as that day's midnight.
  assert.ok(newerRelease("0.3.6-preview.20261212.abc1234", patched("0.3.6-preview.20261212.0001.def5678")));
  assert.equal(newerRelease("", patched("0.3.6-preview.20261213.0910.def5678")), null, "a copy run from the repo never");
});

// 0.3.6 review (Gemini M2): a patch is a build of that very release.
test("a patch is offered only within the same release: never preview to full or full to preview", () => {
  assert.equal(newerRelease("0.3.6.20261212.1530.abc1234", patched("0.3.6-preview.20261213.0910.def5678")), null, "a full release isn't offered a preview build");
  const full = rel("v0.3.6", { assets: [{ name: "bossmox.tgz", label: "bossmox.tgz (0.3.6-preview.20261213.0910.def5678)" }] });
  assert.equal(newerRelease("0.3.6.20261212.1530.abc1234", full), null, "a label that isn't a build of its own release");
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", patched("0.3.6-preview.99999999.9999.def5678")), null, "a stamp that isn't a date");
});

// 0.3.6 review (Gemini M1): what reaches the page is a release name in BossMox's form and a link to its own releases.
test("a release name with more after it, or a link that climbs out of the project, is ignored", () => {
  const mine = "0.3.5-preview.20261211.335c5a8";
  assert.equal(newerRelease(mine, rel("v0.3.6-preview — run this")), null);
  assert.equal(newerRelease(mine, { tag_name: "v0.3.6-preview", html_url: "https://github.com/bossmox/bossmox/releases/../../../someone/else" }), null);
  assert.ok(newerRelease(mine, rel("v0.3.6-preview")), "the normal answer still counts");
});

// 0.3.6 review round 2.
test("the full release outranks a preview of the same numbers; links are made from the checked name", () => {
  const full = rel("v0.3.6");
  assert.deepEqual(newerRelease("0.3.6-preview.20261212.1530.abc1234", full), { version: "0.3.6", url: "https://github.com/bossmox/bossmox/releases/tag/v0.3.6" });
  assert.equal(newerRelease("0.3.6.20261212.1530.abc1234", full), null, "the full release already running");
  const odd = { tag_name: "v0.3.7-preview", html_url: "https://github.com/bossmox/bossmox/releases/download/v0.1.0-preview/bossmox.tgz?x=1#y" };
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", odd)?.url, "https://github.com/bossmox/bossmox/releases/tag/v0.3.7-preview");
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", { tag_name: "v0.3.7-preview", html_url: "https://someone:x@github.com/bossmox/bossmox/releases/tag/v0.3.7-preview" }), null);
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", rel(`v${"9".repeat(40)}.0.0`)), null, "no name long enough to flood the page");
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", patched("0.3.6-preview.20270231.1200.def5678")), null, "31 February isn't a date");
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", patched("0.3.6-preview.21010101.1200.def5678")), null, "no year past 2100");
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", rel(`v0.3.7-${"a".repeat(17)}`)), null, "a label of 17");
  assert.equal(newerRelease("0.3.6-preview.20261212.1530.abc1234", rel("v0.3.12345")), null, "a number of 5 digits");
  for (const t of ["v0.1.0-preview", "v0.1.10-preview", "v0.3.5-preview", "v1.0.0", "v0.4.0-rc1"]) assert.ok(newerRelease("0.0.9-preview.20261109.abc1234", rel(t)), t);
});

test("an answer BossMox can't read says so, instead of a quiet up to date (0.3.6 patch 1)", async () => {
  const mine = "0.3.6-preview.20261211.2033.6b1cddc";
  const label = (l: unknown) =>
    rel("v0.3.6-preview", {
      assets: [
        { name: "bossmox.tgz.sha256", label: "" },
        { name: "bossmox.tgz", label: l },
      ],
    });
  const odd = [
    null,
    "text",
    { html_url: "https://github.com/bossmox/bossmox/releases/tag/v0.3.6-preview" },
    rel("0.3.6-preview"),
    rel("v0.3.6-preview — run this"),
    { tag_name: "v0.3.6-preview", html_url: "https://github.com/bossmox/bossmox/r/v0.3.6-preview" },
    { tag_name: "v0.3.6-preview" },
    label("bossmox.tgz 0.3.6-preview.20261213.0910.def5678"),
    label("bossmox.tgz (0.3.5-preview.20261213.0910.def5678)"),
    label("bossmox.tgz (0.3.6.20261213.0910.def5678)"),
    label("bossmox.tgz (0.3.6-preview.20261213.0910.XYZ)"),
    label("bossmox.tgz (0.3.6-preview.20261231.2400.def5678)"),
    label("bossmox.tgz (0.3.6-preview)"),
  ];
  for (const body of odd) {
    assert.equal(oddAnswer(body), ODD_ANSWER, JSON.stringify(body));
    const s = await new UpdateChecker(mine, true, answer(200, body)).check();
    assert.equal(s.failed, ODD_ANSWER, JSON.stringify(body));
    assert.equal(s.available, null);
  }
  // Read normally: an older release with no label, a labelled one, an empty or missing label, a draft flag.
  for (const body of [
    rel("v0.3.5-preview"),
    label("bossmox.tgz (0.3.6-preview.20261213.0910.def5678)"),
    label(""),
    label(null),
    rel("v0.3.6-preview", { assets: [] }),
    rel("v0.3.6-preview", { assets: "x" }),
    rel("v0.3.6-preview", { assets: { name: "bossmox.tgz", label: "odd" } }),
    rel("v0.3.7-preview", { draft: true }),
  ]) {
    assert.equal(oddAnswer(body), null, JSON.stringify(body));
    assert.equal((await new UpdateChecker(mine, true, answer(200, body)).check()).failed, null, JSON.stringify(body));
  }
  // The patch itself is still offered through a full check.
  const s = await new UpdateChecker(mine, true, answer(200, label("bossmox.tgz (0.3.6-preview.20261213.0910.def5678)"))).check();
  assert.equal(s.available?.version, "0.3.6-preview, patched 2026-12-13 09:10 UTC");
});
