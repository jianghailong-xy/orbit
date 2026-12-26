import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { type PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { AGY_HOOKS_TRUST_TOOL_NAME, RunEventType } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { QueueService } from '../queue/queue.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { WORD_SELECT, wordOf } from '../test-support/session-word';
import type { RealtimeService } from './realtime.service';
import { ReaperService } from './reaper.service';

/**
 * The reaper's 2-minute engine start-up limit and an Antigravity session's first turn held on the hooks trust card
 * (runner-go antigravity_acp_trust.go): no agy is started until the owner answers, so no engine id can come, and the
 * time they take is not the engine's (runtime-startup-clock.ts). Against a real PostgreSQL, through the reaper's own
 * sweep, with the card filed through the runner's door and answered through the owner's:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/realtime/reaper-hook-trust-hold.pg.spec.ts
 *
 * The waits are written into the rows' own times rather than slept through. Each sweep is narrowed to one case's owner.
 */
const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const GUARD = '/home/orbit/.local/bin/guard-agy';
const CARD = {
  path: '/home/orbit/project/.agents/hooks.json',
  content: JSON.stringify({ guard: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: GUARD }] }] } }),
  executables: [{ path: GUARD, sha256: sha256('guard v1') }],
};

test('the engine start-up limit and a first turn held on the hooks trust card', { skip: !URL, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(URL!);
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const api = new RunnerApiController(
    prisma, queue, realtime, { notifyApprovalRequest: async () => undefined } as never, {} as never, {} as never,
  );

  /** A new Antigravity session whose first message was handed to its online runner 10 minutes ago; no engine id yet. */
  async function firstTurn() {
    const ownerId = randomUUID();
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    const sessionId = randomUUID();
    const delivered = ago(10 * MINUTE);
    await db.user.create({ data: { id: ownerId, email: `trust-hold-${ownerId}@reaper.invalid`, name: 'trust', passwordHash: 'x' } });
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name: 'trust-hold', tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
        capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
      },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'trust-hold', enabled: true } });
    await db.session.create({
      data: {
        id: sessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId, title: 'trust', prompt: 'hello',
        provider: 'antigravity', providerBuiltin: true, engine: 'antigravity', permissionMode: 'auto', turnState: 'IN_FLIGHT',
        dispatchOrigin: SessionDispatchOrigin.USER, startedAt: delivered, runClaimedAt: delivered, lastTurnAt: delivered,
      },
    });
    const turn = await db.conversationTurn.create({
      data: {
        sessionId, seq: 1, clientTurnId: randomUUID(), kind: 'message', content: 'hello', status: 'IN_FLIGHT',
        deliveredAt: delivered, leaseDeadlineAt: new Date(Date.now() + 60 * MINUTE), leaseGeneration: randomUUID(),
      },
      select: { id: true },
    });
    const scoped = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== 'session') return Reflect.get(target, key, receiver);
        return new Proxy(target.session, {
          get(d, k, r) {
            if (k !== 'findMany') return Reflect.get(d, k, r);
            return (args: { where?: object }) => d.findMany({ ...args, where: { ...(args?.where ?? {}), ownerId } } as never);
          },
        });
      },
    }) as unknown as PrismaService;
    const reaper = new ReaperService(scoped, realtime);
    return {
      /** The runner's half of the hold: its note in the transcript, and the card, filed as long ago as the delivery. */
      async askTrust() {
        await api.events({ id: runnerId }, sessionId, {
          events: [{
            seq: 1, type: RunEventType.SYSTEM, ts: delivered.toISOString(), turnId: turn.id,
            payload: { subtype: 'agy_hooks_trust_asked', provider: 'antigravity', path: CARD.path, sha256: sha256(CARD.content) },
          }],
        });
        const asked = await api.createApproval({ id: runnerId, ownerId } as never, sessionId, {
          toolName: AGY_HOOKS_TRUST_TOOL_NAME, input: CARD, toolUseId: `${AGY_HOOKS_TRUST_TOOL_NAME}:${randomUUID()}`,
        });
        assert.equal(asked.status, 'PENDING');
        await db.approval.update({ where: { id: asked.id }, data: { createdAt: delivered } });
        // Events move the session's activity clock; put it back where the wait began.
        await db.session.update({ where: { id: sessionId }, data: { lastTurnAt: delivered } });
        return asked.id;
      },
      answer: (approvalId: string) =>
        sessions.decideApproval(ownerId, sessionId, approvalId, { behavior: 'allow' }, { kind: 'LOGIN' }),
      sweep: () => (reaper as unknown as { sweep(): Promise<void> }).sweep(),
      async state() {
        const s = await db.session.findUniqueOrThrow({
          where: { id: sessionId }, select: { error: true, failureCode: true, retryAt: true, ...WORD_SELECT },
        });
        const carrying = await db.conversationTurn.findUniqueOrThrow({ where: { id: turn.id }, select: { status: true } });
        return {
          status: wordOf(s), error: s.error, code: s.failureCode, retryArmed: s.retryAt !== null, turn: carrying.status,
        };
      },
    };
  }

  const KEPT = { status: 'RUNNING', error: null, code: null, retryArmed: false, turn: 'IN_FLIGHT' };
  // As every engine that never came up is: Orbit's own failure (HARNESS), re-sent once.
  const NEVER_STARTED = {
    status: 'FAILED', error: 'antigravity runtime not initialized', code: 'RUNTIME_NOT_INITIALIZED', retryArmed: true, turn: 'ANSWERED',
  };

  await t.test('the card still waiting for its owner after 10 minutes: the session is kept', async () => {
    const run = await firstTurn();
    const card = await run.askTrust();
    await run.sweep();
    assert.deepEqual(await run.state(), KEPT);
    assert.equal((await db.approval.findUniqueOrThrow({ where: { id: card } })).status, 'PENDING', 'and can still be answered');
  });

  await t.test('the card answered a moment ago after 10 minutes: the engine gets its own 2 minutes from the answer', async () => {
    const run = await firstTurn();
    await run.answer(await run.askTrust());
    await run.sweep();
    assert.deepEqual(await run.state(), KEPT);
  });

  await t.test('the card answered 3 minutes ago and still no engine: failed, as an engine that never started', async () => {
    const run = await firstTurn();
    const card = await run.askTrust();
    await run.answer(card);
    await db.approval.update({ where: { id: card }, data: { decidedAt: ago(3 * MINUTE) } });
    await run.sweep();
    assert.deepEqual(await run.state(), NEVER_STARTED);
  });

  await t.test('no card and no engine: failed and classed as before', async () => {
    const run = await firstTurn();
    await run.sweep();
    assert.deepEqual(await run.state(), NEVER_STARTED);
  });
});
