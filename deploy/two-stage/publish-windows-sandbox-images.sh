#!/usr/bin/env bash
# Publishes the Windows sandbox image of one commit (docs/windows-sandbox-design.md §2, §9): orbit-windows-win11-dev,
# the device target of deploy/managed-runner/windows-sandbox-image/Dockerfile over its profile's bake, pushed to
# ORBIT_REGISTRY as <name>:<commit>. The manager profile names it by digest.
#
#   ORBIT_REGISTRY=10.66.0.3:30500 deploy/two-stage/publish-windows-sandbox-images.sh <commit> [profile...]
#
# The image has both sizes. The first build is the 2-core machine alone, pushed as orbit-windows-<profile>-2core:<commit>
# (its own repository: the registry's prune keeps three tags of each); a Pod of it captures the 4-core machine, which the
# second build adds. A rewrap of an image that has both already is one build.
#
# Run as root on workstation (.3) itself: a bake needs that node's CPU (image.lock's model), one of its KVM slots and its
# security profiles (bake.sh). Everything is read from the commit through git archive, never the working tree. An image of
# the commit that is in the registry already is kept, and a bake resumes where it stopped, so running this again is safe.
# Each image's labels record what it was made of: the revision, the bake's revision, the profile, image.lock's SHA-256, the
# QEMU, OVMF, swtpm and passt packages, the firmware, the virtio-win and installation ISOs, the bake's vm.json and the
# installed toolchain. Its stdout is only the profiles' sandbox.windows.profiles entries as JSON, read back from the
# registry at the end; the bake, the builds and the pushes report on stderr.
#
# ORBIT_WINDOWS_BAKE_REVISION=<earlier commit> wraps that commit's bake, still on this node, with this commit's PID 1
# instead of baking again: the guest, its agent and the checkpoint stay as they were. image.lock must not have changed.
# ORBIT_WINDOWS_REWRAP=<registry>/orbit-windows-<profile>@sha256:… does the same from a published image of one profile,
# when its bake is no longer on the node: the image's own layers are reused, and only this commit's PID 1 is added.
set -euo pipefail
umask 022
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
[[ $# -ge 1 && $1 != -* ]] || { echo "Expected a Git commit, then optionally the profiles to publish." >&2; exit 2; }
commit=$(git rev-parse --verify "$1^{commit}")
shift
(( $# > 0 )) || set -- win11-dev
for profile in "$@"; do
  case "$profile" in win11-dev) ;; *) echo "Unknown profile $profile." >&2; exit 2 ;; esac
done
REGISTRY=${ORBIT_REGISTRY:?Set the private OCI registry host and optional port, such as 10.66.0.3:30500}
[[ "$REGISTRY" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "Invalid registry." >&2; exit 2; }
recipe=deploy/managed-runner/windows-sandbox-image
git cat-file -e "$commit:$recipe/bake.sh" 2>/dev/null || { echo "$commit has no $recipe/bake.sh." >&2; exit 1; }
rewrap=${ORBIT_WINDOWS_REWRAP:-}
if [[ -n "$rewrap" ]]; then
  [[ "$rewrap" =~ ^${REGISTRY}/orbit-windows-([a-z0-9-]+)@sha256:[0-9a-f]{64}$ && ${BASH_REMATCH[1]} == "$*" ]] ||
    { echo "ORBIT_WINDOWS_REWRAP must be one published image of the one profile named, by digest in $REGISTRY." >&2; exit 2; }
  # Its labels, read from the registry: the bake it wraps, and the profile and image.lock it was made with.
  read -r rewrap_bake rewrap_profile rewrap_lock rewrap_sized < <(python3 -I - "$REGISTRY" "$rewrap" <<'PY'
import json, sys, urllib.request
registry, pin = sys.argv[1:3]
repository, digest = pin.split("/", 1)[1].split("@")
def get(path, accept):
    request = urllib.request.Request(f"http://{registry}/v2/{repository}/{path}", headers={"Accept": accept})
    with urllib.request.urlopen(request, timeout=30) as answer:
        return json.load(answer)
manifest = get(f"manifests/{digest}", "application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json")
labels = (get(f"blobs/{manifest['config']['digest']}", "*/*").get("config") or {}).get("Labels") or {}
print(labels.get("dev.orbit.windows.bake-revision", "-"), labels.get("dev.orbit.windows.profile", "-"),
      labels.get("dev.orbit.windows.image-lock", "-"), "yes" if "dev.orbit.windows.vm-4" in labels else "no")
PY
  )
  [[ "$rewrap_profile" == "$*" ]] || { echo "$rewrap is a $rewrap_profile image, not $*." >&2; exit 1; }
  ORBIT_WINDOWS_BAKE_REVISION=$rewrap_bake
fi
bake_commit=$(git rev-parse --verify "${ORBIT_WINDOWS_BAKE_REVISION:-$commit}^{commit}")
context=$(mktemp -d)
trap 'rm -rf -- "$context"' EXIT
for revision in "$commit" "$bake_commit"; do
  [[ ! -d "$context/$revision" ]] || continue
  mkdir "$context/$revision"
  # An earlier bake's revision may be from before src/win-init became src/vm-init.
  init=src/vm-init
  git cat-file -e "$revision:$init" 2>/dev/null || init=src/win-init
  git archive "$revision" "$init" "$recipe" deploy/two-stage/registry.sh | tar -x -C "$context/$revision"
done
# shellcheck source=deploy/two-stage/registry.sh
source "$context/$commit/deploy/two-stage/registry.sh"
src=$context/$commit/$recipe
lock=$src/image.lock
lock_sha=$(sha256sum < "$lock" | cut -d' ' -f1)
cmp -s "$lock" "$context/$bake_commit/$recipe/image.lock" ||
  { echo "image.lock changed since $bake_commit: QEMU, OVMF, the machine or the guest differ, so bake again." >&2; exit 1; }
[[ -z "$rewrap" || "$rewrap_lock" == "sha256:$lock_sha" ]] ||
  { echo "$rewrap was made with image.lock $rewrap_lock, not this commit's sha256:$lock_sha." >&2; exit 1; }
export ORBIT_WINDOWS_BAKE_DIR=${ORBIT_WINDOWS_BAKE_DIR:-/var/lib/orbit-windows-bake}

# The baker, its agent and the bake are the bake revision's.
baker=$REGISTRY/orbit-windows-baker:$bake_commit
baker_pin=""
prepare_baker() {
  [[ -z "$baker_pin" ]] || return 0
  if ! in_registry "$baker"; then
    push_preflight
    docker build --progress=plain --provenance=false --target baker --build-arg "REVISION=$bake_commit" \
      --label "org.opencontainers.image.revision=$bake_commit" -f "$context/$bake_commit/$recipe/Dockerfile" -t "$baker" \
      "$context/$bake_commit"
    docker push "$baker" >&2
  fi
  baker_pin=$(registry_digest "$baker")
}
deb() { # PACKAGE: its version and SHA-256 as image.lock pins them
  awk -v p="$1" '$1 == "deb" && index($2, p "_") == 1 { split($2, f, "_"); gsub("%3a", ":", f[2]); print f[2] " sha256:" $3 }' "$lock"
}
pinned() { awk -v k="$1" -v n="$2" '$1 == k && $2 == n { print "sha256:" $3 }' "$lock"; }
compact() { python3 -I -c 'import json, sys; print(json.dumps(json.load(open(sys.argv[1])), separators=(",", ":")))' "$1"; }
# The device builds' cache: each bake's COPY (~20 GB), the steps built on it, and the bake's local source. BuildKit keeps
# a record while a record built on it remains, so a prune filtered on the COPY frees nothing, and the CLI takes one id
# filter at a time: each record goes by ID, children first. The prunes report on stderr.
prune_device_cache() {
  docker builder du --verbose > "$context/cache.txt"
  python3 -I - "$context/cache.txt" <<'PY' | while read -r id; do docker builder prune -af --filter "id=$id" >&2; done
import sys
records, record, field = {}, None, None
for line in open(sys.argv[1]):
    line = line.rstrip("\n")
    if not line.strip():
        record = field = None
    elif line.startswith("ID:"):
        record = records[line[3:].strip()] = {"Parents": []}
    elif record is not None and field == "Parents" and line.startswith(" - "):
        record["Parents"].append(line[3:].strip())
    elif record is not None and ":" in line:
        field, _, value = (part.strip() for part in line.partition(":"))
        if field != "Parents":
            record[field] = value
children = {}
for name, record in records.items():
    for parent in record["Parents"]:
        children.setdefault(parent, []).append(name)
for name, record in records.items():
    if record.get("Type") == "regular" and "COPY --from=orbit-windows-" in record.get("Description", ""):
        chain, stack = [], [name]
        while stack:
            chain.append(stack.pop())
            stack += children.get(chain[-1], [])
        print(*reversed(chain), sep="\n")
PY
  docker builder prune -af --filter 'description~=orbit-windows-' >&2
}

published=$context/published
for profile in "$@"; do
  final=$REGISTRY/orbit-windows-$profile:$commit
  image=$REGISTRY/orbit-windows-$profile-2core:$commit
  if [[ "${rewrap_sized:-no}" == yes ]] || in_registry "$final"; then image=$final; fi
  if [[ -n "$rewrap" ]] && ! in_registry "$image"; then
    # The other labels (packages, firmware, ISOs, vm.json, toolchain) are the published image's, the same bake's.
    push_preflight
    docker build --progress=plain --provenance=false --target rewrap --build-arg "REVISION=$commit" \
      --build-arg "PUBLISHED=$rewrap" \
      --label "org.opencontainers.image.revision=$commit" \
      --label "dev.orbit.windows.bake-revision=$bake_commit" \
      --label "dev.orbit.windows.profile=$profile" \
      --label "dev.orbit.windows.image-lock=sha256:$lock_sha" \
      -f "$src/Dockerfile" -t "$image" "$context/$commit"
    docker push "$image" >&2
    # BuildKit pulled the published image for FROM without tagging it, so only this image is docker's to remove.
    docker image rm "$image" >/dev/null
  elif ! in_registry "$image"; then
    prepare_baker
    "$context/$bake_commit/$recipe/bake.sh" "$profile" "$baker_pin" "$bake_commit" >&2
    base=$ORBIT_WINDOWS_BAKE_DIR/$bake_commit/$profile/base
    docker build --progress=plain --provenance=false --target device --build-arg "REVISION=$commit" \
      --build-context "orbit-windows-base=$base" \
      --label "org.opencontainers.image.revision=$commit" \
      --label "dev.orbit.windows.bake-revision=$bake_commit" \
      --label "dev.orbit.windows.profile=$profile" \
      --label "dev.orbit.windows.image-lock=sha256:$lock_sha" \
      --label "dev.orbit.windows.qemu=$(deb qemu-system-x86)" \
      --label "dev.orbit.windows.qemu-utils=$(deb qemu-utils)" \
      --label "dev.orbit.windows.ovmf=$(deb ovmf)" \
      --label "dev.orbit.windows.ovmf-code=$(pinned ovmf OVMF_CODE_4M.secboot.fd)" \
      --label "dev.orbit.windows.swtpm=$(deb swtpm)" \
      --label "dev.orbit.windows.passt=$(deb passt)" \
      --label "dev.orbit.windows.virtio-win=$(pinned iso virtio-win)" \
      --label "dev.orbit.windows.installation-media=$(pinned iso "$profile")" \
      --label "dev.orbit.windows.vm=$(compact "$base/vm.json")" \
      --label "dev.orbit.windows.toolchain=$(compact "$base/toolchain.json")" \
      -f "$src/Dockerfile" -t "$image" "$context/$commit"
    docker push "$image" >&2
    # The registry's copy is the one kept: the local image and the build's ~40 GB of cache go. The bake stays for a
    # rewrap until its directory is deleted.
    docker image rm "$image" >/dev/null
    prune_device_cache
  fi
  if [[ "$image" != "$final" ]]; then
    base_pin=$(registry_digest "$image")
    "$src/bake.sh" "$profile" "$base_pin" "$commit" 4 >&2
    size=$ORBIT_WINDOWS_BAKE_DIR/$commit/$profile-4/base
    push_preflight
    docker build --progress=plain --provenance=false --target sized --build-arg "PUBLISHED=$base_pin" \
      --build-context "orbit-windows-size=$size" \
      --label "dev.orbit.windows.vm-4=$(compact "$size/vm.json")" \
      -f "$src/Dockerfile" -t "$final" "$context/$commit"
    docker push "$final" >&2
    docker image rm "$final" >/dev/null
    prune_device_cache
  fi
  echo "$profile $(registry_digest "$final")" >> "$published"
done

# Read back from the registry: each image must be this commit's bake of its profile, whoever pushed it.
python3 -I - "$REGISTRY" "$commit" "$lock_sha" "$published" <<'PY'
import json, subprocess, sys, urllib.request
registry, commit, lock, published = sys.argv[1:5]
profiles = {}
for line in open(published).read().splitlines():
    profile, pin = line.split()
    inspected = json.loads(subprocess.run(["docker", "manifest", "inspect", "-v", "--insecure", pin],
                                          check=True, capture_output=True, text=True).stdout)
    manifest = inspected.get("SchemaV2Manifest") or inspected["OCIManifest"]
    repository = pin.split("@")[0].split("/", 1)[1]
    with urllib.request.urlopen(f"http://{registry}/v2/{repository}/blobs/{manifest['config']['digest']}", timeout=30) as answer:
        labels = (json.load(answer).get("config") or {}).get("Labels") or {}
    vm = json.loads(labels.get("dev.orbit.windows.vm") or "{}")
    got = [labels.get("org.opencontainers.image.revision"), labels.get("dev.orbit.windows.profile"),
           labels.get("dev.orbit.windows.image-lock"), vm.get("profile")]
    if got != [commit, profile, "sha256:" + lock, profile]:
        sys.exit(f"{pin} is not {commit}'s {profile}: its revision, profile, image.lock and baked profile are {got}.")
    four = json.loads(labels.get("dev.orbit.windows.vm-4") or "{}")
    if [vm["cpus"], vm["memoryMiB"], four.get("cpus"), four.get("memoryMiB")] != [4, 6144, 8, 14336]:
        sys.exit(f"{pin} does not have the 2-core and 4-core machines: {vm}, {four}.")
    print(f"==> {pin}, {sum(layer['size'] for layer in manifest['layers'])} bytes compressed", file=sys.stderr)
    for key in sorted(labels):
        print(f"    {key}={labels[key]}", file=sys.stderr)
    entry = {"image": pin, "cpuMillis": 2000, "cpuLimitMillis": 4000, "memoryMiB": 8192, "ephemeralMiB": 16384,
             "guestCpus": vm["cpus"], "guestMemoryMiB": vm["memoryMiB"], "tpm": True, "secureBoot": True, "cores": [2, 4]}
    profiles[profile] = entry
print(json.dumps(profiles, indent=2))
PY
