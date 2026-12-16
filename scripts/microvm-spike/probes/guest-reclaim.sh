#!/bin/bash
# Gate 1's proactive reclaim, in the guest as root (spike.sh guest NAME < this): what the design's guest agent would do
# when the runner is idle. memory.reclaim on the root cgroup asks the kernel to reclaim up to the amount given, page
# cache first (the guest has no swap, so anonymous memory stays); the freed pages then go back to the host through the
# balloon's free page reporting (2 MiB blocks), which the host's mem-sample sees a few seconds later.
#   AMOUNT (default 8G): how much to ask for; more than the guest's memory, so it takes all it can and returns EAGAIN
AMOUNT=${AMOUNT:-8G}
snap() { free -m | awk -v l="$1" '$1 == "Mem:" { printf "%s: used %d MiB, buff/cache %d MiB, free %d MiB\n", l, $3, $6, $4 }'; }
snap before
start=$(date +%s.%N)
if echo "$AMOUNT" > /sys/fs/cgroup/memory.reclaim 2>/dev/null; then r="all $AMOUNT reclaimed"; else r="less than $AMOUNT reclaimable (EAGAIN)"; fi
echo "memory.reclaim $AMOUNT: $r in $(awk -v a="$start" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }') s"
snap after
grep -E '^(AnonPages|Cached|Shmem|Unevictable|Mlocked):' /proc/meminfo | tr -s ' ' | tr '\n' ' '; echo
