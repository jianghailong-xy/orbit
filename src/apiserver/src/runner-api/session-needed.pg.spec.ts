/**
 * THE RECLAIM BY NEED AND BY ID, ON POSTGRESQL (docs/design/runner-sync-at-scale.md §3, §5.2, §9 step 2).
 *
 * One session of the runner for each reason of §3's table that the server can see, each with that reason alone, beside
 * dormant ones that carry what is no reason (a decided card, a remote SubAgent, a merged branch, an interrupted turn,
 * a turn being translated); then `scope=needed` must answer exactly the first, with its echo, page by page, and nothing
 * released, of another runner, or of another account. The two reasons only the runner knows (jobs adopted across a
 * self-update, events in a session's spool) it reads by `ids=`, which must answer exactly the named open rows of the
 * calling runner, a dormant one included, and nothing of another runner's or account's.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/session-needed.pg.spec.ts
 *
 * Not destructive: every id is freshly generated and every assertion is scoped to the rows it made.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { RunnerApiController } from './runner-api.controller';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

test('the reclaim reads by need and by id', { skip, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const api = new RunnerApiController(
    db as unknown as PrismaService,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService,
    {} as never,
    { issue: async () => 'orchestration-token' } as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
  );
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  async function account(label: string) {
    const ownerId = randomUUID();
    await db.user.create({ data: { id: ownerId, email: `${label}-${ownerId}@session-needed.invalid`, name: label, passwordHash: 'x' } });
    return ownerId;
  }
  async function runnerOf(ownerId: string, label: string) {
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name: `${label}-${runnerId}`, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
        capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
      },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true } });
    return { ownerId, runnerId, workspaceId, runner: { id: runnerId, ownerId } };
  }
  type Runner = Awaited<ReturnType<typeof runnerOf>>;

  /** A parked session of `of`, with `facts` written over it. */
  async function session(of: Runner, title: string, facts: Record<string, unknown> = {}): Promise<string> {
    const id = randomUUID();
    await db.session.create({
      data: {
        id, ownerId: of.ownerId, creatorId: of.ownerId, workspaceId: of.workspaceId, assignedRunnerId: of.runnerId,
        title, prompt: 'hi', provider: 'claude', providerBuiltin: true, dispatchOrigin: SessionDispatchOrigin.USER,
        startedAt: new Date(), runtimeSessionId: randomUUID(), ...facts,
      },
    });
    return id;
  }
  const turn = (sessionId: string, status: string) =>
    db.conversationTurn.create({
      data: {
        sessionId, seq: 1, clientTurnId: randomUUID(), content: 'hi', status,
        // A HELD turn is one being translated (conversation_turn_translation_chk).
        ...(status === 'HELD' ? { displayPrompt: 'salut', translationLang: 'en', translationState: 'TRANSLATING' } : {}),
      },
    });
  const approval = (sessionId: string, status: string) =>
    db.approval.create({ data: { sessionId, toolName: 'Bash', input: {}, status } });
  const subagentRun = (of: Runner, sessionId: string, targetRunnerId: string | null) =>
    db.subagentRun.create({
      data: {
        ownerId: of.ownerId, sessionId, toolUseId: randomUUID(), type: 'general', definitionSource: 'builtin', decision: {},
        targetRunnerId,
      },
    });

  const owner = await account('needed');
  const mine = await runnerOf(owner, 'mine');
  const sibling = await runnerOf(owner, 'sibling');
  const stranger = await runnerOf(await account('stranger'), 'stranger');

  // §3, one row each: the reason, and the session that carries it alone.
  const needed = new Map<string, string>();
  needed.set('a turn is queued', await session(mine, 'queued', { turnState: 'QUEUED' }));
  needed.set('a turn is in flight', await session(mine, 'in flight', { turnState: 'IN_FLIGHT' }));
  const pendingTurn = await session(mine, 'inbox turn pending');
  await turn(pendingTurn, 'PENDING');
  needed.set('a turn waits in the inbox', pendingTurn);
  const inFlightTurn = await session(mine, 'inbox turn in flight');
  await turn(inFlightTurn, 'IN_FLIGHT');
  needed.set('a conversation turn is in flight (a takeover expires it)', inFlightTurn);
  needed.set('the engine generates on its own (a takeover clears it)', await session(mine, 'engine turn', { engineTurnActive: true }));
  needed.set('runner-hosted bg_run jobs', await session(mine, 'bg jobs', { runningBgShells: ['job-1'], runningBgJobs: ['job-1'] }));
  needed.set('background shells (the transcript watcher clears them)', await session(mine, 'bg shells', { runningBgShells: ['shell-1'] }));
  needed.set('a job\'s activity left behind (a takeover clears it)',
    await session(mine, 'bg activity', { runningBgJobActivity: { 'job-2': '2026-11-29T00:00:00.000Z' } }));
  const presenceJobs = await session(mine, 'presence bg jobs');
  await sql.query(
    `INSERT INTO runner_presence (runner_id, last_beat_at, link_state, background_job_session_ids) VALUES ($1, now(), 'HTTP', ARRAY[$2]::uuid[])`,
    [mine.runnerId, presenceJobs],
  );
  needed.set('the runner\'s last beat named its background jobs', presenceJobs);
  needed.set('SubAgents it hosts', await session(mine, 'subagents', { runningSubagents: ['tool-use-1'] }));
  const localRun = await session(mine, 'local subagent run');
  await subagentRun(mine, localRun, null);
  needed.set('a RUNNING SubAgent run (a takeover ends it)', localRun);
  const workflow = await session(mine, 'workflow run');
  await db.subagentWorkflowRun.create({
    data: { ownerId: owner, sessionId: workflow, toolUseId: randomUUID(), name: 'review', script: 'export const meta = {}', scriptSha256: 'a'.repeat(64) },
  });
  needed.set('a RUNNING workflow run (a takeover ends it)', workflow);
  const pendingCard = await session(mine, 'pending approval');
  await approval(pendingCard, 'PENDING');
  needed.set('an approval card whose reader is in the process', pendingCard);
  needed.set('an end or cancel to honour', await session(mine, 'end requested', { cancelRequestedAt: new Date() }));
  needed.set('a Merge on an open session', await session(mine, 'merge pending', { mergeStatus: 'pending' }));
  needed.set('a Merge waiting for a held branch', await session(mine, 'merge waiting', { mergeHeldAt: new Date() }));
  needed.set('a Commit on an open session', await session(mine, 'commit pending', { commitStatus: 'pending' }));
  needed.set('an import not finished', await session(mine, 'import', { importSourceCwd: '/tmp/imported', turnState: 'IN_FLIGHT' }));
  const importParked = await session(mine, 'import parked', { importSourceCwd: '/tmp/imported' });
  needed.set('an import not finished, parked', importParked);

  // Dormant: open, this runner's, and carrying only what is no reason.
  const dormant = new Map<string, string>();
  dormant.set('parked with nothing', await session(mine, 'parked'));
  dormant.set('interrupted', await session(mine, 'interrupted', { turnState: 'ABANDONED' }));
  dormant.set('a merged branch', await session(mine, 'merged', { mergeStatus: 'merged', commitStatus: 'committed' }));
  const decided = await session(mine, 'decided approval');
  await approval(decided, 'ALLOWED');
  dormant.set('a decided card with no reader', decided);
  const answered = await session(mine, 'answered turn');
  await turn(answered, 'ANSWERED');
  dormant.set('an answered turn', answered);
  const held = await session(mine, 'held turn');
  await turn(held, 'HELD');
  dormant.set('a turn being translated (the server holds it)', held);
  const remoteRun = await session(mine, 'remote subagent run');
  await subagentRun(mine, remoteRun, sibling.runnerId);
  dormant.set('a remote SubAgent run (it lives on its target runner)', remoteRun);
  const endedRun = await session(mine, 'ended subagent run');
  await db.subagentRun.update({ where: { id: (await subagentRun(mine, endedRun, null)).id }, data: { status: 'DONE' } });
  dormant.set('an ended SubAgent run', endedRun);

  // Needed state where the reclaim never looks.
  const released = await session(mine, 'released', { finishedAt: new Date(), runningBgJobs: ['job-9'], cancelRequestedAt: new Date() });
  const siblings = await session(sibling, 'sibling queued', { turnState: 'QUEUED', runningBgJobs: ['job-3'] });
  const strangers = await session(stranger, 'stranger queued', { turnState: 'QUEUED', runningBgJobs: ['job-4'] });

  const ids = (answer: { sessions: Array<{ sessionId: string }> }) => answer.sessions.map((row) => row.sessionId);
  const sorted = (list: Iterable<string>) => [...list].sort();
  const label = (list: readonly string[]) => {
    const names = new Map([...needed, ...dormant].map(([reason, id]) => [id, reason]));
    return sorted(list.map((id) => names.get(id) ?? id));
  };

  await t.test('scope=needed answers each reason of §3 and no dormant session, with its echo', async () => {
    const answer = await api.reclaim(mine.runner, 'claude', undefined, undefined, undefined, undefined, undefined, 'needed');
    assert.equal(answer.scope, 'needed');
    assert.deepEqual(label(ids(answer)), sorted(needed.keys()));
    for (const id of [...dormant.values(), released, siblings, strangers]) assert.equal(ids(answer).includes(id), false);
  });

  await t.test('scope=needed pages as the snapshot does', async () => {
    const pages: string[][] = [];
    let after: string | undefined;
    do {
      const page = await api.reclaim(mine.runner, 'claude', undefined, after, '4', undefined, undefined, 'needed');
      assert.equal(page.scope, 'needed', 'every page says it');
      assert.ok(page.sessions.length <= 4);
      pages.push(ids(page));
      after = page.nextAfter;
    } while (after);
    assert.equal(pages.length, Math.ceil(needed.size / 4));
    assert.deepEqual(pages.flat(), sorted(needed.values()), 'in id order, each once');
  });

  await t.test('without scope the snapshot is every open row, and says nothing of a scope', async () => {
    const answer = await api.reclaim(mine.runner, 'claude');
    assert.equal('scope' in answer, false);
    assert.deepEqual(sorted(ids(answer)), sorted([...needed.values(), ...dormant.values()]));
  });

  await t.test('ids= answers exactly the named open rows of the calling runner', async () => {
    // A dormant session stands for the two reasons only the runner knows: adopted jobs and a spool holding events.
    const adoptedJobs = dormant.get('parked with nothing')!;
    const spooled = dormant.get('interrupted')!;
    const queued = needed.get('a turn is queued')!;
    const named = [adoptedJobs, spooled, queued, released, siblings, strangers, randomUUID()];
    const answer = await api.reclaim(mine.runner, 'claude', undefined, undefined, '200', undefined, undefined, undefined, named.join(','));
    assert.deepEqual(sorted(ids(answer)), sorted([adoptedJobs, spooled, queued]));
    assert.equal('scope' in answer, false);
    assert.equal('nextAfter' in answer, false);

    // Paged the same way.
    const first = await api.reclaim(mine.runner, 'claude', undefined, undefined, '2', undefined, undefined, undefined, named.join(','));
    assert.equal(first.sessions.length, 2);
    const rest = await api.reclaim(mine.runner, 'claude', undefined, first.nextAfter, '2', undefined, undefined, undefined, named.join(','));
    assert.deepEqual([...ids(first), ...ids(rest)], sorted([adoptedJobs, spooled, queued]));
    assert.equal('nextAfter' in rest, false);

    // Another runner of the same account, and another account, are answered nothing of this one's.
    const theirs = await api.reclaim(sibling.runner, 'claude', undefined, undefined, undefined, undefined, undefined, undefined, named.join(','));
    assert.deepEqual(ids(theirs), [siblings]);
    const strangersAnswer = await api.reclaim(stranger.runner, 'claude', undefined, undefined, undefined, undefined, undefined, undefined, named.join(','));
    assert.deepEqual(ids(strangersAnswer), [strangers]);
  });
});
