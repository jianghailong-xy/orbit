#!/bin/bash
# server.sh build | start | down — a throwaway Orbit apiserver from this checkout on 127.0.0.1:38080, with its own
# Postgres on 127.0.0.1:55432 under /tmp/docshot-run, one account and the seeded workspace (seed.cjs).
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
W=/tmp/docshot-run
PGBIN="$(brew --prefix postgresql@16)/bin"
PORT=38080
DB="postgresql://orbit@127.0.0.1:55432/orbit?schema=public"
case "${1:-}" in
  build)
    cd "$REPO"
    npm ci --no-audit --no-fund
    npm run build -w @orbit/shared
    npm run prisma:generate -w @orbit/apiserver
    NODE_OPTIONS=--max-old-space-size=6144 npm run build -w @orbit/apiserver
    ;;
  start)
    mkdir -p "$W"
    export LC_ALL=C
    [ -d "$W/pg" ] || "$PGBIN/initdb" -D "$W/pg" -U orbit --auth=trust >/dev/null
    "$PGBIN/pg_ctl" -D "$W/pg" -o "-p 55432 -k $W -c listen_addresses=127.0.0.1" -l "$W/pg.log" -w start
    "$PGBIN/createdb" -h 127.0.0.1 -p 55432 -U orbit orbit 2>/dev/null || true
    cd "$REPO/src/apiserver"
    DATABASE_URL="$DB" node "$(node -p 'require.resolve("prisma/build/index.js")')" migrate deploy > "$W/migrate.log" 2>&1
    { echo "JWT_SECRET=$(openssl rand -base64 32)"; echo "PROVIDER_SECRET_KEY=$(openssl rand -base64 32)"; } > "$W/secrets"
    set -a; . "$W/secrets"; set +a
    DATABASE_URL="$DB" PORT=$PORT NO_COLOR=1 ORBIT_LOG_FORMAT=text CORS_ORIGINS=http://127.0.0.1 \
      PUBLIC_ORIGIN="http://127.0.0.1:$PORT" nohup node dist/main.js > "$W/api.log" 2>&1 &
    echo $! > "$W/api.pid"
    for _ in $(seq 1 240); do
      [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/auth/setup-status")" = 200 ] && break
      sleep 1
    done
    curl -sf "http://127.0.0.1:$PORT/api/auth/setup-status" >/dev/null || { tail -50 "$W/api.log"; exit 1; }
    pw=$(openssl rand -hex 16)
    curl -sf -X POST "http://127.0.0.1:$PORT/api/auth/bootstrap" -H 'content-type: application/json' \
      -d "{\"email\":\"owner@docshot.test\",\"name\":\"Baseline Reviewer\",\"password\":\"$pw\"}" >/dev/null
    printf 'DOCSHOT_EMAIL=owner@docshot.test\nDOCSHOT_PASSWORD=%s\n' "$pw" > "$W/account"
    DATABASE_URL="$DB" DOCSHOT_EMAIL=owner@docshot.test node "$REPO/.docshot/seed.cjs" "$REPO/src/apiserver/dist/prisma/prisma-client.js"
    echo "apiserver up on http://127.0.0.1:$PORT"
    ;;
  down)
    [ -f "$W/api.pid" ] && kill "$(cat "$W/api.pid")" 2>/dev/null || true
    "$PGBIN/pg_ctl" -D "$W/pg" -m fast stop 2>/dev/null || true
    ;;
  *) echo "usage: server.sh build | start | down"; exit 2 ;;
esac
