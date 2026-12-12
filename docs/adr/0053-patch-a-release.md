# 0053: Patch a release with a newer build of the same version

**Date:** 2026-12-11. **Status:** accepted. Plan: 0.3.6.

## Context

The day 0.3.5 shipped, Rocky found the Help topic you're reading couldn't be collapsed. He asked to ship the fix as 0.3.5.1, then: "we have a date.identifier - can we not just increment the identifier? there has to be a way to patch a version".

A build says what it is in `VERSION`, for example `0.3.5-preview.20261211.335c5a8`: the version, then a stamp (build day and commit). The update script installs any build whose `VERSION` differs from the one running. But the update check behind Update now compared only the three numbers of the release's tag, so a rebuilt 0.3.5 read as the same as 0.3.5 and was never offered. A fourth number (0.3.5.1) fails the same way and isn't a valid npm version. Rocky: "push as 0.3.6 with the number fix so we can patch in the future".

## Decision

- **A patch is a newer build of the same release.** Same numbers and tag; the release's files are replaced with the new build's, the tag moves to the commit it came from, and the notes get the patch's line. `make-release.sh` prints the commands for both a new release and a patch, and a check that reads the label back from GitHub. A new release's tag is made on the build's commit (`--target`).
- **The release names its build.** `bossmox.tgz` is uploaded with the label `bossmox.tgz (<VERSION>)`. The release API already returns each file's label, so the check needs no extra request and no new file.
- **The check offers a patch** when the numbers are equal, the running copy and the label's build are both builds of the release's own name (`0.3.6-preview.`, so never preview to full or the other way), and the label's stamp is a real date later than the running one's (`newerRelease`, `src/update-check.ts`). It shows as "0.3.6-preview, patched 2026-12-13 09:10 UTC": the time keeps a second patch the same day from being hidden by a dismissed first one. A release with no label (all before 0.3.6) offers no patch.
- **A full release outranks a preview of the same numbers:** a copy on 0.3.6-preview is offered v0.3.6.
- **What reaches the page is checked** (0.3.6 review): a release name only in BossMox's own form (`v0.3.6-preview`, short numbers and a short lower-case label), and a What's new link made by BossMox from that name; the link in GitHub's answer must still be one of this project's release pages.
- **The stamp has the time to the minute (UTC):** `0.3.6-preview.20261212.1530.abc1234`, so a patch built the same day as the release still reads as newer. A stamp without a time counts as that day's midnight.

## Consequences

- Installs before 0.3.6 can't see patches: their check is the old one. From 0.3.6 on, patches show in Update now like any release.
- The tag moves on a patch, so the tag is always the code of the files on the release. Anyone who fetched the tag before the patch keeps the old commit until they fetch again.
- A patch can't be told apart from its release by the numbers alone: the release notes should get a line for each patch.
- The stamp orders builds by when they were built, not by what's in them: a rebuild of the same commit, uploaded as a patch, is offered as one. Patch only with a real fix.
- The files are replaced one at a time: until a patch upload ends, installs and updates from the latest release fail on the checksum (safely). If it stops part-way, run it again.
- The VM console's Version line is five characters longer; it still fits a 1280-wide console.
- An answer from GitHub whose name, link or build label isn't in the form above shows as "BossMox couldn't check for updates" in Health check (with How to update, since BossMox did reach GitHub), not as up to date; a label must name a build of its own release with a real stamp, so a change at GitHub can't hide releases quietly (0.3.6 patch 1).
- Rejected: a fourth number (not a valid npm version, and old installs ignore it); a separate `VERSION` download on every check (one more request to GitHub for what the label already carries).
