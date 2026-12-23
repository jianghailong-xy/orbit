// The web gateway's routes for several apiservers (task 34nb3xgCijTDzQJVXDVT7; docs/self-hosting.md, "Several
// apiservers"): the session streams by session, and the runners' link tokens, over every apiserver.
//
// Two facts decide how the files are laid out, and this file pins both:
//
//   - A deployment keeps the nginx:alpine it first pulled: /upgrade refreshes base images only with --pull-base. The
//     routes need upstream `resolve`, which nginx has since 1.27.3, and an nginx that cannot parse its configuration
//     does not start, which takes every request the gateway serves down with it. So gateway/nginx.conf, which every
//     deployment runs, uses nothing of the kind, and the routes are in gateway/several-apiservers/, which a deployment
//     with more than one apiserver mounts where gateway/nginx.conf includes it.
//   - nginx's consistent hash places a server by its name, so the addresses of one name (the alias every apiserver
//     answers to) would be taken in turn. The session streams use plain hash.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(repo, file), 'utf8');

const main = read('gateway/nginx.conf');
const upstreams = read('gateway/several-apiservers/http/upstreams.conf');
const routes = read('gateway/several-apiservers/server/routes.conf');
// Where gateway/nginx.conf includes the two files from, and where a deployment mounts their directory.
const MOUNT = '/etc/nginx/several-apiservers';
// Where a two-stage deploy writes, inside the running gateway, the container a release hands over to
// (deploy/two-stage/deploy-stage.sh); nothing is mounted there.
const HANDOVER = '/etc/nginx/handover';
// Where gateway/nginx.conf includes the internal TLS listener from, and where a deployment that runs one mounts
// gateway/internal-listener/ (its README.md).
const INTERNAL = '/etc/nginx/internal-listener';

/** The configuration without its comments: nginx's comments run from # to the end of the line. */
const uncommented = (conf) => conf.split('\n').map((line) => line.replace(/(^|\s)#.*$/, '').trimEnd()).join('\n');

/** The body of the first block whose header matches `header`, braces counted. */
function block(conf, header) {
  const text = uncommented(conf);
  const at = text.search(header);
  assert.ok(at >= 0, `no block matches ${header}`);
  const open = text.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error(`the block at ${header} does not close`);
}

/** A block's directives, one per statement, whitespace collapsed. */
const directives = (body) => body.split(';').map((d) => d.trim().replace(/\s+/g, ' ')).filter(Boolean);

test('every deployment\'s gateway/nginx.conf loads on an nginx older than 1.27.3: no upstream, no resolve', () => {
  const text = uncommented(main);
  assert.doesNotMatch(text, /^\s*upstream\s+\S+\s*\{/m, 'an upstream block');
  assert.doesNotMatch(text, /\sresolve\s*;/, 'a server resolved again at run time');
  assert.doesNotMatch(text, /^\s*zone\s/m, 'a shared memory zone');
  assert.doesNotMatch(text, /orbit-apiservers/);
  // And these find what they look for: the routes for several apiservers have all three.
  const routesHttp = uncommented(upstreams);
  assert.match(routesHttp, /^\s*upstream\s+\S+\s*\{/m);
  assert.match(routesHttp, /\sresolve\s*;/);
  assert.match(routesHttp, /^\s*zone\s/m);
});

test('gateway/nginx.conf includes the routes for several apiservers by globs, which match nothing where nothing is mounted', () => {
  const includes = uncommented(main).match(/^\s*include\s+[^;]+;/gm).map((line) => line.trim());
  assert.deepEqual(includes, [
    `include ${MOUNT}/http/*.conf;`,
    // The internal TLS listener (the case below): a second server for it, then the listener itself inside the server.
    `include ${INTERNAL}/http/*.conf;`,
    `include ${INTERNAL}/server/*.conf;`,
    `include ${MOUNT}/server/*.conf;`,
    // The run events' stream: a release handing over (the case below).
    `include ${HANDOVER}/apiserver*.conf;`,
    // Inside the /api/events location: the first apiserver with the others behind it, then a release handing over.
    `include ${MOUNT}/first/*.conf;`,
    `include ${HANDOVER}/apiserver*.conf;`,
    // The managed runner browser's viewer: a release handing over, and no upstream, so no max_fails (nginx.conf).
    `include ${HANDOVER}/apiserver*.conf;`,
    // The sandbox exec, as in /api/events.
    `include ${MOUNT}/first/*.conf;`,
    `include ${HANDOVER}/apiserver*.conf;`,
    // Inside the /api/ location, as in /api/events.
    `include ${MOUNT}/first/*.conf;`,
    `include ${HANDOVER}/apiserver*.conf;`,
    // The web app.
    `include ${HANDOVER}/web*.conf;`,
  ]);
  // The http one before the server block, the server one inside it.
  const server = block(main, /^server\s*\{/m);
  assert.ok(server.includes(`include ${MOUNT}/server/*.conf;`));
  assert.ok(!server.includes(`include ${MOUNT}/http/*.conf;`));
});

// The internal TLS listener (gateway/internal-listener/README.md): port 443 with TLS for the public name on a private
// address, for managed runners that share a private network with the deployment. It is the deployment's own choice,
// made in its own Compose file: the default docker-compose.yml publishes 2086:80 alone (compose-topology.test.mjs), and
// a gateway told to listen with a certificate it does not have would not start.
test('gateway/nginx.conf includes the internal TLS listener by globs, which match nothing where nothing is mounted', () => {
  const server = block(main, /^server\s*\{/m);
  const d = directives(uncommented(server));
  // Inside the one server, so every route is the same on both listeners; beside `listen 80`, ahead of every location.
  const at = d.indexOf(`include ${INTERNAL}/server/*.conf`);
  assert.equal(at, d.indexOf('server_name _') + 1);
  assert.equal(d.indexOf('listen 80') + 1, d.indexOf('server_name _'));
  assert.ok(!d.slice(0, at).some((directive) => directive.includes('location ')), 'a location before the listener');
  // The second server's glob is outside it.
  assert.ok(!server.includes(`include ${INTERNAL}/http/*.conf;`));
  assert.equal(uncommented(main).match(/^\s*listen\s[^;]+;/gm).length, 2, 'the server and the stub_status port, and no other listener');

  // The listener: one port, TLS, the certificate where the deployment mounts it. No HTTP/2: the sandbox exec and the
  // viewer are HTTP/1.1 upgrades, and a Go client would negotiate HTTP/2 here alone.
  assert.deepEqual(directives(uncommented(read('gateway/internal-listener/server/listen.conf'))), [
    'listen 443 ssl default_server',
    'ssl_certificate /etc/nginx/internal-tls/fullchain.pem',
    'ssl_certificate_key /etc/nginx/internal-tls/privkey.pem',
    'ssl_protocols TLSv1.2 TLSv1.3',
  ]);

  // Nothing mounts either directory by default, and no default port is 443.
  const compose = read('docker-compose.yml');
  assert.doesNotMatch(compose, /internal-listener|internal-tls/);
  assert.doesNotMatch(compose, /^\s*- "[^"]*:443"$/m);

  // certbot's hook puts the certificate where the listener reads it, checks before it reloads, and writes the metric
  // the expiry alert reads into the one textfile directory node-exporter serves (docker-compose.yml).
  const hook = read('gateway/internal-listener/renew-hook.sh');
  assert.match(hook, /^tls_dir="\$deploy_dir\/data\/gateway-internal-tls"$/m);
  assert.match(hook, /^metrics_dir="\$deploy_dir\/data\/pg-archive\/metrics"$/m);
  assert.ok(compose.includes('      - ./data/pg-archive/metrics:/textfile:ro'));
  assert.ok(hook.indexOf('docker exec orbit-gateway nginx -t\n') < hook.indexOf('docker exec orbit-gateway nginx -s reload\n'));
  assert.ok(hook.indexOf('nginx -s reload\n') < hook.indexOf('echo "orbit_gateway_internal_tls_not_after_seconds $not_after"'));

  // The firewall refuses by what the client asked for, the listener's port on the address it was given, and the unit
  // that runs it at boot waits for Docker, whose DOCKER-USER chain carries the jump.
  const firewall = read('gateway/internal-listener/firewall.sh');
  assert.ok(firewall.includes('set -- -i "$interface" -p tcp -m conntrack --ctorigdst "$address" --ctorigdstport "$PORT" --ctdir ORIGINAL -j "$CHAIN"'));
  assert.match(firewall, /^PORT=443$/m);
  assert.ok(firewall.includes('echo "-A $CHAIN -p tcp -j REJECT --reject-with tcp-reset"'));
  const unit = read('gateway/internal-listener/orbit-gateway-internal-firewall.service');
  assert.match(unit, /^After=docker\.service\nRequires=docker\.service$/m);
  assert.match(unit, /^ExecStart=\/usr\/local\/sbin\/orbit-gateway-internal-firewall \S+ \S+ \S+( \S+)*$/m);
});

// The runner link on the internal listener (gateway/internal-listener/README.md, "The runner link"): a second server on
// 443 for the link's own host name, which passes every connection to the link gateway and nothing else. An example, as
// it names a deployment's host: the http-level glob loads `*.conf`, which its name is not.
test('the runner link\'s server on the internal listener proxies only to the link gateway, upgrades, and is not loaded by default', () => {
  const example = read('gateway/internal-listener/http/link.conf.example');
  assert.ok(!'link.conf.example'.endsWith('.conf'), 'the glob does not load the example');
  const server = block(example, /^server\s*\{/m);
  const d = directives(uncommented(server));
  assert.ok(d.includes('listen 443 ssl'), 'the same port as the web server');
  assert.ok(!d.some((directive) => directive.includes('default_server') || directive.includes('http2')));
  assert.ok(d.includes('server_name __LINK_HOST__'));
  assert.ok(d.includes('ssl_certificate /etc/nginx/internal-tls/fullchain.pem'), "the listener's certificate");
  const locations = uncommented(server).match(/^\s*location [^{]+\{/gm);
  assert.deepEqual(locations.map((l) => l.trim()), ['location / {']);
  const location = directives(uncommented(block(server, /^\s*location \/ \{/m)));
  assert.deepEqual(location.filter((directive) => directive.startsWith('proxy_pass ') || directive.startsWith('set ')), [
    'set $link_gateway link-gateway:8443',
    'proxy_pass https://$link_gateway',
  ]);
  for (const directive of [
    'proxy_ssl_server_name on',
    'proxy_ssl_name __LINK_HOST__',
    'proxy_http_version 1.1',
    'proxy_set_header Upgrade $http_upgrade',
    'proxy_set_header Connection $orbit_link_connection',
    'proxy_read_timeout 120s',
  ]) assert.ok(location.includes(directive), directive);
  // The web server on the listener is the port's default, so only the link's own name reaches this server.
  assert.ok(directives(uncommented(read('gateway/internal-listener/server/listen.conf'))).includes('listen 443 ssl default_server'));
});

test('a release hands each route to the apiserver or web over by the variable it proxies to, set after its own line', () => {
  // Every location that proxies to the apiserver, and the one that proxies to web.
  const routes = [
    [/^\s*location ~ \^\/api\/runs\/\[\^\/\]\+\/events\$ \{/m, 'apiserver', 'apiserver:3000'],
    [/^\s*location = \/api\/events \{/m, 'apiserver', 'apiserver:3000'],
    [/^\s*location ~ \^\/api\/runners\/\[\^\/\]\+\/browser\/vnc\$ \{/m, 'apiserver', 'apiserver:3000'],
    [/^\s*location \/api\/ \{/m, 'apiserver', 'apiserver:3000'],
    [/^\s*location \/ \{/m, 'web', 'orbit-web:80'],
  ];
  for (const [header, variable, own] of routes) {
    const d = directives(block(main, header));
    const at = (x) => d.indexOf(x);
    const include = `include ${HANDOVER}/${variable}*.conf`;
    assert.ok(at(`set $${variable} ${own}`) >= 0, `${header}: names its own upstream`);
    assert.ok(at(`set $${variable} ${own}`) < at(include), `${header}: the handover comes after it`);
    // After the routes for several apiservers too, so that a deployment with several is handed over the same way.
    if (at(`include ${MOUNT}/first/*.conf`) >= 0) assert.ok(at(`include ${MOUNT}/first/*.conf`) < at(include), `${header}`);
    assert.ok(at(include) < at(`proxy_pass http://$${variable}$request_uri`), `${header}: and before the pass, of that variable`);
  }
  // The deploy stage writes exactly that, `set $<service> <container>:<port>;`, the apiserver's on 3000 and web's on 80.
  const stage = read('deploy/two-stage/deploy-stage.sh');
  assert.match(stage, /^HANDOVER=\/etc\/nginx\/handover$/m);
  assert.ok(stage.includes(`printf 'set $%s %s;\\n' "$service" "$to"`), 'the line the deploy writes');
  assert.match(stage, /apiserver\) port=3000; aliases=\(--use-aliases\) ;;/);
  assert.match(stage, /web\) port=80 ;;/);
});

test('the upstreams reach every apiserver by the alias docker-compose.yml gives the apiserver, re-resolved', () => {
  const compose = read('docker-compose.yml');
  const apiserver = compose.slice(compose.indexOf('\n  apiserver:\n'), compose.indexOf('\n  wiki-worker:\n'));
  assert.match(apiserver, /\n {4}networks:\n {6}default:\n(?: *#.*\n)* {8}aliases: \[orbit-apiservers\]\n/);
  for (const name of ['orbit_session_streams', 'orbit_link_tokens']) {
    const d = directives(block(upstreams, new RegExp(`^upstream ${name}\\s*\\{`, 'm')));
    assert.ok(d.includes(`zone ${name} 64k`), `${name} keeps its peers in a zone`);
    assert.ok(d.includes('server orbit-apiservers:3000 resolve'), `${name} lists the alias`);
    assert.ok(d.includes('resolver 127.0.0.11 valid=10s ipv6=off'), `${name} resolves it again every 10 s`);
    assert.equal(d.filter((x) => x.startsWith('server ')).length, 1, `${name} names one server, the alias`);
  }
  const streams = directives(block(upstreams, /^upstream orbit_session_streams\s*\{/m));
  assert.ok(streams.includes('hash $orbit_stream_session'), 'the session streams go by session');
  assert.ok(!streams.some((x) => /^hash .* consistent$/.test(x)), 'plain hash: the consistent hash takes an alias\'s addresses in turn');
  assert.ok(directives(block(upstreams, /^upstream orbit_link_tokens\s*\{/m)).includes('least_conn'));
});

test('the first apiserver\'s requests go to the others only while it cannot be reached: a backup behind it, given up on within 2 s', () => {
  const d = directives(block(upstreams, /^upstream orbit_first_apiserver\s*\{/m));
  assert.deepEqual(d.filter((x) => x.startsWith('server ')), ['server apiserver:3000 resolve', 'server orbit-apiservers:3000 resolve backup']);
  assert.ok(d.includes('zone orbit_first_apiserver 64k'));
  assert.ok(d.includes('resolver 127.0.0.11 valid=10s ipv6=off'));
  assert.ok(!d.some((x) => /^(hash|ip_hash|random|least_conn)\b/.test(x)), 'round robin: backup is its alone');
  const fallback = directives(uncommented(read('gateway/several-apiservers/first/fallback.conf')));
  assert.deepEqual(fallback, ['set $apiserver orbit_first_apiserver', 'proxy_connect_timeout 2s']);
  for (const header of [/^\s*location \/api\/ \{/m, /^\s*location = \/api\/events \{/m]) {
    const loc = directives(block(main, header));
    const at = (x) => loc.indexOf(x);
    // The first apiserver by name, then the include that replaces it where the directory is mounted, then the pass.
    assert.ok(at('set $apiserver apiserver:3000') >= 0, `${header}: names the first apiserver`);
    assert.ok(at('set $apiserver apiserver:3000') < at(`include ${MOUNT}/first/*.conf`), `${header}: the include comes after it`);
    assert.ok(at(`include ${MOUNT}/first/*.conf`) < at('proxy_pass http://$apiserver$request_uri'), `${header}: and before the pass`);
  }
});

test('the session stream route takes /api/sessions/:id/events alone, and hashes by the id', () => {
  const header = uncommented(routes).match(/^location ~ (\S+) \{/m);
  assert.ok(header, 'routes.conf has a regex location');
  // nginx's PCRE and JavaScript read this pattern alike: anchors, a class and a named group.
  const pattern = new RegExp(header[1]);
  const id = (uri) => pattern.exec(uri)?.groups?.orbit_stream_session ?? null;
  assert.equal(id('/api/sessions/343dlzsYWKo5z8l2M8tsB/events'), '343dlzsYWKo5z8l2M8tsB');
  assert.equal(id('/api/sessions/0b6f2c8e-5d1e-4b7a-9a43-2f1d5e7c9a10/events'), '0b6f2c8e-5d1e-4b7a-9a43-2f1d5e7c9a10');
  for (const other of ['/api/sessions/s1/events/page', '/api/sessions/s1/events/search', '/api/sessions/s1/events/12/full',
    '/api/sessions/s1', '/api/sessions//events', '/api/events', '/api/runs/s1/events', '/api/x/sessions/s1/events']) {
    assert.equal(id(other), null, `${other} stays on the first apiserver`);
  }
});

// The viewer streams' locations (task 34yQEOwNFB5lKxKxGQmAY): a guest's and a public link visitor's, over the session
// streams' upstream and keyed by the same variable.
const GUEST_STREAM = /^location ~ \^\/api\/guest-sessions\/\S+ \{/m;
const SHARED_STREAM = /^location ~ \^\/api\/shared\/\S+ \{/m;

test('the viewer stream routes take the guest and public link streams alone: a guest\'s by its session, a link\'s by its token', () => {
  const key = (header) => {
    const pattern = new RegExp(uncommented(routes).match(header)[0].replace(/^location ~ (\S+) \{$/, '$1'));
    return (uri) => pattern.exec(uri)?.groups?.orbit_stream_session ?? null;
  };
  const guest = key(GUEST_STREAM);
  assert.equal(guest('/api/guest-sessions/343dlzsYWKo5z8l2M8tsB/stream'), '343dlzsYWKo5z8l2M8tsB');
  // The query, where a guest's access_token rides, is not part of the URI a location matches.
  for (const other of ['/api/guest-sessions/s1', '/api/guest-sessions/s1/events', '/api/guest-sessions/s1/stream/x',
    '/api/guest-sessions//stream', '/api/x/guest-sessions/s1/stream', '/api/sessions/s1/stream']) {
    assert.equal(guest(other), null, `${other} stays on the first apiserver`);
  }
  const shared = key(SHARED_STREAM);
  assert.equal(shared('/api/shared/tok_AbC-123/stream'), 'tok_AbC-123');
  assert.equal(shared('/api/shared/tok_AbC-123/sessions/343dlzsYWKo5z8l2M8tsB/stream'), 'tok_AbC-123');
  for (const other of ['/api/shared/t1', '/api/shared/t1/events', '/api/shared/t1/sessions/s1', '/api/shared/t1/sessions/s1/events',
    '/api/shared/t1/sessions//stream', '/api/shared/t1/sessions/s1/x/stream', '/api/shared//stream', '/api/x/shared/t1/stream']) {
    assert.equal(shared(other), null, `${other} stays on the first apiserver`);
  }
});

test('both routes proxy exactly as the /api/ location does, to their upstream, and give up on a gone apiserver within 2 s', () => {
  // The /api/ location's settings, less what picks the upstream and the upload limit, which no stream or token needs.
  const api = directives(block(main, /^\s*location \/api\/ \{/m))
    .filter((d) => !/^(set |proxy_pass |client_max_body_size |include )/.test(d)).sort();
  const cases = [
    [/^location ~ \S+ \{/m, 'proxy_pass http://orbit_session_streams$request_uri'],
    [/^location = \/api\/runner\/link-token \{/m, 'proxy_pass http://orbit_link_tokens$request_uri'],
    [GUEST_STREAM, 'proxy_pass http://orbit_session_streams$request_uri'],
    [SHARED_STREAM, 'proxy_pass http://orbit_session_streams$request_uri'],
  ];
  for (const [header, pass] of cases) {
    const d = directives(block(routes, header));
    assert.ok(d.includes(pass), `${pass}`);
    assert.ok(d.includes('proxy_connect_timeout 2s'));
    assert.deepEqual(d.filter((x) => !/^(proxy_pass|error_page) /.test(x) && x !== 'proxy_connect_timeout 2s').sort(), api);
  }
  // Nothing else is routed there: the four locations, the streams' fallback, which only nginx sends to, and the
  // sandbox exec, a WebSocket over every apiserver.
  assert.deepEqual(uncommented(routes).match(/^location \S+ \S+/gm), ['location ~ ^/api/sessions/(?<orbit_stream_session>[^/]+)/events$',
    'location ~ ^/api/guest-sessions/(?<orbit_stream_session>[^/]+)/stream$',
    'location ~ ^/api/shared/(?<orbit_stream_session>[^/]+)(?:/sessions/[^/]+)?/stream$',
    'location @orbit_stream_any_apiserver {', 'location = /api/runner/link-token', 'location ~ ^/api/sandboxes/[^/]+/exec/?$']);
});

test('a stream the gateway could not open is opened once more on any apiserver, a GET only (task 34wTlHHwbkvPyPDtw1Z88)', () => {
  // Measured: after two apiservers were stopped one after the other, the stream upstream counted both as failed for a
  // minute and answered 502 "no live upstreams" while one was up. Only the gateway's own 502 and 504 go there:
  // proxy_intercept_errors is off, so an apiserver's own answer passes through.
  const stream = directives(block(routes, /^location ~ \S+ \{/m));
  assert.ok(stream.includes('error_page 502 504 = @orbit_stream_any_apiserver'));
  // The viewer streams fall back alike, and are proxied exactly as the session's stream is.
  for (const header of [GUEST_STREAM, SHARED_STREAM]) assert.deepEqual(directives(block(routes, header)).sort(), [...stream].sort());
  assert.ok(!uncommented(routes).includes('proxy_intercept_errors'));
  const body = block(routes, /^location @orbit_stream_any_apiserver \{/m);
  // Nothing but a GET is sent again: anything else answers the 502 it had.
  assert.match(body, /^\s*if \(\$request_method != GET\) \{\s*return 502;\s*\}/);
  const d = directives(body.replace(/^\s*if [^{]*\{[^}]*\}/, ''));
  // Every apiserver the alias resolves to now, through the server's resolver: no upstream, so no failure it remembers.
  assert.deepEqual(d.slice(0, 2), ['set $orbit_any_apiserver orbit-apiservers:3000', 'proxy_pass http://$orbit_any_apiserver$request_uri']);
  // And proxied as the stream location is.
  assert.deepEqual(d.slice(2).sort(), stream.filter((x) => !/^(proxy_pass|error_page) /.test(x)).sort());
});

test('the directory is mounted where gateway/nginx.conf includes it: the staging stack and the deployment\'s override alike', () => {
  const line = `./gateway/several-apiservers:${MOUNT}:ro`;
  assert.ok(read('docs/self-hosting.md').includes(`- ${line}`), 'docs/self-hosting.md shows the mount');
  assert.ok(read('scripts/runner-link/staging.spread.compose.yml').includes(`\${STAGING_REPO}/gateway/several-apiservers:${MOUNT}:ro`));
});

// The managed runner browser's viewer (src/apiserver/src/managed-runners/browser-viewer.ts): the owner's web login rides
// in the query as ?access_token=, since a browser's WebSocket cannot set a header. Its location writes the server's
// access log, whose line is $logged_request: the map drops the query of any request that carries access_token=.
test('the viewer\'s access_token never reaches the gateway\'s access log', () => {
  const code = uncommented(main);
  // The server logs with the orbit format, and that format writes $logged_request, never the raw request or its query.
  assert.match(block(main, /^server\s*\{/m), /^\s*access_log \/var\/log\/nginx\/access\.log orbit;/m);
  const format = code.slice(code.indexOf('log_format orbit'), code.indexOf(';', code.indexOf('log_format orbit')));
  assert.ok(format.includes('"$logged_request"'), format);
  for (const raw of ['$request ', '$request"', '$request_uri', '$args', '$query_string', '$arg_access_token']) {
    assert.ok(!format.includes(raw), `the log format writes ${raw}`);
  }
  // The viewer's location keeps the server's log: no access_log of its own, which would replace it.
  const viewer = directives(block(main, /^\s*location ~ \^\/api\/runners\/\[\^\/\]\+\/browser\/vnc\$ \{/m));
  assert.deepEqual(viewer.filter((d) => d.startsWith('access_log')), []);
  // The map, applied to the viewer's request line as nginx's PCRE does: the query is gone, method and path stay.
  const map = block(main, /^map \$request \$logged_request\s*\{/m);
  const entry = /"~(.+?)"\s+"([^"]+)"/.exec(map);
  assert.ok(entry, map);
  const pattern = new RegExp(entry[1].replace(/\(\?<(\w+)>/g, '(?<$1>'));
  const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvd25lciJ9.c2lnbmF0dXJl';
  const line = `GET /api/runners/34z8OKBXxDRYsIZwzJ35E/browser/vnc?access_token=${token} HTTP/1.1`;
  const m = pattern.exec(line);
  assert.ok(m, `the map does not match ${line}`);
  const logged = entry[2].replace('$method', m.groups.method).replace('$path', m.groups.path).replace('$server_protocol', 'HTTP/1.1');
  assert.equal(logged, 'GET /api/runners/34z8OKBXxDRYsIZwzJ35E/browser/vnc HTTP/1.1');
  assert.ok(!logged.includes(token));
});

// Exercise each image's actual config, replacing only deployment addresses and file paths.
// Unix sockets keep the probes local and let concurrent runs use independent upstreams.
const nginx = process.env.NGINX_BIN || 'nginx';
const noNginx = !process.env.NGINX_BIN && spawnSync(nginx, ['-v']).error?.code === 'ENOENT';

for (const image of ['gateway', 'web']) {
  test(`${image} nginx protects WeChat requests, referrers and failure responses`, {
    skip: noNginx && 'install nginx or set NGINX_BIN for the isolated routing and log check',
  }, async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wx-log-'));
    let pid;
    t.after(() => {
      if (pid) process.kill(pid, 'SIGTERM');
      rmSync(dir, { recursive: true, force: true });
    });
    const socket = (name) => `unix:${dir}/${name}.sock`;
    const fixture = (image === 'gateway' ? main : read('src/web/nginx.conf'))
      .replaceAll('listen 80;', `listen ${socket('entry')};`).replace('listen  [::]:80;', '')
      .replace('listen 8081;', `listen ${socket('metrics')};`)
      .replaceAll('/etc/nginx/', `${dir}/includes/`)
      .replaceAll('/var/log/nginx/access.log', `${dir}/access.log`)
      .replaceAll('/usr/share/nginx/html', dir)
      .replace(/set \$apiserver apiserver:3000;/g, `set $apiserver ${socket('api')}:;`)
      .replace('set $web orbit-web:80;', `set $web ${socket('spa')}:;`)
      .replace('server apiserver:3000 ', `server ${socket('api')} `)
      .replaceAll('http://apiserver:3000', `http://${socket('api')}:`);
    // The stub identifies the selected handler and echoes only to the test client.
    const stub = (name, status) => `server {
      listen ${socket(name)};
      access_log off;
      add_header X-Handler ${name} always;
      add_header X-Received-URI $request_uri always;
      add_header Referrer-Policy origin always;
      if ($http_x_test_failure) { return 403; }
      return ${status};
    }`;
    writeFileSync(path.join(dir, 'index.html'), 'test shell');
    writeFileSync(path.join(dir, 'nginx.conf'), `
      master_process off; pid ${dir}/pid; error_log ${dir}/error.log;
      events {} http {
        lingering_close off; large_client_header_buffers 4 8k;
        client_body_temp_path body; proxy_temp_path proxy; fastcgi_temp_path fastcgi;
        uwsgi_temp_path uwsgi; scgi_temp_path scgi;
        ${fixture}
        ${stub('api', '302 /login')} ${stub('spa', '200')}
      }`);
    const args = ['-p', dir, '-c', 'nginx.conf'];
    execFileSync(nginx, [...args, '-t'], { stdio: 'pipe' });
    execFileSync(nginx, args, { stdio: 'ignore' });
    pid = Number(readFileSync(path.join(dir, 'pid'), 'utf8'));

    const request = (url, referer, headers = {}) => new Promise((resolve, reject) => {
      get({ socketPath: path.join(dir, 'entry.sock'), path: url, agent: false,
        headers: { Referer: referer, ...headers } }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }).on('error', reject);
    });
    const urls = [
      '/api/auth/wechat/callback?code=WX_MARK_CODE&state=WX_MARK_STATE',
      '/api/auth/wechat/authorize?handoff=WX_MARK_HANDOFF',
      '/login?wechat_ticket=WX_MARK_LOGIN',
      '/settings/profile?wechat_ticket=WX_MARK_PROFILE',
    ];
    const expected = [];
    for (const [i, url] of urls.entries()) {
      const referer = 'https://orbit.invalid' + urls[(i + 1) % urls.length];
      const api = url.startsWith('/api/');
      for (const failure of [false, true]) {
        // A missing SPA shell exercises an internal redirect failure. Both stub handlers can refuse a request.
        if (failure && !api && image === 'web') unlinkSync(path.join(dir, 'index.html'));
        const res = await request(url, referer, failure ? { 'X-Test-Failure': '1' } : {});
        if (api || image === 'gateway') {
          assert.equal(res.headers['x-handler'], api ? 'api' : 'spa');
          assert.equal(res.headers['x-received-uri'], url);
          assert.equal(res.status, failure ? 403 : api ? 302 : 200);
        } else if (failure) {
          assert.equal(res.status, 500);
          writeFileSync(path.join(dir, 'index.html'), 'test shell');
        } else {
          assert.equal(res.status, 200);
          assert.equal(res.body, 'test shell');
        }
        assert.equal(res.headers['referrer-policy'], 'no-referrer');
        expected.push({ path: url.split('?')[0], status: res.status, referer: referer.split('?')[0] });
      }
    }
    // An unrelated request can carry a sensitive referrer. Keep its own diagnostic query.
    const control = await request('/api/control?cursor=visible', 'https://orbit.invalid' + urls[2]);
    assert.equal(control.headers['referrer-policy'], 'origin');
    expected.push({ path: '/api/control?cursor=visible', status: 302, referer: 'https://orbit.invalid/login' });
    for (const url of ['/api/events?access_token=WX_MARK_SSE', '/api/sandboxes/one/exec?cmd=WX_MARK_EXEC']) {
      const res = await request(url, 'https://orbit.invalid' + urls[3]);
      expected.push({ path: url.split('?')[0], status: res.status, referer: 'https://orbit.invalid/settings/profile' });
    }

    // A native upstream failure leaks request context to error_log independently of log_format.
    // Verify that boundary inside the disposable fixture and keep failure status in access.log.
    unlinkSync(path.join(dir, 'api.sock'));
    const failure = await request(urls[0], 'https://orbit.invalid' + urls[1]);
    assert.equal(failure.status, 502);
    assert.equal(failure.headers['referrer-policy'], 'no-referrer');
    expected.push({ path: '/api/auth/wechat/callback', status: 502, referer: 'https://orbit.invalid/api/auth/wechat/authorize' });

    // nginx can answer before location selection (and before any proxy or SPA rewrites).
    const rejected = await request(urls[2], 'https://orbit.invalid' + urls[3], { 'X-Large': 'x'.repeat(24000) });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers['referrer-policy'], 'no-referrer');
    expected.push({ path: '/login', status: 400, referer: 'https://orbit.invalid/settings/profile' });
    const tooLong = await request(urls[2] + 'x'.repeat(24000), 'https://orbit.invalid');
    assert.equal(tooLong.status, 414);
    assert.equal(tooLong.headers['referrer-policy'], 'no-referrer');

    process.kill(pid, 'SIGQUIT');
    for (let i = 0; i < 200 && existsSync(path.join(dir, 'pid')); i++) await delay(10);
    assert.ok(!existsSync(path.join(dir, 'pid')), 'nginx finished writing the logs');
    pid = undefined;
    const access = readFileSync(path.join(dir, 'access.log'), 'utf8');
    assert.ok(!access.includes('WX_MARK_'), 'synthetic authorization data in access log');
    const lines = access.trimEnd().split('\n');
    assert.equal(lines.length, expected.length + 1);
    assert.match(lines.at(-1), /" 414 /);
    expected.forEach(({ path, status, referer }, i) => {
      assert.ok(lines[i].includes(`"GET ${path} HTTP/1.1" ${status} `), lines[i]);
      assert.ok(lines[i].includes(`"${referer}"`), lines[i]);
      if (image === 'gateway') assert.match(lines[i], / [\d.]+ [\d.:-]+ [0-9a-f]{32}$/);
    });
    const nativeError = readFileSync(path.join(dir, 'error.log'), 'utf8');
    t.diagnostic(`Native error_log contains the synthetic callback marker: ${nativeError.includes('WX_MARK_CODE')}`);
  });
}
