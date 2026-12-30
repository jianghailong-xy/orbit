#!/usr/bin/env bash
# For live PI session-move checks by hand (same runner and across runners, against a mock model); not part of CI.
# The stack: this checkout's apiserver on a local PostgreSQL, two runner daemons built from this checkout with Orbit's
# own PI install, and the mock model (mock-model.mjs) as the only model either PI can reach. seed.mjs registers the
# runners and run.mjs drives the moves. Made for an Orbit Cloud sandbox (root, no Docker): PostgreSQL runs as `nobody`,
# as scripts/run-pg-spec.sh does there.
#   usage: stack.sh up | register NAME TOKEN WS... | start NAME | mock | down
set -euo pipefail

HERE=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WT=$(cd "$HERE/../.." && pwd)
S=${PI_STACK_DIR:-/var/tmp/pi-move-stack}
API_PORT=${PI_STACK_API_PORT:-3791}
MOCK_PORT=${PI_STACK_MOCK_PORT:-18791}
PG_PORT=${PI_STACK_PG_PORT:-5791}
LINK_PORT=${PI_STACK_LINK_PORT:-3792}
LINK_INTERNAL_PORT=${PI_STACK_LINK_INTERNAL_PORT:-3793}
LINK_METRICS_PORT=${PI_STACK_LINK_METRICS_PORT:-3794}
mkdir -p "$S/logs" "$S/run" "$S/bin" "$S/runners"
die() { echo "stack.sh: $*" >&2; exit 1; }
wait_http() { for _ in $(seq 1 "$2"); do curl -sf -m 2 "$1" >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }

secrets() {
  # The runner link's signing key (ed25519; the gateway holds its public half) and the gateway's token, as
  # scripts/task-fork-drill/run.mjs makes them.
  [ -f "$S/link.pem" ] || (umask 077; openssl genpkey -algorithm ed25519 -out "$S/link.pem")
  [ -f "$S/secrets.env" ] || (umask 077; printf 'JWT_SECRET=%s\nPROVIDER_SECRET_KEY=%s\nLINK_GATEWAY_TOKEN=%s\n' \
    "$(openssl rand -hex 32)" "$(openssl rand -base64 32)" "$(openssl rand -hex 24)" > "$S/secrets.env")
  set -a; . "$S/secrets.env"; set +a
  LINK_SIGNING_KEY=$(base64 -w0 < "$S/link.pem")
  LINK_PUBLIC_KEY=$(openssl pkey -in "$S/link.pem" -pubout | base64 -w0)
}

cmd_up() {
  secrets
  local db_url="postgresql://orbit@127.0.0.1:$PG_PORT/orbit"
  # PostgreSQL, fresh, as nobody (initdb refuses root).
  rm -rf "$S/pg"; mkdir -p "$S/pg"; chown nobody "$S/pg"
  (cd "$S/pg" && runuser -u nobody -- initdb -D "$S/pg/data" -U orbit --auth=trust -E UTF8 >/dev/null)
  (cd "$S/pg" && runuser -u nobody -- pg_ctl -D "$S/pg/data" -l "$S/pg/server.log" -o "-p $PG_PORT -k $S/pg -h 127.0.0.1" -w start >/dev/null)
  psql -h 127.0.0.1 -p "$PG_PORT" -U orbit -d postgres -qc 'create database orbit' >/dev/null
  (cd "$WT/src/apiserver" && DATABASE_URL="$db_url" npx prisma migrate deploy) > "$S/logs/migrate.log" 2>&1 \
    || { tail -20 "$S/logs/migrate.log"; die "migrate deploy failed"; }
  # The apiserver, built from this checkout.
  [ -f "$WT/src/apiserver/dist/main.js" ] || (cd "$WT/src/apiserver" && npm run build > "$S/logs/build-api.log" 2>&1) \
    || { tail -20 "$S/logs/build-api.log"; die "apiserver build failed"; }
  (cd "$WT/src/apiserver" && env -i PATH="$PATH" HOME="$S" LANG=C.UTF-8 TZ=UTC DATABASE_URL="$db_url" PORT="$API_PORT" \
    JWT_SECRET="$JWT_SECRET" PROVIDER_SECRET_KEY="$PROVIDER_SECRET_KEY" PUBLIC_ORIGIN="http://127.0.0.1:$API_PORT" \
    RUNNER_LINK_SIGNING_KEY="$LINK_SIGNING_KEY" RUNNER_LINK_URL="ws://127.0.0.1:$LINK_PORT" \
    RUNNER_LINK_GATEWAY_TOKEN="$LINK_GATEWAY_TOKEN" RUNNER_LINK_INTERNAL_PORT="$LINK_INTERNAL_PORT" \
    MODEL_CATALOG_URL=http://127.0.0.1:9/models.json \
    setsid -f node --max-old-space-size=2048 dist/main.js >> "$S/logs/apiserver.log" 2>&1 < /dev/null)
  wait_http "http://127.0.0.1:$API_PORT/api/health" 240 || { tail -30 "$S/logs/apiserver.log"; die "apiserver did not come up"; }
  # The runner link's gateway, built from this checkout.
  (cd "$WT/src/link-gateway" && CGO_ENABLED=0 go build -o "$S/bin/link-gateway" .) > "$S/logs/build-gateway.log" 2>&1 \
    || { tail -20 "$S/logs/build-gateway.log"; die "link gateway build failed"; }
  env -i PATH="$PATH" LINK_LISTEN_ADDR="127.0.0.1:$LINK_PORT" LINK_METRICS_ADDR="127.0.0.1:$LINK_METRICS_PORT" LINK_TLS_MODE=off \
    LINK_API_URL="http://127.0.0.1:$API_PORT" LINK_GATEWAY_TOKEN="$LINK_GATEWAY_TOKEN" LINK_PUBLIC_KEYS="$LINK_PUBLIC_KEY" \
    LINK_INTERNAL_API_URLS="http://127.0.0.1:$LINK_INTERNAL_PORT" \
    setsid -f "$S/bin/link-gateway" >> "$S/logs/link-gateway.log" 2>&1 < /dev/null
  wait_http "http://127.0.0.1:$LINK_METRICS_PORT/healthz" 60 || { tail -30 "$S/logs/link-gateway.log"; die "link gateway did not come up"; }
  cmd_mock
  # The runner, built from this checkout.
  local sha; sha=$(cat "$WT/SOURCE_SHA" 2>/dev/null || git -C "$WT" rev-parse HEAD)
  (cd "$WT/src/runner-go" && CGO_ENABLED=0 go build -trimpath -buildvcs=false \
    -ldflags "-X main.version=0.0.0-pimove -X main.sourceSHA=$sha" -o "$S/bin/orbit" .) > "$S/logs/build-runner.log" 2>&1 \
    || { tail -20 "$S/logs/build-runner.log"; die "runner build failed"; }
  printf 'PI_STACK_API=http://127.0.0.1:%s/api\nPI_STACK_SHA=%s\nPI_STACK_MOCK=http://127.0.0.1:%s\n' "$API_PORT" "$sha" "$MOCK_PORT" > "$S/stack.env"
  echo "stack up: apiserver :$API_PORT, mock model :$MOCK_PORT, postgres :$PG_PORT, commit $sha"
}

# Runs a command as runner NAME: its own HOME and ORBIT_HOME, and a PI configuration whose one provider is the mock.
runner_env() {
  local R=$S/runners/$1; shift
  env -i PATH="$PATH" HOME="$R/userhome" LANG=C.UTF-8 ORBIT_HOME="$R/home" ORBIT_NO_SELFUPDATE=1 TMPDIR="$R/tmp" \
    GIT_CONFIG_NOSYSTEM=1 "$@"
}

runner_prepare() {
  local name=$1 R=$S/runners/$1
  mkdir -p "$R/home" "$R/userhome/.pi/agent" "$R/tmp"
  chmod 700 "$R/home" "$R/userhome"
  printf '{"providers":{"mock":{"api":"anthropic-messages","baseUrl":"http://127.0.0.1:%s","apiKey":"mock-key-not-a-secret","models":[{"id":"mock-model"}]}}}\n' \
    "$MOCK_PORT" > "$R/userhome/.pi/agent/models.json"
  printf '{"defaultProvider":"mock","defaultModel":"mock-model"}\n' > "$R/userhome/.pi/agent/settings.json"
  for ws in "${@:2}"; do  # a git repo per workspace
    local w=$R/work/$ws g="runner_env $name git"
    [ -d "$w/.git" ] && continue
    mkdir -p "$w"; $g -C "$w" init -q -b main
    $g -C "$w" -c user.name=pimove -c user.email=pimove@stack.test commit -q --allow-empty -m init
  done
}

cmd_register() {  # register NAME TOKEN WORKSPACES...
  local name=$1 token=$2; shift 2
  runner_prepare "$name" "$@"
  runner_env "$name" "$S/bin/orbit" register --server "http://127.0.0.1:$API_PORT" --token "$token" --name "$name" \
    --workdir "$S/runners/$name/work/$1" --no-service --force > "$S/logs/register-$name.log" 2>&1 \
    || { cat "$S/logs/register-$name.log"; die "register $name failed"; }
}

cmd_start() {
  local name=$1
  runner_env "$name" setsid -f "$S/bin/orbit" run >> "$S/logs/runner-$name.log" 2>&1 < /dev/null
  echo "runner $name started"
}

# (Re)starts the mock model with an empty request log. Run from this script, whose command line names no mock, so the
# pkill cannot match the shell that asked for it.
cmd_mock() {
  pkill -f "[m]ock-model[.]mjs $MOCK_PORT" || true
  sleep 1
  rm -f "$S/logs/mock-model.jsonl"
  setsid -f node "$HERE/mock-model.mjs" "$MOCK_PORT" "$S/logs/mock-model.jsonl" >> "$S/logs/mock-model.log" 2>&1 < /dev/null
  sleep 1
}

cmd_down() {
  pkill -f "$S/bin/orbit run" || true
  pkill -f "[m]ock-model[.]mjs $MOCK_PORT" || true
  pkill -f "dist/main.js" || true
  pkill -f "$S/bin/link-gateway" || true
  [ -d "$S/pg/data" ] && (cd "$S/pg" && runuser -u nobody -- pg_ctl -D "$S/pg/data" -m fast stop >/dev/null) || true
  echo "stack down"
}

case "${1:-}" in
  up) cmd_up ;;
  register) shift; cmd_register "$@" ;;
  start) cmd_start "$2" ;;
  mock) cmd_mock ;;
  down) cmd_down ;;
  *) echo "usage: $0 up | register NAME TOKEN WS... | start NAME | mock | down" >&2; exit 2 ;;
esac
