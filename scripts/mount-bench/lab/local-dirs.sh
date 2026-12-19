#!/usr/bin/env bash
# The local-directory check in the lab (lab.sh): a worktree mounted with a top-level and a nested `local` directory,
# as a session mounts one for `npm ci`. Each step is its own command in the sandbox, as a session's commands are:
#
#   1. both directories are binds on the sandbox's disk, not the FUSE mount;
#   2. both are filled as `npm ci` fills node_modules: thousands of files, directories and symlinks;
#   3. for STRESS seconds (default 120), processes walking through both are killed mid-walk, as a test runner's
#      exiting processes are. gVisor unmounts a bind whose FUSE name fails revalidation, and a LOOKUP abandoned by a
#      killed thread fails it: that is how a top-level node_modules left the sandbox's disk in the middle of a run;
#   4. both are still binds on the sandbox's disk, hold exactly what step 2 wrote and take new entries;
#   5. on the host: the served worktree holds nothing it did not hold before the mount.
#
#   LAB=/mnt/tmp/... local-dirs.sh RIG [STRESS]   with the lab up (lab.sh up) and RIG built by lab.sh rig
#
# The daemon under test is the one lab.sh init put in the container. Exits 0 only if every check holds.
set -euo pipefail
: "${LAB:?LAB must name the lab directory}"
here=$(cd "$(dirname "$0")" && pwd)
rig=$1 stress=${2:-120}
out=$LAB/results/local-dirs
dirs="node_modules src/web/node_modules"
# The sandbox keeps local directories per worktree path, and they outlive a mount: a new path starts them empty.
mkdir -p "$LAB" && wt=$(mktemp -d "$LAB/locals-wt.XXXXXX")
rm -rf "$out" && mkdir -p "$wt/src/web" "$out"
git -C "$wt" init -q && echo '{}' >"$wt/package.json" && echo '{}' >"$wt/src/web/package.json"
(cd "$wt" && find . -path ./.git -prune -o -print | sort) >"$out/host-before.txt"

"$rig" -root "$wt" -runsc "$LAB/g/runsc" -runsc-root "$LAB/runsc-root" -container "${LAB_ID:-fp1sbx}" \
  -exclude '' -local "${dirs// /,}" >"$out/rig.log" 2>&1 &
rigpid=$!
trap 'kill -TERM $rigpid 2>/dev/null || true; wait $rigpid 2>/dev/null || true' EXIT
for _ in $(seq 120); do grep -q '^mounted' "$out/rig.log" && break; sleep 0.5; done
grep -q '^mounted' "$out/rig.log" || { cat "$out/rig.log"; exit 1; }

run() { "$here/lab.sh" run sh -c "$1" sh $dirs; }
# Every directory named must be a mount of its own whose type is not FUSE, i.e. the sandbox's disk.
binds='for d; do t=$(awk -v p="/mnt/worktree/$d" '"'"'$5 == p { for (i = 7; i <= NF; i++) if ($i == "-") print $(i + 1) }'"'"' /proc/self/mountinfo); [ -n "$t" ] && [ "$t" != fuse ] || { echo "FAIL: $d is not on the sandbox disk (mount type \"$t\")"; exit 1; }; echo "$d: bind of type $t"; done'
manifest='cd /mnt/worktree && for d; do find "$d" -printf "%y %p %l\n"; done | sort'

echo "== 1. binds"
run "$binds"
echo "== 2. fill"
run 'cd /mnt/worktree && for d; do i=0; while [ $i -lt 400 ]; do mkdir -p $d/pkg$i/lib && for j in 0 1 2 3 4 5 6 7; do echo "$d $i $j" >$d/pkg$i/lib/f$j.js; done && ln -s lib/f0.js $d/pkg$i/index.js; i=$((i + 1)); done; mkdir -p $d/@orbit && ln -s ../../src/web $d/@orbit/web; done' >/dev/null
run "$manifest" >"$out/written.txt"
echo "$(wc -l <"$out/written.txt") entries written"
echo "== 3. killed walks for ${stress}s"
run 'cd /mnt/worktree; end=$(($(date +%s) + '"$stress"')); for w in 1 2 3 4 5 6; do (while [ $(date +%s) -lt $end ]; do timeout -s KILL 0.0$(shuf -i 1-9 -n 1) sh -c "for i in 1 2 3 4 5 6 7 8 9; do for d in $*; do stat \$d/pkg\$i/lib/f1.js \$d/pkg\$i/index.js >/dev/null 2>&1; done; done" sh "$@" 2>/dev/null; done) 2>/dev/null & done; wait' >/dev/null 2>&1 || true
echo "== 4. later command"
rc=0
run "$binds" || rc=1
run "$manifest" >"$out/after.txt"
if cmp -s "$out/written.txt" "$out/after.txt"; then echo "contents unchanged: $(wc -l <"$out/after.txt") entries"; else echo "FAIL: contents changed ($(wc -l <"$out/after.txt") of $(wc -l <"$out/written.txt") entries)"; rc=1; fi
run 'cd /mnt/worktree && for d; do mkdir "$d/@later" && ln -s ../pkg0 "$d/@later/pkg0" && [ -f "$d/@later/pkg0/index.js" ] || { echo "FAIL: cannot write into $d"; exit 1; }; done; echo "new entries written"' || rc=1
echo "== 5. host"
(cd "$wt" && find . -path ./.git -prune -o -print | sort) >"$out/host-after.txt"
if cmp -s "$out/host-before.txt" "$out/host-after.txt"; then echo "the served worktree is unchanged"; else echo "FAIL: the served worktree changed:"; diff "$out/host-before.txt" "$out/host-after.txt" | head -20; rc=1; fi
[ "$rc" = 0 ] && echo "PASS" || echo "FAIL"
exit "$rc"
