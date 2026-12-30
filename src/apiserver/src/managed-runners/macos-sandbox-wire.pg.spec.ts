/**
 * macOS sandboxes through a production apiserver (`build/main.js`, the whole AppModule and its own sandbox worker) on a
 * real PostgreSQL, against a fake Mac channel over real HTTP and WebSockets (test-support/fake-mac-channel.ts):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/macos-sandbox-wire.pg.spec.ts
 *
 * The server builds its runtime as it does in production (createSandboxRuntime); only its Kubernetes is a fake in its
 * process. Nothing here steps a sandbox: the worker does, and the test reads the routes a client reads.
 *
 *   1. the owner creates one, runs a command, a shell and a copy in it, takes a screenshot, resets it and stops it;
 *   2. another account is refused in English at both doors, sees no macOS in its kinds and no such sandbox;
 *   3. the ops a macOS sandbox does not take are refused with its own code;
 *   4. on a server whose macOS section is invalid, Linux creates run and macOS ones say what is wrong.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { toUuid } from '@orbit/shared';
import { RunnerStatus, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeMacChannel, MAC_PNG } from '../test-support/fake-mac-channel';
// The child apiserver's preload requires these from the specs-only build.
import '../test-support/fake-kube-client';
import { testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';
import '../test-support/managed-runner-profile.fixture';
import '../test-support/sandbox-world';

const URL_ = process.env.COORDINATOR_PG_URL;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WS = require('ws') as new (url: string) => {
  on(e: 'message', l: (d: Buffer) => void): void;
  on(e: 'open' | 'error', l: (e?: Error) => void): void;
  on(e: 'close', l: (code: number) => void): void;
  on(e: 'unexpected-response', l: (req: unknown, res: IncomingMessage) => void): void;
  send(d: Buffer): void;
  terminate(): void;
};

/** The child's runtime: production's own, over a fake namespace whose Pods are admitted, scheduled and ready at once. */
const PRELOAD = String.raw`'use strict';
const Module = require('module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (/(^|[\\/])sandbox-worker(\.js)?$/.test(request) && exported && !exported.__specPatched) {
    exported.__specPatched = true;
    const create = exported.createSandboxRuntime;
    exported.createSandboxRuntime = (deps) => {
      const build = process.env.SPEC_BUILD_DIR;
      const { FakeKubeCluster } = require(build + '/test-support/fake-kube-client.js');
      const { testManagedRunnerProfile } = require(build + '/test-support/managed-runner-profile.fixture.js');
      const { POSTGRES } = require(build + '/test-support/sandbox-world.js');
      const { parseMacosSection } = require(build + '/managed-runners/macos-sandbox-profile.js');
      const profile = testManagedRunnerProfile({ sandbox: true });
      profile.environmentId = process.env.SPEC_ENVIRONMENT_ID;
      profile.sandbox.macos = parseMacosSection(JSON.parse(process.env.SPEC_MACOS));
      const cluster = new FakeKubeCluster(profile.sandbox.context.namespace);
      cluster.admission = async () => ({ allowed: true });
      cluster.onExec = (exec) => { exec.stdout(JSON.stringify({ state: 'confined', breaches: [], commandsRunning: 0 })); exec.exit(0); };
      const base = cluster.sandboxClient({ username: profile.sandbox.context.username });
      const kube = { ...base, pods: { ...base.pods, create: async (pod, options) => {
        const made = await base.pods.create(pod, options);
        // A canary and an unpack Pod end well at once.
        if (!/-run$/.test(pod.metadata.name) && !(options && options.dryRun)) cluster.stopPod(pod.metadata.name, 0);
        return made;
      } } };
      return create({ ...deps, gate: { enabled: true }, runtime: { available: true, profile }, kubeClient: () => kube, images: { resolve: async () => POSTGRES } });
    };
  }
  return exported;
};
`;

type Json = Record<string, unknown>;

test('macOS sandboxes on the wire: the owner\'s create, exec, reset and stop, and every other account refused', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const mac = await FakeMacChannel.start();
  const scratch = mkdtempSync(path.join(tmpdir(), 'macos-wire-'));
  const servers: Apiserver[] = [];
  t.after(async () => {
    for (const server of servers) await server.stop();
    await mac.stop();
    rmSync(scratch, { recursive: true, force: true });
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const preload = path.join(scratch, 'preload.cjs');
  writeFileSync(preload, PRELOAD);

  const account = async (name: string, role: 'ADMIN' | 'MEMBER') => {
    const password = randomUUID();
    const user = await db.user.create({ data: { email: `${name}-${randomUUID()}@example.invalid`, name, role, passwordHash: hashPassword(password) } });
    return { id: user.id, email: user.email, password };
  };
  const owner = await account('macos-owner', 'ADMIN');
  const other = await account('macos-other', 'ADMIN');
  const token = generateToken(32);
  await db.runner.create({ data: { ownerId: other.id, name: 'another account\'s machine', tokenHash: sha256(token), status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date() } });

  const serve = async (macos: unknown) => {
    const api = await startApiserver(url, randomUUID(), {
      NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: path.resolve(__dirname, '..'), SPEC_ENVIRONMENT_ID: `macos-wire-${randomUUID().slice(0, 8)}`, SPEC_MACOS: JSON.stringify(macos),
    });
    servers.push(api);
    const login = async (who: { email: string; password: string }) => {
      const reply = await call(api, 'POST', '/api/auth/login', undefined, { email: who.email, password: who.password });
      assert.equal(reply.status, 201, reply.text);
      return reply.json.accessToken as string;
    };
    return { api, owner: await login(owner), other: await login(other) };
  };
  const until = async <T>(what: string, read: () => Promise<T | null | undefined | false>): Promise<T> => {
    const deadline = Date.now() + 90_000;
    for (;;) {
      const got = await read();
      if (got) return got;
      if (Date.now() > deadline) assert.fail(`waited 90 s for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  const section = testMacosProfile(owner.id, [mac.host]);
  const s = await serve(section);
  const purpose = 'Run swift test on macOS';
  const create = (jwt: string, body: Json) => call(s.api, 'POST', '/api/sandboxes', jwt, { purpose, ...body });

  /** One exec as the CLI opens it: what it printed, its control messages, and how it closed; or its refusal. */
  const exec = (id: string, query: Array<[string, string]>, options: { jwt?: string; send?: Buffer[]; on?: (out: string, send: (kind: number, data: string) => void) => void } = {}) => {
    const q = new URLSearchParams([['v', '1'], ...query, ['access_token', options.jwt ?? s.owner]]);
    return new Promise<{ status: number; body: Json; out: Buffer; controls: Json[]; code: number }>((resolve, reject) => {
      const ws = new WS(`ws://127.0.0.1:${s.api.port}/api/sandboxes/${id}/exec?${q}`);
      const out: Buffer[] = [];
      const controls: Json[] = [];
      const send = (kind: number, data: Buffer | string) => ws.send(Buffer.concat([Buffer.from([kind]), Buffer.from(data as string)]));
      const timer = setTimeout(() => { ws.terminate(); reject(new Error(`the exec did not end: ${Buffer.concat(out)} ${JSON.stringify(controls)}`)); }, 60_000);
      ws.on('open', () => { for (const data of options.send ?? []) send(0, data); });
      ws.on('message', (d) => {
        if (d[0] === 3) controls.push(JSON.parse(d.subarray(1).toString()) as Json);
        else out.push(d.subarray(1));
        options.on?.(Buffer.concat(out).toString(), send);
      });
      ws.on('close', (code) => { clearTimeout(timer); resolve({ status: 101, body: {}, out: Buffer.concat(out), controls, code }); });
      ws.on('unexpected-response', (_req, res) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString()));
        res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Json, out: Buffer.alloc(0), controls: [], code: 0 }); });
      });
      ws.on('error', () => undefined);
    });
  };
  const said = (e: { controls: Json[] }) => e.controls.at(-1);
  let id = '';

  await t.test('1. the owner creates, uses, resets and stops one', async () => {
    // Refused until the server's own canary has proven the Mac, which it does by itself.
    const made = await until('the Mac to be proven', async () => {
      const reply = await create(s.owner, { kind: 'MACOS', ttlMinutes: 30 });
      if (reply.status === 202) return reply.json as Json;
      assert.equal(reply.status, 503, reply.text);
      assert.match(String(reply.json.code), /^MACOS_(HOST_UNAVAILABLE|READINESS_UNPROVEN)$/);
      return null;
    });
    assert.deepEqual([made.kind, made.profile, made.diskGiB, made.cpuMillis, made.memoryMiB], ['MACOS', 'macos26-dev', 0, 4000, 6144]);
    id = made.id as string;
    const state = async (want: string) => until(want, async () => ((await call(s.api, 'GET', '/api/sandboxes', s.owner)).json as Json[]).find((row) => row.id === id && row.state === want));
    await state('RUNNING');
    assert.deepEqual([...mac.machines.keys()], [`ms-${toUuid(id)}`]);

    const echo = await exec(id, [['argv', 'echo'], ['argv', 'hello from macOS'], ['cwd', '/Users/orbit/work']]);
    assert.deepEqual([echo.out.toString(), said(echo), echo.code], ['hello from macOS\n', { type: 'exit', code: 0 }, 1000]);
    assert.deepEqual(mac.runs.at(-1), { argv: ['echo', 'hello from macOS'], cwd: '/Users/orbit/work', tty: false });
    assert.deepEqual(said(await exec(id, [['argv', 'false']])), { type: 'exit', code: 1 });
    const cat = await exec(id, [['argv', 'cat']], { send: [Buffer.from('line one\n'), Buffer.alloc(0)] });
    assert.deepEqual([cat.out.toString(), said(cat)], ['line one\n', { type: 'exit', code: 0 }]);
    let typed = false;
    const shell = await exec(id, [['tty', '1'], ['rows', '40'], ['cols', '120'], ['term', 'xterm']], { on: (out, send) => { if (!typed && out.includes('% ')) { typed = true; send(0, 'exit 3\r'); } } });
    assert.deepEqual(said(shell), { type: 'exit', code: 3 });
    assert.deepEqual(mac.runs.at(-1), { env: ['TERM=xterm'], tty: true, rows: 40, cols: 120 });
    const tar = Buffer.from('a tar, as far as the relay knows');
    assert.deepEqual(said(await exec(id, [['op', 'tar-in'], ['path', '/Users/orbit/work']], { send: [tar, Buffer.alloc(0)] })), { type: 'exit', code: 0 });
    assert.ok((await exec(id, [['op', 'tar-out'], ['path', '/Users/orbit/work']])).out.equals(tar), 'the same bytes back');
    const shot = await exec(id, [['op', 'emu-screenshot']]);
    assert.deepEqual([shot.out.equals(MAC_PNG), said(shot)], [true, { type: 'exit', code: 0 }]);
    mac.screenshotNote = 'orbit-mac-agent: the desktop may be incomplete in this screenshot';
    const early = await exec(id, [['op', 'emu-screenshot']]);
    assert.deepEqual([early.out.equals(MAC_PNG), said(early)], [true, { type: 'exit', code: 0, message: mac.screenshotNote }]);
    // The client is told first, and the row is written after.
    await until('every command and copy recorded as ended', async () => {
      const rows = await db.managedSandboxExec.findMany({ where: { sandboxId: toUuid(id) } });
      return rows.length >= 4 && rows.every((row) => row.state === 'EXITED');
    });

    const reset = await exec(id, [['op', 'emu-reset'], ['id', 'c'.repeat(32)]]);
    assert.deepEqual(reset.controls, [{ type: 'started', id: 'c'.repeat(32) }, { type: 'exit', code: 0 }]);
    assert.equal(mac.machines.get(`ms-${toUuid(id)}`)?.resetId, 'c'.repeat(32));
    await state('RUNNING');
    assert.equal((await exec(id, [['argv', 'echo'], ['argv', 'again']])).out.toString(), 'again\n', 'it takes commands after the reset');
  });

  await t.test('2. another account is refused in English, and sees nothing of it', async () => {
    const before = mac.creates.length;
    const message = "macOS sandboxes are available only to this server's owner.";
    const web = await create(s.other, { kind: 'MACOS' });
    assert.deepEqual([web.status, web.json.code, web.json.message], [403, 'MACOS_OWNER_ONLY', message]);
    const runner = await call(s.api, 'POST', '/api/runner/sandboxes', token, { purpose, kind: 'MACOS' });
    assert.deepEqual([runner.status, runner.json.code, runner.json.message], [403, 'MACOS_OWNER_ONLY', message]);
    assert.equal(await db.managedSandbox.count({ where: { accountId: other.id } }), 0);
    assert.equal(mac.creates.length, before);
    assert.equal((await exec(id, [['argv', 'echo']], { jwt: s.other })).status, 404);
    assert.equal((await call(s.api, 'POST', `/api/sandboxes/${id}/stop`, s.other)).status, 404);
    assert.deepEqual((await call(s.api, 'GET', '/api/sandboxes/usage', s.other)).json.kinds, ['LINUX']);
    assert.deepEqual((await call(s.api, 'GET', '/api/sandboxes/usage', s.owner)).json.kinds, ['LINUX', 'MACOS']);
  });

  await t.test('3. what a macOS sandbox does not take is refused with its own code', async () => {
    const adb = await exec(id, [['op', 'adb'], ['id', 'a'.repeat(32)]]);
    assert.deepEqual([adb.status, adb.body.code, adb.body.message], [400, 'SANDBOX_MACOS_ACTION_UNSUPPORTED', 'This sandbox runs macOS. Use orbit sandbox exec.']);
    const mount = await exec(id, [['op', 'mount'], ['id', '0'.repeat(32)]]);
    assert.deepEqual([mount.status, mount.body.code], [400, 'SANDBOX_MACOS_ACTION_UNSUPPORTED']);
    const drive = await exec(id, [['op', 'tar-out'], ['path', 'C:/work']]);
    assert.deepEqual([drive.status, drive.body.code], [400, 'SANDBOX_EXEC_BAD_REQUEST']);

    const stop = await call(s.api, 'POST', `/api/sandboxes/${id}/stop`, s.owner);
    assert.equal(stop.status, 202, stop.text);
    await until('the machine to be gone', async () => (await db.managedSandbox.findUniqueOrThrow({ where: { id: toUuid(id) } })).state === 'PURGED');
    assert.equal(mac.machines.size, 0);
    const wake = await call(s.api, 'POST', `/api/sandboxes/${id}/wake`, s.owner, {});
    assert.deepEqual([wake.status, wake.json.code], [400, 'SANDBOX_MACOS_ACTION_UNSUPPORTED'], wake.text);
  });

  await t.test('4. an invalid macOS section stops macOS alone', async () => {
    const bad = await serve({ ...section, profiles: { 'macos26-dev': { ...section.profiles['macos26-dev'], guestCpus: 64 } } });
    const linux = await until('a Linux create', async () => {
      const reply = await call(bad.api, 'POST', '/api/sandboxes', bad.other, { purpose: 'Run the Linux tests' });
      return reply.status === 202 ? (reply.json as Json) : null;
    });
    await until('the Linux sandbox to run', async () => ((await call(bad.api, 'GET', '/api/sandboxes', bad.other)).json as Json[]).find((row) => row.id === linux.id && row.state === 'RUNNING'));
    const refused = await call(bad.api, 'POST', '/api/sandboxes', bad.owner, { purpose, kind: 'MACOS' });
    assert.deepEqual([refused.status, refused.json.code, refused.json.message], [503, 'MACOS_PROFILE_INVALID', 'macOS sandboxes are misconfigured: sandbox.macos.profiles.macos26-dev.guestCpus: must be 4.']);
    assert.deepEqual((await call(bad.api, 'GET', '/api/sandboxes/usage', bad.owner)).json.kinds, ['LINUX']);
  });
});
