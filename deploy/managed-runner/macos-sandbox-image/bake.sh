#!/bin/bash
# Builds and publishes the macos26-dev image on an Apple silicon Mac with macOS 26 or later. README.md says how to run it.
#
#   bake.sh build  VM AGENT       the base at image.lock's digest → a proven VM; AGENT is a darwin/arm64 orbit-mac-agent
#   bake.sh check  VM             boot a throwaway clone of VM and prove it again
#   bake.sh push   VM REFERENCE   push it, and print the digest that the registry has
#   bake.sh verify VM REFERENCE@DIGEST   the disk and NVRAM of VM are that digest's, byte for byte
#
# ORBIT_MACOS_BAKE_DIR holds the tools and a Tart home of its own (default ~/orbit-macos-bake). Nothing is installed on the
# Mac and nothing needs sudo. ORBIT_MACOS_BAKE_MIN_FREE_GIB (default 17): a step that takes the disk below it is stopped.
# ORBIT_MACOS_BAKE_XCODE (default /Applications/Xcode.app): image.lock's Xcode, which a build only reads.
set -euo pipefail
recipe=$(cd "$(dirname "$0")" && pwd)
dir=${ORBIT_MACOS_BAKE_DIR:-$HOME/orbit-macos-bake}
floor=${ORBIT_MACOS_BAKE_MIN_FREE_GIB:-17}
xcode=${ORBIT_MACOS_BAKE_XCODE:-/Applications/Xcode.app}
export TART_HOME=$dir/tart-home TART_NO_AUTO_PRUNE=1 CHECKPOINT_DISABLE=1
export PACKER_PLUGIN_PATH=$dir/tools/plugins PACKER_CACHE_DIR=$dir/tools/cache PATH=$dir/tools/bin:/usr/bin:/bin:/usr/sbin:/sbin
usage() { sed -n '2,12s/^# \{0,1\}//p' "$0" >&2; exit 2; }
log() { echo "$(date '+%T') $*" >&2; }
locked() { awk -v kind="$1" '$1 == kind' "$recipe/image.lock"; }
free_gib() { df -g "$dir" | awk 'NR == 2 {print $4}'; }

[[ $# -ge 2 && $2 =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] || usage
vm=$2
mkdir -p "$dir/tools/bin" "$dir/tools/cache" "$TART_HOME"

# The disk guard asks the main script to stop its stateless VM and commands, and then exit.
(( $(free_gib) >= floor )) || { log "only $(free_gib) GiB free, and $floor must stay"; exit 1; }
running=
stop_running() {
  [[ -n $running ]] || return 0
  [[ $running == "$vm" || $running == "$vm-check" ]] || return 0
  [[ ! -e $TART_HOME/vms/$running/state.vzvmsave ]] || return 0
  tart stop "$running" --timeout 5 >/dev/null 2>&1 || true
}
stop_all() {
  log "stopped: under $floor GiB free"
  kill -TERM $$ # its trap waits for the command that runs now, then cleanup stops the VM
  pkill -TERM -P $$
}
cleanup() {
  kill "$guard" 2>/dev/null || true
  stop_running
  if [[ $running == "$vm-check" && ! -e $TART_HOME/vms/$running/state.vzvmsave ]]; then tart delete "$running" || true; fi
  rm -rf "$dir/payload" "$dir/xcode"
}
( set +e; while sleep 2; do (( $(free_gib) >= floor )) || { stop_all; exit; }; done ) &
guard=$!
trap cleanup EXIT
trap 'exit 1' TERM INT HUP

tools() {
  local file sha url
  while read -r _ file sha url; do
    [[ -f $dir/tools/$file ]] || curl -fsSL --retry 5 -o "$dir/tools/$file" "$url"
    echo "$sha  $dir/tools/$file" | shasum -a 256 -c - >&2
  done < <(locked host)
  [[ -x $dir/tools/bin/packer ]] || unzip -oq "$dir/tools/packer.zip" packer -d "$dir/tools/bin"
  if [[ ! -x $dir/tools/bin/tart ]]; then
    tar -C "$dir/tools" -xzf "$dir/tools/tart.tar.gz" tart.app
    printf '#!/bin/bash\nexec %q "$@"\n' "$dir/tools/tart.app/Contents/MacOS/tart" > "$dir/tools/bin/tart"
    chmod +x "$dir/tools/bin/tart"
  fi
  if [[ ! -d $PACKER_PLUGIN_PATH ]]; then
    unzip -oq "$dir/tools/packer-plugin-tart.zip" -d "$dir/tools"
    packer plugins install --path "$(ls "$dir"/tools/packer-plugin-tart_v*_arm64)" github.com/cirruslabs/tart >&2
  fi
}

# boot NAME, then wait for its guest agent, which answers once orbit is logged in.
boot() {
  running=$1
  tart run "$1" --no-graphics >&2 &
  local i
  for i in $(seq 180); do
    tart exec "$1" true 2>/dev/null && { log "$1 answers after about $i s"; return; }
    kill -0 $! 2>/dev/null || { log "$1 ended"; return 1; }
    sleep 1
  done
  log "$1 does not answer"; return 1
}
# The guest's own shutdown can hang, so its disk is synced and Tart ends it.
halt() { tart exec "$running" /bin/sh -c 'sync; sleep 2; sync'; tart stop "$running" --timeout 5; running=; }

guest_check() {
  local facts=() name value
  while read -r _ name value; do facts+=("$name=$value"); done < <(locked fact)
  tart exec -i "$running" /bin/bash -s "${facts[@]}" < "$recipe/guest-check.sh"
  local ip; ip=$(tart ip "$running" --resolver agent)
  for port in 22 5900; do
    if nc -z -G 5 "$ip" $port 2>/dev/null; then log "$ip answers on port $port"; return 1; fi
  done
  echo "ok    $ip refuses ports 22 and 5900 from the Mac"
}

case $1 in
  build)
    [[ $# == 3 && -f $3 ]] || usage
    [[ ! -e $TART_HOME/vms/$vm ]] || { log "$vm exists"; exit 1; }
    hash=$(codesign -dvvv "$xcode" 2>&1 | sed -n 's/^CDHash=//p')
    [[ -n $hash && $hash == "$(locked xcode | cut -d' ' -f3)" ]] || { log "$xcode is not image.lock's: its CDHash is '$hash'"; exit 1; }
    tools
    rm -rf "$dir/payload"; mkdir -p "$dir/payload/orbit-image"
    cp "$recipe"/{image.lock,guest-setup.sh,guest-finish.sh,guest-session.sh} "$recipe/../../../src/vm-init/cmd/orbit-mac-agent/org.orbit.mac-agent.plist" "$dir/payload/orbit-image/"
    cp "$3" "$dir/payload/orbit-image/orbit-mac-agent"
    log "archiving $xcode" # virtiofs does not carry the symlinks of the app itself
    rm -rf "$dir/xcode"; mkdir "$dir/xcode"
    aa archive -D "$xcode" -o "$dir/xcode/Xcode.aar"
    running=$vm
    packer build -color=false -var "base=$(locked base | cut -d' ' -f2)" -var "vm=$vm" -var "payload=$dir/payload" -var "xcode=$dir/xcode" \
      -var "brew_remove=$(locked brew-remove | cut -d' ' -f2-)" "$recipe/macos26-dev.pkr.hcl" >&2
    rm -rf "$dir/xcode"
    log "first login of orbit"
    boot "$vm"
    for _ in $(seq 120); do tart exec "$vm" /bin/sh -c 'ls /var/db/orbit-image' | grep -qE 'finished|failed' && break; sleep 1; done
    tart exec "$vm" test -e /var/db/orbit-image/finished || { tart exec "$vm" tail -20 /var/db/orbit-image/finish.log >&2; exit 1; }
    halt
    log "second boot, with a new identity, as a channel's bake gives each clean state"
    tart set "$vm" --random-mac --random-serial
    boot "$vm"
    guest_check
    halt
    ;;
  check)
    tools
    tart clone "$vm" "$vm-check"
    tart set "$vm-check" --random-mac --random-serial
    boot "$vm-check"
    guest_check
    ;;
  push)
    [[ $# == 3 ]] || usage
    tools
    tart push "$vm" "$3" --insecure --concurrency 4 --label "dev.orbit.macos.image-lock=sha256:$(shasum -a 256 < "$recipe/image.lock" | cut -d' ' -f1)" >&2
    host=${3%%/*} name=${3#*/}
    curl -fsS -H 'Accept: application/vnd.oci.image.manifest.v1+json' "http://$host/v2/${name%:*}/manifests/${name##*:}" -o "$dir/manifest.json"
    echo "${3%:*}@sha256:$(shasum -a 256 < "$dir/manifest.json" | cut -d' ' -f1)"
    ;;
  verify)
    [[ $# == 3 && $3 == *@sha256:* ]] || usage
    /usr/bin/python3 - "$TART_HOME/vms/$vm" "$3" <<'PY'
import hashlib, json, os, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
bundle, reference = sys.argv[1:]
name, digest = reference.split("@")
host, repository = name.split("/", 1)
raw = urllib.request.urlopen(urllib.request.Request(f"http://{host}/v2/{repository}/manifests/{digest}",
    headers={"Accept": "application/vnd.oci.image.manifest.v1+json"}), timeout=30).read()
assert "sha256:" + hashlib.sha256(raw).hexdigest() == digest, "the registry's manifest is not " + digest
layers = json.loads(raw)["layers"]
kinds = {}
for layer in layers:
    kinds.setdefault(layer["mediaType"].split(".")[-2], []).append(layer)
jobs, at = [], 0
for layer in kinds["disk"]:
    size = int(layer["annotations"]["org.cirruslabs.tart.uncompressed-size"])
    jobs.append(("disk.img", at, size, layer["annotations"]["org.cirruslabs.tart.uncompressed-content-digest"]))
    at += size
assert at == os.path.getsize(bundle + "/disk.img"), "the disk's size differs"
jobs.append(("nvram.bin", 0, kinds["nvram"][0]["size"], kinds["nvram"][0]["digest"]))
def same(job):
    file, start, size, want = job
    h = hashlib.sha256()
    with open(f"{bundle}/{file}", "rb") as f:
        f.seek(start)
        while size:
            b = f.read(min(size, 4 << 20)); size -= len(b); h.update(b)
            if not b: return False
    return "sha256:" + h.hexdigest() == want
with ThreadPoolExecutor(4) as pool:
    bad = [job[:2] for job, ok in zip(jobs, pool.map(same, jobs)) if not ok]
print(f"{len(jobs) - len(bad)} of {len(jobs)} parts of {bundle} are {reference}'s", *bad)
sys.exit(bool(bad))
PY
    ;;
  *) usage ;;
esac
