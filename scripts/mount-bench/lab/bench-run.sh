#!/usr/bin/env bash
# One benchmark run in the lab (lab.sh): mount the served worktree with RIG, run bench.py in the sandbox, collect
# the daemon's and the runner's stats, and write the merged report.
#
#   LAB=/mnt/tmp/fp1 bench-run.sh LABEL RIG idle|loaded [bench.py args...]
#
# The lab stands for two machines on one host: the runner host is RUNNER_CPUS (default 0-19), where the rig and,
# in the loaded condition, the load run; the sandbox's node is the CPUs lab.sh up pinned the container to. The load
# is LOAD_HOGS busy loops (default two per CPU) pinned to RUNNER_CPUS in a systemd scope of default CPU weight in
# fp1-bench.slice. ws01 disables stress-ng (a 24-worker run starved the host), so a loaded run sets RUNNER_CPUS to
# a couple of CPUs: the loops contend with the rig there and leave the host's other CPUs alone. RIG_PREFIX runs
# the rig under a prefix, e.g. a sibling scope carrying the runner unit's priority:
# RIG_PREFIX="systemd-run --scope -q --slice=fp1-bench.slice -p CPUWeight=1000".
set -euo pipefail
: "${LAB:?LAB must name the lab directory}"
here=$(cd "$(dirname "$0")" && pwd)
label=$1 rig=$2 cond=$3
shift 3
RUNNER_CPUS=${RUNNER_CPUS:-0-19}
out=$LAB/results/$label
rm -rf "$out" && mkdir -p "$out"
wt=$LAB/wt
cpus=$(taskset -c "$RUNNER_CPUS" nproc)
pids=()
loadunit=fp1-load-$label
cleanup() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  systemctl stop "$loadunit.scope" 2>/dev/null || true
}
trap cleanup EXIT

{
  echo "label=$label condition=$cond rig=$rig runner_cpus=$RUNNER_CPUS rig_prefix=${RIG_PREFIX:-}"
  echo "init=$(sha256sum "$LAB/rootfs/.orbit/init" | cut -c1-16) rig=$(sha256sum "$rig" | cut -c1-16)"
  echo "start $(date -u +%FT%TZ) load $(cut -d' ' -f1-3 /proc/loadavg) $(grep MemAvailable /proc/meminfo)"
} >"$out/meta.txt"

( while sleep 10; do echo "$(date -u +%T) $(cut -d' ' -f1-3 /proc/loadavg)"; done ) >"$out/load.log" &
pids+=($!)
if [ "$cond" = loaded ]; then
  hogs=${LOAD_HOGS:-$((2 * cpus))}
  systemd-run --scope -q --slice=fp1-bench.slice -p CPUWeight=100 --unit="$loadunit" taskset -c "$RUNNER_CPUS" \
    sh -c "for i in \$(seq $hogs); do (while :; do :; done) & done; wait" >"$out/load-hogs.log" 2>&1 &
  sleep 5
  systemctl is-active -q "$loadunit.scope" || { echo "the load never started" >&2; exit 1; }
  echo "load: $hogs busy loops on CPUs $RUNNER_CPUS, scope $loadunit (CPUWeight=100)" >>"$out/meta.txt"
  sleep 15 # let the load average climb
fi

# shellcheck disable=SC2086
${RIG_PREFIX:-} taskset -c "$RUNNER_CPUS" "$rig" -root "$wt" -runsc "$LAB/g/runsc" -runsc-root "$LAB/runsc-root" \
  -container "${LAB_ID:-fp1sbx}" -stats "$out/runner-stats.json" ${RIG_ARGS:-} >"$out/rig.log" 2>&1 &
rigpid=$!
for _ in $(seq 120); do grep -q '^mounted' "$out/rig.log" && break; sleep 0.5; done
grep -q '^mounted' "$out/rig.log" || { cat "$out/rig.log"; exit 1; }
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
