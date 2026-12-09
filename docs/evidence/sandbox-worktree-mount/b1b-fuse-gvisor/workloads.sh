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
WORKLOADS="${WORKLOADS:-grep build buildnoidx files write}"

timed() { # level workload dir cap: one timed run as a v1 command
  local level=$1 w=$2 dir=$3 cap=$4 out rc
  out=$(cmd bash -c "s=\$(date +%s.%N); timeout -s KILL $cap bash /opt/b1b/w/$w.sh $dir; rc=\$?; e=\$(date +%s.%N); echo RC \$rc SECS \$(awk \"BEGIN{printf \\\"%.3f\\\", \$e - \$s}\")" 2>&1)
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

# The workload scripts (w/*.sh) go onto the rootfs at /opt/b1b/w.
for f in w/*.sh; do K exec -i sbx -- sh -c "mkdir -p /.orbit/vol/rootfs/opt/b1b/w && cat > /.orbit/vol/rootfs/opt/b1b/$f" < "$f"; done
for level in "$@"; do
  if [ "$level" = native ]; then
    cmd bash -c 'mkdir -p /root/native && cd /root/native && [ -d pkg ] || cp -a /root/src/pkg /root/native/pkg'
    for i in 1 2 3; do
      for w in $WORKLOADS; do clean_native; timed native $w /root/native 3600; done
    done
    continue
  fi
  fs_stop
  px sh -c "mkdir -p $B; [ -d $B/pkg ] || cp -a /.orbit/vol/rootfs/root/src/pkg $B/pkg"
  for w in $WORKLOADS; do
    base=$(median $w)
    cap=$(awk -v b="$base" 'BEGIN {c=int(25*b)+1; if (c<60) c=60; if (c>900) c=900; print c}')
    clean_backend
    # A fresh mount per workload, so no workload starts with what another left in the kernel's caches.
    fs_stop
    fs_start -latency "$level" >/dev/null
    timed "$level" $w /mnt/worktree "$cap"
  done
done
