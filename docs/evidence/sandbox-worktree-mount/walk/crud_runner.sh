#!/bin/bash
# Runner side of create/change/rename/delete (run at the worktree's root on the runner). Same phases, r2s-* files.
set -u; mkdir -p walk-crud; cd walk-crud
case $1 in
make)
  head -c 1048576 /dev/urandom > r2s-create.bin; seq 1 1000 > r2s-change.txt
  echo "rename me" > r2s-rename-src.txt; echo "delete me" > r2s-delete.txt; mkdir -p r2s-dir; echo nested > r2s-dir/n.txt ;;
mutate)
  echo "changed on the runner $(date -u +%T)" >> r2s-change.txt; mv r2s-rename-src.txt r2s-renamed.txt
  rm r2s-delete.txt; mv r2s-dir r2s-dir-renamed ;;
check) ;;
esac
echo "== $1 $(date -u +%T.%N)"; find . -type f | sort | xargs -r sha256sum; find . | sort | tr '\n' ' '; echo
