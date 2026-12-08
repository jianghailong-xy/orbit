#!/usr/bin/env bash
# Full API acceptance: every compiled Node test, including every destructive PostgreSQL case,
# against one explicitly isolated PostgreSQL 16 server. Absence of the database or any skip fails.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API="$REPO/src/apiserver"
BUILD="$REPO/build"
CONTAINER="orbit-release-api-pg-$$"
ADMIN="pccrf_admin"
PREFIX="pccrf"
PASSWORD="pccrf_password"
DATABASE="pccrf_frontier_template"
IMAGE="${OUTCOME_RELEASE_API_PG_IMAGE:-postgres:16-alpine}"
JOBS="${OUTCOME_RELEASE_API_JOBS:-4}"
TAP="$BUILD/outcome-reconciler-full-api.tap"
MANIFEST="$BUILD/outcome-reconciler-full-api-manifest.json"
# The running list of what has failed so far, appended by each case as it ends. It outlives the
# case directory on purpose: that is deleted when the run exits, and this is the one place a
# failure can be read WHILE the run is still going.
FAILURES="$BUILD/outcome-reconciler-full-api-failures.log"
ORBIT="${OUTCOME_RELEASE_API_ORBIT_CLI:-/usr/local/bin/orbit}"
# The task whose completed Watchdog attempt the canary suite reduces. Evidence rows are immutable
# and this one is on a task that finished on 2026-08-28, so what is fetched here is a fact with a
# date on it rather than a reading of the system as it happens to be right now.
CANARY_UPSTREAM_TASK_ID="${OUTCOME_RELEASE_API_CANARY_UPSTREAM_TASK:-34Ex0SFCY6DpfvW2I4ydE}"
CANARY_EVIDENCE="$BUILD/outcome-reconciler-full-api-canary-upstream-evidence.json"
CANARY_TASK="$BUILD/outcome-reconciler-full-api-canary-upstream-task.json"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
CASE_DIR=''

cleanup() {
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
  if [ -n "$CASE_DIR" ] && [[ "$CASE_DIR" == "$BUILD"/outcome-reconciler-full-api-cases.* ]]; then
    rm -rf -- "$CASE_DIR"
  fi
}
trap cleanup EXIT

command -v docker >/dev/null || { echo 'docker is required for full API acceptance' >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo 'docker daemon is unavailable' >&2; exit 1; }
# The canary suite reduces immutable upstream Watchdog evidence read from Orbit itself. Asserted
# here rather than inside the case: a missing CLI is then one line at second zero, instead of one
# red case twelve minutes into a twenty-minute run.
command -v "$ORBIT" >/dev/null || { echo "$ORBIT is required for the canary suite" >&2; exit 1; }
[[ "$JOBS" =~ ^[1-8]$ ]] || { echo 'OUTCOME_RELEASE_API_JOBS must be an integer from 1 through 8' >&2; exit 1; }
mkdir -p "$BUILD"
CASE_DIR="$(mktemp -d "$BUILD/outcome-reconciler-full-api-cases.XXXXXX")"

echo '==> full-api: compile every API test'
# Whichever node_modules npm put the two CLIs in: the apiserver workspace's until the 2026-09-09
# dependabot bumps (#74, #78), the root one since.
PRISMA="$API/node_modules/.bin/prisma"; [ -x "$PRISMA" ] || PRISMA="$REPO/node_modules/.bin/prisma"
TSC="$API/node_modules/.bin/tsc"; [ -x "$TSC" ] || TSC="$REPO/node_modules/.bin/tsc"
( cd "$REPO" && node scripts/outcome-reconciler-isolated-prisma-schema.mjs \
  "$API/prisma/schema.prisma" \
  "$API/build/outcome-reconciler-prisma.schema.prisma" \
  "$API/build/node_modules/@prisma/client" )
( cd "$API" && "$PRISMA" format \
  --schema "$API/build/outcome-reconciler-prisma.schema.prisma" >/dev/null )
( cd "$API" && "$PRISMA" generate \
  --schema "$API/build/outcome-reconciler-prisma.schema.prisma" >/dev/null )
( cd "$API" && cmp -s \
  build/outcome-reconciler-prisma.schema.prisma \
  build/node_modules/@prisma/client/schema.prisma ) || {
  echo 'isolated Prisma Client schema does not match the candidate schema' >&2
  exit 1
}
( cd "$REPO" && npm run build -w @orbit/shared >/dev/null )
( cd "$API" && "$TSC" --build --clean tsconfig.outcome-reconciler.json )
( cd "$API" && "$TSC" -p tsconfig.outcome-reconciler.json )
# The checked-out worktree intentionally reuses /root/orbit/node_modules. Its workspace link for
# @orbit/shared therefore points at the deployed checkout, not this immutable candidate. Node
# searches build/node_modules before that shared dependency tree, so pin the runtime import to the
# package compiled immediately above. Without this, a clean candidate can compile correctly and
# then execute tests against an older codec/protocol implementation.
mkdir -p "$API/build/node_modules/@orbit"
ln -sfn "$REPO/src/shared" "$API/build/node_modules/@orbit/shared"

echo '==> full-api: provision disposable PostgreSQL 16'
PG_PORT=''
PORT_START=$((32768 + ($$ % 20000)))
DOCKER_RUN_ERROR="$CASE_DIR/docker-run.err"
for PORT_OFFSET in $(seq 0 255); do
  PORT_CANDIDATE=$((PORT_START + PORT_OFFSET))
  if [ "$PORT_CANDIDATE" -gt 60999 ]; then
    PORT_CANDIDATE=$((32768 + PORT_CANDIDATE - 61000))
  fi
  if docker run -d --name "$CONTAINER" \
    -p "127.0.0.1:$PORT_CANDIDATE:5432" \
    -e "POSTGRES_USER=$ADMIN" -e "POSTGRES_PASSWORD=$PASSWORD" -e POSTGRES_DB=postgres \
    "$IMAGE" -c max_connections=400 -c fsync=off -c full_page_writes=off -c max_wal_size=4GB -c checkpoint_timeout=30min > /dev/null 2>"$DOCKER_RUN_ERROR"; then
    PG_PORT="$PORT_CANDIDATE"
    break
  fi
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
  if ! grep -Eq 'port is already allocated|address already in use|Bind for .* failed' "$DOCKER_RUN_ERROR"; then
    cat "$DOCKER_RUN_ERROR" >&2
    exit 1
  fi
done
[ -n "$PG_PORT" ] || { echo 'no stable loopback port was available for disposable PostgreSQL' >&2; exit 1; }
READY=0
for _ in $(seq 1 60); do
  if docker exec -e "PGPASSWORD=$PASSWORD" "$CONTAINER" \
    psql -h 127.0.0.1 -U "$ADMIN" -d postgres -tAc 'SELECT 1' >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done
[ "$READY" = 1 ] || { echo 'disposable PostgreSQL did not become ready' >&2; exit 1; }
docker exec "$CONTAINER" psql -U "$ADMIN" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE $DATABASE" >/dev/null
PG_HOST='127.0.0.1'
ACTUAL_PG_PORT="$(docker inspect -f '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}' "$CONTAINER")"
[ "$ACTUAL_PG_PORT" = "$PG_PORT" ] || {
  echo "disposable PostgreSQL port binding changed requested=$PG_PORT actual=$ACTUAL_PG_PORT" >&2
  exit 1
}
URL="postgresql://$ADMIN:$PASSWORD@$PG_HOST:$PG_PORT/$DATABASE"
SYSTEM_ID="$(docker exec "$CONTAINER" psql -U "$ADMIN" -d postgres -tAc \
  'SELECT system_identifier FROM pg_control_system()' | tr -d '[:space:]')"
PG_VERSION="$(docker exec "$CONTAINER" psql -U "$ADMIN" -d postgres -tAc \
  'SHOW server_version' | tr -d '[:space:]')"

echo '==> full-api: deploy every migration'
( cd "$API" && DATABASE_URL="$URL" node "$(node -p 'require.resolve("prisma/build/index.js")')" \
  migrate deploy --schema prisma/schema.prisma >/dev/null )
MIGRATIONS="$(docker exec "$CONTAINER" psql -U "$ADMIN" -d "$DATABASE" -tAc \
  'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL' | tr -d '[:space:]')"
REPOSITORY_MIGRATIONS="$(find "$API/prisma/migrations" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d '[:space:]')"
[ "$MIGRATIONS" = "$REPOSITORY_MIGRATIONS" ] || {
  echo "migration frontier mismatch applied=$MIGRATIONS repository=$REPOSITORY_MIGRATIONS" >&2
  exit 1
}
echo "==> full-api: postgres=$PG_VERSION migrations=$MIGRATIONS system_identifier=$SYSTEM_ID"

echo '==> full-api: fetch the immutable upstream Watchdog evidence the canary suite reduces'
"$ORBIT" task evidence-list "$CANARY_UPSTREAM_TASK_ID" --json > "$CANARY_EVIDENCE"
"$ORBIT" task get "$CANARY_UPSTREAM_TASK_ID" --json > "$CANARY_TASK"

echo "==> full-api: run every API spec in isolated clones (parallelism=$JOBS)"
: > "$TAP"
mapfile -t SPECS < <(find "$API/build" -mindepth 2 -maxdepth 2 -type f -name '*.spec.js' | sort)
[ "${#SPECS[@]}" -gt 0 ] || { echo 'no compiled API specs found' >&2; exit 1; }
# The V2 suites are repository-root ESM rather than compiled artifacts, so the enumeration above
# cannot see them: "the full run" quietly meant "every compiled spec" instead, and four suites --
# 424 assertions -- were in no full run for as long as this script has existed, while the tasks
# that declare this command as what proves them had no way to know. Enumerated by shape and not by
# name, so a fifth suite is scheduled the day somebody writes it.
mapfile -t SUITES < <(find "$REPO/test" -mindepth 1 -maxdepth 1 -type f -name 'outcome-reconciler-v2.*.test.mjs' | sort)
[ "${#SUITES[@]}" -gt 0 ] || { echo 'no repository-root V2 suites found' >&2; exit 1; }
SPECS+=("${SUITES[@]}")
if [ -n "${OUTCOME_RELEASE_API_SPEC_REGEX:-}" ]; then
  mapfile -t SPECS < <(printf '%s\n' "${SPECS[@]}" | grep -E "$OUTCOME_RELEASE_API_SPEC_REGEX")
  [ "${#SPECS[@]}" -gt 0 ] || { echo 'API spec regex selected no files' >&2; exit 1; }
fi

export OUTCOME_API_CASE_CONTAINER="$CONTAINER"
export OUTCOME_API_CASE_ADMIN="$ADMIN"
export OUTCOME_API_CASE_PASSWORD="$PASSWORD"
export OUTCOME_API_CASE_HOST="$PG_HOST"
export OUTCOME_API_CASE_PORT="$PG_PORT"
export OUTCOME_API_CASE_SYSTEM_ID="$SYSTEM_ID"
export OUTCOME_API_CASE_REPO="$REPO"
export OUTCOME_API_CASE_API="$API"
export OUTCOME_API_CASE_DIR="$CASE_DIR"
export OUTCOME_API_CASE_TOTAL="${#SPECS[@]}"
# The template every case clones, and the prefix its own database, empty database and role are
# named from. Both are asserted by the case script rather than assumed, so a run that lost its
# isolation cannot quietly borrow the shared one.
export OUTCOME_API_CASE_TEMPLATE="$DATABASE"
export OUTCOME_API_CASE_PREFIX="$PREFIX"
# What the repository-root V2 suites take that a compiled spec does not, and all of it run-wide:
# the module this run compiled, the contract it is read against, the upstream evidence fetched
# above, and the revision under test. The half that belongs to one case -- the database it owns and
# where it may write -- is decided by the case runner, beside the rest of that case's identity.
export OUTCOME_API_CASE_CANARY_MODULE="$API/build/outcome-reconciler/outcome-canary.js"
export OUTCOME_API_CASE_CANARY_CONTRACT="$REPO/contracts/outcome-reconciler-v2-canary.json"
export OUTCOME_API_CASE_CANARY_UPSTREAM_EVIDENCE="$CANARY_EVIDENCE"
export OUTCOME_API_CASE_CANARY_UPSTREAM_TASK="$CANARY_TASK"
export OUTCOME_API_CASE_SOURCE_SHA="$(git -C "$REPO" rev-parse HEAD)"
: > "$FAILURES"
export OUTCOME_API_CASE_FAILURE_LOG="$FAILURES"
echo "==> full-api: failures are appended to $FAILURES as they happen; the run does not stop at the first one"

PARALLEL_INPUT=()
SERIAL_INPUT=()
INDEX=0
for SPEC in "${SPECS[@]}"; do
  INDEX=$((INDEX + 1))
  if [[ "$SPEC" =~ (task-(dispatch-epoch-aba|run-winner-recovery|completion-evidence)|judgment-delivery|runner-link-merged-notify-lock|managed-runner-boot)\.pg\.spec\.js$ ]]; then
    SERIAL_INPUT+=("$INDEX" "$SPEC")
  else
    PARALLEL_INPUT+=("$INDEX" "$SPEC")
  fi
done

TEST_RC=0
if [ "${#PARALLEL_INPUT[@]}" -gt 0 ]; then
  set +e
  printf '%s\0' "${PARALLEL_INPUT[@]}" | \
    xargs -0 -r -n 2 -P "$JOBS" "$REPO/scripts/outcome-reconciler-full-api-standalone-case.sh"
  PARALLEL_RC=${PIPESTATUS[1]}
  set -e
  [ "$PARALLEL_RC" = 0 ] || TEST_RC=1
fi

for ((OFFSET = 0; OFFSET < ${#SERIAL_INPUT[@]}; OFFSET += 2)); do
  if ! "$REPO/scripts/outcome-reconciler-full-api-standalone-case.sh" \
    "${SERIAL_INPUT[$OFFSET]}" "${SERIAL_INPUT[$((OFFSET + 1))]}"; then
    TEST_RC=1
  fi
done

for ((INDEX = 1; INDEX <= ${#SPECS[@]}; INDEX += 1)); do
  CASE_LOG="$CASE_DIR/$(printf '%04d' "$INDEX").tap"
  CASE_RECEIPT="$CASE_DIR/$(printf '%04d' "$INDEX").json"
  [ -f "$CASE_LOG" ] || { echo "full API case $INDEX produced no TAP log" >&2; TEST_RC=1; continue; }
  cat "$CASE_LOG" >> "$TAP"
  if [ -z "${OUTCOME_RELEASE_API_SPEC_REGEX:-}" ]; then
    # The receipt carries the three properties the concatenated TAP cannot: that this case ran
    # under its own verified pcc* identity, that it left nothing of it behind, and that it
    # reported at least one test rather than silently running none.
    if ! CASE_FACTS="$(node -e 'const r=require(process.argv[1]);process.stdout.write(`${r.outcome} ${r.cleanup.resourcesRemaining} ${r.summary.tests} ${r.identity.verifiedBeforeMutation}`)' "$CASE_RECEIPT" 2>/dev/null)"; then
      echo "full API case $INDEX left no readable receipt" >&2
      TEST_RC=1
    else
      read -r CASE_OUTCOME CASE_REMAINING CASE_TESTS CASE_VERIFIED <<<"$CASE_FACTS"
      if [ "$CASE_OUTCOME" != PASS ] || [ "$CASE_REMAINING" != 0 ] \
        || [ "$CASE_TESTS" -lt 1 ] || [ "$CASE_VERIFIED" != true ]; then
        echo "full API case $INDEX did not leave a clean PASS receipt: $CASE_FACTS" >&2
        TEST_RC=1
      fi
    fi
  fi
done
if [ "$TEST_RC" != 0 ]; then
  # Every case ran; this is the whole list, in the order the failures happened, so a reader does
  # not have to reconstruct it from twenty minutes of interleaved parallel output.
  if [ -s "$FAILURES" ]; then
    echo "==> full-api: $(wc -l < "$FAILURES" | tr -d '[:space:]') case(s) failed, in the order they failed:" >&2
    sed 's/^/    /' "$FAILURES" >&2
  fi
  echo 'full API acceptance failed' >&2
  exit "$TEST_RC"
fi
if [ -n "${OUTCOME_RELEASE_API_SPEC_REGEX:-}" ]; then
  echo '==> full-api: selected diagnostic specs passed'
  exit 0
fi

echo '==> full-api: validate zero-skip result and publish manifest'
OUTCOME_FULL_API_STARTED_AT="$STARTED_AT" \
OUTCOME_FULL_API_PG_VERSION="$PG_VERSION" \
OUTCOME_FULL_API_MIGRATIONS="$MIGRATIONS" \
OUTCOME_FULL_API_SYSTEM_IDENTIFIER="$SYSTEM_ID" \
node "$REPO/scripts/outcome-reconciler-full-api-manifest.mjs" "$TAP" "$MANIFEST" "$CASE_DIR"
