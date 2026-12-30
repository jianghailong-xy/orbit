/**
 * In a team, the hooks trust card of a session another one created is answered on the creating session too
 * (SessionsService.decideApproval), by the one it waits for and by nobody else.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/hooks-trust-team-child.pg.spec.ts
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { AGY_HOOKS_TRUST_TOOL_NAME, type ApprovalDecisionRequest } from '@orbit/shared';

import { NOT_IN_CHARGE } from '../auth/work-decisions';
import type { AuthUser } from '../common/current-user.decorator';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { privateWorkTeam, refusalOf } from '../test-support/private-work-team';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;

test('in a team, a created session\'s hooks trust card is answered on the session that created it', { skip: !URL, concurrency: 1, timeout: 180_000 }, async (t) => {
  const { db, prisma, o, m, ownerId, member, runnerId, session } = await privateWorkTeam(t, URL);
  const admin = await member('ADMIN');
  const quiet = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as never;
  const app = new SessionsController(new SessionsService(prisma, quiet, quiet), prisma, quiet, quiet, quiet, quiet);
  const runner = new RunnerApiController(prisma, quiet, quiet, quiet, quiet, quiet, quiet);

  /** M's session, one it created whose running turn M sent, and the trust card that one asks. */
  const asked = async () => {
    const parent = await session(m, 'parent', { provider: 'claude', engine: 'claude' });
    const child = await session(m, 'child', {
      parentSessionId: parent, provider: 'antigravity', engine: 'antigravity', permissionMode: 'auto', turnState: 'IN_FLIGHT', engineTurnActive: true,
      numTurns: 1, startedAt: new Date(), runtimeSessionId: randomUUID(),
    });
    await db.conversationTurn.create({ data: {
      sessionId: child, seq: 1, clientTurnId: randomUUID(), content: 'x', sentById: m, status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 3_600_000),
    } });
    const path = `/x/${child}/.agents/hooks.json`;
    const { id: card } = await runner.createApproval({ id: runnerId, ownerId } as never, child, {
      toolName: AGY_HOOKS_TRUST_TOOL_NAME, toolUseId: randomUUID(),
      input: {
        path, executables: [{ path: '/x/guard', sha256: 'a'.repeat(64) }],
        content: JSON.stringify({ guard: { PreToolUse: [{ matcher: 'x', hooks: [{ type: 'command', command: '/x/guard', timeout: 10 }] }] } }),
      },
    } as never);
    return { parent, child, card, path };
  };
  const as = (actorId: string) => ({ ownerId, actorId, credential: { kind: 'LOGIN' } }) as AuthUser;
  const answer = (person: string, sessionId: string, card: string, dto: ApprovalDecisionRequest = { behavior: 'allow' }) =>
    app.decideApproval(as(person), sessionId, card, dto);
  const row = (id: string) => db.approval.findUniqueOrThrow({ where: { id }, select: { status: true, decidedById: true } });
  const trusted = (path: string) => db.agyHookTrust.count({ where: { ownerId, runnerId, path } });

  await t.test('by the one it waits for, who is recorded on it', async () => {
    const { parent, child, card, path } = await asked();
    assert.deepEqual((await app.approvals(as(m), parent, 'PENDING')).map(({ id, sessionId }) => [id, sessionId]), [[card, child]]);
    await answer(m, parent, card);
    assert.deepEqual(await row(card), { status: 'ALLOWED', decidedById: m });
    assert.equal(await trusted(path), 1);
    await assert.rejects(answer(m, parent, card), /no longer waiting for this answer/);
  });

  await t.test('and by nobody else, an admin included', async () => {
    const { parent, card, path } = await asked();
    for (const other of [o, admin]) {
      const refused = await refusalOf(answer(other, parent, card)) as { code: string; responsibleId: string };
      assert.deepEqual([refused.code, refused.responsibleId], [NOT_IN_CHARGE, m]);
    }
    assert.deepEqual(await row(card), { status: 'PENDING', decidedById: null });
    assert.equal(await trusted(path), 0);
  });

  await t.test('the card listed there says whose answer it waits for, as on the session that asked', async () => {
    const { parent, child, card } = await asked();
    for (const [reader, you] of [[m, true], [o, false], [admin, false]] as const) {
      for (const shownOn of [child, parent]) {
        const listed = await app.approvals(as(reader), shownOn, 'PENDING');
        assert.deepEqual(listed.map(({ id, decider }) => ({ id, decider })), [{ id: card, decider: { userId: m, admins: false, you } }]);
      }
    }
  });

  await t.test('"Use Bypass" there moves the session that asked, and not its creator', async () => {
    const { parent, child, card } = await asked();
    const before = await db.session.findUniqueOrThrow({ where: { id: parent }, select: { permissionMode: true } });
    await answer(m, parent, card, { behavior: 'deny', useBypass: true });
    assert.deepEqual(await row(card), { status: 'DENIED', decidedById: m });
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: child } })).permissionMode, 'bypassPermissions');
    assert.deepEqual(await db.session.findUniqueOrThrow({ where: { id: parent }, select: { permissionMode: true } }), before);
  });

  await t.test('a session that did not create it does not know the card', async () => {
    const { card } = await asked();
    const unrelated = await session(m, 'unrelated');
    await assert.rejects(answer(m, unrelated, card), /approval not found/);
    assert.deepEqual(await row(card), { status: 'PENDING', decidedById: null });
  });
});
