#!/bin/bash
# Sandbox side of create/change/rename/delete, with checksums. Phase "make": create s2r-* files on the mount.
# Phase "mutate": change, rename and delete them. Phase "check": checksums of everything under walk-crud.
set -u; D=${2:-/mnt/worktree}/walk-crud; cd "$(dirname "$D")" 2>/dev/null; mkdir -p "$D"; cd "$D"
case $1 in
make)
  head -c 1048576 /dev/urandom > s2r-create.bin; seq 1 1000 > s2r-change.txt
  echo "rename me" > s2r-rename-src.txt; echo "delete me" > s2r-delete.txt; mkdir -p s2r-dir; echo nested > s2r-dir/n.txt ;;
mutate)
  echo "changed in the sandbox $(date -u +%T)" >> s2r-change.txt; mv s2r-rename-src.txt s2r-renamed.txt
  rm s2r-delete.txt; mv s2r-dir s2r-dir-renamed ;;
check) ;;
esac
echo "== $1 $(date -u +%T.%N)"; find . -type f | sort | xargs -r sha256sum; find . | sort | tr '\n' ' '; echo
