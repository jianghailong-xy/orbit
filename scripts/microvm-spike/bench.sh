#!/usr/bin/env bash
# The spike's workloads, run the same way as uid 10001 in both runners (the guest, through spike.sh guest and
# setpriv; the runc baseline, through spike.sh runc): docs/cloud-runner-microvm-spike.md.
#
#   bench.sh ENV prep                 untimed setup: the source tree, warm npm and Go module caches, @orbit/shared built
#   bench.sh ENV npmclean REP         removing node_modules, to stable storage (rm -rf, then syncfs)
#   bench.sh ENV npmci REP            npm ci from the warm cache, node_modules removed first
#   bench.sh ENV vitest REP           a fixed twelfth of the web suite's files (npm test in src/web, vitest's --shard=1/12)
#   bench.sh ENV vitestfull REP       all of it: 819 files, of which the runc Pod on .3 finished 252 in 20 minutes
#   bench.sh ENV goclean REP          emptying Go's build cache, so that gocompile starts at once
#   bench.sh ENV gocompile REP        runner-go: every package's test binary from an empty build cache
#   bench.sh ENV goslice REP          runner-go: the small packages' tests and a fixed slice of the main package's
#   bench.sh ENV fsync REP            4 KiB random writes, each followed by fsync, 60 s; fsync latency percentiles
#   bench.sh ENV checkoutsws REP      untimed: the workspace checkouts are made from (once), without the last run's
#   bench.sh ENV checkouts REP        32 session checkouts by the runner's setupWorktree (checkouts.test)
#
# Every timed run prints one line, also appended to $SPIKE/results.tsv:
#   RESULT <env> <name> <rep> <seconds> <exit status> <details>
# The details end with how tight memory got: in the guest, the lowest MemAvailable during the step (sampled every
# second); in runc, where /proc/meminfo is the node's, the container cgroup's memory.peak since the Pod started. Then
# come the volume's requests during the step (reads, writes, discards and flushes: count, mean ms, MiB), from the block
# device that backs /home/orbit in each runner (virtio-blk or nbd), and the step's start and end (epoch seconds), from
# which window.sh build takes its CPU time on the host.
# Its output goes to $SPIKE/logs/<name>-<rep>.log.
set -uo pipefail
ENV=${1:?usage: bench.sh ENV STEP [REP]} STEP=${2:?step} REP=${3:-0}
export HOME=/home/orbit PATH=/usr/local/go/bin:/home/orbit/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export GOTOOLCHAIN=local CI=1 NO_COLOR=1 npm_config_update_notifier=false
SPIKE=/home/orbit/spike
TREE=$SPIKE/tree
# The main package's slice: git-heavy work a runner does (merges, integrations, worktrees, checkouts, landing).
SLICE='^Test(Merge|Integration|Worktree|Clone|Checkout|Landing)'
mkdir -p "$SPIKE/logs"
LOG=$SPIKE/logs/$STEP-$REP.log

result() { # NAME SECONDS STATUS DETAILS
  local line
  line=$(printf 'RESULT\t%s\t%s\t%s\t%s\t%s\t%s' "$ENV" "$1" "$REP" "$2" "$3" "$4")
  echo "$line" | tee -a "$SPIKE/results.tsv"
}
timed() { # NAME COMMAND...
  local name=$1 start end status watch= io
  shift
  # syncfs, the runner's own volume only: in runc, sync(2) would wait for every file system on the host.
  sync -f "$SPIKE"
  if [ "$ENV" = clh ]; then
    (while :; do awk '$1 == "MemAvailable:" { print int($2 / 1024) }' /proc/meminfo; sleep 1; done >"$LOG.avail") &
    watch=$!
  fi
  io=$(blockstat)
  start=$(date +%s.%N)
  "$@" >"$LOG" 2>&1
  status=$?
  end=$(date +%s.%N)
  io=$(requests "$io" "$(blockstat)")
  [ -z "$watch" ] || { kill "$watch"; wait "$watch" 2>/dev/null; }
  result "$name" "$(awk -v a="$start" -v b="$end" 'BEGIN { printf "%.2f", b - a }')" "$status" \
    "$(details "$name") $(tightest) $io start=$start end=$end"
}
blockstat() { cat "/sys/dev/block/$(awk '$5 == "/home/orbit" { d = $3 } END { print d }' /proc/self/mountinfo)/stat"; }
requests() { # BEFORE AFTER (Documentation/admin-guide/iostats.rst: 17 fields each)
  echo "$1 $2" | awk '
    function part(name, count, ms, sectors,   n) {
      n = $(count + 17) - $count
      printf " %s=%d", name, n
      if (n > 0) printf "/%.1fms", ($(ms + 17) - $ms) / n
      if (sectors) printf "/%dMiB", ($(sectors + 17) - $sectors) / 2048
    }
    { part("reads", 1, 4, 3); part("writes", 5, 8, 7); part("discards", 12, 15, 14); part("flushes", 16, 17, 0) }' | cut -c2-
}
tightest() {
  if [ "$ENV" = clh ]; then echo "min_avail_mib=$(sort -n "$LOG.avail" | head -1)"
  else echo "cg_peak_mib=$(( $(cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo 0) / 1048576 ))"; fi
}
details() {
  case "$1" in
    vitest|vitestfull) grep -aE '^\s*(Test Files|Tests)\s' "$LOG" | tr -s ' ' | tr '\n' ';' ;;
    gocompile|goslice) echo "ok=$(grep -ac '^ok' "$LOG") fail=$(grep -acE '^(--- FAIL|FAIL)' "$LOG")" ;;
    *) tail -c 300 "$LOG" | tr '\n\t' '  ' | tr -cd '[:print:]' | tail -c 120 ;;
  esac
}

case "$STEP" in
prep)
  set -e
  [ -d "$TREE" ] || git clone -q "$SPIKE/orbit.git" "$TREE"
  cd "$TREE"
  git log -1 --format='tree at %H %cI'
  npm ci --no-audit --no-fund >"$SPIKE/logs/prep-npm.log" 2>&1 || { tail -30 "$SPIKE/logs/prep-npm.log"; exit 1; }
  npm run build -w @orbit/shared >"$SPIKE/logs/prep-shared.log" 2>&1 || { tail -30 "$SPIKE/logs/prep-shared.log"; exit 1; }
  (cd src/runner-go && go mod download && go test -count=1 -run '^$' ./... >"$SPIKE/logs/prep-go.log" 2>&1) \
    || { tail -30 "$SPIKE/logs/prep-go.log"; exit 1; }
  echo "prep done: node $(node --version), npm $(npm --version), $(go version)"
  ;;
npmclean)
  cd "$TREE" && timed npmclean sh -c 'rm -rf node_modules src/*/node_modules && sync -f .'
  ;;
npmci)
  cd "$TREE" && rm -rf node_modules src/*/node_modules
  timed npmci npm ci --prefer-offline --no-audit --no-fund
  ;;
vitest)
  cd "$TREE/src/web" && timed vitest npm test -- --shard=1/12
  ;;
vitestfull)
  cd "$TREE/src/web" && timed vitestfull npm test
  ;;
goclean)
  cd "$TREE/src/runner-go" && timed goclean sh -c 'go clean -cache && sync -f .'
  ;;
gocompile)
  cd "$TREE/src/runner-go" && go clean -cache
  timed gocompile go test -count=1 -run '^$' ./...
  ;;
goslice)
  cd "$TREE/src/runner-go"
  timed goslice sh -c "go test -count=1 ./linkpb ./mountfs ./sandboxtar ./cmd/... && go test -count=1 -run '$SLICE' ."
  ;;
fsync)
  # fio's psync job with fsync=1, in Python: today's runner image has no fio, and both runners must run the same
  # test. 4 KiB writes at random offsets of a preallocated 256 MiB file, each followed by fsync, for 60 s; the fsync
  # calls are timed. Python's own cost per write is microseconds; an fsync on RBD takes milliseconds.
  dir=$SPIKE/fsync && rm -rf "$dir" && mkdir -p "$dir"
  timed fsync python3 - "$dir/f" 60 "$SPIKE/logs/fsync-$REP.json" <<'PY'
import json, os, random, sys, time
path, seconds, out = sys.argv[1], float(sys.argv[2]), sys.argv[3]
size, bs = 256 << 20, 4096
fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
os.posix_fallocate(fd, 0, size)
os.fsync(fd)
buf, lat = os.urandom(bs), []
end = time.monotonic() + seconds
while time.monotonic() < end:
    os.pwrite(fd, buf, random.randrange(size // bs) * bs)
    t = time.perf_counter_ns()
    os.fsync(fd)
    lat.append(time.perf_counter_ns() - t)
os.close(fd)
json.dump({"fsync_ns": lat}, open(out, "w"))
PY
  python3 - "$SPIKE/logs/fsync-$REP.json" "$ENV" "$REP" <<'PY' | tee -a "$SPIKE/results.tsv"
import json, sys
lat = sorted(json.load(open(sys.argv[1]))["fsync_ns"])
n = len(lat)
ms = lambda q: "%.3f" % (lat[min(n - 1, int(q * n))] / 1e6)
print("RESULT\t%s\tfsync-latency\t%s\tp99_ms=%s\t0\tp50_ms=%s p99.9_ms=%s mean_ms=%.3f fsyncs=%d" % (
    sys.argv[2], sys.argv[3], ms(0.99), ms(0.50), ms(0.999), sum(lat) / n / 1e6, n))
PY
  rm -rf "$dir"
  ;;
checkoutsws)
  # Its clone took 7 to 18 minutes on 2026-12-16, not alike in the two runners, so their timed parts drifted apart.
  # The last run's checkouts are put aside, not deleted: 32 of them take as long to delete as to make.
  set -e
  ws=$SPIKE/ws
  [ -e "$ws/ready" ] || { rm -rf "$ws"; git clone -q --shared "$SPIKE/orbit.git" "$ws"; echo /ready >>"$ws/.git/info/exclude"; touch "$ws/ready"; }
  [ ! -e "$SPIKE/co" ] || mv "$SPIKE/co" "$SPIKE/co.left-$(date +%s)"
  git -C "$ws" worktree prune
  git -C "$ws" for-each-ref --format='%(refname:short)' 'refs/heads/orbit/spike-*' | xargs -r git -C "$ws" branch -q -D
  sync -f "$SPIKE"
  ;;
checkouts)
  mkdir -p "$SPIKE/co"
  export ORBIT_SPIKE_REPO=$SPIKE/orbit.git ORBIT_SPIKE_DIR=$SPIKE/co ORBIT_SPIKE_WORKSPACE=$SPIKE/ws
  timed checkouts "$SPIKE/checkouts.test" -test.count=1 -test.v -test.timeout=60m -test.run '^TestSpikeThirtyTwoCheckouts$'
  grep -aE 'workspace checkout|checkout [0-9]+:|32 checkouts' "$LOG" | sed 's/^ *//' | tr '\n' ';' | sed 's/^/  /'
  echo
  ;;
*)
  echo "unknown step $STEP" >&2
  exit 2
  ;;
esac
