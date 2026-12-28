#!/usr/bin/env bash
# The web gateway's preview listener (gateway/preview-listener/README.md, Milestone P5), checked on stand-ins:
# loads gateway/nginx.conf with and without gateway/preview-listener/ mounted, verifies /.orbit/* goes to the
# apiserver, other *.PREVIEW_DOMAIN requests run auth_request to /api/preview/authorize and forward sanitized Cookie +
# X-Orbit-Preview-Target to the edge, Domain=PREVIEW_DOMAIN is rewritten on Set-Cookie, X-Robots-Tag is enforced,
# code= on /.orbit/auth is redacted from access logs, and existing routes are unchanged when unmounted.
#
#   scripts/runner-link/gateway-preview-check.sh [--image IMAGE] [--old-image IMAGE] [--keep]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
image=nginx:alpine
old_image=nginx:1.25-alpine
preview_template="${ORBIT_PREVIEW_CONF_TEMPLATE:-$repo/gateway/preview-listener/http/preview.conf.example}"
keep=0
while [ $# -gt 0 ]; do
  case "$1" in
    --image) image="$2"; shift 2 ;;
    --old-image) old_image="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done
for tool in docker curl openssl; do command -v "$tool" >/dev/null || { echo "$tool is required" >&2; exit 2; }; done

project="orbit-preview-routes-check-$$"
work="$(mktemp -d)"
failures=0
log() { echo "==> $*"; }
ok() { echo "  ok: $*"; }
fail() { echo "  FAIL: $*"; failures=$((failures + 1)); }
dc() { docker compose -p "$project" --project-directory "$work" -f "$work/compose.yml" "$@"; }
cleanup() {
  if [ "$keep" = 1 ]; then
    echo "kept: docker compose -p $project --project-directory $work -f $work/compose.yml down"
  else
    dc down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$work"
  fi
}
trap cleanup EXIT

# --- 1. nginx -t with and without gateway/preview-listener/ mounted ---------------------------------------------------
log "1. nginx -t with and without gateway/preview-listener/"
mkdir -p "$work/preview-listener/http" "$work/preview-listener/server" "$work/tls"
sed -e 's/__PREVIEW_DOMAIN__/preview.test/g' -e 's/__PREVIEW_EDGE_UPSTREAM__/preview-edge:30421/g' \
  "$preview_template" > "$work/preview-listener/http/preview.conf"

loads() {
  local img="$1"
  shift
  docker run --rm -v "$repo/gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro" "$@" "$img" nginx -t 2>&1
}
for img in "$image" "$old_image"; do
  if out="$(loads "$img")"; then
    ok "$img loads gateway/nginx.conf unmounted"
  else
    fail "$img refuses gateway/nginx.conf unmounted: $out"
  fi
  if out="$(loads "$img" -v "$work/preview-listener:/etc/nginx/preview-listener:ro")"; then
    ok "$img loads gateway/nginx.conf with preview-listener mounted"
  else
    fail "$img refuses preview-listener: $out"
  fi
done

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=*.preview.test' \
  -keyout "$work/tls/privkey.pem" -out "$work/tls/fullchain.pem" 2>/dev/null
cp "$repo/gateway/preview-listener/server/listen.conf.example" "$work/preview-listener/server/listen.conf"
if out="$(loads "$image" -v "$work/preview-listener:/etc/nginx/preview-listener:ro" -v "$work/tls:/etc/nginx/preview-tls:ro")"; then
  ok "$image loads preview-listener with optional TLS server/listen.conf"
else
  fail "$image refuses preview-listener with TLS server/listen.conf: $out"
fi
rm -f "$work/preview-listener/server/listen.conf"

mkdir -p "$work/preview-listener/trusted-proxies"
cp "$repo/gateway/preview-listener/trusted-proxies/cloudflare.conf.example" "$work/preview-listener/trusted-proxies/cloudflare.conf"
for img in "$image" "$old_image"; do
  if out="$(loads "$img" -v "$work/preview-listener:/etc/nginx/preview-listener:ro")"; then
    ok "$img loads preview-listener with Cloudflare trusted ranges"
  else
    fail "$img refuses preview-listener with Cloudflare trusted ranges: $out"
  fi
done
rm -f "$work/preview-listener/trusted-proxies/cloudflare.conf"

# --- 2. Stand-ins for apiserver and preview-edge ----------------------------------------------------------------------
cat > "$work/apiserver.mjs" <<'EOF'
import http from 'node:http';
let authorizations = 0;
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://apiserver');
  if (url.pathname === '/api/auth-count') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`${authorizations}\n`);
    return;
  }
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(req.headers['x-test-mode'] === 'address-main' ? `${req.headers['x-real-ip'] ?? ''}\n` : 'apiserver-ok\n');
    return;
  }
  if (url.pathname === '/.orbit/auth') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`apiserver-orbit-auth:${url.searchParams.get('code') ?? ''}\n`);
    return;
  }
  if (url.pathname === '/.orbit/stopped') {
    if (url.searchParams.get('format') === 'json') {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'PREVIEW_STOPPED' }));
    } else {
      res.writeHead(503, { 'content-type': 'text/html' });
      res.end('<html><body>This preview is stopped</body></html>');
    }
    return;
  }
  if (url.pathname === '/.orbit/public-warning') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>User-hosted content on Orbit Cloud</body></html>');
    return;
  }
  if (url.pathname === '/api/preview/authorize') {
    authorizations += 1;
    const mode = req.headers['x-test-mode'];
    if (mode === 'stopped') {
      res.writeHead(403, { 'x-orbit-preview-action': 'stopped' });
      res.end();
      return;
    }
    if (mode === 'stopped-json') {
      res.writeHead(403, { 'x-orbit-preview-action': 'stopped-json' });
      res.end();
      return;
    }
    if (mode === 'public-warning') {
      res.writeHead(403, { 'x-orbit-preview-action': 'public-warning' });
      res.end();
      return;
    }
    if (mode === 'not-found') {
      res.writeHead(403, { 'x-orbit-preview-action': 'not-found' });
      res.end();
      return;
    }
    const rawCookie = req.headers.cookie ?? '';
    const pairs = rawCookie.split(';').map((s) => s.trim()).filter(Boolean);
    const hasPreviewCookie = pairs.some((p) => p === '__Host-orbit_preview=secret_preview_tok');
    if (!hasPreviewCookie) {
      res.writeHead(401, {
        'set-cookie': '__Host-orbit_preview_nonce=nonce123; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300',
        'x-orbit-preview-action': 'challenge',
        'x-orbit-preview-location': `https://orbit.test/preview/open?host=${req.headers.host ?? ''}`,
      });
      res.end();
      return;
    }
    const sanitized = pairs.filter((p) => !p.startsWith('__Host-orbit_preview=')).join('; ');
    res.writeHead(200, {
      'x-orbit-preview-target': `signed-target:${req.headers['x-orbit-original-method'] ?? ''}:${req.headers['x-orbit-original-uri'] ?? ''}${mode === 'address' ? `:${req.headers['x-real-ip'] ?? ''}` : ''}${mode === 'facts' ? `:${req.headers['x-request-id'] ?? ''}` : ''}`,
      cookie: sanitized,
      ...(['permanent', 'legacy-permanent'].includes(mode) ? { 'x-orbit-preview-indexable': '1' } : {}),
      ...(['permanent', 'address'].includes(mode) ? { 'x-orbit-preview-permanent': '1' } : {}),
    });
    res.end();
    return;
  }
  res.writeHead(404);
  res.end('not-found\n');
}).listen(3000);
EOF

cat > "$work/edge.mjs" <<'EOF'
import http from 'node:http';
http.createServer((req, res) => {
  let bodyBytes = 0;
  req.on('data', (chunk) => { bodyBytes += chunk.length; });
  req.on('end', () => {
    res.writeHead(200, {
      'content-type': 'application/json',
      ...(req.url.startsWith('/plain') ? {} : { 'x-robots-tag': req.url.startsWith('/private') ? 'noindex' : 'all' }),
      'set-cookie': [
        'tenant_a=1; Domain=preview.test; Path=/; HttpOnly',
        'tenant_b=2; Domain=.preview.test; Path=/',
      ],
    });
    res.end(JSON.stringify({
      edge: true,
      url: req.url,
      target: req.headers['x-orbit-preview-target'] ?? null,
      cookie: req.headers.cookie ?? null,
      proto: req.headers['x-forwarded-proto'] ?? null,
      requestId: req.headers['x-request-id'] ?? null,
      bodyBytes,
    }));
  });
}).listen(30421);
EOF

cat > "$work/compose.unmounted.yml" <<EOF
services:
  apiserver:
    image: node:24
    command: ["node", "/apiserver.mjs"]
    init: true
    volumes: ["./apiserver.mjs:/apiserver.mjs:ro"]
  preview-edge:
    image: node:24
    command: ["node", "/edge.mjs"]
    init: true
    volumes: ["./edge.mjs:/edge.mjs:ro"]
  gateway:
    image: $image
    ports: ["127.0.0.1::80", "127.0.0.1::443"]
    volumes:
      - $repo/gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - $work/tls:/etc/nginx/preview-tls:ro
EOF

{
  cat "$work/compose.unmounted.yml"
  echo "      - ./preview-listener:/etc/nginx/preview-listener:ro"
} > "$work/compose.mounted.yml"

up_mode() {
  cp "$work/compose.$1.yml" "$work/compose.yml"
  dc up -d --wait --force-recreate >/dev/null 2>&1 || { dc logs gateway | tail -20; exit 1; }
  gw="http://$(dc port gateway 80)"
  local ready=""
  for _ in $(seq 1 30); do
    ready="$(curl -sS --max-time 2 -H 'Host: orbit.test' "$gw/api/health" 2>/dev/null || true)"
    if [ "$ready" = "apiserver-ok" ]; then
      return 0
    fi
    sleep 0.5
  done
  dc logs apiserver gateway | tail -20
  fail "apiserver did not become ready in time (last /api/health: $ready)"
}

cat > "$work/measure.mjs" <<'EOF'
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const [base, mode, host, visitor, countText, delayText] = process.argv.slice(2);
const count = Number(countText);
const delay = Number(delayText ?? 0);
const one = () => new Promise((resolve, reject) => {
  const req = http.request(`${base}/health`, {
    agent: false,
    headers: { host, 'x-test-mode': mode, 'cf-connecting-ip': visitor, cookie: '__Host-orbit_preview=secret_preview_tok' },
  }, (res) => {
    res.resume();
    res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end();
});
const statuses = [];
if (delayText !== undefined) {
  for (let i = 0; i < count; i += 1) {
    statuses.push(await one());
    if (delay) await sleep(delay);
  }
} else {
  statuses.push(...await Promise.all(Array.from({ length: count }, one)));
}
console.log(JSON.stringify({
  mode, count,
  ok: statuses.filter((s) => s === 200).length,
  tooMany: statuses.filter((s) => s === 429).length,
  notFound: statuses.filter((s) => s === 404).length,
  other: statuses.filter((s) => ![200, 404, 429].includes(s)).length,
}));
EOF

cat > "$work/flood.mjs" <<'EOF'
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const [base, host, secondsText] = process.argv.slice(2);
const deadline = Date.now() + Number(secondsText) * 1000;
const one = (visitor) => new Promise((resolve, reject) => {
  const req = http.request(`${base}/health`, {
    agent: false,
    headers: { host, 'x-test-mode': 'permanent', 'cf-connecting-ip': visitor, cookie: '__Host-orbit_preview=secret_preview_tok' },
  }, (res) => {
    res.resume();
    res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end();
});

const started = Date.now();
let floodAttempts = 0;
const floodStatuses = [];
const floodWorker = async () => {
  while (Date.now() < deadline) {
    floodAttempts += 1;
    floodStatuses.push(await one('203.0.113.30'));
  }
};
const normalStatuses = [];
const normalVisitor = async () => {
  while (Date.now() < deadline) {
    const before = Date.now();
    normalStatuses.push(await one('203.0.113.31'));
    await sleep(Math.max(0, 100 - (Date.now() - before)));
  }
};
await Promise.all([...Array.from({ length: 40 }, floodWorker), normalVisitor()]);
const elapsed = (Date.now() - started) / 1000;
console.log(JSON.stringify({
  floodAttempts,
  floodRequestsPerSecond: Math.round(floodAttempts / elapsed),
  floodOk: floodStatuses.filter((s) => s === 200).length,
  floodTooMany: floodStatuses.filter((s) => s === 429).length,
  normalAttempts: normalStatuses.length,
  normalOk: normalStatuses.filter((s) => s === 200).length,
  normalTooMany: normalStatuses.filter((s) => s === 429).length,
  normalOther: normalStatuses.filter((s) => s !== 200 && s !== 429).length,
}));
EOF

# --- 3. Unmounted: existing routes unchanged --------------------------------------------------------------------------
log "2. unmounted gateway: existing routes unchanged"
up_mode unmounted
health="$(curl -sS --max-time 5 -H 'Host: orbit.test' "$gw/api/health")"
[ "$health" = "apiserver-ok" ] && ok "unmounted /api/health reaches apiserver" || fail "unmounted /api/health got: $health"
unmounted_preview="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: p-3000-abc.preview.test' "$gw/.orbit/auth?code=x")"
[ "$unmounted_preview" = "502" ] && ok "unmounted gateway does not serve preview routes (orbit-web absent -> 502)" || fail "unmounted preview returned $unmounted_preview"

# --- 4. Mounted: preview routes, auth_request, Set-Cookie, X-Robots-Tag, log hygiene ----------------------------------
log "3. mounted preview-listener: routes, auth_request, Set-Cookie, X-Robots-Tag, log hygiene"
up_mode mounted

# Existing route still works
health="$(curl -sS --max-time 5 -H 'Host: orbit.test' "$gw/api/health")"
[ "$health" = "apiserver-ok" ] && ok "mounted gateway preserves /api/health on orbit.test" || fail "mounted /api/health got: $health"

# /.orbit/* reaches apiserver directly
auth_resp="$(curl -sS -D "$work/auth.hdr" -H 'Host: p-3000-abc.preview.test' "$gw/.orbit/auth?code=SECRET_AUTH_CODE_999&state=xyz")"
if [ "$auth_resp" = "apiserver-orbit-auth:SECRET_AUTH_CODE_999" ] && grep -qi '^x-robots-tag: noindex, nofollow, noarchive' "$work/auth.hdr"; then
  ok "/.orbit/auth reaches apiserver directly with X-Robots-Tag"
else
  fail "/.orbit/auth response=$auth_resp headers=$(cat "$work/auth.hdr")"
fi

# Unauthenticated request gets 302 challenge + nonce cookie
chal_code="$(curl -sS -o /dev/null -D "$work/chal.hdr" -w '%{http_code}' -H 'Host: p-3000-abc.preview.test' "$gw/app")"
if [ "$chal_code" = "302" ] && grep -qi '^location: https://orbit.test/preview/open' "$work/chal.hdr" && grep -qi '^set-cookie: __Host-orbit_preview_nonce=nonce123' "$work/chal.hdr"; then
  ok "unauthenticated request triggers 302 challenge with nonce Set-Cookie"
else
  fail "challenge code=$chal_code headers=$(cat "$work/chal.hdr")"
fi

# Authenticated request reaches edge with sanitized Cookie, signed target, X-Robots-Tag, and rewritten Set-Cookie Domain
edge_body="$(curl -sS -D "$work/edge.hdr" -H 'Host: p-3000-abc.preview.test' \
  -H 'Cookie: __Host-orbit_preview=secret_preview_tok; app_session=user123' \
  "$gw/app?foo=1&bar=2")"
if grep -q '"edge":true' <<<"$edge_body" \
  && grep -q '"target":"signed-target:GET:/app?foo=1&bar=2"' <<<"$edge_body" \
  && grep -q '"cookie":"app_session=user123"' <<<"$edge_body" \
  && ! grep -q '__Host-orbit_preview' <<<"$edge_body"; then
  ok "authenticated request reaches edge with X-Orbit-Preview-Target and sanitized Cookie (no __Host-orbit_preview)"
else
  fail "authenticated edge body unexpected: $edge_body"
fi

if grep -qi '^x-robots-tag: noindex, nofollow, noarchive' "$work/edge.hdr" && ! grep -qi '^x-robots-tag: all' "$work/edge.hdr"; then
  ok "X-Robots-Tag: noindex, nofollow, noarchive enforced (upstream header suppressed)"
else
  fail "X-Robots-Tag headers: $(grep -i x-robots-tag "$work/edge.hdr" || true)"
fi

robots_of() { # mode, path
  curl -sS -o /dev/null -D - -H 'Host: s-abc.preview.test' -H "X-Test-Mode: $1" \
    -H 'Cookie: __Host-orbit_preview=secret_preview_tok' "$gw$2" | tr -d '\r' | grep -i '^x-robots-tag:' || true
}
[ -z "$(robots_of permanent /plain)" ] && ok "an app public until turned off has no X-Robots-Tag" \
  || fail "a permanent app got: $(robots_of permanent /plain)"
[ "$(robots_of permanent /private)" = "X-Robots-Tag: noindex" ] && ok "its own X-Robots-Tag is kept" \
  || fail "a permanent app's own header became: $(robots_of permanent /private)"
[ "$(robots_of preview /plain)" = "X-Robots-Tag: noindex, nofollow, noarchive" ] && ok "a preview keeps noindex" \
  || fail "a preview got: $(robots_of preview /plain)"
case "$(robots_of permanent /.orbit/auth?code=x)" in
  *noindex*) ok "Orbit's own pages on a permanent app keep noindex" ;;
  *) fail "/.orbit/ of a permanent app lost noindex" ;;
esac

if grep -qiE '^set-cookie: tenant_a=1; Domain=p-3000-abc\.preview\.test;' "$work/edge.hdr" \
  && grep -qiE '^set-cookie: tenant_b=2; Domain=\.?p-3000-abc\.preview\.test;' "$work/edge.hdr" \
  && ! grep -qiE '^set-cookie:.*Domain=\.?preview\.test;' "$work/edge.hdr"; then
  ok "Set-Cookie Domain=preview.test and Domain=.preview.test rewritten to \$host"
else
  fail "Set-Cookie headers: $(grep -i set-cookie "$work/edge.hdr" || true)"
fi

# Stopped / public-warning / not-found actions
stopped_code="$(curl -sS -o "$work/stopped.html" -w '%{http_code}' -H 'Host: p-3000-abc.preview.test' -H 'X-Test-Mode: stopped' "$gw/app")"
if [ "$stopped_code" = "503" ] && grep -q 'This preview is stopped' "$work/stopped.html"; then
  ok "stopped preview returns 503 HTML via /.orbit/stopped"
else
  fail "stopped code=$stopped_code body=$(cat "$work/stopped.html")"
fi

warn_code="$(curl -sS -o "$work/warn.html" -w '%{http_code}' -H 'Host: p-3000-abc.preview.test' -H 'X-Test-Mode: public-warning' "$gw/app")"
if [ "$warn_code" = "200" ] && grep -q 'User-hosted content on Orbit Cloud' "$work/warn.html"; then
  ok "public-warning returns 200 HTML via /.orbit/public-warning"
else
  fail "public-warning code=$warn_code body=$(cat "$work/warn.html")"
fi

nf_code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: p-3000-abc.preview.test' -H 'X-Test-Mode: not-found' "$gw/app")"
[ "$nf_code" = "404" ] && ok "not-found returns 404" || fail "not-found returned $nf_code"

# The loopback proxy must not take over nginx-exporter's existing status listener.
stub="$(dc exec -T gateway wget -qO- http://127.0.0.1:8081/stub_status)"
if grep -q 'Active connections:' <<<"$stub"; then
  ok "stub_status still answers on port 8081"
else
  fail "stub_status on port 8081 was replaced: $stub"
fi

# Two hops each need to admit more than nginx's old, pre-task default of 1 MiB.
node -e 'require("node:fs").writeFileSync(process.argv[1], Buffer.alloc(2 * 1024 * 1024, 120))' "$work/upload.bin"
upload_code="$(curl -sS -o "$work/upload.answer" -w '%{http_code}' -H 'Host: upload.preview.test' \
  -H 'Cookie: __Host-orbit_preview=secret_preview_tok' --data-binary @"$work/upload.bin" "$gw/upload")"
if [ "$upload_code" = 200 ] && grep -q '"bodyBytes":2097152' "$work/upload.answer"; then
  ok "a 2 MiB upload passes both 100 MB hops (the 1 MiB cap predates this task)"
else
  fail "2 MiB upload code=$upload_code body=$(cat "$work/upload.answer")"
fi

# A real TLS request keeps its original scheme and request id through both hops.
cp "$repo/gateway/preview-listener/server/listen.conf.example" "$work/preview-listener/server/listen.conf"
up_mode mounted
https_gw="https://$(dc port gateway 443)"
facts_body="$(curl -ksS -H 'Host: facts.preview.test' -H 'X-Test-Mode: facts' \
  -H 'Cookie: __Host-orbit_preview=secret_preview_tok' "$https_gw/health")"
facts_id="$(sed -n 's/.*"requestId":"\([^"]*\)".*/\1/p' <<<"$facts_body")"
if [ -n "$facts_id" ] && grep -q '"proto":"https"' <<<"$facts_body" \
  && grep -q "signed-target:GET:/health:$facts_id" <<<"$facts_body"; then
  ok "HTTPS scheme and request id survive both hops"
else
  fail "forwarded facts changed between hops: $facts_body"
fi

# A visitor header from a peer outside every trusted range is only the visitor's own claim.
address_body="$(curl -sS -H 'Host: address.preview.test' -H 'X-Test-Mode: address' -H 'CF-Connecting-IP: 203.0.113.88' -H 'Cookie: __Host-orbit_preview=secret_preview_tok' "$gw/health")"
if grep -q 'signed-target:GET:/health:' <<<"$address_body" && ! grep -q 'signed-target:GET:/health:203.0.113.88' <<<"$address_body"; then
  ok "an untrusted peer cannot forge the visitor address"
else
  fail "untrusted visitor header reached the apiserver: $address_body"
fi

# Trust the observed test peer as well as the published ranges, then prove the same header is accepted from that peer.
peer="$(sed -n 's/.*signed-target:GET:\/health:\([^"\\]*\).*/\1/p' <<<"$address_body")"
cp "$repo/gateway/preview-listener/trusted-proxies/cloudflare.conf.example" "$work/preview-listener/trusted-proxies/cloudflare.conf"
echo "set_real_ip_from $peer;" >> "$work/preview-listener/trusted-proxies/cloudflare.conf"
up_mode mounted
address_body="$(curl -sS -H 'Host: address.preview.test' -H 'X-Test-Mode: address' -H 'CF-Connecting-IP: 203.0.113.88' -H 'Cookie: __Host-orbit_preview=secret_preview_tok' "$gw/health")"
if grep -q 'signed-target:GET:/health:203.0.113.88' <<<"$address_body"; then
  ok "a trusted proxy's visitor header supplies the visitor address"
else
  fail "trusted visitor header did not reach the apiserver: $address_body"
fi
main_address="$(curl -sS -H 'Host: orbit.test' -H 'X-Test-Mode: address-main' -H 'CF-Connecting-IP: 203.0.113.88' "$gw/api/health")"
if [ -n "$main_address" ] && [ "$main_address" != 203.0.113.88 ]; then
  ok "preview trusted-address configuration does not change the main Orbit host"
else
  fail "preview trusted-address configuration changed the main Orbit host: $main_address"
fi

if grep -q 'limit_conn orbit_preview_open_streams 64;' "$work/preview-listener/http/preview.conf"; then
  ok "the per-App edge cap remains 64 open streams"
else
  fail "the 64-stream per-App edge cap is missing"
fi
permanent_rates="$(node "$work/measure.mjs" "$gw" permanent permanent-rates.preview.test 203.0.113.10 160 60)"
if grep -q '"ok":160,"tooMany":0' <<<"$permanent_rates"; then
  ok "permanent App answers 160 requests over about 12 seconds ($permanent_rates)"
else
  fail "permanent App rate check: $permanent_rates"
fi

# Timed and legacy cases have independent visitor addresses and an exact authorization-cost count.
auth_before="$(curl -sS -H 'Host: orbit.test' "$gw/api/auth-count")"
preview_rates="$(node "$work/measure.mjs" "$gw" preview preview-rates.preview.test 203.0.113.11 80)"
auth_after="$(curl -sS -H 'Host: orbit.test' "$gw/api/auth-count")"
auth_spent=$((auth_after - auth_before))
if grep -q '"tooMany":0' <<<"$preview_rates" || [ "$auth_spent" != 80 ]; then
  fail "timed limit or its apiserver cost is wrong: $preview_rates, authorizations=$auth_spent"
else
  ok "timed limits hold; every one costs one apiserver authorization ($preview_rates)"
fi
legacy_rates="$(node "$work/measure.mjs" "$gw" legacy-permanent legacy-rates.preview.test 203.0.113.12 80)"
legacy_ok="$(sed -n 's/.*"ok":\([0-9]*\).*/\1/p' <<<"$legacy_rates")"
if [ "$legacy_ok" -ge 20 ] && ! grep -q '"tooMany":0' <<<"$legacy_rates"; then
  ok "an old apiserver keeps the old limits with a fresh visitor ($legacy_rates)"
else
  fail "legacy apiserver rate check was not independent: $legacy_rates"
fi

# One visitor far beyond 600 requests leaves room for another under the higher App ceiling.
shared_rates="$(node "$work/measure.mjs" "$gw" permanent shared-permanent.preview.test 203.0.113.13 650 1)"
second_code="$(curl -sS -o "$work/shared-second.answer" -w '%{http_code}' -H 'Host: shared-permanent.preview.test' \
  -H 'X-Test-Mode: permanent' -H 'CF-Connecting-IP: 203.0.113.14' \
  -H 'Cookie: __Host-orbit_preview=secret_preview_tok' "$gw/health")"
if grep -q '"ok":[1-9]' <<<"$shared_rates" && ! grep -q '"tooMany":0' <<<"$shared_rates" && [ "$second_code" = 200 ]; then
  ok "650 requests from one visitor do not close the App to another ($shared_rates; second=200)"
else
  fail "one visitor closed the permanent App: $shared_rates; second=$second_code"
fi

# A sustained flood above 200/s must not let one visitor consume the host's pre-authorization budget.
flood_result="$(node "$work/flood.mjs" "$gw" flood-permanent.preview.test 6)"
if node -e 'const r = JSON.parse(process.argv[1]); process.exit(
  r.floodRequestsPerSecond > 200 && r.floodTooMany > 0 && r.normalAttempts >= 40
    && r.normalOk === r.normalAttempts && r.normalOther === 0 ? 0 : 1,
)' "$flood_result"; then
  ok "a normal visitor is answered throughout a sustained concurrent flood ($flood_result)"
else
  fail "sustained concurrent flood starved the normal visitor: $flood_result"
fi

# Refused requests hit the pre-authorization ceiling instead of all reaching the apiserver.
flood_before="$(curl -sS -H 'Host: orbit.test' "$gw/api/auth-count")"
flood_rates="$(node "$work/measure.mjs" "$gw" not-found unknown.preview.test 203.0.113.15 650 1)"
flood_after="$(curl -sS -H 'Host: orbit.test' "$gw/api/auth-count")"
flood_spent=$((flood_after - flood_before))
if ! grep -q '"notFound":0' <<<"$flood_rates" && ! grep -q '"tooMany":0' <<<"$flood_rates" \
  && [ "$flood_spent" -gt 0 ] && [ "$flood_spent" -lt 650 ]; then
  ok "a refused flood gets gateway 429s; only $flood_spent of 650 reached authorization"
else
  fail "pre-authorization flood limit failed: $flood_rates; authorizations=$flood_spent"
fi

curl -sS -o /dev/null -H 'Host: p-3000-abc.preview.test' "$gw/.orbit/auth?code=SECRET_AUTH_CODE_999&state=xyz"

# Access log hygiene: code= on /.orbit/auth must be redacted
sleep 1
logs="$(dc logs --no-color gateway 2>&1)"
if grep -q '"GET /.orbit/auth HTTP/1.1"' <<<"$logs" && ! grep -q 'SECRET_AUTH_CODE_999' <<<"$logs"; then
  ok "access log records GET /.orbit/auth without code= query string"
else
  fail "access log leaked or missed /.orbit/auth: $(grep 'orbit/auth' <<<"$logs" || true)"
fi

[ "$failures" = 0 ] && echo "PASS: all preview gateway checks passed" || { echo "FAIL: $failures check(s) failed" >&2; exit 1; }
