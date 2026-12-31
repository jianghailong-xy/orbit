#!/usr/bin/env python3
"""Who may keep a copy of an answer on a preview host (gateway/preview-listener/README.md, "Caching").

Loads the preview listener's template into real nginx (Docker, loopback ports) with a stand-in apiserver and edge, and
reads the caching headers of every kind of answer: an owner-only app's, a public app's, and the gateway's own refusals.

  scripts/runner-link/gateway-cache-check.py [--image nginx:alpine] [--template FILE]
"""
import argparse
import http.client
import os
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import uuid

TEMPLATE = Path(__file__).resolve().parents[2] / 'gateway/preview-listener/http/preview.conf.example'
SHARED = ('CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control', 'Surrogate-Control')
LATER = 'Fri, 01 Jan 2100 00:00:00 GMT'
MODIFIED = {'Last-Modified': 'Thu, 01 Jan 2026 00:00:00 GMT'}

# What the app sends, and the Cache-Control an owner-only answer then has.
OWNER = [
    ('no caching header', MODIFIED, 'private, no-cache'),
    ('no-cache', {'Cache-Control': 'no-cache'}, 'private, no-cache'),
    ('public, max-age', {'Cache-Control': 'public, max-age=3600'}, 'private, max-age=3600'),
    ('no-store', {'Cache-Control': 'no-store'}, 'no-store'),
    ('no-store among others', {'Cache-Control': 'public, max-age=60, no-store'}, 'no-store'),
    ('public alone', {'Cache-Control': 'public'}, 'private, no-cache'),
    ('s-maxage alone', {'Cache-Control': 's-maxage=600'}, 'private, no-cache'),
    ('s-maxage and max-age', {'Cache-Control': 'S-MaxAge=600, Max-Age=5'}, 'private, max-age=5'),
    ('max-age=0', {'Cache-Control': 'public, max-age=0, must-revalidate'}, 'private, max-age=0, must-revalidate'),
    ('a hashed file', {'Cache-Control': 'public, max-age=31536000, immutable'}, 'private, max-age=31536000, immutable'),
    ('stale-while-revalidate', {'Cache-Control': 'max-age=1, stale-while-revalidate=59'},
     'private, max-age=1, stale-while-revalidate=59'),
    ('an event stream', {'Cache-Control': 'no-cache, no-transform'}, 'private, no-cache, no-transform'),
    ('already private', {'Cache-Control': 'private, max-age=60'}, 'private, max-age=60'),
    ('Expires alone', {'Expires': LATER}, 'private'),
    ('CDN headers beside private', {'Cache-Control': 'private', **{h: 'public, max-age=600' for h in SHARED}},
     'private, no-cache'),
]
# The gateway's own answers: what the apiserver's authorization says, and the status a visitor gets.
OWN = [('unauthorized', 401), ('not-found', 404), ('rate-limited', 429), ('not-ready', 503), ('challenge', 302),
       ('stopped', 503), ('stopped-json', 503), ('broken', 500)]


class Backend(BaseHTTPRequestHandler):
    """The apiserver and the edge. The host's first label says what it answers."""
    protocol_version = 'HTTP/1.1'
    apps = {}

    def log_message(self, *_):
        pass

    def answer(self, status, headers=()):
        self.send_response(status)
        for name, value in dict(headers).items():
            self.send_header(name, value)
        if status != 304:
            self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        mode = self.headers['Host'].split('.')[0]
        if self.path.startswith('/api/preview/authorize'):
            if mode in ('owner', 'public', 'flood'):
                # `flood` is owner-only too, on a host of its own. An apiserver from before the header is `owner`.
                public = {'X-Orbit-Preview-Public': '1'} if mode == 'public' else {}
                return self.answer(200, {'X-Orbit-Preview-Target': 'signed', **public})
            if mode == 'broken':
                return self.answer(500)
            status = 401 if mode in ('unauthorized', 'challenge') else 403
            return self.answer(status, {'X-Orbit-Preview-Action': mode, 'Retry-After': '5',
                                        'X-Orbit-Preview-Location': 'https://orbit.test/preview/open'})
        if self.path.startswith('/.orbit/stopped'):
            return self.answer(503)
        if self.path.startswith('/.orbit/'):
            return self.answer(404)
        status, headers = self.apps[self.path]
        return self.answer(status, headers)


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--image', default='nginx:alpine')
    parser.add_argument('--template', type=Path, default=TEMPLATE)
    args = parser.parse_args()

    for i, (_, headers, _) in enumerate(OWNER):
        Backend.apps[f'/{i}.js'] = (200, headers)
    for status in (304, 404, 500):
        Backend.apps[f'/status-{status}.js'] = (status, MODIFIED)
    ThreadingHTTPServer.request_queue_size = 512
    backend = ThreadingHTTPServer(('127.0.0.1', 0), Backend)
    threading.Thread(target=backend.serve_forever, daemon=True).start()
    api, port, inner = f'127.0.0.1:{backend.server_port}', free_port(), free_port()

    conf = (args.template.read_text().replace('__PREVIEW_DOMAIN__', 'preview.test')
            .replace('__PREVIEW_EDGE_UPSTREAM__', api).replace('apiserver:3000', api)
            .replace('listen 80;', f'listen 127.0.0.1:{port};').replace('127.0.0.1:18081', f'127.0.0.1:{inner}'))
    name, failures = f'orbit-cache-check-{uuid.uuid4().hex[:8]}', []

    def get(host, path):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        try:
            conn.request('GET', path, headers={'Host': f'{host}.preview.test'})
            response = conn.getresponse()
            response.read()
            return response
        finally:
            conn.close()

    def expect(what, response, status, cache, shared=None):
        got = response.headers.get_all('Cache-Control') or []
        kept = {h: response.headers[h] for h in SHARED if response.headers[h]}
        good = response.status == status and got == ([cache] if cache else []) and kept == (shared or {})
        print(f"{'ok  ' if good else 'FAIL'} {what}: {response.status}, Cache-Control {got}{f', {kept}' if kept else ''}"
              + ('' if good else f' (wanted {status}, {cache}, {shared or {}})'))
        if not good:
            failures.append(what)

    with tempfile.TemporaryDirectory() as tmp:
        config = Path(tmp) / 'nginx.conf'
        config.write_text("events { worker_connections 4096; }\nhttp {\nlog_format orbit '$status';\n" + conf + '\n}\n')
        os.chmod(tmp, 0o755)
        subprocess.run(['docker', 'run', '-d', '--rm', '--name', name, '--network', 'host', '-v',
                        f'{config}:/etc/nginx/nginx.conf:ro', args.image], check=True, stdout=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    get('owner', '/0.js')
                    break
                except OSError:
                    time.sleep(.1)
            else:
                raise SystemExit('nginx did not start: ' + subprocess.run(
                    ['docker', 'logs', name], capture_output=True, text=True).stderr)

            for i, (what, sent, cache) in enumerate(OWNER):
                expect(f'owner-only, app sends {what}', get('owner', f'/{i}.js'), 200, cache)
            for status in (304, 404, 500):
                expect(f"owner-only, the app's own {status}", get('owner', f'/status-{status}.js'), status, 'private, no-cache')
            for i, (what, sent, _) in enumerate(OWNER):
                expect(f'public, app sends {what}', get('public', f'/{i}.js'), 200, sent.get('Cache-Control'),
                       {h: sent[h] for h in SHARED if h in sent})
            for action, status in OWN:
                expect(f"the gateway's {status} ({action})", get(action, '/app.js'), status, 'no-store')
            expect("Orbit's own path", get('owner', '/.orbit/missing.js'), 404, 'no-store')

            # The limits' own 429s: first past the inner listener's budget, then past the one before authorization.
            with ThreadPoolExecutor(64) as pool:
                for what, host, count in (('after authorization', 'flood', 120), ('before authorization', 'not-found', 600)):
                    refused = [r for r in pool.map(lambda _: get(host, '/0.js'), range(count)) if r.status == 429]
                    if refused:
                        bad = [r for r in refused if r.headers.get_all('Cache-Control') != ['no-store']]
                        expect(f"the gateway's 429 {what}, {len(refused)} of {count}", (bad or refused)[0], 429, 'no-store')
                    else:
                        print(f'FAIL no 429 {what}')
                        failures.append(what)
        finally:
            subprocess.run(['docker', 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f'{args.image}: ' + (f'FAIL, {len(failures)} answers are wrong' if failures else 'PASS'))
    raise SystemExit(bool(failures))


if __name__ == '__main__':
    main()
