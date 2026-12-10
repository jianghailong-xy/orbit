#!/usr/bin/env bash
# The direct-path lab (docs/sandbox-worktree-mount-plan.md §6.13.9): the mount's direct path against its relay on one
# host, with the real pieces at both ends.
#
# The sandbox is the real init (PID 1 `serve`, `ctl mount`, the FUSE daemon and its direct listener) in a local gVisor
# container, runsc's defaults as production's empty [runsc_config], whose network is gVisor's own stack on a veth pair,
# as a run Pod's is on the pod network. The runner is the runner's real mount client and file server, and in place of
# the apiserver a double that runs `ctl` through `runsc exec` as the apiserver runs it through pods/exec
# (src/runner-go/sandbox_mount_lab_test.go). The double holds the relay to a one-way delay and a byte rate, Phase 0's
# run 1 from a Cloud runner by default (RELAY_RTT_MS=12, RELAY_RATE=25 MB/s); the direct path is real: TLS over TCP to
# the sandbox's address, through the host's veth and gVisor's network stack (DIRECT_DELAY_US adds a one-way delay on
# each end, for a hop between nodes).
#
#   LAB=/mnt/tmp/t1lab lab.sh setup TARBALL_DIR   runsc from TARBALL_DIR/gvisor.tar.bz2, the rootfs image, the bundle
#   LAB=... lab.sh build                          this checkout's init into the rootfs, its runner half, the served tree
#   LAB=... lab.sh up | down                      the network namespace and veth pair, then the container (init serve)
#   LAB=... lab.sh bench LABEL relay|direct [bench.py args...]
#                                                 one run of the Phase 0 kit on the mount; results in LAB/results/LABEL
#   LAB=... lab.sh cut LABEL [bench.py args...]   a direct run whose connection is cut in the middle of the kit's create
#                                                 and write rows (KIT_CUTS) and of two checked writes (check.py, of
#                                                 CHECK_FILES files and CHECK_MIB MiB); exits 0 only if every command
#                                                 exited 0, every file matches and every cut fell back to the relay
#   LAB=... lab.sh report OUT RUN...              the runs side by side, as markdown
#
# Each run's sandbox side is pinned to SANDBOX_CPUS (default 20-23; the container has 1 CPU and 2 GiB, as a run Pod),
# its runner side to RUNNER_CPUS (default 0-19). Run the benchmarks under the host's heavy-job lock.
set -euo pipefail
: "${LAB:?LAB must name the lab directory}"
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
RUNSC=${RUNSC:-$LAB/g/runsc}
ID=${LAB_ID:-t1sbx}
NS=${LAB_NS:-t1lab}
NET=${LAB_NET:-10.199.7} # the host's end is .1, the sandbox's .2
HOST_IF=${NS}h SBX_IF=${NS}s
SANDBOX_CPUS=${SANDBOX_CPUS:-20-23}
RUNNER_CPUS=${RUNNER_CPUS:-0-19}
RUN_TMP=${RUN_TMP:-/tmp/t1l} # the runner half's temporary directory: short, for the unix sockets under it
# The cut run's cuts in the kit, METHOD@CONDITION (see cut_at), and its checked writes, cut at half and at a quarter.
KIT_CUTS=${KIT_CUTS:-"reset@files:tmp/mount-bench/run-*/files-500-loop:250 drop@size:tmp/mount-bench/run-*/big:$((150 << 20))"}
CHECK_FILES=${CHECK_FILES:-2000} CHECK_MIB=${CHECK_MIB:-512}
rs() { "$RUNSC" --root "$LAB/runsc-root" "$@"; }
say() { echo "$(date -u +%T.%3N) $*"; }

# ------------------------------------------------------------------------------------------------ the runner half
runner_pid=""
start_runner() { # OUT MODE: the mount, served by the runner half, with the direct path offered when MODE is direct
  local out=$1 mode=$2 direct=""
  [ "$mode" = direct ] && direct=$NET.2
  mkdir -p "$RUN_TMP"
  ORBIT_MOUNT_LAB_RUNSC=$RUNSC ORBIT_MOUNT_LAB_RUNSC_ROOT=$LAB/runsc-root ORBIT_MOUNT_LAB_CONTAINER=$ID \
    ORBIT_MOUNT_LAB_ROOT=$LAB/wt ORBIT_MOUNT_LAB_DIRECT=$direct ORBIT_MOUNT_LAB_RTT_MS=${RELAY_RTT_MS:-12} \
    ORBIT_MOUNT_LAB_RATE=${RELAY_RATE:-25} ORBIT_MOUNT_LAB_EVENTS=$out/events.log ORBIT_MOUNT_LAB_STATS=$out/runner-stats.json \
    TMPDIR=$RUN_TMP taskset -c "$RUNNER_CPUS" "$LAB/runner.test" -test.run '^TestMountDirectLab$' -test.v -test.timeout 0 \
    >"$out/runner.log" 2>&1 &
  runner_pid=$!
  wait_for 120 "the mount" grep -q ' mounted ' "$out/events.log"
  if [ "$mode" = direct ]; then
    wait_for 60 "the direct path" grep -q ' direct-held ' "$out/events.log"
  fi
}
stop_runner() {
  [ -n "$runner_pid" ] || return 0
  kill -TERM "$runner_pid" 2>/dev/null || true
  wait "$runner_pid" 2>/dev/null || true
  runner_pid=""
}
wait_for() { # SECONDS WHAT CMD...: until CMD succeeds
  local limit=$1 what=$2
  shift 2
  for _ in $(seq $((limit * 10))); do
    "$@" 2>/dev/null && return 0
    [ -z "$runner_pid" ] || kill -0 "$runner_pid" 2>/dev/null || { echo "the runner half exited" >&2; return 1; }
    sleep 0.1
  done
  echo "waited $limit s for $what" >&2
  return 1
}
count() {
  local n
  n=$(grep -c -- "$1" "$2" 2>/dev/null) || true
  echo "${n:-0}"
}
# Each fallback is one op=mount-attach answered, each direct stream one direct-held (sandbox_mount_lab_test.go).
fell_back() { [ "$(count 'mount-attach answered' "$1")" -gt "$2" ]; }
held_again() { [ "$(count ' direct-held ' "$1")" -gt "$2" ]; }
is_direct() { [ "$(count ' direct-held ' "$1")" -gt "$(count 'mount-attach answered' "$1")" ]; }
secs() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.3f", b - a }'; }

# ------------------------------------------------------------------------------------------------ cutting the path
heal() {
  while iptables -w -D INPUT -i "$HOST_IF" -j DROP 2>/dev/null; do :; done
  while iptables -w -D OUTPUT -o "$HOST_IF" -j DROP 2>/dev/null; do :; done
}
# cut_path METHOD: reset aborts the runner's socket (the kernel sends a reset); drop makes the path drop every packet
# both ways, so only the runner's keepalive and TCP_USER_TIMEOUT can tell.
cut_path() {
  case $1 in
  reset) ss -K -tn dst "$NET.2" dport = :7420 >/dev/null ;;
  drop)
    iptables -w -I INPUT -i "$HOST_IF" -j DROP
    iptables -w -I OUTPUT -o "$HOST_IF" -j DROP
    ;;
  esac
}
# reached COND: a condition on the runner's copy of the worktree. files:DIR:N, at least N entries in DIR (a glob);
# size:FILE:BYTES, FILE (a glob) at least BYTES long.
reached() {
  local kind=${1%%:*} rest=${1#*:} path n
  path=${rest%:*} n=${rest##*:}
  # shellcheck disable=SC2086
  set -- $LAB/wt/$path
  [ -e "$1" ] || return 1
  case $kind in
  files) [ "$(find "$1" -mindepth 1 -maxdepth 1 | wc -l)" -ge "$n" ] ;;
  size) [ "$(stat -c %s "$1")" -ge "$n" ] ;;
  esac
}
# cut_at OUT METHOD COND: once COND holds and the stream is direct, cut it; wait for the relay to carry the mount
# (op=mount-attach answered), heal the path, and wait until the runner is direct again. One line in OUT/cuts.txt.
cut_at() {
  local out=$1 method=$2 cond=$3 t0 t1 t2 attaches helds
  wait_for 1800 "$cond" reached "$cond"
  attaches=$(count 'mount-attach answered' "$out/events.log") helds=$(count ' direct-held ' "$out/events.log")
  t0=$(date +%s.%N)
  say "cut ($method) at $cond"
  cut_path "$method"
  wait_for 90 "the fallback" fell_back "$out/events.log" "$attaches"
  t1=$(date +%s.%N)
  heal
  wait_for 300 "the direct path again" held_again "$out/events.log" "$helds"
  t2=$(date +%s.%N)
  say "fell back after $(secs "$t0" "$t1") s; direct again after $(secs "$t0" "$t2") s"
  printf '%s\t%s\t%s\t%s\n' "$method" "$cond" "$(secs "$t0" "$t1")" "$(secs "$t0" "$t2")" >>"$out/cuts.txt"
}

meta() { # OUT MODE
  local out=$1 delay
  {
    delay=$(tc qdisc show dev "$HOST_IF" 2>/dev/null | grep -o 'delay [^ ]*' | head -1 | cut -d' ' -f2) || true
    echo "mode=$2 relay_rtt_ms=${RELAY_RTT_MS:-12} relay_rate_mbs=${RELAY_RATE:-25} direct_delay_each_way=${delay:-none}"
    echo "commit=$(cat "$LAB/commit") runsc=$("$RUNSC" --version | head -1) host=$(hostname) kernel=$(uname -r)"
    echo "sandbox_cpus=$SANDBOX_CPUS runner_cpus=$RUNNER_CPUS"
    echo "start $(date -u +%FT%TZ) load $(cut -d' ' -f1-3 /proc/loadavg)"
  } >"$out/meta.txt"
}

in_sandbox() { rs exec "$ID" /.orbit/init ctl run --cwd /root -- "$@"; }

case "${1:-}" in
setup)
  mkdir -p "$LAB/img" "$LAB/g" "$LAB/tmp"
  if [ ! -x "$RUNSC" ]; then
    [ ! -f "$2/gvisor.tar.bz2.sha512" ] || (cd "$2" && sha512sum -c gvisor.tar.bz2.sha512)
    tar -xjf "$2/gvisor.tar.bz2" -C "$LAB/g"
  fi
  printf 'FROM node:24-trixie-slim\nRUN apt-get update && apt-get install -y --no-install-recommends python3 rsync git ca-certificates procps attr && rm -rf /var/lib/apt/lists/*\n' >"$LAB/img/Dockerfile"
  docker build -q -t t1-direct-lab:1 "$LAB/img"
  rm -rf "$LAB/rootfs" "$LAB/vol" && mkdir -p "$LAB/rootfs" "$LAB/vol"
  cid=$(docker create t1-direct-lab:1) && docker export "$cid" | tar -C "$LAB/rootfs" -xf - && docker rm "$cid" >/dev/null
  mkdir -p "$LAB/rootfs/.orbit/vol" && cp -a "$LAB/rootfs" "$LAB/vol/rootfs"
  mkdir -p "$LAB/vol/rootfs/mnt/worktree" "$LAB/vol/rootfs/work" "$LAB/bundle"
  (cd "$LAB/bundle" && rm -f config.json && "$RUNSC" spec -- /.orbit/init serve)
  python3 - "$LAB" "$NS" "$NET" <<'EOF'
import json, sys
lab, ns, net = sys.argv[1:4]
p = f"{lab}/bundle/config.json"
c = json.load(open(p))
c["root"] = {"path": f"{lab}/rootfs", "readonly": True}
c["process"]["terminal"] = False
# The egress proof needs a target it cannot reach: the host's end of the veth, where nothing listens.
c["process"]["env"] += [f"ORBIT_SANDBOX_PROBE_TARGETS={net}.1:6443"]
caps = ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_FSETID", "CAP_FOWNER", "CAP_MKNOD", "CAP_NET_RAW", "CAP_SETGID",
        "CAP_SETUID", "CAP_SETFCAP", "CAP_SETPCAP", "CAP_NET_BIND_SERVICE", "CAP_SYS_CHROOT", "CAP_KILL",
        "CAP_AUDIT_WRITE", "CAP_SYS_ADMIN"]
c["process"]["capabilities"] = {k: caps for k in ("bounding", "effective", "permitted")}
c["process"]["noNewPrivileges"] = False
c["mounts"].append({"destination": "/.orbit/vol", "type": "bind", "source": f"{lab}/vol", "options": ["rbind", "rw"]})
c["linux"].setdefault("resources", {})
c["linux"]["resources"]["memory"] = {"limit": 2 * 1024 ** 3}
c["linux"]["resources"]["cpu"] = {"quota": 100000, "period": 100000}
c["linux"]["cgroupsPath"] = "/t1-direct-lab"
for n in c["linux"]["namespaces"]:
    if n["type"] == "network":
        n["path"] = f"/var/run/netns/{ns}"
json.dump(c, open(p, "w"), indent=1)
EOF
  ;;
build)
  mkdir -p "$LAB/tmp"
  c=$(git -C "$repo" rev-parse HEAD)
  [ -z "$(git -C "$repo" status --porcelain -- src/sandbox-init src/runner-go scripts/mount-bench)" ] || c=$c+uncommitted
  echo "$c" >"$LAB/commit"
  (cd "$repo/src/sandbox-init" && CGO_ENABLED=0 go build -buildvcs=false -trimpath -o "$LAB/rootfs/.orbit/init" .)
  (cd "$repo/src/runner-go" && TMPDIR=$LAB/tmp go test -c -o "$LAB/runner.test" .)
  # The served worktree: what the kit and check.py read, a git checkout as a session's is.
  rm -rf "$LAB/wt" && mkdir -p "$LAB/wt"
  tar -C "$repo" -cf - scripts/mount-bench src/sandbox-init | tar -x -C "$LAB/wt"
  printf 'tmp/\n' >"$LAB/wt/.gitignore"
  git -C "$LAB/wt" init -q && git -C "$LAB/wt" add -A &&
    git -C "$LAB/wt" -c user.name=lab -c user.email=lab@localhost commit -q -m "the lab's tree at $c"
  echo "built at $c"
  ;;
up)
  ip netns add "$NS"
  ip link add "$HOST_IF" type veth peer name "$SBX_IF"
  ip link set "$SBX_IF" netns "$NS"
  ip addr add "$NET.1/24" dev "$HOST_IF"
  ip link set "$HOST_IF" up
  ip -n "$NS" addr add "$NET.2/24" dev "$SBX_IF"
  ip -n "$NS" link set "$SBX_IF" up
  ip -n "$NS" link set lo up
  if [ "${DIRECT_DELAY_US:-0}" != 0 ]; then
    tc qdisc replace dev "$HOST_IF" root netem delay "${DIRECT_DELAY_US}us"
    ip netns exec "$NS" tc qdisc replace dev "$SBX_IF" root netem delay "${DIRECT_DELAY_US}us"
  fi
  # The sandbox outlives this script, so it gets none of the caller's descriptors: run as `flock LOCK lab.sh up`,
  # it would otherwise hold LOCK until `down`.
  (
    cd "$LAB/bundle"
    for fd in /proc/$BASHPID/fd/*; do
      fd=${fd##*/}
      [ "$fd" -le 2 ] || eval "exec $fd>&-"
    done
    setsid taskset -c "$SANDBOX_CPUS" "$RUNSC" --root "$LAB/runsc-root" run "$ID" >"$LAB/serve.log" 2>&1 </dev/null &
  )
  for _ in $(seq 90); do
    if rs exec "$ID" /.orbit/init ctl status 2>/dev/null | grep -q '"confined"'; then
      say "up: $ID at $NET.2"
      exit 0
    fi
    sleep 1
  done
  cat "$LAB/serve.log" >&2
  exit 1
  ;;
down)
  heal
  rs kill "$ID" KILL 2>/dev/null || true
  sleep 1
  rs delete -force "$ID" 2>/dev/null || true
  ip link del "$HOST_IF" 2>/dev/null || true
  ip netns del "$NS" 2>/dev/null || true
  ;;
bench | cut)
  op=$1 label=$2
  mode=direct
  if [ "$op" = bench ]; then
    mode=$3
    shift
  fi
  shift 2
  out=$LAB/results/$label
  rm -rf "$out" && mkdir -p "$out"
  meta "$out" "$mode"
  watcher=""
  trap 'heal; stop_runner; [ -z "$watcher" ] || kill "$watcher" 2>/dev/null || true' EXIT
  rm -rf "$LAB/wt/tmp" "$LAB/vol/rootfs/work/out/$label"
  start_runner "$out" "$mode"
  say "mounted ($mode)"
  if [ "$op" = cut ]; then
    # By default the kit's create row (a process per file) and its 500 MiB write, each cut halfway.
    (for c in $KIT_CUTS; do cut_at "$out" "${c%%@*}" "${c#*@}" || exit 1; done) >"$out/cut.log" 2>&1 &
    watcher=$!
  fi
  rc=0
  in_sandbox python3 /mnt/worktree/scripts/mount-bench/bench.py --no-install --out "/work/out/$label" "$@" \
    >"$out/bench.log" 2>&1 || rc=$?
  echo "bench_exit=$rc" >>"$out/meta.txt"
  cp "$LAB/vol/rootfs/work/out/$label/results.json" "$out/" 2>/dev/null || true
  verdict=0
  if [ "$op" = cut ]; then
    wait "$watcher" || { echo "the cuts in the kit did not all happen" >>"$out/verdict.txt"; verdict=1; }
    check=/mnt/worktree/tmp/direct-lab/check
    for part in small big; do
      wait_for 300 "the direct path" is_direct "$out/events.log"
      case $part in
      small) (cut_at "$out" drop "files:tmp/direct-lab/check/small:$((CHECK_FILES / 2))") >>"$out/cut.log" 2>&1 & ;;
      big) (cut_at "$out" reset "size:tmp/direct-lab/check/big:$((CHECK_MIB / 4 << 20))") >>"$out/cut.log" 2>&1 & ;;
      esac
      watcher=$!
      c=0
      in_sandbox python3 /mnt/worktree/scripts/mount-bench/direct-lab/check.py "$part" "$check" --files "$CHECK_FILES" \
        --mib "$CHECK_MIB" >>"$out/check.log" 2>&1 || c=$?
      echo "check_${part}_exit=$c" >>"$out/meta.txt"
      [ "$c" = 0 ] || { echo "check.py $part exited $c" >>"$out/verdict.txt"; verdict=1; }
      wait "$watcher" || { echo "the cut in check.py $part did not happen" >>"$out/verdict.txt"; verdict=1; }
    done
    # Every byte as the sandbox reads it, as the runner's disk holds it, and as it must be.
    in_sandbox python3 /mnt/worktree/scripts/mount-bench/direct-lab/check.py manifest "$check" >"$out/manifest-sandbox.txt" 2>>"$out/check.log" || verdict=1
    python3 "$here/check.py" manifest "$LAB/wt/tmp/direct-lab/check" >"$out/manifest-runner.txt"
    python3 "$here/check.py" expect --files "$CHECK_FILES" --mib "$CHECK_MIB" >"$out/manifest-expected.txt"
    for side in sandbox runner; do
      cmp -s "$out/manifest-$side.txt" "$out/manifest-expected.txt" || { echo "the $side's files differ from what was written" >>"$out/verdict.txt"; verdict=1; }
    done
    python3 - "$out/results.json" >>"$out/verdict.txt" <<'EOF' || verdict=1
import json, sys
r = json.load(open(sys.argv[1]))
bad = [f"{s['row']} [{s['side']}] exited {s['rc']}" for s in r["samples"] if s["rc"] != 0]
bad += [f"{k}: {v}" for k, v in r["notes"].items() if k.startswith("group ")]
if bad:
    print("\n".join(bad))
sys.exit(1 if bad else 0)
EOF
    [ "$rc" = 0 ] || { echo "bench.py exited $rc" >>"$out/verdict.txt"; verdict=1; }
    want=$(($(echo "$KIT_CUTS" | wc -w) + 2))
    [ "$(wc -l <"$out/cuts.txt")" = "$want" ] || { echo "$(wc -l <"$out/cuts.txt") of $want cuts fell back" >>"$out/verdict.txt"; verdict=1; }
  elif [ "$mode" = direct ]; then
    # Strangers at the real listener while the mount is direct: refused, and the mount stays where it was.
    helds=$(count ' direct-held ' "$out/events.log") attaches=$(count 'op=mount-attach' "$out/events.log")
    s=0
    TMPDIR=$RUN_TMP ORBIT_MOUNT_LAB_STRANGER=$NET.2:7420 "$LAB/runner.test" -test.run '^TestMountDirectLabStranger$' -test.v \
      >"$out/stranger.log" 2>&1 || s=$?
    in_sandbox ls /mnt/worktree/scripts/mount-bench >/dev/null || s=1
    [ "$(count ' direct-held ' "$out/events.log")" = "$helds" ] && [ "$(count 'op=mount-attach' "$out/events.log")" = "$attaches" ] || s=1
    echo "stranger_exit=$s" >>"$out/meta.txt"
    [ "$s" = 0 ] || { echo "a stranger was not refused, or it moved the mount" >>"$out/verdict.txt"; verdict=1; }
  fi
  stop_runner
  trap - EXIT
  heal
  echo "end $(date -u +%FT%TZ) load $(cut -d' ' -f1-3 /proc/loadavg)" >>"$out/meta.txt"
  python3 "$repo/scripts/mount-bench/bench.py" report "$out/results.json" --runner "$out/runner-stats.json" >"$out/report.md" 2>&1 || true
  if [ "$verdict" != 0 ] || [ "$rc" != 0 ]; then
    say "$label: FAILED"
    cat "$out/verdict.txt" 2>/dev/null || true
    exit 1
  fi
  say "$label: ok ($out)"
  ;;
report)
  shift
  python3 "$here/report.py" "$@"
  ;;
*)
  sed -n '2,30p' "$0"
  exit 2
  ;;
esac
