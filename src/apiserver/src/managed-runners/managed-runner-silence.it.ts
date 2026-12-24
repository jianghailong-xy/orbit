/**
 * A MANAGED RUNNER PAUSED 35 MINUTES MID-TURN, ON A REAL STACK (owner decision, 2026-12-17: hold the session
 * for 60 minutes when an Orbit Cloud runner goes silent; task 1 of the runner-setup plan, live check).
 *
 * Not a unit or pg spec — no roster runs it: it needs a Docker daemon, the managed runner image, a disposable
 * PostgreSQL and a dedicated internal network, which scripts/managed-runner/docker-backend-it.py sets up before
 * it runs this file (ORBIT_D2_IT names its configuration) and removes after:
 *
 *   python3 scripts/managed-runner/docker-backend-it.py --work <dir> --evidence <dir> \
 *     --spec managed-runner-silence.it.js --image 10.66.0.3:30500/orbit-cloud-runner:0.2.2-beta.22 \
 *     --link-gateway <binary built from src/link-gateway>
 *
 * The whole AppModule runs in this process with ORBIT_MANAGED_RUNNERS_ENABLED=true and a Docker profile, with
 * the runner link gateway beside it (the runner's daemon calls go over the link alone). A real container runs
 * the real runner image; its engine is Claude Code on the owner's own model key, pointed at
 * scripts/managed-runner/lab/fake-model.py bound to the network's gateway address, so the turn completes
 * deterministically with no route to any model.
 *
 * The story: an auto-run task's run is claimed and its turn is in flight — the model holds its answer open
 * (FAKE-SLOW) — when the container is paused (docker pause: the process frozen, heartbeats stopped, as a
 * partitioned or overloaded Orbit Cloud runner goes silent). Past the five-minute line the reaper must HOLD the
 * run, not release it (the manager has recorded no stop); the run must still be held, with no replacement
 * started, 35 minutes in — past the old 30-minute give-up, inside the 60-minute managed wait. Unpaused, the
 * runner beats again, the auto-retry resumes the SAME session (no new session, no new generation), and the turn
 * completes on it: the session finishes.
 */

import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { Global, Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { json, urlencoded } from 'express';
import { Client } from 'pg';

import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { WorkspaceAliasInterceptor } from '../common/workspace-alias.interceptor';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { outsideThePoolGateway } from '../providers/pool-gateway.controller';
import { listenForRunnerLinkCalls } from '../runner-api/runner-link-call';
import { DockerBackend } from './docker-backend';
import { DockerChannelClient } from './docker-channel-client';
import type { DockerRunnerProfile } from './managed-runner-profile';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';
import { wordOf } from '../test-support/session-word';

declare global {
  interface BigInt { toJSON(): string; }
}
BigInt.prototype.toJSON = function toJSON(this: bigint): string {
  return this.toString();
};

interface ItConfig {
  runId: string;
  runDir: string;
  evidenceDir: string;
  python: string;
  channel: { script: string; config: string; socket: string; tokenFile: string };
  instanceId: string;
  image: string;
  network: string;
  gateway: string;
  testLabel: { key: string; value: string };
  linkGateway?: string;
}

const CONFIG = process.env.ORBIT_D2_IT;
const PG_URL = process.env.COORDINATOR_PG_URL;
const run = promisify(execFile);
const FAKE_MODEL = path.resolve(__dirname, '../../../../scripts/managed-runner/lab/fake-model.py');
/** The model holds the first turn's answer this long: the turn is provably in flight when the pause lands. */
const TURN_HELD_SECONDS = 180;
/** How long the runner stays paused: past the old 30-minute give-up, inside the 60-minute managed wait. */
const PAUSED_MS = 35 * 60_000;

test('a managed runner paused 35 minutes mid-turn: the run is held, and the same session resumes and finishes',
  { skip: !CONFIG || !PG_URL, concurrency: 1, timeout: 5_400_000 }, async (t) => {
    const cfg = JSON.parse(readFileSync(CONFIG!, 'utf8')) as ItConfig;
    const url = PG_URL!;
    assertCoordinatorPgUrlIsIsolated(url);
    const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const db: PrismaClient = prismaClientFor(url);
    mkdirSync(cfg.evidenceDir, { recursive: true });
    const evidence = (file: string) => path.join(cfg.evidenceDir, file);
    const started = Date.now();
    const note = (step: string, observed: Record<string, unknown>) => {
      const line = { at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), step, ...observed };
      appendFileSync(evidence('steps.jsonl'), `${JSON.stringify(line)}\n`);
      console.log(`# ${step} ${JSON.stringify(observed)}`);
    };

    // ── no Docker socket in this process, ever ───────────────────────────────────────────────
    const socketTouches: string[] = [];
    const originalConnect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function connect(this: net.Socket, ...args: unknown[]) {
      const first = args[0] as { path?: unknown } | string | undefined;
      const target = typeof first === 'string' ? first : typeof first === 'object' && first ? first.path : undefined;
      if (typeof target === 'string' && /docker\.sock/.test(target)) {
        socketTouches.push(target);
        throw new Error(`tripwire: the apiserver process opened ${target}`);
      }
      return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args);
    } as typeof net.Socket.prototype.connect;
    assert.equal(process.env.DOCKER_HOST, undefined, 'no DOCKER_HOST in the apiserver');

    // ── docker CLI: the operator's eye, never the apiserver's ────────────────────────────────
    async function docker(...args: string[]): Promise<string> {
      const { stdout } = await run('docker', args, { maxBuffer: 32 * 2 ** 20 });
      return stdout.trim();
    }
    async function shell(name: string, script: string, input?: string): Promise<string> {
      return new Promise((resolve, reject) => {
        const child = spawn('docker', ['exec', '-i', '-u', '10001:10001', name, 'sh', '-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`docker exec ${name} exited ${code}: ${err.trim()}`))));
        child.stdin.end(input ?? '');
      });
    }

    // Never two containers on one volume: sampled all along.
    let sampledMax = 0;
    let sampling = true;
    const watched: { volume: { runnerId: string; volume: string } | null } = { volume: null };
    const sampler = (async () => {
      while (sampling) {
        if (watched.volume) {
          const out = await docker('ps', '-a', '-q', '--filter', `volume=${watched.volume.volume}`).catch(() => '');
          const seen = out ? out.split('\n').length : 0;
          if (seen > sampledMax) sampledMax = seen;
        }
        await sleep(250);
      }
    })();

    // ── the channel ──────────────────────────────────────────────────────────────────────────
    const token = readFileSync(cfg.channel.tokenFile, 'utf8').trim();
    const channelClient = new DockerChannelClient({ socketPath: cfg.channel.socket }, token, 30_000);
    const channelLog = createWriteStream(evidence('channel.log'), { flags: 'a' });
    let channel: ChildProcess | undefined;
    async function startChannel(): Promise<void> {
      channel = spawn(cfg.python, ['-I', cfg.channel.script, 'serve', '--config', cfg.channel.config], { stdio: ['ignore', 'pipe', 'pipe'] });
      channel.stdout!.pipe(channelLog, { end: false });
      channel.stderr!.pipe(channelLog, { end: false });
      const deadline = Date.now() + 60_000;
      for (;;) {
        if (existsSync(cfg.channel.socket) && (await channelClient.call('GET', '/v1/resources').then((a) => a.status === 200, () => false))) return;
        if (Date.now() > deadline) assert.fail('the channel did not answer within 60 s');
        await sleep(250);
      }
    }

    async function until<T>(what: string, probe: () => Promise<T | null | undefined | false>, ms: number, every = 250): Promise<T> {
      const deadline = Date.now() + ms;
      for (;;) {
        const value = await probe();
        if (value) return value;
        if (Date.now() > deadline) assert.fail(`timed out after ${ms} ms waiting for ${what}`);
        await sleep(every);
      }
    }

    // ── the fake model, bound to the gateway so the container reaches it ─────────────────────
    const fakePort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, cfg.gateway, () => {
        const { port: free } = probe.address() as net.AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    const fakeLogPath = evidence('fake-model.jsonl');
    const fakeModel = spawn(cfg.python, ['-I', FAKE_MODEL, String(fakePort), fakeLogPath, cfg.gateway], { stdio: ['ignore', 'pipe', 'pipe'] });
    const fakeModelLog = createWriteStream(evidence('fake-model.stderr.log'), { flags: 'a' });
    fakeModel.stdout!.pipe(fakeModelLog, { end: false });
    fakeModel.stderr!.pipe(fakeModelLog, { end: false });

    // ── the apiserver: this process, the switch on, the Docker profile ───────────────────────
    const freePort = (host: string) => new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, host, () => {
        const { port: free } = probe.address() as net.AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    const port = await freePort(cfg.gateway);
    // The runner link (runner-api/runner-link-token.ts): the runner's daemon calls — heartbeats, claims,
    // the reclaim — go over it alone, so without a gateway the runner never comes READY.
    assert.ok(cfg.linkGateway && existsSync(cfg.linkGateway), 'the runner link gateway binary (--link-gateway)');
    const linkPort = await freePort(cfg.gateway);
    const linkInternalPort = await freePort('127.0.0.1');
    const linkMetricsPort = await freePort('127.0.0.1');
    const linkGatewayToken = randomBytes(24).toString('hex');
    const linkSigning = generateKeyPairSync('ed25519');
    const pem = (key: { export(options: { type: 'pkcs8' | 'spki'; format: 'pem' }): string | Buffer }, type: 'pkcs8' | 'spki') =>
      Buffer.from(key.export({ type, format: 'pem' })).toString('base64');
    const profile: DockerRunnerProfile = {
      schemaVersion: 1,
      valueKind: 'actual',
      backend: 'docker',
      environmentId: 'orbit-d2-it',
      clusterKey: `d2it-${cfg.runId}`,
      resourceProfileId: 'd2-it-v1',
      docker: { instanceId: cfg.instanceId, channel: { socketPath: cfg.channel.socket }, tokenFile: cfg.channel.tokenFile },
      storage: { capacity: '256Mi' },
      // 2 GiB for the one container: the runner keeps 1 GiB free for a turn before it claims one
      // (runner-go memory_reserve.go), so anything smaller and it never starts a session.
      runner: { image: cfg.image, serverUrl: `http://${cfg.gateway}:${port}`, maxConcurrent: 1, tmpSizeLimit: '64Mi', resources: { cpu: '500m', memory: '2048Mi', pids: 512 } },
      capacity: { compute: { cpu: '1', memory: '3072Mi' }, storage: { usable: '4Gi', headroom: '1Gi' } },
      lifecycle: {
        maxAttempts: 8, backoffBaseSeconds: 1, backoffMaxSeconds: 4, startupDeadlineSeconds: 900, requestTimeoutSeconds: 60,
        // No idle drain: this test's waits are long by design, and the runner must stay up through them.
        leaseSeconds: 30, pollIntervalSeconds: 1, heartbeatFreshSeconds: 90, idleSeconds: 3600, capacityRetrySeconds: 5, drainSeconds: 120,
      },
    };
    const home = path.join(cfg.runDir, 'apiserver-home');
    mkdirSync(home, { recursive: true });
    const profilePath = path.join(cfg.runDir, 'manager-profile.json');
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const JWT_SECRET = randomBytes(32).toString('hex');
    const jwt = new JwtService({ secret: JWT_SECRET });
    const savedEnv = process.env;
    process.env = {
      PATH: savedEnv.PATH,
      NO_COLOR: '1',
      TMPDIR: cfg.runDir,
      HOME: home,
      ORBIT_HOME: path.join(home, '.orbit'),
      CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      DATABASE_URL: url,
      JWT_SECRET,
      PROVIDER_SECRET_KEY: randomBytes(32).toString('hex'),
      ORBIT_MANAGED_RUNNERS_ENABLED: 'true',
      ORBIT_MANAGED_RUNNERS_PROFILE: profilePath,
      // The runner link (runner-api/runner-link-token.ts): the gateway the runners are told of, and its secrets.
      RUNNER_LINK_SIGNING_KEY: pem(linkSigning.privateKey, 'pkcs8'),
      RUNNER_LINK_URL: `ws://${cfg.gateway}:${linkPort}`,
      RUNNER_LINK_GATEWAY_TOKEN: linkGatewayToken,
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const kubeHttp = require('./kube-http-client') as { kubeClientFromProfile: unknown };
    kubeHttp.kubeClientFromProfile = () => {
      throw new Error('tripwire: a Kubernetes client on a Docker server');
    };
    const { AppModule } = await import('../app.module.js');
    @Global()
    @Module({})
    class Nothing {}
    @Module({ imports: [Nothing, AppModule] })
    class Harness {}

    let app: INestApplication | undefined;
    let linkServer: http.Server | null = null;
    let runtime!: Extract<ManagedRunnerRuntime, { available: true }>;
    async function startApp(): Promise<void> {
      app = await NestFactory.create(Harness, { bodyParser: false, logger: ['error', 'warn'], abortOnError: false });
      app.use(outsideThePoolGateway(json({ limit: '10mb' })));
      app.use(outsideThePoolGateway(urlencoded({ extended: true, limit: '10mb' })));
      app.use(publicIdHeaders);
      app.setGlobalPrefix('api');
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
      app.useGlobalInterceptors(new WorkspaceAliasInterceptor(), new PublicIdInterceptor());
      const adapter = app.get(HttpAdapterHost).httpAdapter;
      app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(adapter), adapter));
      await app.listen(port, cfg.gateway);
      // The link gateway's door to the same routes, as main.ts opens it.
      linkServer = await listenForRunnerLinkCalls(app, { port: String(linkInternalPort), host: '127.0.0.1' });
      assert.ok(linkServer, 'runner link calls are served');
      const built = app.get<ManagedRunnerRuntime | null>(MANAGED_RUNNER_RUNTIME);
      assert.ok(built?.available, 'the managed runtime is up');
      assert.ok(built.manager.backend instanceof DockerBackend, 'on DockerBackend');
      runtime = built;
    }
    /** The manager stops as a process would: the runners' open requests (long polls) are cut, not waited for. */
    async function stopApp(): Promise<void> {
      if (!app) return;
      const server = app.getHttpServer() as http.Server;
      const link = linkServer;
      linkServer = null;
      const closing = Promise.all([app.close(), link ? new Promise((resolve) => link.close(resolve)) : null]);
      const sweep = setInterval(() => {
        server.closeAllConnections();
        link?.closeAllConnections();
      }, 200);
      try {
        await Promise.race([closing, sleep(90_000).then(() => assert.fail('the apiserver did not stop within 90 s'))]);
      } finally {
        clearInterval(sweep);
      }
      app = undefined;
    }

    // ── the runner link gateway: one process for the whole test ──────────────────────────────
    const gatewayLog = createWriteStream(evidence('link-gateway.log'), { flags: 'a' });
    const linkGateway = spawn(cfg.linkGateway!, [], {
      env: {
        PATH: savedEnv.PATH,
        LINK_LISTEN_ADDR: `${cfg.gateway}:${linkPort}`,
        LINK_METRICS_ADDR: `127.0.0.1:${linkMetricsPort}`,
        LINK_TLS_MODE: 'off',
        LINK_API_URL: `http://${cfg.gateway}:${port}`,
        LINK_GATEWAY_TOKEN: linkGatewayToken,
        LINK_PUBLIC_KEYS: pem(linkSigning.publicKey, 'spki'),
        LINK_INTERNAL_API_URLS: `http://127.0.0.1:${linkInternalPort}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    linkGateway.stdout!.pipe(gatewayLog, { end: false });
    linkGateway.stderr!.pipe(gatewayLog, { end: false });

    t.after(async () => {
      sampling = false;
      await sampler.catch(() => undefined);
      fakeModel.kill('SIGTERM');
      linkGateway.kill('SIGTERM');
      await stopApp().catch(() => undefined);
      if (channel && channel.exitCode === null) channel.kill('SIGKILL');
      process.env = savedEnv;
      net.Socket.prototype.connect = originalConnect;
      await db.$disconnect().catch(() => undefined);
      await sql.end().catch(() => undefined);
    });

    function api(method: string, route: string, bearer?: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
      return new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const req = http.request({
          host: cfg.gateway, port, path: route, method, agent: false,
          headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) },
        }, (res) => {
          const parts: Buffer[] = [];
          res.on('data', (chunk: Buffer) => parts.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(parts).toString('utf8');
            let parsed: unknown = null;
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = null;
            }
            resolve({ status: res.statusCode ?? 0, json: parsed, text });
          });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
      });
    }

    // ── the story ────────────────────────────────────────────────────────────────────────────
    await startChannel();
    await startApp();
    note('setup', { instanceId: cfg.instanceId, image: cfg.image, network: cfg.network, server: `http://${cfg.gateway}:${port}` });

    const user = await db.user.create({ data: { email: `silence-${randomUUID().slice(0, 8)}@example.invalid`, name: 'silence' } });
    const alice = { userId: user.id, token: await jwt.signAsync({ sub: user.id, email: user.email }) };
    const ensured = await api('POST', '/api/managed-runner/ensure', alice.token, { idempotencyKey: `ensure-${randomUUID()}` });
    assert.equal(ensured.status, 202, ensured.text);
    const mapping = await until('the runner heartbeating', async () => {
      const m = await db.managedRunner.findUnique({ where: { ownerId: alice.userId } });
      const beat = m && (await db.runner.findUnique({ where: { id: m.runnerId } }))?.lastHeartbeatAt;
      return m?.podUid && beat ? m : null;
    }, 600_000, 500);
    // A runner with no runtime signed in only waits for a login, and is drained to sleep idle: sign
    // Codex in (a placeholder key — the network reaches no model), as the operator would.
    await shell(`mr-${mapping.runnerId}`, 'codex login --with-api-key >/dev/null 2>&1; codex login status >/dev/null 2>&1', 'sk-orbit-d2-placeholder-not-a-key');
    const ready = await until('the runner READY', async () => {
      const m = await db.managedRunner.findUnique({ where: { ownerId: alice.userId } });
      return m?.managementState === 'READY' ? m : null;
    }, 600_000, 500);
    const container = `mr-${ready.runnerId}`;
    watched.volume = { runnerId: ready.runnerId, volume: ready.pvcName };
    note('runner READY', { runnerId: ready.runnerId, generation: ready.generation });

    // The owner's own model key on the fake model, and an auto-run task whose run it serves.
    const key = await api('POST', '/api/providers/mine', alice.token,
      { label: 'the fake model', presetSlug: 'deepseek', baseUrl: `http://${cfg.gateway}:${fakePort}/anthropic`, apiKey: 'sk-lab-fake-model-not-a-key' });
    assert.equal(key.status, 201, key.text);
    const workspace = await db.workspace.create({
      data: { ownerId: alice.userId, runnerId: ready.runnerId, targetRunnerId: ready.runnerId, name: 'Silence project', workDir: '/tmp/silence-project' },
    });
    const created = await api('POST', '/api/tasks', alice.token, {
      title: 'rename the widget',
      description: `FAKE-SLOW ${TURN_HELD_SECONDS} rename the widget`,
      assigneeId: workspace.id,
      provider: key.json.slug,
      autoRunWhenReady: true,
      completionCriterion: 'OWNER_CONFIRMED',
    });
    assert.equal(created.status, 201, created.text);
    const taskId = toUuid(created.json.id);
    const ran = await api('POST', `/api/tasks/${created.json.id}/execute`, alice.token, {});
    assert.ok(ran.status === 200 || ran.status === 201, ran.text);
    const runSession = await until('the task\'s run created', async () => db.session.findFirst({ where: { taskId } }), 120_000, 500);
    const sessionId = runSession.id;
    try {
      await until('the run claimed, its turn in flight', async () => {
        const s = await db.session.findUnique({ where: { id: sessionId } });
        return s?.runClaimedAt && s.turnState === 'IN_FLIGHT' ? s : null;
      }, 300_000, 250);
    } catch (error) {
      const s = await db.session.findUnique({ where: { id: sessionId } });
      const task = await db.task.findUnique({ where: { id: taskId } });
      note('claim timeout: the session and task as they stand', {
        session: s && {
          status: wordOf(s), turnState: s.turnState, assignedRunnerId: s.assignedRunnerId, error: s.error,
          retryAt: s.retryAt, provider: s.provider, engine: s.engine, model: s.model,
          skippedMachines: s.skippedMachines, workspaceId: s.workspaceId, workspaceMachineId: s.workspaceMachineId,
        },
        task: task && { status: task.status, dispatchRefusal: task.dispatchRefusal },
        runner: await db.runner.findUnique({ where: { id: ready.runnerId }, select: { status: true, lastHeartbeatAt: true, maxConcurrent: true } }),
      });
      throw error;
    }
    const sessionCount = () => db.session.count({ where: { taskId } });
    assert.equal(await sessionCount(), 1);
    await until('the model holding the turn\'s answer open', async () =>
      existsSync(fakeLogPath) && readFileSync(fakeLogPath, 'utf8').includes(`"slow": ${TURN_HELD_SECONDS},`), 120_000, 250);
    const statusMidTurn = (await db.task.findUniqueOrThrow({ where: { id: taskId } })).status;
    note('mid-turn', { sessionId, taskId: created.json.id, taskStatus: statusMidTurn });

    // ── paused 35 minutes ────────────────────────────────────────────────────────────────────
    const pausedAt = Date.now();
    await docker('pause', container);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).turnState, 'IN_FLIGHT', 'paused mid-turn');
    note('paused', { container });

    // Past the five-minute line: HELD, not released — the manager has recorded no stop. In this one-runner
    // cell the mass-disconnection protection holds the silence first (a 100% share reads as a possible mass
    // outage, MASS_DISCONNECT_HOLD_MS ≈ 10.75 minutes), so the hold lands a few minutes past the line.
    const held = await until('the run held for its silent runner', async () => {
      const s = await db.session.findUnique({ where: { id: sessionId } });
      return s && s.finishedAt == null && s.runnerLostAt != null ? s : null;
    }, 18 * 60_000, 5_000);
    assert.equal(held.error, 'runner offline', 'the turn failed runner offline, the session held');
    assert.ok(held.retryAt, 'its retry armed');
    assert.ok(held.runnerLostAt, 'runner_lost_at written: the clock the 60-minute wait runs on');
    assert.equal(held.turnState, null, 'parked, still holding the task\'s one live session');
    const taskAfterHold = await db.task.findUniqueOrThrow({ where: { id: taskId } });
    assert.equal(taskAfterHold.status, statusMidTurn, 'the task is not reclaimed: the held run still holds it');
    assert.equal(await sessionCount(), 1, 'no replacement');
    note('held', {
      seconds: Math.round((Date.now() - pausedAt) / 1000),
      error: held.error, retryArmed: held.retryAt != null, runnerLostAt: held.runnerLostAt,
    });

    // 35 minutes in — past the old 30-minute give-up, inside the 60-minute managed wait: still held,
    // still the task's one session, and the manager never moved (a stale heartbeat authorizes nothing).
    while (Date.now() - pausedAt < PAUSED_MS) {
      await sleep(Math.max(1_000, Math.min(4 * 60_000, PAUSED_MS - (Date.now() - pausedAt))));
      const s = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
      assert.equal(s.finishedAt, null, `still held ${Math.round((Date.now() - pausedAt) / 60_000)} minutes in`);
      assert.equal(await sessionCount(), 1, 'no replacement');
      note('still held', { seconds: Math.round((Date.now() - pausedAt) / 1000), retryArmed: s.retryAt != null });
    }
    const mappingDuring = await db.managedRunner.findUniqueOrThrow({ where: { ownerId: alice.userId } });
    assert.deepEqual(
      { state: mappingDuring.managementState, generation: mappingDuring.generation },
      { state: 'READY', generation: ready.generation },
      'the manager recorded no stop and started nothing: a stale heartbeat authorizes nothing');
    await docker('unpause', container);
    const unpausedAt = Date.now();
    note('unpaused', { seconds: Math.round((unpausedAt - pausedAt) / 1000) });

    // The runner beats again; the SAME session's turn completes on it — no replacement, no new generation.
    const finished = await until('the turn completed on the same session', async () => {
      const s = await db.session.findUnique({ where: { id: sessionId } });
      return s && s.turnState == null && s.lastTurnOutcome === 'ANSWERED' ? s : null;
    }, (TURN_HELD_SECONDS + 15 * 60) * 1000, 10_000);
    assert.equal(finished.error, null, 'and it carries no failure');
    assert.equal(await sessionCount(), 1, 'the task\'s only session, from claim to finish');
    const mappingAfter = await db.managedRunner.findUniqueOrThrow({ where: { ownerId: alice.userId } });
    assert.equal(mappingAfter.generation, ready.generation, 'no new generation: the same instance came back');
    assert.equal(sampledMax, 1, 'never two containers on the volume');
    note('finished', {
      seconds: Math.round((Date.now() - pausedAt) / 1000),
      status: wordOf(finished), lastTurnOutcome: finished.lastTurnOutcome,
    });
    assert.deepEqual(socketTouches, [], 'the apiserver process never opened the Docker socket');
    await runtime.worker.stop().catch(() => undefined);
  });
