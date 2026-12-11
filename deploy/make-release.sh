#!/usr/bin/env bash
# Run from the repo on a development machine. Builds the files a GitHub release carries, in out/<version>/:
#   install.sh, update-bossmox.sh, bossmox.tgz and bossmox.tgz.sha256
# The install and update one-liners download these from the latest release. It then prints the commands that make
# the release as a draft (the maintainer reads it over and publishes), or that patch the published one with this
# build (ADR 0053), and the check that GitHub kept the build's label.
#
# Usage: deploy/make-release.sh [label]     label defaults to "preview"; use "" for a full release.
set -euo pipefail

LABEL=${1-preview}
# Letters only, spelled out so no locale lets capitals through: the label goes into the version, the folder name, the printed commands and the label GitHub keeps,
# and the update check reads only that form (0.3.6 review).
case "$LABEL" in *[!abcdefghijklmnopqrstuvwxyz]*) echo "The label is lower-case letters only, or empty for a full release." >&2; exit 1 ;; esac
[ ${#LABEL} -le 16 ] || { echo "The label is 16 letters at most: the update check reads no more." >&2; exit 1; }
# A clean build, so nothing compiled from a deleted source file can ship (pre-public review 2026-11-09).
rm -rf dist
npm test >/dev/null
# The WebSocket library is packaged from node_modules, so it has to be exactly the version the lockfile pins.
WANT=$(node -p 'require("./package-lock.json").packages["node_modules/ws"].version')
HAVE=$(node -p 'require("./node_modules/ws/package.json").version')
[ "$WANT" = "$HAVE" ] || { echo "node_modules/ws is $HAVE but the lockfile says $WANT. Run npm ci first." >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit first, so the release matches a commit." >&2; exit 1; }
BASE=$(node -p 'require("./package.json").version')
FULL=$(git rev-parse HEAD)
# At least 7 characters, whatever git's own setting (longer only when 7 is ambiguous): the check reads 7 to 40.
COMMIT=$(git rev-parse --short=7 HEAD)
# Says what it is, when it was built (UTC, to the minute) and from which commit: 0.3.6-preview.20261212.1530.abc1234.
# The time lets a patch built the same day as the release still read as newer (ADR 0053).
VERSION="$BASE${LABEL:+-$LABEL}.$(date -u +%Y%m%d.%H%M).$COMMIT"
TAG="v$BASE${LABEL:+-$LABEL}"
# Releases are tagged on main (CONTRIBUTING.md), and the commands below need the notes file (0.3.6 review round 2).
git fetch -q origin main 2>/dev/null || true
git merge-base --is-ancestor HEAD origin/main 2>/dev/null || echo "Note: this commit isn't on origin/main. Merge first, then build the release from main." >&2
[ -f "docs/release-notes/$TAG.md" ] || echo "Note: write docs/release-notes/$TAG.md before running the commands below." >&2

OUT="out/$VERSION"
rm -rf "$OUT"
mkdir -p "$OUT"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
echo "$VERSION" > "$WORK/VERSION"
tar -czf "$OUT/bossmox.tgz" dist/src public docs/help deploy package.json node_modules/ws LICENSE -C "$WORK" VERSION
cp deploy/install.sh deploy/update-bossmox.sh "$OUT/"
(cd "$OUT" && sha256sum bossmox.tgz > bossmox.tgz.sha256)

FILES="$OUT/install.sh $OUT/update-bossmox.sh $OUT/bossmox.tgz.sha256 \"$OUT/bossmox.tgz#bossmox.tgz ($VERSION)\""
echo "Built $VERSION in $OUT"
echo "To make the draft release (read it over on GitHub, then publish):"
# Not marked as a pre-release even for a preview: GitHub's releases/latest, which the one-line install downloads
# from, skips pre-releases. The version and title say "preview" instead. --target puts the tag on the commit the
# build came from, not wherever the default branch is when it's published (0.3.6 review).
echo "  gh release create $TAG --repo bossmox/bossmox --draft --target $FULL --title \"BossMox $BASE${LABEL:+ $LABEL}\" --notes-file docs/release-notes/$TAG.md $FILES"
# A patch (ADR 0053): the same numbers, a newer build, put in place of the release's files. The label on bossmox.tgz is
# what tells running copies a newer build is there; the tag moves to the commit the build came from, and the notes
# get the patch's line. The files are replaced one at a time: installs and updates fail (safely, on the checksum)
# until the upload ends, so if it stops part-way, run it again at once.
echo "Or, to patch the published $TAG with this build (add the patch's line to docs/release-notes/$TAG.md first):"
echo "  gh release upload $TAG --repo bossmox/bossmox --clobber $FILES"
echo "  gh release edit $TAG --repo bossmox/bossmox --notes-file docs/release-notes/$TAG.md"
echo "  git tag -f $TAG $FULL && git push -f origin refs/tags/$TAG"
echo "  If the upload stops part-way, run it again at once: until it ends, installs and updates fail on the checksum."
echo "Then check GitHub kept the label; it must print: bossmox.tgz ($VERSION)"
echo "  gh release view $TAG --repo bossmox/bossmox --json assets --jq '.assets[] | select(.name==\"bossmox.tgz\") | .label'"
