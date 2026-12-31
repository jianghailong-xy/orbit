import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { COORDINATOR_UNAVAILABLE_CODE, ProjectsService } from './projects.service';

/**
 * `POST /projects/:id/coordinator/replace` — this project's next coordinator conversation.
 *
 * Until it existed, the only conversation Orbit would replace was one in Trash, so a person who
 * wanted a fresh coordinator had two ways to get one: keep talking into a conversation that was
 * over, or delete it — which starts a retention clock over the record of every decision the project
 * has made.
 *
 * Two things are asserted here and they pull in opposite directions. `coordinator` RESOLVES, and
 * has to go on resolving: it is the press behind every link to a coordinator, and a reader who
 * opened a conversation to read it must not be the reason the project has a second one. `replace`
 * is the other intent, and it ENDS things — a conversation that is still open is completed first,
 * because a project names exactly one coordinator and a bare pointer swap would leave a live one
 * being written to and no longer able to act.
 *
 * The store below is the rows all of it reads and writes through, rather than a stub per call: a
 * double that answered `created: true` without moving the pointer would pass a test written the
 * other way while the endpoint shipped as a session factory.
 */

const OWNER = '00000000-0000-7000-8000-000000000001';
const PROJECT = '00000000-0000-7000-8000-0000000000a1';
/** The conversation the project points at when each case starts. */
const STANDING = '00000000-0000-7000-8000-0000000000b1';
/** The one `sessions.create` hands back. A different id, which is what a replacement means. */
const OPENED = '00000000-0000-7000-8000-0000000000b2';
const HOME = '00000000-0000-7000-8000-0000000000c1';
/** Another of the owner's workspaces, for "start a new coordinator there". */
const ELSEWHERE = '00000000-0000-7000-8000-0000000000c2';

interface SessionRow {
  id: string;
  titleManagedByProject: boolean;
  workspaceId: string;
  deletedAt: Date | null;
  completedAt: Date | null;
  /** The legacy mirror of `completedAt`. A row written by an older binary carries only this one. */
  archivedAt: Date | null;
  /** The session folder it is filed in, of its workspace. */
  folderId?: string | null;
}

const COMPLETED_AT = new Date('2026-09-07T09:00:00.000Z');

function sessionRow(over: Partial<SessionRow> = {}): SessionRow {
  return {
    id: STANDING,
    titleManagedByProject: true,
    workspaceId: HOME,
    deletedAt: null,
    completedAt: null,
    archivedAt: null,
    ...over,
  };
}

function store(
  standing: SessionRow | null,
  workspaceUsable = true,
  elsewhere: { enabled: boolean; runnerId: string | null } = { enabled: true, runnerId: 'runner-2' },
) {
  const project = {
    id: PROJECT,
    ownerId: OWNER,
    title: 'Ship the coordinator',
    coordinatorSessionId: standing?.id ?? null,
    coordinatorWorkspaceId: HOME,
  };
  const sessions: SessionRow[] = standing ? [standing] : [];
  /** Every `data` object a write handed the project row, in order. */
  const writes: Array<Record<string, unknown>> = [];
  const created: Array<{ workspaceId: string; title: string }> = [];
  /** The watches rows, by observer and state: what the swap re-points. */
  const watches: Array<{ id: string; observer: string; state: string }> = [];

  const find = (id: string | null) => sessions.find((s) => s.id === id) ?? null;

  const prisma = {
    project: {
      findFirst: async ({ where }: any) => {
        if (where.id !== project.id || where.ownerId !== project.ownerId) return null;
        const session = find(project.coordinatorSessionId);
        return {
          ...project,
          owner: { user: { preferences: {} } },
          coordinatorSession: session
            ? {
                id: session.id,
                deletedAt: session.deletedAt,
                completedAt: session.completedAt,
                archivedAt: session.archivedAt,
                workspaceId: session.workspaceId,
                folderId: session.folderId ?? null,
              }
            : null,
        };
      },
      updateMany: async ({ where, data }: any) => {
        writes.push(data);
        if (where.id !== project.id || where.ownerId !== project.ownerId) return { count: 0 };
        // The compare-and-swap, honoured rather than assumed.
        if ('coordinatorSessionId' in where && project.coordinatorSessionId !== where.coordinatorSessionId) {
          return { count: 0 };
        }
        Object.assign(project, data);
        return { count: 1 };
      },
    },
    session: {
      updateMany: async ({ where, data }: any) => {
        const row = find(where.id);
        if (!row) return { count: 0 };
        if (
          where.titleManagedByProject !== undefined
          && row.titleManagedByProject !== where.titleManagedByProject
        ) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    workspace: {
      // `lastCoordinatorWorkspace`, with the conditions it really applies. `workspaceUsable`
      // stands in for the landing having been disabled or trashed since the binding.
      findFirst: async ({ where }: any) => {
        // The workspace a replacement names (`namedReplacementLanding`): usable unless a case says not.
        if (where.id === ELSEWHERE) return where.ownerId === OWNER ? { id: ELSEWHERE, ...elsewhere } : null;
        if (where.id !== HOME || where.ownerId !== OWNER || !workspaceUsable) return null;
        return { id: HOME };
      },
    },
    // What a successor's opening digest reads (coordinator-digest.ts): a project with nothing in it.
    projectAcceptanceCriterionDefinition: { findMany: async () => [] },
    projectRuling: { findMany: async () => [] },
    projectOpenItem: { findMany: async () => [] },
    task: { findMany: async () => [] },
    projectTaskStatusCount: { findMany: async () => [] },
    $transaction: async <T>(work: (tx: unknown) => Promise<T>): Promise<T> => work(prisma),
    // Rendered through the shared helper rather than read off `.strings`/`.values` here: a double
    // that parses Prisma's two calling conventions itself is how a spec comes to disagree with the
    // real client about what statement was issued.
    $queryRaw: async (...args: unknown[]) => {
      const { text, values: bound } = renderRawQuery(args);
      const values = bound as string[];
      if (text.includes('FROM "workspace"')) {
        return [HOME, ELSEWHERE].includes(values[0]) && values[1] === OWNER ? [{ id: values[0] }] : [];
      }
      if (text.includes('FROM "session"')) {
        // The rows the CAS locks, in the order it asked for them.
        return values.map((id) => find(id)).filter(Boolean).map((row) => ({ id: row!.id }));
      }
      if (text.includes('UPDATE "watch"')) {
        // The outgoing coordinator's live watches (ACTIVE, PAUSED), re-pointed at the successor.
        const [successor, outgoing] = values;
        const moved = watches.filter((w) => w.observer === outgoing && (w.state === 'ACTIVE' || w.state === 'PAUSED'));
        for (const w of moved) w.observer = successor;
        return moved.map((w) => ({ id: w.id, state: w.state }));
      }
      if (text.includes('UPDATE "session_wakeup_loop"') || text.includes('UPDATE "session_scheduled_wakeup"')) {
        // No case here holds a wakeup or a loop (coordinator-handoff-pending-work.pg.spec.ts moves them).
        return [];
      }
      if (text.includes('FROM "project"')) {
        return values[0] === project.id && values[1] === project.ownerId
          ? [{ coordinator_session_id: project.coordinatorSessionId, title: project.title }]
          : [];
      }
      throw new Error(`unexpected raw query: ${text}`);
    },
  };

  /** The engine, provider and model each created session was asked for (absent: the anchor's). */
  const picks: Array<{ engine?: string; provider?: string; model?: string; effort?: string }> = [];
  /** The folder each created session was filed in (`sessions.create`'s `folderId`), null for none. */
  const filedIn: Array<string | null> = [];
  /** Turns queued in a session after its opening: the owner's first message. */
  const turns: Array<{ sessionId: string; content: string; intent?: string; openedFirst: boolean }> = [];
  const refusesTurn = { on: false };
  /** A start `assertStartResolves` refuses, standing in for a pick with no credential. */
  const refusesStart = { engine: null as string | null };

  /** Every session this call ended, in order. */
  const completed: string[] = [];
  /** What each of those completions was asked, in the same order. */
  const completeOpts: Array<{ handingOver?: boolean } | undefined> = [];

  const sessionsService = {
    // The real `SessionsService.complete`: it writes `completed_at` and is a no-op on a row that
    // already carries one.
    complete: async (owner: string, sessionId: string, opts?: { handingOver?: boolean }) => {
      assert.equal(owner, OWNER);
      completed.push(sessionId);
      completeOpts.push(opts);
      const row = find(sessionId);
      if (row && row.completedAt == null) row.completedAt = new Date('2026-09-07T10:00:00.000Z');
      return { ok: true };
    },
    assertStartResolves: async (_owner: string, target: { engine?: string | null }) => {
      if (target.engine && target.engine === refusesStart.engine) throw new BadRequestException('provider is not configured');
    },
    create: async (
      _owner: string,
      dto: { workspaceId: string; title: string; engine?: string; provider?: string; model?: string; effort?: string; folderId?: string },
      opts?: { titleManagedByProject?: boolean },
    ) => {
      created.push({ workspaceId: dto.workspaceId, title: dto.title });
      filedIn.push(dto.folderId ?? null);
      picks.push({
        ...(dto.engine ? { engine: dto.engine } : {}),
        ...(dto.provider ? { provider: dto.provider } : {}),
        ...(dto.model ? { model: dto.model } : {}),
        ...(dto.effort ? { effort: dto.effort } : {}),
      });
      sessions.push(
        sessionRow({
          id: OPENED,
          titleManagedByProject: opts?.titleManagedByProject ?? false,
          workspaceId: dto.workspaceId,
        }),
      );
      return { id: OPENED };
    },
    createTurn: async (owner: string, sessionId: string, dto: { content: string; intent?: string }) => {
      assert.equal(owner, OWNER);
      if (refusesTurn.on) throw new ConflictException('session is not accepting turns');
      turns.push({ sessionId, content: dto.content, intent: dto.intent, openedFirst: find(sessionId) != null });
      return { ok: true };
    },
    remove: async () => assert.fail('no case here loses the coordinator race'),
  };

  const acceptance = { criteriaSummary: async () => ({ total: 0, passed: 0, lastRunAt: null, criteria: [] }) };
  const service = new ProjectsService(prisma as never, acceptance as never, sessionsService as never);
  return { service, project, sessions, writes, created, completed, completeOpts, watches, picks, refusesStart, turns, refusesTurn, filedIn };
}

async function thrown(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (e) {
    return e;
  }
  return assert.fail('expected this call to refuse');
}

// ── A conversation its owner finished ────────────────────────────────────────────────────────

test('a COMPLETED coordinator is replaced, in the workspace it already ran in', async () => {
  const { service, project, sessions, writes, created, completed } = store(
    sessionRow({ completedAt: COMPLETED_AT }),
  );

  const replaced = await service.coordinator(OWNER, PROJECT, undefined, 'replace');

  assert.deepEqual(replaced, { sessionId: OPENED, created: true, workspaceId: HOME, movedWatches: 0 });
  // §7.5: the SESSION is replaced; the workspace is not. A replacement that could land anywhere
  // else would be a migration wearing a replacement's name.
  assert.deepEqual(created, [{ workspaceId: HOME, title: 'Ship the coordinator' }]);
  assert.equal(project.coordinatorSessionId, OPENED);
  assert.equal(project.coordinatorWorkspaceId, HOME);
  assert.deepEqual(writes, [{ coordinatorSessionId: OPENED, coordinatorWorkspaceId: HOME }]);

  // The conversation left behind is left ALONE: already over, so nothing here ends it a second
  // time, and it stays out of Trash — it is the record of everything this project decided.
  assert.deepEqual(completed, []);
  const previous = sessions.find((s) => s.id === STANDING)!;
  assert.equal(previous.deletedAt, null);
  assert.equal(previous.completedAt, COMPLETED_AT);
  // What it does lose is the project's name — one project, one managed title.
  assert.equal(previous.titleManagedByProject, false);
});

// ── What the replacement runs on ────────────────────────────────────────────────────────────

test('a replace that names a model opens the new coordinator on it, not on the last one\'s', async () => {
  // The last coordinator's model may be why it is being replaced: a quota that resets in a day.
  const { service, project, completed, picks } = store(sessionRow());

  await service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, {
    engine: 'claude', provider: 'claude', model: 'claude-opus-5-5',
  });

  assert.deepEqual(picks, [{ engine: 'claude', provider: 'claude', model: 'claude-opus-5-5' }]);
  assert.deepEqual(completed, [STANDING]);
  assert.equal(project.coordinatorSessionId, OPENED);
});

test('a replace without a pick leaves the model to the previous coordinator\'s anchor', async () => {
  const { service, picks } = store(sessionRow());

  await service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, null);

  assert.deepEqual(picks, [{}]);
});

test('a replace carries the effort picked on the New Session page', async () => {
  const { service, picks } = store(sessionRow());

  await service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, {
    engine: 'claude', provider: 'claude', model: 'claude-opus-5-5', effort: 'high',
  });

  assert.deepEqual(picks, [{ engine: 'claude', provider: 'claude', model: 'claude-opus-5-5', effort: 'high' }]);
});

test('an effort that is not a string refuses before anything ends', async () => {
  const { service, project, completed } = store(sessionRow());

  const refusal = await thrown(() =>
    service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, { engine: 'claude', effort: 3 }));

  assert.ok(refusal instanceof BadRequestException);
  assert.deepEqual(completed, []);
  assert.equal(project.coordinatorSessionId, STANDING);
});

// ── Where it is filed ───────────────────────────────────────────────────────────────────────

test('a new coordinator in the same workspace is filed in the folder the last one was in', async () => {
  // Starting a new coordinator is not a reason to move the project's conversation out of the
  // folder its owner put it in.
  const FOLDER = '00000000-0000-7000-8000-0000000000d1';
  const { service, filedIn } = store(sessionRow({ folderId: FOLDER }));

  await service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, { engine: 'claude' }, 'Go on.');

  assert.deepEqual(filedIn, [FOLDER]);
});

test('a new coordinator in another workspace is filed in none: a folder belongs to its workspace', async () => {
  const { service, filedIn } = store(sessionRow({ folderId: '00000000-0000-7000-8000-0000000000d1' }));

  await service.coordinator(OWNER, PROJECT, ELSEWHERE, 'replace');

  assert.deepEqual(filedIn, [null]);
});

test('a last coordinator in no folder leaves the next one in none', async () => {
  const { service, filedIn } = store(sessionRow());

  await service.coordinator(OWNER, PROJECT, undefined, 'replace');

  assert.deepEqual(filedIn, [null]);
});

// ── The owner's first instruction ───────────────────────────────────────────────────────────

test('the owner\'s first message is queued as their own turn after the new coordinator\'s opening', async () => {
  // The opening is the platform's words (promptByOrbit); the owner's draft is theirs, so it is a
  // turn of its own, queued behind the opening, never pasted into it.
  const { service, project, turns } = store(sessionRow());

  const replaced = await service.coordinator(
    OWNER, PROJECT, undefined, 'replace', undefined, { engine: 'claude' }, '  Pick up the landing first.  ');

  assert.deepEqual(turns, [
    { sessionId: OPENED, content: 'Pick up the landing first.', intent: 'NEXT_TURN', openedFirst: true },
  ]);
  assert.equal(replaced.firstMessageQueued, true);
  assert.equal(project.coordinatorSessionId, OPENED);
});

test('a blank first message queues nothing and says nothing about it', async () => {
  const { service, turns } = store(sessionRow());

  const replaced = await service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, null, '   ');

  assert.deepEqual(turns, []);
  assert.equal('firstMessageQueued' in replaced, false);
});

test('a first message the new coordinator refuses is reported, and the swap stands', async () => {
  // By then the old coordinator is completed and the new one is the project's: undoing that over
  // one message would leave the project with neither.
  const { service, project, completed, refusesTurn } = store(sessionRow());
  refusesTurn.on = true;

  const replaced = await service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, null, 'Go on.');

  assert.equal(replaced.firstMessageQueued, false);
  assert.equal(replaced.sessionId, OPENED);
  assert.deepEqual(completed, [STANDING]);
  assert.equal(project.coordinatorSessionId, OPENED);
});

test('a pick that cannot start refuses before the open coordinator is completed', async () => {
  const { service, project, completed, created, refusesStart } = store(sessionRow());
  refusesStart.engine = 'codex';

  const refusal = await thrown(() =>
    service.coordinator(OWNER, PROJECT, undefined, 'replace', undefined, { engine: 'codex', provider: 'codex' }));

  assert.ok(refusal instanceof BadRequestException);
  assert.deepEqual(completed, []);
  assert.deepEqual(created, []);
  assert.equal(project.coordinatorSessionId, STANDING);
});

test('a row completed under the legacy mirror alone is just as finished', async () => {
  // `archived_at` is what a session completed by an older binary carries. Reading only
  // `completed_at` would answer "still open" about a conversation that has been over for months.
  // The visible cost of reading only `completed_at` is the line below: this call would END the
  // conversation again, enqueueing a second end intent against one that already had it.
  const { service, project, completed } = store(sessionRow({ archivedAt: COMPLETED_AT }));

  const replaced = await service.coordinator(OWNER, PROJECT, undefined, 'replace');

  assert.deepEqual(completed, []);
  assert.equal(replaced.created, true);
  assert.equal(project.coordinatorSessionId, OPENED);
});

// ── A conversation that is still going ───────────────────────────────────────────────────────

test('an OPEN coordinator is completed before the replacement takes its place', async () => {
  const { service, project, sessions, created, completed, completeOpts } = store(sessionRow());

  const replaced = await service.coordinator(OWNER, PROJECT, undefined, 'replace');

  // Ended, and ended THROUGH the session service rather than by writing `completed_at` here: the
  // completion is a runner-visible act (an end intent, a recycled process, a lifecycle event), and
  // a project that reached into the column would produce a conversation that looks finished to a
  // reader and is still running to everybody else.
  assert.deepEqual(completed, [STANDING]);
  assert.notEqual(sessions.find((s) => s.id === STANDING)!.completedAt, null);
  // A replacement that is no handoff ends it the way Complete does: its SubAgents and jobs stop with it
  // (a handoff's keeps them: coordinator-handoff.pg.spec.ts).
  assert.deepEqual(completeOpts, [{ handingOver: false }]);

  // Only then the replacement, and the pointer with it. A swap that left the old conversation open
  // would leave it being written to while it silently lost the authority to act on this project.
  assert.equal(replaced.created, true);
  assert.equal(project.coordinatorSessionId, OPENED);
  assert.deepEqual(created, [{ workspaceId: HOME, title: 'Ship the coordinator' }]);
});

test('a landing that refuses does not end the conversation it could not replace', async () => {
  // The workspace was disabled since the binding. The refusal is the one a replacement can still
  // meet — and it has to arrive with the project exactly as it was, or a press that could never
  // succeed costs the project the coordinator it had.
  const { service, project, sessions, created, completed, writes } = store(sessionRow(), false);

  const refused = await thrown(() => service.coordinator(OWNER, PROJECT, undefined, 'replace'));

  assert.ok(refused instanceof ConflictException);
  assert.equal((refused.getResponse() as Record<string, string>).code, COORDINATOR_UNAVAILABLE_CODE);
  assert.deepEqual(completed, []);
  assert.equal(sessions.find((s) => s.id === STANDING)!.completedAt, null);
  assert.deepEqual(created, []);
  assert.deepEqual(writes, []);
  assert.equal(project.coordinatorSessionId, STANDING);
});

// ── The door that must NOT replace ───────────────────────────────────────────────────────────

test('opening a completed coordinator hands back that same conversation', async () => {
  // The non-regression the separate route exists for. Every link to a coordinator presses this,
  // and a reader who opened a finished conversation to read it must not create the next one.
  const { service, project, created, writes } = store(sessionRow({ completedAt: COMPLETED_AT }));

  const opened = await service.coordinator(OWNER, PROJECT);

  assert.deepEqual(opened, { sessionId: STANDING, created: false, workspaceId: HOME, movedWatches: 0 });
  assert.deepEqual(created, []);
  assert.deepEqual(writes, []);
  assert.equal(project.coordinatorSessionId, STANDING);
});

test('a project whose conversation is gone still gets one from either press', async () => {
  // `replace` asked of a pointer that leads nowhere is the TRASHED card's Start button arriving a
  // moment late. There is nothing to refuse — the replacement it asked for is what an open does
  // here anyway — so it opens rather than inventing a second rule about a conversation that is
  // already gone.
  const { service, project } = store(sessionRow({ deletedAt: new Date('2026-09-06T00:00:00.000Z') }));

  const replaced = await service.coordinator(OWNER, PROJECT, undefined, 'replace');

  assert.equal(replaced.created, true);
  assert.equal(project.coordinatorSessionId, OPENED);
});

// ── Starting the next one somewhere else ─────────────────────────────────────────────────────

test('a replacement that names another workspace opens there, and the project goes with it', async () => {
  const { service, project, sessions, writes, created, completed } = store(sessionRow());

  const replaced = await service.coordinator(OWNER, PROJECT, ELSEWHERE, 'replace');

  assert.deepEqual(replaced, { sessionId: OPENED, created: true, workspaceId: ELSEWHERE, movedWatches: 0 });
  // The outgoing conversation is completed where it is; it does not move.
  assert.deepEqual(completed, [STANDING]);
  assert.equal(sessions.find((s) => s.id === STANDING)!.workspaceId, HOME);
  // The new one opens in the named workspace, and ONE write records both pointers, so the guard
  // (0126) never sees a project naming one place and coordinated from another.
  assert.deepEqual(created, [{ workspaceId: ELSEWHERE, title: 'Ship the coordinator' }]);
  assert.deepEqual(writes, [{ coordinatorSessionId: OPENED, coordinatorWorkspaceId: ELSEWHERE }]);
  assert.equal(project.coordinatorWorkspaceId, ELSEWHERE);
});

test('a dead landing is no refusal when the replacement names somewhere that works', async () => {
  // The Unavailable card's way out: its workspace was disabled, and the owner starts the next
  // coordinator elsewhere instead of rebinding first.
  const { service, project, completed } = store(sessionRow(), false);

  const replaced = await service.coordinator(OWNER, PROJECT, ELSEWHERE, 'replace');

  assert.equal(replaced.workspaceId, ELSEWHERE);
  assert.deepEqual(completed, [STANDING]);
  assert.equal(project.coordinatorSessionId, OPENED);
  assert.equal(project.coordinatorWorkspaceId, ELSEWHERE);
});

test('opening, as opposed to replacing, still refuses another workspace', async () => {
  const { service, project, created, writes } = store(sessionRow());

  const refused = await thrown(() => service.coordinator(OWNER, PROJECT, ELSEWHERE));

  assert.ok(refused instanceof ConflictException);
  assert.deepEqual(created, []);
  assert.deepEqual(writes, []);
  assert.equal(project.coordinatorWorkspaceId, HOME);
});

test('a replacement named somewhere that cannot take it refuses before ending anything', async () => {
  for (const [elsewhere, message] of [
    [{ enabled: false, runnerId: 'runner-2' }, 'This workspace is disabled.'],
    [{ enabled: true, runnerId: null }, 'This workspace has no runner.'],
  ] as const) {
    const { service, project, completed, created, writes } = store(sessionRow(), true, elsewhere);

    const refused = await thrown(() => service.coordinator(OWNER, PROJECT, ELSEWHERE, 'replace'));

    assert.ok(refused instanceof ConflictException);
    assert.equal((refused as ConflictException).message, message);
    assert.deepEqual(completed, [], 'the standing conversation is not ended for a press that cannot open its replacement');
    assert.deepEqual(created, []);
    assert.deepEqual(writes, []);
    assert.equal(project.coordinatorSessionId, STANDING);
  }
});

// ── The waits the outgoing coordinator set ───────────────────────────────────────────────────

test('a replacement answers how many of the outgoing coordinator\'s live waits it moved, PAUSED included', async () => {
  const { service, watches } = store(sessionRow());
  watches.push(
    { id: 'w1', observer: STANDING, state: 'ACTIVE' },
    { id: 'w2', observer: STANDING, state: 'MATCHED' },
    { id: 'w3', observer: 'someone-else', state: 'ACTIVE' },
    { id: 'w4', observer: STANDING, state: 'PAUSED' },
  );

  const replaced = await service.coordinator(OWNER, PROJECT, undefined, 'replace');

  assert.equal(replaced.movedWatches, 2);
  assert.deepEqual(watches.map((w) => w.observer), [OPENED, STANDING, 'someone-else', OPENED]);
  assert.equal(watches[3].state, 'PAUSED');
});
