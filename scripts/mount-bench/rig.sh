#!/usr/bin/env bash
# The mount bench rig: bench.py against the real daemon (src/sandbox-init) and the real runner file
# server (src/runner-go/mountfs) of one commit, on a Linux runner host, with only the relay between
# them emulated. It is NOT gVisor: the daemon serves a kernel FUSE mount, so the kernel (not gVisor)
# decides READ sizes, read-ahead and attribute caching. Use it to compare two commits under the same
# conditions; production numbers come from bench.py in a real sandbox.
#
#   rig.sh build RIG LABEL COMMIT   build both halves of COMMIT (with this checkout's rig tests) into RIG/bin/LABEL
#   rig.sh tree RIG BASE            make RIG's worktree: a private loop-mounted ext4 holding BASE's trees the kit reads
#   rig.sh run RIG LABEL COND [bench.py args...]
#                                   one kit run; COND is idle or loaded; results in RIG/out/LABEL-COND
#
# Halves and relay (mountfs/benchrig_test.go, sandbox-init/mount_rig_test.go): the runner half serves
# RIG/wt on a unix socket; the daemon half mounts RIG/m and relays each way at RIG_RATE MB/s with
# RIG_RTT_MS round trip, at most 4 MiB queued each way. The sandbox side (daemon, relay and bench.py)
# is pinned to RIG_SANDBOX_CPUS (one core by default, like a 1-core sandbox); the runner half to
# RIG_RUNNER_CPUS. COND=loaded runs `stress-ng --cpu 2x --vm 2` pinned to the runner's cores and,
# unless RIG_RATE is set, a 4.8 MB/s relay (run 2's upstream rate). Every run starts from a remounted
# worktree, so the runner's page cache for it is cold; nothing else on the host is dropped.
# RIG_STRESS=0 makes COND=loaded the slow relay only, for a host where stress-ng is disabled (ws01);
# a loaded run whose stress-ng does not start fails rather than report a load it never had.
# RIG_RUNNER_CGROUP, a cgroup v2 directory, starts the runner half in it (say, one whose io.max
# throttles the worktree's loop device); the run then samples its io.pressure and io.stat beside
# the host's /proc/pressure/io every second into pressure.txt. The daemon half traces the relay
# toward it into trace.txt (mount_rig_test.go, rigTrace); bench.py's samples carry wall-clock t0/t1.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
cmd=${1:?usage: rig.sh build|tree|run RIG ...}
RIG=${2:?RIG directory}
mkdir -p "$RIG"
RIG=$(cd "$RIG" && pwd)
SOCKDIR=/tmp/rig.$(printf %s "$RIG" | sha1sum | cut -c1-6) # unix socket paths are short
SANDBOX_CPUS=${RIG_SANDBOX_CPUS:-19}
RUNNER_CPUS=${RIG_RUNNER_CPUS:-20-23}
stress="" runner="" daemon="" probe="" point="" sampler=""

# remount makes the worktree's page cache cold: only this loop device's file system is dropped.
remount() {
  local loop
  loop=$(losetup -j "$RIG/disk.img" -O NAME -n | head -1)
  [ -n "$loop" ] || { echo "no worktree: run rig.sh tree first" >&2; return 1; }
  sync
  for _ in $(seq 60); do
    mountpoint -q "$RIG/wt" || break
    umount "$RIG/wt" 2>/dev/null && break
    sleep 1 # a git gc --auto from making the tree may still hold it
  done
  mountpoint -q "$RIG/wt" && { echo "the worktree stays busy" >&2; return 1; }
  mount "$loop" "$RIG/wt"
}

cleanup() {
  [ -n "$sampler" ] && kill "$sampler" 2>/dev/null || true
  [ -n "$probe" ] && kill "$probe" 2>/dev/null || true
  [ -n "$daemon" ] && kill -TERM "$daemon" 2>/dev/null && wait "$daemon" 2>/dev/null || true
  [ -n "$runner" ] && { for _ in $(seq 100); do kill -0 "$runner" 2>/dev/null || break; sleep 0.1; done; kill "$runner" 2>/dev/null || true; }
  [ -n "$stress" ] && kill "$stress" 2>/dev/null || true
  stress=""
  [ -n "$point" ] && mountpoint -q "$point" && umount -l "$point" || true
}
trap cleanup EXIT

build() {
  local label=${1:?label} commit=${2:?commit} src="$RIG/src-$1"
  rm -rf "$src" && mkdir -p "$src" "$RIG/bin/$label"
  git -C "$repo" archive "$commit" src/sandbox-init src/runner-go | tar -x -C "$src"
  cp "$repo/src/sandbox-init/mount_rig_test.go" "$src/src/sandbox-init/"
  cp "$repo/src/runner-go/mountfs/benchrig_test.go" "$src/src/runner-go/mountfs/"
  (cd "$src/src/sandbox-init" && go test -c -o "$RIG/bin/$label/daemon.test" .)
  (cd "$src/src/runner-go/mountfs" && go test -c -o "$RIG/bin/$label/runner.test" .)
  git -C "$repo" rev-parse "$commit" > "$RIG/bin/$label/commit"
  echo "built $label at $(cat "$RIG/bin/$label/commit")"
}

tree() {
  local base=${1:?base commit}
  mountpoint -q "$RIG/wt" && umount "$RIG/wt"
  [ -z "$(losetup -j "$RIG/disk.img" -O NAME -n 2>/dev/null)" ] || losetup -d $(losetup -j "$RIG/disk.img" -O NAME -n)
  rm -f "$RIG/disk.img" && truncate -s 24G "$RIG/disk.img" && mkfs.ext4 -q -F "$RIG/disk.img"
  local loop
  loop=$(losetup --find --show --direct-io=on "$RIG/disk.img")
  mkdir -p "$RIG/wt" && mount "$loop" "$RIG/wt"
  git -C "$repo" archive "$base" src/web/src src/apiserver/src src/runner-go src/android src/macos src/sandbox-init | tar -x -C "$RIG/wt"
  printf 'tmp/\n' > "$RIG/wt/.gitignore"
  git -C "$RIG/wt" init -q && git -C "$RIG/wt" add -A &&
    git -C "$RIG/wt" -c user.name=rig -c user.email=rig@localhost commit -q -m "bench tree at $base"
  sync
  echo "tree at $base: $(du -sh --exclude=.git "$RIG/wt" | cut -f1)"
}

run() {
  local label=${1:?label} cond=${2:?idle or loaded}; shift 2
  local bin="$RIG/bin/$label" out="$RIG/out/$label-$cond" sock="$SOCKDIR/s"
  local rate=${RIG_RATE:-25} rtt=${RIG_RTT_MS:-12} id
  point="$SOCKDIR/m"
  [ "$cond" = loaded ] && rate=${RIG_RATE:-4.8}
  id=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
  rm -rf "$out" "$SOCKDIR" && mkdir -p "$out" "$point"
  rm -rf "$RIG/wt/tmp"
  remount # a cold runner page cache for this worktree
  {
    echo "label=$label commit=$(cat "$bin/commit") cond=$cond rate=${rate}MB/s rtt=${rtt}ms"
    echo "sandbox cpus=$SANDBOX_CPUS runner cpus=$RUNNER_CPUS host=$(hostname) kernel=$(uname -r)"
    echo "load before: $(cat /proc/loadavg)"
  } | tee "$out/rig.txt"
  if [ "$cond" = loaded ] && [ "${RIG_STRESS:-1}" = 0 ]; then
    echo "load: none on the runner CPUs (RIG_STRESS=0); loaded means the ${rate} MB/s relay only" | tee -a "$out/rig.txt"
  elif [ "$cond" = loaded ]; then
    local n
    n=$(taskset -c "$RUNNER_CPUS" nproc)
    taskset -c "$RUNNER_CPUS" stress-ng --cpu $((2 * n)) --vm 2 --vm-bytes 256M --quiet &
    stress=$!
    sleep 20
    # A host may disable stress-ng (ws01 has a stub that exits 1): never call a run loaded that was not.
    kill -0 "$stress" 2>/dev/null || { stress=""; echo "stress-ng is not running; set RIG_STRESS=0 for a relay-only loaded run"; exit 1; }
    echo "load with stress-ng --cpu $((2 * n)) --vm 2 on $RUNNER_CPUS: $(cat /proc/loadavg)" | tee -a "$out/rig.txt"
  fi
  local cg=${RIG_RUNNER_CGROUP:-}
  if [ -n "$cg" ]; then
    echo "runner cgroup=$cg io.max: $(tr '\n' ' ' < "$cg/io.max")" | tee -a "$out/rig.txt"
    while :; do
      echo "$(date +%s.%N) host $(tr '\n' ' ' < /proc/pressure/io)| cgroup $(tr '\n' ' ' < "$cg/io.pressure")| io.stat $(tr '\n' ' ' < "$cg/io.stat")"
      sleep 1
    done > "$out/pressure.txt" &
    sampler=$!
  fi
  ORBIT_MOUNT_RIG_SOCKET=$sock ORBIT_MOUNT_RIG_ROOT=$RIG/wt ORBIT_MOUNT_RIG_ID=$id ORBIT_MOUNT_RIG_STATS=$out/runner-stats.json \
    sh -c 'cg=$1; shift; [ -z "$cg" ] || echo $$ > "$cg/cgroup.procs"; exec "$@"' sh "$cg" \
    taskset -c "$RUNNER_CPUS" "$bin/runner.test" -test.run '^TestBenchRigRunner$' -test.v -test.timeout 0 > "$out/runner.log" 2>&1 &
  runner=$!
  for _ in $(seq 100); do [ -S "$sock" ] && break; sleep 0.1; done
  ORBIT_MOUNT_RIG_SOCKET=$sock ORBIT_MOUNT_RIG_POINT=$point ORBIT_MOUNT_RIG_ID=$id ORBIT_MOUNT_RIG_RATE=$rate \
    ORBIT_MOUNT_RIG_RTT_MS=$rtt ORBIT_MOUNT_RIG_READY=$out/ready ORBIT_MOUNT_RIG_STATS=$out/daemon-stats.json ORBIT_MOUNT_RIG_TRACE=$out/trace.txt \
    taskset -c "$SANDBOX_CPUS" "$bin/daemon.test" -test.run '^TestBenchRigDaemon$' -test.v -test.timeout 0 > "$out/daemon.log" 2>&1 &
  daemon=$!
  for _ in $(seq 6000); do [ -e "$out/ready" ] && break; kill -0 "$daemon" 2>/dev/null || break; sleep 0.1; done
  [ -e "$out/ready" ] || { echo "the mount did not come up"; cat "$out/daemon.log" "$out/runner.log"; exit 1; }
  taskset -c "$RUNNER_CPUS" python3 "$here/runner-probe.py" --worktree "$RIG/wt" > "$out/probe.log" 2>&1 &
  probe=$!
  local rc=0
  taskset -c "$SANDBOX_CPUS" python3 "$here/bench.py" --mount "$point" --local "$RIG/local" --out "$out" --no-install "$@" ||
    rc=$?
  echo "load after: $(cat /proc/loadavg)" | tee -a "$out/rig.txt"
  [ -z "$stress" ] || { kill "$stress"; wait "$stress" 2>/dev/null || true; stress=""; }
  kill "$probe" 2>/dev/null || true
  probe=""
  kill -TERM "$daemon" && wait "$daemon" || true
  daemon=""
  for _ in $(seq 300); do kill -0 "$runner" 2>/dev/null || break; sleep 0.1; done
  wait "$runner" 2>/dev/null || true
  runner=""
  [ -z "$sampler" ] || { kill "$sampler"; wait "$sampler" 2>/dev/null || true; sampler=""; }
  [ -s "$out/runner-stats.json" ] && python3 "$here/bench.py" report "$out/results.json" --runner "$out/runner-stats.json" > "$out/report.tmp" &&
    mv "$out/report.tmp" "$out/report.md" || true
  echo "bench exit $rc; report: $out/report.md"
  return $rc
}

case $cmd in
build) build "${@:3}" ;;
tree) tree "${@:3}" ;;
run) run "${@:3}" ;;
*) echo "unknown command $cmd" >&2; exit 2 ;;
esac
