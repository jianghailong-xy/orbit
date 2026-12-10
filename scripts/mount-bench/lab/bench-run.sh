#!/usr/bin/env bash
# One benchmark run in the lab (lab.sh): mount the served worktree with RIG, run bench.py in the sandbox, collect
# the daemon's and the runner's stats, and write the merged report.
#
#   LAB=/mnt/tmp/fp1 bench-run.sh LABEL RIG idle|loaded [bench.py args...]
#
# The lab stands for two machines on one host: the runner host is RUNNER_CPUS (default 0-19), where the rig runs;
# the sandbox's node is the CPUs lab.sh up pinned the container to. The loaded condition is the slow link only: the
# relay at LOADED_RATE (default 4.8e6 bytes/s) instead of the rig's 30 MB/s. It puts no stress on the host: ws01
# disables stress-ng (a 24-worker run starved it), and by the project coordinator's ruling no substitute CPU or
# memory hog stands in for it, so host load is measured on production. RIG_PREFIX runs the rig under a prefix.
set -euo pipefail
: "${LAB:?LAB must name the lab directory}"
here=$(cd "$(dirname "$0")" && pwd)
label=$1 rig=$2 cond=$3
shift 3
RUNNER_CPUS=${RUNNER_CPUS:-0-19}
out=$LAB/results/$label
rm -rf "$out" && mkdir -p "$out"
wt=$LAB/wt
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT

{
  echo "label=$label condition=$cond rig=$rig runner_cpus=$RUNNER_CPUS rig_prefix=${RIG_PREFIX:-}"
  echo "init=$(sha256sum "$LAB/rootfs/.orbit/init" | cut -c1-16) rig=$(sha256sum "$rig" | cut -c1-16)"
  echo "start $(date -u +%FT%TZ) load $(cut -d' ' -f1-3 /proc/loadavg) $(grep MemAvailable /proc/meminfo)"
} >"$out/meta.txt"

( while sleep 10; do echo "$(date -u +%T) $(cut -d' ' -f1-3 /proc/loadavg)"; done ) >"$out/load.log" &
pids+=($!)
rigargs=${RIG_ARGS:-}
if [ "$cond" = loaded ]; then
  rigargs="-rate ${LOADED_RATE:-4.8e6} $rigargs"
  echo "loaded: the relay at ${LOADED_RATE:-4.8e6} bytes/s; no host stress" >>"$out/meta.txt"
fi

# shellcheck disable=SC2086
${RIG_PREFIX:-} taskset -c "$RUNNER_CPUS" "$rig" -root "$wt" -runsc "$LAB/g/runsc" -runsc-root "$LAB/runsc-root" \
  -container "${LAB_ID:-fp1sbx}" -stats "$out/runner-stats.json" $rigargs >"$out/rig.log" 2>&1 &
rigpid=$!
for _ in $(seq 120); do grep -q '^mounted' "$out/rig.log" && break; sleep 0.5; done
grep -q '^mounted' "$out/rig.log" || { cat "$out/rig.log"; exit 1; }
# runner-probe.py ends on the request "stop", which the last run left behind: start from no request.
rm -f "$wt/tmp/mount-bench/probe/request" "$wt/tmp/mount-bench/probe/answer"
taskset -c "$RUNNER_CPUS" python3 "$here/../runner-probe.py" --worktree "$wt" >"$out/probe.log" 2>&1 &
pids+=($!)

rc=0
"$here/lab.sh" run python3 /mnt/worktree/scripts/mount-bench/bench.py --no-install \
  --out "/mnt/worktree/tmp/mount-bench/out-$label" "$@" >"$out/bench.log" 2>&1 || rc=$?
echo "end $(date -u +%FT%TZ) load $(cut -d' ' -f1-3 /proc/loadavg) bench_exit=$rc" >>"$out/meta.txt"
cleanup
pids=()
kill -TERM "$rigpid" 2>/dev/null || true
wait "$rigpid" 2>/dev/null || true
cp "$wt/tmp/mount-bench/out-$label/results.json" "$out/" 2>/dev/null || true
python3 "$here/../bench.py" report "$out/results.json" --runner "$out/runner-stats.json" >"$out/report.md" 2>&1 || true
echo "$out"
exit "$rc"
