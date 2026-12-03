import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Prisma, Task } from '@prisma/client';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { turnStateOfWord } from '../sessions/session-turn-state';
import type { SessionFixture } from '../test-support/session-word';
import { modelTierRowOf } from './model-routing';
import {
  cellState,
  effectiveSize,
  eligibleFirstRunsADay,
  eligibleFirstRunsByTier,
  explorationQueue,
  standardise,
  tallyByStratum,
  tierSamples,
  totalOf,
  type CellState,
  type FirstRunGroup,
  type TierSample,
} from './model-tier-evidence';
import { readTierEvidence } from './model-tier-evidence-query';
import { modelTierTableOf } from './model-tier-table';

/**
 * The adaptive tiers' aggregate query on a real PostgreSQL (docs/model-tier-adaptive-design.md §3, §7.1): seeded
 * histories of two owners, read back as the groups the evidence module decides on, and then through the module to a
 * tier's standings and queue.
 *
 * What only the database can show: which run is a task's first counted one once every kind of not-counted failure is
 * left out, which failure belongs to it, where its task stands, the window, what is never a sample, and that the
 * counts pool both owners.
 */

const PG_URL = process.env.COORDINATOR_PG_URL;
const DAY = 86_400_000;
const NOW = new Date(Date.UTC(2026, 11, 1, 12));
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const FABLE = 'claude-fable-5-2';
const KIMI = 'kimi-k3';
const FLASH = 'deepseek-flash';
/** An Antigravity id carries its level as a suffix, which the engine tells apart from a name's own ending. */
const HYDROGEN = 'gemini-4-hydrogen-low';

test('the adaptive tiers\' evidence: every task\'s first counted run, across owners, by the facts the rules read', {
  skip: !PG_URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(PG_URL);
  const sql = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(PG_URL);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });

  const [ownerA, ownerB] = [randomUUID(), randomUUID()].sort();
  const agents = new Map<string, string>();
  for (const id of [ownerA, ownerB]) {
    await db.user.create({ data: { id, email: `${id}@tier-evidence.invalid`, name: 'evidence', passwordHash: 'h' } });
    agents.set(id, (await db.workspace.create({ data: { ownerId: id, name: 'agent' } })).id);
  }
  const table = await modelTierTableOf(db).rows();
  const rowId = (name: string) => {
    const row = table.find((entry) => entry.name === name);
    assert.ok(row, `the migrations seed ${name}`);
    return row.id;
  };
  const rowOf = (model: string, engine: string) => modelTierRowOf(model, table, engine)?.id ?? null;

  async function task(data: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
    const ownerId = data.ownerId ?? ownerA;
    return db.task.create({ data: {
      ownerId, creatorType: 'USER', creatorId: ownerId, title: 'evidence task', status: 'DONE',
      completionCriterion: 'EVIDENCE_JUDGMENT', assigneeId: agents.get(ownerId), ...data,
    } });
  }
  /** A work run that started `started` days ago and, unless it is still held, ended `ended` days ago. */
  async function run(subject: Task, started: number, ended: number | null, data: SessionFixture = {}) {
    const { status = ended === null ? 'RUNNING' : 'SUCCEEDED', ...facts } = data;
    return db.session.create({ data: {
      ownerId: subject.ownerId, creatorId: subject.ownerId, title: 'evidence run', prompt: 'evidence', taskId: subject.id,
      workspaceId: agents.get(subject.ownerId)!, startsTaskWork: true,
      provider: 'claude', engine: 'claude', model: SONNET, effort: 'medium', turnState: turnStateOfWord(status),
      createdAt: ago(started), finishedAt: ended === null ? null : ago(ended),
      // A failure release carries FAILED on its turn, which is what reads it as one.
      ...(status === 'FAILED' ? { lastTurnOutcome: 'FAILED' } : {}),
      ...facts,
    } });
  }
  /** The applied decision that sent a run to a tier. */
  async function route(subject: Task, sessionId: string, started: number, data: Partial<Prisma.TaskRouteDecisionUncheckedCreateInput> = {}) {
    return db.taskRouteDecision.create({ data: {
      ownerId: subject.ownerId, taskId: subject.id, requestToken: randomUUID(), sessionId, createdAt: ago(started),
      policyVersion: 5, applied: true, level: 'M', pickLevel: 'M', provider: 'claude', model: SONNET, effort: 'medium',
      baseline: {}, features: { tierSource: 'hint' }, reasons: [], ...data,
    } });
  }
  interface First {
    task?: Partial<Prisma.TaskUncheckedCreateInput>;
    run?: SessionFixture;
    route?: Partial<Prisma.TaskRouteDecisionUncheckedCreateInput>;
    started?: number;
    ended?: number | null;
  }
  /** A task with one routed work run; by default Sonnet's at tier M, done a day ago. */
  async function first(of: First = {}) {
    const subject = await task(of.task);
    const started = of.started ?? 1;
    const session = await run(subject, started, of.ended === undefined ? started : of.ended, of.run);
    await route(subject, session.id, started, of.route);
    return { subject, session };
  }
  const times = async (count: number, make: () => Promise<unknown>) => {
    for (let i = 0; i < count; i += 1) await make();
  };
  const failedRun: SessionFixture = { status: 'FAILED', error: 'acceptance command exited 1; expected 0' };
  async function verdict(subject: Task, daysAgo: number, value: 'PASS' | 'FAIL') {
    await task({ ownerId: subject.ownerId, verifiesTaskId: subject.id, verdict: value, updatedAt: ago(daysAgo) });
  }
  async function sendBack(subject: Task, sessionId: string, daysAgo: number) {
    const fact = await db.taskCompletionEvidence.create({ data: {
      taskId: subject.id, ownerId: subject.ownerId, actorType: 'AGENT', actorId: agents.get(subject.ownerId)!,
      sourceSessionId: sessionId, criterionRevision: 'a'.repeat(64), criterion: {}, evidence: {},
      evidenceDigest: '1'.padStart(64, '0'), revision: 1n,
    } });
    await db.taskEvidenceDecision.create({ data: {
      ownerId: subject.ownerId, taskId: subject.id, evidenceId: fact.id, criterionRevision: fact.criterionRevision,
      evidenceDigest: fact.evidenceDigest, decision: 'SEND_BACK', note: 'fixture judgment', decidedAt: ago(daysAgo),
      decidedByType: 'AGENT', decidedById: agents.get(subject.ownerId)!, decidingSessionId: randomUUID(),
    } });
  }

  // ── Tier M, Sonnet (the router's own pick): 34 first passes over both owners, and six failures of four kinds.
  await times(30, () => first());
  await times(4, () => first({ task: { ownerId: ownerB } }));
  // The run failed, and nothing followed.
  await times(2, () => first({ task: { status: 'FAILED' }, run: failedRun }));
  // The run failed and a second run finished the task: done, and no first pass.
  await times(2, async () => {
    const { subject } = await first({ run: failedRun, started: 1.5, ended: 1.4 });
    await route(subject, (await run(subject, 1.2, 1.1)).id, 1.2, { level: 'L', pickLevel: 'L', model: OPUS });
  });
  // The run ended well; a verifier's FAIL after it belongs to it. One from before the run does not.
  const judged = await first({ task: { status: 'IN_PROGRESS' }, started: 2.5, ended: 2.4 });
  await verdict(judged.subject, 2.2, 'FAIL');
  await verdict((await first({ started: 2.5, ended: 2.4, task: { ownerId: ownerB } })).subject, 2.6, 'FAIL');
  // The owner's send-back after the run.
  const returned = await first({ task: { status: 'IN_PROGRESS' }, started: 3.5, ended: 3.4 });
  await sendBack(returned.subject, returned.session.id, 3.2);

  // ── Tier M, Gemini 4 Hydrogen on Antigravity, own-tier exploration: 7 of 16 first runs passed.
  const exploring = {
    run: { provider: 'antigravity', engine: 'antigravity', model: HYDROGEN },
    route: { provider: 'antigravity', model: HYDROGEN, trialArm: 'explore', trialRowId: rowId('Gemini 4 Hydrogen') },
  };
  await times(7, () => first(exploring));
  await times(9, () => first({ ...exploring, task: { status: 'FAILED' }, run: { ...exploring.run, ...failedRun } }));

  // ── Tier M, Kimi K3: 5 of 6, one run ended and not judged yet, one still running.
  const kimi = { run: { provider: 'kimi', engine: 'kimi', model: KIMI }, route: { provider: 'kimi', model: KIMI } };
  await times(5, () => first(kimi));
  await first({ ...kimi, task: { status: 'FAILED' }, run: { ...kimi.run, ...failedRun } });
  await first({ ...kimi, task: { status: 'IN_PROGRESS' }, started: 2.5, ended: 2.4 });
  await first({ ...kimi, task: { status: 'IN_PROGRESS' }, started: 0.5, ended: null });

  // ── Runs that failed for reasons outside the model are neither a task's first run nor a failure: one of each
  // kind, then the first counted run, which is the sample.
  const outside = await task();
  const notCounted: SessionFixture[] = [
    { error: "You've hit your usage limit. Try again later." },
    { error: 'socket hang up', failureKind: 'TRANSPORT' },
    { error: 'Failed to authenticate', failureKind: 'CREDENTIAL_REFUSED' },
    { error: 'Add a payment method to continue', failureKind: 'ACCOUNT_ACTION_REQUIRED' },
    { error: 'the engine did not start', accountHealthEffect: 'BLOCKED' },
  ];
  for (const [index, facts] of notCounted.entries()) {
    const session = await run(outside, 9 - index, 9 - index, { status: 'FAILED', ...facts });
    await route(outside, session.id, 9 - index);
  }
  // A kind health has no word for counts: this run is the task's first, it failed, and the next finished the task.
  const refused = await run(outside, 3.5, 3.4, { status: 'FAILED', error: 'Request refused', failureKind: 'REQUEST_REFUSED', model: OPUS });
  await route(outside, refused.id, 3.5, { level: 'L', pickLevel: 'L', model: OPUS, features: { tierSource: 'escalate' } });
  await route(outside, (await run(outside, 3.2, 3.1, { model: FABLE })).id, 3.2, { level: 'XL', pickLevel: 'XL', model: FABLE });
  // A model at capacity, then a pass on Fable at L: the task's first counted run, and its only one.
  const busy = await task();
  await route(busy, (await run(busy, 4.5, 4.5, { status: 'FAILED', error: 'Kimi Code failed this turn', failureKind: 'CAPACITY' })).id, 4.5);
  await route(busy, (await run(busy, 4.2, 4.1, { model: FABLE })).id, 4.2, { level: 'L', pickLevel: 'L', model: FABLE });

  // ── Neither pass nor fail: a cancelled task, a superseded one, and a run nobody has judged in 20 days.
  await first({ task: { status: 'CANCELLED' }, started: 4.5, ended: 4.4 });
  await first({
    task: { status: 'FAILED', supersededAt: ago(4), terminalReason: 'SUPERSEDED' },
    started: 4.5,
    ended: 4.4,
  });
  await first({ task: { status: 'IN_PROGRESS' }, started: 20.5, ended: 20.4 });

  // ── The window is 90 days from the end of the run.
  await first({ started: 89.6, ended: 89.5 });
  await first({ started: 91.5, ended: 91 });
  // A first run from before the window is no sample, and neither is the run that followed it inside the window.
  const old = await first({ run: failedRun, started: 100, ended: 99.9 });
  await route(old.subject, (await run(old.subject, 1, 1)).id, 1);

  // ── Never a sample: a task that names a model, a verification task, a foreman task, a shadow decision, a pick
  // with no tier.
  await first({ task: { model: SONNET } });
  await first({ task: { verifiesTaskId: judged.subject.id, verdict: 'PASS' } });
  await first({ task: { isForeman: true } });
  await first({ route: { applied: false } });
  await first({ route: { pickLevel: null } });

  // ── Recorded, not counted: a higher row took a tier M task, and a tier L task went one tier below.
  await first({ run: { model: OPUS }, route: { pickLevel: 'L', model: OPUS } });
  await first({ ...kimi, route: { ...kimi.route, level: 'L', pickLevel: 'M' } });

  // ── A tier trial of DeepSeek V4.1 Flash at L, and its control arm.
  const flashRow = rowId('DeepSeek V4.1 Flash');
  const trial = {
    run: { provider: 'deepseek', engine: 'opencode', model: FLASH },
    route: { provider: 'deepseek', model: FLASH, level: 'L', pickLevel: 'M', trialArm: 'trial', trialRowId: flashRow },
  };
  await times(2, () => first(trial));
  await first({ ...trial, task: { status: 'FAILED' }, run: { ...trial.run, ...failedRun } });
  await times(3, () => first({ run: { model: FABLE }, route: { model: FABLE, level: 'L', pickLevel: 'L', trialArm: 'control', trialRowId: flashRow } }));

  // ── Strata, and a run whose session recorded neither an engine nor a model.
  await first({ task: { completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0 }, route: { features: { tierSource: 'rule' } } });
  await first({ task: { completionCriterion: 'OWNER_CONFIRMED' }, route: { features: { tierSource: 'default' } } });
  await first({ route: { features: {} } });
  await first({ run: { engine: null, model: null }, started: 5.5, ended: 5.4 });

  const evidence = await db.$transaction((tx) => readTierEvidence(tx, NOW));

  await t.test('the groups: one row per set of facts, counted across owners', () => {
    type Row = [level: string, pick: string, arm: string | null, engine: string, model: string, accepted: string, source: string | null,
      failed: boolean, followed: boolean, task: string, started: number, ended: number | null, runs: number];
    const asRow = (g: FirstRunGroup): Row => [g.level!, g.pickLevel!, g.trialArm, g.engine, g.model!,
      g.hasAcceptanceCommand ? `${g.completionCriterion}+command` : g.completionCriterion, g.tierSource,
      g.failed, g.followed, g.task, g.startedDaysAgo, g.endedDaysAgo, g.runs];
    const EJ = 'EVIDENCE_JUDGMENT';
    const want: Row[] = [
      // Sonnet at M.
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', false, false, 'done', 1, 1, 34],
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', true, false, 'open', 1, 1, 2],
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', true, true, 'done', 1, 1, 2],
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', true, false, 'open', 2, 2, 1],
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', false, false, 'done', 2, 2, 1],
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', true, false, 'open', 3, 3, 1],
      // Hydrogen, explored at M.
      ['M', 'M', 'explore', 'antigravity', HYDROGEN, EJ, 'hint', false, false, 'done', 1, 1, 7],
      ['M', 'M', 'explore', 'antigravity', HYDROGEN, EJ, 'hint', true, false, 'open', 1, 1, 9],
      // Kimi K3 at M.
      ['M', 'M', null, 'kimi', KIMI, EJ, 'hint', false, false, 'done', 1, 1, 5],
      ['M', 'M', null, 'kimi', KIMI, EJ, 'hint', true, false, 'open', 1, 1, 1],
      ['M', 'M', null, 'kimi', KIMI, EJ, 'hint', false, false, 'open', 2, 2, 1],
      ['M', 'M', null, 'kimi', KIMI, EJ, 'hint', false, false, 'open', 0, null, 1],
      // After five runs that are not counted, the first counted one; and the pass after a model at capacity.
      ['L', 'L', null, 'claude', OPUS, EJ, 'escalate', true, true, 'done', 3, 3, 1],
      ['L', 'L', null, 'claude', FABLE, EJ, 'hint', false, false, 'done', 4, 4, 1],
      // Cancelled and superseded, and pending for 20 days.
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', false, false, 'gone', 4, 4, 2],
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', false, false, 'open', 20, 20, 1],
      // The last day of the window.
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', false, false, 'done', 89, 89, 1],
      // Recorded, not counted.
      ['M', 'L', null, 'claude', OPUS, EJ, 'hint', false, false, 'done', 1, 1, 1],
      ['L', 'M', null, 'kimi', KIMI, EJ, 'hint', false, false, 'done', 1, 1, 1],
      // The trial and its control arm.
      ['L', 'M', 'trial', 'opencode', FLASH, EJ, 'hint', false, false, 'done', 1, 1, 2],
      ['L', 'M', 'trial', 'opencode', FLASH, EJ, 'hint', true, false, 'open', 1, 1, 1],
      ['L', 'L', 'control', 'claude', FABLE, EJ, 'hint', false, false, 'done', 1, 1, 3],
      // Strata; the decision's model and the provider stand in where the session recorded none.
      ['M', 'M', null, 'claude', SONNET, 'EXECUTABLE+command', 'rule', false, false, 'done', 1, 1, 1],
      ['M', 'M', null, 'claude', SONNET, 'OWNER_CONFIRMED', 'default', false, false, 'done', 1, 1, 1],
      ['M', 'M', null, 'claude', SONNET, EJ, null, false, false, 'done', 1, 1, 1],
      ['M', 'M', null, 'claude', SONNET, EJ, 'hint', false, false, 'done', 5, 5, 1],
    ];
    const sorted = (rows: Row[]) => rows.map((row) => JSON.stringify(row)).sort();
    assert.deepEqual(sorted(evidence.groups.map(asRow)), sorted(want));
    assert.ok(evidence.groups.every((group) => group.applied));

    const passes = evidence.groups.find((g) => g.model === SONNET && g.runs === 34)!;
    assert.deepEqual(passes.ownerIds, [ownerA, ownerB], 'the evidence is pooled across the server\'s owners');
    const trials = evidence.groups.filter((g) => g.trialArm !== null);
    assert.deepEqual([...new Set(trials.map((g) => `${g.trialArm}:${g.trialRowId}`))].sort(), [
      `control:${flashRow}`, `explore:${rowId('Gemini 4 Hydrogen')}`, `trial:${flashRow}`,
    ]);
    // Evidence begins with the first decision that recorded the tier its pick ran at.
    assert.equal(evidence.evidenceDays, 100);
  });

  await t.test('through the module: samples by row, a tier\'s standings and queue, its eligible first runs', () => {
    const samples = tierSamples(evidence.groups, rowOf);
    const settled = (of: TierSample[]) => {
      const total = totalOf(tallyByStratum(of, false));
      return [total.passes, total.runs];
    };
    const ownTier = (tier: string, row: string | null) =>
      samples.filter((s) => s.tier === tier && s.kind !== 'trial' && s.rowId === row);
    const sonnet = rowId('Claude Sonnet 5.5');
    const hydrogen = rowId('Gemini 4 Hydrogen');
    const kimiRow = rowId('Kimi K3');
    // Sonnet: 34 passes, four more on other days and three in other strata, and six failures; the cancelled,
    // superseded and long-pending runs are dropped, and the run a higher row took is no sample.
    assert.deepEqual(settled(ownTier('M', sonnet)), [40, 46]);
    assert.deepEqual(settled(ownTier('M', hydrogen)), [7, 16], 'an Antigravity id is its row\'s without the level suffix');
    assert.deepEqual(settled(ownTier('M', kimiRow)), [5, 6]);
    assert.equal(ownTier('M', kimiRow).filter((s) => s.outcome === 'pending').reduce((sum, s) => sum + s.runs, 0), 2);
    assert.deepEqual(settled(ownTier('L', rowId('Claude Opus 5.5'))), [0, 1], 'the first counted run after five that are not');
    assert.deepEqual(settled(ownTier('L', rowId('Claude Fable 5.2'))), [4, 4], 'the pass after a model at capacity, and the control arm');
    assert.deepEqual(settled(ownTier('L', kimiRow)), [0, 0], 'a tier L task taken one tier below is not Kimi\'s sample at L');
    // The episode: the row tried against the runs no draw could take.
    assert.deepEqual(settled(samples.filter((s) => s.kind === 'trial' && s.rowId === flashRow && s.tier === 'L')), [2, 3]);
    assert.deepEqual(settled(samples.filter((s) => s.controlOfRowId === flashRow && s.tier === 'L')), [3, 3]);

    // Each cell of tier M against every other model's own-tier samples there.
    const standingOf = (row: string) => {
      const own = tallyByStratum(ownTier('M', row));
      const peers = tallyByStratum(samples.filter((s) => s.tier === 'M' && s.kind !== 'trial' && s.rowId !== row));
      const comparison = standardise(own, peers);
      const state = cellState({ ownTierSamples: effectiveSize(totalOf(own)), comparison, onlyTierIsS: false });
      return { own: totalOf(own), comparison, state };
    };
    const cells = new Map([sonnet, hydrogen, kimiRow].map((row) => [row, standingOf(row)]));
    const states = (row: string): CellState => cells.get(row)!.state;
    // Hydrogen's 7 of 16 against Sonnet's 37 of 43 and Kimi's 5 of 6 on evidence-judged, hinted tasks.
    const worse = cells.get(hydrogen)!.comparison!;
    assert.deepEqual([worse.rowPasses, worse.rowRuns, worse.barPasses, worse.barRuns], [7, 16, 42, 49]);
    assert.deepEqual([worse.strataUsed, worse.strataLeftOut], [['evidence/hint'], []]);
    assert.equal(states(hydrogen), 'worse');
    assert.equal(states(kimiRow), 'below', '6 of the 20 first runs it needs');
    // No bar, no change: Sonnet's peers hold 22 samples, under the 30 a comparison needs, so it cannot be shown worse.
    assert.equal(cells.get(sonnet)!.comparison, null);
    assert.equal(states(sonnet), 'share');

    const queue = explorationQueue([sonnet, hydrogen, kimiRow].map((row) => ({
      rowId: row, position: table.find((entry) => entry.id === row)!.position, state: states(row), since: ago(1),
      own: cells.get(row)!.own,
      open: ownTier('M', row).filter((s) => s.outcome === 'pending').reduce((sum, s) => sum + s.runs, 0),
    })), NOW);
    assert.deepEqual(queue.map((entry) => [entry.rowId, entry.part]), [[kimiRow, 'below'], [sonnet, 'share']],
      'the cell owed runs comes first, and the cell shown worse is not in the queue');

    // Eligible first runs of the last 30 days, by the tier asked: accepted by a command or by evidence judgment, and
    // the normal pick in the asked tier. Every outcome counts. Not the owner-confirmed task, the run a higher row took,
    // the one-below fallback, or the run 89 days ago.
    const eligible = eligibleFirstRunsByTier(evidence.groups);
    assert.deepEqual(eligible, { S: 0, M: 71, L: 8, XL: 0 });
    assert.equal(eligibleFirstRunsADay(eligible.M, evidence.evidenceDays!).toFixed(2), '2.37', '71 runs over the last 30 days');
  });
});
