// deploy/monitoring/ceph-csi/ceph-csi-metrics on a generated /sys, /proc and /var/log: what counts as a volume that lost its rbd-nbd
// process, when the plugin is up, and how long a CSI call has run. CI has neither Ceph nor nbd devices.
//
//   npm run test:ceph-csi-metrics
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy/monitoring/ceph-csi/ceph-csi-metrics');
let dir, server, url, liveness;
const put = (file, text) => { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); };
const device = (name, pid, cookie) => { put(`sys/block/${name}/pid`, `${pid}\n`); put(`sys/block/${name}/backend`, `${cookie}\n`); };
const process_ = (pid, name, ...args) => { put(`proc/${pid}/comm`, `${name}\n`); put(`proc/${pid}/cmdline`, args.map((arg) => `${arg}\0`).join('')); };
const log = (secondsAgo, text, file = 'ceph-csi-rbd_plugin_uid/csi-rbdplugin/0.log') => {
  // As containerd writes it: nanoseconds and a zone.
  const at = new Date(Date.now() - secondsAgo * 1000 + 8 * 3600e3).toISOString().replace('Z', '123456+08:00');
  put(`var/log/pods/${file}`, `${at} stderr F I1231 05:54:32.909564 4116470 utils.go:408] ID: 7 Req-ID: vol ${text}\n`);
};
const run = (args) => new Promise((resolve) => {
  const child = spawn('python3', [script, ...args], { env: { PATH: process.env.PATH, CEPH_CSI_METRICS_ROOT: dir, CEPH_CSI_METRICS_ONCE: '1' } });
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  child.stderr.on('data', (data) => { out += data; });
  child.on('close', (code) => { assert.equal(code, 0, out); resolve(out); });
});
const metrics = async (at = url) => {
  await run(['hpc', at, path.join(dir, 'out.prom')]);
  return Object.fromEntries([...readFileSync(path.join(dir, 'out.prom'), 'utf8').matchAll(/^orbit_(\w+)\{node="hpc"\} (\d+)$/gm)].map((m) => [m[1], Number(m[2])]));
};

before(async () => {
  server = createServer((_, res) => res.end(liveness));
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  url = `http://127.0.0.1:${server.address().port}/metrics`;
});
after(() => server.close());
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ceph-csi-metrics-'));
  liveness = '# TYPE csi_liveness gauge\ncsi_liveness 1\n';
  device('nbd0', 100, 'vol-a');
  process_(100, 'rbd-nbd', 'rbd-nbd', 'map', 'pool/a', '--cookie=vol-a');
  mkdirSync(path.join(dir, 'sys/block/nbd1'), { recursive: true }); // never connected: no pid file
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('healthy volumes, an answering plugin and no slow call: nothing to alert on, in a file node-exporter can read', async () => {
  const { ceph_csi_check_timestamp_seconds: at, ...rest } = await metrics();
  assert.deepEqual(rest, { rbd_nbd_devices_connected: 1, rbd_nbd_devices_lost: 0, ceph_csi_plugin_up: 1, ceph_csi_slow_call_seconds: 0 });
  assert.ok(Math.abs(at - Date.now() / 1000) < 60);
  assert.equal(statSync(path.join(dir, 'out.prom')).mode & 0o777, 0o644);
  assert.equal(await run(['--lost']), '');
});

test('a device is lost when its process is gone, is a zombie, or its pid is another program\'s now', async () => {
  device('nbd2', 200, 'vol-gone');
  device('nbd3', 300, 'vol-zombie');
  process_(300, 'rbd-nbd');
  device('nbd4', 400, 'vol-reused');
  process_(400, 'postgres', 'postgres');
  const { rbd_nbd_devices_connected: connected, rbd_nbd_devices_lost: lost } = await metrics();
  assert.deepEqual([connected, lost], [4, 3]);
  assert.equal(await run(['--lost']), '/dev/nbd2 vol-gone\n/dev/nbd3 vol-zombie\n/dev/nbd4 vol-reused\n');
});

test('a device a new rbd-nbd attached to is not lost, though the kernel still names the dead pid', async () => {
  device('nbd2', 200, 'vol-healed');
  process_(201, 'rbd-nbd', 'rbd-nbd', 'attach', 'pool/b', '--device', '/dev/nbd2', '--cookie=vol-healed');
  assert.equal((await metrics()).rbd_nbd_devices_lost, 0);
});

test('the plugin is down when its probe failed or nothing answers', async () => {
  liveness = '# TYPE csi_liveness gauge\ncsi_liveness 0\n';
  assert.equal((await metrics()).ceph_csi_plugin_up, 0);
  assert.equal((await metrics('http://127.0.0.1:1/metrics')).ceph_csi_plugin_up, 0);
});

test('a slow call counts for as long as the plugin repeats its line, by the longest one', async () => {
  log(10, 'Slow GRPC call /csi.v1.Node/NodeStageVolume (1h3m30s)');
  assert.equal((await metrics()).ceph_csi_slow_call_seconds, 3810);
  log(10, 'Slow GRPC call /csi.v1.Node/NodeExpandVolume (3m30s)');
  log(5, 'Slow GRPC call /csi.v1.Controller/CreateVolume (45s)', 'ceph-csi-rbd_provisioner_uid/csi-rbdplugin/1.log');
  assert.equal((await metrics()).ceph_csi_slow_call_seconds, 210);
  log(120, 'Slow GRPC call /csi.v1.Node/NodeExpandVolume (9m0s)');
  assert.equal((await metrics()).ceph_csi_slow_call_seconds, 45);
});
