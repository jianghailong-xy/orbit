import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { LOCK_LINK_CALL_SESSIONS } from '../deadlock/lock-order-fixture';
import { LOCK_ORDER, LOCK_ORDER_COMPATIBLE, LOCK_ORDER_EXCEPTIONS, orderedIds } from './lock-order';

const read = (rel: string) => readFileSync(path.resolve(__dirname, '../..', rel), 'utf8');

const tasksService = read('src/tasks/tasks.service.ts');
const taskListsService = read('src/task-lists/task-lists.service.ts');
// The pause projector writes `task` rows from its own file, so it is scanned too. It is the one
// Task writer outside the two services, and a file the scan cannot see is a write that can acquire
// a rank without anybody stating the plan for it — which is the whole content of this inventory.
const pauseProjector = read('src/task-lists/task-list-pause-projector.service.ts');
const runnerApi = read('src/runner-api/runner-api.controller.ts');
const workspacesService = read('src/workspaces/workspaces.service.ts');
const dispatchBoundary = read('prisma/migrations/0122_project_dispatch_boundary/migration.sql');
const acceptanceRun = read('prisma/migrations/0127_project_acceptance_run/migration.sql');
const acceptanceOnly = read('prisma/migrations/0182_project_done_gate_acceptance_only/migration.sql');
// 0132 is where `task_dependency_dispatch_touch` was dropped; found by number, because the rest of
// what that migration installed went with 2341.
const touchRemoval = read(`prisma/migrations/${readdirSync(path.resolve(__dirname, '../../prisma/migrations'))
  .find((name) => name.startsWith('0132_'))}/migration.sql`);
const dispatchEpoch = read('prisma/migrations/0137_task_run_request_receipt/migration.sql');

/**
 * Every statement in this repo that writes a `task` or `task_dependency` row, and what each one
 * does about the canonical lock order.
 *
 * This is the list the acceptance criteria calls a static inventory, and it is checked BOTH ways:
 * the scan below finds every write statement in the two services and fails on one that is not
 * here, and each entry's `holds` strings are asserted to appear in the method they claim to be in.
 * So a new Task write cannot be added without stating its lock plan, and a plan cannot be deleted
 * without the entry that names it going red.
 *
 * `holds` is what the method takes ahead of its writes; `note` is why that is the right set.
 */
const TASK_WRITE_SOURCES: ReadonlyArray<{
  file: 'tasks.service.ts' | 'task-lists.service.ts' | 'task-list-pause-projector.service.ts';
  method: string;
  statements: string[];
  holds: string[];
  note: string;
}> = [
  {
    file: 'tasks.service.ts',
    method: 'linkSupersededBy',
    statements: ['UPDATE "task"'],
    holds: ['await this.lockTaskForSupersessionWrite(tx, ownerId, predecessorId);'],
    note:
      'The predecessor\'s retirement, reached from `create` and from `update`. Its own rank-50 lock ' +
      'is NOWAIT rather than blocking, which is the one place in this inventory where a lock is ' +
      'declined rather than waited for: the caller already holds the project (rank 40), so waiting ' +
      'here for a dispatch that holds the task and wants the project would be the cycle. Ranks 10 ' +
      'and 40 are taken by both callers before this runs.',
  },
  {
    file: 'tasks.service.ts',
    method: 'create',
    statements: ['task.create', 'taskDependency.createMany'],
    holds: [
      'await lockTaskLists(tx, [dto.listId]);',
      'await this.preLockCreatorSessions(tx, ownerId, [sessionId], [dto.supersedesTaskId]);',
      'if (dto.supersedesTaskId && dto.projectId) {',
      'await this.refenceProjectScope(',
    ],
    note:
      'One INSERT, and it is inside the transaction now even when the create names no link — the ' +
      'unlocked `task.create` fallback is gone. Rank 10 only when it links (a plain create must ' +
      'not queue behind a DAG rewrite); 20 and 30 always, ahead of the INSERT whose foreign keys ' +
      'would otherwise take them mid-write, and rank 30 covers the PREDECESSOR\'s creator Session ' +
      'too when this create retires one, because that is a second `task` row this transaction ' +
      'writes. Rank 40 only in that same case: a plain create needs none, because the only `task` ' +
      'row it holds when project_acceptance_task_fact takes the project is one no other ' +
      'transaction can see, so it can never be the holding side of a project/task inversion — but ' +
      'the predecessor IS visible, so a supersession takes the project first.' +
      ' Unit L3 adds one more taker at that same rank 40, in the same mode and the same UUID order: the effect-time scope fence, which re-locks and re-reads the project a coordinator write was admitted under so a rotation cannot commit inside the window between the decision and the row. Same rank, same mode, no new edge.' +
      ' Unit L4 widens that one pass to every project the plan was ADMITTED against — the target, the scope a declared crossing derives its authority from, and the far end of every cross-project edge — and adds rank 15 (workspace, model_provider) ahead of the lists, because a plan is refused when its assignee is deleted or its provider disabled and both of those are non-key updates the FK lock does not conflict with.',
  },
  {
    file: 'tasks.service.ts',
    // Unit L7 split the public entry point from the pass that writes: `createMany` and
    // `previewPlan` both call `createManyPass`, which is where the locks and the rows are. The
    // inventory names the writer, not the name a caller types.
    method: 'createManyPass',
    statements: ['task.create', 'taskDependency.createMany'],
    holds: [
      'await this.lockDependencyGraph(tx, ownerId);',
      'lockTaskLists(tx, items.map((item) => item.listId))',
      'await this.preLockCreatorSessions(',
      'items.map((item) => item.supersedesTaskId),',
      'tx, ownerId, creatorSessionId, scopeWorld, scopeFences,',
      'await this.lockPlanExecutionIdentity(',
    ],
    note:
      'Rank 10 unconditionally: a batch writes several `task` rows in item order, which is not an ' +
      'order any other writer shares. Then 20 and 30, once for the whole batch — rank 30 over the ' +
      'creating Session AND every predecessor this batch retires, in one ordered statement.' +
      ' Unit L3 adds one more taker at that same rank 40, in the same mode and the same UUID order: the effect-time scope fence, which re-locks and re-reads the project a coordinator write was admitted under so a rotation cannot commit inside the window between the decision and the row. Same rank, same mode, no new edge.',
  },
  {
    file: 'tasks.service.ts',
    method: 'applyOneMoveUnderLocks',
    statements: ['task.updateMany'],
    holds: [
      'await this.lockDependencyGraph(tx, ownerId);',
      'const projectIds = orderedIds([from, to]);',
      'FOR UPDATE NOWAIT`;',
      'const row = await this.handoffs.lockMoveForConfirmation(tx, ownerId, handoffId, now);',
    ],
    note:
      'Unit L4: the account owner\'s confirmation of a MOVE_TASK, which moves one task, under the ' +
      'locks `applyMoves` took (a batch takes every task in one sorted NOWAIT statement and every ' +
      'request row in one sorted statement before the first move). The order ' +
      'the owner\'s own move in `update` takes, plus the request row: rank 10 (the move re-judges ' +
      'and rewrites the task\'s place in a hierarchy), both projects at rank 40 in one sorted ' +
      'statement, the task NOWAIT at rank 50 for the reason `linkSupersededBy` gives, and the ' +
      'project_handoff_approval row at rank 60. The task row is written once and its creator ' +
      'Session is not a column it changes, so rank 30 is not reached; 0130\'s project lock-order ' +
      'trigger then re-takes both projects this transaction already holds.',
  },
  {
    file: 'tasks.service.ts',
    method: 'update',
    statements: [
      'task.update',
      'UPDATE "task"',
      'task.update',
      'taskDependency.deleteMany',
      'taskDependency.createMany',
    ],
    holds: [
      'if (restructures) await this.lockDependencyGraph(tx, ownerId);',
      'await lockTaskLists(tx, [dto.listId]);',
      'if (rewritesTaskRow) await this.preLockCreatorSessions(tx, ownerId, [], [id]);',
      'const acceptanceProjects = touchesAcceptanceFacts || supersession',
      'tx, ownerId, actingSessionId, scopeWorld, [scopeFence], acceptanceProjects,',
    ],
    note:
      'The only Task write that can need all four ranks, and each is conditional on the write ' +
      'actually reaching that relation: 10 when it restructures, 20 when it re-files, 30 when it ' +
      'writes the task row twice (a supersession, which is its own statement beside task.update), ' +
      '40 when it names a column project_acceptance_task_fact_update is declared over. The verdict ' +
      'path still locks verifier and subject together at rank 50; since 2026-09-02 it writes only ' +
      'the verifier row, and the subject is settled after commit by the aggregation recompute.' +
      ' Unit L3 adds one more taker at that same rank 40, in the same mode and the same UUID order: the effect-time scope fence, which re-locks and re-reads the project a coordinator write was admitted under so a rotation cannot commit inside the window between the decision and the row. Same rank, same mode, no new edge. An agent edit inside a project therefore takes the ' +
      'transaction branch it used to skip: a fence outside the transaction it fences is one the ' +
      'rotation can commit past.',
  },
  {
    file: 'tasks.service.ts',
    method: 'dispatchStalledListForemen',
    statements: ['task.create'],
    holds: ['SELECT pg_try_advisory_xact_lock(hashtextextended(${foremanLock(list.id)}, 0)) AS "turn"`;'],
    note:
      'A bare INSERT with no creator Session and no links: the new row is invisible to everyone ' +
      'else, which is the same argument as create\'s rank-40 case, so it takes no rank of its own. ' +
      'Ahead of it, the list\'s foreman advisory lock, which nothing else takes and nothing waits ' +
      'for (a sweep that finds it taken files nothing), so two sweeps on two apiserver processes ' +
      'file one foreman: no row is locked and no edge into the order is added.',
  },
  {
    file: 'tasks.service.ts',
    method: 'applyDag',
    statements: ['taskDependency.deleteMany', 'taskDependency.createMany'],
    holds: ['await this.lockDependencyGraph(tx, ownerId);'],
    note:
      'The owner graph mutex (ranks 10 and 12) and nothing else since 0132. A restructure writes only edges, and an edge write no ' +
      'longer re-writes its dependent Task, so there is no second write of a task row to ' +
      're-check task_creator_session_id_fkey against and no creator Session to pre-lock. Its ' +
      'statement triggers advance the dependents\' task_dispatch_epoch rows, at rank 70.',
  },
  {
    file: 'tasks.service.ts',
    method: 'addDependency',
    statements: ['taskDependency.create'],
    holds: ['await this.lockDependencyGraph(tx, ownerId);'],
    note: 'The mutex (ranks 10 and 12) for the cycle check. The INSERT itself advances the dispatch epoch at rank 70.',
  },
  {
    file: 'tasks.service.ts',
    method: 'removeDependency',
    statements: ['taskDependency.deleteMany'],
    holds: ['await this.lockDependencyGraph(tx, ownerId);'],
    note: 'The DELETE advances the same dispatch epoch row as the INSERT, so it takes the same locks.',
  },
  {
    file: 'tasks.service.ts',
    method: 'deleteAndStopRuns',
    statements: ['task.deleteMany'],
    holds: [
      'await this.lockDependencyGraph(tx, ownerId);',
      'FROM "session"',
      'FOR NO KEY UPDATE`;',
      'FOR UPDATE`;',
    ],
    note:
      'The order\'s one declared exception (LOCK_ORDER_EXCEPTIONS): the task lock has to precede ' +
      'the run scan, so the cascade\'s `session` write is a rank-30 lock taken from inside rank 50. ' +
      'The attached runs are pre-locked at rank 30 and the projects at rank 40 so the ordinary ' +
      'case is in order, and rank 10 keeps any other Task write out of the race entirely.',
  },
  {
    file: 'tasks.service.ts',
    method: 'consumeRunAt',
    statements: ['task.updateMany'],
    holds: [],
    note:
      'One row, one statement, and `run_at` is in no trigger\'s column list — no project lock, no ' +
      'session lock, nothing to order. A conditional CAS on the row it names.',
  },
  {
    file: 'tasks.service.ts',
    method: 'clearFailedForRetry',
    statements: ['task.updateMany'],
    holds: [],
    note:
      'RESIDUAL. One row, one statement, but it writes `status`, so an AFTER trigger takes the ' +
      'project FOR NO KEY UPDATE while the row is held — the project/task inversion documented in ' +
      'docs/postgres-lock-order.md §6. Left as a single statement deliberately: the inversion is ' +
      'not resolvable from this side, and wrapping four of the fifteen single-statement status ' +
      'writers in transactions would buy the appearance of coverage rather than the property.',
  },
  {
    file: 'tasks.service.ts',
    method: 'batchAssign',
    statements: ['task.updateMany'],
    holds: ['await this.lockDependencyGraph(tx, ownerId);'],
    note:
      'A multi-row `task` write, so rank 10 (I1). `assignee_id` is in no trigger\'s column list, so ' +
      'there is no project or session lock to order after it.',
  },
  {
    file: 'task-lists.service.ts',
    method: 'remove',
    statements: ['task.updateMany'],
    holds: ['await lockOwnerTaskGraph(tx, ownerId);'],
    note:
      'Two multi-row `task` writes — the disarm, and the Task.listId SET NULL the delete cascades ' +
      '— so rank 10, and both inside one transaction.',
  },
  {
    file: 'task-list-pause-projector.service.ts',
    method: 'sweepChunk',
    statements: ['UPDATE "task"'],
    holds: ['await lockOwnerTaskGraph(tx, head.own);'],
    note:
      'One keyset page of one list, so a multi-row `task` write and rank 10 (I1) — the same rank a ' +
      'pause took when it wrote every task in its own request transaction, now taken for at most ' +
      '2,000 rows at a time so the same-owner request behind it waits for a page instead of a sweep. ' +
      'The rows are taken in ascending id order, the order `batchAssign` also takes more than one. ' +
      'The decision is read under this lock and the UPDATE is guarded on `dispatch_hold <> target`, ' +
      'so a page that lost a race rewrites nothing. `task_list` is deliberately NOT locked here: ' +
      'FOR UPDATE on it is what a PATCH needs at rank 20, and holding it for a page would be the ' +
      'convoy this unit exists to remove, moved to the background — the watermark UPDATE at rank 20 ' +
      'runs only on the page that completes a pass, which is why it is ordered after rank 10 and ' +
      'not before it.',
  },
];

/** The statements the scan below counts as a Task write. */
const TASK_WRITE =
  /\b(?:tx|db|this\.prisma|prisma)\.(task|taskDependency)\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\b|UPDATE\s+"task"|DELETE\s+FROM\s+"task"|INSERT\s+INTO\s+"task"/;
const METHOD = /^ {2}(?:private |protected |public |static )*(?:async )?([A-Za-z0-9_]+)\s*\(/;
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'constructor']);

/**
 * Every Task write statement in one file, paired with the class method it sits in.
 *
 * Comment lines are skipped before the match. The comments in these files NAME the statements they
 * are about — "`tx.task.update` below takes the same row" — and counting those as writes would ask
 * the inventory to carry a lock plan for a sentence.
 */
function scanTaskWrites(source: string): Array<{ method: string; statement: string }> {
  const found: Array<{ method: string; statement: string }> = [];
  let method = '(top-level)';
  for (const line of source.split('\n')) {
    const declared = METHOD.exec(line);
    if (declared && !NOT_A_METHOD.has(declared[1])) method = declared[1];
    if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) continue;
    const write = TASK_WRITE.exec(line);
    if (write) {
      found.push({
        method,
        statement: write[1] && write[2] ? `${write[1]}.${write[2]}` : write[0].trim(),
      });
    }
  }
  return found;
}

test('every Task write source is in the lock-order inventory', () => {
  const scanned = [
    ...scanTaskWrites(tasksService).map((w) => ({ file: 'tasks.service.ts' as const, ...w })),
    ...scanTaskWrites(taskListsService).map((w) => ({ file: 'task-lists.service.ts' as const, ...w })),
    ...scanTaskWrites(pauseProjector).map((w) => ({
      file: 'task-list-pause-projector.service.ts' as const,
      ...w,
    })),
  ];
  const declared = TASK_WRITE_SOURCES.flatMap((s) =>
    s.statements.map((statement) => `${s.file}#${s.method}: ${statement}`),
  );
  // Sequence, not set: `update` writes the task row three times over and the count is the point —
  // it is what decides whether the creator-Session pre-lock is needed at all.
  assert.deepEqual(
    scanned.map((w) => `${w.file}#${w.method}: ${w.statement}`),
    declared,
    'a Task write appeared, moved or vanished — add it to TASK_WRITE_SOURCES with its lock plan, ' +
      'or remove the entry that no longer describes anything',
  );
});

test('each inventory entry holds what it says it holds', () => {
  const sources = {
    'tasks.service.ts': tasksService,
    'task-lists.service.ts': taskListsService,
    'task-list-pause-projector.service.ts': pauseProjector,
  };
  for (const entry of TASK_WRITE_SOURCES) {
    for (const held of entry.holds) {
      assert.ok(
        sources[entry.file].includes(held),
        `${entry.file}#${entry.method} claims to take \`${held}\` and no longer does`,
      );
    }
  }
});

/**
 * I3, statically: the runner transactions that hold a Session FOR UPDATE write that row once.
 *
 * Counting statements is the only thing a source scan can honestly do, so the count is declared
 * per method along with why the branches make it one write at run time. The measurement that the
 * invariant actually holds — that no `user`/`workspace`/`runner`/`task` lock appears — is
 * `lock-order.pg.spec.ts`, against a real server.
 */
const SESSION_WRITERS: ReadonlyArray<{ method: string; statements: number; note: string }> = [
  {
    // The events route's ingest (ingestEvents' closure), which the runner link's batches run too (one per part of a
    // batch), and each batch of a merged link call.
    method: 'ingestSteps',
    statements: 1,
    note:
      'One, literally. It used to be up to eight — a telemetry write, a runtime-id fill, the ' +
      'preview denormalisation and one per background/sub-agent id — accumulated into `sessionData` ' +
      'and issued once at the end. In a merged link call that collects its batches\' writes, that one ' +
      'write is handed to writeCallSessions instead of issued.',
  },
  {
    // A merged link call's writes of every session it ingested (RunnerApiController.ingestLinkEventCall).
    method: 'writeCallSessions',
    statements: 2,
    note:
      'Two spellings, one write a session: each session is in exactly one of them — the UPDATE of ' +
      'the set of columns it writes, or, for a field that UPDATE does not carry, its own update.',
  },
  {
    method: 'turnComplete',
    statements: 5,
    note:
      'Five spellings, one write on every path. The steer wake-up returns immediately after its ' +
      'own, and so does the hold a message the region check refused puts the session in ' +
      '(docs/claude-region-check-contract.md §10), issued only when its turn went back in the queue. ' +
      'The merge-state clear rides along with the park (one write), and is spelled out again ' +
      'on the two paths where the park wrote nothing — a duplicate ack, which returns before the ' +
      'park, and a park that matched no row, which leaves the tuple and its xmin alone. So the ' +
      'clear and the park are never both issued as writes in one transaction.',
  },
];

test('the runner Session writers issue one write per row', () => {
  const SESSION_WRITE = /\btx\.session\.(update|updateMany)\b|UPDATE\s+"session"/g;
  for (const writer of SESSION_WRITERS) {
    const start = runnerApi.search(new RegExp(`\\n(?: {2}(?:private )?(?:async )?|async function )${writer.method}\\(`));
    assert.ok(start > 0, `${writer.method} is gone`);
    // Up to the next method declaration at class-body indentation, or the closing brace of a function of the module.
    const rest = runnerApi.slice(start + 10);
    const end = runnerApi.startsWith('\nasync function ', start) ? rest.search(/\n\}\n/) : rest.search(/\n {2}(?:private |@)/);
    const body = end > 0 ? rest.slice(0, end) : rest;
    assert.equal(
      body.match(SESSION_WRITE)?.length ?? 0,
      writer.statements,
      `${writer.method} changed how many statements can write its Session row — re-derive the ` +
        'one-write invariant (common/lock-order.ts, I3) before updating this number',
    );
  }
});

/**
 * A merged link call (RunnerApiController.ingestLinkEventCall) holds many Sessions: it takes them in ONE statement,
 * sorted by id — so no two transactions take a pair of them in opposite orders — and SKIP LOCKED, so it waits for no
 * Session at all. `lock-order.pg.spec.ts` replays the statement against a turn completion and a second call; this keeps
 * what it replays the statement the controller issues.
 */
test('a merged link call takes its sessions in one ordered statement, the one the regression replays', () => {
  const start = runnerApi.indexOf('  private async lockLinkCallSessions(');
  assert.ok(start > 0, 'lockLinkCallSessions is gone');
  const body = runnerApi.slice(start, runnerApi.indexOf('\n  }\n', start));
  assert.equal(body.match(/\$queryRaw/g)?.length, 1, 'one statement takes every session of the call');
  const sql = body.slice(body.indexOf('`') + 1, body.indexOf('`', body.indexOf('`') + 1));
  let parameter = 0;
  const shape = (text: string) => text.replace(/\s+/g, ' ').trim();
  assert.equal(
    shape(sql.replace(/\$\{[^}]*\}/g, () => `$${(parameter += 1)}`)),
    shape(LOCK_LINK_CALL_SESSIONS),
    'the statement lock-order.pg.spec.ts replays is not the one lockLinkCallSessions issues',
  );
  assert.match(sql, /ORDER BY s\."id"\s+FOR UPDATE OF s SKIP LOCKED/);
});

test('the declared order is a strict ranking with argued gaps', () => {
  const ranks = LOCK_ORDER.map((l) => l.rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), 'ranks must ascend');
  assert.equal(new Set(ranks).size, ranks.length, 'two relations cannot share a rank');
  // The three relations the order is stated over, and the two it deliberately leaves out, both
  // have to keep naming code that exists.
  assert.ok(LOCK_ORDER.some((l) => l.relation === 'session'));
  assert.ok(LOCK_ORDER.some((l) => l.relation === 'task'));
  assert.ok(LOCK_ORDER.some((l) => l.relation === 'project'));
  assert.equal(LOCK_ORDER_EXCEPTIONS.length, 3);
  assert.ok(LOCK_ORDER_COMPATIBLE.some((c) => c.relation === 'workspace'));
  assert.ok(LOCK_ORDER_COMPATIBLE.some((c) => c.relation === 'runner'));
  assert.ok(LOCK_ORDER_COMPATIBLE.some((c) => c.relation === 'open_list_epoch'));
});

/** The last body a migration gave this function: the one the database runs today. */
function lastFunctionBody(name: string): string {
  const dir = path.resolve(__dirname, '../..', 'prisma/migrations');
  const created = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+"?${name}"?\\s*\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, 'gi');
  let body = '';
  for (const migration of readdirSync(dir).sort()) {
    const file = path.join(dir, migration, 'migration.sql');
    if (!existsSync(file)) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(created)) body = match[1];
  }
  return body;
}

test('the Open-list counters are taken without waiting, as their compatibility argument says', () => {
  // open_list_bump takes one counter; open_list_bump_keys (2000) takes a statement's set of them, each the same way.
  for (const taker of ['open_list_bump', 'open_list_bump_keys']) {
    const bump = lastFunctionBody(taker);
    assert.match(bump, /FROM open_list_epoch[\s\S]*FOR UPDATE SKIP LOCKED/, `${taker} takes a counter row in a way that can wait`);
    assert.match(bump, /nextval\('open_list_epoch_shard_seq'\)/, `${taker} keys a new counter row some other way`);
    assert.doesNotMatch(bump, /ON CONFLICT/i, 'an insert that can conflict waits for the transaction holding the key');
  }
  for (const fn of ['open_list_bump_owner', 'open_list_bump_via_project', 'open_list_bump_via_session', 'open_list_bump_session', 'open_list_bump_watch', 'open_list_bump_landing_candidate', 'open_list_bump_sandbox']) {
    const body = lastFunctionBody(fn);
    assert.match(body, /PERFORM open_list_bump(_keys)?\(/, `${fn} no longer bumps through open_list_bump or open_list_bump_keys`);
    assert.doesNotMatch(body, /open_list_epoch/, `${fn} writes open_list_epoch itself`);
  }
});

test('the compatibility arguments still describe the code they are about', () => {
  // workspace: WorkspacesService.remove takes FOR UPDATE and then waits for nothing — its other
  // statements are an unlocked count and the update of the row it already holds.
  const remove = workspacesService.slice(workspacesService.indexOf('  async remove('));
  const body = remove.slice(0, remove.indexOf('\n  /**'));
  assert.match(body, /FROM "workspace"[\s\S]*FOR UPDATE/);
  assert.match(body, /tx\.projectMember\.count/);
  assert.equal(/FOR (UPDATE|SHARE|NO KEY UPDATE|KEY SHARE)/g.exec(body.slice(body.indexOf('projectMember'))), null,
    'workspace delete took a second lock — its "cannot be in a cycle" argument no longer holds');

  // runner: nothing in these paths takes FOR UPDATE on a runner row. A runner read in a subquery of a statement that
  // locks another row (dequeueTurn's pending-swap EXISTS) locks nothing: the match may not cross the `)` closing it.
  assert.equal(/FROM "runner"[^;)]*FOR UPDATE/.test(runnerApi), false);
  assert.equal(/FROM "runner"[^;)]*FOR UPDATE/.test(tasksService), false);
});

test('the triggers the order is derived from are still declared the way it assumes', () => {
  // Rank 70 is last because an edge write advances it from a statement trigger, after the edge
  // (60) — and because 0132 REMOVED the touch that used to re-write the dependent Task, which is
  // what took rank 30 off the pure edge paths.
  assert.equal(/CREATE TRIGGER "task_dependency_dispatch_touch"/.test(touchRemoval), false);
  assert.match(touchRemoval, /DROP TRIGGER "task_dependency_dispatch_touch" ON "task_dependency"/);
  for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    assert.match(
      dispatchEpoch,
      new RegExp(`CREATE TRIGGER "task_dispatch_epoch_edges_${event.toLowerCase()}"\\s+AFTER ${event} ON "task_dependency"`),
      `the ${event} half of the edge epoch advance is not declared the way rank 70 assumes`,
    );
  }
  // Statement-level with a transition table, which is what "once per Task per batch" means.
  assert.equal(/FOR EACH ROW EXECUTE FUNCTION "task_dispatch_epoch/.test(dispatchEpoch), false);
  assert.match(dispatchEpoch, /AFTER INSERT ON "task_dependency" REFERENCING NEW TABLE AS new_edges/);
  // Sorted acquisition, in one statement, above the UPDATE that advances them.
  assert.match(dispatchEpoch, /ORDER BY e\."task_id" FOR NO KEY UPDATE/);
  // Rank 40 is below `session` because the capacity fence is a BEFORE trigger on a Session write,
  // and it is narrowed to the three columns that can move the live-claim set — which is what keeps
  // it out of a telemetry batch entirely.
  assert.match(dispatchBoundary, /CREATE TRIGGER "session_project_capacity_serialize_update"\s+BEFORE UPDATE OF "status", "task_id", "deleted_at" ON "session"/);
  // 0127 used to put rank 40 after a task status/verdict write. 0182 removes that edge because
  // task-list state is not a project-acceptance fact.
  assert.match(acceptanceRun, /CREATE TRIGGER project_acceptance_task_fact_update/);
  assert.match(acceptanceOnly, /DROP TRIGGER IF EXISTS "project_acceptance_task_fact_update" ON "task"/);
  assert.match(acceptanceOnly, /DROP TRIGGER IF EXISTS "task_acceptance_fact_lock_order_update" ON "task"/);
});

test('orderedIds is the total order the pre-locks depend on', () => {
  assert.deepEqual(orderedIds(['b', 'a', 'b', null, undefined, 'c']), ['a', 'b', 'c']);
  assert.deepEqual(orderedIds([]), []);
  // Two callers with the same set in different input orders must produce the same statement.
  const ids = ['3f', '0a', 'ff', '10'];
  assert.deepEqual(orderedIds(ids), orderedIds([...ids].reverse()));
});
