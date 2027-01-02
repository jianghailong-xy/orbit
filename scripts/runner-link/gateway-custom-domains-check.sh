#!/usr/bin/env bash
# Rehearses the custom-domains gateway listener (gateway/preview-listener/README.md, "Custom domains")
# on an isolated host using real gateway/nginx.conf, gateway/preview-listener templates, and tunnel.compose.yml
# against stand-ins for orbit-web, apiserver, preview-edge, and cloudflared.
#
#   scripts/runner-link/gateway-custom-domains-check.sh [--image IMAGE] [--old-image IMAGE] [--keep]
#
# Checks:
#   1. nginx -t on nginx:alpine and nginx:1.25-alpine (unmounted, preview alone, full custom-domains + ESA + tunnel).
#   2. Custom Host (subdomain and bare domain) reaches authorize and /.orbit/* with X-Orbit-Preview-Via: cloudflare.
#   3. Unknown Host on 10.251.7.2:8082 never shows Orbit's web client (while orbit.test on port 80 does).
#   4. Peers other than 10.251.7.3 are refused (403 on tunnel net, unreachable from default net).
#   5. Plain HTTP (and missing X-Forwarded-Proto) on custom names redirects 301 to HTTPS; HTTPS does not;
#      127.0.0.1:18082 (ESA loopback re-entry) stays https with no redirect loop.
#   6. Apps behind the tunnel receive X-Forwarded-Proto: https on custom domains, orbitd.app, and orbitd.cn;
#      untrusted peers cannot forge X-Forwarded-Proto: https.
#   7. Forged X-Orbit-* and X-Forwarded-* headers are dropped on authorize, /.orbit/*, and the app.
#   8. Two names of one app share one post-auth request budget and one 64-open-stream cap; pre-auth ceiling stays by Host.
#   9. Existing orbitd.app and orbitd.cn names answer as before (Set-Cookie, WebSocket 101, blank X-Orbit-Preview-Via),
#      and the access log writes "$host" with trailing $request_id and redacted /.orbit/auth?code=.
#  10. Switching off server/custom-domains.conf closes 10.251.7.2:8082 while orbitd.app, orbitd.cn, and orbit.test keep working.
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
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done
for tool in docker curl node; do command -v "$tool" >/dev/null || { echo "$tool is required" >&2; exit 2; }; done

project="orbit-cd-check-$$"
work="$(mktemp -d)"
failures=0
log() { echo "==> $*"; }
ok() { echo "  ok: $*"; }
fail() { echo "  FAIL: $*"; failures=$((failures + 1)); }
is() { if [ "$2" = "$3" ]; then ok "$1 ($3)"; else fail "$1: expected [$2], got [$3]"; fi; }
dc() { (cd "$work" && docker compose "$@"); }
cleanup() {
  docker ps -aq --filter "label=$project" | xargs -r docker rm -f >/dev/null 2>&1 || true
  if [ "$keep" = 1 ]; then
    echo "kept: cd $work && docker compose down -v"
  else
    dc down -v --remove-orphans >/dev/null 2>&1 || true
    docker network rm "${project}_tunnel" "${project}_tnet" >/dev/null 2>&1 || true
    rm -rf "$work"
  fi
}
trap cleanup EXIT

ESA_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

cp -r "$repo/gateway" "$work/gateway"
listener="$work/gateway/preview-listener"
rm -f "$listener"/http/*.conf "$listener"/server/*.conf "$listener"/trusted-proxies/*.conf "$listener/esa-key.inc"
sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' -e 's/__PREVIEW_EDGE_UPSTREAM__/preview-edge:30421/g' \
  "$listener/http/preview.conf.example" > "$listener/http/preview.conf"

# --- 1. nginx -t on rendered templates --------------------------------------------------------------------------------
log "1. nginx -t on rendered templates ($image and $old_image)"
docker network create --internal --subnet 10.251.7.0/29 "${project}_tnet" >/dev/null
full_dir="$work/full-listener"
cp -r "$listener" "$full_dir"
cp "$full_dir/trusted-proxies/tunnel.conf.example" "$full_dir/trusted-proxies/cloudflare.conf"
cp "$full_dir/http/esa.conf.example" "$full_dir/http/esa.conf"
cp "$full_dir/server/esa.conf.example" "$full_dir/server/esa.conf"
cp "$full_dir/server/custom-domains.conf.example" "$full_dir/server/custom-domains.conf"
printf 'set $orbit_esa_key %s;\n' "$ESA_KEY" > "$full_dir/esa-key.inc"

for img in "$image" "$old_image"; do
  if out="$(docker run --rm --label "$project" -v "$work/gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro" "$img" nginx -t 2>&1)"; then
    ok "$img: nginx -t unmounted"
  else fail "$img: nginx -t unmounted: $out"; fi

  if out="$(docker run --rm --label "$project" -v "$work/gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro" \
      -v "$listener:/etc/nginx/preview-listener:ro" "$img" nginx -t 2>&1)"; then
    ok "$img: nginx -t with preview.conf alone"
  else fail "$img: nginx -t with preview.conf alone: $out"; fi

  if out="$(docker run --rm --label "$project" --network "${project}_tnet" --ip 10.251.7.2 \
      -v "$work/gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro" \
      -v "$full_dir:/etc/nginx/preview-listener:ro" "$img" nginx -t 2>&1)"; then
    ok "$img: nginx -t with preview.conf + tunnel.conf + esa.conf + custom-domains.conf on 10.251.7.2"
  else fail "$img: nginx -t with full config: $out"; fi
done
docker network rm "${project}_tnet" >/dev/null

# Install full config into $listener for the live rehearsal.
cp "$listener/trusted-proxies/tunnel.conf.example" "$listener/trusted-proxies/cloudflare.conf"
cp "$listener/http/esa.conf.example" "$listener/http/esa.conf"
cp "$listener/server/esa.conf.example" "$listener/server/esa.conf"
cp "$listener/server/custom-domains.conf.example" "$listener/server/custom-domains.conf"
printf 'set $orbit_esa_key %s;\n' "$ESA_KEY" > "$listener/esa-key.inc"

# --- Stand-ins --------------------------------------------------------------------------------------------------------
cat > "$work/web.mjs" <<'JS'
import http from 'node:http';
process.on('SIGTERM', () => process.exit(0));
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(`ORBIT_WEB_CLIENT host=${req.headers.host ?? ''}\n`);
}).listen(80);
JS

cat > "$work/apiserver.mjs" <<'JS'
import http from 'node:http';
process.on('SIGTERM', () => process.exit(0));

const ROUTES = {
  'app.example.com':              { route: 'route-app1',        permanent: false },
  'p-3000-abc.orbitd.app':        { route: 'route-app1',        permanent: false },
  'p-3000-abc.orbitd.cn':         { route: 'route-app1',        permanent: false },
  'example.com':                  { route: 'route-bare',        permanent: true  },
  'shared.example.com':           { route: 'route-shared',      permanent: false },
  'p-3000-shared.orbitd.app':     { route: 'route-shared',      permanent: false },
  'a.example.com':                { route: 'route-a',           permanent: false },
  'b.example.com':                { route: 'route-b',           permanent: false },
  'stream.example.com':           { route: 'route-stream',      permanent: true  },
  'p-3000-stream.orbitd.app':     { route: 'route-stream',      permanent: true  },
  'stream-other.example.com':     { route: 'route-stream-other', permanent: true },
};

let authCount = 0;
let lastAuth = null;

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://apiserver');
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('apiserver-ok\n');
    return;
  }
  if (url.pathname === '/api/_test/state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ authCount, lastAuth }));
    return;
  }
  if (url.pathname.startsWith('/.orbit/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      orbit: true,
      path: url.pathname,
      code: url.searchParams.get('code'),
      host: req.headers.host ?? null,
      headers: req.headers,
    }));
    return;
  }
  if (url.pathname === '/api/preview/authorize') {
    authCount += 1;
    lastAuth = { host: req.headers.host ?? null, headers: req.headers };
    const spec = ROUTES[req.headers.host];
    if (!spec) {
      res.writeHead(403, { 'x-orbit-preview-action': 'not-found' });
      res.end();
      return;
    }
    const rawCookie = req.headers.cookie ?? '';
    const sanitized = rawCookie.split(';').map((s) => s.trim())
      .filter((p) => p && !p.startsWith('__Host-orbit_preview=')).join('; ');
    res.writeHead(200, {
      'x-orbit-preview-target': `signed:${spec.route}`,
      'x-orbit-preview-route': spec.route,
      'x-orbit-preview-public': '1',
      ...(spec.permanent ? { 'x-orbit-preview-permanent': '1', 'x-orbit-preview-indexable': '1' } : {}),
      cookie: sanitized,
    });
    res.end();
    return;
  }
  res.writeHead(404);
  res.end('not-found\n');
}).listen(3000);
JS

cat > "$work/edge.mjs" <<'JS'
import crypto from 'node:crypto';
import http from 'node:http';
process.on('SIGTERM', () => process.exit(0));

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/hold')) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write('data: open\n\n');
    const keep = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 5000);
    req.on('close', () => { clearInterval(keep); res.end(); });
    return;
  }
  const host = req.headers.host ?? '';
  const extra = {};
  if (host.endsWith('.orbitd.app')) extra['set-cookie'] = 'tenant=1; Domain=.orbitd.app; Path=/';
  if (host.endsWith('.orbitd.cn')) extra['set-cookie'] = 'tenant=1; Domain=.orbitd.cn; Path=/';
  res.writeHead(200, { 'content-type': 'application/json', ...extra });
  res.end(JSON.stringify({ edge: true, url: req.url, host, headers: req.headers }));
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'] ?? '';
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n`
    + `X-Echo-Proto: ${req.headers['x-forwarded-proto'] ?? ''}\r\n`
    + `X-Echo-Host: ${req.headers.host ?? ''}\r\n\r\n`,
  );
  socket.end();
});

server.listen(30421);
JS

# Cloudflare + cloudflared stand-in on 10.251.7.3:
#   *.orbitd.app / cn-origin.orbitd.app -> http://gateway:80
#   catch-all (custom domains / unknown) -> http://gateway:8082
cat > "$work/cloudflared.mjs" <<'JS'
import http from 'node:http';
import net from 'node:net';
process.on('SIGTERM', () => process.exit(0));

function pickPort(host) {
  const bare = (host ?? '').split(':')[0].toLowerCase();
  if (bare === 'cn-origin.orbitd.app' || bare.endsWith('.orbitd.app')) return 80;
  return 8082;
}

function buildHeaders(raw) {
  const headers = { ...raw };
  const visitor = headers['x-test-visitor'] ?? '203.0.113.10';
  const proto = headers['x-test-proto'];
  delete headers['x-test-visitor'];
  delete headers['x-test-proto'];
  if (!headers['cf-connecting-ip'] || visitor !== 'keep') headers['cf-connecting-ip'] = visitor;
  if (proto === 'omit') delete headers['x-forwarded-proto'];
  else if (proto !== undefined) headers['x-forwarded-proto'] = proto;
  else headers['x-forwarded-proto'] = 'https';
  return headers;
}

const server = http.createServer((req, res) => {
  const port = pickPort(req.headers.host);
  const headers = buildHeaders(req.headers);
  const up = http.request({ host: 'gateway', port, path: req.url, method: req.method, headers, agent: false }, (ans) => {
    res.writeHead(ans.statusCode, ans.headers);
    ans.pipe(res);
  });
  res.on('close', () => up.destroy());
  up.on('error', (err) => { if (!res.headersSent) { res.writeHead(502); res.end(`tunnel error: ${err.message}\n`); } });
  req.pipe(up);
});

server.on('upgrade', (req, clientSocket, head) => {
  const port = pickPort(req.headers.host);
  const headers = buildHeaders(req.headers);
  const lines = [`${req.method} ${req.url} HTTP/1.1`];
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) for (const item of v) lines.push(`${k}: ${item}`);
    else if (v !== undefined) lines.push(`${k}: ${v}`);
  }
  const upstream = net.connect(port, 'gateway', () => {
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => upstream.destroy());
});

server.listen(8080);
JS

cat > "$work/docker-compose.yml" <<YAML
name: $project
services:
  orbit-web:
    image: node:24
    init: true
    command: ["node", "/web.mjs"]
    volumes: ["./web.mjs:/web.mjs:ro"]
    networks:
      default:
        aliases: [orbit-web]
  apiserver:
    image: node:24
    init: true
    command: ["node", "/apiserver.mjs"]
    volumes: ["./apiserver.mjs:/apiserver.mjs:ro"]
  preview-edge:
    image: node:24
    init: true
    command: ["node", "/edge.mjs"]
    volumes: ["./edge.mjs:/edge.mjs:ro"]
  gateway:
    image: $image
    ports: ["127.0.0.1::80"]
    volumes:
      - ./gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./gateway/preview-listener:/etc/nginx/preview-listener:ro
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/healthz"]
      interval: 1s
  cloudflared:
    image: node:24
    init: true
    command: ["node", "/cloudflared.mjs"]
    ports: ["127.0.0.1::8080"]
    volumes: ["./cloudflared.mjs:/cloudflared.mjs:ro"]
YAML

echo "COMPOSE_FILE=docker-compose.yml:gateway/preview-listener/tunnel.compose.yml" > "$work/.env"

dc up -d --wait >/dev/null 2>&1 || { dc logs --tail 25; exit 1; }
gw="http://$(dc port gateway 80)"
tunnel="http://$(dc port cloudflared 8080)"

for _ in $(seq 1 40); do
  if [ "$(curl -sS --max-time 2 -H 'Host: orbit.test' "$gw/api/health" 2>/dev/null || true)" = "apiserver-ok" ] \
    && curl -fsS -o /dev/null --max-time 2 -H 'Host: app.example.com' "$tunnel/" 2>/dev/null; then
    break
  fi
  sleep 0.25
done

# Helper node script to drive assertions cleanly and print per-check results.
cat > "$work/check.mjs" <<'JS'
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

const [gwBase, tunnelBase, esaKey] = process.argv.slice(2);
const gwUrl = new URL(gwBase);
const tunnelUrl = new URL(tunnelBase);

let failed = 0;
function ok(msg) { console.log(`  ok: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); failed += 1; }
async function check(label, fn) {
  try { await fn(); ok(label); }
  catch (err) { fail(`${label}: ${err.message}`); }
}

function req(base, path, headers = {}, method = 'GET') {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const r = http.request({
      hostname: u.hostname, port: u.port, path, method, headers, agent: false,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });
}

async function apiState() {
  const r = await req(gwBase, '/api/_test/state', { host: 'orbit.test' });
  assert.equal(r.status, 200);
  return JSON.parse(r.body);
}

function wsUpgrade(base, path, headers) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(u.port), u.hostname, () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      ];
      sock.write(lines.join('\r\n') + '\r\n\r\n');
    });
    let data = '';
    sock.setEncoding('utf8');
    sock.on('data', (c) => { data += c; if (data.includes('\r\n\r\n')) sock.destroy(); });
    sock.on('close', () => resolve(data));
    sock.on('error', reject);
  });
}

const FORGED = {
  'x-orbit-preview-via': 'entry',
  'x-orbit-preview-target': 'forged-target',
  'x-orbit-preview-route': 'forged-route',
  'x-orbit-preview-permanent': '1',
  'x-orbit-preview-public': '1',
  'x-orbit-preview-indexable': '1',
  'x-orbit-preview-action': 'forged',
  'x-orbit-preview-location': 'https://evil.example',
  'x-orbit-original-method': 'DELETE',
  'x-orbit-original-uri': '/forged-uri',
  'x-orbit-request-host': 'forged.example',
  'x-orbit-request-proto': 'http',
  'x-orbit-original-host': 'forged.orbitd.cn',
  'x-orbit-client-ip': '198.51.100.99',
  'x-orbit-esa-key': 'forged-esa-key',
  'x-orbit-entry-key': 'forged-entry-key',
  'x-orbit-session': 'forged-session',
  'x-orbit-session-id': 'forged-session-id',
  'x-orbit-session-token': 'forged-session-token',
  'x-orbit-caller-session': 'forged-caller',
  'x-orbit-account': 'forged-account',
  'x-orbit-agent-id': 'forged-agent',
  'x-orbit-direct': '1',
  'x-forwarded-for': '198.51.100.77',
  'x-forwarded-host': 'forged.example',
  'x-forwarded-port': '9999',
  'x-forwarded-prefix': '/forged',
  'x-forwarded-scheme': 'ftp',
  'x-forwarded-server': 'forged-server',
  'forwarded': 'for=198.51.100.77;proto=http;host=forged.example',
  'x-real-ip': '198.51.100.77',
};

const MUST_BE_ABSENT_AT_APP = [
  'x-orbit-preview-via', 'x-orbit-preview-route', 'x-orbit-preview-permanent',
  'x-orbit-preview-public', 'x-orbit-preview-indexable', 'x-orbit-preview-action',
  'x-orbit-preview-location', 'x-orbit-original-method', 'x-orbit-original-uri',
  'x-orbit-request-host', 'x-orbit-request-proto', 'x-orbit-original-host',
  'x-orbit-client-ip', 'x-orbit-esa-key', 'x-orbit-entry-key',
  'x-orbit-session', 'x-orbit-session-id', 'x-orbit-session-token',
  'x-orbit-caller-session', 'x-orbit-account', 'x-orbit-agent-id', 'x-orbit-direct',
  'x-forwarded-port', 'x-forwarded-prefix', 'x-forwarded-scheme', 'x-forwarded-server', 'forwarded',
];

const MUST_BE_ABSENT_AT_AUTH = [
  'x-orbit-preview-target', 'x-orbit-preview-route', 'x-orbit-preview-permanent',
  'x-orbit-preview-public', 'x-orbit-preview-indexable', 'x-orbit-preview-action',
  'x-orbit-preview-location', 'x-orbit-original-host', 'x-orbit-client-ip',
  'x-orbit-esa-key', 'x-orbit-entry-key', 'x-orbit-session', 'x-orbit-session-id',
  'x-orbit-session-token', 'x-orbit-caller-session', 'x-orbit-account',
  'x-orbit-agent-id', 'x-orbit-direct',
  'x-forwarded-port', 'x-forwarded-prefix', 'x-forwarded-scheme', 'x-forwarded-server', 'forwarded',
];

console.log('==> 2. custom Host reaches authorize and /.orbit/* with X-Orbit-Preview-Via: cloudflare');
await check('subdomain custom host (app.example.com) authorized with X-Orbit-Preview-Via: cloudflare', async () => {
  const r = await req(tunnelBase, '/hello?a=1', {
    host: 'app.example.com', 'x-test-visitor': '203.0.113.21', 'x-test-proto': 'https',
    cookie: '__Host-orbit_preview=secret; tenant_cookie=abc',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.edge, true);
  assert.equal(body.host, 'app.example.com');
  assert.equal(body.headers['x-forwarded-proto'], 'https');
  assert.equal(body.headers['x-forwarded-host'], 'app.example.com');
  assert.equal(body.headers['x-real-ip'], '203.0.113.21');
  assert.equal(body.headers['x-forwarded-for'], '203.0.113.21');
  assert.equal(body.headers['cookie'], 'tenant_cookie=abc');
  assert.equal(body.headers['x-orbit-preview-target'], 'signed:route-app1');
  assert.equal(body.headers['x-orbit-preview-via'], undefined);
  assert.equal(body.headers['x-orbit-preview-route'], undefined);
  const st = await apiState();
  assert.equal(st.lastAuth.host, 'app.example.com');
  assert.equal(st.lastAuth.headers['x-orbit-preview-via'], 'cloudflare');
  assert.equal(st.lastAuth.headers['x-forwarded-proto'], 'https');
  assert.equal(st.lastAuth.headers['x-real-ip'], '203.0.113.21');
});

await check('bare custom host (example.com) authorized with X-Orbit-Preview-Via: cloudflare', async () => {
  const r = await req(tunnelBase, '/', {
    host: 'example.com', 'x-test-visitor': '203.0.113.22', 'x-test-proto': 'https',
  });
  assert.equal(r.status, 200);
  const st = await apiState();
  assert.equal(st.lastAuth.host, 'example.com');
  assert.equal(st.lastAuth.headers['x-orbit-preview-via'], 'cloudflare');
});

await check('/.orbit/probe on custom host receives X-Orbit-Preview-Via: cloudflare and https', async () => {
  const r = await req(tunnelBase, '/.orbit/probe', {
    host: 'app.example.com', 'x-test-visitor': '203.0.113.23', 'x-test-proto': 'https',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.orbit, true);
  assert.equal(body.headers['x-orbit-preview-via'], 'cloudflare');
  assert.equal(body.headers['x-forwarded-proto'], 'https');
  assert.equal(body.headers['x-real-ip'], '203.0.113.23');
});

console.log('==> 3. unknown Host on custom listener never shows Orbit web client');
await check('control: orbit.test on port 80 DOES serve Orbit web client', async () => {
  const r = await req(gwBase, '/', { host: 'orbit.test' });
  assert.equal(r.status, 200);
  assert.match(r.body, /ORBIT_WEB_CLIENT/);
});

await check('unknown.invalid on 10.251.7.2:8082 (HTTPS) gets 404 from authorize, never Orbit web client', async () => {
  const r = await req(tunnelBase, '/', { host: 'unknown.invalid', 'x-test-proto': 'https' });
  assert.equal(r.status, 404);
  assert.doesNotMatch(r.body, /ORBIT_WEB_CLIENT/);
  const st = await apiState();
  assert.equal(st.lastAuth.host, 'unknown.invalid');
  assert.equal(st.lastAuth.headers['x-orbit-preview-via'], 'cloudflare');
});

await check('orbit.test on 10.251.7.2:8082 (HTTPS) also goes to preview authorize (404), never Orbit web client', async () => {
  const r = await req(tunnelBase, '/', { host: 'orbit.test', 'x-test-proto': 'https' });
  assert.equal(r.status, 404);
  assert.doesNotMatch(r.body, /ORBIT_WEB_CLIENT/);
});

console.log('==> 4. plain HTTP redirected to HTTPS on custom names; HTTPS is not; 127.0.0.1:18082 stays https');
await check('plain HTTP (X-Forwarded-Proto: http) on custom domain returns 301 to https without hitting authorize', async () => {
  const before = (await apiState()).authCount;
  const r = await req(tunnelBase, '/login?next=%2Fhome', {
    host: 'app.example.com', 'x-test-proto': 'http',
  });
  const after = (await apiState()).authCount;
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, 'https://app.example.com/login?next=%2Fhome');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(after, before);
});

await check('missing X-Forwarded-Proto on custom domain also redirects 301 to https', async () => {
  const r = await req(tunnelBase, '/plain', { host: 'app.example.com', 'x-test-proto': 'omit' });
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, 'https://app.example.com/plain');
});

await check('non-https X-Forwarded-Proto value (e.g. "http, https") on custom domain redirects 301 to https', async () => {
  const r = await req(tunnelBase, '/weird', { host: 'app.example.com', 'x-test-proto': 'http, https' });
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, 'https://app.example.com/weird');
});

await check('HTTPS (X-Forwarded-Proto: https) on custom domain is not redirected (200)', async () => {
  const r = await req(tunnelBase, '/ok', { host: 'app.example.com', 'x-test-proto': 'https' });
  assert.equal(r.status, 200);
});

console.log('==> 5. X-Forwarded-Proto believed only from tunnel peer (custom, orbitd.app, ESA orbitd.cn, direct)');
await check('orbitd.app behind tunnel with X-Forwarded-Proto: https tells app and authorize https, with blank Via', async () => {
  const r = await req(tunnelBase, '/app-https', {
    host: 'p-3000-abc.orbitd.app', 'x-test-visitor': '203.0.113.30', 'x-test-proto': 'https',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.headers['x-forwarded-proto'], 'https');
  assert.equal(body.headers['x-real-ip'], '203.0.113.30');
  const st = await apiState();
  assert.equal(st.lastAuth.headers['x-forwarded-proto'], 'https');
  assert.equal(st.lastAuth.headers['x-orbit-preview-via'], undefined);
});

await check('orbitd.app behind tunnel with X-Forwarded-Proto: http is not redirected and tells app http', async () => {
  const r = await req(tunnelBase, '/app-http', {
    host: 'p-3000-abc.orbitd.app', 'x-test-visitor': '203.0.113.31', 'x-test-proto': 'http',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.headers['x-forwarded-proto'], 'http');
});

await check('direct untrusted client on port 80 forging X-Forwarded-Proto: https is told http', async () => {
  const r = await req(gwBase, '/forged-proto', {
    host: 'p-3000-abc.orbitd.app', 'x-forwarded-proto': 'https',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.headers['x-forwarded-proto'], 'http');
  const st = await apiState();
  assert.equal(st.lastAuth.headers['x-forwarded-proto'], 'http');
  assert.equal(st.lastAuth.headers['x-orbit-request-proto'], 'http');
  assert.equal(st.lastAuth.headers['x-orbit-preview-via'], undefined);
});

await check('ESA orbitd.cn via 127.0.0.1:18082 stays https with no redirect loop and blank Via', async () => {
  const r = await req(tunnelBase, '/esa-path?x=1', {
    host: 'cn-origin.orbitd.app',
    'x-test-proto': 'https',
    'x-orbit-esa-key': esaKey,
    'x-orbit-original-host': 'p-3000-abc.orbitd.cn',
    'x-orbit-client-ip': '203.0.113.40',
  });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.host, 'p-3000-abc.orbitd.cn');
  assert.equal(body.headers['x-forwarded-proto'], 'https');
  assert.equal(body.headers['x-real-ip'], '203.0.113.40');
  assert.equal(body.headers['x-forwarded-for'], '203.0.113.40');
  assert.equal(body.headers['x-forwarded-host'], 'p-3000-abc.orbitd.cn');
  assert.match(r.headers['set-cookie']?.[0] ?? '', /Domain=\.?p-3000-abc\.orbitd\.cn/i);
  const st = await apiState();
  assert.equal(st.lastAuth.host, 'p-3000-abc.orbitd.cn');
  assert.equal(st.lastAuth.headers['x-forwarded-proto'], 'https');
  assert.equal(st.lastAuth.headers['x-orbit-preview-via'], undefined);
});

console.log('==> 6. forged X-Orbit-* and X-Forwarded-* headers are dropped');
for (const [name, base, host, extra, expectedVia, expectedVisitor, expectedProto] of [
  ['custom domain (8082)', tunnelBase, 'app.example.com', { 'x-test-visitor': '203.0.113.50', 'x-test-proto': 'https' }, 'cloudflare', '203.0.113.50', 'https'],
  ['orbitd.app via tunnel (80)', tunnelBase, 'p-3000-abc.orbitd.app', { 'x-test-visitor': '203.0.113.51', 'x-test-proto': 'https' }, undefined, '203.0.113.51', 'https'],
  ['orbitd.app direct (80)', gwBase, 'p-3000-abc.orbitd.app', { 'x-forwarded-proto': 'https' }, undefined, null, 'http'],
  ['orbitd.cn via ESA (18082)', tunnelBase, 'cn-origin.orbitd.app', { 'x-test-proto': 'https', 'x-orbit-esa-key': esaKey, 'x-orbit-original-host': 'p-3000-abc.orbitd.cn', 'x-orbit-client-ip': '203.0.113.52' }, undefined, '203.0.113.52', 'https'],
]) {
  const expectedHost = host === 'cn-origin.orbitd.app' ? 'p-3000-abc.orbitd.cn' : host;
  await check(`forged headers dropped on ${name} (authorize + app)`, async () => {
    const r = await req(base, '/hygiene', { ...FORGED, ...extra, host });
    assert.equal(r.status, 200);
    const appBody = JSON.parse(r.body);
    const auth = (await apiState()).lastAuth;
    // Check authorize headers
    assert.equal(auth.headers['x-orbit-preview-via'], expectedVia);
    assert.equal(auth.headers['x-forwarded-proto'], expectedProto);
    assert.equal(auth.headers['x-orbit-request-proto'], expectedProto);
    assert.equal(auth.headers['x-forwarded-host'], expectedHost);
    assert.equal(auth.headers['x-orbit-request-host'], expectedHost);
    assert.equal(auth.headers['x-orbit-original-method'], 'GET');
    assert.equal(auth.headers['x-orbit-original-uri'], '/hygiene');
    if (expectedVisitor) {
      assert.equal(auth.headers['x-real-ip'], expectedVisitor);
      assert.equal(auth.headers['x-forwarded-for'], expectedVisitor);
    } else {
      assert.notEqual(auth.headers['x-real-ip'], '198.51.100.77');
      assert.notEqual(auth.headers['x-forwarded-for'], '198.51.100.77');
    }
    for (const h of MUST_BE_ABSENT_AT_AUTH) {
      assert.equal(auth.headers[h], undefined, `authorize still received forged ${h}=${auth.headers[h]}`);
    }
    // Check app (edge) headers
    assert.equal(appBody.headers['x-forwarded-proto'], expectedProto);
    assert.equal(appBody.headers['x-forwarded-host'], expectedHost);
    assert.equal(appBody.headers['x-orbit-preview-target'], 'signed:route-app1');
    if (expectedVisitor) {
      assert.equal(appBody.headers['x-real-ip'], expectedVisitor);
      assert.equal(appBody.headers['x-forwarded-for'], expectedVisitor);
    } else {
      assert.notEqual(appBody.headers['x-real-ip'], '198.51.100.77');
      assert.notEqual(appBody.headers['x-forwarded-for'], '198.51.100.77');
    }
    for (const h of MUST_BE_ABSENT_AT_APP) {
      assert.equal(appBody.headers[h], undefined, `app still received forged ${h}=${appBody.headers[h]}`);
    }
  });

  await check(`forged headers dropped on ${name} (/.orbit/probe)`, async () => {
    const r = await req(base, '/.orbit/probe', { ...FORGED, ...extra, host });
    assert.equal(r.status, 200);
    const orbitBody = JSON.parse(r.body);
    assert.equal(orbitBody.headers['x-orbit-preview-via'], expectedVia);
    assert.equal(orbitBody.headers['x-forwarded-proto'], expectedProto);
    assert.equal(orbitBody.headers['x-forwarded-host'], expectedHost);
    assert.equal(orbitBody.headers['x-orbit-original-method'], 'GET');
    assert.equal(orbitBody.headers['x-orbit-original-uri'], '/.orbit/probe');
    for (const h of MUST_BE_ABSENT_AT_AUTH) {
      assert.equal(orbitBody.headers[h], undefined, `/.orbit/ still received forged ${h}=${orbitBody.headers[h]}`);
    }
  });
}

console.log('==> 7. two names of one app share one budget (requests and open streams); pre-auth stays by Host');
async function burst(specs) {
  const results = [];
  let idx = 0;
  await Promise.all(Array.from({ length: 40 }, async () => {
    while (idx < specs.length) {
      const i = idx++;
      const { host, visitor } = specs[i];
      const r = await req(tunnelBase, `/burst-${i}`, {
        host, 'x-test-visitor': visitor, 'x-test-proto': 'https',
      });
      results.push(r.status);
    }
  }));
  return {
    ok: results.filter((s) => s === 200).length,
    tooMany: results.filter((s) => s === 429).length,
    notFound: results.filter((s) => s === 404).length,
    other: results.filter((s) => ![200, 404, 429].includes(s)).length,
  };
}

await check('shared request budget: 50 on p-3000-shared.orbitd.app + 50 on shared.example.com hit one 60-burst cap', async () => {
  const specs = [];
  for (let i = 0; i < 50; i += 1) {
    specs.push({ host: 'p-3000-shared.orbitd.app', visitor: `203.0.113.${100 + i}` });
    specs.push({ host: 'shared.example.com', visitor: `203.0.113.${150 + i}` });
  }
  const r = await burst(specs);
  assert.equal(r.other, 0, `unexpected statuses: ${JSON.stringify(r)}`);
  assert.ok(r.tooMany >= 20 && r.ok <= 75, `expected shared cap (~60 ok, rest 429), got ${JSON.stringify(r)}`);
});

await check('distinct routes control: 50 on a.example.com + 50 on b.example.com both stay within their own 60-burst caps', async () => {
  const specs = [];
  for (let i = 0; i < 50; i += 1) {
    specs.push({ host: 'a.example.com', visitor: `198.51.100.${10 + i}` });
    specs.push({ host: 'b.example.com', visitor: `198.51.100.${70 + i}` });
  }
  const r = await burst(specs);
  assert.equal(r.ok, 100, `expected all 100 answered across two distinct routes, got ${JSON.stringify(r)}`);
});

await check('shared 64-open-stream cap: 40 on p-3000-stream.orbitd.app + 24 on stream.example.com block 65th on either name', async () => {
  const held = [];
  const openHold = (host, visitor) => new Promise((resolve, reject) => {
    const r = http.request({
      hostname: tunnelUrl.hostname, port: tunnelUrl.port, path: '/hold', method: 'GET', agent: false,
      headers: { host, 'x-test-visitor': visitor, 'x-test-proto': 'https' },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, req: r }));
        return;
      }
      res.once('data', () => resolve({ status: 200, req: r, res }));
    });
    r.on('error', reject);
    r.end();
  });

  try {
    const opens = [];
    for (let i = 0; i < 40; i += 1) opens.push(openHold('p-3000-stream.orbitd.app', `203.0.113.${10 + i}`));
    for (let i = 0; i < 24; i += 1) opens.push(openHold('stream.example.com', `203.0.113.${60 + i}`));
    const settled = await Promise.all(opens);
    for (const s of settled) {
      assert.equal(s.status, 200, `expected 200 for initial 64 streams, got ${s.status}`);
      held.push(s.req);
    }

    const overCustom = await openHold('stream.example.com', '203.0.113.200');
    assert.equal(overCustom.status, 503, `expected 503 for 65th stream on custom domain, got ${overCustom.status}`);

    const overOrbit = await openHold('p-3000-stream.orbitd.app', '203.0.113.201');
    assert.equal(overOrbit.status, 503, `expected 503 for 65th stream on orbitd.app name, got ${overOrbit.status}`);

    const otherApp = await openHold('stream-other.example.com', '203.0.113.202');
    assert.equal(otherApp.status, 200, `expected 200 for a different app while first is at 64, got ${otherApp.status}`);
    otherApp.req.destroy();
  } finally {
    for (const r of held) r.destroy();
  }
  await new Promise((r) => setTimeout(r, 200));
  const afterClose = await req(tunnelBase, '/after-streams', {
    host: 'stream.example.com', 'x-test-visitor': '203.0.113.203', 'x-test-proto': 'https',
  });
  assert.equal(afterClose.status, 200);
});

await check('pre-auth ceiling stays by Host: flooding preauth-flood.example.com leaves preauth-clean.example.com open', async () => {
  const before = (await apiState()).authCount;
  const specs = Array.from({ length: 520 }, (_, i) => ({
    host: 'preauth-flood.example.com',
    visitor: `192.0.2.${(i % 200) + 1}`,
  }));
  const flood = await burst(specs);
  const after = (await apiState()).authCount;
  assert.ok(flood.tooMany > 0 && flood.notFound > 0, `expected pre-auth 429s + 404s, got ${JSON.stringify(flood)}`);
  assert.ok(after - before < 520, `expected pre-auth to stop requests before authorize (${after - before} of 520 reached)`);

  const clean = await req(tunnelBase, '/clean', {
    host: 'preauth-clean.example.com', 'x-test-visitor': '192.0.2.250', 'x-test-proto': 'https',
  });
  assert.equal(clean.status, 404, `expected clean host to reach authorize (404), got ${clean.status}`);
});

console.log('==> 8. existing orbitd.app, orbitd.cn, and custom-domain WebSockets & /.orbit/auth redaction');
for (const [label, host, extra] of [
  ['custom domain (app.example.com)', 'app.example.com', { 'x-test-proto': 'https' }],
  ['orbitd.app (p-3000-abc.orbitd.app)', 'p-3000-abc.orbitd.app', { 'x-test-proto': 'https' }],
  ['ESA orbitd.cn (p-3000-abc.orbitd.cn)', 'cn-origin.orbitd.app', {
    'x-test-proto': 'https', 'x-orbit-esa-key': esaKey, 'x-orbit-original-host': 'p-3000-abc.orbitd.cn', 'x-orbit-client-ip': '203.0.113.60',
  }],
]) {
  await check(`WebSocket upgrade 101 works on ${label}`, async () => {
    const raw = await wsUpgrade(tunnelBase, '/ws', { host, ...extra });
    assert.match(raw, /^HTTP\/1\.1 101 Switching Protocols/i, raw);
    assert.match(raw, /X-Echo-Proto: https/i, raw);
  });
}

await check('orbitd.app Set-Cookie Domain=.orbitd.app is rewritten to $host', async () => {
  const r = await req(tunnelBase, '/cookie-check', { host: 'p-3000-abc.orbitd.app', 'x-test-proto': 'https' });
  assert.equal(r.status, 200);
  assert.match(r.headers['set-cookie']?.[0] ?? '', /Domain=\.?p-3000-abc\.orbitd\.app/i);
});

await check('/.orbit/auth?code=SECRET_DOMAIN_CODE_123 reaches apiserver on orbitd.app and orbitd.cn', async () => {
  const r1 = await req(tunnelBase, '/.orbit/auth?code=SECRET_DOMAIN_CODE_123&state=s', {
    host: 'p-3000-abc.orbitd.app', 'x-test-proto': 'https',
  });
  assert.equal(r1.status, 200);
  assert.equal(JSON.parse(r1.body).code, 'SECRET_DOMAIN_CODE_123');
  const r2 = await req(tunnelBase, '/.orbit/auth?code=SECRET_CN_CODE_456&state=s', {
    host: 'cn-origin.orbitd.app', 'x-test-proto': 'https',
    'x-orbit-esa-key': esaKey, 'x-orbit-original-host': 'p-3000-abc.orbitd.cn', 'x-orbit-client-ip': '203.0.113.61',
  });
  assert.equal(r2.status, 200);
  assert.equal(JSON.parse(r2.body).code, 'SECRET_CN_CODE_456');
});

if (failed > 0) process.exit(1);
JS

if ! node "$work/check.mjs" "$gw" "$tunnel" "$ESA_KEY"; then
  failures=$((failures + 1))
fi

# --- Peer enforcement checks (real Docker networks) -------------------------------------------------------------------
log "9. peer other than tunnel (10.251.7.3) is refused on 10.251.7.2:8082"
auth_before="$(curl -sS -H 'Host: orbit.test' "$gw/api/_test/state" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).authCount)')"

# Another peer on the SAME private tunnel network (10.251.7.4), forging CF-Connecting-IP: 10.251.7.3.
peer_status="$(docker run --rm --label "$project" --network "${project}_tunnel" --ip 10.251.7.4 "$image" \
  curl -sS -o /dev/null -w '%{http_code}' -H 'Host: app.example.com' -H 'X-Forwarded-Proto: https' \
  -H 'CF-Connecting-IP: 10.251.7.3' http://10.251.7.2:8082/)"
is "non-tunnel peer on tunnel network (10.251.7.4) refused with 403" "403" "$peer_status"

# Self-connection from inside the gateway container (10.251.7.2 -> 10.251.7.2:8082).
self_status="$(dc exec -T gateway curl -sS -o /dev/null -w '%{http_code}' -H 'Host: app.example.com' \
  -H 'X-Forwarded-Proto: https' -H 'CF-Connecting-IP: 10.251.7.3' http://10.251.7.2:8082/)"
is "self-connection from gateway (10.251.7.2) refused with 403" "403" "$self_status"

# Container on default network cannot reach gateway:8082 (bound only to 10.251.7.2) or 10.251.7.2:8082.
if docker run --rm --label "$project" --network "${project}_default" "$image" \
    curl -sS -o /dev/null --max-time 2 -H 'Host: app.example.com' http://gateway:8082/ 2>/dev/null; then
  fail "container on default network reached gateway:8082"
else ok "container on default network cannot reach gateway:8082"; fi

if docker run --rm --label "$project" --network "${project}_default" "$image" \
    curl -sS -o /dev/null --max-time 2 -H 'Host: app.example.com' http://10.251.7.2:8082/ 2>/dev/null; then
  fail "container on default network reached 10.251.7.2:8082"
else ok "container on default network cannot reach 10.251.7.2:8082"; fi

auth_after="$(curl -sS -H 'Host: orbit.test' "$gw/api/_test/state" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).authCount)')"
is "refused peers never reached /api/preview/authorize" "$auth_before" "$auth_after"

# --- Access log checks ------------------------------------------------------------------------------------------------
log "10. access log writes Host, keeps trailing 32-hex request_id, and redacts /.orbit/auth?code="
sleep 1
logs="$(dc logs --no-log-prefix gateway 2>&1)"
for expected_host in app.example.com example.com p-3000-abc.orbitd.app p-3000-abc.orbitd.cn; do
  if grep -qE "\"$expected_host\" [0-9a-f]{32}$" <<<"$logs"; then
    ok "access log records \"$expected_host\" followed by 32-hex request_id"
  else
    fail "access log missing \"$expected_host\" with trailing request_id"
  fi
done
if grep -q '"GET /.orbit/auth HTTP/1.1"' <<<"$logs" \
  && ! grep -q 'SECRET_DOMAIN_CODE_123' <<<"$logs" \
  && ! grep -q 'SECRET_CN_CODE_456' <<<"$logs"; then
  ok "access log redacts code= query string on /.orbit/auth"
else
  fail "access log leaked or missed /.orbit/auth"
fi

# --- Switching custom domains off -------------------------------------------------------------------------------------
log "11. switching server/custom-domains.conf off via reload"
rm -f "$listener/server/custom-domains.conf"
if dc exec -T gateway nginx -t -q && dc exec -T gateway nginx -s reload 2>/dev/null; then
  ok "nginx -t and reload succeeded after removing server/custom-domains.conf"
else fail "nginx reload failed after removing server/custom-domains.conf"; fi
sleep 0.5

off_code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: app.example.com' "$tunnel/" || true)"
is "custom-domain listener on 10.251.7.2:8082 is closed (tunnel gets 502)" "502" "$off_code"

app_code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: p-3000-abc.orbitd.app' -H 'X-Test-Proto: https' "$tunnel/")"
is "existing orbitd.app still answers 200 after switching custom domains off" "200" "$app_code"

cn_code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: cn-origin.orbitd.app' -H 'X-Test-Proto: https' \
  -H "X-Orbit-ESA-Key: $ESA_KEY" -H 'X-Orbit-Original-Host: p-3000-abc.orbitd.cn' -H 'X-Orbit-Client-IP: 203.0.113.70' "$tunnel/")"
is "existing orbitd.cn (ESA) still answers 200 after switching custom domains off" "200" "$cn_code"

main_body="$(curl -sS -H 'Host: orbit.test' "$gw/")"
if grep -q 'ORBIT_WEB_CLIENT' <<<"$main_body"; then
  ok "main Orbit web host still answers after switching custom domains off"
else fail "main Orbit web host failed after switching off: $main_body"; fi

[ "$failures" = 0 ] && echo "PASS: all custom-domains gateway checks passed" || { echo "FAIL: $failures check(s) failed" >&2; exit 1; }
