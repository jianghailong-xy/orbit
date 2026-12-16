#!/usr/bin/env bash
# One `*.pg.spec` (or several), run against a PostgreSQL this script creates and destroys — and
# RED when nothing was witnessed.
#
#   scripts/run-pg-spec.sh src/apiserver/src/projects/decision-facts-no-coordinator-turn.pg.spec.ts
#   scripts/run-pg-spec.sh src/apiserver/src/projects/criteria-pending-{decisions,owner-read}.pg.spec.ts
#
# WHY THIS EXISTS
# ===============
# Four tasks in this repo settled DONE on an EXECUTABLE acceptance command shaped like
#
#     cd src/apiserver && npx tsc -p tsconfig.test.json && node --test build/tasks/<x>.pg.spec.js
#
# and every one of those greens was empty. A `*.pg.spec` skips itself when COORDINATOR_PG_URL is
# unset; the acceptance environment does not set it. The inbox spec's green was `pass 0 /
# skipped 3` — the command proved the test tree compiles and the file loads, and nothing about a
# single assertion inside it. So an acceptance command that names this script instead gets the two
# things that one was missing: a PostgreSQL to run against, and the refusal below.
#
# A SKIP IS RED
# =============
# `node --test` exits 0 on a file whose every case skipped, which is exactly how the hole stayed
# open. This script exits non-zero when the TAP summary reports ANY skip, any failure, tests=0, or
# a summary it cannot vouch for. Failed specs are confirmed once after the full first pass,
# on a fresh PostgreSQL container; a clean confirmation is NOT REPRODUCED and exits 0.
# Any first-pass skip stays red without confirmation. Wrapping the old command without that
# would be worse than the old command: the same empty green, with the `# skipped 3` no longer in front of whoever reads it.
#
# `RUN_PG_SPEC_CONTROL=omit-url` is the control that holds this to it: everything below happens
# exactly as it normally does, except that none of the three URL names is handed to the child —
# the acceptance environment's own condition. Every case reports `# SKIP`, `node --test` exits 0, and
# this script must still exit non-zero. The day it goes green under that knob, every green it has
# ever printed is worth nothing.
#
# WHAT IT SETS UP, AND WHY EACH PIECE IS THERE
# ============================================
#   * The worktree overlays and this branch's own Prisma client — `scripts/worktree-overlay.sh`,
#     which this script runs before anything else and whose header explains each piece: a worktree
#     has no node_modules of its own, `npm install` inside one tears the borrowed links back down,
#     and the main checkout's `@orbit/shared` dist and `@prisma/client` are both older than this
#     branch. Those reds are the harness, not the product. It lives in its own file because a
#     session that only wants `cd src/apiserver && npm test` needs exactly that overlay and none of
#     the PostgreSQL below it, and because a second copy of it here would drift from that one.
#   * `rm -rf build` before compiling. `tsc` does not delete outputs whose sources are gone, so a
#     tree left by an earlier branch runs deleted specs and imports deleted modules.
#   * PGDATA on a disposable Docker volume, so a real container restart preserves the cluster.
#     `docker rm -f -v` removes the volume too; the trap cleans up on failure paths as well.
#     The child receives the container and restart command, as in project-pg-matrix.sh, so specs
#     that exercise a real server restart run rather than skip.
#   * No Docker (an Orbit Cloud sandbox has none): a local PostgreSQL instead, found on PATH or under
#     /usr/lib/postgresql, in a throwaway data directory on a free loopback port, with the same
#     pcc_* role. As root it runs as `nobody`, since initdb refuses root. Its restart command is
#     `pg_ctl restart`, plain words, because the restart specs split it on spaces and run it without
#     a shell. It is whatever version is installed, not $IMAGE: the version line below says which.
#   * A template database migrated once, cloned per spec. Specs that own schema would otherwise
#     hand the next one a database they left rearranged.
#   * Readiness over TCP, from inside the container. The entrypoint runs an init server that
#     listens on the unix socket only, so `psql` without `-h` answers while the real server is
#     still down; and the host-side port answers before either, because docker's proxy binds it
#     at once. Neither is the server the spec will talk to.
#
# Only the container named below is ever touched. Other sessions on this host have their own
# throwaway PostgreSQLs and their own volumes, and none of them are this script's to reap.
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API="$REPO/src/apiserver"
# The reporter the child is pinned to, and the parser that decides whether its summary can be
# believed at all. Both are shared with scripts/project-pg-matrix.sh and covered by
# scripts/pg-matrix-summary-selftest.sh.
# shellcheck source=scripts/pg-matrix-summary.lib.sh
. "$REPO/scripts/pg-matrix-summary.lib.sh" || exit 1

IMAGE="${RUN_PG_SPEC_IMAGE:-postgres:16-alpine}"
# Set this to keep database scratch on a designated filesystem instead of Docker's volume store.
PGDATA_DIRS=()
CONTAINER="pccspec-pg-$$-$RANDOM"   # never a fixed name: sibling sessions run their own
ADMIN=pccspec_          # the pcc_* naming the specs' own isolation guard demands of role and database
PASSWORD=pccspec_pw
TEMPLATE=pccspec_tpl
SPEC_TIMEOUT="${RUN_PG_SPEC_TIMEOUT:-600}"
NODE="${NODE:-node}"

die() { echo "run-pg-spec: $*" >&2; exit 2; }
[ "$#" -ge 1 ] || die "usage: $(basename "$0") <path/to/x.pg.spec.ts> [more...]"
# Node 26 process isolation can expose only a file wrapper; named acceptance uses in-process TAP.
case "${RUN_PG_SPEC_TEST_ISOLATION:-}" in
  '') ;;
  none|process) PG_MATRIX_NODE_TEST_ARGS+=("--test-isolation=$RUN_PG_SPEC_TEST_ISOLATION") ;;
  *) die "RUN_PG_SPEC_TEST_ISOLATION must be none or process" ;;
esac

# Accept a path relative to the caller's directory or to the repo root; the acceptance harness
# uses the latter.
SPECS=()
for arg in "$@"; do
  if   [ -f "$arg" ];        then SPECS+=("$(cd "$(dirname "$arg")" && pwd)/$(basename "$arg")")
  elif [ -f "$REPO/$arg" ];  then SPECS+=("$REPO/$arg")
  else die "no such spec: $arg"; fi
done
for spec in "${SPECS[@]}"; do
  case "$spec" in
    "$API/src/"*.pg.spec.ts) ;;
    # A spec that needs more than PostgreSQL (root and /dev/fuse: drive/drive-mount.pg.e2e.ts), run here by hand. CI's
    # roster (scripts/project-pg-matrix.sh) takes *.pg.spec only, so it never meets one it cannot run.
    "$API/src/"*.pg.e2e.ts) ;;
    *) die "not an apiserver pg spec: $spec" ;;
  esac
done

# --- the worktree overlays ----------------------------------------------------------------------
# node_modules borrowed from the main checkout, this branch's own Prisma client, this tree's
# `@orbit/shared` built and linked — all of it, and the reasoning behind each piece, is in the
# script this line runs.
bash "$REPO/scripts/worktree-overlay.sh" || die "scripts/worktree-overlay.sh failed"

# Which tsc and prisma that left available, resolved the way it resolves them and for the same
# reason it resolves them late: in a worktree neither binary exists until those links are made.
# Which tsc this is has already been printed by the overlay — that line is the regression signal
# (a 5.9.3, or a path at the repository root, means a whole test tree compiled with the wrong
# compiler in silence), so it is not repeated here.
TSC="$API/node_modules/.bin/tsc"; [ -x "$TSC" ] || TSC="$REPO/node_modules/.bin/tsc"
PRISMA="$API/node_modules/.bin/prisma"; [ -x "$PRISMA" ] || PRISMA="$REPO/node_modules/.bin/prisma"
[ -x "$TSC" ]    || die "no tsc after the overlay — run npm install in the main checkout first"
[ -x "$PRISMA" ] || die "no prisma after the overlay — run npm install in the main checkout first"

compile_test_tree() {
echo "==> building the test tree (rm -rf build first)"
rm -rf "$API/build"
# RUN_PG_SPEC_COMPILE=specs compiles only the named specs and what they import, plus src/main.ts (the specs that
# start an apiserver run build/main.js, which no spec imports), into the same
# build/ layout (rootDir is src). For machines whose memory cap kills the whole test tree's tsc;
# the rest of the tree is then not type-checked by this run. RUN_PG_SPEC_TSC_FLAGS is laid after the
# project flag either way: `--singleThreaded` keeps a whole-tree compile under a job memory ceiling that
# kills the default parallel build (about 3.7 GB instead of 5.9 GB). A whole-tree compile killed by the
# kernel (exit 137, the tsgo parallel-build OOM) is retried once with `--singleThreaded` added, so a
# memory-tight caller still gets the whole tree type-checked; any other failure is a real compile error
# and stays red without a retry.
# shellcheck disable=SC2086
case "${RUN_PG_SPEC_COMPILE:-}" in
  '')
    ( cd "$API" && "$TSC" -p tsconfig.test.json ${RUN_PG_SPEC_TSC_FLAGS:-} ); status=$?
    if [ "$status" = 137 ]; then
      case " ${RUN_PG_SPEC_TSC_FLAGS:-} " in
        *--singleThreaded*) ;;
        *)
          echo "==> tsc was killed (exit 137); retrying the whole-tree compile with --singleThreaded"
          ( cd "$API" && "$TSC" -p tsconfig.test.json ${RUN_PG_SPEC_TSC_FLAGS:-} --singleThreaded ); status=$?
          ;;
      esac
    fi
    [ "$status" = 0 ] || die "tsconfig.test.json failed to compile"
    ;;
  specs)
    SUBSET="$API/.tsconfig.pg-specs.$$.json"
    "$NODE" -e 'require("node:fs").writeFileSync(process.argv[1], JSON.stringify({ extends: "./tsconfig.test.json", files: process.argv.slice(2), include: [] }))' \
      "$SUBSET" "${SPECS[@]}" "$API/src/main.ts" || die "could not write the subset tsconfig"
    ( cd "$API" && "$TSC" -p "$SUBSET" ${RUN_PG_SPEC_TSC_FLAGS:-} ); status=$?
    rm -f "$SUBSET"
    [ "$status" = 0 ] || die "the named specs failed to compile"
    ;;
  *) die "RUN_PG_SPEC_COMPILE must be unset or specs" ;;
esac
}
# One tsc at a time on this machine: the whole test tree takes about 5.9 GB, and parallel runs
# (a landing gate starts several batches in the same second) were OOM-killed mid-compile. The lock
# is held by the subshell's file descriptor 9, so the kernel drops it the moment the compile ends,
# however it ends (error, SIGKILL) — no stale lock to clean up. Only the compile waits; Postgres and
# the specs still run side by side. RUN_PG_SPEC_TSC_LOCK names another lock file; set it empty to
# compile without one. A die inside the subshell exits it with 2, which the `|| exit` passes on.
TSC_LOCK="${RUN_PG_SPEC_TSC_LOCK-/tmp/orbit-run-pg-spec-tsc.lock}"
if [ -n "$TSC_LOCK" ] && command -v flock >/dev/null 2>&1; then
  (
    if ! flock -n 9; then
      echo "==> waiting for tsc build lock ($TSC_LOCK)"
      flock 9 || die "could not take the tsc build lock $TSC_LOCK"
      echo "==> acquired tsc build lock"
    fi
    compile_test_tree
  ) 9>"$TSC_LOCK" || exit $?
else
  compile_test_tree
fi
# The overlay's `src/node_modules/@orbit/shared` already answers for everything under `build/`;
# this one is here because it is nearer still, and because `build/` is this script's own to lay out.
mkdir -p "$API/build/node_modules/@orbit"
ln -sfn "$REPO/src/shared" "$API/build/node_modules/@orbit/shared"       # run time

# Capture the actual node:test child in a regular file, never in a command-substitution pipe.
# Acceptance scripts can retain the individual TAP logs to verify mandatory scenario names.
LOG_DIR="${RUN_PG_SPEC_LOG_DIR:-}"
REMOVE_LOG_DIR=0
if [ -n "$LOG_DIR" ]; then
  mkdir -p "$LOG_DIR" || die "could not create the TAP log directory"
else
  LOG_DIR="$(mktemp -d)" || die "could not create the TAP log directory"
  REMOVE_LOG_DIR=1
fi

# --- the throwaway server -----------------------------------------------------------------------
# Docker when its daemon answers, otherwise a local PostgreSQL (see the header).
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  BACKEND=docker
else
  BACKEND=local
  if command -v pg_ctl >/dev/null 2>&1 && command -v initdb >/dev/null 2>&1; then
    PGBIN="$(dirname "$(command -v pg_ctl)")"
  else
    PGBIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
  fi
  [ -n "$PGBIN" ] && [ -x "$PGBIN/initdb" ] && [ -x "$PGBIN/pg_ctl" ] && [ -x "$PGBIN/psql" ] ||
    die "no Docker daemon and no local PostgreSQL (initdb, pg_ctl, psql); install one, e.g. apt-get install postgresql"
  AS_PG=()
  if [ "$(id -u)" = 0 ]; then
    command -v runuser >/dev/null 2>&1 || die "running as root needs runuser to start PostgreSQL as nobody"
    AS_PG=(runuser -u nobody --)
  fi
  echo "==> no Docker daemon: using the local PostgreSQL in $PGBIN"
fi

# Stops the current server and deletes its data; the cleanup and the confirmation pass both use it.
stop_server() {
  if [ "$BACKEND" = docker ]; then
    docker rm -f -v "$CONTAINER" >/dev/null 2>&1
  elif [ -n "${LOCAL_DIR:-}" ]; then
    ( cd "$LOCAL_DIR" && "${AS_PG[@]}" "$PGBIN/pg_ctl" -D "$LOCAL_DIR/data" -m immediate stop >/dev/null 2>&1 )
    rm -rf "$LOCAL_DIR"
  fi
}

cleanup() {
  echo "==> removing $CONTAINER"
  stop_server || true
  for data_dir in "${PGDATA_DIRS[@]}"; do rm -rf "$data_dir"; done
  [ "$REMOVE_LOG_DIR" = 0 ] || rm -rf "$LOG_DIR"
}
trap cleanup EXIT INT TERM

start_local_server() {
  local root="${RUN_PG_SPEC_PGDATA_ROOT:-${TMPDIR:-/tmp}}"
  mkdir -p "$root" || die "could not create PGDATA root"
  LOCAL_DIR="$(mktemp -d "$root/pccspec-pg.XXXXXX")" || die "could not create PGDATA"
  case "$LOCAL_DIR" in *[[:space:]]*) die "the PGDATA path has a space, which the restart command cannot carry: $LOCAL_DIR" ;; esac
  [ "${#AS_PG[@]}" = 0 ] || chown nobody "$LOCAL_DIR" || die "could not hand $LOCAL_DIR to nobody"
  # Run from inside the data directory: as nobody, the caller's directory may not be readable.
  ( cd "$LOCAL_DIR" && "${AS_PG[@]}" "$PGBIN/initdb" -D "$LOCAL_DIR/data" -U "$ADMIN" --auth=trust -E UTF8 >/dev/null ) ||
    die "initdb failed"
  ( cd "$LOCAL_DIR" && "${AS_PG[@]}" "$PGBIN/pg_ctl" -D "$LOCAL_DIR/data" -l "$LOCAL_DIR/server.log" \
      -o "-p $PORT -k $LOCAL_DIR -c listen_addresses=127.0.0.1" -w start >/dev/null ) ||
    { tail -20 "$LOCAL_DIR/server.log" >&2; die "the local PostgreSQL did not start"; }
  # -l keeps the restarted server off the caller's stdout, which execFile would otherwise wait on.
  RESTART_COMMAND="${AS_PG[*]:+${AS_PG[*]} }$PGBIN/pg_ctl -D $LOCAL_DIR/data -l $LOCAL_DIR/server.log -w restart"
  psql_db() {
    PGPASSWORD="$PASSWORD" "$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U "$ADMIN" -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"
  }
}

start_docker_server() {
  pgdata_mount=(-v /pgdata)
  if [ -n "${RUN_PG_SPEC_PGDATA_ROOT:-}" ]; then
    mkdir -p "$RUN_PG_SPEC_PGDATA_ROOT" || die "could not create PGDATA root"
    data_dir="$(mktemp -d "$RUN_PG_SPEC_PGDATA_ROOT/pgdata.XXXXXX")" || die "could not create PGDATA"
    PGDATA_DIRS+=("$data_dir")
    pgdata_mount=(-v "$data_dir:/pgdata")
  fi
  docker run -d --name "$CONTAINER" \
    -e "POSTGRES_USER=$ADMIN" -e "POSTGRES_PASSWORD=$PASSWORD" -e POSTGRES_DB=postgres \
    -e PGDATA=/pgdata "${pgdata_mount[@]}" \
    -p "127.0.0.1:$PORT:5432" "$IMAGE" >/dev/null || die "docker run failed"
  RESTART_COMMAND="docker restart $CONTAINER"
  psql_db() {
    docker exec -e "PGPASSWORD=$PASSWORD" "$CONTAINER" \
      psql -h 127.0.0.1 -p 5432 -U "$ADMIN" -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"
  }
}

provision_server() {
  if [ "$BACKEND" = docker ]; then
    echo "==> provisioning $CONTAINER ($IMAGE, disposable PGDATA volume)"
  else
    echo "==> provisioning $CONTAINER (local PostgreSQL, disposable PGDATA directory)"
  fi
  # Pin an available host port explicitly: Docker can reassign an automatic port on restart.
  PORT="$("$NODE" -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });')" || die "could not select a host port"
  if [ "$BACKEND" = docker ]; then start_docker_server; else start_local_server; fi
  psql_admin()    { psql_db postgres "$1"; }
  psql_template() { psql_db "$TEMPLATE" "$1"; }
  for _ in $(seq 1 120); do psql_admin 'SELECT 1' >/dev/null 2>&1 && break; sleep 1; done
  psql_admin 'SELECT 1' >/dev/null || die "$CONTAINER never accepted a TCP connection"

  SYSTEM_ID="$(psql_admin 'SELECT system_identifier FROM pg_control_system()' | tr -d '[:space:]')"
  VERSION="$(psql_admin 'SHOW server_version' | tr -d '[:space:]')"
  echo "==> PostgreSQL $VERSION on 127.0.0.1:$PORT, system_identifier=$SYSTEM_ID"

  psql_admin "CREATE DATABASE $TEMPLATE" >/dev/null || die "could not create the template database"
  echo "==> prisma migrate deploy (template $TEMPLATE)"
  ( cd "$API" && DATABASE_URL="postgresql://$ADMIN:$PASSWORD@127.0.0.1:$PORT/$TEMPLATE" \
      "$PRISMA" migrate deploy >/dev/null ) || die "prisma migrate deploy failed"
  echo "==> $(psql_template 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL') migrations applied"
}
provision_server

# --- run them -----------------------------------------------------------------------------------
CONTROL="${RUN_PG_SPEC_CONTROL:-}"
[ "$CONTROL" = "omit-url" ] &&
  echo "==> CONTROL omit-url: all three URL names withheld; every case should SKIP and this run should be RED"

# Both passes share database cloning, restart support and all child environment variables.
run_spec_once() {
  local spec="$1" index="$2" suffix="$3"
  local rel="${spec#"$API/src/"}" base="$(basename "$spec")"
  local js="build/${rel%.ts}.js"
  [ -f "$API/$js" ] || die "$base compiled to no $js"
  DB="pccspec_$index"
  psql_admin "CREATE DATABASE $DB TEMPLATE $TEMPLATE" >/dev/null || die "could not clone $TEMPLATE into $DB"

  URL="postgresql://$ADMIN:$PASSWORD@127.0.0.1:$PORT/$DB"
  # These disposable-database specs inject conflicts deliberately, just like project-pg-matrix.sh.
  child=(COORDINATOR_PG_EXPECTED_DATABASE="$DB"
         ORBIT_DB_CONFLICT_ORIGIN=fault_injection
         COORDINATOR_PG_EXPECTED_USER="$ADMIN"
         COORDINATOR_PG_EXPECTED_SYSTEM_IDENTIFIER="$SYSTEM_ID"
         COORDINATOR_PG_CONTAINER="$CONTAINER"
         COORDINATOR_PG_RESTART_COMMAND="$RESTART_COMMAND"
         NODE_OPTIONS="$(pg_matrix_child_node_options)")
  # One database, under all three names a pg spec in this tree looks for. Of the 113, 111 read
  # COORDINATOR_PG_URL; `runner-api/steer-dequeue.pg.spec` reads ORBIT_TEST_PG_URL and
  # `projects/project-work-overview-readiness.pg.spec` reads WORK_OVERVIEW_PG_URL. A spec whose
  # name is unset skips every case, and a skip here is red — so handing over one name made those
  # two permanently red on THIS path while they passed under scripts/project-pg-matrix.sh, which
  # has handed over all three since d021cc0e. That red was the harness, not the product. The extra
  # names need nothing else: the isolation guard and identity check read the expectations set
  # above, whichever name carried the URL to the child.
  # All three are withheld together under the control, and that is the whole point of withholding:
  # dropping only COORDINATOR_PG_URL would leave those two specs connected and running, and the
  # control would go quietly green off the very specs it exists to keep honest.
  [ "$CONTROL" = "omit-url" ] ||
    child+=(COORDINATOR_PG_URL="$URL" ORBIT_TEST_PG_URL="$URL" WORK_OVERVIEW_PG_URL="$URL")

  echo "########## $base ##########"
  out_file="$LOG_DIR/$index-${base%.ts}$suffix.tap"
  (cd "$API" && env "${child[@]}" \
    timeout -k 20 "$SPEC_TIMEOUT" "$NODE" "${PG_MATRIX_NODE_TEST_ARGS[@]}" "$js") >"$out_file" 2>&1
  rc=$?
  cat "$out_file"
  echo "SPEC_EXIT=$rc"

  IFS=$'\t' read -r t p f s unreadable < <(pg_matrix_summary <"$out_file")
  why=""
  if [ "$rc" = "124" ] || [ "$rc" = "137" ]; then why="TIMEOUT/KILLED rc=$rc (hang or leaked handle)"
  elif [ "$rc" != "0" ];                      then why="node exited rc=$rc"; fi
  [ -n "$unreadable" ] && why="${why:+$why; }$unreadable"
  [ "$f" -gt 0 ]       && why="${why:+$why; }$f failing"
  # The one this script exists for.
  [ "$s" -gt 0 ]       && why="${why:+$why; }$s SKIPPED — those assertions were not witnessed"
  printf '==== %s tests=%s pass=%s fail=%s skipped=%s %s\n' "$base" "$t" "$p" "$f" "$s" "$why"
  psql_admin "DROP DATABASE IF EXISTS $DB" >/dev/null 2>&1
}

n=0; RED=(); RETRY=(); FIRST_WHY=(); FIRST_LOG=()
for spec in "${SPECS[@]}"; do
  n=$((n+1))
  run_spec_once "$spec" "$n" ""
  if [ -n "$why" ]; then
    if [ "$s" -eq 0 ] && { [ "$rc" -ne 0 ] || [ "$f" -gt 0 ]; }; then
      RETRY+=("$n")
      FIRST_WHY[$n]="$why"
      FIRST_LOG[$n]="$out_file"
    else
      RED+=("$(basename "$spec"): $why")
    fi
  fi
done

# Confirm only after the whole first pass. Each retry gets a new cluster, not just a clone.
for index in "${RETRY[@]}"; do
  stop_server || die "could not remove first-pass server"
  CONTAINER="pccspec-pg-$$-$RANDOM"
  provision_server
  spec="${SPECS[$((index-1))]}"
  base="$(basename "$spec")"
  echo "==> confirming $base on a fresh PostgreSQL server"
  run_spec_once "$spec" "$index" ".rerun"
  if [ -z "$why" ]; then
    echo "NOT REPRODUCED: $base: ${FIRST_WHY[$index]}; second run clean, no skips"
  else
    RED+=("$base: ${FIRST_WHY[$index]}; REPRODUCED on a second run ($why)")
    echo "==> $base first-run failure lines:"
    pg_matrix_failure_tail <"${FIRST_LOG[$index]}"
    echo "==> $base second-run failure lines:"
    pg_matrix_failure_tail <"$out_file"
  fi
done

for r in ${RED[@]+"${RED[@]}"}; do echo "RED: $r"; done
[ "${#RED[@]}" -gt 0 ] && exit 1
echo "==> OK: $n spec(s) witnessed against PostgreSQL $VERSION, no skips"
exit 0
