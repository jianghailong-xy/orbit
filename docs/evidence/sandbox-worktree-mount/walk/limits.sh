#!/bin/bash
# The stated limits, timed once, on the mount and on the sandbox's volume (/work): a cold grep -r of one package
# (src/shared/src), 500 small files, a 100 MB sequential write. Run the cold grep before anything else reads the
# package through this mount. Not judged against a threshold (plan §6.11 WALK, §6.12).
set -u
M=${1:-/mnt/worktree}; V=/work/walk-limits-vol; TIMEFORMAT=%R
t() { local s e; s=$(date +%s.%N); "$@" >/dev/null 2>&1; e=$(date +%s.%N); awk "BEGIN{printf \"%.3f\", $e - $s}"; }
echo "package: $(find $M/src/shared/src -type f | wc -l) files, $(du -sb $M/src/shared/src | cut -f1) bytes"
echo "grep -r cold (mount):   $(t grep -r WALK_NO_SUCH_STRING $M/src/shared/src) s"
echo "grep -r again (mount):  $(t grep -r WALK_NO_SUCH_STRING $M/src/shared/src) s"
rm -rf $V; mkdir -p $V; cp -r $M/src/shared/src $V/pkg; sync
echo "grep -r (volume, after copy): $(t grep -r WALK_NO_SUCH_STRING $V/pkg) s"
small() { mkdir -p "$1"; for i in $(seq 1 500); do echo "file $i" > "$1/f$i"; done; }
echo "500 small files (mount):  $(t small $M/walk-limits/small) s"
echo "500 small files (volume): $(t small $V/small) s"
echo "100 MB write (mount):  $(t dd if=/dev/zero of=$M/walk-limits/big bs=1M count=100) s"
echo "100 MB write (volume): $(t dd if=/dev/zero of=$V/big bs=1M count=100) s"
ls -l $M/walk-limits/big $V/big | awk '{print $5, $9}'
echo "cleanup (mount, 501 entries): $(t rm -rf $M/walk-limits) s"; rm -rf $V
