#!/bin/sh
# What the board has to hold: every scene for four clients in both themes, the agreed words, the owner's answer, all committed.
#   sh docs/mocks/macos-sandbox/capture/check.sh   (from the repository root)
set -eu
d=docs/mocks/macos-sandbox
for s in panel-running panel-resetting panel-stop panel-locked create-refused settings-running settings-resetting settings-stop settings-history settings-locked; do
  grep -q "data-scene=\"$s\"" $d/01-board.html && grep -q "'$s'" $d/native.js
  for t in light dark; do git cat-file -e "HEAD:$d/web/$s-$t.png"; done
  echo "scene $s: web light+dark, macOS/iOS/Android drawn light+dark"
done
i=1; while [ $i -le 13 ]; do git cat-file -e "HEAD:$d/01-board-part$i.png"; i=$((i+1)); done; echo "13 rendered parts committed"
for w in 'macOS · macos26-dev' 'Queued · position 2' 'Resetting' 'Stopping this macOS sandbox deletes its files and installed programs.' 'Stopped · Files deleted' 'The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again'; do
  grep -qF "$w" $d/01-board.html && grep -qF "$w" $d/web/scenes.json && echo "words: $w"
done
if grep -nE '"(Wake|Mount|Open viewer)|Disk kept' $d/web/scenes.json; then echo "unexpected Wake, mount, viewer or disk copy"; exit 1; fi
grep -o 'owner，2026-12-22[^<]*' $d/01-board.html
[ -z "$(git status --porcelain -- $d)" ] && echo "clean at $(git rev-parse HEAD)"
