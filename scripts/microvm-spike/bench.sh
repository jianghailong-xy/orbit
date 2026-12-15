#!/usr/bin/env bash
# The spike's workloads, run the same way as uid 10001 in both runners (the guest, through spike.sh guest and
# setpriv; the runc baseline, through spike.sh runc): docs/cloud-runner-microvm-spike.md.
#
#   bench.sh ENV prep                 untimed setup: the source tree, warm npm and Go module caches, @orbit/shared built
#   bench.sh ENV npmci REP            npm ci from the warm cache, node_modules removed first
#   bench.sh ENV vitest REP           the web suite (npm test in src/web: vitest run --maxWorkers=2)
#   bench.sh ENV gocompile REP        runner-go: every package's test binary from an empty build cache
#   bench.sh ENV goslice REP          runner-go: the small packages' tests and a fixed slice of the main package's
#   bench.sh ENV fsync REP            fio: 4 KiB writes, each followed by fsync, 60 s; fsync latency percentiles
#   bench.sh ENV checkouts REP        32 session checkouts by the runner's setupWorktree (checkouts.test)
#
# Every timed run prints one line, also appended to $SPIKE/results.tsv:
#   RESULT <env> <name> <rep> <seconds> <exit status> <details>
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
  local name=$1 start end status
  shift
  sync
  start=$(date +%s.%N)
  "$@" >"$LOG" 2>&1
  status=$?
  end=$(date +%s.%N)
  result "$name" "$(awk -v a="$start" -v b="$end" 'BEGIN { printf "%.2f", b - a }')" "$status" "$(details "$name")"
}
details() {
  case "$1" in
    vitest) grep -aE '^\s*(Test Files|Tests)\s' "$LOG" | tr -s ' ' | tr '\n' ';' ;;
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
npmci)
  cd "$TREE" && rm -rf node_modules src/*/node_modules
  timed npmci npm ci --prefer-offline --no-audit --no-fund
  ;;
vitest)
  cd "$TREE/src/web" && timed vitest npm test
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
  dir=$SPIKE/fio && rm -rf "$dir" && mkdir -p "$dir"
  timed fsync fio --name=fsync --directory="$dir" --rw=randwrite --bs=4k --size=256m --fsync=1 --ioengine=psync \
    --runtime=60 --time_based --output-format=json --output="$SPIKE/logs/fsync-$REP.json"
  python3 - "$SPIKE/logs/fsync-$REP.json" "$ENV" "$REP" <<'PY' | tee -a "$SPIKE/results.tsv"
import json, sys
job = json.load(open(sys.argv[1]))["jobs"][0]
lat = job["sync"]["lat_ns"]
p = lat["percentile"]
ms = lambda ns: "%.3f" % (ns / 1e6)
print("RESULT\t%s\tfsync-latency\t%s\tp99_ms=%s\t0\tp50_ms=%s p99.9_ms=%s mean_ms=%s fsyncs=%d write_iops=%.0f" % (
    sys.argv[2], sys.argv[3], ms(p["99.000000"]), ms(p["50.000000"]), ms(p["99.900000"]), ms(lat["mean"]),
    lat["N"], job["write"]["iops"]))
PY
  rm -rf "$dir"
  ;;
checkouts)
  rm -rf "$SPIKE/co" && mkdir -p "$SPIKE/co"
  export ORBIT_SPIKE_REPO=$SPIKE/orbit.git ORBIT_SPIKE_DIR=$SPIKE/co
  timed checkouts "$SPIKE/checkouts.test" -test.count=1 -test.v -test.timeout=60m -test.run '^TestSpikeThirtyTwoCheckouts$'
  grep -aE 'workspace checkout|checkout [0-9]+:|32 checkouts' "$LOG" | sed 's/^ *//' | tr '\n' ';' | sed 's/^/  /'
  echo
  ;;
*)
  echo "unknown step $STEP" >&2
  exit 2
  ;;
esac
