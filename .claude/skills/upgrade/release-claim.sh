#!/usr/bin/env bash
# One claim per release commit on a build host, so a second session asked to deploy the same commit finds the first
# before it creates the worktree or starts a unit, and learns whose deploy it is.
#
#   release-claim.sh claim <commit> <session>   exit 0: yours (or yours again). exit 3: another session holds it.
#   release-claim.sh phase <commit> <phase>     name the step the deploy is in (build, plan, deploy)
#   release-claim.sh release <commit>           drop the claim when the deploy ends or stops
#   release-claim.sh show <commit>              print the holder, exit 0 if there is a live claim, 1 if none
#
# The claim is the directory $TMPDIR/orbit-release-claims/<first 9 of the commit>, made with mkdir (atomic, and there
# is no flock on a Mac). It is live while orbit-build-<c9> or orbit-deploy-<c9> runs, or for ORBIT_CLAIM_TTL seconds
# (default 3600) after its last phase change; after that its holder is taken to be gone and the next claim takes it
# over. It sits beside, not instead of, /tmp/orbit-upgrade.lock: a different commit is still refused by that lock.
set -euo pipefail

CMD="${1:-}"; COMMIT="${2:-}"; ARG="${3:-}"
[ -n "$CMD" ] && [ -n "$COMMIT" ] || { echo "usage: release-claim.sh claim|phase|release|show <commit> [session|phase]" >&2; exit 2; }
C9="${COMMIT:0:9}"
DIR="${TMPDIR:-/tmp}/orbit-release-claims/$C9"
TTL="${ORBIT_CLAIM_TTL:-3600}"
mkdir -p "$(dirname "$DIR")"

field() { sed -n "s/^$1=//p" "$DIR/owner" 2>/dev/null | head -1; }
write_owner() { # session run phase
  printf 'session=%s\nrun=%s\ncommit=%s\nphase=%s\nsince=%s\nupdated=%s\n' \
    "$1" "$2" "$COMMIT" "$3" "$(field since || true)" "$(date +%s)" >"$DIR/owner.new"
  mv "$DIR/owner.new" "$DIR/owner"
}
live() {
  [ -f "$DIR/owner" ] || return 1
  if command -v systemctl >/dev/null 2>&1 && { systemctl is-active -q "orbit-build-$C9" || systemctl is-active -q "orbit-deploy-$C9"; } 2>/dev/null; then
    return 0
  fi
  [ $(( $(date +%s) - $(field updated) )) -lt "$TTL" ]
}
describe() {
  echo "session $(field session) (run $(field run)) is already deploying $(field commit): phase $(field phase), since $(date -u -d "@$(field since)" +%FT%TZ 2>/dev/null || field since)."
}

case "$CMD" in
  claim)
    [ -n "$ARG" ] || { echo "error: claim needs your session id" >&2; exit 2; }
    RUN="${ORBIT_SESSION_ID:-unknown}"
    if mkdir "$DIR" 2>/dev/null; then
      write_owner "$ARG" "$RUN" claimed
      sed -i "s/^since=\$/since=$(date +%s)/" "$DIR/owner"
    elif live && [ "$(field session)" != "$ARG" ]; then
      echo "error: $(describe)" >&2
      echo "       Nothing was changed: no worktree, no unit. Wait for that deploy and report its result, do not start a second one." >&2
      exit 3
    else
      [ -f "$DIR/owner" ] || mkdir -p "$DIR"
      # Stale, or the same session again (a resumed run): take it over.
      write_owner "$ARG" "$RUN" claimed
      sed -i "s/^since=\$/since=$(date +%s)/" "$DIR/owner"
    fi
    echo "claimed $COMMIT for session $ARG (run $RUN)"
    ;;
  phase)
    [ -f "$DIR/owner" ] || { echo "error: no claim on $COMMIT" >&2; exit 1; }
    write_owner "$(field session)" "$(field run)" "$ARG"
    ;;
  release) rm -rf "$DIR" ;;
  show)
    live || { echo "no deploy of $COMMIT is in flight"; exit 1; }
    describe
    ;;
  *) echo "error: unknown command $CMD" >&2; exit 2 ;;
esac
