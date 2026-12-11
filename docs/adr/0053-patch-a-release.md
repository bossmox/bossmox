# 0053: Patch a release with a newer build of the same version

**Date:** 2026-12-11. **Status:** accepted. Plan: 0.3.6.

## Context

The day 0.3.5 shipped, Rocky found the Help topic you're reading couldn't be collapsed. He asked to ship the fix as 0.3.5.1, then: "we have a date.identifier - can we not just increment the identifier? there has to be a way to patch a version".

A build says what it is in `VERSION`, for example `0.3.5-preview.20261211.335c5a8`: the version, then a stamp (build day and commit). The update script installs any build whose `VERSION` differs from the one running. But the update check behind Update now compared only the three numbers of the release's tag, so a rebuilt 0.3.5 read as the same as 0.3.5 and was never offered. A fourth number (0.3.5.1) fails the same way and isn't a valid npm version. Rocky: "push as 0.3.6 with the number fix so we can patch in the future".

## Decision

- **A patch is a newer build of the same release.** Same numbers and tag; the release's files are replaced with the new build's, and the tag moves to the commit it came from. `make-release.sh` prints the commands for both a new release and a patch.
- **The release names its build.** `bossmox.tgz` is uploaded with the label `bossmox.tgz (<VERSION>)`. The release API already returns each file's label, so the check needs no extra request and no new file.
- **The check offers a patch** when the numbers are equal, the label's build has the same numbers, and its stamp is later than the running one's (`newerRelease`, `src/update-check.ts`). It shows as "0.3.6-preview, patched 2026-12-13". A release with no label (all before 0.3.6) offers no patch.
- **The stamp has the time to the minute (UTC):** `0.3.6-preview.20261212.1530.abc1234`, so a patch built the same day as the release still reads as newer. A stamp without a time counts as that day's midnight.

## Consequences

- Installs before 0.3.6 can't see patches: their check is the old one. From 0.3.6 on, patches show in Update now like any release.
- The tag moves on a patch, so the tag is always the code of the files on the release. Anyone who fetched the tag before the patch keeps the old commit until they fetch again.
- A patch can't be told apart from its release by the numbers alone: the release notes should get a line for each patch.
- Rejected: a fourth number (not a valid npm version, and old installs ignore it); a separate `VERSION` download on every check (one more request to GitHub for what the label already carries).
