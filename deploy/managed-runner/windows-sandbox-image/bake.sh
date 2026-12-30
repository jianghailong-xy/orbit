#!/usr/bin/env bash
# bake.sh PROFILE BAKER COMMIT [CORES]: bake one Windows sandbox profile on workstation (.3), as root on the node itself
# (docs/windows-sandbox-design.md §2, §9). BAKER is the commit's baker image by digest, as the node pulls it.
#
# The bake runs as Pods of the baker image in the scratch namespace orbit-win-bake, never in orbit-cloud-sandboxes, with
# the run Pod's security context (§4) and two hostPath mounts: the work directory and the installation media. Each Pod
# takes the namespace's one KVM slot, and starts only while W1's capacity rule holds (gate below). In order:
#   install   Windows Setup from the evaluation ISO, the agent, then the O5 toolchain through the agent; powers off
#   capture   a cold boot, the settle, the checks, the clean checkpoint and the compressed disk
# leaving the device image's base in $ORBIT_WINDOWS_BAKE_DIR/COMMIT/PROFILE/base. A rerun keeps a finished base,
# captures a provisioned disk, and boots an installed one to provision it again; delete the profile's directory to start over.
#
# With CORES (4), BAKER is instead the profile's published 2-core image, by digest, and one Pod of it captures the machine
# at that size over the image's own disk, leaving base in $ORBIT_WINDOWS_BAKE_DIR/COMMIT/PROFILE-CORES/base:
#   size      the 2-core machine restored and shut down, then a cold boot at the size, and capture's checks and checkpoint
set -euo pipefail
umask 022
die() { echo "bake: $*" >&2; exit 1; }
ts() { date -u +%FT%TZ; }
here=$(cd -- "$(dirname -- "$0")" && pwd)
lock=$here/image.lock
[[ $# == 3 || $# == 4 ]] || die "Expected PROFILE BAKER COMMIT [CORES]."
profile=$1 baker=$2 commit=$3 cores=${4:-}
case "$profile" in win11-dev) ;; *) die "Unknown profile $profile." ;; esac
# The Pod's memory and CPU limit are the size's own (windows-sandbox-profile.ts); room is the disk a capture may need.
case "$cores" in
  "") memory=8Gi cpu_limit=4 room=120 below=80 ;;
  4) memory=16Gi cpu_limit=8 room=30 below=85 ;; # 85 %: where the kubelet starts to delete images
  *) die "Unknown size $cores." ;;
esac
[[ "$baker" =~ ^[A-Za-z0-9.:/_-]+@sha256:[0-9a-f]{64}$ ]] || die "Name the baker image by digest."
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || die "Name the commit by its full hash."
[[ $(id -u) == 0 ]] || die "Run as root on the node."
root=${ORBIT_WINDOWS_BAKE_DIR:-/var/lib/orbit-windows-bake}
cache=$root/cache
work=$root/$commit/$profile${cores:+-$cores}
ns=orbit-win-bake
pod=bake-$profile${cores:+-$cores}
fact() { awk -v n="$1" '$1 == "fact" && $2 == n { print $3 }' "$lock"; }
machine=$(fact machine)
cpu=$(fact cpu)
[[ -n "$machine" && -n "$cpu" ]] || die "image.lock names no machine or CPU model."

if [[ -s "$work/base/vm.json" ]]; then
  echo "$(ts) $profile${cores:+ at $cores cores} of $commit is baked already: $work/base"
  exit 0
fi
# W1's guard rules: this machine is the pinned node workstation (HPC's hostname is workstation too, and its node is
# hpc), and it has the node profiles every Windows Pod names (node/node-profiles.sh).
grep -qE '^node-name:[[:space:]]*workstation[[:space:]]*$' /etc/rancher/k3s/config.yaml.d/90-node-name.yaml ||
  die "k3s's node-name is not pinned to workstation."
node_ip=$(kubectl get node workstation -o jsonpath='{.status.addresses[?(@.type=="InternalIP")].address}')
[[ -n "$node_ip" && " $(hostname -I) " == *" $node_ip "* ]] || die "This machine is not the cluster's node workstation."
cmp -s "$here/node/orbit-win-passt.json" /var/lib/kubelet/seccomp/profiles/orbit-win-passt.json &&
  cmp -s "$here/node/orbit-win-passt" /etc/apparmor.d/orbit-win-passt &&
  grep -q '^orbit-win-passt ' /sys/kernel/security/apparmor/profiles ||
  die "The node lacks this revision's security profiles: run node/node-profiles.sh install first."
# Checkpoints stay on / (local NVMe, §9), never on the data pool, and the bake leaves / under $below %.
mkdir -p "$root"
[[ $(stat -c %d "$root") == $(stat -c %d /) ]] || die "$root is not on /: keep the bake on the node's NVMe."
mkdir -p "$cache/iso" "$cache/tools" "$work"
read -r size used avail < <(df --output=size,used,avail -B1 / | tail -1)
[[ -z "$cores" ]] || used=$((size - avail)) # as the kubelet counts it
(( (used + (room << 30)) * 100 <= size * below )) || die "/ has no room for a bake ($room GiB) under $below %."
chown 10001:10001 "$work"
chmod 0700 "$work"

# The installation media and the toolchain, each checked against image.lock: a cached copy is checked again.
fetch() { # SHA256 URL DEST
  if [[ -f "$3" ]] && sha256sum --check --status <<<"$1  $3"; then return 0; fi
  echo "$(ts) fetching $2"
  curl -fL --retry 5 --retry-all-errors --connect-timeout 30 -o "$3.part" "$2"
  sha256sum --check --strict --quiet <<<"$1  $3.part" || { rm -f "$3.part"; die "$2 does not match image.lock."; }
  chmod 0644 "$3.part"
  mv -f "$3.part" "$3"
}
[[ -n "$cores" ]] || while read -r kind name sha rest; do
  case "$kind" in
    iso) fetch "$sha" "${rest#* }" "$cache/iso/$name.iso" ;;
    tool) fetch "$sha" "$rest" "$cache/tools/$name" ;;
  esac
done < <(grep -E '^(iso|tool) ' "$lock")

# The scratch namespace: one KVM slot, and the production sandbox-egress policy, read from orbit-cloud-sandboxes (never
# changed there) and applied unchanged, so the guest's downloads reach the public internet and nothing private.
if kubectl get namespace "$ns" >/dev/null 2>&1; then
  [[ $(kubectl get namespace "$ns" -o jsonpath='{.metadata.labels.orbit\.dev/role}') == windows-bake ]] ||
    die "Namespace $ns exists and is not the bake's."
fi
egress=$(kubectl -n orbit-cloud-sandboxes get networkpolicy sandbox-egress -o json)
python3 -I -c '
import json, sys
ns, spec = sys.argv[1], json.loads(sys.argv[2])["spec"]
meta = lambda name: {"name": name, "namespace": ns, "labels": {"orbit.dev/role": "windows-bake"}}
print(json.dumps({"apiVersion": "v1", "kind": "List", "items": [
    {"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": ns, "labels": {"orbit.dev/role": "windows-bake"}}},
    {"apiVersion": "v1", "kind": "ResourceQuota", "metadata": meta("kvm-slot"),
     "spec": {"hard": {"requests.devices.kubevirt.io/kvm": "1"}}},
    {"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": meta("sandbox-egress"), "spec": spec}]}))
' "$ns" "$egress" | kubectl apply -f -
spec_sha() { python3 -I -c 'import hashlib, json, sys; print(hashlib.sha256(json.dumps(json.load(sys.stdin)["spec"], sort_keys=True).encode()).hexdigest())'; }
[[ $(spec_sha <<<"$egress") == $(kubectl -n "$ns" get networkpolicy sandbox-egress -o json | spec_sha) ]] ||
  die "The scratch namespace's sandbox-egress differs from production's."

# W1's capacity rule (W1b's gate): the bake takes a KVM slot only while no other Pod holds one, so one stays free for an
# Android sandbox; CPU, memory and ephemeral storage left after it still fit one Android Pod (2 CPU, 8Gi, 2Gi); every
# Cloud runner the account has (the mr- Pods of orbit-cloud on any node, at least one) is Ready and none
# restarts during the hold; no Pod of orbit-cloud or orbit-cloud-sandboxes waits to be scheduled; the node is healthy. All
# of it has to hold for two minutes, because production Pods start in bursts: on 2026-12-10 the managed runners came up
# one by one over 90 s, and a gate that opened early in the burst left no room for Android. It waits, saying why once
# per reason.
# ORBIT_WINDOWS_GATE_WAIVER="<today's UTC date, YYYY-MM-DD> <who granted it and why>" is an owner's waiver for one day's
# run. The gate then checks only that the node is healthy, that the bake's own Pod fits (CPU, memory, ephemeral storage
# and a free KVM slot), that every Cloud runner is scheduled and Ready, that no runner waits to be scheduled and that the
# scratch quota holds. It skips the Android reserve and the two-minute hold, and logs the waiver. A waiver dated any
# other day is refused.
gate() {
  python3 -I - "$ns" "${ORBIT_WINDOWS_GATE_WAIT:-10800}" "${ORBIT_WINDOWS_GATE_WAIVER:-}" "$memory" <<'PY'
import json, re, subprocess, sys, time
from decimal import Decimal
ns, wait, waiver = sys.argv[1], int(sys.argv[2]), sys.argv[3]
if waiver and not waiver.startswith(time.strftime("%Y-%m-%d ", time.gmtime())):
    sys.exit("bake: the gate waiver is not dated today (UTC): " + waiver)
if waiver:
    print(time.strftime("%FT%TZ", time.gmtime()), "gate waiver in force:", waiver, flush=True)
mine = {"cpu": "2", "memory": sys.argv[4], "ephemeral-storage": "1Gi"}
android = {"cpu": "2", "memory": "8Gi", "ephemeral-storage": "2Gi"}
scale = {"": 1, "m": Decimal("0.001"), "k": 1000, "M": 1000**2, "G": 1000**3, "T": 1000**4,
         "Ki": 1024, "Mi": 1024**2, "Gi": 1024**3, "Ti": 1024**4}
def quantity(v):
    m = re.fullmatch(r"([0-9.]+)(m|k|M|G|T|Ki|Mi|Gi|Ti)?", v)
    return Decimal(m[1]) * scale[m[2] or ""]
def get(*a):
    return subprocess.check_output(["kubectl", *a], text=True)
fleet = None
def refusal():
    global fleet
    node = json.loads(get("get", "node", "workstation", "-o", "json"))["status"]
    cond = {c["type"]: c["status"] for c in node["conditions"]}
    if cond.get("Ready") != "True" or any(cond.get(k) != "False" for k in ("MemoryPressure", "DiskPressure", "PIDPressure")):
        return f"the node is not healthy: {cond}"
    alloc = get("describe", "node", "workstation").split("Allocated resources:")[-1]
    kvm = re.search(r"^\s*devices\.kubevirt\.io/kvm\s+(\d+)", alloc, re.M)
    slots, held = int(node["allocatable"].get("devices.kubevirt.io/kvm", 0)), int(kvm[1]) if kvm else 0
    if waiver and slots - held < 1:
        return "no KVM slot is free"
    if not waiver and (slots < 2 or held != 0):
        return "another Pod holds a KVM slot"
    for r in mine:
        row = re.search(r"^\s*" + re.escape(r) + r"\s+(\S+)", alloc, re.M)
        left = quantity(node["allocatable"][r]) - quantity(row[1]) - quantity(mine[r])
        if waiver and left < 0:
            return f"too little {r} for the bake's Pod"
        if not waiver and left < quantity(android[r]):
            return f"too little {r} would be left for an Android sandbox"
    pods = json.loads(get("-n", "orbit-cloud", "get", "pods", "-o", "json"))["items"]
    runners = [p for p in pods if p["metadata"]["name"].startswith("mr-")]
    fleet = sorted((p["metadata"]["name"], sum(c.get("restartCount", 0) for c in p["status"].get("containerStatuses", [])))
                   for p in runners)
    ready = sum(any(c["type"] == "Ready" and c["status"] == "True" for c in p["status"].get("conditions", [])) for p in runners)
    if not runners:
        return "no Cloud runner is running"
    if ready < len(runners):
        return f"{ready} of the {len(runners)} Cloud runners are Ready"
    for space in ("orbit-cloud",) if waiver else ("orbit-cloud", "orbit-cloud-sandboxes"):
        items = pods if space == "orbit-cloud" else json.loads(get("-n", space, "get", "pods", "-o", "json"))["items"]
        if any(p["status"].get("phase") == "Pending" and not p["spec"].get("nodeName") for p in items):
            return f"a Pod of {space} waits to be scheduled"
    if json.loads(get("-n", ns, "get", "resourcequota", "kvm-slot", "-o", "json"))["spec"]["hard"].get(
            "requests.devices.kubevirt.io/kvm") != "1":
        return "the scratch quota does not cap the bake at one KVM slot"
    return None
deadline, said, clear, hold, held = time.monotonic() + wait, None, None, 0 if waiver else 120, None
while True:
    why, now = refusal(), time.monotonic()
    if why is None and clear is not None and fleet != held:
        why = "a Cloud runner restarted or was replaced during the hold"
    held = fleet
    if why is not None:
        clear = None
    else:
        clear = now if clear is None else clear
        if now - clear >= hold:
            break
        why = "the room has to hold for two minutes"
    if why != said:
        print(time.strftime("%FT%TZ", time.gmtime()), "gate waits:", why, flush=True)
        said = why
    if now > deadline:
        sys.exit("bake: the gate did not open: " + why)
    time.sleep(20)
print(time.strftime("%FT%TZ", time.gmtime()), "gate open", flush=True)
PY
}

# One verb of orbit-win-init's bake in its own Pod, its log saved in the work directory; fails with the verb. Read a
# running bake with kubectl -n orbit-win-bake logs, and its screen in the work directory's shots.
phase() { # the Pod's phase; Gone once it was deleted, Unknown while the API server does not answer
  local out
  if out=$(kubectl -n "$ns" get pod "$pod" -o jsonpath='{.status.phase}' 2>&1); then echo "$out"
  elif [[ "$out" == *NotFound* ]]; then echo Gone
  else echo Unknown; fi
}
run() { # VERB DEADLINE_SECONDS
  local args="\"$machine\", \"$cpu\""
  [[ -z "$cores" ]] || args="\"$cores\""
  kubectl -n "$ns" delete pod "$pod" --ignore-not-found --wait=true >/dev/null
  gate
  echo "$(ts) $profile: $1"
  kubectl -n "$ns" create -f - <<YAML
apiVersion: v1
kind: Pod
metadata:
  name: $pod
  labels: {orbit.dev/role: windows-bake, orbit.dev/windows-profile: $profile}
spec:
  nodeSelector: {kubernetes.io/hostname: workstation, kubernetes.io/os: linux, kubernetes.io/arch: amd64}
  restartPolicy: Never
  activeDeadlineSeconds: $2
  terminationGracePeriodSeconds: 30
  automountServiceAccountToken: false
  enableServiceLinks: false
  dnsPolicy: None
  dnsConfig: {nameservers: ["1.1.1.1", "8.8.8.8"]}
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    runAsGroup: 10001
    fsGroup: 10001
    supplementalGroups: [$(stat -c %g /dev/kvm)]
    seccompProfile: {type: RuntimeDefault}
  containers:
    - name: vm
      image: $baker
      imagePullPolicy: IfNotPresent
      command: ["/.orbit/orbit-win-init", "bake", "$1", "$profile", $args]
      resources:
        requests: {cpu: "2", memory: $memory, ephemeral-storage: 1Gi, devices.kubevirt.io/kvm: "1"}
        limits: {cpu: "$cpu_limit", memory: $memory, ephemeral-storage: 2Gi, devices.kubevirt.io/kvm: "1"}
      securityContext:
        privileged: false
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: {drop: ["ALL"]}
        seccompProfile: {type: Localhost, localhostProfile: profiles/orbit-win-passt.json}
        appArmorProfile: {type: Localhost, localhostProfile: orbit-win-passt}
      volumeMounts:
        - {name: scratch, mountPath: /scratch}
        - {name: work, mountPath: /work}
        - {name: iso, mountPath: /iso, readOnly: true}
  volumes:
    - {name: scratch, emptyDir: {sizeLimit: 1Gi}}
    - {name: work, hostPath: {path: $work, type: Directory}}
    - {name: iso, hostPath: {path: $cache/iso, type: Directory}}
YAML
  local now waited=0
  while now=$(phase); [[ "$now" == Pending || "$now" == Unknown ]]; do
    if (( waited >= 600 )); then
      kubectl -n "$ns" describe pod "$pod" | tail -20
      kubectl -n "$ns" delete pod "$pod" --wait=true >/dev/null # never left to start later, unwatched
      die "The $1 Pod did not start."
    fi
    sleep 5
    waited=$((waited + 5))
  done
  while [[ "$now" == Running || "$now" == Unknown ]]; do
    sleep 30
    now=$(phase)
  done
  kubectl -n "$ns" logs "pod/$pod" > "$work/$1.log" 2>&1 || true
  tail -5 "$work/$1.log"
  [[ "$now" == Succeeded ]] || die "$1 ended in phase $now; see $work/$1.log and $work/shots."
  kubectl -n "$ns" delete pod "$pod" --wait=true >/dev/null
}

if [[ -z "$cores" && ! -s "$work/toolchain.json" ]]; then
  # The cfg ISO, built by the baker's xorriso: autounattend.xml with a password made for this bake (never stored
  # elsewhere, and unknown after it), the two guest scripts, the agent of this commit, and the toolchain with its sums.
  if [[ ! -s "$work/cfg.iso" ]]; then
    stage=$(mktemp -d "$root/.cfg.XXXXXX")
    mkdir "$stage/in" "$stage/in/tools" "$stage/out"
    password="Orbit-$(openssl rand -hex 12)-Z9"
    sed "s/__PASSWORD__/$password/g" "$here/autounattend-$profile.xml" > "$stage/in/autounattend.xml"
    unset password
    cp "$here/orbit-setup.ps1" "$here/orbit-provision.ps1" "$stage/in/"
    awk '$1 == "tool" { print $3 "  " $2 }' "$lock" > "$stage/in/tools.sha256"
    for name in $(awk '$1 == "tool" { print $2 }' "$lock"); do ln "$cache/tools/$name" "$stage/in/tools/$name"; done
    docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --read-only --user 0:0 \
      -v "$stage/in:/in:ro" -v "$stage/out:/out" --entrypoint xorriso "$baker" -as mkisofs -quiet -r -J -V ORBIT_CFG \
      -o /out/cfg.iso -graft-points /=/in /orbit-win-agent.exe=/.orbit/orbit-win-agent.exe
    install -o 10001 -g 10001 -m 0400 "$stage/out/cfg.iso" "$work/cfg.iso"
    rm -rf -- "$stage"
  fi
  run install 25200
fi
if [[ -n "$cores" ]]; then run size 10800; else run capture 10800; fi
[[ -s "$work/base/vm.json" ]] || die "The capture left no vm.json."
# The base holds all the device image needs; the bake's own disk, firmware variables and TPM state go (its logs stay).
rm -rf -- "$work/cfg.iso" "$work/disk.qcow2" "$work/vars.fd" "$work/run/tpm"
echo "$(ts) $profile${cores:+ at $cores cores} of $commit is baked: $work/base"
cat "$work/base/vm.json"
du -h --apparent-size "$work/base"/* | sed 's/^/  logical /'
du -h "$work/base"/* | sed 's/^/  allocated /'
