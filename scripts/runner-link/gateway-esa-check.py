"""Exercise the ESA and preview templates on loopback with real nginx and stand-in API and edge."""
import http.client
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SOURCE = Path(__file__).resolve().parents[2] / 'gateway/preview-listener'
ORIGIN = 'cn-origin.orbitd.app'
HOST = 'p-3000-abc.orbitd.cn'
HEADERS = {'X-Orbit-ESA-Key': 'a' * 64, 'X-Orbit-Original-Host': HOST, 'X-Orbit-Client-IP': '203.0.113.8'}
seen = []


class Backend(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def do_GET(self):
        seen.append((self.path, self.headers))
        if self.path.startswith('/api/preview/authorize'):
            if self.headers.get('X-Orbit-Original-URI') == '/private':
                self.send_response(401)
                self.send_header('X-Orbit-Preview-Action', 'challenge')
                self.send_header('X-Orbit-Preview-Location', 'https://orbitd.work/preview/open')
                self.send_header('Set-Cookie', 'nonce=test; Secure; HttpOnly')
            else:
                self.send_response(200)
                self.send_header('X-Orbit-Preview-Target', 'signed')
                self.send_header('Cookie', 'tenant=ok')
        elif self.headers.get('Upgrade') == 'websocket':
            self.send_response(101)
            self.send_header('Connection', 'Upgrade')
            self.send_header('Upgrade', 'websocket')
            self.send_header('Sec-WebSocket-Accept', 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
        else:
            self.send_response(200)
            self.send_header('Set-Cookie', 'tenant=ok; Domain=.orbitd.cn; Path=/')
        self.send_header('Content-Length', '0')
        self.end_headers()


def check(tmp, backend):
    def render(name):
        return ((SOURCE / name).read_text().replace('/etc/nginx/preview-listener', str(tmp))
                .replace('/etc/nginx/', str(tmp) + '/').replace('listen 8081;', 'listen 127.0.0.1:18083;')
                .replace('10.251.7.3', '127.0.0.2').replace('listen 80;', 'listen 127.0.0.1:18080;')
                .replace('__PREVIEW_DOMAIN__', 'orbitd.app').replace('__PREVIEW_EDGE_UPSTREAM__', backend)
                .replace('apiserver:3000', backend).replace('/var/log/nginx/access.log', str(tmp / 'access.log')))

    for directory, name in [('server', 'esa'), ('trusted-proxies', 'tunnel')]:
        (tmp / directory).mkdir()
        (tmp / directory / 'test.conf').write_text(render(f'{directory}/{name}.conf.example'))
    (tmp / 'esa-key.inc').write_text('set $orbit_esa_key ' + 'a' * 64 + ';\n')
    (tmp / 'http').mkdir()
    for name in ['esa', 'preview']:
        (tmp / 'http' / (name + '.conf')).write_text(render(f'http/{name}.conf.example'))
    config = tmp / 'nginx.conf'
    config.write_text(f'''daemon off;
master_process off;
pid {tmp}/nginx.pid;
error_log stderr;
events {{}}
http {{
    client_body_temp_path {tmp}/body;
    proxy_temp_path {tmp}/proxy;
    fastcgi_temp_path {tmp}/fastcgi;
    uwsgi_temp_path {tmp}/uwsgi;
    scgi_temp_path {tmp}/scgi;
    {render('../nginx.conf')}
}}''')
    command = [os.environ.get('NGINX_BIN', 'nginx'), '-p', str(tmp), '-c', str(config)]
    subprocess.run(command + ['-t'], check=True)
    proc = subprocess.Popen(command)

    def request(status, path='/', host=ORIGIN, peer='127.0.0.2', **extra):
        conn = http.client.HTTPConnection('127.0.0.1', 18080, timeout=4, source_address=(peer, 0))
        try:
            conn.request('GET', path, headers={'Host': host, **HEADERS, **extra})
            response = conn.getresponse()
            assert response.status == status, (path, response.status, status)
            return response.headers
        finally:
            conn.close()

    try:
        for _ in range(100):
            try:
                request(403, peer='127.0.0.1')
                break
            except ConnectionRefusedError:
                time.sleep(.02)
        else:
            raise RuntimeError('nginx failed to start')
        request(403, **{'X-Orbit-ESA-Key': ''})
        request(403, **{'X-Orbit-ESA-Key': 'wrong'})
        request(400, **{'X-Orbit-Client-IP': 'invalid'})
        for bad in ['', 'nested.app.orbitd.cn', 'demo.orbitd.cn.evil', 'demo.orbitd.app', 'demoxorbitdxcn']:
            request(400, **{'X-Orbit-Original-Host': bad})
        assert not seen
        headers = request(200, '/path?q=1', **{'Cookie': 'private=secret', 'CF-Connecting-IP': '192.0.2.1',
                                              'X-Forwarded-For': '192.0.2.2', 'X-Forwarded-Host': 'forged'})
        assert 'Domain=.' + HOST in headers['Set-Cookie'], headers
        assert len(seen) == 2 and seen[0][0].startswith('/api/preview/authorize') and seen[1][0] == '/path?q=1'
        for _, h in seen:
            assert h['Host'] == h['X-Forwarded-Host'] == HOST
            assert h['X-Real-IP'] == h['X-Forwarded-For'] == '203.0.113.8', h
            assert h['X-Forwarded-Proto'] == 'https'
            assert all(name not in h for name in HEADERS)
        assert seen[-1][1]['Cookie'] == 'tenant=ok' and seen[-1][1]['X-Orbit-Preview-Target'] == 'signed'
        challenge = request(302, '/private')
        assert challenge['Location'] == 'https://orbitd.work/preview/open' and 'nonce=test' in challenge['Set-Cookie']
        request(200, '/.orbit/auth?code=test', **{'X-Orbit-Client-IP': '2001:db8::1'})
        assert seen[-1][0] == '/.orbit/auth?code=test' and seen[-1][1]['X-Real-IP'] == '2001:db8::1'
        ws = {'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ=='}
        upgrade = request(101, '/ws', Upgrade='websocket', Connection='Upgrade', Origin='https://' + HOST, **ws)
        assert upgrade['Sec-WebSocket-Accept'] == 's3pPLMBiTxaQ9kYGzzhZRbK+xOo='
        assert seen[-1][1]['Sec-WebSocket-Key'] == ws['Sec-WebSocket-Key']
        assert seen[-1][1]['Origin'] == 'https://' + HOST
        request(200, host='other.orbitd.app', **{'CF-Connecting-IP': '192.0.2.1'})
        assert seen[-1][1]['Host'] == 'other.orbitd.app' and seen[-1][1]['X-Real-IP'] == '192.0.2.1'
        print('ESA ingress and original preview routes passed')
    finally:
        proc.terminate()
        proc.wait(timeout=5)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory, ThreadingHTTPServer(('127.0.0.1', 0), Backend) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        check(Path(directory), f'127.0.0.1:{server.server_port}')
