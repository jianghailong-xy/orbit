#!/usr/bin/env bash
# ORBIT_REGISTRY=host[:port] ORBIT_ANDROID_KEY_DIR=/private/path \
#   deploy/two-stage/publish-android-sandbox-images.sh <tag-or-commit>
#
# Run on an amd64 Docker build host with KVM compatible with the target node.
# Key storage is outside every build context. Keep it until the pinned images
# are drained. A retry reuses the revision's key and an already published pin.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
[[ $# == 1 && $1 != -* ]] || { echo "Expected one Git tag or commit." >&2; exit 2; }
commit=$(git rev-parse --verify "$1^{commit}")
REGISTRY=${ORBIT_REGISTRY:?Set the private OCI registry host and optional port}
[[ "$REGISTRY" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "Invalid registry." >&2; exit 2; }
keyroot=$(realpath -m "${ORBIT_ANDROID_KEY_DIR:?Set a private key directory outside the checkout}")
[[ "$keyroot" != "$root" && "$keyroot" != "$root/"* ]] || { echo "Store keys outside the checkout." >&2; exit 2; }
mkdir -p "$keyroot"
[[ $(stat -c '%a:%u' "$keyroot") == "700:$(id -u)" ]] || { echo "Key directory must be owned by the publisher and mode 0700." >&2; exit 2; }
mkdir -p "$keyroot/$commit"
exec 9>"$keyroot/$commit/.publish.lock"
flock 9
context=$(mktemp -d)
trap 'rm -rf -- "$context"' EXIT
recipe=deploy/managed-runner/android-sandbox-image
git archive "$commit" src/emu-init "$recipe" deploy/two-stage/registry.sh | tar -x -C "$context"
# shellcheck source=deploy/two-stage/registry.sh
source "$context/deploy/two-stage/registry.sh"
sdk=orbit-android-sdk:$commit
baker=orbit-android-baker:$commit
src="$context/$recipe"
built=false
prepare_builder() {
  if "$built"; then return; fi
  [[ $(uname -m) == x86_64 && -c /dev/kvm ]] || { echo "The snapshot bake needs Linux amd64 KVM." >&2; exit 1; }
  "$src/fetch-sdk.sh" "$context/sdk"
  docker build --platform linux/amd64 --provenance=false --build-context "android-sdk=$context/sdk" \
    -f "$src/Dockerfile.sdk" -t "$sdk" "$src"
  # Keep SDK archives, system images and all keys out of the Go build context.
  mkdir -p "$context/source"
  mv "$context/src" "$context/source/src"
  mkdir -p "$context/source/deploy/managed-runner"
  cp -a "$src" "$context/source/deploy/managed-runner/"
  docker build --platform linux/amd64 --provenance=false --target baker --build-arg "SDK_IMAGE=$sdk" \
    -f "$src/Dockerfile" -t "$baker" "$context/source"
  built=true
}
manifest="$context/profiles"
for profile in api36-phone api36-tablet; do
  keys="$keyroot/$commit/$profile"
  if [[ ! -d "$keys" ]]; then
    prepare_builder
    fresh=$(mktemp -d "$keyroot/$commit/.key.XXXXXX")
    # adb keygen and its matching public-key encoder are from the pinned SDK.
    if ! "$context/sdk/platform-tools/adb" keygen "$fresh/adbkey" >/dev/null; then
      rm -rf -- "$fresh"; exit 1
    fi
    chmod 0600 "$fresh/adbkey"
    mv -T "$fresh" "$keys"
  fi
  test -s "$keys/adbkey" && test -s "$keys/adbkey.pub"
  fingerprint=$(openssl pkey -in "$keys/adbkey" -pubout -outform DER | sha256sum | cut -d' ' -f1)
  image="$REGISTRY/orbit-android-$profile:$commit-${fingerprint:0:16}"
  if ! in_registry "$image"; then
    prepare_builder
    base="$context/base-$profile"
    scratch="$context/scratch-$profile"
    mkdir "$base" "$scratch"
    # The emulator runs offline while the public key and clean state are baked.
    # This mount is an emptyDir equivalent just for the two cold boots.
    docker run --rm --platform linux/amd64 --network none --device /dev/kvm --cap-drop ALL \
      --security-opt no-new-privileges --cpus 4 --memory 8g \
      -v "$scratch:/scratch" -v "$keys:/run/orbit/build-key:ro" -v "$base:/opt/orbit/base" "$baker" "$profile"
    [[ $(cat "$base/key.sha256") == "$fingerprint" && $(cat "$base/profile") == "$profile" ]]
    docker buildx build --platform linux/amd64 --provenance=false --target device --build-arg "SDK_IMAGE=$sdk" \
      --build-context "snapshot=$base" --label "org.opencontainers.image.revision=$commit" \
      --label "dev.orbit.android.adb-key-sha256=$fingerprint" \
      --output "type=image,name=$image,push=true,compression=uncompressed,oci-mediatypes=true,registry.insecure=${ORBIT_REGISTRY_INSECURE:-false}" \
      -f "$src/Dockerfile" "$context/source"
  fi
  pin=$(registry_digest "$image")
  [[ "$pin" =~ @sha256:[0-9a-f]{64}$ ]]
  # Verify a retry's registry object still matches the expected revision/key.
  docker pull "$pin" >&2
  expected="$commit $fingerprint"
  binding=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "dev.orbit.android.adb-key-sha256"}}' "$pin")
  [[ "$binding" == "$expected" ]] || { echo "Registry image has a different revision or ADB key." >&2; exit 1; }
  digest=${pin##*@sha256:}
  printf '%s %s %s\n' "$profile" "$pin" "orbit-$profile-${digest:0:20}" >> "$manifest"
done
python3 - "$manifest" <<'PY'
import json, pathlib, sys
profiles = {}
for line in pathlib.Path(sys.argv[1]).read_text().splitlines():
    profile, image, secret = line.split()
    profiles[profile] = {"image": image, "adbKeySecret": secret}
print(json.dumps(profiles, indent=2))
PY
