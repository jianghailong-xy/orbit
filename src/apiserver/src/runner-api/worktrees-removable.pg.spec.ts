/**
 * The runner's `POST sessions/worktrees-removable` against a real, fully migrated PostgreSQL: the
 * three answers it gives about a checkout: `removable`, `resumable` and `ended`. Held to:
 *
 *   (1) a session at rest on this runner that a message would resume is resumable, and is not removable:
 *       awaiting input, interrupted, or ended (failed, cancelled, succeeded) but not Completed. Of those only
 *       the ones that are over are `ended` too, whose checkouts the runner takes before the others, by the same
 *       rule: awaiting input, interrupted, a retry armed, moved and parked are not;
 *   (2) a session on its way to an engine, or being ended, is neither: it is kept, and not resumable;
 *   (3) so is one no runner holds or another runner holds. One ended in a way a resume refuses is kept and not
 *       resumable either, but it is `ended`: nothing would ever judge its checkout otherwise;
 *   (4) what is no longer a session's (Completed, in Trash, moved away, another account's, gone, not
 *       a session id at all) stays removable and is never resumable, and another account's row says
 *       nothing about itself in either list.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/worktrees-removable.pg.spec.ts
 *
 * Not destructive: every row belongs to an owner this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PrismaClient, RunnerStatus } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { fixtureFacts } from '../test-support/session-word';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { RunnerApiController } from './runner-api.controller';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

test('worktrees-removable: what is kept, and what of that is resumable', {
  skip: !URL, concurrency: 1, timeout: 120_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const account = async (name: string) => {
    const user = await prisma.user.create({
      data: { email: `worktrees-${name}-${RUN}@orbit.test`, passwordHash: 'x', name },
    });
    return user.id;
  };
  const ownerId = await account('owner');
  const strangerId = await account('stranger');
  const machine = async (name: string, owner: string) =>
    (
      await prisma.runner.create({
        data: {
          ownerId: owner,
          name: `${name}-${RUN}`,
          tokenHash: `${name}-${RUN}`,
          status: RunnerStatus.ONLINE,
        },
      })
    ).id;
  const runnerId = await machine('here', ownerId);
  const otherRunnerId = await machine('elsewhere', ownerId);
  const strangerRunnerId = await machine('stranger', strangerId);

  const session = async (
    title: string,
    columns: Record<string, unknown>,
    owner: string = ownerId,
    assigned: string | null = runnerId,
  ) =>
    (
      await prisma.session.create({
        data: {
          title: `${title} ${RUN}`,
          prompt: title,
          ownerId: owner,
          creatorId: owner,
          assignedRunnerId: assigned,
          startedAt: new Date(),
          numTurns: 1,
          runtimeSessionId: randomUUID(),
          branch: `orbit/${title.replace(/\W+/g, '-')}-${RUN}`,
          ...fixtureFacts(columns),
        } as never,
      })
    ).id;

  const controller = new RunnerApiController(
    prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never,
  );
  const ask = (ids: string[], asker: { id: string; ownerId?: string } = { id: runnerId, ownerId }) =>
    controller.worktreesRemovable(asker, { ids });
  const named = (answer: { resumable?: { id: string; branch: string }[] }) =>
    (answer.resumable ?? []).map((r) => r.id).sort();
  const over = (answer: { ended?: { id: string; branch: string | null }[] }) =>
    (answer.ended ?? []).map((r) => r.id).sort();

  await t.test('(1) at rest here, a message resumes it: resumable, and kept', async () => {
    const atRest = {
      awaiting: await session('awaiting input', { status: RunStatus.AWAITING_INPUT }),
      interrupted: await session('interrupted', { status: RunStatus.INTERRUPTED }),
      failed: await session('failed', { status: RunStatus.FAILED }),
      cancelled: await session('parked', { status: RunStatus.CANCELLED, endReason: 'idle' }),
      succeeded: await session('succeeded', { status: RunStatus.SUCCEEDED }),
      // Asked by a runner the row reads as stale: the asker is plainly online.
      awaitingNoContext: await session('awaiting, no thread yet', {
        status: RunStatus.AWAITING_INPUT, runtimeSessionId: null,
      }),
    };
    const ids = Object.values(atRest);
    const answer = await ask(ids);
    assert.deepEqual(answer.removable, []);
    assert.deepEqual(named(answer), [...ids].sort());
    // Each with the branch it comes back on, which is the one thing the runner cannot read off the checkout.
    const failed = (answer.resumable ?? []).find((r) => r.id === atRest.failed);
    assert.equal(failed?.branch, `orbit/failed-${RUN}`);
    // Waiting for a person, or put aside by an older server's park, is not over.
    assert.deepEqual(over(answer), [atRest.failed, atRest.succeeded].sort());
  });

  await t.test('(1b) over: an explicit end or a finished run, never a session still waiting for something', async () => {
    const ended = {
      user: await session('ended by its user', { status: RunStatus.CANCELLED, endReason: 'ended' }),
      stopped: await session('stopped', { status: RunStatus.CANCELLED, endReason: 'cancelled' }),
      taskGone: await session('task cancelled', { status: RunStatus.CANCELLED, endReason: 'task_cancelled' }),
      // The two probes of 2026-12-18: FAILED, no end reason, not Completed, no retry left.
      failedProbe: await session('failed probe', {
        status: RunStatus.FAILED, endReason: null, completedAt: null, retryAt: null,
      }),
    };
    const waiting = [
      await session('waiting for a person', { status: RunStatus.AWAITING_INPUT }),
      await session('turn interrupted', { status: RunStatus.INTERRUPTED }),
      await session('retry armed', { status: RunStatus.FAILED, retryAt: new Date(Date.now() + 60_000) }),
      await session('moved here', { status: RunStatus.CANCELLED, endReason: 'moved' }),
      await session('at work', { status: RunStatus.RUNNING }),
      await session('end asked, still held', {
        status: RunStatus.AWAITING_INPUT, endReason: 'ended', cancelRequestedAt: new Date(),
      }),
    ];
    const answer = await ask([...Object.values(ended), ...waiting]);
    // Not removable: that answer also frees the uploads and transcripts a message to one of these would need.
    assert.deepEqual(answer.removable, []);
    assert.deepEqual(over(answer), Object.values(ended).sort());
    assert.equal(answer.ended?.find((r) => r.id === ended.failedProbe)?.branch, `orbit/failed-probe-${RUN}`);
    // A runner that predates `ended` goes on reading them where it always did.
    for (const id of Object.values(ended)) assert.ok(named(answer).includes(id));
    // Another runner has no say in it, and a branchless checkout is named with no branch.
    const branchless = await session('no branch, ended', { status: RunStatus.CANCELLED, endReason: 'ended', branch: null });
    assert.deepEqual((await ask([branchless])).ended, [{ id: branchless, branch: null }]);
    assert.deepEqual(await ask([branchless], { id: otherRunnerId, ownerId }), { removable: [branchless], resumable: [], ended: [] });
  });

  await t.test('(2) on its way to an engine or being ended: kept, not resumable', async () => {
    const ids = [
      await session('queued', { status: RunStatus.PENDING }),
      await session('running', { status: RunStatus.RUNNING }),
      await session('being ended', { status: RunStatus.AWAITING_INPUT, cancelRequestedAt: new Date() }),
    ];
    const answer = await ask(ids);
    assert.deepEqual(answer.removable, []);
    assert.deepEqual(answer.resumable, []);
    assert.deepEqual(answer.ended, []);
  });

  await t.test('(3) a resume it would refuse, or not this runner’s to answer for: kept, not resumable', async () => {
    const refused = [
      await session('never started', { status: RunStatus.FAILED, startedAt: null }),
      await session('turns but no thread', { status: RunStatus.FAILED, runtimeSessionId: null }),
    ];
    const answer = await ask(refused);
    assert.deepEqual(answer.removable, []);
    assert.deepEqual(answer.resumable, []);
    assert.deepEqual(over(answer), [...refused].sort(), 'over, so the runner may judge its checkout');

    const unassigned = await session('no runner holds it', { status: RunStatus.AWAITING_INPUT }, ownerId, null);
    const unheld = await ask([unassigned]);
    assert.deepEqual(unheld.removable, [], 'kept, as it always was');
    assert.deepEqual(unheld.resumable, []);
    assert.deepEqual((await ask([await session('ended, no runner', {
      status: RunStatus.CANCELLED, endReason: 'ended',
    }, ownerId, null)])).ended, []);

    // A session that runs in the shared directory has no branch to come back on.
    const shared = await ask([await session('no branch', { status: RunStatus.AWAITING_INPUT, branch: null })]);
    assert.deepEqual(shared.removable, []);
    assert.deepEqual(shared.resumable, []);
  });

  await t.test('(4) no longer a session’s: removable as ever, and never resumable', async () => {
    const leftover = [
      await session('completed', { status: RunStatus.AWAITING_INPUT, completedAt: new Date() }),
      await session('archived', { status: RunStatus.FAILED, archivedAt: new Date() }),
      await session('in trash', { status: RunStatus.AWAITING_INPUT, deletedAt: new Date() }),
      await session('moved to another runner', { status: RunStatus.AWAITING_INPUT }, ownerId, otherRunnerId),
      await session('another account’s', { status: RunStatus.AWAITING_INPUT }, strangerId, strangerRunnerId),
      randomUUID(),
      'not-a-uuid',
    ];
    const answer = await ask(leftover);
    assert.deepEqual(answer.removable, leftover);
    assert.deepEqual(answer.resumable, []);
    assert.deepEqual(answer.ended, []);
  });

  await t.test('a runner reads only its own answer about the same row', async () => {
    const id = await session('here', { status: RunStatus.AWAITING_INPUT });
    assert.deepEqual(await ask([id]), { removable: [], resumable: [{ id, branch: `orbit/here-${RUN}` }], ended: [] });
    assert.deepEqual(await ask([id], { id: otherRunnerId, ownerId }), { removable: [id], resumable: [], ended: [] });
  });

  await t.test('nothing asked about, nothing answered', async () => {
    assert.deepEqual(await ask([]), { removable: [], resumable: [], ended: [] });
  });

  await t.test('(5) detached LANDING_VERIFIER and POLICY_GATE sessions become removable once done', async () => {
    const project = await prisma.project.create({
      data: { ownerId, title: `landing-gc-${RUN}` },
    });
    const codebase = await prisma.projectCodebase.create({
      data: {
        projectId: project.id,
        ownerId,
        canonicalRepoUrl: `https://example.test/landing-${RUN}`,
        upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main',
        refAuthority: 'REMOTE',
      },
    });
    let seq = 0;
    const mkCandidate = async (state: 'VERIFYING' | 'AWAITING_OWNER' | 'LANDED', policySessionId: string) => {
      await prisma.projectLandingCandidate.create({
        data: {
          projectId: project.id,
          ownerId,
          codebaseId: codebase.id,
          landingId: randomUUID(),
          serialKey: `sk-${state}-${++seq}-${RUN}`,
          policyRevision: 1,
          upstreamRef: 'refs/heads/main',
          state,
          policySessionId,
          ...(state === 'LANDED' ? { settledAt: new Date() } : {}),
        },
      });
    };

    const verifierRunning = await session('verifier running', {
      status: RunStatus.RUNNING, branch: null, openedBy: 'LANDING_VERIFIER',
    });
    const verifierQueued = await session('verifier queued', {
      status: RunStatus.PENDING, branch: null, startedAt: null, openedBy: 'LANDING_VERIFIER',
    });
    const verifierIdle = await session('verifier idle', {
      status: RunStatus.AWAITING_INPUT, branch: null, openedBy: 'LANDING_VERIFIER',
    });
    const verifierFailed = await session('verifier failed', {
      status: RunStatus.FAILED, branch: null, openedBy: 'LANDING_VERIFIER',
    });

    const gateVerifying = await session('gate verifying', {
      status: RunStatus.AWAITING_INPUT, branch: null, openedBy: 'POLICY_GATE',
    });
    await mkCandidate('VERIFYING', gateVerifying);

    const gateAwaitingOwner = await session('gate awaiting owner', {
      status: RunStatus.AWAITING_INPUT, branch: null, openedBy: 'POLICY_GATE',
    });
    await mkCandidate('AWAITING_OWNER', gateAwaitingOwner);

    const gateLanded = await session('gate landed', {
      status: RunStatus.AWAITING_INPUT, branch: null, openedBy: 'POLICY_GATE',
    });
    await mkCandidate('LANDED', gateLanded);

    const gateReplaced = await session('gate replaced', {
      status: RunStatus.AWAITING_INPUT, branch: null, openedBy: 'POLICY_GATE',
    });

    const gateStillInFlight = await session('gate finishing turn', {
      status: RunStatus.RUNNING, branch: null, openedBy: 'POLICY_GATE',
    });
    await mkCandidate('AWAITING_OWNER', gateStillInFlight);

    // As recordVerdict leaves it once its runner released it, and one released before its candidate was judged.
    const gateEnded = await session('gate ended', {
      status: RunStatus.CANCELLED, endReason: 'ended', branch: null, openedBy: 'POLICY_GATE',
    });
    await mkCandidate('AWAITING_OWNER', gateEnded);
    const gateReleasedUnjudged = await session('gate released, unjudged', {
      status: RunStatus.FAILED, branch: null, openedBy: 'POLICY_GATE',
    });
    await mkCandidate('VERIFYING', gateReleasedUnjudged);

    const answer = await ask([
      verifierRunning,
      verifierQueued,
      verifierIdle,
      verifierFailed,
      gateVerifying,
      gateAwaitingOwner,
      gateLanded,
      gateReplaced,
      gateStillInFlight,
      gateEnded,
      gateReleasedUnjudged,
    ]);
    assert.deepEqual(
      [...answer.removable].sort(),
      [verifierIdle, verifierFailed, gateAwaitingOwner, gateLanded, gateReplaced, gateEnded].sort(),
    );
    assert.deepEqual(answer.resumable, []);
    assert.deepEqual(answer.ended, []);
  });
});
