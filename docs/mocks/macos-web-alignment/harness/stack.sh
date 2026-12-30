#!/usr/bin/env bash
# A throwaway real apiserver for the alignment board: its own PostgreSQL, every migration, the
# apiserver from `src/apiserver/dist`, then the seed (seed.mjs) once the server answers.
#
#   PORT=<api port> PG_PORT=<pg port> bash stack.sh          # Linux host: postgres in Docker
#   PG_MODE=native PORT=3000 PG_PORT=5432 bash stack.sh      # macOS CI: postgres from Homebrew
#
# Build first (repo root): `npm ci`, `npm run build -w @orbit/shared`,
# `npm run prisma:generate -w @orbit/apiserver`, `npm run build -w @orbit/apiserver`.
# It runs in the foreground until killed; the EXIT trap removes the database. The seed writes
# `$OUT/seed.json` (ids and the owner's credentials) for the shooters.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
PORT="${PORT:?PORT}"
PG_PORT="${PG_PORT:?PG_PORT}"
PG_MODE="${PG_MODE:-docker}"
OUT="${OUT:-$HERE/out}"
mkdir -p "$OUT"
NAME="mwa-pg-$PG_PORT"
DATABASE_URL="postgresql://orbit:orbit@127.0.0.1:$PG_PORT/orbit?schema=public"

cleanup() {
  [ -n "${API_PID:-}" ] && kill "$API_PID" 2>/dev/null
  [ -n "${KEEPER:-}" ] && kill "$KEEPER" 2>/dev/null
  if [ "$PG_MODE" = docker ]; then docker rm -f "$NAME" >/dev/null 2>&1; fi
  if [ "$PG_MODE" = native ] && [ -n "${PGDATA_DIR:-}" ]; then pg_ctl -D "$PGDATA_DIR" stop -m fast >/dev/null 2>&1; fi
}
trap cleanup EXIT

if [ "$PG_MODE" = docker ]; then
  docker rm -f "$NAME" >/dev/null 2>&1
  docker run -d --name "$NAME" -e POSTGRES_USER=orbit -e POSTGRES_PASSWORD=orbit -e POSTGRES_DB=orbit \
    -p "127.0.0.1:$PG_PORT:5432" postgres:16-alpine -c jit=off >/dev/null || exit 1
  for i in $(seq 1 60); do docker exec "$NAME" pg_isready -U orbit >/dev/null 2>&1 && break; sleep 1; done
else
  PGDATA_DIR="$(mktemp -d)/pg"
  initdb -D "$PGDATA_DIR" -U orbit --auth=trust >/dev/null || exit 1
  pg_ctl -D "$PGDATA_DIR" -o "-p $PG_PORT -c jit=off" -l "$OUT/postgres.log" start >/dev/null || exit 1
  for i in $(seq 1 60); do pg_isready -h 127.0.0.1 -p "$PG_PORT" >/dev/null 2>&1 && break; sleep 1; done
  createdb -h 127.0.0.1 -p "$PG_PORT" -U orbit orbit || exit 1
fi
echo "==> postgres on $PG_PORT"

cd "$ROOT/src/apiserver"
DATABASE_URL="$DATABASE_URL" npx prisma migrate deploy > "$OUT/migrate.log" 2>&1 \
  || { tail -30 "$OUT/migrate.log"; exit 1; }
echo "==> migrated ($(grep -c 'Applying migration' "$OUT/migrate.log") migrations)"

export DATABASE_URL PORT
export JWT_SECRET="mwa-board-jwt-secret-not-a-real-one-0123456789"
export PROVIDER_SECRET_KEY="mwa-board-provider-secret-not-real-0123456789"
export PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-http://127.0.0.1:$PORT}"
export CORS_ORIGINS="${CORS_ORIGINS:-$PUBLIC_ORIGIN}"
export ACCESS_TOKEN_TTL=30d
export ORBIT_LOG_FORMAT=text
unset ORBIT_WIKI ORBIT_WATCHES # an Orbit session exports them as "off", and the seed writes wiki pages and watches
export ORBIT_DRIVE_ENABLED=true
export ORBIT_DRIVE_DIR="${ORBIT_DRIVE_DIR:-$OUT/drive-files}"
mkdir -p "$ORBIT_DRIVE_DIR"
node dist/main.js > "$OUT/apiserver.log" 2>&1 &
API_PID=$!
for i in $(seq 1 120); do
  curl -fs -o /dev/null "http://127.0.0.1:$PORT/api/auth/methods" && break
  curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" 2>/dev/null | grep -q 200 && break
  kill -0 "$API_PID" 2>/dev/null || { echo "apiserver died:"; tail -40 "$OUT/apiserver.log"; exit 1; }
  sleep 1
done
echo "==> apiserver on $PORT (pid $API_PID)"

if [ "${SKIP_SEED:-}" != 1 ]; then
  # SEED_CLOCK (UTC, `date` format MMDDhhmmCCYY.ss): the host's clock is set to it just before the seed, so the
  # seeded dates and times read the same in every run (the parity check, ../parity). Needs sudo; run.sh puts the
  # clock back when it ends.
  if [ -n "${SEED_CLOCK:-}" ]; then
    sudo systemsetup -setusingnetworktime off > /dev/null 2>&1 || true
    sudo date -u "$SEED_CLOCK" > /dev/null || { echo "could not set the clock to $SEED_CLOCK"; exit 1; }
    echo "==> clock set to $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  fi
  DATABASE_URL="$DATABASE_URL" API="http://127.0.0.1:$PORT" OUT="$OUT" node "$HERE/seed.mjs" \
    || { echo "seed failed"; exit 1; }
  echo "==> seeded: $OUT/seed.json"
fi
DATABASE_URL="$DATABASE_URL" node "$HERE/keep-online.mjs" > "$OUT/keep-online.log" 2>&1 &
KEEPER=$!
touch "$OUT/.ready"
wait "$API_PID"
