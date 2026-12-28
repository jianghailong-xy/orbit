#!/usr/bin/env bash
# Publishes the Orbit Cloud preview edge relay image of a release tag (docs/cloud-services-design.md §2.3, P3):
# orbit-preview-edge (src/preview-edge/Dockerfile). Built from the tag's commit via git archive (never the working
# tree) and pushed to ORBIT_REGISTRY as orbit-preview-edge:<version>; deploy/managed-runner/preview/ pins the image
# by digest. Run on the build host right beside publish-sandbox-images.sh, since the registry is reached only over
# WireGuard:
#
#   ORBIT_REGISTRY=<host:port> publish-preview-edge.sh <vX.Y.Z[-beta.N]> [--no-cache]
#
# A tag whose image is in the registry already (labelled with the tag's commit) is left as it is, so running this
# again is safe. Ends with the image's digest reference, <repository>@sha256:<digest>.
set -euo pipefail

TAG=""
NO_CACHE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-cache) NO_CACHE=1 ;;
    -*) echo "error: unknown argument: $1" >&2; exit 2 ;;
    *)
      [ -z "$TAG" ] || { echo "error: one release tag at a time (got $TAG and $1)" >&2; exit 2; }
      TAG="$1"
      ;;
  esac
  shift
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"
REGISTRY="${ORBIT_REGISTRY:-}"
# shellcheck source=deploy/two-stage/registry.sh
. "$REPO_ROOT/deploy/two-stage/registry.sh"

if ! [[ "$REGISTRY" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
  echo "error: ORBIT_REGISTRY must be the registry's host[:port], such as 10.66.0.3:30500 (it is \"$REGISTRY\")" >&2
  exit 2
fi
if ! [[ "$TAG" =~ $RELEASE_TAG_PATTERN ]]; then
  echo "error: give the release tag to publish, such as v0.2.4-beta.25 (got \"$TAG\")" >&2
  exit 2
fi
if ! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "==> $TAG is not in this checkout: fetching it from origin"
  git fetch --quiet --no-tags origin "refs/tags/$TAG:refs/tags/$TAG" || {
    echo "error: origin has no tag $TAG. /release pushes the tag first; publish it once the tag is on origin." >&2
    exit 1
  }
fi
COMMIT="$(git rev-parse "refs/tags/$TAG^{commit}")"
REMOTE_REFS="$(git ls-remote --tags origin "refs/tags/$TAG" "refs/tags/$TAG^{}")" || {
  echo "error: could not ask origin about $TAG. Nothing was built." >&2
  exit 1
}
ORIGIN_COMMIT="$(printf '%s\n' "$REMOTE_REFS" | awk -v peeled="refs/tags/$TAG^{}" '$2 == peeled { print $1 }')"
[ -n "$ORIGIN_COMMIT" ] || ORIGIN_COMMIT="$(printf '%s\n' "$REMOTE_REFS" | awk -v ref="refs/tags/$TAG" '$2 == ref { print $1 }')"
if [ -z "$ORIGIN_COMMIT" ]; then
  echo "error: origin has no tag $TAG (this checkout's $TAG is $COMMIT). /release pushes the tag first; publish it once the tag is on origin." >&2
  echo "       Nothing was built." >&2
  exit 1
fi
if [ "$ORIGIN_COMMIT" != "$COMMIT" ]; then
  echo "error: this checkout's $TAG points at $COMMIT, but origin's points at $ORIGIN_COMMIT. Publishing would label the image with" >&2
  echo "       the right version and the wrong source. Correct the local tag, then run this again:" >&2
  echo "         git fetch origin 'refs/tags/$TAG:refs/tags/$TAG' --force" >&2
  echo "       Nothing was built." >&2
  exit 1
fi

VERSION="${TAG#v}"
PACKAGE_VERSION="$(git show "$COMMIT:package.json" | sed -nE 's/^  "version": *"([^"]*)".*/\1/p' | head -n 1)"
if [ "$PACKAGE_VERSION" != "$VERSION" ]; then
  echo "error: $TAG's package.json says version \"$PACKAGE_VERSION\", not $VERSION: that is no release of this repository." >&2
  exit 1
fi
if ! git cat-file -e "$COMMIT:src/preview-edge/Dockerfile" 2>/dev/null; then
  echo "error: $TAG ($COMMIT) has no src/preview-edge/Dockerfile: it predates orbit-preview-edge. Publish a later release." >&2
  exit 1
fi

EDGE_IMAGE="$REGISTRY/orbit-preview-edge:$VERSION"
echo "==> The preview edge image of $TAG, from $COMMIT: $EDGE_IMAGE"
if in_registry "$EDGE_IMAGE"; then
  HELD_REVISION="$(registry_revision "$EDGE_IMAGE")"
  if [ "$HELD_REVISION" != "$COMMIT" ]; then
    echo "error: $REGISTRY holds a mismatched $EDGE_IMAGE: its revision label is \"$HELD_REVISION\", but $TAG is $COMMIT." >&2
    echo "       A registry tag is never pushed again, so this image needs a person to look at it. Nothing was built." >&2
    exit 1
  fi
  echo "✓ $EDGE_IMAGE is in $REGISTRY already ($(registry_digest "$EDGE_IMAGE")); nothing was built"
  exit 0
fi
push_preflight

CONTEXT="$(mktemp -d "${TMPDIR:-/tmp}/orbit-preview-edge-$VERSION.XXXXXX")"
trap 'rm -rf "$CONTEXT"' EXIT
git archive --format=tar "$COMMIT" -- src/preview-edge | tar -x -C "$CONTEXT"

FLAGS=()
if [ "$NO_CACHE" -eq 1 ]; then FLAGS+=(--no-cache); fi
LABELS=(--label "org.opencontainers.image.revision=$COMMIT" --label "org.opencontainers.image.version=$VERSION")

echo "==> Building $EDGE_IMAGE"
docker build ${FLAGS[@]+"${FLAGS[@]}"} --provenance=false "${LABELS[@]}" \
  --build-arg "ORBIT_SOURCE_SHA=$COMMIT" \
  -f "$CONTEXT/src/preview-edge/Dockerfile" -t "$EDGE_IMAGE" "$CONTEXT/src/preview-edge"

# scratch plus /orbit-preview-edge only (less the entries docker export adds to any container).
CID="$(docker create "$EDGE_IMAGE")"
FILES="$(docker export "$CID" | tar -t | grep -v '/$' \
  | grep -vxE '\.dockerenv|dev/console|etc/hostname|etc/hosts|etc/mtab|etc/resolv\.conf' | sort | tr '\n' ' ' || true)"
docker rm "$CID" >/dev/null
if [ "$FILES" != "orbit-preview-edge " ]; then
  echo "error: $EDGE_IMAGE holds \"$FILES\", not only orbit-preview-edge. Nothing of it was pushed." >&2
  exit 1
fi
echo "    files: orbit-preview-edge only"

echo "==> Pushing $EDGE_IMAGE"
docker push "$EDGE_IMAGE"
echo "✓ $EDGE_IMAGE is in $REGISTRY ($(registry_digest "$EDGE_IMAGE"))"
