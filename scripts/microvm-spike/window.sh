#!/usr/bin/env bash
# The timed window's phases, run from HPC, one background job each so each phase's output can be cited:
#
#   window.sh wake REPS           REPS wakes of each runner, alternating which goes first; both are left up
#   window.sh idle [SETTLE_S]     after SETTLE_S (default 600): both runners' memory, then their CPU over 300 s
#   window.sh build STEP REPS     spike.sh ab spike-clh STEP REPS, with both runners' memory sampled every 10 s and
#                                 each run's CPU time on the host (only on .3 itself, through on3.sh)
#   window.sh pair STEP REPS      the same, but each run in both runners at the same moment. On 2026-12-16 the host of
#                                 every Ceph OSD was swapping for another session's test suite, and one runner's runs
#                                 minutes apart differed threefold: a pair sees the same storage and the same neighbours.
#                                 Both start from a sleep: run 1 finds nothing cached in either runner, later ones do.
#                                 Each pair first waits up to CALM seconds (default 300) for a quiet moment on .3: a
#                                 storage storm that begins when one runner has finished slows only the other
#   window.sh after [WAIT_S]      memory every minute for WAIT_S (default 1800) after the builds; then the guest's
#                                 proactive reclaim, and memory 20 s and 5 min after it
#   window.sh idle8               eight idle VMs in one Pod: CPU over 300 s and memory, beside the idle runc runner
#
# Memory lines are mem-sample.sh's (MiB); the runc runner's include its rbd-nbd process (nbd_rss, nbd_pss).
# build, pair and after first bring the VM back if the KVM watcher (probes/kvm-yield.sh) has given its slot away, or if
# it was booted with other kernel arguments than GUEST_ARGS. The default makes the guest flush its disk, as the runc
# runner's kernel does (finding 14); GUEST_ARGS= takes the disk as the storage daemon presents it.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
S=$HERE/spike.sh P=$HERE/probes
export SPIKE_IMAGE=${SPIKE_IMAGE:-orbit-microvm-spike:8a647333c448}
# The guest gets 4.5 GiB, not the runc runner's 4 GiB: a 4 GiB guest (MemTotal 3929 MiB) OOM-killed the Go compiler
# building runner-go's root package (3.6 GB anon) on 2026-12-15, a build the 4 GiB runc Pod completes.
CLH=spike-clh QSD=r1 IMAGE=runner-1 MEM=4608M
# On .3 itself (on3.sh runs the window's phases there), commands run locally; anywhere else, over ssh.
if [ "$(hostname)" = gateway ] && ip -4 -o addr show wg1 2>/dev/null | grep -q ' 10\.66\.0\.3/'; then
  s3() { bash -c "$*"; }
else
  s3() { ssh -p 1522 -o BatchMode=yes -o ConnectTimeout=15 root@10.66.0.3 "$@"; }
fi
runc_image() { s3 'kubectl get pv "$(kubectl -n orbit-microvm-spike get pvc spike-runc-home -o jsonpath={.spec.volumeName})" \
  -o jsonpath={.spec.csi.volumeAttributes.imageName}'; }
mem() { # LABEL clh|runc [INTERVAL COUNT]
  case $2 in
  clh) s3 "bash -s -- $1 $CLH orbit-microvm-spike-qsd-$QSD ${3:-10} ${4:-1}" < "$P/mem-sample.sh" ;;
  runc) s3 "NBD_IMAGE=$RUNC_IMAGE bash -s -- $1 spike-runc '' ${3:-10} ${4:-1}" < "$P/mem-sample.sh" ;;
  esac
}
cpu() { # LABEL SECONDS clh|runc
  case $3 in
  clh) s3 "bash -s -- $1 $2 $CLH orbit-microvm-spike-qsd-$QSD" < "$P/cpu-sample.sh" ;;
  runc) s3 "NBD_IMAGE=$RUNC_IMAGE bash -s -- $1 $2 spike-runc" < "$P/cpu-sample.sh" ;;
  esac
}
running() { [ "$("$S" k get pod "$CLH" -o "jsonpath={.status.phase}" 2>/dev/null)" = Running ]; }
export GUEST_ARGS=${GUEST_ARGS-virtio_blk.ignore_wce=1}
booted_with() { "$S" k get pod "$CLH" -o json 2>/dev/null | jq -r '.spec.containers[] | select(.name == "vmm") | (.env[] | select(.name == "GUEST_ARGS") | .value) // ""'; }
# The guest's disk as the runc runner's nbd device is on .3, where Ceph-CSI and the kernel set it up. A production init
# would do this at every boot. DISK=asis leaves the guest kernel's defaults (finding 16).
tune_disk() {
  [ "${DISK:-tuned}" = tuned ] || return 0
  echo 'cd /sys/block/vda/queue && echo mq-deadline > scheduler && echo 0 > rotational && echo 4096 > read_ahead_kb \
    && echo 4096 > max_sectors_kb && echo 2000 > wbt_lat_usec' | "$S" guest "$CLH"
}
disks() {
  local s='d=/sys/dev/block/$(awk "\$5 == \"/home/orbit\" { x = \$3 } END { print x }" /proc/self/mountinfo)/queue
    for k in write_cache scheduler rotational read_ahead_kb max_sectors_kb wbt_lat_usec nr_requests; do printf "%s=%s " $k "$(cat $d/$k 2>/dev/null || echo -)"; done; echo'
  echo "VM disk: $(echo "$s" | "$S" guest "$CLH")"; echo "runc disk: $(echo "$s" | "$S" runc)"
}
same_cpus() { # what both runners have to work with; a VM short of a CPU is not timed (finding 15)
  local cpus
  cpus=$(echo nproc | "$S" guest "$CLH")
  echo 'echo "VM: $(nproc) CPUs, $(awk "/^MemTotal/ { print int(\$2 / 1024) }" /proc/meminfo) MiB, Linux $(uname -r), huge pages $(cat /sys/kernel/mm/transparent_hugepage/enabled)"' | "$S" guest "$CLH"
  echo 'echo "runc: cpu.max $(cat /sys/fs/cgroup/cpu.max), memory.max $(($(cat /sys/fs/cgroup/memory.max) / 1048576)) MiB, Linux $(uname -r), huge pages $(cat /sys/kernel/mm/transparent_hugepage/enabled)"' | "$S" runc
  [ "$cpus" = 2 ] || { echo "the VM has $cpus CPU(s), not 2" >&2; exit 1; }
}
up() { # the VM's Pod running, waiting up to an hour for its KVM slot (spike.sh refuses for 10 minutes after a yield)
  for _ in $(seq 1 60); do
    if running && [ "$(booted_with)" = "$GUEST_ARGS" ]; then return; fi
    echo "no VM with the arguments '$GUEST_ARGS' at $(date -u +%T): waking it"
    "$P/wake.sh" clh "$CLH" "$QSD" "$IMAGE" pmem "$MEM" again 2>&1 | grep -aE '^WAKE|owed|hold|yielded' || true
    if running; then sleep 60; return; fi
    sleep 60
  done
  echo "no VM after an hour" >&2; exit 1
}
"$S" check-host
RUNC_IMAGE=$(runc_image)
echo "runc volume: $RUNC_IMAGE; clh volume: kubernetes/microvm-spike/$IMAGE (daemon $QSD)"

phase=${1:?wake|idle|build|pair|after|idle8}; shift
case $phase in
build|pair) # both from a sleep: a guest that has just booted has no file metadata cached, a Pod that has been up has it all
  "$S" down "$CLH"; "$P/wake.sh" runc fresh | grep -a '^WAKE'; up; tune_disk; same_cpus; disks ;;
after) up; tune_disk; same_cpus; disks ;;
esac
case $phase in
wake)
  reps=${1:?REPS}
  for rep in $(seq 1 "$reps"); do
    if [ $((rep % 2)) = 1 ]; then order="runc clh"; else order="clh runc"; fi
    for env in $order; do
      if [ "$env" = runc ]; then "$P/wake.sh" runc "$rep"; else "$P/wake.sh" clh "$CLH" "$QSD" "$IMAGE" pmem "$MEM" "$rep"; fi \
        | grep -a '^WAKE'
    done
  done ;;
idle)
  settle=${1:-600}
  echo "settling ${settle} s from $(date -u +%T)"; sleep "$settle"
  mem idle clh; mem idle runc
  cpu idle-cpu 300 clh & cpu idle-cpu 300 runc & wait ;;
build|pair)
  step=${1:?STEP} reps=${2:?REPS}
  [ "$(hostname)" = gateway ] || { echo "the $phase phase reads .3's counters itself: run it through on3.sh" >&2; exit 2; }
  both() { "$S" bench "$CLH" "$1" "$2" & "$S" bench runc "$1" "$2" & wait; }
  calm() { # .3's load under 20 and some task waiting for storage less than 40% of the last 10 s
    local s=0 l io
    while :; do
      read -r l _ < /proc/loadavg; io=$(awk '/^some/ { sub("avg10=", "", $2); print $2 }' /proc/pressure/io)
      if awk -v l="$l" -v io="$io" 'BEGIN { exit !(l < 20 && io < 40) }'; then echo "pair $1: calm after $s s (load $l, I/O pressure $io%)"; return; fi
      [ "$s" -lt "${CALM:-300}" ] || { echo "pair $1: not calm after $s s (load $l, I/O pressure $io%)"; return; }
      sleep 5; s=$((s + 5))
    done
  }
  pairs() { # what a step empties first is emptied in both beforehand, so that the timed parts start together
    for rep in $(seq 1 "$reps"); do
      running || { echo "the VM is gone before pair $rep"; return 1; }
      case $step in npmci) both npmclean "p$rep" ;; gocompile) both goclean "p$rep" ;; checkouts) both checkoutsws "p$rep" ;; esac
      calm "$rep"
      both "$step" "p$rep"
    done
  }
  # The committed bench.sh into both runners first; it prints the sha256 there and here.
  "$S" update "$CLH" "$HERE/bench.sh" && "$S" update runc "$HERE/bench.sh"
  # A step's start and end come from the runner's clock, the CPU samples from the host's: how far apart they are.
  a=$(date +%s.%N) g=$(echo 'date +%s.%N' | "$S" guest "$CLH") b=$(date +%s.%N)
  awk -v a="$a" -v g="$g" -v b="$b" 'BEGIN { printf "guest clock - host clock = %+.2f s (+/- %.2f)\n", g - (a + b) / 2, (b - a) / 2 }'
  tmp=$(mktemp -d)
  samples=$tmp/mem
  (while :; do mem "build-$step" clh; mem "build-$step" runc; sleep 10; done >>"$samples" 2>&1) &
  sampler=$!
  bash "$P/cpu-log.sh" "$CLH" "orbit-microvm-spike-qsd-$QSD" spike-runc "$RUNC_IMAGE" >"$tmp/cpu" &
  logger=$!
  trap 'kill $sampler $logger 2>/dev/null || true' EXIT
  if [ "$phase" = build ]; then "$S" ab "$CLH" "$step" "$reps"; else pairs; fi | tee "$tmp/ab" || echo "$phase exited $?"
  sleep 2
  kill "$sampler" "$logger" 2>/dev/null || true
  wait "$sampler" "$logger" 2>/dev/null || true
  python3 "$P/cpu-per-run.py" "$tmp/cpu" "$tmp/ab"
  # Per sample, the runner's host memory: the Pod's cgroup plus its storage process (the daemon's unit for Cloud
  # Hypervisor, rbd-nbd's RSS for runc). Then the highest of that and of every other figure.
  echo "memory while building ($(grep -ac ' pod=' "$samples") samples), the highest of each figure:"
  awk '/ pod=/ { env = ($0 ~ /qsd_units=/) ? "clh" : "runc"; delete v
         for (i = 3; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2]
           if (kv[2] + 0 > max[env, kv[1]] + 0) max[env, kv[1]] = kv[2]; seen[env, kv[1]] = 1 }
         t = v["pod"] + (env == "clh" ? v["qsd"] : v["nbd_rss"]); if (t > max[env, "host_total"] + 0) max[env, "host_total"] = t
         seen[env, "host_total"] = 1 }
       END { for (k in seen) { split(k, p, SUBSEP); printf "  %s %s=%s\n", p[1], p[2], max[k] + 0 } }' "$samples" | sort
  rm -rf "$tmp" ;;
after)
  wait_s=${1:-1800}
  for i in $(seq 1 $((wait_s / 60))); do
    mem "after+${i}m" clh; mem "after+${i}m" runc
    sleep 60
  done
  echo "### proactive reclaim in the guest"
  "$S" guest "$CLH" < "$P/guest-reclaim.sh"
  sleep 20
  mem after-reclaim+20s clh; mem after-reclaim+20s runc
  sleep 280
  mem after-reclaim+5m clh; mem after-reclaim+5m runc ;;
idle8)
  "$S" down "$CLH"
  for i in $(seq 1 8); do "$S" qsd "i$i" "idle-$i" | sed -n 1p; done   # not head: a closed pipe would end the phase
  "$S" idle-up 8 pmem "$MEM" "orbit.format=1 $GUEST_ARGS"
  timeout 600 bash -c "until [ \"\$($S k logs spike-idle -c vmm 2>/dev/null | grep -ac 'online -> ')\" -ge 8 ]; do sleep 5; done"
  echo "eight runners online at $(date -u +%T); settling 300 s"; sleep 300
  units=$(for i in $(seq 1 8); do printf 'orbit-microvm-spike-qsd-i%s ' "$i"; done)
  s3 "bash -s -- idle8-cpu 300 spike-idle $units" < "$P/cpu-sample.sh" & cpu idle-cpu 300 runc & wait
  s3 "bash -s -- idle8 spike-idle $(echo $units | tr ' ' ,) 10 1" < "$P/mem-sample.sh"
  mem idle runc
  "$S" down spike-idle
  for i in $(seq 1 8); do "$S" qsd-stop "i$i" >/dev/null; done
  echo "eight idle VMs down, daemons stopped" ;;
*) echo "unknown phase $phase" >&2; exit 2 ;;
esac
