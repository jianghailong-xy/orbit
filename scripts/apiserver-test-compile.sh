#!/usr/bin/env bash
# Compile the apiserver's test tree, one compile at a time on this host.
#
#   cd src/apiserver && ../../scripts/apiserver-test-compile.sh <tsc> -p tsconfig.test.json [tsc flags...]
#
# The whole tree's compile peaks at about 9.5 GB, or 6.5 GB with --singleThreaded (December 2026,
# TypeScript 7.0.2). A landing runs several suites in parallel and each starts with this compile, so
# on a shared 15 GB host the kernel killed one of them. `npm test` in src/apiserver and
# scripts/run-pg-spec.sh both compile through this script; the tests that follow are not serialized.
# --singleThreaded comes first, so a caller's own flags still win.
#
# The lock is one file for the whole host, not one per worktree, and not under $TMPDIR, which can
# differ between sessions. This script holds it and the compiler does not: node closes inherited
# descriptors when TypeScript 7's launcher replaces itself with the native compiler, so exec'ing tsc
# would drop the lock as the compile starts. However this script dies, the kernel frees the lock, and
# setpriv has the compiler killed with it, so no compile runs on without the lock.
# The file keeps the name run-pg-spec.sh's own earlier lock had, so older checkouts still take turns.
# Without flock (macOS) it compiles unserialized. The first try is -n, not -w 0: macOS's Homebrew flock refuses a
# zero timeout (exit 64).
#
# While it waits it prints a line a minute: the landing gate kills a step that is silent for 30
# minutes. It gives up after 60 minutes: compiles take minutes, so a full hour of other people's
# compiles means a wedged holder rather than a queue, and a landing step may run for 3 hours, so the
# failure is reported here by name instead of as that step's timeout.
#
# test/apiserver-test-compile.test.mjs (npm run test:local-ci) drives this with a stub compiler;
# the TEST_COMPILE_* variables are for it.
set -uo pipefail

[ "$#" -ge 1 ] || { echo "usage: $(basename "$0") <tsc> [tsc flags...]" >&2; exit 2; }
tsc=$1; shift

if command -v flock >/dev/null 2>&1; then
  lock=${TEST_COMPILE_LOCK:-/tmp/orbit-run-pg-spec-tsc.lock}
  every=${TEST_COMPILE_PROGRESS_SECONDS:-60}
  limit=${TEST_COMPILE_WAIT_SECONDS:-3600}
  # Opened for reading, which is all flock needs, so another user's lock file serves too.
  [ -e "$lock" ] || : >>"$lock"
  exec 9<"$lock" || { echo "apiserver-test-compile: cannot open the lock $lock" >&2; exit 2; }
  started=$SECONDS
  wait=(-n)
  until flock -E 75 "${wait[@]}" 9; rc=$?; [ "$rc" = 0 ]; do
    [ "$rc" = 75 ] || { echo "apiserver-test-compile: flock failed on $lock (exit $rc)" >&2; exit 2; }
    waited=$((SECONDS - started))
    if [ "$waited" -ge "$limit" ]; then
      echo "apiserver-test-compile: gave up after ${waited}s: another apiserver test compile still holds $lock (see: fuser -v $lock)" >&2
      exit 2
    fi
    echo "==> waiting for another apiserver test compile on this host (${waited}s of at most ${limit}s)"
    step=$((limit - waited)); [ "$step" -le "$every" ] || step=$every
    wait=(-w "$step")
  done
  with_parent=(); command -v setpriv >/dev/null 2>&1 && with_parent=(setpriv --pdeathsig KILL)
  ${with_parent[@]+"${with_parent[@]}"} "$tsc" --singleThreaded "$@" 9<&-
  exit
fi
exec "$tsc" --singleThreaded "$@"
