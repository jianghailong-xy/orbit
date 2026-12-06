#!/usr/bin/env bash
# Spike B1b, lab only: why `go build` fails through the mount ("package crypto/internal/fips140 is not in std").
# Cold builds of the same package, each through a fresh mount at the injected latency $LAT (default 0):
#   A  as the workload: source and GOCACHE in the mount
#   B  the same with GODEBUG=goindex=0 (cmd/go's module index off; cmd/go reads that index with mmap)
#   C  source in the mount, GOCACHE on the volume outside it
set -uo pipefail
cd "$(dirname "$0")"
. ./env.sh
B=/.orbit/vol/b1b/backend
one() { # name, extra env, gocache
  echo "== $1 at ${LAT:-0s} ($(date -u +%TZ))"
  px sh -c "rm -rf $B/gocache $B/out; mkdir -p $B; [ -d $B/pkg ] || cp -a /.orbit/vol/rootfs/root/src/pkg $B/pkg"
  cmd bash -c "rm -rf /root/gocache-diag"
  fs_stop; fs_start -latency "${LAT:-0s}" >/dev/null
  cmd bash -c "cd /mnt/worktree/pkg && env $2 GOCACHE=$3 go build -o /mnt/worktree/out/init . 2>&1 | head -15; echo rc \${PIPESTATUS[0]}; ls -l /mnt/worktree/out/init 2>&1"
}
for v in ${@:-A B C}; do
  case $v in
    A) one A "" /mnt/worktree/gocache ;;
    B) one B "GODEBUG=goindex=0" /mnt/worktree/gocache ;;
    C) one C "" /root/gocache-diag ;;
  esac
done
fs_stop
