#!/usr/bin/env bash
# Publishes the Orbit Cloud sandboxes' two images of a release tag (docs/sandbox-design.md §4.3, §4.5): orbit-sandbox,
# the default image (deploy/managed-runner/sandbox-image/Dockerfile), and orbit-sandbox-base, the run Pod's image that
# holds the supervisor at /.orbit/init and what a service's backup uses (deploy/managed-runner/sandbox-base/Dockerfile).
# Both are built from the tag's commit and pushed to ORBIT_REGISTRY as <name>:<version>; the manager profile names them by digest
# (sandbox.baseImage, and sandbox.defaultImage for a sandbox_create that names no image). /release runs it on the build
# host right after publish-managed-runner.sh, since the registry is reached only over WireGuard.
#
#   ORBIT_REGISTRY=<host:port> publish-sandbox-images.sh <vX.Y.Z[-beta.N]> [--no-cache]
#
# An image of this tag that is in the registry already is left as it is, so running this again is safe. The build reads
# the tag's commit through git archive, never the working tree. Ends with one line per image, <repository>@sha256:<digest>,
# and the profile's two fields as JSON (python3 reads the registry for it): sandbox.baseImage, and sandbox.defaultImage
# with the image's Env, WorkingDir and compressed size, which the manager reads instead of asking the registry.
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
  echo "error: give the release tag to publish, such as v0.1.261-beta.83 (got \"$TAG\")" >&2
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
VERSION="${TAG#v}"
PACKAGE_VERSION="$(git show "$COMMIT:package.json" | sed -nE 's/^  "version": *"([^"]*)".*/\1/p' | head -n 1)"
if [ "$PACKAGE_VERSION" != "$VERSION" ]; then
  echo "error: $TAG's package.json says version \"$PACKAGE_VERSION\", not $VERSION: that is no release of this repository." >&2
  exit 1
fi
for dockerfile in deploy/managed-runner/sandbox-image/Dockerfile deploy/managed-runner/sandbox-base/Dockerfile; do
  if ! git cat-file -e "$COMMIT:$dockerfile" 2>/dev/null; then
    echo "error: $TAG ($COMMIT) has no $dockerfile: it predates the sandbox images. Publish a later release." >&2
    exit 1
  fi
done

SANDBOX_IMAGE="$REGISTRY/orbit-sandbox:$VERSION"
BASE_IMAGE="$REGISTRY/orbit-sandbox-base:$VERSION"

# The manager profile's sandbox.baseImage and sandbox.defaultImage (managed-runner-profile.ts), read from the registry:
# the default image by digest, with its configuration's Env and WorkingDir and its compressed layers' size, which RESOLVING
# takes from the profile so that no registry is asked about it (sandbox-lifecycle.ts).
print_profile_fields() {
  if ! command -v python3 >/dev/null; then
    echo "  python3 is needed to describe the default image for sandbox.defaultImage; the digests are above." >&2
    return 0
  fi
  echo "  The manager profile's sandbox fields:"
  python3 - "$(registry_digest "$BASE_IMAGE")" "$(registry_digest "$SANDBOX_IMAGE")" "$REGISTRY" <<'PY'
import json, subprocess, sys, urllib.request
base, image, registry = sys.argv[1:4]
inspected = json.loads(subprocess.run(['docker', 'manifest', 'inspect', '-v', '--insecure', image], check=True, capture_output=True, text=True).stdout)
manifest = inspected.get('SchemaV2Manifest') or inspected['OCIManifest']
repository = image.split('@')[0].split('/', 1)[1]
with urllib.request.urlopen(f"http://{registry}/v2/{repository}/blobs/{manifest['config']['digest']}", timeout=30) as answer:
    config = json.load(answer).get('config') or {}
print(json.dumps({'baseImage': base, 'defaultImage': {
    'image': image, 'env': config.get('Env') or [], 'workingDir': config.get('WorkingDir') or None,
    'sizeBytes': sum(layer['size'] for layer in manifest['layers'])}}, indent=2))
PY
}

echo "==> The sandboxes' images of $TAG, from $COMMIT: $SANDBOX_IMAGE and $BASE_IMAGE"
if in_registry "$SANDBOX_IMAGE" && in_registry "$BASE_IMAGE"; then
  echo "✓ $SANDBOX_IMAGE is in $REGISTRY already ($(registry_digest "$SANDBOX_IMAGE")); nothing was built"
  echo "✓ $BASE_IMAGE is in $REGISTRY already ($(registry_digest "$BASE_IMAGE")); nothing was built"
  print_profile_fields
  exit 0
fi
push_preflight

CONTEXT="$(mktemp -d "${TMPDIR:-/tmp}/orbit-sandbox-images-$VERSION.XXXXXX")"
trap 'rm -rf "$CONTEXT"' EXIT
# What the two Dockerfiles read, as their Dockerfile.dockerignore files admit it, at the tag's commit.
git archive --format=tar "$COMMIT" -- src/sandbox-init deploy/managed-runner/sandbox-image deploy/managed-runner/sandbox-base \
  | tar -x -C "$CONTEXT"
FLAGS=()
if [ "$NO_CACHE" -eq 1 ]; then FLAGS+=(--no-cache); fi
LABELS=(--label "org.opencontainers.image.revision=$COMMIT" --label "org.opencontainers.image.version=$VERSION")

# orbit-sandbox: nothing from the context, so it is built from its own directory.
if ! in_registry "$SANDBOX_IMAGE"; then
  echo "==> Building $SANDBOX_IMAGE"
  docker build ${FLAGS[@]+"${FLAGS[@]}"} --provenance=false "${LABELS[@]}" \
    -f "$CONTEXT/deploy/managed-runner/sandbox-image/Dockerfile" -t "$SANDBOX_IMAGE" "$CONTEXT/deploy/managed-runner/sandbox-image"
  # What the profile and the acceptance read of it: the toolchains and both servers are there.
  docker run --rm --network none "$SANDBOX_IMAGE" bash -euc \
    'for c in postgres initdb redis-server node npm go python3 gcc git curl; do command -v "$c" >/dev/null || { echo "missing: $c" >&2; exit 1; }; done'
  echo "==> Pushing $SANDBOX_IMAGE"
  docker push "$SANDBOX_IMAGE"
fi

# orbit-sandbox-base: scratch plus three files, so nothing can be run in it to check; its files are listed instead
# (less the few entries `docker export` adds to any container).
if ! in_registry "$BASE_IMAGE"; then
  echo "==> Building $BASE_IMAGE"
  docker build ${FLAGS[@]+"${FLAGS[@]}"} --provenance=false "${LABELS[@]}" \
    -f "$CONTEXT/deploy/managed-runner/sandbox-base/Dockerfile" -t "$BASE_IMAGE" "$CONTEXT"
  CID="$(docker create "$BASE_IMAGE")"
  FILES="$(docker export "$CID" | tar -t | grep -v '/$' \
    | grep -vxE '\.dockerenv|dev/console|etc/hostname|etc/hosts|etc/mtab|etc/resolv\.conf' | LC_ALL=C sort | tr '\n' ' ' || true)"
  docker rm "$CID" >/dev/null
  if [ "$FILES" != ".orbit/init .orbit/restic etc/ssl/certs/ca-certificates.crt " ]; then
    echo "error: $BASE_IMAGE holds \"$FILES\", not only the supervisor, restic and the CA certificates. Nothing of it was pushed." >&2
    exit 1
  fi
  echo "    files: $FILES"
  echo "==> Pushing $BASE_IMAGE"
  docker push "$BASE_IMAGE"
fi
echo "✓ $SANDBOX_IMAGE is in $REGISTRY ($(registry_digest "$SANDBOX_IMAGE"))"
echo "✓ $BASE_IMAGE is in $REGISTRY ($(registry_digest "$BASE_IMAGE"))"
print_profile_fields
