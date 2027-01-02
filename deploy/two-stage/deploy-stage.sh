#!/usr/bin/env bash
# The deploy stage of /upgrade's two-stage release (.claude/skills/upgrade/SKILL.md, "Two-stage release"). It runs on the
# host that runs the deployment, in the deployment's directory, which holds no checkout and no source: its own .env and
# ./data, the files the build host ships for each release, and nothing else. deploy/two-stage/release.sh, on the build
# host, has just put this release's files under .upgrade/release-<commit>/ there, and starts this script over ssh with
# what the release names:
#
#   ORBIT_DEPLOY_DIR         the deployment's directory
#   ORBIT_RELEASE_COMMIT     the commit the apiserver and web images were built from, and their tag
#   ORBIT_REGISTRY           the registry every image is pulled from
#   ORBIT_LINK_GATEWAY_TAG   the link gateway image's tag: the last commit under src/link-gateway
#   ORBIT_NGINX_IMAGE, ORBIT_NATS_IMAGE, ORBIT_PROMETHEUS_IMAGE, ORBIT_NODE_EXPORTER_IMAGE, ORBIT_POSTGRES_EXPORTER_IMAGE,
#   ORBIT_GRAFANA_IMAGE, ORBIT_LOKI_IMAGE, ORBIT_ALLOY_IMAGE, ORBIT_NGINX_EXPORTER_IMAGE, ORBIT_NATS_EXPORTER_IMAGE
#                            the base images by digest, from that commit's deploy/two-stage/base-images.env (postgres,
#                            pgbackup and db-proxy are pinned by deploy/postgres-pinned.yml and deploy/db-proxy.yml)
#   ORBIT_MANAGED_RUNNER_IMAGE
#                            the hosted runners' image by digest, <registry>/orbit-cloud-runner@sha256:<64 hex>, or
#                            empty for a release without one. Where this host runs managed runners on Kubernetes, their
#                            profile's runner.image is set to it before the apiserver is replaced, and the apiserver's
#                            manager moves each runner onto it once that runner is idle (rollPreviousImage). A deploy
#                            that changes runner.image writes the one it replaces to runner.previousImage in the same
#                            rename, so that the admission guard still admits its Pods; otherwise that field is left alone.
#                            One that is not pinned by digest is not written, and any previousImage there goes: the
#                            apiserver refuses a profile with such a previousImage
#   ORBIT_MANAGED_RUNNER_REVISION
#                            the source commit that image was built from (ORBIT_SOURCE_SHA), 40 hex: the commit of the
#                            release tag it was published for. Written to the profile's runner.imageRevision in the same
#                            rename as runner.image, which is what lets Kubernetes runners offer Update Now. Empty leaves
#                            runner.imageRevision alone
#   ORBIT_MANAGED_RUNNER_VERSION
#                            that release's version, the tag without its "v" (0.1.261-beta.83): what the image's runner
#                            reports as its version. Written to the profile's runner.imageVersion in the same rename.
#                            Empty leaves runner.imageVersion alone
#   ORBIT_MANAGED_RUNNER_STABLE_IMAGE
#                            the newest stable release's (vX.Y.Z) hosted runners' image by digest, which an account
#                            without Beta updates has its runners made from (docs/runner-beta-updates-design.md §3).
#                            Written to the profile's runner.stableImage in the same rename as runner.image, with
#                            ORBIT_MANAGED_RUNNER_STABLE_REVISION (40 hex) and ORBIT_MANAGED_RUNNER_STABLE_VERSION (0.2.1)
#                            as runner.stableImageRevision and runner.stableImageVersion. "none" takes all three away: no
#                            stable release has such an image yet, or runner.image is the stable release's own. Empty
#                            leaves them alone. A profile that says "stableImagePinned": true in its runner section keeps
#                            the three it has instead, whatever these say, and the deploy refuses it unless that
#                            runner.stableImage is in its registry (deploy/managed-runner/README.md, "Pinning the stable
#                            image")
#   ORBIT_DEPLOY_PULL_BASE   1 lets a running postgres whose configuration changed be recreated (upgrade.sh --pull-base)
#   ORBIT_DEPLOY_PRUNE       1 also prunes dangling images once the release runs (upgrade.sh --prune); earlier releases'
#                            images beyond the last 3 are removed on every deploy
#   ORBIT_DEPLOY_PLAN        1 prints the plan and stops there, having changed nothing (upgrade.sh --plan)
#   ORBIT_DEPLOY_STOP_THEN_START
#                            1 stops the running apiserver and web before their replacements start, as every release did
#                            before releases were handed over without a gap (upgrade.sh --stop-then-start)
#   ORBIT_DEPLOY_RUNNING     the commit this host ran when release.sh's ancestry guard read .upgrade/history: empty
#                            for a first deploy, not passed at all for a plan or a --rollback. This host runs each
#                            deploy under its lock, so the history can move between the guard's read and this one
#                            only if another deploy landed between them; this script reads it again under the lock
#                            and stops, changing nothing, when it is not what the guard answered for
#
# Nothing is built here. Every image is pulled before anything is recreated, every `up` says --no-build, and a release
# that names an image anywhere but the registry is refused.
set -euo pipefail

for name in ORBIT_DEPLOY_DIR ORBIT_RELEASE_COMMIT ORBIT_REGISTRY ORBIT_LINK_GATEWAY_TAG ORBIT_NGINX_IMAGE ORBIT_NATS_IMAGE ORBIT_PROMETHEUS_IMAGE ORBIT_NODE_EXPORTER_IMAGE ORBIT_POSTGRES_EXPORTER_IMAGE ORBIT_GRAFANA_IMAGE ORBIT_LOKI_IMAGE ORBIT_ALLOY_IMAGE ORBIT_NGINX_EXPORTER_IMAGE ORBIT_NATS_EXPORTER_IMAGE; do
  if [ -z "${!name:-}" ]; then
    echo "error: $name is not set. deploy/two-stage/release.sh starts this script; run upgrade.sh on the build host." >&2
    exit 2
  fi
done
DIR="$ORBIT_DEPLOY_DIR"
COMMIT="$ORBIT_RELEASE_COMMIT"
REGISTRY="$ORBIT_REGISTRY"
LINK_TAG="$ORBIT_LINK_GATEWAY_TAG"
RELEASE_ENV=(
  "ORBIT_REGISTRY=$REGISTRY"
  "ORBIT_IMAGE_TAG=$COMMIT"
  "ORBIT_LINK_GATEWAY_TAG=$LINK_TAG"
  "ORBIT_NGINX_IMAGE=$ORBIT_NGINX_IMAGE"
  "ORBIT_NATS_IMAGE=$ORBIT_NATS_IMAGE"
  "ORBIT_PROMETHEUS_IMAGE=$ORBIT_PROMETHEUS_IMAGE"
  "ORBIT_NODE_EXPORTER_IMAGE=$ORBIT_NODE_EXPORTER_IMAGE"
  "ORBIT_POSTGRES_EXPORTER_IMAGE=$ORBIT_POSTGRES_EXPORTER_IMAGE"
  "ORBIT_GRAFANA_IMAGE=$ORBIT_GRAFANA_IMAGE"
  "ORBIT_LOKI_IMAGE=$ORBIT_LOKI_IMAGE"
  "ORBIT_ALLOY_IMAGE=$ORBIT_ALLOY_IMAGE"
  "ORBIT_NGINX_EXPORTER_IMAGE=$ORBIT_NGINX_EXPORTER_IMAGE"
  "ORBIT_NATS_EXPORTER_IMAGE=$ORBIT_NATS_EXPORTER_IMAGE"
)
MR_IMAGE="${ORBIT_MANAGED_RUNNER_IMAGE:-}"
MR_REV="${ORBIT_MANAGED_RUNNER_REVISION:-}"
if [ -n "$MR_REV" ] && ! [[ "$MR_REV" =~ ^[0-9a-f]{40}$ ]]; then
  echo "error: ORBIT_MANAGED_RUNNER_REVISION is not a full 40-character commit sha: $MR_REV" >&2
  exit 2
fi
MR_VER="${ORBIT_MANAGED_RUNNER_VERSION:-}"
if [ -n "$MR_VER" ] && ! [[ "$MR_VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
  echo "error: ORBIT_MANAGED_RUNNER_VERSION is not a release version such as 0.1.261-beta.83: $MR_VER" >&2
  exit 2
fi
MR_STABLE_IMAGE="${ORBIT_MANAGED_RUNNER_STABLE_IMAGE:-}"
MR_STABLE_REV=""
MR_STABLE_VER=""
if [ -n "$MR_STABLE_IMAGE" ] && [ "$MR_STABLE_IMAGE" != none ]; then
  if ! [[ "$MR_STABLE_IMAGE" =~ ^[^[:space:]@]+@sha256:[0-9a-f]{64}$ ]]; then
    echo "error: ORBIT_MANAGED_RUNNER_STABLE_IMAGE is neither none nor an image pinned by digest: $MR_STABLE_IMAGE" >&2
    exit 2
  fi
  MR_STABLE_REV="${ORBIT_MANAGED_RUNNER_STABLE_REVISION:-}"
  if ! [[ "$MR_STABLE_REV" =~ ^[0-9a-f]{40}$ ]]; then
    echo "error: ORBIT_MANAGED_RUNNER_STABLE_REVISION is not a full 40-character commit sha: ${MR_STABLE_REV:-(none)}" >&2
    exit 2
  fi
  MR_STABLE_VER="${ORBIT_MANAGED_RUNNER_STABLE_VERSION:-}"
  if ! [[ "$MR_STABLE_VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "error: ORBIT_MANAGED_RUNNER_STABLE_VERSION is not a stable release version such as 0.2.1: ${MR_STABLE_VER:-(none)}" >&2
    exit 2
  fi
fi
PULL_BASE="${ORBIT_DEPLOY_PULL_BASE:-0}"
PRUNE="${ORBIT_DEPLOY_PRUNE:-0}"
PLAN="${ORBIT_DEPLOY_PLAN:-0}"
STOP_THEN_START="${ORBIT_DEPLOY_STOP_THEN_START:-0}"
# From here on Compose reads the release from release_dc's environment below, and then from .env, as anyone's would.
unset ORBIT_REGISTRY ORBIT_IMAGE_TAG ORBIT_LINK_GATEWAY_TAG ORBIT_NGINX_IMAGE ORBIT_NATS_IMAGE ORBIT_PROMETHEUS_IMAGE ORBIT_NODE_EXPORTER_IMAGE ORBIT_POSTGRES_EXPORTER_IMAGE ORBIT_GRAFANA_IMAGE ORBIT_LOKI_IMAGE ORBIT_ALLOY_IMAGE ORBIT_NGINX_EXPORTER_IMAGE ORBIT_NATS_EXPORTER_IMAGE
STAGE=".upgrade/release-$COMMIT"
cd "$DIR"
mkdir -p .upgrade

# The build host drives this over ssh. A connection lost halfway must not stop it between stopping a container and
# starting the one that replaces it, so it ignores the hangup and the broken pipe, which every command it starts
# inherits, and tee -p keeps writing the log here once the way back is gone. The log is the record either way.
trap '' HUP PIPE
exec > >(tee -p -a .upgrade/deploy.log) 2>&1
if [ "$PLAN" = 1 ]; then
  echo "==> $(date -u +%Y-%m-%dT%H:%M:%SZ): planning $COMMIT on $(hostname) in $DIR, which changes nothing here"
else
  echo "==> $(date -u +%Y-%m-%dT%H:%M:%SZ): deploying $COMMIT on $(hostname) in $DIR"
fi

# The same lock as /upgrade's script on a single host, /tmp/orbit-upgrade.lock: one upgrade at a time on this host, a
# second one refused at once, and a lock whose holder is gone taken over. (TMPDIR is unset over ssh; tests set it.)
LOCK_DIR="${TMPDIR:-/tmp}/orbit-upgrade.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  LOCK_PID="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [ -n "$LOCK_PID" ] && kill -0 "$LOCK_PID" 2>/dev/null; then
    echo "error: another upgrade is already in progress on this host (pid $LOCK_PID, lock: $LOCK_DIR)." >&2
    echo "       Nothing was changed. Wait for it to finish, or check: docker compose ps" >&2
    exit 1
  fi
  echo "warning: taking over a stale upgrade lock (holder ${LOCK_PID:-unknown} is gone)" >&2
  rm -rf "$LOCK_DIR"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "error: another upgrade claimed the stale lock first" >&2
    exit 1
  fi
fi
trap 'rm -rf "$LOCK_DIR"' EXIT
echo "$$" >"$LOCK_DIR/pid"

# The ancestry guard's commit, read again only now, under the lock: release.sh refused a deploy that would roll
# this host back and passed the commit this host ran when it read .upgrade/history. Every deploy runs under this
# lock, so the history can have moved since only by another deploy landing between the two reads, and this
# deploy's guard answered for that older one. Nothing has been put in place yet, so a plain stop changes nothing.
if [ -n "${ORBIT_DEPLOY_RUNNING+x}" ]; then
  RUNNING_NOW=""
  if [ -s .upgrade/history ]; then RUNNING_NOW="$(tail -n 1 .upgrade/history | cut -d' ' -f2)"; fi
  if [ "$RUNNING_NOW" != "$ORBIT_DEPLOY_RUNNING" ]; then
    echo "error: this host ran ${ORBIT_DEPLOY_RUNNING:-no release yet} when the ancestry guard read its history, and" >&2
    echo "       runs ${RUNNING_NOW:-no release yet} now: another deploy landed between the two, and this deploy's guard" >&2
    echo "       answered for that older one. Nothing was changed; deploy again." >&2
    exit 1
  fi
fi

if [ ! -f "$STAGE/docker-compose.yml" ]; then
  echo "error: $DIR/$STAGE holds no docker-compose.yml: the build host ships it before it starts this script." >&2
  exit 1
fi
if [ ! -f .env ]; then
  echo "error: $DIR has no .env. This host keeps its own settings and secrets there; a deploy writes only the lines" >&2
  echo "       naming the release it runs (SKILL.md, \"Two-stage release\"). Nothing was changed." >&2
  exit 1
fi
# The release's names go into .env (below), between these two lines and nowhere else.
BEGIN="# >>> The release this host runs: written by /upgrade's two-stage deploy, and replaced whole by the next one"
END="# <<< The release this host runs"
begins="$(grep -cxF "$BEGIN" .env || true)"
ends="$(grep -cxF "$END" .env || true)"
if [ "$begins" != "$ends" ] || [ "$begins" -gt 1 ] \
  || { [ "$begins" -eq 1 ] && [ "$(grep -nxF "$BEGIN" .env | cut -d: -f1)" -gt "$(grep -nxF "$END" .env | cut -d: -f1)" ]; }; then
  echo "error: the release's lines in .env are not as a deploy writes them: one \"$BEGIN\"" >&2
  echo "       line, then one \"$END\" line. Fix them by hand. Nothing was changed." >&2
  exit 1
fi

# The release's files go in place first, each whole by a rename, as Compose has to read them where they are: a file it
# names relative to this directory, an env_file say, is read here. A running container that bind-mounts one of them keeps
# the file it started on, which the plan below compares with the new one for db-proxy, the gateway and pgbackup. The files
# they replace wait in .upgrade/previous/ until the release's images are all here: a deploy that stops before then, and a
# plan, which always stops there, put them back and take away the files and directories they added, so that they have
# changed nothing.
PREVIOUS=.upgrade/previous
rm -rf "$PREVIOUS"
FILES=()
MADE=()
while read -r file; do FILES+=("$file"); done < <(cd "$STAGE" && find . -type f | sed 's|^\./||' | sort)
for file in "${FILES[@]}"; do
  made=""
  IFS=/ read -ra parts <<<"$(dirname "$file")"
  for part in "${parts[@]}"; do
    made="${made:+$made/}$part"
    if [ ! -d "$made" ]; then MADE=("$made" ${MADE[@]+"${MADE[@]}"}); fi
  done
  mkdir -p "$(dirname "$file")" "$PREVIOUS/$(dirname "$file")"
  if [ -e "$file" ]; then cp -p "$file" "$PREVIOUS/$file"; fi
  mv -f "$STAGE/$file" "$file"
done
rm -rf "$STAGE"
# Every file as it was, and no directory the release's files made: MADE has each one before the one it is in.
put_back() {
  local file
  for file in "${FILES[@]}"; do
    if [ -e "$PREVIOUS/$file" ]; then mv -f "$PREVIOUS/$file" "$file"; else rm -f "$file"; fi
  done
  for file in ${MADE[@]+"${MADE[@]}"}; do rmdir "$file" 2>/dev/null || true; done
  rm -rf "$PREVIOUS"
}
# Stops the deploy before .env names the release: the files it replaced go back, and nothing else was changed.
refuse() {
  for line in "$@"; do echo "$line" >&2; done
  put_back
  echo "       This host's files are as they were, and nothing was changed." >&2
  exit 1
}
# Stops the deploy once .env names the release: what runs is as the lines before this one left it, and they say so.
fail() {
  for line in "$@"; do echo "$line" >&2; done
  exit 1
}

# ── Handing the apiserver and web over without a gap (the plan's "Replacing the apiserver and web", below) ──────────────
# A container of the release starts beside the running one, under the running one's name with -next, and once it is
# healthy the web gateway sends to it: gateway/nginx.conf's apiserver and web routes include a file from HANDOVER, which
# names the container to send to, and nothing is mounted there. The deploy writes the file inside the running gateway,
# checks the configuration and reloads. nginx reloads by starting new workers, which take every new connection, while
# the old ones finish what they serve; a stream an old one carries ends when its apiserver stops, and the client opens it
# again through a new worker. (It is the apiserver's stop that ends the stream, never the reload; a stopping apiserver
# lets a sandbox copy in flight finish first, up to 15 s — COPY_DRAIN_MS, src/apiserver/src/managed-runners/
# sandbox-exec.ts.) Only then does the running container stop, by itself, and its replacement start.
HANDOVER=/etc/nginx/handover
# The running container of a service of this deployment, if one runs.
running() {
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$1" \
    --filter "label=com.docker.compose.oneoff=False"
}
# A container's name, which Docker's DNS answers to in the project's network.
name_of() {
  local name
  name="$(docker inspect -f '{{.Name}}' "$1")"
  printf '%s\n' "${name#/}"
}
# A container's state and health, "running healthy" once it runs and has passed its health check.
health() { docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$1" 2>/dev/null || true; }
# Waits until a container has passed its health check, or has failed it or stopped running, which returns 1.
healthy() {
  local now
  while :; do
    now="$(health "$1")"
    case "$now" in
      "running healthy") return 0 ;;
      "running starting") sleep 1 ;;
      *) echo "    $1: ${now:-gone}" >&2; return 1 ;;
    esac
  done
}
# Stops a container and says how it ended. An apiserver stops by itself within 25 s and exits 0
# (src/apiserver/src/common/graceful-stop.ts); 137 would be Docker killing it at the end of its grace period.
stop_and_say() {
  local began
  began="$(monotonic_ms)"
  docker stop "$1" >/dev/null || return 1
  echo "    $1 stopped in $(($(monotonic_ms) - began)) ms, exit code $(docker inspect -f '{{.State.ExitCode}}' "$1")"
}
# Milliseconds since boot, which no clock adjustment moves: a step of the wall clock during a stop once
# printed "stopped in -24 ms". The wall clock where there is no /proc/uptime.
monotonic_ms() {
  if [ -r /proc/uptime ]; then awk '{ printf "%d\n", $1 * 1000 }' /proc/uptime; else date +%s%3N; fi
}
# The pids of the gateway's workers that take new connections.
workers() {
  docker exec "$1" ps -o pid,args </dev/null | awk '$2 == "nginx:" && $3 == "worker" && $4 == "process" && NF == 4 { print $1 }' | sort
}
# Points the web gateway's routes to a service at a container, `handover <service> <name>:<port>`, or back at the line
# gateway/nginx.conf names, `handover <service>`; <service> is apiserver or web, the variable those routes set. Returns
# once no worker of the configuration before takes a new connection.
handover() {
  local service="$1" to="${2:-}" gateway old now try
  gateway="$(running gateway)"
  if [ -z "$gateway" ]; then echo "error: the web gateway is not running" >&2; return 1; fi
  if [ -n "$to" ]; then
    printf 'set $%s %s;\n' "$service" "$to" | docker exec -i "$gateway" sh -c \
      "mkdir -p $HANDOVER && cat >$HANDOVER/$service.conf.new && mv -f $HANDOVER/$service.conf.new $HANDOVER/$service.conf" \
      || return 1
  else
    docker exec "$gateway" rm -f "$HANDOVER/$service.conf" </dev/null || return 1
  fi
  if ! docker exec "$gateway" nginx -t -q </dev/null; then
    docker exec "$gateway" rm -f "$HANDOVER/$service.conf" </dev/null || true
    return 1
  fi
  old="$(workers "$gateway")"
  if [ -z "$old" ]; then echo "error: the web gateway's workers could not be read" >&2; return 1; fi
  docker exec "$gateway" nginx -s reload </dev/null || return 1
  for try in $(seq 100); do
    now="$(workers "$gateway")"
    if [ -n "$now" ] && [ -z "$(comm -12 <(printf '%s\n' "$old") <(printf '%s\n' "$now"))" ]; then return 0; fi
    sleep 0.1
  done
  echo "error: the web gateway did not reload within 10 s" >&2
  return 1
}
# A deploy that stopped halfway, or a host that went down during one, can leave <name>-next running and the web gateway
# sending to it. Once <name> is healthy, the gateway goes back to it and <name>-next is removed. A -next that runs and has
# not passed its health check may be applying the database migrations, which stopping it would cut short: it is left,
# and the deploy stops.
retire_leftover() {
  local service="$1" name="$2" next="$2-next" gateway pointed=0
  gateway="$(running gateway)"
  if [ -n "$gateway" ] && docker exec "$gateway" test -e "$HANDOVER/$service.conf" </dev/null; then pointed=1; fi
  if [ "$pointed" = 0 ] && ! docker container inspect "$next" >/dev/null 2>&1; then return 0; fi
  if [ "$(health "$name")" != "running healthy" ]; then
    fail "error: a deploy that did not finish left $next, and the web gateway may send to it alone: $name is not healthy." \
      "       Deploy with --stop-then-start, which brings $name up first and only then sends the gateway back to it."
  fi
  echo "==> $service: $next is left from a deploy that did not finish; the web gateway goes back to $name, and $next goes"
  if [ "$pointed" = 1 ]; then
    handover "$service" || fail "error: the web gateway could not be pointed back at $name (above)."
    sleep 1
  fi
  if docker container inspect "$next" >/dev/null 2>&1; then
    case "$(health "$next")" in
      "running starting"|"running unhealthy")
        fail "error: $next runs and has not passed its health check: it may be applying the database migrations, which" \
          "       stopping it would cut short. The web gateway sends to $name. Deploy again once $next is healthy or has" \
          "       stopped (docker inspect $next; docker logs $next)." ;;
    esac
    { stop_and_say "$next" && docker rm "$next" >/dev/null; } || fail "error: $next could not be removed (above)."
  fi
}
# Recreates the apiserver or web without a gap. <name>-next, a container of this release, starts beside <name>, and the
# web gateway is pointed at it once it is healthy: an apiserver's applies the database migrations as it starts, while
# <name> runs on. Then <name> stops, `up` recreates it from this release, the gateway is pointed at it, and <name>-next
# stops. The apiserver's -next also answers to the apiserver's names in the project's network (`--use-aliases`), so the
# link gateway reaches it while <name> is away; until it is gone the web gateway names <name> itself, which -next is not.
# web's answers to its own name only.
replace_without_a_gap() {
  local service="$1" name next port aliases=()
  case "$service" in
    apiserver) port=3000; aliases=(--use-aliases) ;;
    web) port=80 ;;
  esac
  name="$(name_of "${ID[$service]}")"
  next="$name-next"
  retire_leftover "$service" "$name"
  if [ "$service" = apiserver ]; then
    echo "==> apiserver: recreate, without a gap: $next starts first, beside $name, and applies the database migrations"
  else
    echo "==> $service: recreate, without a gap: $next starts first, beside $name"
  fi
  { docker compose run -d --no-deps --name "$next" ${aliases[@]+"${aliases[@]}"} "$service" >/dev/null \
    && docker update --restart unless-stopped "$next" >/dev/null; } \
    || fail "error: $next could not be started (above). $name runs as it did, and the web gateway sends to it."
  healthy "$next" \
    || fail "error: $next did not pass its health check (docker logs $next). $name runs as it did, and the web gateway" \
      "       sends to it. $next is left as it is, since it may be applying the database migrations, which stopping it" \
      "       would cut short. Once it is healthy or has stopped, deploy again or roll back: the deploy removes it."
  echo "==> $service: the web gateway sends to $next, and $name stops"
  handover "$service" "$next:$port" \
    || fail "error: the web gateway could not be pointed at $next (above). $name runs as it did, and $next beside it."
  # A request an old worker took just before the reload may still be on its way to the container that stops next: a
  # second lets it get there, where the stop answers it.
  sleep 1
  stop_and_say "$name" || fail "error: $name could not be stopped (above). The web gateway sends to $next."
  echo "==> $service: $name is recreated from this release"
  up "$service" \
    || fail "error: $name did not come up (above). The web gateway sends to $next, which runs this release, so the" \
      "       service goes on. Once the cause is fixed, deploy again: the gateway goes back to $name once it is healthy," \
      "       and $next goes."
  echo "==> $service: the web gateway sends to $name, and $next stops"
  if [ "$service" = apiserver ]; then
    handover apiserver "$name:$port" || fail "error: the web gateway could not be pointed at $name (above). It sends to $next."
  else
    handover web || fail "error: the web gateway could not be pointed back at $name (above). It sends to $next."
  fi
  sleep 1
  { stop_and_say "$next" && docker rm "$next" >/dev/null; } || fail "error: $next could not be removed (above)."
  if [ "$service" = apiserver ]; then
    handover apiserver || fail "error: the web gateway could not be pointed back at the apiserver's own name (above)."
  fi
}

# This release as Compose renders it here: the files Compose reads in this directory (docker-compose.yml and
# docker-compose.override.yml, or what COMPOSE_FILE in .env lists) with the release's names, which win over .env's.
release_dc() { env "${RELEASE_ENV[@]}" docker compose "$@"; }
release_dc config --quiet || refuse "error: Compose cannot render this release with this host's .env and files (above)."
# sed reads to the end: nothing Compose prints is cut short, and none of it is shown.
PROJECT="$(release_dc config 2>/dev/null | sed -n 's/^name: //p')"
SERVICES="$(release_dc config --services)"
listed() { printf '%s\n' "$SERVICES" | grep -x "$1" >/dev/null; }
if ! listed apiserver; then
  refuse "error: the Compose files this host reads do not include the release's docker-compose.yml (COMPOSE_FILE in .env?)."
fi
if listed docker-channel || listed managed-runner-firewall; then
  refuse "error: this host's .env switches on managed runners, whose images (docker-channel, managed-runner-firewall and" \
    "       the runners') are built where they run, and a two-stage release builds nothing here."
fi

# The single host's check, here: the deployment's mounts are relative, so a postgres of the name this release renders
# that keeps its archive anywhere else belongs to another directory, which this one must not be deployed over.
PG_NAME="$(release_dc config postgres 2>/dev/null | awk '/^[[:space:]]*container_name:/ { found = $2 } END { print found }')"
PG_NAME="${PG_NAME:-orbit-postgres}"
ARCHIVE="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/archive"}}{{.Source}}{{end}}{{end}}' "$PG_NAME" 2>/dev/null || true)"
if [ -n "$ARCHIVE" ] && [ "$ARCHIVE" != "$DIR/data/pg-archive" ]; then
  refuse "error: $PG_NAME runs from ${ARCHIVE%/data/pg-archive}, not from $DIR: its /archive is $ARCHIVE." \
    "       Its mounts are relative, so deploying here would bind this directory's ./data."
fi

# What the deploy brings up, in the order Compose's depends_on gives them: db-proxy, where this host's COMPOSE_FILE lists
# deploy/db-proxy.yml, between postgres and the apiserver, which connects through it, and nats before the apiserver, which
# publishes to it. Any other service this host's files list is left as it is.
ORDER=(postgres db-proxy nats apiserver)
while read -r service; do ORDER+=("$service"); done < <(printf '%s\n' "$SERVICES" | grep -xE 'apiserver-[0-9]+' || true)
ORDER+=(wiki-worker web link-gateway gateway pgbackup)
DEPLOYED=()
for service in "${ORDER[@]}"; do
  if listed "$service"; then DEPLOYED+=("$service"); fi
done

# The file each of these services bind-mounts on its own, and where: a running container keeps the one it started on, and
# Compose sees no change in it, so a new one reaches the service only by recreating it.
declare -A MOUNTED=(
  [db-proxy]="/usr/local/etc/haproxy/haproxy.cfg deploy/db-proxy/haproxy.cfg"
  [nats]="/etc/orbit-nats/nats.conf src/link-gateway/nats.conf"
  [gateway]="/etc/nginx/conf.d/default.conf gateway/nginx.conf"
  [pgbackup]="/usr/local/bin/pg-backup.sh scripts/pg-backup.sh"
)

# The plan: this release's config hash for each service against the hash its container was made with, and for those
# services, the file the running container has against the release's. STATE says what `up` does with it, RUNNING whether
# a container of it runs now, and FORCE that only a forced recreate brings it the release's file. ID is the container the
# plan read, which a handover below names. Compose lists the services in no set order.
HASHES="$(release_dc config --hash '*' | sort)"
declare -A STATE=() RUNNING=() FORCE=() ID=()
echo "==> What this release changes, by each service's compose config hash"
while read -r service hash; do
  ids=()
  while read -r id; do ids+=("$id"); done < <(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$service" --filter "label=com.docker.compose.oneoff=False")
  RUNNING[$service]=false
  ID[$service]="${ids[0]:-}"
  if [ "${#ids[@]}" -eq 0 ]; then
    STATE[$service]=create
  else
    read -r running made <<<"$(docker inspect -f '{{.State.Running}} {{index .Config.Labels "com.docker.compose.config-hash"}}' "${ids[0]}")"
    RUNNING[$service]="$running"
    if [ "$made" != "$hash" ]; then
      STATE[$service]=recreate
    elif [ "$running" = true ]; then
      STATE[$service]=unchanged
    else
      STATE[$service]=start
    fi
  fi
  note=""
  if [[ " ${DEPLOYED[*]} " != *" $service "* ]]; then
    note=" (a deploy leaves it as it is)"
  elif [ "$service" = postgres ] && [ "${STATE[$service]}" = recreate ] && [ "${RUNNING[$service]}" = true ] && [ "$PULL_BASE" != 1 ]; then
    note=" (left running: only --pull-base recreates a running postgres)"
  elif [ "$service" = pgbackup ] && [ "${STATE[$service]}" != create ] && [ "${RUNNING[$service]}" != true ]; then
    note=" (left stopped, as on a single host)"
  elif [ -n "${MOUNTED[$service]:-}" ] && [ "${RUNNING[$service]}" = true ] \
    && ! docker exec "${ids[0]}" cat "${MOUNTED[$service]%% *}" </dev/null | cmp -s - "${MOUNTED[$service]#* }"; then
    FORCE[$service]=1
    STATE[$service]=recreate
    note=" (it runs another ${MOUNTED[$service]#* })"
  fi
  printf '    %-16s %s%s\n' "$service" "${STATE[$service]}" "$note"
done <<<"$HASHES"

# How the apiserver and web are replaced (SKILL.md, "Two-stage release"): without a gap, unless one of the reasons below
# says otherwise. Each of the two that this release recreates while it runs is handed over (replace_without_a_gap,
# below): a container of this release starts beside the running one, the web gateway is pointed at it, and only then does
# the running one stop. That needs a web gateway that runs this release's gateway/nginx.conf, whose routes include the
# file a handover writes in it. Otherwise each stops before its replacement starts, as every release did before, and the
# web gateway answers 502 until the new one is healthy.
GAPLESS=1
if [ "$STOP_THEN_START" = 1 ]; then
  GAPLESS=0
  WHY="--stop-then-start"
elif ! grep -qE "^[[:space:]]*include $HANDOVER/apiserver\\*\\.conf;" gateway/nginx.conf \
  || ! grep -qE "^[[:space:]]*include $HANDOVER/web\\*\\.conf;" gateway/nginx.conf; then
  GAPLESS=0
  WHY="this release's gateway/nginx.conf is from before releases were handed over, and has no route a deploy can point"
elif [ "${RUNNING[gateway]:-false}" != true ]; then
  GAPLESS=0
  WHY="no web gateway runs here"
fi
if [ "$GAPLESS" = 1 ]; then
  echo "==> Replacing the apiserver and web: without a gap. Each new one starts beside the running one, the web gateway is"
  echo "    pointed at it, and only then does the running one stop"
  if [ "${STATE[gateway]:-}" = recreate ]; then
    echo "    The web gateway is recreated first, ahead of the apiserver, to run this release's gateway/nginx.conf: a"
    echo "    moment's break of its own"
  fi
else
  echo "==> Replacing the apiserver and web: stop, then start ($WHY). Each running one stops before its replacement"
  echo "    starts, and the web gateway answers 502 until the new one is healthy"
fi
for service in apiserver web; do
  if [ -n "${ID[$service]:-}" ] && docker container inspect "$(name_of "${ID[$service]}")-next" >/dev/null 2>&1; then
    echo "    $(name_of "${ID[$service]}")-next is left from a deploy that did not finish: it goes once $service is healthy"
  fi
done

# The hosted runners' image. This host runs managed runners on Kubernetes when its .env switches them on and their
# profile (profile.json in ORBIT_MANAGED_RUNNERS_DIR, which the apiserver reads as it starts) names that backend. The
# profile names the image in one place, runner.image; a profile that names an image anywhere else is left alone. While
# runner.image changes, runner.previousImage takes the one it replaces, which the admission guard still admits. Beside
# it, runner.imageRevision names the commit that image was built from and runner.imageVersion the release it reports:
# Kubernetes has no other way to know which build a hosted runner should be on, and offers Update Now only when it knows.
# runner.stableImage, with its own revision and version, is the newest stable release's image, which accounts without
# Beta updates have their runners made from; it is there only while that release is not runner.image's own.
env_value() { sed -n "s/^$1=//p" .env | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }
# Every string value of a JSON file, one per line as <path><TAB><value>, the path being its object keys joined by dots
# (an array's members are "[]"): runner.image and sandbox.defaultImage.image are told apart by it, which a pattern over
# the file's lines cannot do. Any awk, mawk included; the file is read whole, however it is laid out.
json_strings() {
  awk 'BEGIN { RS = "\001" } { s = s $0 } END {
    n = length(s); d = 0; i = 1
    while (i <= n) {
      c = substr(s, i, 1)
      if (c == "{" || c == "[") { d++; obj[d] = (c == "{"); key[d] = (c == "{" ? "" : "[]"); want[d] = obj[d] }
      else if (c == "}" || c == "]") d--
      else if (c == ",") { if (obj[d]) want[d] = 1 }
      else if (c == ":") want[d] = 0
      else if (c == "\"") {
        j = i + 1; v = ""
        while (j <= n) { e = substr(s, j, 1); if (e == "\\") { v = v e substr(s, j + 1, 1); j += 2; continue } if (e == "\"") break; v = v e; j++ }
        if (obj[d] && want[d]) key[d] = v
        else { p = ""; for (k = 1; k <= d; k++) p = p (k > 1 ? "." : "") key[k]; print p "\t" v }
        i = j
      }
      i++
    }
  }' "$1"
}
# The values a JSON file holds at one path, one per line.
json_at() { json_strings "$1" | awk -F '\t' -v path="$2" '$1 == path { print $2 }'; }
# The managed runners' profile, where this host runs them on Kubernetes: its .env switches them on, and profile.json in
# ORBIT_MANAGED_RUNNERS_DIR names that backend. Empty otherwise.
K8S_PROFILE=""
if [ "$(env_value ORBIT_MANAGED_RUNNERS_ENABLED)" = true ]; then
  mr_dir="$(env_value ORBIT_MANAGED_RUNNERS_DIR)"
  case "$mr_dir" in
    "") ;;
    /*) ;;
    *) mr_dir="$DIR/${mr_dir#./}" ;;
  esac
  if [ -n "$mr_dir" ] && [ -f "$mr_dir/profile.json" ] \
    && grep -Eq '"backend"[[:space:]]*:[[:space:]]*"kubernetes"' "$mr_dir/profile.json"; then
    K8S_PROFILE="$mr_dir/profile.json"
  fi
fi
# The stable image the operator pinned by hand (runner.stableImagePinned: true, deploy/managed-runner/README.md, "Pinning
# the stable image"): runner.stableImage, with its revision and version, is then kept as the profile has it, and this
# release's own stable image (above) is neither written nor taken away. Empty while nothing is pinned.
MR_STABLE_PINNED=""
if [ -n "$K8S_PROFILE" ] && grep -qE '"stableImagePinned"[[:space:]]*:' "$K8S_PROFILE"; then
  pin="$(sed -nE 's/.*"stableImagePinned"[[:space:]]*:[[:space:]]*([^],}[:space:]]*).*/\1/p' "$K8S_PROFILE")"
  case "$pin" in
    true)
      MR_STABLE_PINNED="$(json_at "$K8S_PROFILE" runner.stableImage)"
      if ! [[ "$MR_STABLE_PINNED" =~ ^[^[:space:]@]+@sha256:[0-9a-f]{64}$ ]]; then
        refuse "error: $K8S_PROFILE says runner.stableImagePinned, but its runner.stableImage is ${MR_STABLE_PINNED:-missing}, not" \
          "       one image pinned by digest (<repository>@sha256:<64 hex>). Write the pinned image there, or remove" \
          "       runner.stableImagePinned."
      fi ;;
    false) ;;
    *)
      refuse "error: $K8S_PROFILE's runner.stableImagePinned is ${pin:-not one value}, not true or false, which the apiserver" \
        "       would refuse as it starts. Write true or false, or remove it." ;;
  esac
fi
MR_PROFILE=""
MR_FROM=""
# Each of the six fields beside runner.image: the value this deploy gives it (empty leaves it alone), the one the
# profile has, and whether this deploy changes it. previousImage's is known once the profile is read.
declare -A MR_WANT=([imageRevision]="$MR_REV" [imageVersion]="$MR_VER" [previousImage]="" \
  [stableImage]="" [stableImageRevision]="" [stableImageVersion]="") MR_HAS=() MR_CHANGES=()
if [ -n "$MR_STABLE_REV" ] && [ -z "$MR_STABLE_PINNED" ]; then
  MR_WANT[stableImage]="$MR_STABLE_IMAGE"
  MR_WANT[stableImageRevision]="$MR_STABLE_REV"
  MR_WANT[stableImageVersion]="$MR_STABLE_VER"
fi
MR_FIELDS=(imageRevision imageVersion previousImage stableImage stableImageRevision stableImageVersion)
MR_ANY_CHANGE=0
# 1 when the image being replaced is not pinned by digest, so the profile is to be left with no previousImage.
MR_DROP_PREVIOUS=0
# The stable image's fields the profile has, which this deploy takes away (ORBIT_MANAGED_RUNNER_STABLE_IMAGE=none).
MR_DROP_STABLE=()
if [ -n "$MR_IMAGE" ] && [ -n "$K8S_PROFILE" ]; then
  # runner.image, by its path: the sandboxes' section has an "image" of its own (sandbox.defaultImage.image), which this
  # deploy never writes.
  MR_FROM="$(json_at "$K8S_PROFILE" runner.image)"
  from_pattern="$(printf '%s' "$MR_FROM" | sed 's/[][\.*^$+?(){}|]/\\&/g')"
  if [ -z "$MR_FROM" ] || [ "$(printf '%s\n' "$MR_FROM" | wc -l)" != 1 ] \
    || [ "$(grep -oE "\"image\"[[:space:]]*:[[:space:]]*\"$from_pattern\"" "$K8S_PROFILE" | wc -l)" != 1 ]; then
    refuse "error: $K8S_PROFILE does not name runner.image once, as an image no other \"image\" in it names, so this" \
      "       deploy cannot tell which to set. Set runner.image to $MR_IMAGE by hand."
  fi
  for field in "${MR_FIELDS[@]}"; do
    if [ "$(grep -cE "\"$field\"[[:space:]]*:" "$K8S_PROFILE")" -gt 1 ]; then
      refuse "error: $K8S_PROFILE names $field in more than one place. Leave one, runner.$field."
    fi
  done
  MR_PROFILE="$K8S_PROFILE"
  if [ "$MR_FROM" != "$MR_IMAGE" ]; then
    # The shape the apiserver's profile check asks of previousImage (PINNED_IMAGE, managed-runner-profile.ts).
    if [[ "$MR_FROM" =~ ^[^[:space:]@]+@sha256:[0-9a-f]{64}$ ]]; then MR_WANT[previousImage]="$MR_FROM"; else MR_DROP_PREVIOUS=1; fi
  fi
  for field in "${MR_FIELDS[@]}"; do
    MR_HAS[$field]="$(sed -nE "s/.*\"$field\"[[:space:]]*:[[:space:]]*\"([^\"]*)\".*/\\1/p" "$MR_PROFILE")"
    MR_CHANGES[$field]=0
    if [ -n "${MR_WANT[$field]}" ] && [ "${MR_HAS[$field]}" != "${MR_WANT[$field]}" ]; then MR_CHANGES[$field]=1; MR_ANY_CHANGE=1; fi
  done
  if [ "$MR_STABLE_IMAGE" = none ] && [ -z "$MR_STABLE_PINNED" ]; then
    for field in stableImage stableImageRevision stableImageVersion; do
      if grep -qE "\"$field\"[[:space:]]*:" "$MR_PROFILE"; then MR_DROP_STABLE+=("$field"); MR_ANY_CHANGE=1; fi
    done
  fi
  echo "==> The hosted runners' image, in $MR_PROFILE"
  if [ "$MR_FROM" = "$MR_IMAGE" ]; then
    echo "    managed-runner   unchanged"
  else
    echo "    managed-runner   $MR_FROM"
    echo "                  -> $MR_IMAGE"
  fi
  for field in "${MR_FIELDS[@]}"; do
    [ -n "${MR_WANT[$field]}" ] || continue
    if [ "${MR_CHANGES[$field]}" = 1 ]; then
      printf '    %-16s %s\n' "$field" "${MR_HAS[$field]:-(none)}"
      echo "                  -> ${MR_WANT[$field]}"
    else
      printf '    %-16s unchanged\n' "$field"
    fi
  done
  if [ "$MR_DROP_PREVIOUS" = 1 ]; then
    printf '    %-16s %s\n' previousImage "none: $MR_FROM is not pinned by digest"
  fi
  for field in "${MR_DROP_STABLE[@]}"; do
    printf '    %-16s %s\n' "$field" "none: this release pins no stable image beside runner.image"
  done
  if [ "$MR_FROM" != "$MR_IMAGE" ] || [ "$MR_ANY_CHANGE" = 1 ]; then
    echo "    The profile is changed before the apiserver is replaced, which reads it as it starts. Each hosted runner"
    echo "    moves onto it once it is idle: drained, and woken at once on the new image, on the same volume."
  fi
fi

# A pinned stable image is the operator's, so this deploy never writes it, but an apiserver started on a profile whose
# stable image the registry does not serve would make every account without Beta updates a runner that cannot start. It
# is refused before anything changes, as a missing sandbox image is (below).
if [ -n "$MR_STABLE_PINNED" ]; then
  echo "==> The hosted runners' stable image, pinned in $K8S_PROFILE (runner.stableImagePinned)"
  if ! out="$(docker manifest inspect --insecure "$MR_STABLE_PINNED" 2>&1 >/dev/null)"; then
    case "$out" in
      *"no such manifest"*|*"manifest unknown"*|*"not found"*)
        refuse "error: $K8S_PROFILE pins runner.stableImage $MR_STABLE_PINNED (runner.stableImagePinned)," \
          "       which is not in its registry. Publish that release's hosted runners' image (ORBIT_REGISTRY=<registry>" \
          "       deploy/two-stage/publish-managed-runner.sh <tag>, on the build host) and write the digest it prints," \
          "       or remove runner.stableImagePinned to have the deploy write the newest stable release's image." ;;
      *)
        refuse "error: could not ask the registry whether $K8S_PROFILE's pinned runner.stableImage, $MR_STABLE_PINNED, is there: $out" ;;
    esac
  fi
  printf '    %-16s %s: in the registry, kept as the profile has it\n' stableImage "$MR_STABLE_PINNED"
  if [ -n "$MR_STABLE_REV" ]; then
    echo "    This release's stable image, $MR_STABLE_IMAGE (version $MR_STABLE_VER), is not written while the pin is there"
  elif [ "$MR_STABLE_IMAGE" = none ]; then
    echo "    This release pins no stable image of its own; the pinned one is not taken away while the pin is there"
  fi
fi

# The sandboxes' two images (docs/sandbox-design.md §4.3, §4.5), where the profile has a sandbox section: sandbox.baseImage,
# every run Pod's, and sandbox.defaultImage.image, a sandbox_create's that names none. The node pulls both by digest from
# the registry (deploy/two-stage/publish-sandbox-images.sh pushed them), so a profile naming one the registry does not
# serve would start an apiserver whose every sandbox fails. It is refused before anything changes, on every deploy and
# plan, the switch on or off. This deploy never writes either: the operator does, from the publish script's output.
if [ -n "$K8S_PROFILE" ] && json_strings "$K8S_PROFILE" | grep -q '^sandbox\.'; then
  echo "==> The sandboxes' images, in $K8S_PROFILE"
  for path in sandbox.baseImage sandbox.defaultImage.image; do
    ref="$(json_at "$K8S_PROFILE" "$path")"
    if ! [[ "$ref" =~ ^[^[:space:]@]+@sha256:[0-9a-f]{64}$ ]]; then
      refuse "error: $K8S_PROFILE's $path is ${ref:-missing}, not an image pinned by digest (<repository>@sha256:<64 hex>)." \
        "       Write it from deploy/two-stage/publish-sandbox-images.sh's output for the release, then deploy again."
    fi
    if ! out="$(docker manifest inspect --insecure "$ref" 2>&1 >/dev/null)"; then
      case "$out" in
        *"no such manifest"*|*"manifest unknown"*|*"not found"*)
          refuse "error: $K8S_PROFILE's $path, $ref, is not in its registry. Publish the release's sandbox images" \
            "       (ORBIT_REGISTRY=<registry> deploy/two-stage/publish-sandbox-images.sh <tag>, on the build host) and write" \
            "       the digests it prints into the profile, or remove the profile's sandbox section." ;;
        *)
          refuse "error: could not ask the registry whether $K8S_PROFILE's $path, $ref, is there: $out" ;;
      esac
    fi
    printf '    %-26s %s: in the registry\n' "$path" "$ref"
  done
fi

# Every image, before anything changes. Each comes from the registry, or this release is not one this host can run.
while read -r image; do
  case "$image" in
    "$REGISTRY"/*) ;;
    *)
      refuse "error: this release names $image, which is not in $REGISTRY: a two-stage deploy builds nothing here, and" \
        "       every image comes from the registry. postgres and pgbackup take theirs from deploy/postgres-pinned.yml," \
        "       which this host's COMPOSE_FILE (in .env) has to list after docker-compose.yml."
      ;;
  esac
done < <(release_dc config --images "${DEPLOYED[@]}")
if [ "$PLAN" = 1 ]; then
  put_back
  echo "✓ Planned $COMMIT on $(hostname). Nothing was pulled, written or brought up, and this host's files are as they were."
  exit 0
fi
echo "==> Pulling this release's images from $REGISTRY"
release_dc pull "${DEPLOYED[@]}" || refuse "error: an image of this release could not be pulled (above)."

# The release's names go into .env, so that any later `docker compose` here renders what this deploy ran. Only the lines
# between BEGIN and END are written, and the whole file is replaced by a rename: every other line stays as it was.
cp -p .env .upgrade/env.new
{
  awk -v begin="$BEGIN" -v end="$END" '$0 == begin { skip = 1; next } $0 == end { skip = 0; next } !skip' .env
  printf '%s\n' "$BEGIN" "${RELEASE_ENV[@]}" "$END"
} >.upgrade/env.new
mv -f .upgrade/env.new .env
rm -rf "$PREVIOUS"
if [ "$(docker compose config --hash '*' | sort)" != "$HASHES" ]; then
  echo "error: with the release's lines in .env, Compose renders something other than this release. Nothing was" >&2
  echo "       recreated; check the lines between \"$BEGIN\" and \"$END\" in .env." >&2
  exit 1
fi

# The hosted runners' profile names the release's image, the commit it was built from, the version it reports and, where
# the image changes, the one before it, in one rename, with the profile it replaces kept beside it. The apiserver reads it
# only as it starts: one this release does not replace otherwise is replaced for it, also when only the revision or the
# version was missing or wrong.
if [ -n "$MR_PROFILE" ] && { [ "$MR_FROM" != "$MR_IMAGE" ] || [ "$MR_ANY_CHANGE" = 1 ]; }; then
  backup="$MR_PROFILE.bak-$(date -u +%Y%m%dT%H%M%SZ)-before-${COMMIT:0:12}"
  cp -p "$MR_PROFILE" "$backup"
  cp -p "$MR_PROFILE" "$MR_PROFILE.new"
  from_pattern="$(printf '%s' "$MR_FROM" | sed 's/[][\.*^$+?(){}]/\\&/g')"
  sed -E "s|(\"image\"[[:space:]]*:[[:space:]]*)\"$from_pattern\"|\\1\"$MR_IMAGE\"|" "$backup" >"$MR_PROFILE.new"
  want_lines="$(wc -l <"$backup")"
  # runner.image's own member, by the value it now has: the sandboxes' "image" names another one.
  runner_image="\"image\"[[:space:]]*:[[:space:]]*\"$(printf '%s' "$MR_IMAGE" | sed 's/[][\.*^$+?(){}|]/\\&/g')\""
  for field in "${MR_FIELDS[@]}"; do
    [ "${MR_CHANGES[$field]}" = 1 ] || continue
    want="${MR_WANT[$field]}"
    if [ -n "${MR_HAS[$field]}" ]; then
      sed -E -i "s|(\"$field\"[[:space:]]*:[[:space:]]*)\"[^\"]*\"|\\1\"$want\"|" "$MR_PROFILE.new"
    elif grep -q "\"$field\"" "$MR_PROFILE.new"; then
      sed -E -i "s|(\"$field\"[[:space:]]*:[[:space:]]*)[^,}]*|\\1\"$want\"|" "$MR_PROFILE.new"
    else
      # A new line before the image's own, indented as it is; a profile written on one line gets it inline.
      sed -E -i -e "s|^([[:space:]]+)($runner_image)|\\1\"$field\": \"$want\",\n\\1\\2|" \
        -e t -e "s|($runner_image)|\"$field\": \"$want\", \\1|" "$MR_PROFILE.new"
      if [ "$(wc -l <"$MR_PROFILE.new")" = $((want_lines + 1)) ]; then want_lines=$((want_lines + 1)); fi
    fi
  done
  drop=("${MR_DROP_STABLE[@]}")
  if [ "$MR_DROP_PREVIOUS" = 1 ]; then drop+=(previousImage); fi
  for field in "${drop[@]}"; do
    # With the comma after it, or, as the last of its object, the one before it; -z lets a match cross the lines.
    member="\"$field\"[[:space:]]*:[[:space:]]*(\"[^\"]*\"|[^],}\"[:space:]]+)"
    sed -z -E -i -e "s/$member[[:space:]]*,[[:space:]]*//" -e t -e "s/,[[:space:]]*$member//" "$MR_PROFILE.new"
    if [ "$(wc -l <"$MR_PROFILE.new")" = $((want_lines - 1)) ]; then want_lines=$((want_lines - 1)); fi
  done
  written=1
  for field in "${drop[@]}"; do
    if grep -qE "\"$field\"[[:space:]]*:" "$MR_PROFILE.new"; then written=0; fi
  done
  if [ "$(grep -cF "\"$MR_IMAGE\"" "$MR_PROFILE.new")" != 1 ] || [ "$(wc -l <"$MR_PROFILE.new")" != "$want_lines" ]; then written=0; fi
  for field in "${MR_FIELDS[@]}"; do
    want="${MR_WANT[$field]}"
    [ -n "$want" ] || continue
    if [ "$(grep -cE "\"$field\"[[:space:]]*:" "$MR_PROFILE.new")" != 1 ] \
      || [ "$(sed -nE "s/.*\"$field\"[[:space:]]*:[[:space:]]*\"([^\"]*)\".*/\\1/p" "$MR_PROFILE.new")" != "$want" ]; then
      written=0
    fi
  done
  named="$MR_IMAGE${MR_REV:+ at $MR_REV}${MR_VER:+, version $MR_VER}"
  if [ -n "${MR_WANT[stableImage]}" ]; then named="$named, and the stable image ${MR_WANT[stableImage]} (version $MR_STABLE_VER)"; fi
  if [ "$written" != 1 ]; then
    rm -f "$MR_PROFILE.new"
    fail "error: $MR_PROFILE could not be set to $named; it is as it was. Nothing was recreated."
  fi
  mv -f "$MR_PROFILE.new" "$MR_PROFILE"
  echo "==> $MR_PROFILE names $named (the one before is in $backup)"
  if [ "${STATE[apiserver]:-create}" = unchanged ]; then
    STATE[apiserver]=recreate
    FORCE[apiserver]=1
  fi
fi

# The operator's own scrape targets (docs/self-hosting.md, "Extra targets"), where the monitoring profile is on: no
# release ships them, and Prometheus, which runs as nobody, reads them.
if listed prometheus; then
  ( umask 022 && mkdir -p data/monitoring/targets/ceph data/monitoring/targets/app-domains-entry data/monitoring/targets/node data/monitoring/targets/postgres-standby data/monitoring/targets/kube-state-metrics data/monitoring/targets/kubelet data/monitoring/targets/registry ) \
    || echo "!!  warning: could not create data/monitoring/targets/{ceph,app-domains-entry,node,postgres-standby,kube-state-metrics,kubelet,registry}" >&2
fi
# From here on, plain `docker compose`, as anyone on this host would run it.
up() { docker compose up -d --wait --no-deps --no-build "$@"; }
# Without a gap, a web gateway this release recreates goes first, ahead of the apiserver, so that the gateway handing the
# apiserver and web over runs this release's gateway/nginx.conf.
if [ "$GAPLESS" = 1 ] && [ "${STATE[gateway]:-}" = recreate ]; then
  ORDERED=()
  for service in "${DEPLOYED[@]}"; do
    case "$service" in
      gateway) ;;
      apiserver) ORDERED+=(gateway apiserver) ;;
      *) ORDERED+=("$service") ;;
    esac
  done
  DEPLOYED=("${ORDERED[@]}")
fi
NOTICES=()
for service in "${DEPLOYED[@]}"; do
  state="${STATE[$service]:-create}"
  if { [ "$service" = apiserver ] || [ "$service" = web ]; } && [ "$GAPLESS" = 1 ] && [ "$state" = recreate ] \
    && [ "${RUNNING[$service]}" = true ]; then
    replace_without_a_gap "$service"
    continue
  fi
  case "$service" in
    postgres)
      if [ "$state" = recreate ] && [ "${RUNNING[$service]}" = true ] && [ "$PULL_BASE" != 1 ]; then
        NOTICES+=("!!  postgres was NOT recreated: its configuration in this release differs from the one it runs. To apply it,
!!  accepting a database restart: upgrade.sh --pull-base --deploy $COMMIT")
      elif [ "$state" != unchanged ]; then
        echo "==> postgres: $state"
        up postgres
      fi
      ;;
    apiserver)
      echo "==> apiserver: $state (it applies database migrations as it starts)"
      up ${FORCE[apiserver]:+--force-recreate} apiserver
      retire_leftover apiserver "$(name_of "$(running apiserver)")"
      ;;
    web)
      echo "==> web: $state"
      up web
      retire_leftover web "$(name_of "$(running web)")"
      ;;
    pgbackup)
      # As on a single host, with one difference: a sidecar this host has never run is created, as the first deploy needs.
      if [ "$state" != create ] && [ "${RUNNING[$service]}" != true ]; then
        NOTICES+=("!!  pgbackup was NOT updated: it is stopped here, so its script and mounts stay as they were. To update it,
!!  run this in $DIR: docker compose up -d --no-deps --force-recreate pgbackup")
      elif [ -n "${FORCE[$service]:-}" ]; then
        echo "==> pgbackup: recreated to run this release's ${MOUNTED[$service]#* }"
        up --force-recreate pgbackup
      else
        echo "==> pgbackup: $state"
        up pgbackup
      fi
      ;;
    *)
      # db-proxy, nats and gateway, recreated for the file the plan found they do not run: db-proxy's haproxy.cfg ends every
      # database connection once, and the apiserver's reconnect on their own (docs/postgres-standby.md); nats.conf ends
      # the apiserver's and the link gateway's connections to NATS once, and both reconnect on their own.
      if [ -n "${FORCE[$service]:-}" ]; then
        echo "==> $service: recreated to run this release's ${MOUNTED[$service]#* }"
        up --force-recreate "$service"
      else
        echo "==> $service: $state"
        up "$service"
      fi
      ;;
  esac
done

echo "==> Stack status"
docker compose ps
if [ "$PRUNE" = 1 ]; then
  echo "==> Pruning dangling images"
  docker image prune -f
fi
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $COMMIT link-gateway=$LINK_TAG" >>.upgrade/history

# Earlier releases' images. Every release pulls its own apiserver and web image (about 2.5 GB together) and nothing
# else removes them, so they filled production's disk (2026-11-18: 77 releases, 137 GB, 6.6 GB left). The images of
# the last KEEP_RELEASES releases in .upgrade/history stay for a quick rollback; an older one is in the registry and a
# rollback to it pulls it again. Docker refuses an image a container uses, and that refusal is kept.
KEEP_RELEASES=3
remove_earlier_release_images() {
  local keep_tags removed=0 ref
  keep_tags=" $(tail -n "$KEEP_RELEASES" .upgrade/history | awk '{ print $2; sub(/^link-gateway=/, "", $3); print $3 }' | tr '\n' ' ') "
  while IFS= read -r ref; do
    case "$ref" in "$REGISTRY"/orbit-apiserver:* | "$REGISTRY"/orbit-web:* | "$REGISTRY"/orbit-link-gateway:*) ;; *) continue ;; esac
    case "$keep_tags" in *" ${ref##*:} "*) continue ;; esac
    if docker rmi "$ref" >/dev/null 2>&1; then removed=$((removed + 1)); fi
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}}')
  echo "==> Earlier release images: $removed removed; the last $KEEP_RELEASES releases' kept"
}
remove_earlier_release_images
for notice in ${NOTICES[@]+"${NOTICES[@]}"}; do printf '%s\n' "$notice" >&2; done
echo "✓ Deployed $COMMIT on $(hostname). Its releases so far, newest last, are in $DIR/.upgrade/history."
