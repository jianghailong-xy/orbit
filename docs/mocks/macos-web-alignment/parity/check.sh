#!/usr/bin/env bash
# The web-vs-Mac parity check in one command: seed one real apiserver, shoot every board page on the web and on the
# Mac at 1100x720 and 1600x1000 (../harness/run.sh), then compare each shot with the accepted baseline and write the
# report (compare.mjs). On a macOS host with Xcode, Homebrew PostgreSQL and XcodeGen, and sudo for the clock; the
# usual way is the workflow .github/workflows/macos-web-parity.yml on a GitHub macos-15 runner.
#
#   bash docs/mocks/macos-web-alignment/parity/check.sh          # from the repository root
#
# SHOTS (default parity/out/shots) gets the pictures, their web layout boxes and the logs; REPORT (default
# parity/out/report) gets report.md, report.json, diff/ and pairs/. PAGES limits it to some page keys.
# Exit 0: no new difference; 1: new differences; 2: the run was incomplete (a shot or the harness failed).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export SHOTS="${SHOTS:-$HERE/out/shots}"
REPORT="${REPORT:-$HERE/out/report}"
ALL=$(node --input-type=module -e "import { PAGES, SETTINGS_PAGES, FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES, STORAGE_PAGES, TASK_PANEL_PAGES } from '$HERE/../harness/pages.mjs'; console.log([...PAGES, ...SETTINGS_PAGES, ...FOLLOWING_CARD_PAGES, ...FOLLOWING_STATE_PAGES, ...STORAGE_PAGES, ...TASK_PANEL_PAGES].map((p) => p.key).join(','))")
export PAGES="${PAGES:-$ALL}"
export SEED_CLOCK="${SEED_CLOCK-$(node -e "console.log(require('$HERE/baseline.json').clock ?? '')")}"

bash "$HERE/../harness/run.sh"
SHOT=$?
[ "$SHOT" = 0 ] || echo "the harness exited $SHOT: the report says which shots are missing"

# The Mac pictures' text lines (Vision), this run's and the accepted ones: the Mac's layout boxes, and its times to mask.
if [ "$(uname)" = Darwin ] && command -v swift > /dev/null; then
  swift "$HERE/ocr.swift" "$SHOTS" "$SHOTS"/*-mac.png > "$SHOTS/ocr.log" 2>&1 || echo "OCR of this run's Mac pictures failed: see ocr.log"
  node "$HERE/compare.mjs" --list-accepted --shots "$SHOTS" | xargs swift "$HERE/ocr.swift" "$SHOTS/accepted-ocr" >> "$SHOTS/ocr.log" 2>&1 \
    || echo "OCR of the accepted Mac pictures failed: see ocr.log"
  tail -3 "$SHOTS/ocr.log"
fi

ONLY=()
[ "$PAGES" != "$ALL" ] && ONLY=(--pages "$PAGES")
node "$HERE/compare.mjs" --shots "$SHOTS" --out "$REPORT" ${ONLY[@]+"${ONLY[@]}"}
CMP=$?
[ "$CMP" = 0 ] && [ "$SHOT" != 0 ] && CMP=2
exit "$CMP"
