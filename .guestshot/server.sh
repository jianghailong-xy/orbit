#!/bin/bash
# TEMPORARY evidence probe (task 3504rqYd0etdB6vBq0Sby, never merged). server.sh build | start | down — a throwaway
# Orbit apiserver from this checkout on 127.0.0.1:38080, its own Postgres on 127.0.0.1:55432 and a DeepSeek stub on
# 127.0.0.1:38090, under /tmp/guestshot-run; `start` also seeds the owner, the guest and two shared sessions (seed.cjs).
set -euo pipefail
H=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$H/.." && pwd)
W=/tmp/guestshot-run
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
    if [ ! -d "$W/pg" ]; then LC_ALL=C "$PGBIN/initdb" -D "$W/pg" -U orbit --auth=trust >/dev/null; fi
    if ! "$PGBIN/pg_ctl" -D "$W/pg" status >/dev/null 2>&1; then
      LC_ALL=C "$PGBIN/pg_ctl" -D "$W/pg" -o "-p 55432 -k $W -c listen_addresses=127.0.0.1" -l "$W/pg.log" -w start
      "$PGBIN/createdb" -h 127.0.0.1 -p 55432 -U orbit orbit 2>/dev/null || true
    fi
    python3 -u "$H/deepseek.py" 38090 "$W/deepseek.log" > "$W/deepseek.out" 2>&1 &
    echo $! > "$W/deepseek.pid"
    cd "$REPO/src/apiserver"
    DATABASE_URL="$DB" node "$(node -p 'require.resolve("prisma/build/index.js")')" migrate deploy > "$W/migrate.log" 2>&1
    [ -f "$W/secrets" ] || { echo "JWT_SECRET=$(openssl rand -base64 32)"; echo "PROVIDER_SECRET_KEY=$(openssl rand -base64 32)"; } > "$W/secrets"
    set -a; . "$W/secrets"; set +a
    DATABASE_URL="$DB" PORT=$PORT NO_COLOR=1 ORBIT_LOG_FORMAT=text CORS_ORIGINS=http://127.0.0.1 \
      PUBLIC_ORIGIN="http://127.0.0.1:$PORT" DEEPSEEK_API_KEY=stub-key DEEPSEEK_BASE_URL=http://127.0.0.1:38090 \
      nohup node dist/main.js > "$W/api.log" 2>&1 &
    echo $! > "$W/api.pid"
    for _ in $(seq 1 240); do
      [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/auth/setup-status")" = 200 ] && break
      sleep 1
    done
    curl -sf "http://127.0.0.1:$PORT/api/auth/setup-status" >/dev/null || { tail -80 "$W/api.log"; exit 1; }
    if [ ! -f "$W/account" ]; then
      pw=$(openssl rand -hex 16)
      curl -sf -X POST "http://127.0.0.1:$PORT/api/auth/bootstrap" -H 'content-type: application/json' \
        -d "{\"email\":\"lin@guestshot.test\",\"name\":\"Lin Wei\",\"password\":\"$pw\"}" >/dev/null
      DATABASE_URL="$DB" node "$H/seed.cjs" "$REPO/src/apiserver" > "$W/seed.env"
      { printf 'GUEST_EMAIL=ravi@guestshot.test\nGUEST_PASSWORD=%s\n' "$pw"; cat "$W/seed.env"; } > "$W/account"
    fi
    cat "$W/account" | grep -v PASSWORD
    echo "apiserver up on http://127.0.0.1:$PORT"
    ;;
  down)
    [ -f "$W/api.pid" ] && kill "$(cat "$W/api.pid")" 2>/dev/null || true
    [ -f "$W/deepseek.pid" ] && kill "$(cat "$W/deepseek.pid")" 2>/dev/null || true
    sleep 2
    "$PGBIN/pg_ctl" -D "$W/pg" -m fast stop 2>/dev/null || true
    ;;
  *) echo "usage: server.sh build | start | down"; exit 2 ;;
esac
