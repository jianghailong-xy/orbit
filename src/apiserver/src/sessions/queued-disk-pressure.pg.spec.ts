/**
 * The `runner_disk_busy` queue gate and overflow routing (common/runner-disk-pressure-gate.ts,
 * sessions/session-machine-start.ts) against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates
 * from empty, through the production apiserver:
 *
 *   (1) a new, never-run session on a busy runner above the hold threshold (>60% full avg60) is not
 *       claimed and reads `runner_disk_busy`;
 *   (2) hysteresis and recovery: stays held in 40..60% once held, releases below 40% so it is claimed,
 *       and does not re-hold at 50% without crossing 60%;
 *   (3) follow-up messages (startedAt set) are never held even above the threshold;
 *   (4) an otherwise idle machine (no active turns, bg jobs or subagents) never holds;
 *   (5) released after 15 minutes even if pressure remains above the threshold;
 *   (6) no reading or a stale reading (> 2 minutes old) holds nothing;
 *   (7) Start anyway (POST /api/sessions/:id/start-anyway) lets a held session start, and only for its
 *       owner in the app;
 *   (8) overflow placement routes a new automatic session past a busy saturated machine to an eligible
 *       second machine (same model, healthy, free slot), and waits on the first when none is eligible.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/queued-disk-pressure.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { Prisma, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { RunStatus, toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { turnStateOfWord } from './session-turn-state';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MINUTE = 60_000;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

test('queuedReason runner_disk_busy: hold and overflow while disk I/O is saturated', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `queued-disk-pressure-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | null = null;
  t.after(async () => {
    await server?.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  server = await startApiserver(url, jwtSecret, { ORBIT_MULTI_MACHINE_READS: 'true' });

  const ownerId = randomUUID();
  const email = `alice-${RUN}@queued-disk-pressure.test`;
  await db.user.create({ data: { id: ownerId, email, name: 'alice', passwordHash: 'x' } });
  const ownerToken = await jwt.signAsync({ sub: ownerId, email });

  async function runner(name: string, data: Partial<Prisma.RunnerUncheckedCreateInput> = {}) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await db.runner.create({
      data: {
        id, ownerId, name: `${name}-${RUN}`, tokenHash: sha256(token),
        status: 'ONLINE', lastHeartbeatAt: new Date(), maxConcurrent: 4, ...data,
      },
    });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId: id, name: `${name}-${RUN}`, enabled: true } });
    const machine = await db.workspaceMachine.create({
      data: { ownerId, runnerId: id, workspaceId, workDir: '/srv/queued-disk-pressure', workDirFreeBytes: 100n * 1024n ** 3n },
    });
    return { id, workspaceId, token, machineId: machine.id, leaseOwner: randomUUID() };
  }

  async function beat(r: { token: string; leaseOwner: string }, resources: Record<string, unknown>) {
    const res = await call(server!, 'POST', '/api/runner/heartbeat', r.token, {
      status: 'ONLINE', idleCapacity: 1, leaseOwner: r.leaseOwner, resources,
    });
    assert.equal(res.status, 201, res.text);
  }

  async function session(
    r: { id: string; workspaceId: string; machineId?: string },
    title: string,
    opts: { status?: RunStatus; ranBefore?: boolean; createdAt?: Date } = {},
  ) {
    const id = randomUUID();
    const status = opts.status ?? RunStatus.PENDING;
    await db.session.create({
      data: {
        id, ownerId, creatorId: ownerId, workspaceId: r.workspaceId,
        workspaceMachineId: r.machineId ?? null, assignedRunnerId: r.id,
        title, prompt: title, provider: 'claude', providerBuiltin: true,
        turnState: turnStateOfWord(status), dispatchOrigin: SessionDispatchOrigin.USER,
        ...(opts.createdAt ? { createdAt: opts.createdAt, lastTurnAt: opts.createdAt } : {}),
        ...(opts.ranBefore || status === RunStatus.RUNNING
          ? { startedAt: new Date(Date.now() - 5 * MINUTE), runtimeSessionId: randomUUID(), numTurns: 1 }
          : {}),
      },
    });
    return id;
  }

  async function queuedReason(sessionId: string): Promise<unknown> {
    const list = await call(server!, 'GET', '/api/sessions?view=open', ownerToken);
    assert.equal(list.status, 200, list.text);
    const found = (list.json as Array<Record<string, any>>).find((x) => toUuid(String(x.id)) === sessionId);
    assert.ok(found, 'the queued session is in the list');
    return found.queuedReason;
  }

  async function claim(r: { token: string }) {
    const reply = await call(server!, 'GET', '/api/runner/sessions/claim', r.token);
    assert.ok(reply.status === 200 || reply.status === 204, reply.text);
    return reply.json?.sessionId ? toUuid(reply.json.sessionId) : null;
  }

  await t.test('(1) held above threshold when the runner is busy, and not claimed', async () => {
    const r = await runner('busy-sat');
    await session(r, 'already running', { status: RunStatus.RUNNING });
    await beat(r, { cpuPercent: 40, ioPressureSomeAvg60: 80, ioPressureFullAvg60: 65 });
    const fresh = await session(r, 'new session under load');
    assert.equal(await queuedReason(fresh), 'runner_disk_busy');
    assert.equal(await claim(r), null, 'held above 60%: not claimed');
  });

  await t.test('(2) hysteresis holds at 50% until below 40%, then stays released at 50%', async () => {
    const r = await runner('hysteresis');
    await session(r, 'already running', { status: RunStatus.RUNNING });
    await beat(r, { ioPressureSomeAvg60: 82, ioPressureFullAvg60: 70 });
    const fresh = await session(r, 'waiting for recovery');
    assert.equal(await queuedReason(fresh), 'runner_disk_busy');

    // Drops into 40..60% band while held: still held.
    await beat(r, { ioPressureSomeAvg60: 60, ioPressureFullAvg60: 50 });
    assert.equal(await queuedReason(fresh), 'runner_disk_busy');
    assert.equal(await claim(r), null, 'hysteresis keeps it held at 50%');

    // Drops below 40%: released and claimed.
    await beat(r, { ioPressureSomeAvg60: 45, ioPressureFullAvg60: 35 });
    assert.equal(await queuedReason(fresh), null);
    assert.equal(await claim(r), fresh, 'below 40%: claimed');

    // Rises back to 50% without crossing 60%: new session is not held.
    await beat(r, { ioPressureSomeAvg60: 60, ioPressureFullAvg60: 50 });
    const next = await session(r, 'arrived after recovery');
    assert.equal(await queuedReason(next), null);
    assert.equal(await claim(r), next, 'not held at 50% after release');
  });

  await t.test('(3) follow-up messages are never held', async () => {
    const r = await runner('followup');
    await session(r, 'already running', { status: RunStatus.RUNNING });
    await beat(r, { ioPressureSomeAvg60: 95, ioPressureFullAvg60: 85 });
    const followUp = await session(r, 'follow-up turn', { ranBefore: true });
    assert.equal(await queuedReason(followUp), null);
    assert.equal(await claim(r), followUp);
  });

  await t.test('(4) an otherwise idle machine never holds', async () => {
    const r = await runner('idle-sat');
    await beat(r, { ioPressureSomeAvg60: 95, ioPressureFullAvg60: 80 });
    const fresh = await session(r, 'new session on idle machine');
    assert.equal(await queuedReason(fresh), null);
    assert.equal(await claim(r), fresh);
  });

  await t.test('(5) released after 15 minutes even while still saturated', async () => {
    const r = await runner('max-hold');
    await session(r, 'already running', { status: RunStatus.RUNNING });
    await beat(r, { ioPressureSomeAvg60: 95, ioPressureFullAvg60: 80 });
    const waited = await session(r, 'waited 16 minutes', { createdAt: new Date(Date.now() - 16 * MINUTE) });
    assert.equal(await queuedReason(waited), null);
    assert.equal(await claim(r), waited);
  });

  await t.test('(6) no reading or stale reading holds nothing', async () => {
    const noPsi = await runner('no-psi');
    await session(noPsi, 'running on mac', { status: RunStatus.RUNNING });
    await beat(noPsi, { cpuPercent: 50, cpuCores: 8 });
    const macSession = await session(noPsi, 'no PSI field');
    assert.equal(await queuedReason(macSession), null);
    assert.equal(await claim(noPsi), macSession);

    const stale = await runner('stale-psi');
    await session(stale, 'running on stale', { status: RunStatus.RUNNING });
    await db.runnerPresence.create({
      data: {
        runnerId: stale.id,
        lastBeatAt: new Date(),
        linkState: 'HTTP',
        resources: {
          at: Date.now() - 5 * MINUTE,
          diskPressureHeld: true,
          latest: { ioPressureSomeAvg60: 90, ioPressureFullAvg60: 85 },
          samples: [],
        },
      },
    });
    const staleSession = await session(stale, 'stale PSI reading');
    assert.equal(await queuedReason(staleSession), null);
    assert.equal(await claim(stale), staleSession);
  });

  await t.test('(7) Start anyway lets a held session start, and only for its owner in the app', async () => {
    const r = await runner('start-anyway');
    await session(r, 'already running', { status: RunStatus.RUNNING });
    await beat(r, { ioPressureSomeAvg60: 90, ioPressureFullAvg60: 75 });
    const held = await session(r, 'held by disk pressure');
    assert.equal(await queuedReason(held), 'runner_disk_busy');

    const path = `/api/sessions/${held}/start-anyway`;
    const bySession = await call(server!, 'POST', path, ownerToken, undefined, { 'x-orbit-session-id': uuidToBase62(held) });
    assert.equal(bySession.status, 403, bySession.text);
    assert.equal(bySession.json?.code, 'START_ANYWAY_OWNER_CHANNEL_ONLY');

    const pat = (await new PatService(db as unknown as PrismaService).issue(ownerId, {
      name: 'all scopes', scopes: [...PAT_SCOPES], expiresInDays: 90, createdVia: 'WEB',
    })).token;
    const byPat = await call(server!, 'POST', path, pat);
    assert.equal(byPat.status, 403, byPat.text);
    assert.equal(byPat.json?.code, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED');

    const otherId = randomUUID();
    const otherEmail = `bob-${RUN}@queued-disk-pressure.test`;
    await db.user.create({ data: { id: otherId, email: otherEmail, name: 'bob', passwordHash: 'x' } });
    const byOther = await call(server!, 'POST', path, await jwt.signAsync({ sub: otherId, email: otherEmail }));
    assert.equal(byOther.status, 404, byOther.text);

    const pressed = await call(server!, 'POST', path, ownerToken);
    assert.equal(pressed.status, 200, pressed.text);
    assert.deepEqual(pressed.json, { ok: true, alreadyWaived: false });
    const again = await call(server!, 'POST', path, ownerToken);
    assert.deepEqual(again.json, { ok: true, alreadyWaived: true });

    assert.equal(await queuedReason(held), null);
    assert.equal(await claim(r), held, 'waived session is claimed despite saturated disk');

    const fine = await runner('start-anyway-healthy');
    await beat(fine, { ioPressureSomeAvg60: 10, ioPressureFullAvg60: 5 });
    const notHeld = await session(fine, 'healthy disk');
    const refused = await call(server!, 'POST', `/api/sessions/${notHeld}/start-anyway`, ownerToken);
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json?.code, 'START_ANYWAY_REFUSED');
  });

  await t.test('(8) overflows to an eligible second machine, waits on first when none is eligible', async () => {
    const r1 = await runner('ov-first', { maxConcurrent: 4, runtimeDefaultModels: { codex: 'model-x' } });
    const r2 = await runner('ov-second', { maxConcurrent: 4, runtimeDefaultModels: { codex: 'model-x' } });
    const ws = await db.workspace.create({ data: { ownerId, runnerId: r1.id, name: `ov-ws-${RUN}`, enabled: true } });
    const m1 = await db.workspaceMachine.create({ data: { ownerId, workspaceId: ws.id, runnerId: r1.id, workDir: '/repo', position: 0 } });
    const m2 = await db.workspaceMachine.create({ data: { ownerId, workspaceId: ws.id, runnerId: r2.id, workDir: '/repo', position: 1 } });

    const createDto = (extra: Record<string, unknown> = {}) => ({ workspaceId: ws.id, prompt: 'Work here', engine: 'codex', ...extra });
    const preview = (extra: Record<string, unknown> = {}) =>
      call(server!, 'POST', `/api/workspaces/${uuidToBase62(ws.id)}/resolve-machine`, ownerToken, createDto(extra));
    const place = async (expected: { id: string; runnerId: string }, skipped: object[] | null, extra: Record<string, unknown> = {}) => {
      const reply = await call(server!, 'POST', '/api/sessions', ownerToken, createDto(extra));
      assert.equal(reply.status, 201, reply.text);
      const row = await db.session.findUniqueOrThrow({ where: { id: toUuid(reply.json.id) } });
      assert.equal(row.workspaceMachineId, expected.id);
      assert.equal(row.assignedRunnerId, expected.runnerId);
      assert.deepEqual(row.skippedMachines, skipped);
      return row;
    };

    // Saturated but idle first machine: stays on first and is claimed (never holds idle machine).
    await beat(r1, { ioPressureSomeAvg60: 90, ioPressureFullAvg60: 75 });
    await beat(r2, { ioPressureSomeAvg60: 10, ioPressureFullAvg60: 5 });
    const onIdle = await place(m1, null);
    assert.equal(await claim(r1), onIdle.id, 'idle saturated machine claims immediately');

    // Now first machine is busy (1 RUNNING turn): overflows to healthy second machine without fullSlots.
    const resolved = await preview();
    assert.equal(resolved.status, 200, resolved.text);
    assert.equal(toUuid(resolved.json.machineId), m2.id);
    assert.equal(resolved.json.full ?? null, null);
    const busyFirst = { machineId: m1.id, runnerId: r1.id, name: `ov-first-${RUN}`, reason: 'Its disk is overloaded.' };
    await place(m2, [busyFirst]);

    // Second machine also saturated: waits on first, records both reasons, queuedReason is runner_disk_busy.
    await beat(r2, { ioPressureSomeAvg60: 90, ioPressureFullAvg60: 75 });
    const waited = await place(m1, [busyFirst, { machineId: m2.id, runnerId: r2.id, name: `ov-second-${RUN}`, reason: 'Its disk is overloaded.' }]);
    assert.equal(await queuedReason(waited.id), 'runner_disk_busy');

    // Explicit pick of first machine stays there despite saturation.
    await beat(r2, { ioPressureSomeAvg60: 10, ioPressureFullAvg60: 5 });
    await place(m1, null, { machineId: m1.id });
  });
});
