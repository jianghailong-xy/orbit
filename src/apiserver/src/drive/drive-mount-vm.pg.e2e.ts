/**
 * The Drive client inside a VM runner's guest (docs/cloud-runner-microvm-contract.md §8; §8.1 of
 * docs/cloud-runner-microvm-evaluation.md, option A), against the production apiserver (`node build/main.js`) over a
 * real PostgreSQL that `scripts/run-pg-spec.sh` migrates:
 *
 *   sudo bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-mount-vm.pg.e2e.ts
 *
 * The guest is the production one: the guest kernel, the erofs root with its own init and `orbit-drive-mount`, booted
 * under Cloud Hypervisor by deploy/managed-runner/vm-image/test/test-init.py (its `drive` case), with the mount
 * credential, its generation and the Pod UID on the read-only config disk. Init runs the Drive's parent as root; the
 * checks inside run in the runner's place, as uid 10001. This side owns the server: the account, the managed-runner
 * mapping and the credential, an owner's file to read, the revocation, and what the server recorded of the guest's
 * writes. The guest reaches the server through a tap device in place of passt, on an address of 198.18.0.0/15.
 *
 * Needs root, KVM, docker, cpio, qemu-storage-daemon and the built kernel and root: DRIVE_VM_KERNEL (default
 * /mnt/tmp/orbit-vm-image/kernel/vmlinux), DRIVE_VM_ROOTFS (default /mnt/tmp/orbit-vm-image/rootfs/rootfs.erofs, built by
 * deploy/managed-runner/vm-image/rootfs/build-rootfs.sh), DRIVE_VM_WORK (default /mnt/tmp/orbit-vm-image/test-drive).
 * When the default root was built from another checkout, the test builds this one's in DRIVE_VM_WORK/rootfs, which takes
 * some minutes, and keeps it for the next run. A root named by DRIVE_VM_ROOTFS is used as it is.
 * Not in CI's pg roster, which takes *.pg.spec only.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';

import { toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { PatService } from '../auth/pat.service';
import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { issueDriveMountCredential, revokeDriveMountCredentials } from './drive-mount-credential';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const KERNEL = process.env.DRIVE_VM_KERNEL ?? '/mnt/tmp/orbit-vm-image/kernel/vmlinux';
const ROOTFS = process.env.DRIVE_VM_ROOTFS ?? '/mnt/tmp/orbit-vm-image/rootfs/rootfs.erofs';
const WORK = process.env.DRIVE_VM_WORK ?? '/mnt/tmp/orbit-vm-image/test-drive';
const HARNESS = path.join(REPO, 'deploy', 'managed-runner', 'vm-image', 'test', 'test-init.py');
const BUILD_ROOTFS = path.join(REPO, 'deploy', 'managed-runner', 'vm-image', 'rootfs', 'build-rootfs.sh');

const usable = (() => {
  if (process.getuid?.() !== 0) return 'not root: the guest boots under KVM and the test makes a tap device';
  for (const need of ['/dev/kvm', '/dev/net/tun', KERNEL, ROOTFS]) {
    try {
      statSync(need);
    } catch {
      return `no ${need}`;
    }
  }
  return '';
})();

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function ip(...args: string[]): void {
  const done = spawnSync('ip', args, { encoding: 'utf8' });
  assert.equal(done.status, 0, `ip ${args.join(' ')}: ${done.stderr}`);
}

/**
 * A root with this checkout's init and Drive client. The default one is whatever checkout built it last on this host, and
 * test-init.py refuses it once either has changed since. This checkout's is built beside the test's own files then, not
 * over the default one, from which another session's VMs may be booting.
 */
function thisCheckoutsRoot(t: TestContext): string {
  if (process.env.DRIVE_VM_ROOTFS) return ROOTFS;
  const inputs = spawnSync('bash', [BUILD_ROOTFS, '--inputs'], { encoding: 'utf8' });
  assert.equal(inputs.status, 0, `build-rootfs.sh --inputs: ${inputs.stderr}`);
  const own = path.join(WORK, 'rootfs', 'rootfs.erofs');
  for (const root of [ROOTFS, own]) {
    // build-rootfs.sh writes the stamp last, so a build that was cut short has none.
    if (existsSync(`${root}.inputs`) && readFileSync(`${root}.inputs`, 'utf8').trim() === inputs.stdout.trim()) return root;
  }
  const started = Date.now();
  const built = spawnSync('bash', [BUILD_ROOTFS, '', path.dirname(own)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(built.status, 0, `build-rootfs.sh: ${built.stdout}${built.stderr}`);
  t.diagnostic(`${ROOTFS} is another checkout's; built this one's in ${Math.round((Date.now() - started) / 1000)} s`);
  return own;
}

test('Drive: the client in a VM runner\'s guest reads, writes, remounts and is refused once revoked', {
  skip: !URL ? 'no COORDINATOR_PG_URL' : usable || false,
  timeout: 30 * 60 * 1000,
}, async (t) => {
  // Short of the 600 s after which run-pg-spec.sh kills the whole run, which would leave no TAP summary.
  const deadline = Date.now() + 8 * 60 * 1000;
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  try {
    await verifyCoordinatorPgIdentity(sql);
  } finally {
    await sql.end();
  }
  const db: PrismaClient = prismaClientFor(url);
  t.after(() => db.$disconnect().catch(() => undefined));

  const rootfs = thisCheckoutsRoot(t);
  const control = path.join(WORK, `drive-control-${RUN}`);
  mkdirSync(control, { recursive: true });
  t.after(() => rmSync(control, { recursive: true, force: true }));
  const filesDir = path.join(control, 'store');
  mkdirSync(filesDir);

  // ── the account: a Cloud runner of generation 1, its mount credential, and a session on it ──
  const owner = randomUUID();
  await db.user.create({ data: { id: owner, email: `drive-vm-${RUN}@drive-mount.invalid`, name: 'drive owner', passwordHash: 'x' } });
  const runnerId = randomUUID();
  await db.runner.create({ data: { id: runnerId, ownerId: owner, name: `vm-${RUN}`, tokenHash: sha256(Buffer.from(`runner-${randomUUID()}`)) } });
  const podUid = randomUUID();
  await db.managedRunner.create({
    data: {
      ownerId: owner, runnerId, clusterKey: 'drive-mount-vm-e2e', namespace: 'orbit', pvcName: `mr-data-${runnerId}`,
      desiredState: 'SLEEPING', managementState: 'SLEEPING', generation: 1, podUid,
    },
  });
  const credential = await issueDriveMountCredential(db as never, { ownerId: owner, runnerId, generation: 1 });
  const session = randomUUID();
  await db.session.create({ data: { id: session, ownerId: owner, creatorId: owner, title: 'writes from the guest', prompt: 'x', assignedRunnerId: runnerId } });
  const pat = (await new PatService(db as unknown as PrismaService).issue(owner, {
    name: 'drive', scopes: ['drive'], expiresInDays: 1, createdVia: 'WEB', workspaceIds: [],
  })).token;

  const server: Apiserver = await startApiserver(url, `drive-vm-${RUN}`, { ORBIT_DRIVE_DIR: filesDir });
  t.after(() => server.stop());
  const api = (method: string, route: string, body?: unknown) => call(server, method, `/api${route}`, pat, body);
  const raw = (method: string, route: string, body?: Buffer, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: server.port, method, path: `/api${route}`,
        headers: { authorization: `Bearer ${pat}`, ...(body ? { 'content-type': 'application/octet-stream', 'content-length': String(body.length) } : {}), ...headers },
      }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (p: Buffer) => parts.push(p));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts) }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  type Entry = { id: string; name: string; sizeBytes: number; lastWriter: { kind: string; sessionId: string | null; runnerId: string | null } };
  const resolveEntry = async (drivePath: string): Promise<Entry | null> => {
    const reply = await api('GET', `/drive/resolve?path=${encodeURIComponent(drivePath)}`);
    if (reply.status === 404) return null;
    assert.equal(reply.status, 200, `resolve ${drivePath}: ${reply.text}`);
    return reply.json as Entry;
  };
  const content = async (entry: Entry) => {
    const reply = await raw('GET', `/drive/entries/${entry.id}/content`);
    assert.equal(reply.status, 200, `content of ${entry.name}`);
    return reply.body.toString('utf8');
  };

  // ── the owner's file, uploaded on the Files page's routes, for the guest to read ──
  const ownerFile = 'from-owner.bin';
  const ownerBytes = randomBytes(3 * 1024 * 1024 + 17);
  const opened = await api('POST', '/drive/uploads', { name: ownerFile, size: ownerBytes.length });
  assert.equal(opened.status, 201, opened.text);
  const chunk = opened.json.chunkSize as number;
  for (let at = 0, index = 0; at < ownerBytes.length; at += chunk, index += 1) {
    const part = ownerBytes.subarray(at, at + chunk);
    const put = await raw('PUT', `/drive/uploads/${opened.json.id}/chunks/${index}`, part, { 'x-orbit-chunk-sha256': sha256(part) });
    assert.equal(put.status, 200, put.body.toString());
  }
  const completed = await api('POST', `/drive/uploads/${opened.json.id}/complete`);
  assert.equal(completed.status, 200, completed.text);

  // ── the guest's network: a tap with the host's end on it, and the server forwarded there ──
  const subnet = `198.18.${1 + (randomBytes(1)[0] % 254)}`;
  const hostIp = `${subnet}.1`;
  const guestIp = `${subnet}.2`;
  const tap = `odv${RUN.slice(0, 8)}`;
  ip('tuntap', 'add', 'dev', tap, 'mode', 'tap', 'vnet_hdr');
  t.after(() => spawnSync('ip', ['link', 'del', tap]));
  ip('addr', 'add', `${hostIp}/24`, 'dev', tap);
  ip('link', 'set', tap, 'up');
  const sockets = new Set<net.Socket>();
  const forwarder = net.createServer((socket) => {
    const up = net.connect(server.port, '127.0.0.1');
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.pipe(up).pipe(socket);
    socket.on('error', () => up.destroy());
    up.on('error', () => socket.destroy());
  });
  await new Promise<void>((resolve) => forwarder.listen(0, hostIp, () => resolve()));
  // A guest that died never answers the FIN of its connections, and close() waits for every one of them: without this
  // a failed run ends when run-pg-spec.sh kills it, with no TAP summary and nothing of what the guest said.
  t.after(() => new Promise<void>((resolve) => {
    forwarder.close(() => resolve());
    for (const socket of sockets) socket.destroy();
  }));
  const port = (forwarder.address() as net.AddressInfo).port;

  // ── the guest ──
  const setup = path.join(control, 'setup.json');
  writeFileSync(setup, JSON.stringify({
    server: `http://${hostIp}:${port}`, token: credential.token, generation: '1', podUid, session,
    ownerFile, ownerSha256: sha256(ownerBytes), tap, hostIp, guestIp,
  }), { mode: 0o600 });
  let output = '';
  const harness = spawn('python3', [HARNESS, KERNEL, rootfs, WORK, 'drive'], {
    env: { ...process.env, ORBIT_DRIVE_VM_E2E: setup }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  harness.stdout.on('data', (d: Buffer) => { output += d.toString('utf8'); });
  harness.stderr.on('data', (d: Buffer) => { output += d.toString('utf8'); });
  const exited = new Promise<number | null>((resolve) => harness.on('exit', (code) => resolve(code)));
  let revoked = false;
  // Its children first, the VM and its storage daemon: nothing would stop them once it is gone.
  const killHarness = () => {
    if (harness.exitCode !== null || harness.signalCode !== null) return;
    spawnSync('pkill', ['-KILL', '-P', String(harness.pid)]);
    harness.kill('SIGKILL');
  };
  t.after(killHarness);
  // The guest asks for the revocation once it has read, written and remounted; it then writes until it is refused.
  for (;;) {
    if (Date.now() > deadline) killHarness();
    const code = await Promise.race([exited, sleep(200).then(() => undefined)]);
    if (code !== undefined) break;
    if (!revoked && existsSync(path.join(control, 'revoke'))) {
      // What retiring generation 1 does to its mount credential (drive-mount-credential.ts).
      assert.equal(await revokeDriveMountCredentials(db as never, runnerId, 2), 1);
      writeFileSync(path.join(control, 'revoked'), String(Date.now() / 1000));
      revoked = true;
    }
  }
  t.diagnostic(`\n${output}`);
  assert.equal(harness.exitCode, 0, `the guest side failed (${harness.signalCode ? 'killed after 8 minutes' : 'on its own'}): see its output`);
  assert.ok(revoked, 'the guest asked for the revocation');
  const said = JSON.parse(readFileSync(path.join(control, 'said.json'), 'utf8')) as Record<string, string | null>;

  // ── what the server recorded ──
  for (const [name, text] of [
    ['from-guest.txt', 'written in the guest as uid 10001'],
    ['after-daemon.txt', 'written after the daemon was killed'],
    ['after-parent.txt', 'written after the parent was killed'],
  ]) {
    const entry = await resolveEntry(`/${name}`);
    assert.ok(entry, `${name} is in the owner's drive`);
    assert.equal(await content(entry), `${text}\n`, `${name} holds what the guest wrote`);
    assert.equal(entry.lastWriter.kind, 'AGENT', `${name} was written by an agent`);
    assert.equal(toUuid(entry.lastWriter.runnerId!), runnerId, `${name} was written through the VM runner`);
    assert.equal(toUuid(entry.lastWriter.sessionId!), session, `${name} is attributed to the session whose process wrote it`);
    t.diagnostic(`${name}: ${entry.lastWriter.kind}, runner ${toUuid(entry.lastWriter.runnerId!)}, session ${toUuid(entry.lastWriter.sessionId!)}`);
  }
  const refusedAt = Number((said.refused ?? '').split(' ')[0]);
  assert.ok(refusedAt >= 1, `the guest was refused: ${said.refused}`);
  // Refused at its create, the file is not there; refused at its close (the revocation came between the two), the
  // entry its create made is, without the bytes the commit would have brought.
  const refusedEntry = await resolveEntry(`/after-revoke-${refusedAt}.txt`);
  if (refusedEntry) assert.equal(refusedEntry.sizeBytes, 0, 'the refused write committed nothing');
  t.diagnostic(`the refused write ${said.refused}: ${refusedEntry ? 'its entry is there, empty' : 'nothing is there'}`);
  const mountCredential = await db.driveMountCredential.findUnique({ where: { id: credential.id } });
  assert.ok(mountCredential?.revokedAt, 'the credential is revoked');
});
