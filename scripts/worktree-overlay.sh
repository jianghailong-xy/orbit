#!/usr/bin/env bash
# The node_modules a git worktree does not have, laid out so that `@orbit/shared` and
# `@prisma/client` are THIS tree's and not the main checkout's. Run it once in a bare checkout and
# then build or test normally:
#
#   bash scripts/worktree-overlay.sh
#   cd src/apiserver && rm -rf build && npm test
#   cd src/web && npx vitest run
#
# It needs no container. Compatible installs need no network; otherwise npm ci uses its cache or
# registry to install this tree's lockfile once per machine, in the shared cache described below. It
# is idempotent (a second run re-links what moved, skips the ~75MB copy and the generate, and costs
# a `tsc -p src/shared`). Apart from that cache and npm's normal download cache/logs, everything it
# writes is under this tree's `node_modules/` or `dist/` and therefore gitignored. Leave what it lays down in place: an EXECUTABLE acceptance command runs
# in this same worktree after the session's turn, and deleting the overlay is how that goes red.
#
# THE RED IT EXISTS TO PREVENT
# ============================
# A worktree borrows the main checkout's node_modules, so `@orbit/shared` resolves over there.
# Its package.json points `exports.types` at the source and `exports.default` at `dist/index.js`
# (1a97b39e, deliberate — see src/apiserver/src/common/shared-package-resolution.spec.ts), so the
# compiler reads the source and is happy while the child process reads the MAIN checkout's `dist/`
# — a gitignored artifact nobody rebuilds, five days behind its own source on 2026-09-16 with the
# `codexRateLimitReset`, `planUsage`, `watch` and `realtime` modules missing outright. That does
# not surface as an assertion failure. It blows up on require:
#
#   build/runners/codex-reset-metrics.js:29
#     dispatchReason: [...Object.keys(NONE_REASONS), ...shared_1.CODEX_RATE_LIMIT_RESET_ENUMS.failureCode],
#   TypeError: Cannot read properties of undefined (reading 'failureCode')
#
# one whole-file `not ok` per spec that imports it, dozens in a row, with a green
# `tsc -p tsconfig.test.json` in front of them — which is exactly what makes it read as a code red.
# The one-line question that tells them apart:
#
#   (cd src/apiserver && node -e "console.log(require.resolve('@orbit/shared'))")
#
# An answer under /root/orbit is this; an answer inside your own tree is not. The last thing this
# script does is ask it and refuse when the answer is not in this tree.
#
# WHY NOT JUST REBUILD THE MAIN CHECKOUT'S dist
# =============================================
# `cd /root/orbit/src/shared && npm run build` fixes it for about as long as it takes the next
# session to need something else. Roughly 150 worktrees on this host read that one directory, each
# on a different commit; a build there publishes one branch's shared to all of them, and two
# sessions building it at once hand each other half-written `.js` files. The same argument covers
# `@prisma/client`: `prisma generate` in the main checkout rewrites the client every concurrent
# session is compiling against. So this script gives the tree its own of both and leaves
# /root/orbit alone — reading it is free, writing it is not ours to do.
#
# WHAT IT LAYS DOWN, AND WHY EACH PIECE IS THERE
# ==============================================
#   * node_modules, borrowed only when the actual installation satisfies this tree's lockfile.
#   * node_modules, borrowed only when the actual installation satisfies this tree's lockfile.
#     The main checkout's is asked first, then the cached installation of this exact lockfile;
#     otherwise an isolated npm ci replaces the borrowed links before anything writes dependencies.
#     Borrowed one entry at a time, never as one link to a directory: see the next section.
#   * `src/node_modules/@orbit/shared` -> this tree's src/shared, with this tree's dist built. That
#     link sits closer to `src/apiserver/build/**` than the borrowed root does, so it is the one
#     node finds, and the dist beside it is the one the child process reads. This is the pair that
#     answers the red above; neither half works alone.
#   * `src/apiserver/node_modules` as a real directory, one symlink per package, because two
#     entries under it have to be ours. `@prisma/client` is COPIED and `.prisma` generated from
#     this branch's schema: node resolves a linked package by its realpath and would read the main
#     checkout's client straight back, which on a branch that adds a model compiles into
#     `Property 'x' does not exist on type 'PrismaService'` — the same class of harness red as the
#     shared dist, so it gets the same answer.
#   * `src/web/node_modules` likewise a real directory, for `@orbit/shared` and for the two vite
#     caches. Borrowed whole it is the same red wearing a different face: the main checkout's copy
#     has no `@orbit/shared` at all, so vitest falls back through it to the root's, and the stale
#     dist arrives during COLLECTION — `TypeError: Cannot read properties of undefined (reading
#     'maxTargetsPerWatch')` out of `WATCH_LIMITS`, one whole-file `(0 test)` rather than a failing
#     assertion. Two entries have to be ours and the rest are linked: `@orbit/shared` -> this tree's
#     src/shared, and `.vite`/`.vite-temp`, which vite puts under the web package's node_modules and
#     which ~150 worktrees would otherwise share one of. `@types/react-dom` is why the link loop
#     copies EVERY entry rather than the ones that look interesting: it is installed only here, the
#     root's `@types` does not carry it, and `tsc -b` goes red without it.
#
# THE SHARED INSTALLATIONS
# ========================
# When the main checkout lags this tree's lockfile, the packages come from
#
#   ${ORBIT_NPM_OVERLAY_CACHE:-${ORBIT_HOME:-$HOME/.orbit}/caches/npm-overlays}/<lock-hash>
#
# so that N worktrees on one lockfile cost one ~2GB install and not N. Beside each <lock-hash>:
#
#   <lock-hash>.lock     held (by the kernel, so a killed run releases it) while an entry is checked,
#                        installed, or pruned; runs on one lockfile serialize here, others do not wait
#   <lock-hash>.staging  where npm ci runs; renamed to <lock-hash> only once it satisfies the lockfile,
#                        so a partial install is never at the path a worktree links to
#   <lock-hash>.users/   one symlink per worktree that borrowed the entry; its mtime is the last use
#
# An entry is borrowed like the main checkout's node_modules: this script does not write into a
# published one, and a tool that caches under the root node_modules shares that cache, as it does there.
# Before a new install, entries nobody used for a day are removed, unless a worktree in .users still
# links to them. Deleting the whole directory by hand is safe only when no worktree links into it.
# Where the cache cannot be written (a file sandbox), npm ci installs privately in this tree.
#
# WHY NOTHING IS ONE LINK TO A MAIN-CHECKOUT DIRECTORY
# ====================================================
# This script used to lay down `node_modules -> /home/orbit/orbit/node_modules` (and the same for
# src/apiserver and src/shared). `npm ci` starts by removing every entry of `node_modules`, and
# through that link the entries it removed were the main checkout's. On 2026-12-17 at 09:16 UTC one
# landing check ran `cd src/web && npm ci` in an overlaid worktree (npm runs it at the workspace
# root), which emptied /home/orbit/orbit/node_modules. Every worktree and landing check on the
# machine lost its dependencies at once: a build died on `Cannot find type definition file for
# 'vite/client'`, and every later overlay fell back to a private npm ci that timed out on the
# saturated disk. A scope directory linked whole (`@types`) or `.bin` linked whole does the same
# one level down: npm renames and removes `@types/x` or writes `.bin/x` through it.
# So every directory npm can write in is this tree's own, a real directory holding one symlink per
# entry (`farm` below), with `@scope` and `.bin` laid out the same way one level down. `npm ci`,
# `npm install` and `rm -rf node_modules` then unlink only this tree's links; the main checkout's
# files are never in a directory they remove from. Symlinks rather than a hard-link copy
# (`cp -al`): a few thousand links instead of one link per file and one inode per directory, for
# ~150 worktrees, on a disk that is already the bottleneck; and a hard link still lets a tool that
# rewrites a file in place change the main checkout's copy. `.package-lock.json` is not linked,
# because npm rewrites it in place. scripts/worktree-overlay.test.mjs reproduces the wipe with a
# real `npm ci` against a throwaway main install and checks that it does not happen.
#
# WHAT IT DOES NOT DO
# ===================
# It does not compile the test tree (`rm -rf build && npm test` is the caller's, and it is what
# the acceptance command usually is), it does not start a PostgreSQL, and in the main checkout it
# skips the overlay entirely — there is nothing there to overlay. Callers that need `tsc` or
# `prisma` afterwards resolve their own: this script prints which tsc it used, so a run that picks
# up the wrong one says so rather than compiling a whole tree with it in silence.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API="$REPO/src/apiserver"

die() { echo "worktree-overlay: $*" >&2; exit 2; }

# --- the borrowed node_modules --------------------------------------------------------------------
# Refresh a symlink, create a missing one, never touch a real directory: in the main checkout every
# one of these already exists and the block is skipped. That guard is the block's, not a nicety —
# when MAIN falls back to REPO source and target are the same path, and on a tree that has no
# node_modules at all the target does not exist yet, so `ln -sfn` made `node_modules -> node_modules`.
# The run still stopped at the `no tsc` below, but a second one left anyone checking by hand reading
# `Too many levels of symbolic links` instead, which is a broken environment rather than a missing
# `npm install`, and three self-referential links in the caller's tree that this script had made.
link() { if [ -L "$2" ] || [ ! -e "$2" ]; then ln -sfn "$1" "$2"; fi; }
# farm SRC DST [SKIP...]: DST becomes this tree's own directory holding one link per entry of SRC,
# with each `@scope` and `.bin` a directory of links too (see the header). SKIP names the entries,
# a scoped one as `@scope/name`, that the caller lays down itself.
skipped() { local s; for s in "${@:2}"; do [ "$s" != "$1" ] || return 0; done; return 1; }
farm() {
  local src="$1" dst="$2" e f rel; shift 2
  [ ! -L "$dst" ] || rm -f "$dst"
  mkdir -p "$dst"
  for e in "$src"/* "$src"/.[!.]*; do
    [ -e "$e" ] || continue
    rel="${e##*/}"
    skipped "$rel" "$@" && continue
    case "$rel" in
      .package-lock.json) ;;
      @*|.bin)
        [ ! -L "$dst/$rel" ] || rm -f "$dst/$rel"
        mkdir -p "$dst/$rel"
        for f in "$e"/* "$e"/.[!.]*; do
          [ -e "$f" ] || continue
          skipped "$rel/${f##*/}" "$@" || link "$f" "$dst/$rel/${f##*/}"
        done ;;
      *) link "$e" "$dst/$rel" ;;
    esac
  done
}
# Whether DST is still what farm made: nothing in it but links, apart from the `@scope` and `.bin`
# directories. Anything else is an install of this tree's own (say a later `npm ci` here).
farmed() {
  [ -z "$(find "$1" -mindepth 1 -maxdepth 2 ! -type l \
    ! \( -type d \( -name '@*' -o -name .bin \) ! -path "$1/*/*" \) -print -quit)" ]
}
clear_dependencies() {
  # rm unlinks symlinks, including those nested in real workspace directories; it never traverses them.
  rm -rf "$REPO/node_modules" "$REPO/src/node_modules" \
    "$API/node_modules" "$REPO/src/shared/node_modules" "$REPO/src/web/node_modules"
}
MAIN="$(dirname "$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")"
DEPENDENCIES="$MAIN"
LOCK_HASH="$(git -C "$REPO" hash-object package-lock.json)"
OVERLAY_MARKER="$REPO/src/node_modules/.worktree-overlay-lock"
satisfied_by() { node "$REPO/scripts/worktree-dependencies.mjs" "$REPO" "$1"; }
# ci leaves manifests/lockfiles intact; ignoring lifecycle scripts also prevents workspace hooks from
# changing tracked sources. Prisma generation and shared compilation follow below.
install_in() {
  ( cd "$1" && npm ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund )
}

# Lock the file open on descriptor 9. macOS has no flock(1), but its perl takes the same kernel lock
# on the same open file, which this shell then keeps until it closes the descriptor or dies.
lock_fd9() { # wait | try
  if command -v flock >/dev/null 2>&1; then
    if [ "$1" = try ]; then flock -n 9; else flock 9; fi
  else
    perl -e 'use Fcntl ":flock"; open(my $f, ">&=", 9) or die "fd 9: $!\n";
             exit(flock($f, $ARGV[0] eq "try" ? LOCK_EX | LOCK_NB : LOCK_EX) ? 0 : 1)' "$1"
  fi
}

# What npm ci reads from a checkout, and nothing else: the root manifests, each linked workspace's
# package.json, and any tarball the lockfile names by path.
stage_manifests() { # destination
  node - "$REPO" "$1" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const [repo, stage] = process.argv.slice(2);
const files = ['package.json', 'package-lock.json'];
if (fs.existsSync(path.join(repo, '.npmrc'))) files.push('.npmrc');
const { packages } = JSON.parse(fs.readFileSync(path.join(repo, 'package-lock.json'), 'utf8'));
for (const { link, resolved } of Object.values(packages)) {
  if (link) files.push(path.join(resolved, 'package.json'));
  else if (resolved?.startsWith('file:')) files.push(resolved.slice('file:'.length));
}
for (const file of files) {
  fs.mkdirSync(path.dirname(path.join(stage, file)), { recursive: true });
  fs.copyFileSync(path.join(repo, file), path.join(stage, file));
}
JS
}

# Remove what a killed run left behind, and entries no worktree uses. Each is taken under its own
# lock, and one that is being installed or borrowed right now is skipped rather than waited for.
prune_shared_installs() {
  local lock entry user
  for lock in "$CACHE"/*.lock; do
    entry="${lock%.lock}"
    [ -e "$lock" ] && [ "$entry" != "$ENTRY" ] || continue
    (
      exec 9>"$lock" && lock_fd9 try || exit 0
      rm -rf "$entry.staging" "$entry.old"
      [ -d "$entry" ] || exit 0
      [ -z "$(find "$entry.users" -maxdepth 0 -mtime -1)" ] || exit 0
      for user in "$entry.users"/*; do
        [ "$(readlink "$user/node_modules" 2>/dev/null || true)" != "$entry/node_modules" ] || exit 0
        if [ -d "$user/node_modules" ]; then
          case "$(cat "$user/src/node_modules/.worktree-overlay-lock" 2>/dev/null || true)" in
            "$entry":*) exit 0 ;;
          esac
        fi
      done
      echo "==> removing unused shared installation $entry"
      mv "$entry" "$entry.old" && rm -rf "$entry.old" "$entry.users"
    ) || true
  done
}

# Make $ENTRY satisfy this tree's lockfile and record this tree as its user. Called with the entry's
# lock held, so the check, the install and the record are one step to every other run.
prepare_shared_install() {
  local stage="$ENTRY.staging"
  if [ -d "$ENTRY" ] && satisfied_by "$ENTRY"; then
    echo "==> reusing the shared installation of this lockfile"
  else
    prune_shared_installs
    echo "==> installing this worktree's lockfile in $ENTRY"
    rm -rf "$stage" "$ENTRY.old"
    mkdir "$stage" && stage_manifests "$stage" || die "could not stage this tree's manifests in $stage"
    install_in "$stage" || { rm -rf "$stage"; die "shared npm ci failed"; }
    satisfied_by "$stage" || { rm -rf "$stage"; die "shared npm ci did not satisfy this tree's lockfile"; }
    # The one lifecycle script worth running: it downloads Prisma's schema engine into the package.
    # Left out, the first `prisma generate` does it, which here is several worktrees writing one file.
    if [ -d "$stage/node_modules/@prisma/engines" ]; then
      ( cd "$stage" && npm rebuild @prisma/engines --no-audit --no-fund ) ||
        echo "==> could not fetch Prisma's engine now; prisma will fetch it on first use"
    fi
    # npm makes these only for packages it could not hoist; the links below need all three.
    mkdir -p "$stage/src/apiserver/node_modules" "$stage/src/shared/node_modules" "$stage/src/web/node_modules"
    # An entry that stopped satisfying its own lockfile is moved aside, not emptied in place.
    [ ! -e "$ENTRY" ] || mv "$ENTRY" "$ENTRY.old" || die "could not replace $ENTRY"
    mv "$stage" "$ENTRY" || die "could not publish $ENTRY"
    rm -rf "$ENTRY.old"
  fi
  mkdir -p "$ENTRY.users" &&
    ln -sfn "$REPO" "$ENTRY.users/$(printf '%s' "$REPO" | git hash-object --stdin)" &&
    touch "$ENTRY.users" || die "could not record this worktree as a user of $ENTRY"
}

if [ "$MAIN" != "$REPO" ]; then
  if [ -d "$REPO/node_modules" ] && [ ! -L "$REPO/node_modules" ] && ! farmed "$REPO/node_modules" &&
     satisfied_by "$REPO"; then
    DEPENDENCIES="$REPO"
    echo "==> reusing this worktree's lockfile-compatible installation"
  elif ! satisfied_by "$MAIN"; then
    CACHE="${ORBIT_NPM_OVERLAY_CACHE:-${ORBIT_HOME:-$HOME/.orbit}/caches/npm-overlays}"
    if mkdir -p "$CACHE" 2>/dev/null && CACHE="$(cd "$CACHE" && pwd -P)" &&
       { : >>"$CACHE/$LOCK_HASH.lock"; } 2>/dev/null; then
      ENTRY="$CACHE/$LOCK_HASH"
      exec 9>>"$ENTRY.lock"
      if ! lock_fd9 try; then
        echo "==> waiting for another worktree to finish with $ENTRY"
        lock_fd9 wait || die "could not lock $ENTRY.lock"
      fi
      prepare_shared_install
      exec 9>&-
      DEPENDENCIES="$ENTRY"
    else
      echo "==> $CACHE is not writable; installing this worktree's lockfile in isolated node_modules"
      # Remove every old overlay before npm can traverse one, including the shared override.
      clear_dependencies
      install_in "$REPO" || die "isolated npm ci failed"
      satisfied_by "$REPO" || die "isolated npm ci did not satisfy this tree's lockfile"
      DEPENDENCIES="$REPO"
    fi
  fi
fi
OVERLAY_KEY="$DEPENDENCIES:$LOCK_HASH"
if [ "$MAIN" != "$REPO" ] && [ "$DEPENDENCIES" != "$REPO" ]; then
  echo "==> overlaying lockfile-compatible node_modules from $DEPENDENCIES"
  # An incompatible private install or an overlay from a different lock must not shadow the
  # borrowed graph. Only a completed overlay below records its source/lock for repeat runs.
  # A root that is a real directory but not farm's own is a private install (an `npm ci` here).
  if { [ -d "$REPO/node_modules" ] && [ ! -L "$REPO/node_modules" ] && ! farmed "$REPO/node_modules"; } ||
     [ "$(cat "$OVERLAY_MARKER" 2>/dev/null || true)" != "$OVERLAY_KEY" ]; then
    clear_dependencies
  fi
  # The apiserver's two Prisma packages, and `.prisma`, are this tree's own: see the next block.
  farm "$DEPENDENCIES/node_modules"               "$REPO/node_modules"
  farm "$DEPENDENCIES/src/apiserver/node_modules" "$API/node_modules" @prisma/client .prisma prisma
  farm "$DEPENDENCIES/src/shared/node_modules"    "$REPO/src/shared/node_modules"
fi

# TypeScript 7 and Prisma 7 were installed per workspace, beside a root that hoisted the 5.9.3 that
# @nestjs/cli pinned, until the 2026-09-09 bumps (#74, #78) moved both to the root; so prefer the
# apiserver's copy of each and fall back to the root's. Resolved HERE and not up with the other
# constants, because "prefer" is a question about the links above: a worktree that has none of them
# yet answers "not executable" to both preferred paths, and both fallbacks then lie. The root had no
# prisma at all, so a run died at `prisma migrate deploy` with a container already up; and the
# root's tsc WAS that 5.9.3, so the guard below passed and a first run compiled a whole test tree
# with the wrong compiler without saying so. Hence also the version echo: which compiler built this
# tree is the thing that failed silently, so it is printed rather than assumed.
TSC="$API/node_modules/.bin/tsc"; [ -x "$TSC" ] || TSC="$REPO/node_modules/.bin/tsc"
PRISMA="$API/node_modules/.bin/prisma"; [ -x "$PRISMA" ] || PRISMA="$REPO/node_modules/.bin/prisma"
[ -x "$TSC" ]    || die "no tsc in the prepared dependencies under $DEPENDENCIES"
[ -x "$PRISMA" ] || die "no prisma in the prepared dependencies under $DEPENDENCIES"
echo "==> tsc $TSC ($("$TSC" --version))"

# --- this branch's Prisma client ------------------------------------------------------------------
# See the header for why it cannot be the main checkout's. The apiserver's node_modules was farmed
# above as one symlink per package, leaving out the two entries which have to be ours so that they
# can be real directories. Never in the main checkout: generating there is how every concurrent
# session's tree goes red.
if [ "$MAIN" != "$REPO" ]; then
  NM="$API/node_modules"
  # Where the main checkout's install put the two packages this step pairs, asked of Node rather
  # than named: npm kept both under the apiserver workspace until the 2026-09-09 dependabot bumps
  # (#74, #78) hoisted them to the root, and `$MAIN_NM/@prisma/client` then named nothing at all.
  pkg_dir() { ( cd "$DEPENDENCIES/src/apiserver" && node -p "path.dirname(require.resolve('$1/package.json'))" ); }
  CLIENT_PKG="$(pkg_dir @prisma/client)" || die "no @prisma/client under $DEPENDENCIES"
  PRISMA_PKG="$(pkg_dir prisma)" || die "no prisma under $DEPENDENCIES"
  [ -L "$NM" ] && rm -f "$NM"
  for d in "$NM/@prisma" "$NM/.prisma"; do [ ! -L "$d" ] || rm -f "$d"; done
  mkdir -p "$NM/@prisma" "$NM/.prisma"
  # The CLI goes beside the copy below, wherever it was installed. `prisma generate` resolves
  # `prisma` and `@prisma/client` from the schema's directory without following links, and refuses
  # with `Could not resolve @prisma/client` unless both sit in the same node_modules — so a private
  # client here with the CLI only at the root fails exactly as a missing client does.
  link "$PRISMA_PKG" "$NM/prisma"
  # A copy, ~75MB, once per worktree: `prisma generate` finds the package by walking up from the
  # schema's directory, and through a link it would find — and write beside — the main checkout's.
  # It also has to be in place BEFORE generating, which otherwise fails with `Could not resolve
  # @prisma/client`. Copied again when the main checkout's package.json differs from the copy's, so
  # a dependency bump reaches a worktree that already has one; the generated client goes with it.
  if [ ! -d "$NM/@prisma/client" ] || [ -L "$NM/@prisma/client" ] ||
     ! cmp -s "$CLIENT_PKG/package.json" "$NM/@prisma/client/package.json"; then
    echo "==> copying @prisma/client out of $CLIENT_PKG (this worktree needs its own)"
    rm -rf "$NM/@prisma/client" "$NM/.prisma/client"
    cp -r "$CLIENT_PKG" "$NM/@prisma/client" || die "could not copy @prisma/client"
  fi
  # ~6s, so only when this branch's schema is newer than what was generated from it last time.
  GENERATED="$NM/.prisma/client/index.d.ts"
  if [ ! -f "$GENERATED" ] || [ "$API/prisma/schema.prisma" -nt "$GENERATED" ]; then
    echo "==> generating this branch's Prisma client"
    ( cd "$API" && "$PRISMA" generate >/dev/null ) || die "prisma generate failed"
    [ -f "$GENERATED" ] || die "prisma generate wrote no $GENERATED"
  fi
fi

# --- this tree's @orbit/shared --------------------------------------------------------------------
echo "==> building @orbit/shared"
"$TSC" -p "$REPO/src/shared/tsconfig.json" || die "src/shared failed to compile"
for d in "$REPO/src/node_modules" "$REPO/src/node_modules/@orbit"; do
  [ ! -L "$d" ] || rm -f "$d"
done
mkdir -p "$REPO/src/node_modules/@orbit"
link "$REPO/src/shared" "$REPO/src/node_modules/@orbit/shared"

# --- this tree's src/web node_modules -------------------------------------------------------------
# The apiserver's treatment one package along, and for the same reason: see the header. The borrowed
# directory is undone and rebuilt as one symlink per entry — every entry, `@types/react-dom` being
# installed only here — so that `@orbit/shared` and vite's two cache directories can be ours.
if [ "$MAIN" != "$REPO" ]; then
  WEB_NM="$REPO/src/web/node_modules"; MAIN_WEB_NM="$DEPENDENCIES/src/web/node_modules"
  [ -L "$WEB_NM" ] && rm -f "$WEB_NM"
  for d in "$WEB_NM/@orbit" "$WEB_NM/.vite" "$WEB_NM/.vite-temp"; do
    [ ! -L "$d" ] || rm -f "$d"
  done
  mkdir -p "$WEB_NM/@orbit"
  if [ "$DEPENDENCIES" != "$REPO" ]; then
    # `.vite` (the pre-bundled deps) and `.vite-temp` (the bundled vite.config) are caches keyed by
    # nothing that tells one tree's sources from another's, and not linking them is worth more than
    # the red: at load 61, ProjectsPage.test.tsx cost 165.7s filling this tree's own pair and 45.8s
    # reading it back — where against the main checkout's shared pair it costs 107-180s every time.
    farm "$MAIN_WEB_NM" "$WEB_NM" .vite .vite-temp @orbit
  fi
  link "$REPO/src/shared" "$WEB_NM/@orbit/shared"
fi

# --- the self-check ---------------------------------------------------------------------------
# Asked of node, from the two directories the specs run in, because every piece above exists to move
# these answers. A print alone would be a line nobody reads in a log nobody opens on a green run, so
# it is a refusal too: an overlay that did not take is worth more as an exit 2 here than as fifty
# whole-file `not ok`s twenty minutes from now. It is asked twice because the two fail apart — the
# apiserver's answer comes through `src/node_modules` and the web's through `src/web/node_modules`,
# so either block can stop laying its half down while the other keeps answering correctly.
for sub in src/apiserver src/web; do
  RESOLVED="$(cd "$REPO/$sub" && node -e "console.log(require.resolve('@orbit/shared'))" 2>&1)" ||
    die "node cannot resolve @orbit/shared from $sub: $RESOLVED"
  echo "==> require.resolve('@orbit/shared') from $sub = $RESOLVED"
  case "$RESOLVED" in
    "$REPO"/*) ;;
    *) die "@orbit/shared still resolves outside this tree from $sub — the overlay did not take" ;;
  esac
done
if [ "$MAIN" != "$REPO" ] && [ "$DEPENDENCIES" != "$REPO" ]; then
  printf '%s\n' "$OVERLAY_KEY" > "$OVERLAY_MARKER"
fi
echo "==> OK: $REPO is ready to build and test"
exit 0
