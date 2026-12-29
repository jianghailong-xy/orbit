#!/usr/bin/env bash
# The preview listener behind a Cloudflare tunnel (gateway/preview-listener/README.md, "Behind a Cloudflare tunnel"),
# rehearsed on stand-ins in a Compose project of its own, removed at the end: this checkout's gateway/, with a container
# standing in for cloudflared that does what Cloudflare and cloudflared do to a request (CF-Connecting-IP replaced with
# the visitor's address, X-Forwarded-For appended to) and sends it to http://gateway:80. The stand-in apiserver finds
# the visitor with the real apiserver's code, cut out of src/apiserver/src/shared/public-surface.guard.ts.
#
#   scripts/runner-link/gateway-tunnel-check.sh [--image IMAGE] [--old-image IMAGE] [--keep]
#
# What it checks, and prints as it goes:
#   1. nginx -t with no trusted proxy, with Cloudflare's ranges and with the tunnel's address, on both images.
#   2. The layout before: two visitors through the tunnel are one address, and one exhausts the other's limit.
#   3. The README's steps on that running layout: what each interrupts, and that the gateway is not recreated.
#   4. The rule: two visitors are two addresses to the App, the apiserver and the limits; a direct client over IPv4 and
#      IPv6, a container on the default network, and one that takes cloudflared's address there choose nothing.
#   5. The rule again after both containers are recreated with other default addresses; the gateway without cloudflared.
#   6. Why not the whole network: trusting it lets the IPv6 client forge its address, so the controls above can fail.
#   7. The README's undo.
#   The main Orbit host's answers are compared, byte for byte, before and after.
#
# The tunnel network's range is fixed, so two runs at once on one host refuse each other.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
image=nginx:alpine
old_image=nginx:1.25-alpine
keep=0
while [ $# -gt 0 ]; do
  case "$1" in
    --image) image="$2"; shift 2 ;;
    --old-image) old_image="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) echo "unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done
for tool in docker curl node; do command -v "$tool" >/dev/null || { echo "$tool is required" >&2; exit 2; }; done

project="orbit-tunnel-check-$$"
work="$(mktemp -d)"
failures=0
log() { echo "==> $*"; }
ok() { echo "  ok: $*"; }
fail() { echo "  FAIL: $*"; failures=$((failures + 1)); }
is() { if [ "$2" = "$3" ]; then ok "$1 ($3)"; else fail "$1: expected $2, got $3"; fi; }
# Compose as the README runs it: in the deployment's directory, with the files its .env lists.
dc() { (cd "$work" && docker compose "$@"); }
cleanup() {
  jobs -p | xargs -r kill 2>/dev/null || true
  docker ps -aq --filter "label=$project" | xargs -r docker rm -f >/dev/null 2>&1 || true
  if [ "$keep" = 1 ]; then
    echo "kept: cd $work && docker compose down -v"
  else
    dc down -v --remove-orphans >/dev/null 2>&1 || true
    docker network rm "${project}_tunnel" >/dev/null 2>&1 || true
    rm -rf "$work"
  fi
}
trap cleanup EXIT

cp -r "$repo/gateway" "$work/gateway"
listener="$work/gateway/preview-listener"
rm -f "$listener"/http/*.conf "$listener"/server/*.conf "$listener"/trusted-proxies/*.conf
sed -e 's/__PREVIEW_DOMAIN__/preview.test/g' -e 's/__PREVIEW_EDGE_UPSTREAM__/preview-edge:30421/g' \
  "$listener/http/preview.conf.example" > "$listener/http/preview.conf"

log "1. nginx -t with and without the new configuration"
loading=()
loads() { # image, what, trusted-proxies example or nothing; each in a directory of its own, all at once
  local dir="$work/loads-${#loading[@]}"
  cp -r "$listener" "$dir"
  if [ -n "$3" ]; then cp "$dir/trusted-proxies/$3" "$dir/trusted-proxies/cloudflare.conf"; fi
  docker run --rm --label "$project" -v "$work/gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro" \
    -v "$dir:/etc/nginx/preview-listener:ro" "$1" nginx -t > "$dir.out" 2>&1 &
  loading+=("$! $1: $2")
}
for img in "$image" "$old_image"; do
  loads "$img" "no trusted proxy" ""
  loads "$img" "Cloudflare's ranges" cloudflare.conf.example
  loads "$img" "the tunnel's address" tunnel.conf.example
done
for i in "${!loading[@]}"; do
  if wait "${loading[$i]%% *}"; then ok "${loading[$i]#* }"; else fail "${loading[$i]#* }: $(cat "$work/loads-$i.out")"; fi
done

# --- Stand-ins --------------------------------------------------------------------------------------------------------
{
  echo "import { BlockList, isIP } from 'node:net';"
  echo "type Request = any;"
  sed -n '/^export function trustedProxies/,/^export function cameThroughTrustedProxy/p' \
    "$repo/src/apiserver/src/shared/public-surface.guard.ts" | sed '$d'
} > "$work/visitor.ts"
grep -q '^export function visitorAddress' "$work/visitor.ts" || { echo "visitorAddress was not found" >&2; exit 1; }
cat > "$work/apiserver.mjs" <<'JS'
import http from 'node:http';
import { visitorAddress } from './visitor.ts';
http.createServer((req, res) => {
  const seen = { visitor: visitorAddress(req), realIp: req.headers['x-real-ip'], forwardedFor: req.headers['x-forwarded-for'] };
  if (req.url === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const tick = setInterval(() => res.write('data: tick\n\n'), 200);
    res.on('close', () => clearInterval(tick));
    return;
  }
  if (req.url.startsWith('/api/preview/authorize')) {
    res.writeHead(200, {
      'x-orbit-preview-target': JSON.stringify(seen),
      ...(req.headers.host.startsWith('permanent') ? { 'x-orbit-preview-permanent': '1' } : {}),
    });
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(`${JSON.stringify(seen)}\n`);
}).listen(3000);
JS
cat > "$work/edge.mjs" <<'JS'
import http from 'node:http';
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(`${JSON.stringify({ app: req.headers['x-real-ip'], apiserver: JSON.parse(req.headers['x-orbit-preview-target']) })}\n`);
}).listen(30421);
JS
# Cloudflare and cloudflared: `x-visitor` says which address the visitor connected to Cloudflare from.
cat > "$work/cloudflared.mjs" <<'JS'
import http from 'node:http';
http.createServer((req, res) => {
  const { 'x-visitor': visitor, ...headers } = req.headers;
  headers['cf-connecting-ip'] = visitor;
  headers['x-forwarded-for'] = [req.headers['x-forwarded-for'], visitor].filter(Boolean).join(', ');
  const origin = http.request('http://gateway:80', { path: req.url, method: req.method, headers, agent: false }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  origin.on('error', (error) => { res.writeHead(502); res.end(`${error.message}\n`); });
  req.pipe(origin);
}).listen(8080);
JS
# COUNT requests, 40 at a time, under the 64 open streams an App may have (past those nginx answers 503, not a limit's 429):
# <base> <host> <count> <visitor header> <visitor, or "rotate" for a new one each time>
cat > "$work/burst.mjs" <<'JS'
import http from 'node:http';
const [base, host, count, header, visitor] = process.argv.slice(2);
const one = (i) => new Promise((resolve, reject) => {
  const as = visitor === 'rotate' ? `203.0.113.${i % 250}` : visitor;
  http.get(`${base}/burst`, { agent: false, headers: { host, [header]: as } }, (res) => {
    res.resume();
    res.on('end', () => resolve(res.statusCode));
  }).on('error', reject);
});
const answers = [];
let next = 0;
await Promise.all(Array.from({ length: 40 }, async () => { while (next < Number(count)) answers.push(await one(next++)); }));
const of = (status) => answers.filter((s) => s === status).length;
console.log(`${of(200)} answered, ${of(429)} refused, ${answers.length - of(200) - of(429)} other`);
JS
# A request every 50 ms until stopped: how many failed, and the longest time without an answer.
cat > "$work/watch.mjs" <<'JS'
import http from 'node:http';
const [url, host, visitor] = process.argv.slice(2);
let sent = 0, failed = 0, last = Date.now(), longest = 0;
const timer = setInterval(() => {
  sent += 1;
  const bad = () => { failed += 1; };
  const req = http.get(url, { agent: false, timeout: 2000, headers: { host, 'x-visitor': visitor } }, (res) => {
    res.resume();
    if (res.statusCode !== 200) return bad();
    longest = Math.max(longest, Date.now() - last);
    last = Date.now();
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', bad);
}, 50);
process.on('SIGTERM', () => {
  clearInterval(timer);
  console.log(`${failed} of ${sent} failed; longest gap ${(longest / 1000).toFixed(1)} s`);
  process.exit(0);
});
JS

trusted="$(awk '$1 == "set_real_ip_from" { sub(/;$/, "", $2); printf "%s ", $2 }' "$listener/trusted-proxies/cloudflare.conf.example")"
cat > "$work/docker-compose.yml" <<YAML
name: $project
services:
  apiserver:
    image: node:24
    init: true
    command: ["node", "/srv/apiserver.mjs"]
    environment: { TRUSTED_PROXIES: "$trusted" }
    volumes: ["./apiserver.mjs:/srv/apiserver.mjs:ro", "./visitor.ts:/srv/visitor.ts:ro"]
  preview-edge:
    image: node:24
    init: true
    command: ["node", "/edge.mjs"]
    volumes: ["./edge.mjs:/edge.mjs:ro"]
  gateway:
    image: $image
    ports: ["80"]
    volumes:
      - ./gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./gateway/preview-listener:/etc/nginx/preview-listener:ro
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/healthz"]
      interval: 1s
YAML
# Stands for the deployment's own file with cloudflared. Its published port is the visitor's way to "Cloudflare".
cat > "$work/cloudflared.yml" <<'YAML'
services:
  cloudflared:
    image: node:24
    init: true
    command: ["node", "/cloudflared.mjs"]
    ports: ["127.0.0.1::8080"]
    volumes: ["./cloudflared.mjs:/cloudflared.mjs:ro"]
YAML
before_files=docker-compose.yml:cloudflared.yml
after_files=$before_files:gateway/preview-listener/tunnel.compose.yml
echo "COMPOSE_FILE=$before_files" > "$work/.env"

# --- Asking ----------------------------------------------------------------------------------------------------------
forged=203.0.113.66
forge=(-H "CF-Connecting-IP: $forged" -H "X-Real-IP: $forged" -H "X-Forwarded-For: $forged")
lan4="$(node -p 'Object.values(require("node:os").networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address ?? ""')"
container() { dc ps -aq "$1"; }
address() { # service, network: its address there, or nothing
  docker inspect -f "{{with index .NetworkSettings.Networks \"${project}_$2\"}}{{.IPAddress}}{{end}}" "$(container "$1")"
}
ports() {
  port4="$(docker inspect -f '{{range index .NetworkSettings.Ports "80/tcp"}}{{.HostIp}} {{.HostPort}}{{"\n"}}{{end}}' "$(container gateway)" | awk '$1 == "0.0.0.0" { print $2 }')"
  port6="$(docker inspect -f '{{range index .NetworkSettings.Ports "80/tcp"}}{{.HostIp}} {{.HostPort}}{{"\n"}}{{end}}' "$(container gateway)" | awk '$1 == "::" { print $2 }')"
  tunnel="http://$(dc port cloudflared 8080 2>/dev/null || true)"
}
ready() {
  ports
  for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null --max-time 2 -H 'Host: orbit.test' "http://127.0.0.1:$port4/api/health" 2>/dev/null \
      && { [ -z "$(container cloudflared)" ] || curl -fsS -o /dev/null --max-time 2 -H 'Host: app.preview.test' -H 'X-Visitor: 203.0.113.1' "$tunnel/" 2>/dev/null; }; then return 0; fi
    sleep 0.5
  done
  fail "the stand-ins did not become ready"; dc logs --tail 20; exit 1
}
# What the App and the apiserver took a request's address for: "<App's X-Real-IP> <apiserver's visitor>".
seen() { node -e 'let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => {
  try { const b = JSON.parse(s); console.log(b.app, b.apiserver.visitor); } catch { console.log("no answer:", s.trim().slice(0, 200)); } })'; }
app() { curl -gsS --max-time 5 -H 'Host: app.preview.test' "$@" 2>&1 | seen; }
through_tunnel() { app -H "X-Visitor: $1" "${@:2}" "$tunnel/"; }
bursts=0
burst() { # app kind, visitor who floods, other visitor -> $flood and $other
  bursts=$((bursts + 1))
  flood="$(node "$work/burst.mjs" "$tunnel" "$1-$bursts.preview.test" "$2" x-visitor "$3")"
  other="$(node "$work/burst.mjs" "$tunnel" "$1-$bursts.preview.test" 10 x-visitor "$4")"
}
main_host() { # every way in, with and without forged headers, exactly as the apiserver is told
  local to
  for to in "127.0.0.1:$port4" "$lan4:$port4" "[::1]:$port6"; do
    curl -gsS --max-time 5 -H 'Host: orbit.test' "http://$to/api/health"
    curl -gsS --max-time 5 -H 'Host: orbit.test' "${forge[@]}" "http://$to/api/health"
  done
}

rule() { # the rule and its negative controls, on whatever runs now
  local bridge own out
  bridge="$(docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' "${project}_default")"
  is "visitor 203.0.113.10 through the tunnel, to the App and the apiserver" "203.0.113.10 203.0.113.10" "$(through_tunnel 203.0.113.10)"
  is "visitor 2001:db8::20 through the tunnel" "2001:db8::20 2001:db8::20" "$(through_tunnel 2001:db8::20)"
  is "a visitor's own forged headers through the tunnel change nothing" "203.0.113.11 203.0.113.11" "$(through_tunnel 203.0.113.11 "${forge[@]}")"
  burst permanent 400 203.0.113.12 203.0.113.13
  if [[ "$flood" != *" 0 refused, "* && "$flood" == *" 0 other" ]] && [ "$other" = "10 answered, 0 refused, 0 other" ]; then
    ok "permanent App: one visitor's 400 requests: $flood; another's 10: $other"
  else fail "permanent App: one visitor: $flood; another: $other"; fi
  burst timed 120 203.0.113.14 203.0.113.15
  if [[ "$flood" != *" 0 refused, "* && "$flood" == *" 0 other" ]] && [ "$other" = "10 answered, 0 refused, 0 other" ]; then
    ok "timed App: one visitor's 120 requests: $flood; another's 10: $other"
  else fail "timed App: one visitor: $flood; another: $other"; fi

  is "direct client over IPv4, forging all three headers, stays itself" "$lan4 $lan4" "$(app "${forge[@]}" "http://$lan4:$port4/")"
  is "direct client over IPv4 loopback stays what Docker relays it as" "$bridge $bridge" "$(app "${forge[@]}" "http://127.0.0.1:$port4/")"
  if [ -n "$port6" ]; then
    is "direct client over IPv6, relayed by Docker from the bridge's own address, stays that" "$bridge $bridge" "$(app "${forge[@]}" "http://[::1]:$port6/")"
  else fail "IPv6 control NOT RUN: Docker published no IPv6 port here"; fi
  bursts=$((bursts + 1))
  out="$(node "$work/burst.mjs" "http://127.0.0.1:$port4" "permanent-$bursts.preview.test" 400 cf-connecting-ip rotate)"
  if [[ "$out" != *" 0 refused, "* && "$out" == *" 0 other" ]]; then ok "a direct client that claims a new address each time is still limited as one: $out"
  else fail "a direct client escaped the limit: $out"; fi

  # Another container on the default network, by the gateway's name; then by its address on the tunnel's network.
  docker run -d --rm --label "$project" --name "$project-stranger" --network "${project}_default" --cap-add NET_ADMIN "$image" sleep 300 >/dev/null
  own="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$project-stranger")"
  is "another container on the default network stays itself" "$own $own" \
    "$(docker exec "$project-stranger" curl -sS --max-time 5 -H 'Host: app.preview.test' "${forge[@]}" http://gateway/ 2>&1 | seen)"
  if docker exec "$project-stranger" curl -sS -o /dev/null --max-time 2 http://10.251.7.2/healthz 2>/dev/null; then
    fail "another container reached the gateway on the tunnel's network"
  else ok "it cannot reach the gateway on the tunnel's network"; fi
  docker exec "$project-stranger" ip addr add 10.251.7.3/32 dev eth0
  if docker exec "$project-stranger" curl -sS -o /dev/null --max-time 2 --interface 10.251.7.3 http://gateway/healthz 2>/dev/null; then
    fail "another container connected from cloudflared's address"
  else ok "with cloudflared's address on its own interface, its connection from that address is never made"; fi
  docker rm -f "$project-stranger" >/dev/null
}

# --- 2. Before --------------------------------------------------------------------------------------------------------
log "2. the layout before: Cloudflare's ranges trusted, one network"
cp "$listener/trusted-proxies/cloudflare.conf.example" "$listener/trusted-proxies/cloudflare.conf"
dc up -d --wait >/dev/null 2>&1 || { dc logs --tail 20; exit 1; }
ready
old="$(address cloudflared default)"
is "the fault, first visitor" "$old $old" "$(through_tunnel 203.0.113.10)"
is "the fault, second visitor" "$old $old" "$(through_tunnel 203.0.113.11)"
burst permanent 400 203.0.113.12 203.0.113.13
if [[ "$other" != *" 0 refused"* ]]; then ok "the fault: one visitor's 400 requests ($flood) refuse another's ($other)"
else fail "the fault did not show: $flood; $other"; fi
main_host > "$work/main.before"

# --- 3. The README's steps on the running layout ----------------------------------------------------------------------
log "3. switching on, on the running layout"
gateway_id="$(container gateway)"
node "$work/watch.mjs" "http://127.0.0.1:$port4/api/health" orbit.test - > "$work/watch.main" & watch_main=$!
curl -sSN -H 'Host: orbit.test' "http://127.0.0.1:$port4/api/events" > "$work/stream" 2>/dev/null & stream=$!
sleep 1
sed -i "s|^COMPOSE_FILE=.*|COMPOSE_FILE=$after_files|" "$work/.env"
dc config -q
dc create --no-recreate cloudflared >/dev/null 2>&1
docker network connect --ip 10.251.7.2 "${project}_tunnel" "$gateway_id"
mv "$listener/trusted-proxies/cloudflare.conf" "$listener/trusted-proxies/cloudflare.conf.before-tunnel"
cp "$listener/trusted-proxies/tunnel.conf.example" "$listener/trusted-proxies/cloudflare.conf"
docker exec "$gateway_id" nginx -t -q && docker exec "$gateway_id" nginx -s reload 2>/dev/null
is "the tunnel still works between the steps, counted as before" "$old $old" "$(through_tunnel 203.0.113.10)"
started=$(date +%s%N)
dc up -d --no-deps cloudflared >/dev/null 2>&1
ready
echo "  --: cloudflared recreated and answering after $(((($(date +%s%N) - started)) / 1000000)) ms (a stand-in: the real one also reconnects to Cloudflare)"
sleep 1
kill -TERM "$watch_main"; wait "$watch_main" || true
result="$(cat "$work/watch.main")"
if [[ "$result" == "0 of "* ]]; then ok "the main Orbit host throughout: $result"; else fail "the main Orbit host was interrupted: $result"; fi
if kill -0 "$stream" 2>/dev/null; then ok "a stream opened on it before the steps is still open ($(grep -c tick "$work/stream") events)"; else fail "a stream on it was cut"; fi
kill "$stream" 2>/dev/null || true
is "the gateway was not recreated" "$gateway_id" "$(container gateway)"
made="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$gateway_id")"
if [ "gateway $made" != "$(dc config --hash gateway)" ]; then ok "the next deploy recreates it once: its Compose configuration changed"
else fail "the README says the next deploy recreates the gateway, and Compose sees no change"; fi

log "4. the rule and its negative controls"
rule
main_host > "$work/main.after"
if cmp -s "$work/main.before" "$work/main.after"; then
  ok "the main Orbit host tells the apiserver the same as before, on every way in ($(wc -l < "$work/main.after") answers compared)"
else fail "the main Orbit host changed: $(diff "$work/main.before" "$work/main.after" || true)"; fi

# --- 5. Recreated ----------------------------------------------------------------------------------------------------
log "5. both recreated, with other addresses on the default network"
was="$(address cloudflared default) $(address gateway default)"
dc rm -sf cloudflared gateway >/dev/null 2>&1
# Two containers take the addresses that came free.
for i in 1 2; do docker run -d --rm --label "$project" --name "$project-filler-$i" --network "${project}_default" "$image" sleep 300 >/dev/null; done
if dc up -d --wait --no-deps gateway >/dev/null 2>&1; then ok "the gateway starts, healthy, with no cloudflared container"
else fail "the gateway does not start without cloudflared: $(dc logs --tail 5 gateway)"; fi
ready
is "a direct client with cloudflared absent stays itself" "$lan4 $lan4" "$(app "${forge[@]}" "http://$lan4:$port4/")"
dc up -d --no-deps cloudflared >/dev/null 2>&1
ready
now="$(address cloudflared default) $(address gateway default)"
if [ "${was% *}" != "${now% *}" ] && [ "${was#* }" != "${now#* }" ]; then ok "both default addresses changed: $was -> $now"
else fail "the default addresses did not both change: $was -> $now"; fi
rule
dc up -d --force-recreate --no-deps cloudflared >/dev/null 2>&1; ready
is "cloudflared recreated alone" "203.0.113.10 203.0.113.10" "$(through_tunnel 203.0.113.10)"
dc up -d --wait --force-recreate --no-deps gateway >/dev/null 2>&1; ready
is "the gateway recreated alone" "203.0.113.10 203.0.113.10" "$(through_tunnel 203.0.113.10)"
main_host > "$work/main.recreated"
if cmp -s "$work/main.before" "$work/main.recreated"; then ok "the main Orbit host is still as before"
else fail "the main Orbit host changed: $(diff "$work/main.before" "$work/main.recreated" || true)"; fi

# --- 6. The rule not taken --------------------------------------------------------------------------------------------
log "6. why not the default network's whole range"
range="$(docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' "${project}_default")"
echo "set_real_ip_from $range;" >> "$listener/trusted-proxies/cloudflare.conf"
docker exec "$(container gateway)" nginx -s reload 2>/dev/null; sleep 1
is "trusting $range lets the direct IPv6 client choose its address" "$forged $forged" "$(app "${forge[@]}" "http://[::1]:$port6/")"
cp "$listener/trusted-proxies/tunnel.conf.example" "$listener/trusted-proxies/cloudflare.conf"
docker exec "$(container gateway)" nginx -s reload 2>/dev/null; sleep 1

# --- 7. Undo ---------------------------------------------------------------------------------------------------------
log "7. the README's undo"
mv "$listener/trusted-proxies/cloudflare.conf.before-tunnel" "$listener/trusted-proxies/cloudflare.conf"
docker exec "$(container gateway)" nginx -t -q && docker exec "$(container gateway)" nginx -s reload 2>/dev/null
sed -i "s|^COMPOSE_FILE=.*|COMPOSE_FILE=$before_files|" "$work/.env"
dc up -d --no-deps cloudflared >/dev/null 2>&1
docker network disconnect "${project}_tunnel" "$(container gateway)"
docker network rm "${project}_tunnel" >/dev/null
ready
old="$(address cloudflared default)"
is "Apps answer, counted as one address again" "$old $old" "$(through_tunnel 203.0.113.10)"
main_host > "$work/main.undone"
if cmp -s "$work/main.before" "$work/main.undone"; then ok "the main Orbit host is as before"
else fail "the main Orbit host changed: $(diff "$work/main.before" "$work/main.undone" || true)"; fi

[ "$failures" = 0 ] && echo "PASS: all tunnel checks passed" || { echo "FAIL: $failures check(s) failed" >&2; exit 1; }
