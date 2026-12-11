#!/usr/bin/env bash
# Run from the repo on a development machine. Builds the files a GitHub release carries, in out/<version>/:
#   install.sh, update-bossmox.sh, bossmox.tgz and bossmox.tgz.sha256
# The install and update one-liners download these from the latest release. It then prints the command that
# makes the release as a draft, which the maintainer reads over and publishes.
#
# Usage: deploy/make-release.sh [label]     label defaults to "preview"; use "" for a full release.
set -euo pipefail

LABEL=${1-preview}
# A clean build, so nothing compiled from a deleted source file can ship (pre-public review 2026-11-09).
rm -rf dist
npm test >/dev/null
# The WebSocket library is packaged from node_modules, so it has to be exactly the version the lockfile pins.
WANT=$(node -p 'require("./package-lock.json").packages["node_modules/ws"].version')
HAVE=$(node -p 'require("./node_modules/ws/package.json").version')
[ "$WANT" = "$HAVE" ] || { echo "node_modules/ws is $HAVE but the lockfile says $WANT. Run npm ci first." >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit first, so the release matches a commit." >&2; exit 1; }
BASE=$(node -p 'require("./package.json").version')
COMMIT=$(git rev-parse --short HEAD)
# Says what it is, when it was built (UTC, to the minute) and from which commit: 0.3.6-preview.20261212.1530.abc1234.
# The time lets a patch built the same day as the release still read as newer (ADR 0053).
VERSION="$BASE${LABEL:+-$LABEL}.$(date -u +%Y%m%d.%H%M).$COMMIT"
TAG="v$BASE${LABEL:+-$LABEL}"

OUT="out/$VERSION"
rm -rf "$OUT"
mkdir -p "$OUT"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
echo "$VERSION" > "$WORK/VERSION"
tar -czf "$OUT/bossmox.tgz" dist/src public docs/help deploy package.json node_modules/ws LICENSE -C "$WORK" VERSION
cp deploy/install.sh deploy/update-bossmox.sh "$OUT/"
(cd "$OUT" && sha256sum bossmox.tgz > bossmox.tgz.sha256)

echo "Built $VERSION in $OUT"
echo "To make the draft release (read it over on GitHub, then publish):"
# Not marked as a pre-release even for a preview: GitHub's releases/latest, which the one-line install downloads
# from, skips pre-releases. The version and title say "preview" instead.
echo "  gh release create $TAG --repo bossmox/bossmox --draft --title \"BossMox $BASE${LABEL:+ $LABEL}\" --notes-file docs/release-notes/$TAG.md $OUT/install.sh $OUT/update-bossmox.sh \"$OUT/bossmox.tgz#bossmox.tgz ($VERSION)\" $OUT/bossmox.tgz.sha256"
# A patch (ADR 0053): the same numbers, a newer build, put in place of the release's files. The label on bossmox.tgz is
# what tells running copies a newer build is there; the tag moves to the commit the build came from.
echo "Or, to patch the published $TAG with this build:"
echo "  gh release upload $TAG --repo bossmox/bossmox --clobber $OUT/install.sh $OUT/update-bossmox.sh \"$OUT/bossmox.tgz#bossmox.tgz ($VERSION)\" $OUT/bossmox.tgz.sha256"
echo "  git tag -f $TAG $COMMIT && git push -f origin $TAG"
