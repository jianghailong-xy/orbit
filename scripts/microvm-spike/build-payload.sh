#!/usr/bin/env bash
# Build what the measurements carry into both runners, the guest and the runc baseline Pod, as OUT/payload.tar:
#   orbit.git        a bare clone of the Orbit repository at COMMIT, depth 1: the builds' source and the 32 checkouts'
#   checkouts.test   runner-go's test binary at COMMIT plus spike_checkouts_test.go (32 checkouts by setupWorktree)
#   loopback         go-fuse's loopback example, from the module the Drive client uses (src/drive-mount), static
#   bench.sh         the workloads
#
#   scripts/microvm-spike/build-payload.sh COMMIT [OUT]       (default OUT=/mnt/tmp/microvm-spike/payload)
set -euo pipefail
COMMIT=${1:?usage: build-payload.sh COMMIT [OUT]}
OUT=${2:-/mnt/tmp/microvm-spike/payload}
HERE=$(cd "$(dirname "$0")" && pwd)
TOP=$(git -C "$HERE" rev-parse --show-toplevel)
REPO=$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)
COMMIT=$(git -C "$HERE" rev-parse --verify "$COMMIT^{commit}")
mkdir -p "$OUT/stage"

# Only COMMIT, as branch main (kept between runs: fetching ~2 GB again takes long on a busy host).
if [ "$(git -C "$OUT/stage/orbit.git" rev-parse HEAD 2>/dev/null)" != "$COMMIT" ]; then
  rm -rf "$OUT/stage/orbit.git"
  git init -q --bare "$OUT/stage/orbit.git"
  git -C "$OUT/stage/orbit.git" fetch -q --depth 1 "file://$REPO" "$COMMIT:refs/heads/main"
  git -C "$OUT/stage/orbit.git" symbolic-ref HEAD refs/heads/main
  git -C "$OUT/stage/orbit.git" gc -q --prune=now
fi
echo "orbit.git: $(git -C "$OUT/stage/orbit.git" rev-parse HEAD), $(du -sh "$OUT/stage/orbit.git" | cut -f1)"

src=$OUT/runner-go
mkdir -p "$src"
git -C "$TOP" archive "$COMMIT" src/runner-go | tar -x -C "$src" --strip-components=2
cp "$HERE/spike_checkouts_test.go" "$src/zz_spike_checkouts_test.go"
(cd "$src" && CGO_ENABLED=0 go test -c -o "$OUT/stage/checkouts.test" .)
(cd "$TOP/src/drive-mount" && CGO_ENABLED=0 go build -o "$OUT/stage/loopback" github.com/hanwen/go-fuse/v2/example/loopback)
rm -rf "$src"

cp "$HERE/bench.sh" "$OUT/stage/bench.sh"
tar -C "$OUT/stage" -cf "$OUT/payload.tar" orbit.git checkouts.test loopback bench.sh
ls -l "$OUT/payload.tar"
sha256sum "$OUT/payload.tar"
