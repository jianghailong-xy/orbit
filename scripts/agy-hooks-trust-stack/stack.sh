#!/usr/bin/env bash
# The isolated stack for the hooks-trust walkthrough (docs/antigravity-runtime-contract.md §3.7). Loopback only.
# It is scripts/kimi-accounts-stack/stack.sh (postgres on tmpfs, this checkout's web, a runner in a private mount
# namespace with /root hidden) under its own directory, ports and container, with three differences: the apiserver
# is started here with the runner link switched on and this checkout's link gateway beside it (plain ws on loopback,
# as scripts/permission-mode-pick-stack does), the runner's PATH holds the installed `agy` instead of a fake kimi,
# and a scripted Gemini (mock-gemini.mjs) is the only model. Nothing reads the owner's engines, sign-ins or settings.
#
# usage: stack.sh up | down | clean | start-user <name> | kimi-stack <args…>
set -euo pipefail

HERE=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WT=$(git -C "$HERE" rev-parse --show-toplevel)
# Short on purpose: a session's job socket is <dir>/runners/<name>/home/runs/<uuid>/bg.sock, at most 100 bytes.
export KIMI_STACK_DIR=${AGY_TRUST_STACK_DIR:-/var/tmp/agy-trust-stack}
export KIMI_STACK_PG=agy-hooks-trust-stack-pg
export KIMI_STACK_PG_PORT=${AGY_TRUST_PG_PORT:-5767}
export KIMI_STACK_API_PORT=${AGY_TRUST_API_PORT:-3767}
export KIMI_STACK_WEB_PORT=${AGY_TRUST_WEB_PORT:-4767}
GEMINI_PORT=${AGY_TRUST_GEMINI_PORT:-18767}
LINK_PORT=${AGY_TRUST_LINK_PORT:-18768}
LINK_INTERNAL_PORT=${AGY_TRUST_LINK_INTERNAL_PORT:-18769}
LINK_METRICS_PORT=${AGY_TRUST_LINK_METRICS_PORT:-18770}
S=$KIMI_STACK_DIR
KIMI=$HERE/../kimi-accounts-stack/stack.sh

alive() { [ -f "$S/run/$1.pid" ] && kill -0 "$(cat "$S/run/$1.pid")" 2>/dev/null; }
listening() {  # listening NAME PORT SECONDS: waits for the port and records who listens on it
  local pid=""
  for _ in $(seq 1 "$3"); do
    pid=$(ss -ltnpH "sport = :$2" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)
    [ -n "$pid" ] && break
    sleep 1
  done
  [ -n "$pid" ] || { tail -20 "$S/logs/$1.log" >&2; echo "stack.sh: $1 did not listen on $2" >&2; exit 1; }
  echo "$pid" > "$S/run/$1.pid"; echo "$1 pid $pid on 127.0.0.1:$2"
}

case "${1:-}" in
  up)
    mkdir -p "$S/bin" "$S/runner-path" "$S/logs" "$S/run"
    ver=$(node -p "require('$WT/package.json').version")
    (cd "$WT/src/apiserver" && npm run build) > "$S/logs/build-apiserver.log" 2>&1 || { tail -20 "$S/logs/build-apiserver.log"; exit 1; }
    (cd "$WT/src/runner-go" && CGO_ENABLED=0 go build -trimpath -buildvcs=false \
      -ldflags "-s -w -X main.version=$ver -X main.sourceSHA=$(git -C "$WT" rev-parse HEAD)" -o "$S/bin/orbit" .)
    agy=$(command -v agy) || { echo "stack.sh: agy is not installed" >&2; exit 1; }
    install -m 755 "$agy" "$S/runner-path/agy"
    printf '127.0.0.1\tlocalhost\n::1\tlocalhost\n' > "$S/hosts"
    echo "runner $("$S/bin/orbit" --version), agy $("$S/runner-path/agy" --version | head -1)"
    (cd "$WT/src/link-gateway" && CGO_ENABLED=0 go build -trimpath -buildvcs=false -o "$S/bin/link-gateway" .)
    "$KIMI" db
    # The runner link's signing key and the gateway's secret, made once per stack.
    if [ ! -f "$S/link.env" ]; then
      openssl genpkey -algorithm ed25519 -out "$S/link-key.pem" 2>/dev/null
      (umask 077; printf 'RUNNER_LINK_SIGNING_KEY=%s\nLINK_PUBLIC_KEYS=%s\nRUNNER_LINK_GATEWAY_TOKEN=%s\n' \
        "$(base64 -w0 "$S/link-key.pem")" "$(openssl pkey -in "$S/link-key.pem" -pubout | base64 -w0)" "$(openssl rand -hex 24)" > "$S/link.env")
      rm -f "$S/link-key.pem"
    fi
    set -a; . "$S/secrets.env"; . "$S/link.env"; set +a
    if ! alive api; then
      (cd "$WT/src/apiserver" && env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$S" LANG=C.UTF-8 NODE_ENV=production \
        DATABASE_URL="postgresql://orbit:$PG_PASSWORD@127.0.0.1:$KIMI_STACK_PG_PORT/orbit" PORT="$KIMI_STACK_API_PORT" \
        JWT_SECRET="$JWT_SECRET" PROVIDER_SECRET_KEY="$PROVIDER_SECRET_KEY" \
        PUBLIC_ORIGIN="http://127.0.0.1:$KIMI_STACK_WEB_PORT" CORS_ORIGINS="http://127.0.0.1:$KIMI_STACK_WEB_PORT" \
        MODEL_CATALOG_URL=http://127.0.0.1:9/models.json \
        RUNNER_LINK_SIGNING_KEY="$RUNNER_LINK_SIGNING_KEY" RUNNER_LINK_URL="ws://127.0.0.1:$LINK_PORT" \
        RUNNER_LINK_GATEWAY_TOKEN="$RUNNER_LINK_GATEWAY_TOKEN" RUNNER_LINK_INTERNAL_PORT="$LINK_INTERNAL_PORT" \
        setsid -f node --max-old-space-size=1536 --require "$WT/src/android/scripts/a11-stack/loopback-only.cjs" dist/main.js \
        >> "$S/logs/api.log" 2>&1 < /dev/null)
      listening api "$KIMI_STACK_API_PORT" 240
    fi
    if ! alive link-gateway; then
      setsid -f env -i PATH=/usr/bin:/bin LINK_LISTEN_ADDR="127.0.0.1:$LINK_PORT" LINK_METRICS_ADDR="127.0.0.1:$LINK_METRICS_PORT" \
        LINK_TLS_MODE=off LINK_API_URL="http://127.0.0.1:$KIMI_STACK_API_PORT" LINK_GATEWAY_TOKEN="$RUNNER_LINK_GATEWAY_TOKEN" \
        LINK_PUBLIC_KEYS="$LINK_PUBLIC_KEYS" LINK_INTERNAL_API_URLS="http://127.0.0.1:$LINK_INTERNAL_PORT" \
        "$S/bin/link-gateway" >> "$S/logs/link-gateway.log" 2>&1 < /dev/null
      listening link-gateway "$LINK_PORT" 60
    fi
    "$KIMI" web
    if ! alive mock-gemini; then
      setsid -f env -i PATH=/usr/local/bin:/usr/bin:/bin node "$HERE/mock-gemini.mjs" "$GEMINI_PORT" "$S/logs/mock-gemini.jsonl" \
        >> "$S/logs/mock-gemini.log" 2>&1 < /dev/null
      listening mock-gemini "$GEMINI_PORT" 20
    fi
    ;;
  down)
    "$KIMI" down
    for n in link-gateway mock-gemini; do
      if alive "$n"; then kill "$(cat "$S/run/$n.pid")" 2>/dev/null || true; fi
      rm -f "$S/run/$n.pid"
    done
    ;;
  clean)  # the database goes, and so does what was seeded into it: the owner's sign-in, the runners, the shots
    "$HERE/stack.sh" down; "$KIMI" clean
    rm -rf "$S/accounts.json" "$S/seed.json" "$S/runners" "$S/shots"
    ;;
  start-user)  # start-user NAME: a registered runner as the unprivileged user `nobody`, which is how most runners run
    name=$2; R=$S/runners/$name
    chown -R nobody:nogroup "$R"
    # Its namespace gets a null device of its own, mode 0666: on a host whose /dev/null is not world-writable (the
    # one this was written on had it 0600 root), nothing an unprivileged user runs can open it, agy included.
    [ -e "$S/dev-null" ] || mknod -m 666 "$S/dev-null" c 1 3
    "$KIMI" exec "$name" sh -c 'mount --bind "$1" /dev/null && shift && exec setsid -f setpriv --reuid=nobody --regid=nogroup --clear-groups "$@"' \
      sh "$S/dev-null" "$S/bin/orbit" run >> "$S/logs/runner-$name.log" 2>&1 < /dev/zero
    pid=""
    for _ in $(seq 1 20); do
      pid=$(pgrep -f "^$S/bin/orbit run" | while read -r p; do
        [ "$(tr '\0' '\n' < "/proc/$p/environ" 2>/dev/null | grep -c "^ORBIT_HOME=$R/home$")" = 1 ] && echo "$p"; done | head -1)
      [ -n "$pid" ] && break; sleep 0.5
    done
    [ -n "$pid" ] || { echo "stack.sh: runner $name did not start" >&2; exit 1; }
    echo "$pid" > "$S/run/runner-$name.pid"; echo "runner $name pid $pid (uid $(stat -c %u "/proc/$pid"))"
    ;;
  kimi-stack) shift; "$KIMI" "$@" ;;
  *) echo "usage: $0 up|down|clean|start-user <name>|kimi-stack <args…>" >&2; exit 2 ;;
esac
