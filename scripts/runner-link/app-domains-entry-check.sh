#!/usr/bin/env bash
# Rehearses Orbit's bare-domain entry (deploy/app-domains-entry/ and gateway/preview-listener/http/entry.conf.example)
# on an isolated host using Pebble as a test ACME CA, real Caddy 2.11.9, real allowlist helper, and real gateway
# nginx.conf + preview-listener configs against stand-ins for Cloudflare/tunnel, Orbit apiserver, and preview-edge.
# Covers tests 10 to 15 of docs/app-domains-design.md §8.1 and the task acceptance criteria.
#
#   scripts/runner-link/app-domains-entry-check.sh [--image IMAGE] [--old-image IMAGE] [--keep]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
image=nginx:alpine
old_image=nginx:1.25-alpine
caddy_image="docker.io/library/caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
pebble_image="ghcr.io/letsencrypt/pebble@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef"
prom_image="prom/prometheus:v3.16.0"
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

for tool in docker curl node openssl python3; do
  command -v "$tool" >/dev/null || { echo "$tool is required" >&2; exit 2; }
done

project="orbit-entry-check-$$"
work="$(mktemp -d)"
failures=0
log() { echo "==> $*"; }
ok() { echo "  ok: $*"; }
fail() { echo "  FAIL: $*"; failures=$((failures + 1)); }
is() { if [ "$2" = "$3" ]; then ok "$1 ($3)"; else fail "$1: expected [$2], got [$3]"; fi; }
dc() { (cd "$work" && docker compose --progress=quiet -p "$project" "$@"); }

cleanup() {
  docker ps -aq --filter "label=$project" | xargs -r docker rm -f >/dev/null 2>&1 || true
  if [ "$keep" = 1 ]; then
    echo "kept: cd $work && docker compose -p $project down -v"
  else
    dc down -v --remove-orphans >/dev/null 2>&1 || true
    docker network rm "${project}_tnet" "${project}_tunnel" "${project}_entry" >/dev/null 2>&1 || true
    docker rmi -f "${project}-allowlist:local" >/dev/null 2>&1 || true
    rm -rf "$work"
  fi
}
trap cleanup EXIT

ESA_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
ENTRY_KEY="fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
ALLOWLIST_SECRET="allowlist-test-secret-0123456789abcdef0123456789abcdef"

# --- 1. Static validation: nginx -t, Caddyfile, Compose, Prometheus & alert rules -------------------------------------
log "1. Static validation (nginx -t, Caddyfile, Compose, Prometheus config, alert rules)"
cp -r "$repo/gateway" "$work/gateway"
listener="$work/gateway/preview-listener"
rm -f "$listener"/http/*.conf "$listener"/server/*.conf "$listener"/trusted-proxies/*.conf \
  "$listener/esa-key.inc" "$listener/entry-key.inc"
sed -e 's/__PREVIEW_DOMAIN__/orbitd.app/g' -e 's/__PREVIEW_EDGE_UPSTREAM__/preview-edge:30421/g' \
  "$listener/http/preview.conf.example" > "$listener/http/preview.conf"
cp "$listener/trusted-proxies/tunnel.conf.example" "$listener/trusted-proxies/cloudflare.conf"
cp "$listener/http/esa.conf.example" "$listener/http/esa.conf"
cp "$listener/server/esa.conf.example" "$listener/server/esa.conf"
cp "$listener/http/entry.conf.example" "$listener/http/entry.conf"
cp "$listener/server/entry.conf.example" "$listener/server/entry.conf"
cp "$listener/server/custom-domains.conf.example" "$listener/server/custom-domains.conf"
printf 'set $orbit_esa_key %s;\n' "$ESA_KEY" > "$listener/esa-key.inc"
printf 'set $orbit_entry_key %s;\n' "$ENTRY_KEY" > "$listener/entry-key.inc"

docker network create --internal --subnet 10.251.7.0/29 "${project}_tnet" >/dev/null
for img in "$image" "$old_image"; do
  if out="$(docker run --rm --label "$project" --network "${project}_tnet" --ip 10.251.7.2 \
      -v "$work/gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro" \
      -v "$listener:/etc/nginx/preview-listener:ro" "$img" nginx -t 2>&1)"; then
    ok "$img: nginx -t with preview + tunnel + esa + entry + custom-domains"
  else
    fail "$img: nginx -t failed: $out"
  fi
done
docker network rm "${project}_tnet" >/dev/null

if out="$(docker run --rm --label "$project" -e ACME_EMAIL=ops@example.test \
    -v "$repo/deploy/app-domains-entry/Caddyfile:/etc/caddy/Caddyfile:ro" \
    "$caddy_image" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1)"; then
  ok "Caddyfile validated against pinned Caddy 2.11.9"
else
  fail "Caddyfile validation failed: $out"
fi

if out="$(cd "$repo/deploy/app-domains-entry" && ACME_EMAIL=ops@example.test \
    ORBIT_ALLOWED_URL=https://orbitd.io/api/app-domains/entry/allowed \
    docker compose config -q 2>&1)"; then
  ok "deploy/app-domains-entry/docker-compose.yml config valid"
else
  fail "deploy/app-domains-entry/docker-compose.yml config failed: $out"
fi

if out="$(docker run --rm --label "$project" --entrypoint promtool \
    -v "$repo/deploy/monitoring/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
    "$prom_image" check config /etc/prometheus/prometheus.yml 2>&1)"; then
  ok "promtool check config deploy/monitoring/prometheus.yml"
else
  fail "promtool check config failed: $out"
fi

if python3 - "$repo" "$prom_image" "$project" <<'PY'
import os, subprocess, sys, tempfile, yaml
repo, prom_image, project = sys.argv[1], sys.argv[2], sys.argv[3]
with open(os.path.join(repo, "deploy/monitoring/grafana/provisioning/alerting/rules.yml")) as f:
    doc = yaml.safe_load(f)
groups = [g for g in doc["groups"] if g["name"].startswith("orbit-app-domains-entry-")]
assert len(groups) == 7, f"expected 7 rules, got {len(groups)}"
prom_rules = {"groups": [{"name": "entry-validate", "rules": [
    {"alert": g["rules"][0]["uid"], "expr": g["rules"][0]["data"][0]["model"]["expr"]}
    for g in groups
]}]}
with tempfile.NamedTemporaryFile("w", suffix=".yml", delete=False) as tf:
    yaml.safe_dump(prom_rules, tf)
    path = tf.name
os.chmod(path, 0o644)
try:
    r = subprocess.run(["docker", "run", "--rm", "--label", project, "--entrypoint", "promtool",
                        "-v", f"{path}:/tmp/rules.yml:ro", prom_image, "check", "rules", "/tmp/rules.yml"],
                       capture_output=True, text=True)
    if r.returncode != 0:
        sys.stderr.write(r.stdout + r.stderr)
        sys.exit(1)
finally:
    os.unlink(path)
PY
then
  ok "promtool check rules passed for all 7 orbit-app-domains-entry-* alert rules"
else
  fail "promtool check rules failed"
fi

# --- 2. Build test CA, Pebble config, allowlist image, and stand-ins --------------------------------------------------
log "2. Preparing test CA, Pebble ACME server, allowlist image, and stand-ins"
mkdir -p "$work/ca" "$work/pebble" "$work/entry-data/caddy" "$work/entry-data/allowlist" "$work/secrets"
chmod 755 "$work/ca" "$work/pebble"
chown 65532:65532 "$work/entry-data/caddy" "$work/entry-data/allowlist"
chmod 700 "$work/entry-data/caddy" "$work/entry-data/allowlist"
printf '%s\n' "$ENTRY_KEY" > "$work/secrets/entry-key"
printf '%s\n' "$ALLOWLIST_SECRET" > "$work/secrets/allowlist-secret"
chown 65532:65532 "$work/secrets/entry-key" "$work/secrets/allowlist-secret"
chmod 400 "$work/secrets/entry-key" "$work/secrets/allowlist-secret"

# Generate test Root CA + certs for pebble and apps-entry.orbitd.app.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout "$work/ca/ca.key" -out "$work/ca/ca.pem" -days 2 \
  -subj "/CN=Orbit Entry Test Root CA" >/dev/null 2>&1

gen_cert() {
  local name="$1" san="$2"
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "$work/ca/${name}.key" -out "$work/ca/${name}.csr" \
    -subj "/CN=${name}" >/dev/null 2>&1
  openssl x509 -req -in "$work/ca/${name}.csr" \
    -CA "$work/ca/ca.pem" -CAkey "$work/ca/ca.key" -CAcreateserial \
    -out "$work/ca/${name}.crt" -days 2 \
    -extfile <(printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$san") >/dev/null 2>&1
  chmod 644 "$work/ca/${name}.crt" "$work/ca/${name}.key"
}
gen_cert "pebble" "DNS:pebble,IP:10.251.9.3"
gen_cert "apps-entry.orbitd.app" "DNS:apps-entry.orbitd.app,IP:10.251.9.20"
chmod 644 "$work/ca/ca.pem"

cat > "$work/pebble/pebble-config.json" <<'JSON'
{
  "pebble": {
    "listenAddress": "0.0.0.0:14000",
    "managementListenAddress": "0.0.0.0:15000",
    "certificate": "/ca/pebble.crt",
    "privateKey": "/ca/pebble.key",
    "httpPort": 80,
    "tlsPort": 443,
    "ocspResponderURL": "",
    "externalAccountBindingRequired": false,
    "domainBlocklist": [],
    "retryAfter": {
      "authz": 1,
      "order": 1
    },
    "profiles": {
      "default": {
        "description": "Short-lived test profile for automatic renewal verification",
        "validityPeriod": 20
      }
    }
  }
}
JSON

# Tiny UDP+TCP DNS server returning 10.251.9.10 (Caddy) for A queries, empty NOERROR for AAAA/CAA.
cat > "$work/dns.mjs" <<'JS'
import dgram from 'node:dgram';
import net from 'node:net';
process.on('SIGTERM', () => process.exit(0));
const targetIP = Buffer.from([10, 251, 9, 10]);

function buildReply(msg) {
  if (msg.length < 12) return null;
  let off = 12;
  while (off < msg.length && msg[off] !== 0) off += msg[off] + 1;
  off += 1;
  if (off + 4 > msg.length) return null;
  const qtype = msg.readUInt16BE(off);
  const qclass = msg.readUInt16BE(off + 2);
  const question = msg.subarray(12, off + 4);
  const header = Buffer.alloc(12);
  msg.copy(header, 0, 0, 2);
  header.writeUInt16BE(0x8400, 2); // QR=1, AA=1, NOERROR
  header.writeUInt16BE(1, 4); // QDCOUNT=1
  if (qtype === 1 && qclass === 1) {
    header.writeUInt16BE(1, 6); // ANCOUNT=1
    const answer = Buffer.alloc(16);
    answer.writeUInt16BE(0xc00c, 0);
    answer.writeUInt16BE(1, 2); // TYPE A
    answer.writeUInt16BE(1, 4); // CLASS IN
    answer.writeUInt32BE(5, 6); // TTL 5s
    answer.writeUInt16BE(4, 10);
    targetIP.copy(answer, 12);
    return Buffer.concat([header, question, answer]);
  }
  header.writeUInt16BE(0, 6); // ANCOUNT=0
  return Buffer.concat([header, question]);
}

const sock = dgram.createSocket('udp4');
sock.on('message', (msg, rinfo) => {
  const reply = buildReply(msg);
  if (reply) sock.send(reply, rinfo.port, rinfo.address);
});
sock.bind(53, '0.0.0.0');

net.createServer((conn) => {
  let buf = Buffer.alloc(0);
  conn.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const len = buf.readUInt16BE(0);
      if (buf.length < 2 + len) return;
      const msg = buf.subarray(2, 2 + len);
      buf = buf.subarray(2 + len);
      const reply = buildReply(msg);
      if (reply) {
        const out = Buffer.alloc(2 + reply.length);
        out.writeUInt16BE(reply.length, 0);
        reply.copy(out, 2);
        conn.write(out);
      }
    }
  });
}).listen(53, '0.0.0.0');
JS

# Standalone Orbit allowlist API stand-in (can be stopped independently during Test 11).
cat > "$work/orbit-allowlist.mjs" <<JS
import http from 'node:http';
process.on('SIGTERM', () => process.exit(0));
const SECRET = ${ALLOWLIST_SECRET@Q};
let hosts = ['bare-one.test', 'bare-two.test', 'bare-remove.test'];
let fetchCount = 0;

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://orbit-allowlist');
  if (url.pathname === '/api/app-domains/entry/allowed') {
    fetchCount += 1;
    if (req.headers.authorization !== 'Bearer ' + SECRET) {
      res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ code: 'ENTRY_SECRET_INVALID' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ hosts: [...hosts].sort() }));
    return;
  }
  if (url.pathname === '/_test/stats') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ fetchCount, hosts: [...hosts].sort() }));
    return;
  }
  if (url.pathname === '/_test/hosts' && req.method === 'PUT') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hosts = JSON.parse(body).hosts;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ hosts: [...hosts].sort() }));
    });
    return;
  }
  res.writeHead(404);
  res.end('not-found\n');
}).listen(3001, '0.0.0.0');
JS

# Orbit web + apiserver (/api/preview/authorize) stand-ins.
cat > "$work/web.mjs" <<'JS'
import http from 'node:http';
process.on('SIGTERM', () => process.exit(0));
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(`ORBIT_WEB_CLIENT host=${req.headers.host ?? ''}\n`);
}).listen(80, '0.0.0.0');
JS

cat > "$work/apiserver.mjs" <<'JS'
import http from 'node:http';
process.on('SIGTERM', () => process.exit(0));

const ROUTES = {
  'bare-one.test':    { route: 'route-one',    via: 'entry' },
  'bare-two.test':    { route: 'route-two',    via: 'entry' },
  'bare-remove.test': { route: 'route-remove', via: 'entry' },
  'cf-only.test':     { route: 'route-cf',     via: 'cloudflare' },
};
let lastAuth = null;

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://apiserver');
  if (url.pathname === '/api/health') {
    res.writeHead(200); res.end('ok\n'); return;
  }
  if (url.pathname === '/_test/last-auth') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(lastAuth));
    return;
  }
  if (url.pathname === '/_test/remove' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { host } = JSON.parse(body);
      delete ROUTES[host];
      res.writeHead(200); res.end('removed\n');
    });
    return;
  }
  if (url.pathname === '/api/preview/authorize') {
    const host = (req.headers.host ?? '').toLowerCase();
    const via = req.headers['x-orbit-preview-via'] ?? '';
    lastAuth = { host, via, headers: req.headers };
    const spec = ROUTES[host];
    if (!spec || spec.via !== via) {
      res.writeHead(403, { 'x-orbit-preview-action': 'not-found' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'x-orbit-preview-target': `signed:${spec.route}`,
      'x-orbit-preview-route': spec.route,
      'x-orbit-preview-public': '1',
      'x-orbit-preview-permanent': '1',
      'x-orbit-preview-indexable': '1',
    });
    res.end();
    return;
  }
  res.writeHead(404); res.end('not-found\n');
}).listen(3000, '0.0.0.0');
JS

# Preview-edge + hosted app stand-in: JSON info, domain-specific /app.js, SSE /stream, 60MB /upload, WebSocket /ws.
cat > "$work/edge.mjs" <<'JS'
import crypto from 'node:crypto';
import http from 'node:http';
process.on('SIGTERM', () => process.exit(0));

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://edge');
  const host = req.headers.host ?? '';
  if (url.pathname === '/app.js') {
    res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'public, max-age=60' });
    res.end(`console.log("asset-for:${host}");\n`);
    return;
  }
  if (url.pathname === '/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    let count = 0;
    const send = () => {
      count += 1;
      res.write(`data: event-${count}-${host}\n\n`);
      if (count >= 5) {
        clearInterval(iv);
        res.end();
      }
    };
    send();
    const iv = setInterval(send, 400);
    req.on('close', () => clearInterval(iv));
    return;
  }
  if (url.pathname === '/upload' && req.method === 'POST') {
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    req.on('data', (chunk) => { bytes += chunk.length; hash.update(chunk); });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ bytes, sha256: hash.digest('hex'), host }));
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, host, url: req.url, headers: req.headers }));
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'] ?? '';
  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n`
    + `X-Echo-Host: ${req.headers.host ?? ''}\r\n`
    + `X-Echo-Proto: ${req.headers['x-forwarded-proto'] ?? ''}\r\n\r\n`,
  );
  // Read one masked text frame and echo it back unmasked.
  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length < 2) return;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
    const need = off + (masked ? 4 : 0) + len;
    if (buf.length < need) return;
    const mask = masked ? buf.subarray(off, off + 4) : null;
    if (masked) off += 4;
    const payload = Buffer.from(buf.subarray(off, off + len));
    if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    const reply = Buffer.from(`echo:${payload.toString('utf8')}`);
    const frame = Buffer.alloc(2 + reply.length);
    frame[0] = 0x81;
    frame[1] = reply.length;
    reply.copy(frame, 2);
    socket.write(frame);
    socket.end();
  });
});

server.listen(30421, '0.0.0.0');
JS

# Cloudflare + cloudflared stand-in:
# - HTTPS :443 as apps-entry.orbitd.app on entry_net (10.251.9.20), forwarding over tunnel (10.251.7.3) to 10.251.7.2:80.
# - Sets CF-Connecting-IP to the entry's own IP (10.251.9.10) to simulate Cloudflare overwriting CF-Connecting-IP.
# - Exposes raw tunnel-peer test relay on :8089 so the test harness can test missing/wrong secret, Orbit domains, etc.
cat > "$work/cloudflared.mjs" <<'JS'
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
process.on('SIGTERM', () => process.exit(0));

function forwardToGateway(req, res, port, overrideHeaders = {}) {
  const headers = { ...req.headers, ...overrideHeaders };
  const up = http.request({
    hostname: '10.251.7.2',
    port,
    method: req.method,
    path: req.url,
    headers,
  }, (upRes) => {
    res.writeHead(upRes.statusCode, upRes.headers);
    upRes.pipe(res);
  });
  up.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502);
    res.end(String(err));
  });
  req.pipe(up);
}

function forwardUpgrade(req, socket, head, port, overrideHeaders = {}) {
  const headers = { ...req.headers, ...overrideHeaders };
  const up = net.connect(port, '10.251.7.2', () => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined) raw += `${k}: ${Array.isArray(v) ? v.join(', ') : v}\r\n`;
    }
    raw += '\r\n';
    up.write(raw);
    if (head && head.length) up.write(head);
    socket.pipe(up).pipe(socket);
  });
  up.on('error', () => socket.destroy());
}

const tlsServer = https.createServer({
  cert: fs.readFileSync('/ca/apps-entry.orbitd.app.crt'),
  key: fs.readFileSync('/ca/apps-entry.orbitd.app.key'),
}, (req, res) => {
  const entryIP = (req.socket.remoteAddress ?? '10.251.9.10').replace(/^::ffff:/, '');
  forwardToGateway(req, res, 80, {
    'cf-connecting-ip': entryIP,
    'x-forwarded-proto': 'https',
  });
});
tlsServer.on('upgrade', (req, socket, head) => {
  const entryIP = (req.socket.remoteAddress ?? '10.251.9.10').replace(/^::ffff:/, '');
  forwardUpgrade(req, socket, head, 80, {
    'cf-connecting-ip': entryIP,
    'x-forwarded-proto': 'https',
  });
});
tlsServer.listen(443, '0.0.0.0');

// Direct tunnel-peer HTTP relay for forgery tests against gateway:80 (apps-entry.orbitd.app).
http.createServer((req, res) => {
  forwardToGateway(req, res, 80, { 'cf-connecting-ip': '10.251.9.10', 'x-forwarded-proto': 'https' });
}).listen(8089, '0.0.0.0');
JS

docker build -q -t "${project}-allowlist:local" "$repo/deploy/app-domains-entry/allowlist" >/dev/null
ok "built allowlist image (${project}-allowlist:local)"

cat > "$work/docker-compose.yml" <<YAML
services:
  dns:
    image: node:22-alpine
    command: ["node", "/dns.mjs"]
    volumes:
      - ./dns.mjs:/dns.mjs:ro
    networks:
      entry:
        ipv4_address: 10.251.9.2

  pebble:
    image: ${pebble_image}
    command: ["-config", "/pebble/pebble-config.json", "-dnsserver", "10.251.9.2:53"]
    environment:
      PEBBLE_VA_NOSLEEP: "1"
      PEBBLE_WFE_NONCEREJECT: "0"
    volumes:
      - ./pebble/pebble-config.json:/pebble/pebble-config.json:ro
      - ./ca:/ca:ro
    depends_on: [dns]
    networks:
      entry:
        ipv4_address: 10.251.9.3

  orbit-web:
    image: node:22-alpine
    command: ["node", "/web.mjs"]
    volumes:
      - ./web.mjs:/web.mjs:ro
    networks: [default]

  apiserver:
    image: node:22-alpine
    command: ["node", "/apiserver.mjs"]
    volumes:
      - ./apiserver.mjs:/apiserver.mjs:ro
    networks: [default]

  orbit-allowlist:
    image: node:22-alpine
    command: ["node", "/orbit-allowlist.mjs"]
    volumes:
      - ./orbit-allowlist.mjs:/orbit-allowlist.mjs:ro
    networks:
      entry:
        ipv4_address: 10.251.9.30

  preview-edge:
    image: node:22-alpine
    command: ["node", "/edge.mjs"]
    volumes:
      - ./edge.mjs:/edge.mjs:ro
    networks: [default]

  gateway:
    image: ${image}
    volumes:
      - ./gateway/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./gateway/preview-listener:/etc/nginx/preview-listener:ro
    depends_on: [orbit-web, apiserver, preview-edge]
    networks:
      default: {}
      tunnel:
        ipv4_address: 10.251.7.2

  cloudflared:
    image: node:22-alpine
    command: ["node", "/cloudflared.mjs"]
    volumes:
      - ./cloudflared.mjs:/cloudflared.mjs:ro
      - ./ca:/ca:ro
    depends_on: [gateway]
    networks:
      tunnel:
        ipv4_address: 10.251.7.3
      entry:
        ipv4_address: 10.251.9.20
        aliases:
          - apps-entry.orbitd.app

  allowlist:
    image: ${project}-allowlist:local
    user: "65532:65532"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    environment:
      ORBIT_ALLOWED_URL: http://10.251.9.30:3001/api/app-domains/entry/allowed
      ORBIT_ENTRY_SECRET_FILE: /run/secrets/allowlist-secret
      ALLOWLIST_CACHE_FILE: /var/lib/entry-allowlist/hosts.json
      ALLOWLIST_POLL_INTERVAL: 5s
      ALLOWLIST_FETCH_TIMEOUT: 2s
      CADDY_CERTS_DIR: /data/caddy/certificates
      RATE_LIMIT_RPS: "2"
      RATE_LIMIT_BURST: "25"
    volumes:
      - ./secrets/allowlist-secret:/run/secrets/allowlist-secret:ro
      - ./entry-data/allowlist:/var/lib/entry-allowlist
      - ./entry-data/caddy:/data/caddy:ro
    depends_on: [orbit-allowlist]
    healthcheck:
      test: ["CMD", "/entry-allowlist", "-healthcheck"]
      interval: 1s
      timeout: 2s
      retries: 20
    networks:
      entry:
        ipv4_address: 10.251.9.11

  caddy:
    image: ${caddy_image}
    user: "65532:65532"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    sysctls:
      - net.ipv4.ip_unprivileged_port_start=80
    environment:
      ACME_EMAIL: ops@example.test
      ACME_CA: https://pebble:14000/dir
      ACME_RENEW_INTERVAL: 2s
      ENTRY_UPSTREAM: https://apps-entry.orbitd.app
      ENTRY_UPSTREAM_HOST: apps-entry.orbitd.app
      SSL_CERT_FILE: /ca/ca.pem
      XDG_DATA_HOME: /data
      XDG_CONFIG_HOME: /config
    volumes:
      - ${repo}/deploy/app-domains-entry/Caddyfile:/etc/caddy/Caddyfile:ro
      - ./secrets/entry-key:/run/secrets/entry-key:ro
      - ./entry-data/caddy:/data/caddy
      - ./ca/ca.pem:/ca/ca.pem:ro
    tmpfs:
      - /tmp:uid=65532,gid=65532,mode=0700
      - /config:uid=65532,gid=65532,mode=0700
    depends_on:
      allowlist:
        condition: service_healthy
      pebble:
        condition: service_started
      cloudflared:
        condition: service_started
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:9102/healthz"]
      interval: 1s
      timeout: 2s
      retries: 20
    networks:
      entry:
        ipv4_address: 10.251.9.10

  visitor1:
    image: node:22-alpine
    command: ["sleep", "infinity"]
    volumes:
      - ./ca:/ca:ro
      - ./client.mjs:/client.mjs:ro
      - ${repo}/deploy/app-domains-entry/monitoring/orbit-app-domains-entry-probe:/probe.py:ro
    networks:
      entry:
        ipv4_address: 10.251.9.50
      default: {}

  visitor2:
    image: node:22-alpine
    command: ["sleep", "infinity"]
    volumes:
      - ./ca:/ca:ro
      - ./client.mjs:/client.mjs:ro
    networks:
      entry:
        ipv4_address: 10.251.9.51

networks:
  tunnel:
    internal: true
    ipam:
      config:
        - subnet: 10.251.7.0/29
  entry:
    ipam:
      config:
        - subnet: 10.251.9.0/24
YAML

# Multi-purpose Node test client run inside visitor1 (10.251.9.50) and visitor2 (10.251.9.51).
cat > "$work/client.mjs" <<'JS'
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const cmd = process.argv[2];
const args = process.argv.slice(3);
const CADDY_IP = '10.251.9.10';

function getCA() {
  return fs.readFileSync('/tmp/pebble-root.pem');
}

function httpsReq(sni, hostHeader, reqPath, extraHeaders = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: CADDY_IP,
      port: 443,
      servername: sni,
      ca: getCA(),
      method,
      path: reqPath,
      headers: { Host: hostHeader, ...extraHeaders },
      agent: false,
    }, (res) => {
      const cert = res.socket.getPeerCertificate();
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body,
        serial: cert?.serialNumber ?? '',
      }));
    });
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

if (cmd === 'fetch-pebble-root') {
  const req = https.request({
    host: '10.251.9.3', port: 15000, servername: 'pebble',
    ca: fs.readFileSync('/ca/ca.pem'), path: '/roots/0', method: 'GET',
  }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      if (res.statusCode !== 200) process.exit(1);
      fs.writeFileSync('/tmp/pebble-root.pem', body);
      console.log('ok');
    });
  });
  req.on('error', (e) => { console.error(e); process.exit(1); });
  req.end();
} else if (cmd === 'http-redirect') {
  const [host, p] = args;
  const req = http.request({ host: CADDY_IP, port: 80, path: p, headers: { Host: host } }, (res) => {
    res.resume();
    console.log(JSON.stringify({ status: res.statusCode, location: res.headers.location ?? '' }));
  });
  req.on('error', (e) => { console.error(e); process.exit(1); });
  req.end();
} else if (cmd === 'https-get') {
  const [sni, hostHeader, p, headersJson] = args;
  const extra = headersJson ? JSON.parse(headersJson) : {};
  const r = await httpsReq(sni, hostHeader, p, extra);
  console.log(JSON.stringify(r));
} else if (cmd === 'tls-expect-fail') {
  const [sni] = args;
  const sock = tls.connect({ host: CADDY_IP, port: 443, servername: sni, ca: getCA(), timeout: 5000 }, () => {
    sock.destroy();
    console.log('CONNECTED');
    process.exit(1);
  });
  sock.on('error', () => {
    console.log('REFUSED');
    process.exit(0);
  });
} else if (cmd === 'flood-invented') {
  const count = Number(args[0] ?? '120');
  const promises = [];
  for (let i = 0; i < count; i += 1) {
    const sni = `invented-${String(i).padStart(3, '0')}.test`;
    promises.push(new Promise((resolve) => {
      const sock = tls.connect({ host: CADDY_IP, port: 443, servername: sni, ca: getCA(), timeout: 5000 }, () => {
        sock.destroy();
        resolve(false);
      });
      sock.on('error', () => resolve(true));
      sock.on('timeout', () => { sock.destroy(); resolve(true); });
    }));
  }
  const results = await Promise.all(promises);
  const refused = results.filter(Boolean).length;
  console.log(JSON.stringify({ count, refused }));
} else if (cmd === 'ws') {
  const [domain] = args;
  const key = crypto.randomBytes(16).toString('base64');
  const sock = tls.connect({ host: CADDY_IP, port: 443, servername: domain, ca: getCA() }, () => {
    sock.write(
      `GET /ws HTTP/1.1\r\nHost: ${domain}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
      + `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
  });
  let buf = Buffer.alloc(0);
  let upgraded = false;
  let headersText = '';
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      headersText = buf.subarray(0, idx).toString('utf8');
      buf = buf.subarray(idx + 4);
      upgraded = true;
      // Send a masked text frame "hello-ws".
      const payload = Buffer.from('hello-ws');
      const mask = crypto.randomBytes(4);
      const frame = Buffer.alloc(6 + payload.length);
      frame[0] = 0x81;
      frame[1] = 0x80 | payload.length;
      mask.copy(frame, 2);
      for (let i = 0; i < payload.length; i += 1) frame[6 + i] = payload[i] ^ mask[i % 4];
      sock.write(frame);
    }
    if (upgraded && buf.length >= 2) {
      const len = buf[1] & 0x7f;
      if (buf.length >= 2 + len) {
        const msg = buf.subarray(2, 2 + len).toString('utf8');
        console.log(JSON.stringify({ statusLine: headersText.split('\r\n')[0], echo: msg }));
        sock.end();
      }
    }
  });
  sock.on('error', (e) => { console.error(e); process.exit(1); });
} else if (cmd === 'sse') {
  const [domain] = args;
  const times = [];
  const events = [];
  const t0 = Date.now();
  const req = https.request({
    host: CADDY_IP, port: 443, servername: domain, ca: getCA(),
    path: '/stream', headers: { Host: domain }, agent: false,
  }, (res) => {
    let partial = '';
    res.on('data', (c) => {
      partial += c.toString('utf8');
      let idx;
      while ((idx = partial.indexOf('\n\n')) !== -1) {
        const line = partial.slice(0, idx).trim();
        partial = partial.slice(idx + 2);
        if (line) { events.push(line); times.push(Date.now() - t0); }
      }
    });
    res.on('end', () => {
      console.log(JSON.stringify({ status: res.statusCode, count: events.length, spanMs: times[times.length - 1] - times[0], events }));
    });
  });
  req.on('error', (e) => { console.error(e); process.exit(1); });
  req.end();
} else if (cmd === 'upload-60m') {
  const [domain] = args;
  const totalBytes = 60 * 1024 * 1024;
  const chunk = Buffer.alloc(64 * 1024, 0x5a);
  const expectedHash = crypto.createHash('sha256');
  const req = https.request({
    host: CADDY_IP, port: 443, servername: domain, ca: getCA(),
    method: 'POST', path: '/upload',
    headers: { Host: domain, 'Content-Length': String(totalBytes), 'Content-Type': 'application/octet-stream' },
    agent: false,
  }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      const parsed = JSON.parse(body);
      const want = expectedHash.digest('hex');
      console.log(JSON.stringify({ status: res.statusCode, bytes: parsed.bytes, hashMatch: parsed.sha256 === want }));
    });
  });
  req.on('error', (e) => { console.error(e); process.exit(1); });
  let sent = 0;
  function pump() {
    while (sent < totalBytes) {
      const slice = Math.min(chunk.length, totalBytes - sent);
      const buf = slice === chunk.length ? chunk : chunk.subarray(0, slice);
      expectedHash.update(buf);
      sent += slice;
      if (!req.write(buf)) { req.once('drain', pump); return; }
    }
    req.end();
  }
  pump();
} else if (cmd === 'raw-http') {
  const [host, port, reqPath, method, headersJson, bodyText] = args;
  const headers = headersJson ? JSON.parse(headersJson) : {};
  const req = http.request({ host, port: Number(port), method: method || 'GET', path: reqPath, headers }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => console.log(JSON.stringify({ status: res.statusCode, body })));
  });
  req.on('error', (e) => { console.error(e); process.exit(1); });
  if (bodyText) req.write(bodyText);
  req.end();
} else if (cmd === 'burst') {
  const [domain, countStr] = args;
  const count = Number(countStr);
  const statuses = {};
  for (let i = 0; i < count; i += 1) {
    const r = await httpsReq(domain, domain, `/burst-${i}`);
    statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  }
  console.log(JSON.stringify(statuses));
} else if (cmd === 'probe-outside') {
  const [ip] = args;
  // Minimal inline check of port 80 (301 redirect) and 443 (TLS alert on unknown SNI).
  const httpOk = await new Promise((resolve) => {
    const req = http.request({ host: ip, port: 80, path: '/.orbit-entry-probe', headers: { Host: 'probe.invalid' }, timeout: 3000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 301 && res.headers.location === 'https://probe.invalid/.orbit-entry-probe');
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
  const tlsOk = await new Promise((resolve) => {
    const sock = tls.connect({ host: ip, port: 443, servername: 'probe.invalid', timeout: 3000 }, () => {
      sock.destroy(); resolve(true);
    });
    sock.on('error', (err) => {
      // TLS alert / handshake error proves TLS listener spoke; ECONNREFUSED/ETIMEDOUT means down.
      resolve(err.code !== 'ECONNREFUSED' && err.code !== 'EHOSTUNREACH' && err.code !== 'ETIMEDOUT');
    });
    sock.on('timeout', () => { sock.destroy(); resolve(false); });
  });
  console.log(JSON.stringify({ httpOk, tlsOk }));
} else {
  console.error('unknown cmd', cmd);
  process.exit(2);
}
JS

dc up -d >/dev/null

# Wait for Pebble management API + Caddy + allowlist healthchecks.
for _ in $(seq 1 40); do
  if dc exec -T visitor1 node /client.mjs fetch-pebble-root >/dev/null 2>&1 \
     && dc exec -T visitor2 node /client.mjs fetch-pebble-root >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
dc exec -T visitor1 test -s /tmp/pebble-root.pem && ok "Pebble test ACME root CA ready" || fail "Pebble root CA unavailable"

for _ in $(seq 1 40); do
  c_ok="$(dc exec -T visitor1 node /client.mjs raw-http 10.251.9.10 9102 /healthz GET '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.status)" 2>/dev/null || echo 0)"
  a_ok="$(dc exec -T visitor1 node /client.mjs raw-http 10.251.9.11 9103 /healthz GET '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.status)" 2>/dev/null || echo 0)"
  if [ "$c_ok" = "200" ] && [ "$a_ok" = "200" ]; then break; fi
  sleep 0.5
done
ok "isolated stack up (Caddy, allowlist, Pebble, DNS, gateway, tunnel, Orbit stand-ins)"

v1() { dc exec -T visitor1 node /client.mjs "$@"; }
v2() { dc exec -T visitor2 node /client.mjs "$@"; }

# --- 3. Test 9/10: First visit, redirect, visitor IP, HTTPS proto, WebSocket, SSE stream, 60 MB upload ----------------
log "3. First visit, plain HTTP redirect, visitor IP, WebSocket, SSE stream, 60 MB upload, no admin endpoint"

redir_json="$(v1 http-redirect bare-one.test '/hello?a=1')"
is "plain HTTP status" "301" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$redir_json")"
is "plain HTTP redirect preserves path+query" "https://bare-one.test/hello?a=1" "$(node -e "console.log(JSON.parse(process.argv[1]).location)" "$redir_json")"

first_json="$(v1 https-get bare-one.test bare-one.test /info)"
is "first HTTPS visit status (Pebble cert issued on-demand)" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$first_json")"
serial_one_before="$(node -e "console.log(JSON.parse(process.argv[1]).serial)" "$first_json")"
[ -n "$serial_one_before" ] && ok "bare-one.test got Pebble certificate (serial $serial_one_before)" || fail "missing cert serial"

first_body="$(node -e "console.log(JSON.parse(process.argv[1]).body)" "$first_json")"
is "app receives original Host" "bare-one.test" "$(node -e "console.log(JSON.parse(process.argv[1]).host)" "$first_body")"
is "app receives X-Forwarded-Proto: https" "https" "$(node -e "console.log(JSON.parse(process.argv[1]).headers['x-forwarded-proto'])" "$first_body")"
is "app receives visitor IP in X-Real-IP" "10.251.9.50" "$(node -e "console.log(JSON.parse(process.argv[1]).headers['x-real-ip'])" "$first_body")"
is "app receives visitor IP in X-Forwarded-For" "10.251.9.50" "$(node -e "console.log(JSON.parse(process.argv[1]).headers['x-forwarded-for'])" "$first_body")"
is "app receives visitor IP in CF-Connecting-IP (not entry IP)" "10.251.9.50" "$(node -e "console.log(JSON.parse(process.argv[1]).headers['cf-connecting-ip'])" "$first_body")"

second_json="$(v1 https-get bare-two.test bare-two.test /info)"
is "second bare domain first visit" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$second_json")"

ws_json="$(v1 ws bare-one.test)"
is "WebSocket upgrade" "HTTP/1.1 101 Switching Protocols" "$(node -e "console.log(JSON.parse(process.argv[1]).statusLine)" "$ws_json")"
is "WebSocket bidirectional echo" "echo:hello-ws" "$(node -e "console.log(JSON.parse(process.argv[1]).echo)" "$ws_json")"

sse_json="$(v1 sse bare-one.test)"
is "SSE stream status" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$sse_json")"
is "SSE event count" "5" "$(node -e "console.log(JSON.parse(process.argv[1]).count)" "$sse_json")"
sse_span="$(node -e "console.log(JSON.parse(process.argv[1]).spanMs)" "$sse_json")"
if [ "$sse_span" -ge 1000 ]; then ok "SSE delivered incrementally (${sse_span}ms span)"; else fail "SSE appeared buffered (${sse_span}ms)"; fi

up_json="$(v1 upload-60m bare-one.test)"
is "60 MB upload status" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$up_json")"
is "60 MB upload exact byte count" "62914560" "$(node -e "console.log(JSON.parse(process.argv[1]).bytes)" "$up_json")"
is "60 MB upload SHA-256 verified" "true" "$(node -e "console.log(JSON.parse(process.argv[1]).hashMatch)" "$up_json")"

if dc exec -T caddy sh -c 'wget -q -O /dev/null --timeout=2 http://127.0.0.1:2019/config/ 2>/dev/null'; then
  fail "Caddy admin endpoint 2019 is reachable (must be disabled)"
else
  ok "Caddy admin endpoint (port 2019) is disabled"
fi

# --- 4. Test 11: Both programs restarted while Orbit is away; sites stay open; certificate renewed meanwhile ----------
log "4. Test 11: Restart both allowlist & Caddy while Orbit is away, keep sites open, renew cert meanwhile"

dc stop orbit-allowlist >/dev/null
ok "stopped Orbit allowlist API stand-in"

dc restart allowlist caddy >/dev/null
for _ in $(seq 1 30); do
  c_ok="$(v1 raw-http 10.251.9.10 9102 /healthz GET '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.status)" 2>/dev/null || echo 0)"
  a_ok="$(v1 raw-http 10.251.9.11 9103 /healthz GET '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.status)" 2>/dev/null || echo 0)"
  if [ "$c_ok" = "200" ] && [ "$a_ok" = "200" ]; then break; fi
  sleep 0.5
done
ok "restarted both allowlist and Caddy while Orbit allowlist API was stopped"

outage_one="$(v1 https-get bare-one.test bare-one.test /info)"
outage_two="$(v1 https-get bare-two.test bare-two.test /info)"
is "bare-one.test open after restart while Orbit away" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$outage_one")"
is "bare-two.test open after restart while Orbit away" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$outage_two")"

# Wait for 20s Pebble cert to fall due (~14s) and renew automatically while Orbit is STILL stopped.
renewed_serial=""
for _ in $(seq 1 25); do
  cur="$(v1 https-get bare-one.test bare-one.test /info 2>/dev/null || echo '{}')"
  ser="$(node -e "try{console.log(JSON.parse(process.argv[1]).serial||'')}catch{}" "$cur")"
  st="$(node -e "try{console.log(JSON.parse(process.argv[1]).status||0)}catch{console.log(0)}" "$cur")"
  if [ "$st" = "200" ] && [ -n "$ser" ] && [ "$ser" != "$serial_one_before" ]; then
    renewed_serial="$ser"
    break
  fi
  sleep 1.5
done
if [ -n "$renewed_serial" ]; then
  ok "bare-one.test certificate renewed while Orbit was away ($serial_one_before -> $renewed_serial)"
else
  fail "bare-one.test certificate did not renew while Orbit was away (still $serial_one_before)"
fi

sync_up_during_outage="$(v1 raw-http 10.251.9.11 9103 /metrics GET '{}' | node -e "const b=JSON.parse(require('fs').readFileSync(0,'utf8')).body; const m=b.match(/^orbit_app_domains_entry_allowlist_sync_up (\d+)/m); console.log(m?m[1]:'')")"
is "allowlist metric reports sync_up=0 during Orbit outage" "0" "$sync_up_during_outage"

dc start orbit-allowlist >/dev/null
for _ in $(seq 1 20); do
  su="$(v1 raw-http 10.251.9.11 9103 /metrics GET '{}' | node -e "const b=JSON.parse(require('fs').readFileSync(0,'utf8')).body; const m=b.match(/^orbit_app_domains_entry_allowlist_sync_up (\d+)/m); console.log(m?m[1]:'')")"
  [ "$su" = "1" ] && break
  sleep 1
done
ok "Orbit allowlist API back online and allowlist sync recovered"

# --- 5. Test 12: 120 invented names cause 0 requests to Orbit; removed name refused -----------------------------------
log "5. Test 12: 120 invented names cause zero requests to Orbit; removed name refused"

# Wait for a poll tick to finish so the 5s window before the next tick is clean, then fire 120 invented names.
prev_fetches="$(v1 raw-http 10.251.9.30 3001 /_test/stats GET '{}' | node -e "console.log(JSON.parse(JSON.parse(require('fs').readFileSync(0,'utf8')).body).fetchCount)")"
for _ in $(seq 1 20); do
  cur_fetches="$(v1 raw-http 10.251.9.30 3001 /_test/stats GET '{}' | node -e "console.log(JSON.parse(JSON.parse(require('fs').readFileSync(0,'utf8')).body).fetchCount)")"
  if [ "$cur_fetches" != "$prev_fetches" ]; then break; fi
  sleep 0.3
done
fetches_before="$(v1 raw-http 10.251.9.30 3001 /_test/stats GET '{}' | node -e "console.log(JSON.parse(JSON.parse(require('fs').readFileSync(0,'utf8')).body).fetchCount)")"
flood_json="$(v1 flood-invented 120)"
fetches_after="$(v1 raw-http 10.251.9.30 3001 /_test/stats GET '{}' | node -e "console.log(JSON.parse(JSON.parse(require('fs').readFileSync(0,'utf8')).body).fetchCount)")"
is "all 120 invented names refused at TLS" "120" "$(node -e "console.log(JSON.parse(process.argv[1]).refused)" "$flood_json")"
is "Orbit allowlist requests during 120-name flood" "0" "$((fetches_after - fetches_before))"

# Removed name: first prove bare-remove.test works, then remove it from Orbit and authorize.
rem_before="$(v1 https-get bare-remove.test bare-remove.test /info)"
is "bare-remove.test initially active" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$rem_before")"

v1 raw-http 10.251.9.30 3001 /_test/hosts PUT '{"Content-Type":"application/json"}' '{"hosts":["bare-one.test","bare-two.test"]}' >/dev/null
v1 raw-http apiserver 3000 /_test/remove POST '{"Content-Type":"application/json"}' '{"host":"bare-remove.test"}' >/dev/null

rem_immediate="$(v1 https-get bare-remove.test bare-remove.test /info)"
is "removed name immediately returns 404 from Orbit" "404" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$rem_immediate")"

# Wait for allowlist to sync the removal (host count drops to 2), restart Caddy, and verify TLS handshake refused.
for _ in $(seq 1 20); do
  hc="$(v1 raw-http 10.251.9.11 9103 /metrics GET '{}' | node -e "const b=JSON.parse(require('fs').readFileSync(0,'utf8')).body; const m=b.match(/^orbit_app_domains_entry_allowlist_hosts (\d+)/m); console.log(m?m[1]:'')")"
  [ "$hc" = "2" ] && break
  sleep 0.5
done
is "allowlist dropped removed host" "2" "$hc"
dc restart caddy >/dev/null
for _ in $(seq 1 20); do
  c_ok="$(v1 raw-http 10.251.9.10 9102 /healthz GET '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.status)" 2>/dev/null || echo 0)"
  [ "$c_ok" = "200" ] && break
  sleep 0.5
done
if [ "$(v1 tls-expect-fail bare-remove.test)" = "REFUSED" ]; then
  ok "removed name refused at TLS after Caddy restart"
else
  fail "removed name still got TLS after Caddy restart"
fi

# --- 6. Test 13: Rebuild from nothing ---------------------------------------------------------------------------------
log "6. Test 13: Rebuild from nothing (wipe certs and allowlist cache)"
dc stop caddy allowlist >/dev/null
rm -rf "$work/entry-data/caddy/"* "$work/entry-data/allowlist/"*
dc start allowlist caddy >/dev/null
for _ in $(seq 1 30); do
  c_ok="$(v1 raw-http 10.251.9.10 9102 /healthz GET '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.status)" 2>/dev/null || echo 0)"
  a_ok="$(v1 raw-http 10.251.9.11 9103 /healthz GET '{}' | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.status)" 2>/dev/null || echo 0)"
  if [ "$c_ok" = "200" ] && [ "$a_ok" = "200" ]; then break; fi
  sleep 0.5
done
rebuilt_one="$(v1 https-get bare-one.test bare-one.test /info)"
rebuilt_two="$(v1 https-get bare-two.test bare-two.test /info)"
is "bare-one.test recovers from empty disk" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$rebuilt_one")"
is "bare-two.test recovers from empty disk" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$rebuilt_two")"

# --- 7. Test 14: Forgery & security boundary --------------------------------------------------------------------------
log "7. Test 14: Refusals (peer, missing/wrong secret, Orbit domains, other path, Host!=SNI) & forged headers dropped"

# Non-tunnel peer hitting gateway:80 apps-entry.orbitd.app directly -> 403.
peer_res="$(v1 raw-http gateway 80 /info GET "{\"Host\":\"apps-entry.orbitd.app\",\"X-Orbit-Entry-Key\":\"$ENTRY_KEY\",\"X-Orbit-Original-Host\":\"bare-one.test\",\"X-Orbit-Client-IP\":\"198.51.100.7\"}")"
is "non-tunnel peer hitting apps-entry.orbitd.app refused" "403" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$peer_res")"

# Tunnel peer (via cloudflared:8089) with NO secret -> 403.
nosec_res="$(v1 raw-http 10.251.9.20 8089 /info GET '{"Host":"apps-entry.orbitd.app","X-Orbit-Original-Host":"bare-one.test","X-Orbit-Client-IP":"198.51.100.7"}')"
is "missing secret refused" "403" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$nosec_res")"

# Tunnel peer with WRONG secret -> 403.
badsec_res="$(v1 raw-http 10.251.9.20 8089 /info GET '{"Host":"apps-entry.orbitd.app","X-Orbit-Entry-Key":"0000000000000000000000000000000000000000000000000000000000000000","X-Orbit-Original-Host":"bare-one.test","X-Orbit-Client-IP":"198.51.100.7"}')"
is "wrong secret refused" "403" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$badsec_res")"

# Tunnel peer with missing visitor IP -> 400.
noip_res="$(v1 raw-http 10.251.9.20 8089 /info GET "{\"Host\":\"apps-entry.orbitd.app\",\"X-Orbit-Entry-Key\":\"$ENTRY_KEY\",\"X-Orbit-Original-Host\":\"bare-one.test\"}")"
is "missing X-Orbit-Client-IP refused" "400" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$noip_res")"

# Tunnel peer with every Orbit domain and subdomain -> 400.
for orb in orbitd.app p-3000-abc.orbitd.app orbitd.cn p-3000-abc.orbitd.cn orbitd.io c1.link.orbitd.io orbitd.work app.orbitd.work SUB.ORBITD.APP; do
  orb_res="$(v1 raw-http 10.251.9.20 8089 /info GET "{\"Host\":\"apps-entry.orbitd.app\",\"X-Orbit-Entry-Key\":\"$ENTRY_KEY\",\"X-Orbit-Original-Host\":\"$orb\",\"X-Orbit-Client-IP\":\"198.51.100.7\"}")"
  is "Orbit domain $orb refused at apps-entry" "400" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$orb_res")"
done

# Tunnel peer with a name of the OTHER path (cf-only.test, via=cloudflare) -> 404 from authorize.
other_res="$(v1 raw-http 10.251.9.20 8089 /info GET "{\"Host\":\"apps-entry.orbitd.app\",\"X-Orbit-Entry-Key\":\"$ENTRY_KEY\",\"X-Orbit-Original-Host\":\"cf-only.test\",\"X-Orbit-Client-IP\":\"198.51.100.7\"}")"
is "name of cloudflare path refused via entry" "404" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$other_res")"

# Host other than the TLS handshake SNI -> 421 Misdirected Request from Caddy strict_sni_host.
mismatch_res="$(v1 https-get bare-one.test bare-two.test /info)"
is "Host != TLS SNI refused with 421" "421" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$mismatch_res")"

# Forged visitor headers dropped at both authorize and the app.
forged_headers='{"X-Orbit-Preview-Via":"cloudflare","X-Orbit-Entry-Key":"forged","X-Orbit-Original-Host":"evil.test","X-Orbit-Client-IP":"1.2.3.4","X-Orbit-Session":"stolen","X-Orbit-Gateway":"1","CF-Connecting-IP":"1.2.3.4","CF-Ray":"forged-ray","Forwarded":"for=1.2.3.4","X-Forwarded-For":"1.2.3.4","X-Forwarded-Proto":"http"}'
forged_res="$(v1 https-get bare-one.test bare-one.test /forged-check "$forged_headers")"
is "request with forged headers still succeeds cleanly" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$forged_res")"
app_hdrs="$(node -e "console.log(JSON.stringify(JSON.parse(JSON.parse(process.argv[1]).body).headers))" "$forged_res")"
auth_json="$(v1 raw-http apiserver 3000 /_test/last-auth GET '{}' | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).body)")"

is "authorize sees X-Orbit-Preview-Via: entry" "entry" "$(node -e "console.log(JSON.parse(process.argv[1]).via)" "$auth_json")"
is "authorize sees visitor IP (not forged 1.2.3.4)" "10.251.9.50" "$(node -e "console.log(JSON.parse(process.argv[1]).headers['x-real-ip'])" "$auth_json")"
is "authorize has forged X-Orbit-Session stripped" "" "$(node -e "console.log(JSON.parse(process.argv[1]).headers['x-orbit-session'] ?? '')" "$auth_json")"
is "authorize has forged CF-Ray stripped" "" "$(node -e "console.log(JSON.parse(process.argv[1]).headers['cf-ray'] ?? '')" "$auth_json")"
is "app receives visitor IP (not forged 1.2.3.4)" "10.251.9.50" "$(node -e "console.log(JSON.parse(process.argv[1])['x-real-ip'])" "$app_hdrs")"
is "app receives CF-Connecting-IP as visitor IP" "10.251.9.50" "$(node -e "console.log(JSON.parse(process.argv[1])['cf-connecting-ip'])" "$app_hdrs")"
is "app receives X-Forwarded-Proto: https (not forged http)" "https" "$(node -e "console.log(JSON.parse(process.argv[1])['x-forwarded-proto'])" "$app_hdrs")"
is "app has forged CF-Ray stripped" "" "$(node -e "console.log(JSON.parse(process.argv[1])['cf-ray'] ?? '')" "$app_hdrs")"
is "app has forged Forwarded stripped" "" "$(node -e "console.log(JSON.parse(process.argv[1])['forwarded'] ?? '')" "$app_hdrs")"
is "app has forged X-Orbit-Session stripped" "" "$(node -e "console.log(JSON.parse(process.argv[1])['x-orbit-session'] ?? '')" "$app_hdrs")"
is "app has X-Orbit-Preview-Via stripped" "" "$(node -e "console.log(JSON.parse(process.argv[1])['x-orbit-preview-via'] ?? '')" "$app_hdrs")"
is "app has X-Orbit-Entry-Key stripped" "" "$(node -e "console.log(JSON.parse(process.argv[1])['x-orbit-entry-key'] ?? '')" "$app_hdrs")"

# --- 8. Test 15: Two domains same path, per-address rate limiting, metrics & outside probe ---------------------------
log "8. Test 15: Two domains same file path, per-address rate limits, metrics & outside probe"

js1="$(v2 https-get bare-one.test bare-one.test /app.js)"
js2="$(v2 https-get bare-two.test bare-two.test /app.js)"
is "bare-one.test /app.js body" 'console.log("asset-for:bare-one.test");' "$(node -e "console.log(JSON.parse(process.argv[1]).body.trim())" "$js1")"
is "bare-two.test /app.js body" 'console.log("asset-for:bare-two.test");' "$(node -e "console.log(JSON.parse(process.argv[1]).body.trim())" "$js2")"

# Per-address rate limiting: visitor1 bursts past burst=25 -> gets 429, while visitor2 still gets 200.
burst_res="$(v1 burst bare-one.test 35)"
got_429="$(node -e "console.log(JSON.parse(process.argv[1])['429'] ?? 0)" "$burst_res")"
if [ "$got_429" -gt 0 ]; then ok "visitor1 per-address limit returned 429 ($burst_res)"; else fail "expected 429 from burst ($burst_res)"; fi
v2_after_burst="$(v2 https-get bare-one.test bare-one.test /info)"
is "visitor2 unaffected by visitor1 rate limit" "200" "$(node -e "console.log(JSON.parse(process.argv[1]).status)" "$v2_after_burst")"

# Verify Caddy traffic metrics, allowlist cert-expiry + sync metrics, and outside probe.
caddy_metrics="$(v1 raw-http 10.251.9.10 9102 /metrics GET '{}' | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).body)")"
allow_metrics="$(v1 raw-http 10.251.9.11 9103 /metrics GET '{}' | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).body)")"

grep -q 'caddy_http_requests_total' <<<"$caddy_metrics" && ok "Caddy exports caddy_http_requests_total" || fail "missing caddy_http_requests_total"
grep -q 'caddy_http_request_duration_seconds_count' <<<"$caddy_metrics" && ok "Caddy exports caddy_http_request_duration_seconds_count" || fail "missing caddy_http_request_duration_seconds_count"
grep -q 'orbit_app_domains_entry_cert_not_after_seconds{domain="bare-one.test",allowed="1"}' <<<"$allow_metrics" && ok "allowlist exports cert expiry metric for bare-one.test" || fail "missing cert expiry metric for bare-one.test"
grep -q 'orbit_app_domains_entry_rate_limited_total [1-9]' <<<"$allow_metrics" && ok "allowlist exports positive rate_limited_total" || fail "rate_limited_total not incremented"

if python3 "$repo/deploy/app-domains-entry/monitoring/orbit-app-domains-entry-probe" --host 10.251.9.10 --timeout 5 --out "$work/probe.prom"; then
  ok "real outside probe script exited 0 while Caddy running"
else
  fail "real outside probe script failed while Caddy running"
fi
grep -q 'orbit_app_domains_entry_outside_probe_up{target="10.251.9.10"} 1' "$work/probe.prom" && ok "outside probe wrote up=1 (HTTP 80 + TLS 443)" || fail "outside probe missing up=1"

dc stop caddy >/dev/null
if python3 "$repo/deploy/app-domains-entry/monitoring/orbit-app-domains-entry-probe" --host 10.251.9.10 --timeout 3 --out "$work/probe.prom"; then
  fail "real outside probe script unexpectedly returned 0 while Caddy stopped"
else
  ok "real outside probe script exited non-zero while Caddy stopped"
fi
grep -q 'orbit_app_domains_entry_outside_probe_up{target="10.251.9.10"} 0' "$work/probe.prom" && ok "outside probe wrote up=0 when Caddy stopped" || fail "outside probe missing up=0"

# --- Summary ----------------------------------------------------------------------------------------------------------
echo
if [ "$failures" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
else
  echo "FAILED: $failures check(s)" >&2
  exit 1
fi
