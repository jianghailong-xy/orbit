#!/usr/bin/env bash
# Isolated Orbit server stack for task A11 (Android Tasks & Projects) — loopback only, no production data.
#   source : git archive of d621e29aa (src/apiserver tree c0aa1a79…, src/shared tree de5d9067…) into $S/src
#   deps   : node_modules hard-linked (cp -al) from a worktree whose package-lock.json is byte-identical;
#            @prisma/client is a private copy and the client is generated from THIS schema
#   db     : postgres:16-alpine "a11-stack-pg" on 127.0.0.1:5711, data on tmpfs (gone when the container stops)
#   api    : node dist/main.js on 127.0.0.1:3711, serves /api directly (app.setGlobalPrefix('api'))
#   runner : the d621e29aa Go runner, ORBIT_HOME=$S/runner-home, HOME=$S/runner-userhome, no real engines on PATH
# Every process starts under `env -i` so nothing from the calling Orbit session (ORBIT_HOME, ORBIT_SESSION_ID,
# CLAUDE_CONFIG_DIR, …) or any provider credential leaks into the stack.
#
# Run it from the repository checkout (src/android/scripts/a11-stack/setup.sh): it installs itself, the node
# helpers and the fake engine into the stack directory. Overrides (the same for every command and helper):
#   A11_STACK_DIR (/var/tmp/a11-stack)  A11_STACK_API_PORT (3711)  A11_STACK_PG_PORT (5711)
#   A11_STACK_PG_CONTAINER (a11-stack-pg)  A11_STACK_LINK_PORT / _LINK_INTERNAL_PORT / _LINK_METRICS_PORT (API_PORT+100/+200/+300)  NM_SRC (a checkout with node_modules from the same lockfile; found if unset)
#   A11_STACK_REV + A11_STACK_API_TREE + A11_STACK_SHARED_TREE + A11_STACK_LOCK_SHA256 (another server version; all four)
#
# usage: setup.sh build | db | start | stop | seed | status | reset | clean | verify | snapshot | stuck | unstick
#        (register <token>: used by seed)
#   reset = stop + wipe runner state and sandbox repo + db (fresh tmpfs database, migrations) + start
#           + seed (seed.mjs, then seed-blocker.mjs; both through the real API, ids into seed.json)
#   stop  = stop runner + apiserver (Postgres keeps running, data kept); clean = everything incl. container
#   verify = node verify.mjs (capability checks) | snapshot = node snapshot.mjs (refresh seed.json finalState)
# helper: node $S/api.mjs METHOD PATH [json] [--as owner|member]
set -euo pipefail

HERE=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# Another server version (A11b ran main's): set all four, and each is still checked against what `build` archives.
REV=${A11_STACK_REV:-d621e29aaa0178ecf6656c56656b79936539915d}
WANT_API_TREE=${A11_STACK_API_TREE:-c0aa1a79ded9d330c38acfb668e746e80d768b1b}
WANT_SHARED_TREE=${A11_STACK_SHARED_TREE:-de5d906751a4f57018c24f30c6ef0bca61ddf911}
WANT_LOCK_SHA256=${A11_STACK_LOCK_SHA256:-1cbd66c8623d8d7fbd9499ed7607efba173bb578ff0877eda2c7dc12feff7836}

S=$(realpath -m "${A11_STACK_DIR:-/var/tmp/a11-stack}")
SRC=$S/src
LOG=$S/logs
PG=${A11_STACK_PG_CONTAINER:-a11-stack-pg}
PG_PORT=${A11_STACK_PG_PORT:-5711}
API_PORT=${A11_STACK_API_PORT:-3711}
# The runner link (a server from 2026-11 on): runners work only over it, through a link gateway beside the apiserver.
LINK_PORT=${A11_STACK_LINK_PORT:-$((API_PORT + 100))}            # the gateway's runner port (plain ws://, loopback)
LINK_INTERNAL_PORT=${A11_STACK_LINK_INTERNAL_PORT:-$((API_PORT + 200))}  # the apiserver's internal listener for the gateway
LINK_METRICS_PORT=${A11_STACK_LINK_METRICS_PORT:-$((API_PORT + 300))}
API=http://127.0.0.1:$API_PORT/api
BASE_PATH=/usr/local/bin:/usr/bin:/bin
RUNNER_HOME=$S/runner-home          # ORBIT_HOME of the stack's runner
RUNNER_USERHOME=$S/runner-userhome  # HOME of the stack's runner (no ~/.claude, ~/.codex, …)
RUNNER_WORK=$S/runner-work          # the runner's workspace (a throwaway git repo)
RUNNER_ORIGIN=$S/runner-origin.git  # its "origin": a local bare repo
RUNNER_BIN=$S/bin
# no /usr/local/bin (codex) and no /root/.local/bin (claude, agy): the only engine the runner can find is ours
RUNNER_PATH=$S/runner-path:/usr/bin:/bin
# what prepare() copies from the checkout into $S (the fake engine goes to $S/runner-path/claude)
INSTALLED=(setup.sh lib.mjs api.mjs seed.mjs seed-blocker.mjs seed-start.mjs seed-close.mjs seed-stuck.mjs verify.mjs snapshot.mjs loopback-only.cjs)

die() { echo "setup.sh: $*" >&2; exit 1; }
pid_alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

case "$S/" in /root/*) die "A11_STACK_DIR=$S: the runner hides /root behind a tmpfs, so the stack cannot live there" ;; esac
# `clean` removes fixed paths under $S (bin, src, …): only ever in a directory this script made.
[ -e "$S/.a11-stack" ] || [ -z "$(ls -A "$S" 2>/dev/null)" ] || die "$S is not empty and was not made by this script"

# The stack directory, and (when run from the checkout) this script, the node helpers and the fake engine in it:
# the runner cannot see /root, where checkouts live, and seed.mjs calls $S/setup.sh. Each file is replaced by a
# rename, so a copy that is running (bash reads a script as it goes) keeps reading its own.
install_file() {  # install_file MODE SRC DEST
  cmp -s "$2" "$3" || { install -m "$1" "$2" "$3.new" && mv -f "$3.new" "$3"; }
}
prepare() {
  mkdir -p "$LOG"; touch "$S/.a11-stack"
  [ "$HERE" = "$S" ] && return
  mkdir -p "$S/runner-path"
  local f
  for f in "${INSTALLED[@]}"; do install_file "$([ "$f" = setup.sh ] && echo 755 || echo 644)" "$HERE/$f" "$S/$f"; done
  install_file 755 "$HERE/fake-claude" "$S/runner-path/claude"
  # the fake engine marks a failing task IN_PROGRESS through the runner's own CLI, found on the same PATH
  ln -sfn "$RUNNER_BIN/orbit" "$S/runner-path/orbit"
}

# The repository the scripts are checked out from: git archive reads the fixed revision from its object store.
repo() {
  local wt=${A11_STACK_REPO:-}
  [ -n "$wt" ] || wt=$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null) || die "build runs from the repository checkout (or set A11_STACK_REPO)"
  echo "$wt"
}

verify_trees() {
  local a s
  a=$(git -C "$WT" rev-parse "$REV:src/apiserver"); s=$(git -C "$WT" rev-parse "$REV:src/shared")
  [ "$a" = "$WANT_API_TREE" ] || die "src/apiserver tree at $REV is $a, want $WANT_API_TREE"
  [ "$s" = "$WANT_SHARED_TREE" ] || die "src/shared tree at $REV is $s, want $WANT_SHARED_TREE"
  echo "trees ok: $REV src/apiserver=$a src/shared=$s"
}

# A checkout whose node_modules are a plain install (npm ci) of this very lockfile; they are hard-linked, never
# written. Plain means no absolute symlinks (they would escape the copy) and no Prisma client under src/apiserver
# (only the root one is made private before `prisma generate`; overlay-style worktrees have both). The installed
# graph must satisfy the lockfile (the repo's own checker at $REV; reads only).
nm_src_ok() {
  [ -f "$1/package-lock.json" ] && [ -d "$1/node_modules" ] && [ ! -L "$1/node_modules" ] \
    && [ -d "$1/src/apiserver/node_modules" ] && [ ! -L "$1/src/apiserver/node_modules" ] \
    && [ ! -e "$1/src/apiserver/node_modules/.prisma" ] && [ ! -e "$1/src/apiserver/node_modules/@prisma" ] \
    && [ "$(sha256sum < "$1/package-lock.json" | cut -d' ' -f1)" = "$WANT_LOCK_SHA256" ] \
    && [ -z "$(find "$1/node_modules" "$1/src/apiserver/node_modules" -type l -lname '/*' -print -quit)" ] \
    && node "$SRC/scripts/worktree-dependencies.mjs" "$SRC" "$1" 2>/dev/null
}
find_nm_src() {
  local d
  while read -r d; do nm_src_ok "$d" && { echo "$d"; return 0; }; done \
    < <(git -C "$WT" worktree list --porcelain | sed -n 's/^worktree //p')
  return 1
}

cmd_build() {
  WT=$(repo)
  verify_trees
  [ "$(git -C "$WT" show "$REV:package-lock.json" | sha256sum | cut -d' ' -f1)" = "$WANT_LOCK_SHA256" ] || die "lockfile changed"
  rm -rf "$SRC"; mkdir -p "$SRC"
  # docs/help, where a server has it: the apiserver reads its help library from there at boot and does not listen without it.
  local help=(); git -C "$WT" cat-file -e "$REV:docs/help" 2>/dev/null && help=(docs/help)
  git -C "$WT" archive "$REV" package.json package-lock.json tsconfig.base.json src/shared src/apiserver \
    scripts/worktree-dependencies.mjs "${help[@]}" | tar -x -C "$SRC"
  git -C "$WT" rev-parse "$REV^{commit}" > "$S/SOURCE_SHA"
  if [ -n "${NM_SRC:-}" ]; then
    nm_src_ok "$NM_SRC" || die "NM_SRC=$NM_SRC: no node_modules installed from lockfile $WANT_LOCK_SHA256"
  else
    NM_SRC=$(find_nm_src) || die "no worktree of $WT has node_modules installed from lockfile $WANT_LOCK_SHA256 (npm ci in one, or set NM_SRC)"
  fi
  echo "node_modules from $NM_SRC"
  cp -al "$NM_SRC/node_modules" "$SRC/node_modules"
  cp -al "$NM_SRC/src/apiserver/node_modules" "$SRC/src/apiserver/node_modules"
  # private Prisma client: never generate into inodes shared with another tree
  rm -rf "$SRC/node_modules/@prisma/client" "$SRC/node_modules/.prisma"
  cp -r "$NM_SRC/node_modules/@prisma/client" "$SRC/node_modules/@prisma/client"
  local abs; abs=$(find "$SRC/node_modules" "$SRC/src/apiserver/node_modules" -type l -lname '/*' | head -5)
  [ -z "$abs" ] || die "absolute symlinks would escape the tree: $abs"
  (cd "$SRC/src/apiserver" && env -i PATH="$BASE_PATH" HOME="$S" ../../node_modules/.bin/prisma generate) > "$LOG/build-prisma.log" 2>&1
  (cd "$SRC" && node_modules/.bin/tsc -p src/shared/tsconfig.json) > "$LOG/build-shared.log" 2>&1
  (cd "$SRC/src/apiserver" && rm -rf dist && ../../node_modules/.bin/tsc -p tsconfig.json) > "$LOG/build-apiserver.log" 2>&1
  (cd "$SRC/src/apiserver" && node -e "console.log(require.resolve('@orbit/shared'), require.resolve('.prisma/client/default'))") | tee "$LOG/build-resolve.log"
  grep -q "^$SRC/" "$LOG/build-resolve.log" || die "@orbit/shared resolves outside $SRC"
  build_runner
  echo built
}

build_runner() {
  local ver sha
  rm -rf "$S/runner-src"; mkdir -p "$S/runner-src" "$RUNNER_BIN"
  git -C "$WT" archive "$REV" src/runner-go | tar -x -C "$S/runner-src"
  ver=$(git -C "$WT" show "$REV:package.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).version))')
  sha=$(cat "$S/SOURCE_SHA")
  (cd "$S/runner-src/src/runner-go" && CGO_ENABLED=0 go build -trimpath -buildvcs=false \
     -ldflags "-s -w -X main.version=$ver -X main.sourceSHA=$sha" -o "$RUNNER_BIN/orbit" .) > "$LOG/build-runner.log" 2>&1
  "$RUNNER_BIN/orbit" --version | tee -a "$LOG/build-runner.log"
  # A server that has the runner link needs its gateway: built from the same revision.
  rm -f "$RUNNER_BIN/link-gateway"
  if git -C "$WT" cat-file -e "$REV:src/link-gateway" 2>/dev/null; then
    git -C "$WT" archive "$REV" src/link-gateway | tar -x -C "$S/runner-src"
    (cd "$S/runner-src/src/link-gateway" && CGO_ENABLED=0 go build -trimpath -buildvcs=false -o "$RUNNER_BIN/link-gateway" .) \
      > "$LOG/build-link-gateway.log" 2>&1 || { tail -20 "$LOG/build-link-gateway.log"; die "link gateway did not build"; }
    echo "link gateway built"
  fi
}

# Random per stack and never in the repository: the apiserver's JWT/provider keys and the database password.
load_secrets() {
  if [ ! -f "$S/secrets.env" ]; then
    (umask 077; printf 'JWT_SECRET=%s\nPROVIDER_SECRET_KEY=%s\nPG_PASSWORD=%s\n' \
      "$(openssl rand -hex 32)" "$(openssl rand -base64 32)" "$(openssl rand -hex 16)" > "$S/secrets.env")
  fi
  # shellcheck disable=SC1091
  set -a; . "$S/secrets.env"; set +a
  DB_URL=postgresql://orbit:$PG_PASSWORD@127.0.0.1:$PG_PORT/orbit
  LINK_ENV=()
  if [ -x "$RUNNER_BIN/link-gateway" ]; then
    [ -f "$S/link.env" ] || (umask 077; "$RUNNER_BIN/link-gateway" secrets > "$S/link.env")
    # shellcheck disable=SC1091
    set -a; . "$S/link.env"; set +a
    LINK_ENV=(RUNNER_LINK_SIGNING_KEY="$RUNNER_LINK_SIGNING_KEY" RUNNER_LINK_GATEWAY_TOKEN="$RUNNER_LINK_GATEWAY_TOKEN"
      RUNNER_LINK_URL="ws://127.0.0.1:$LINK_PORT" RUNNER_LINK_INTERNAL_PORT="$LINK_INTERNAL_PORT" RUNNER_LINK_INTERNAL_HOST=127.0.0.1)
  fi
}

cmd_db() {
  load_secrets
  docker rm -f -v "$PG" >/dev/null 2>&1 || true
  docker run -d --name "$PG" --label a11-stack=1 -e POSTGRES_USER=orbit -e POSTGRES_PASSWORD="$PG_PASSWORD" -e POSTGRES_DB=orbit \
    -p 127.0.0.1:$PG_PORT:5432 --tmpfs /var/lib/postgresql/data postgres:16-alpine >/dev/null
  for _ in $(seq 1 60); do docker exec "$PG" pg_isready -h 127.0.0.1 -U orbit >/dev/null 2>&1 && break; sleep 1; done
  sleep 2
  (cd "$SRC/src/apiserver" && env -i PATH="$BASE_PATH" HOME="$S" DATABASE_URL="$DB_URL" ../../node_modules/.bin/prisma migrate deploy) > "$LOG/migrate.log" 2>&1
  tail -2 "$LOG/migrate.log"
}

start_api() {
  if pid_alive "$S/api.pid"; then echo "apiserver already running (pid $(cat "$S/api.pid"))"; return; fi
  [ -f "$SRC/src/apiserver/dist/main.js" ] || die "not built"
  load_secrets
  cd "$SRC"
  env -i PATH="$BASE_PATH" HOME="$S" LANG=C.UTF-8 \
    DATABASE_URL="$DB_URL" PORT="$API_PORT" JWT_SECRET="$JWT_SECRET" PROVIDER_SECRET_KEY="$PROVIDER_SECRET_KEY" \
    PUBLIC_ORIGIN="http://127.0.0.1:$API_PORT" CORS_ORIGINS="http://127.0.0.1:$API_PORT" \
    ${ACCESS_TOKEN_TTL:+ACCESS_TOKEN_TTL=$ACCESS_TOKEN_TTL} "${LINK_ENV[@]}" \
    setsid -f node --max-old-space-size=1024 --require "$S/loopback-only.cjs" src/apiserver/dist/main.js >> "$LOG/apiserver.log" 2>&1 < /dev/null
  cd - >/dev/null
  local pid=""
  for _ in $(seq 1 60); do
    pid=$(ss -ltnpH "sport = :$API_PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)
    [ -n "$pid" ] && break; sleep 1
  done
  [ -n "$pid" ] || { tail -20 "$LOG/apiserver.log"; die "apiserver did not listen on $API_PORT"; }
  echo "$pid" > "$S/api.pid"
  echo "apiserver pid $pid on 127.0.0.1:$API_PORT"
  start_gateway
}

# The link gateway, plain ws:// on loopback with no NATS: no hints are relayed, so a runner hears of new work on its next
# heartbeat rather than at once.
start_gateway() {
  [ -x "$RUNNER_BIN/link-gateway" ] || return 0
  if pid_alive "$S/gateway.pid"; then echo "link gateway already running (pid $(cat "$S/gateway.pid"))"; return; fi
  env -i PATH="$BASE_PATH" HOME="$S" LINK_PUBLIC_KEYS="$RUNNER_LINK_PUBLIC_KEY" LINK_GATEWAY_TOKEN="$RUNNER_LINK_GATEWAY_TOKEN" \
    LINK_API_URL="http://127.0.0.1:$API_PORT" LINK_INTERNAL_API_URLS="http://127.0.0.1:$LINK_INTERNAL_PORT" \
    LINK_LISTEN_ADDR="127.0.0.1:$LINK_PORT" LINK_METRICS_ADDR="127.0.0.1:$LINK_METRICS_PORT" LINK_TLS_MODE=off \
    setsid -f "$RUNNER_BIN/link-gateway" serve >> "$LOG/link-gateway.log" 2>&1 < /dev/null
  local pid=""
  for _ in $(seq 1 30); do
    pid=$(ss -ltnpH "sport = :$LINK_PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)
    [ -n "$pid" ] && break; sleep 1
  done
  [ -n "$pid" ] || { tail -20 "$LOG/link-gateway.log"; die "link gateway did not listen on $LINK_PORT"; }
  echo "$pid" > "$S/gateway.pid"
  echo "link gateway pid $pid on ws://127.0.0.1:$LINK_PORT"
}

# Runs a command as the stack runner. The runner resolves engine CLIs from the passwd home's
# ~/.local/bin (/root/.local/bin: the host's real claude and agy) AHEAD of PATH (runner-go
# serviceLoginPath), so HOME alone cannot isolate it: it runs in a private mount namespace with an
# empty tmpfs over /root (invisible to the host), a scrubbed environment, its own HOME/ORBIT_HOME/TMPDIR,
# and a PATH whose only engine is the fake claude in $S/runner-path.
runner_exec() {
  mkdir -p "$RUNNER_HOME" "$RUNNER_USERHOME" "$S/runner-tmp"; chmod 700 "$RUNNER_HOME" "$RUNNER_USERHOME"
  unshare --mount --propagation private -- /bin/sh -c \
    'mount -t tmpfs -o size=4m,mode=0700 a11-stack-hide-root /root && cd "$0" && exec "$@"' "$RUNNER_WORK" \
    env -i PATH="$RUNNER_PATH" HOME="$RUNNER_USERHOME" LANG=C.UTF-8 USER=root LOGNAME=root \
      ORBIT_HOME="$RUNNER_HOME" ORBIT_NO_SELFUPDATE=1 ORBIT_NO_ENGINE_UPDATE=1 \
      XDG_CONFIG_HOME="$RUNNER_USERHOME/.config" XDG_CACHE_HOME="$RUNNER_USERHOME/.cache" \
      XDG_DATA_HOME="$RUNNER_USERHOME/.local/share" XDG_STATE_HOME="$RUNNER_USERHOME/.local/state" \
      TMPDIR="$S/runner-tmp" GIT_CONFIG_NOSYSTEM=1 A11_FAKE_CLAUDE_LOG="$LOG/fake-claude.jsonl" \
      "$@"
}

# The runner's workspace: a throwaway git repository with a local identity, and a local bare
# "origin" beside it (a project needs a recorded remote to integrate into; nothing leaves this host).
ensure_runner_work() {
  local g="env -i PATH=/usr/bin:/bin HOME=$RUNNER_USERHOME GIT_CONFIG_NOSYSTEM=1 git"
  if [ ! -d "$RUNNER_WORK/.git" ]; then
    mkdir -p "$RUNNER_WORK"
    $g -C "$RUNNER_WORK" init -q -b main
    $g -C "$RUNNER_WORK" config user.name "A11 Stack Runner"; $g -C "$RUNNER_WORK" config user.email runner@a11.test
    printf '# a11 stack sandbox\n\nThrowaway repository for the isolated A11 Orbit stack runner.\n' > "$RUNNER_WORK/README.md"
    $g -C "$RUNNER_WORK" add README.md; $g -C "$RUNNER_WORK" commit -qm "init sandbox"
  fi
  if [ ! -d "$RUNNER_ORIGIN" ]; then
    $g init -q --bare -b main "$RUNNER_ORIGIN"
  fi
  $g -C "$RUNNER_WORK" remote get-url origin >/dev/null 2>&1 || $g -C "$RUNNER_WORK" remote add origin "$RUNNER_ORIGIN"
  $g -C "$RUNNER_WORK" push -q -u origin main
}

cmd_register() {  # setup.sh register <enrollment-token>
  local token=${1:?enrollment token}
  ensure_runner_work
  stop_pidfile "$S/runner.pid" runner
  runner_exec "$RUNNER_BIN/orbit" register --server "http://127.0.0.1:$API_PORT" --token "$token" \
    --name a11-stack-runner --workdir "$RUNNER_WORK" --no-service --no-auto-install-engines --force \
    > "$LOG/register.log" 2>&1 || { cat "$LOG/register.log"; die "register failed"; }
  grep -m1 registered "$LOG/register.log"
}

start_runner() {
  [ -f "$RUNNER_HOME/config.json" ] || { echo "runner not registered (seed registers it); skipping"; return; }
  if pid_alive "$S/runner.pid"; then echo "runner already running (pid $(cat "$S/runner.pid"))"; return; fi
  runner_exec setsid -f "$RUNNER_BIN/orbit" run >> "$LOG/runner.log" 2>&1 < /dev/null
  local pid=""
  for _ in $(seq 1 20); do
    pid=$(pgrep -f "^$RUNNER_BIN/orbit run" | head -1 || true)
    [ -n "$pid" ] && break; sleep 0.5
  done
  [ -n "$pid" ] || die "runner did not start"
  echo "$pid" > "$S/runner.pid"
  echo "runner pid $pid (ORBIT_HOME=$RUNNER_HOME)"
}

cmd_start() {
  docker ps --format '{{.Names}}' | grep -qx "$PG" || die "$PG is not running (run: setup.sh db)"
  start_api
  start_runner
}

stop_pidfile() {
  local f=$1 name=$2
  if pid_alive "$f"; then
    local p; p=$(cat "$f"); kill "$p" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done
    kill -0 "$p" 2>/dev/null && kill -9 "$p" 2>/dev/null || true
    echo "stopped $name ($p)"
  fi
  rm -f "$f"
}

cmd_stop() {
  stop_pidfile "$S/runner.pid" runner
  stop_pidfile "$S/gateway.pid" "link gateway"
  stop_pidfile "$S/api.pid" apiserver
}

cmd_status() {
  echo "stack: $S (api 127.0.0.1:$API_PORT, postgres $PG on 127.0.0.1:$PG_PORT)"
  echo "source: $(cat "$S/SOURCE_SHA" 2>/dev/null || echo '?')"
  docker ps -a --filter "name=^${PG}\$" --format 'postgres: {{.Names}} {{.Status}} {{.Ports}}'
  if pid_alive "$S/api.pid"; then echo "apiserver: pid $(cat "$S/api.pid")"; else echo "apiserver: down"; fi
  if pid_alive "$S/runner.pid"; then echo "runner: pid $(cat "$S/runner.pid")"; else echo "runner: down"; fi
  printf 'GET /api/health: '; curl -s -m 5 "$API/health" || printf 'unreachable'; echo
  ss -ltnH "( sport = :$API_PORT or sport = :$PG_PORT )" | awk '{print "listen: "$4}'
}

# The node helpers get a scrubbed environment that says only where this stack is (seed.mjs passes it on to
# $S/setup.sh register/start).
node_env() {
  env -i PATH="$BASE_PATH" HOME="$S" A11_STACK_DIR="$S" A11_STACK_API_PORT="$API_PORT" \
    A11_STACK_PG_PORT="$PG_PORT" A11_STACK_PG_CONTAINER="$PG" "$@"
}

cmd_seed() {  # seed.mjs: accounts, runner, workspace, tasks, 2 projects; seed-blocker.mjs: the blocker project;
              # seed-start.mjs: two projects nobody has started, one with its coordinator's start request;
              # seed-close.mjs: two done requests, two crossings and a run queue (A11c)
  node_env node "$S/seed.mjs"
  node_env node "$S/seed-blocker.mjs"
  node_env node "$S/seed-start.mjs"
  node_env node "$S/seed-close.mjs"
}

cmd_clean() {
  cmd_stop || true
  docker rm -f -v "$PG" >/dev/null 2>&1 && echo "removed $PG" || true
  rm -rf "$SRC" "$S/runner-src" "$RUNNER_BIN" "$RUNNER_HOME" "$RUNNER_USERHOME" "$RUNNER_WORK" "$RUNNER_ORIGIN" "$S/runner-tmp" \
    "$S/secrets.env" "$S/link.env" "$S/seed.json" "$S/accounts.json" "$S/SOURCE_SHA" "$LOG" "$S/.cache" "$S/.config" \
    "$S/runner-path" "${INSTALLED[@]/#/$S/}" "$S/.a11-stack"
  rmdir "$S" 2>/dev/null || true
  echo cleaned
}

case "${1:-}" in
  build|db|start|seed|reset|verify|snapshot|stuck|register) prepare ;;
esac
case "${1:-}" in
  build) cmd_build ;;
  db) cmd_db ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  seed) cmd_seed ;;
  status) cmd_status ;;
  register) shift; cmd_register "$@" ;;
  reset) cmd_stop; rm -rf "$RUNNER_HOME" "$RUNNER_USERHOME" "$RUNNER_WORK" "$RUNNER_ORIGIN" "$S/runner-tmp" "$S/seed.json" "$S/accounts.json"
         rm -f "$LOG/fake-claude.jsonl"; cmd_db; cmd_start; cmd_seed ;;
  clean) cmd_clean ;;
  verify) node_env node "$S/verify.mjs" ;;
  stuck) node_env node "$S/seed-stuck.mjs" ;;  # A11c: leaves the runner stopped (SIGSTOP) with a timed-out landing
  unstick) pid_alive "$S/runner.pid" && kill -CONT "$(cat "$S/runner.pid")" && echo "runner $(cat "$S/runner.pid") continued" ;;
  snapshot) node_env node "$S/snapshot.mjs" ;;
  *) echo "usage: $0 build|db|start|stop|seed|status|reset|clean|verify|snapshot|stuck|unstick|register <token>" >&2; exit 2 ;;
esac
