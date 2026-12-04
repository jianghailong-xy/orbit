#!/usr/bin/env bash
# Spike B1b, lab only: the four workloads, timed as v1 commands (through the supervisor, chrooted) on the sandbox's
# own volume (/root/native) and through the prototype mount (/mnt/worktree) at an injected latency per request.
#   bash workloads.sh native            three runs of each on the volume; their median is the baseline
#   bash workloads.sh 10ms [50ms ...]   one run of each through b1bfs -latency LEVEL
# Each run appends "level<TAB>workload<TAB>seconds<TAB>status<TAB>note" to results.tsv. A run through the mount is
# killed at its cap, 25x the baseline (past the 20x threshold either way), at least 60 s and at most 900 s; its
# status is then CAPPED and the note says how far it got.
set -uo pipefail
cd "$(dirname "$0")"
. ./env.sh
M=/.orbit/vol/rootfs/mnt/worktree
B=/.orbit/vol/b1b/backend
V=/.orbit/vol/b1b
R=results.tsv
WORKLOADS="grep build files write"

work() { # the workload's script, run in directory $1
  case "$2" in
    grep)  echo "cd $1 && grep -r 'func ' pkg/vendor/golang.org/x/sys/unix | wc -l" ;;
    build) echo "cd $1/pkg && GOCACHE=$1/gocache go build -o $1/out/init . && ls -la $1/out/init | awk '{print \$5}'" ;;
    files) echo "mkdir -p $1/many && cd $1/many && for i in \$(seq 5000); do echo \$i > f\$i; done; ls | wc -l" ;;
    write) echo "dd if=/dev/zero of=$1/big bs=1M count=500 conv=fsync 2>&1 | tail -1" ;;
  esac
}

timed() { # level workload dir cap: one timed run as a v1 command
  local level=$1 w=$2 dir=$3 cap=$4 out rc
  out=$(cmd bash -c "s=\$(date +%s.%N); timeout -s KILL $cap bash -c \"$(work "$dir" "$w" | sed 's/"/\\"/g')\"; rc=\$?; e=\$(date +%s.%N); echo \"RC \$rc SECS \$(echo \"\$e - \$s\" | bc)\"" 2>&1)
  rc=$(echo "$out" | sed -n 's/.*RC \([0-9]*\) SECS.*/\1/p'); secs=$(echo "$out" | sed -n 's/.*SECS \([0-9.]*\).*/\1/p')
  local note; note=$(echo "$out" | grep -v '^RC ' | tr '\n' ' ' | cut -c1-120)
  local status=OK
  if [ "$rc" = 137 ]; then status=CAPPED; elif [ "$rc" != 0 ]; then status="FAILED rc=$rc"; fi
  if [ "$status" = CAPPED ] && [ "$dir" = /mnt/worktree ]; then
    case $w in
      files) note="$(px sh -c "ls $B/many 2>/dev/null | wc -l") of 5000 files created by the cap" ;;
      write) note="$(px sh -c "stat -c %s $B/big 2>/dev/null || echo 0") bytes written by the cap" ;;
    esac
  fi
  printf '%s\t%s\t%s\t%s\t%s\n' "$level" "$w" "${secs:-?}" "$status" "$note" | tee -a $R
}

median() { awk -F'\t' -v w="$1" '$1=="native" && $2==w && $4=="OK" {print $3}' $R | sort -n | awk '{a[NR]=$1} END {if (NR) print a[int((NR+1)/2)]}'; }

clean_native() { cmd bash -c 'cd /root/native && rm -rf many big gocache out'; }
clean_backend() { px sh -c "cd $B && rm -rf many big gocache out"; }

for level in "$@"; do
  if [ "$level" = native ]; then
    cmd bash -c 'mkdir -p /root/native && cd /root/native && [ -d pkg ] || cp -a /root/src/pkg /root/native/pkg'
    for i in 1 2 3; do
      for w in $WORKLOADS; do clean_native; timed native $w /root/native 3600; done
    done
    continue
  fi
  px sh -c "p=\$(pidof b1bfs); [ -n \"\$p\" ] && kill \$p; sleep 1; umount -l $M 2>/dev/null; mkdir -p $B; [ -d $B/pkg ] || cp -a /.orbit/vol/rootfs/root/src/pkg $B/pkg"
  px /.orbit/vol/b1b/bin/b1bfs -daemon -log $V/fs-$level.log -backend $B -mount $M -latency "$level"
  for w in $WORKLOADS; do
    base=$(median $w)
    cap=$(awk -v b="$base" 'BEGIN {c=int(25*b)+1; if (c<60) c=60; if (c>900) c=900; print c}')
    clean_backend
    # A fresh mount per workload, so no workload starts with what another left in the kernel's caches.
    px sh -c "kill \$(pidof b1bfs); sleep 1; umount -l $M 2>/dev/null; true"
    px /.orbit/vol/b1b/bin/b1bfs -daemon -log $V/fs-$level.log -backend $B -mount $M -latency "$level" >/dev/null
    timed "$level" $w /mnt/worktree "$cap"
  done
done
