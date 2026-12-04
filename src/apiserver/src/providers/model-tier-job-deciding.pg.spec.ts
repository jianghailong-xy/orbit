/**
 * The adaptive tiers' daily job, deciding (docs/model-tier-adaptive-design.md §4.3 to §4.6, §5, §7.1, §7.2, §7.5), on
 * a real PostgreSQL: the real ModelTierJob and ModelTierNotices over run histories seeded day by day, 131 days of one
 * server's life. There is no observe phase before this job changes the table, so each rule is held here to the row it
 * writes, its history entry, and what the admins are told:
 *
 *   day 0     Demote (a top tier shown worse), Bench (a row whose only tier is S), a change the engines check holds
 *             back, the first of two demotions of one row, and the episode of the row furthest past the gate, with a
 *             better row passed over for its ratings
 *   day 1, 2  nothing twice: no second entry, no second notification, no second demotion inside its 3 days
 *   day 3     the second demotion of that row
 *   day 12    Promote, on 32 trial samples against the control arm; the tier's next episode opens the same day
 *   day 16    the promoted row is shown worse at the tier it gained, and keeps it for its 7 days
 *   day 19    … and loses it
 *   day 20    a row ready to be promoted and shown worse at its top tier the same day: one change, the demotion
 *   day 26    Trial failed
 *   day 40    Trial not proven, for a row no trial run reached; rows inside their 60 days are not tried again
 *   day 78–80 … until the 60 days are over, and not with Tier trials off
 *   day 88    Trial not proven at 50 trial samples; the row whose trial failed 62 days before is tried again
 *   then      an admin's Undo and Put back on the rows the job wrote (the real AdminModelTiersService), and the 30
 *             days a row is theirs afterwards
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/model-tier-job-deciding.pg.spec.ts
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { Prisma } from '@prisma/client';
import type { ModelTierEventEvidence } from '@orbit/shared';
import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { benchedReason } from '../tasks/model-routing';
import type { StoredStanding } from '../tasks/model-tier-evaluation';
import { modelTierTableOf, type ModelTierDb, type ModelTierSize } from '../tasks/model-tier-table';
import { AdminModelTiersService } from './admin-model-tiers.service';
import { ModelTierJob } from './model-tier-job';
import { ModelTierNotices } from './model-tier-notices';

const PG_URL = process.env.COORDINATOR_PG_URL;
const DAY = 86_400_000;
// The admin's actions at the end happen on the real clock, so the days before them are laid out behind it: the admin
// acts on day 100.
const DAY_0 = new Date(Date.now() - 100 * DAY);
const day = (days: number) => new Date(DAY_0.getTime() + days * DAY);

const SONNET = 'Claude Sonnet 5.5';
const FABLE = 'Claude Fable 5.2';
const FLASH = 'Gemini 3.8 Flash';
const HAIKU = 'Claude Haiku 5.5';
const KIMI = 'Kimi K3';
const DEEPSEEK = 'DeepSeek V4.1 Flash';
const SOL = 'GPT-6.2 Sol';
const TERRA = 'GPT-6.1 Terra';
const LUNA = 'GPT-6 Luna';
const HYDROGEN = 'Gemini 4 Hydrogen';

interface RunsAs { provider: string; engine: string; model: string }
/** How each model's runs are recorded: the session's provider, engine and model. */
const RUNS_AS: Record<string, RunsAs> = {
  [SONNET]: { provider: 'claude', engine: 'claude', model: 'claude-sonnet-5-5' },
  [FABLE]: { provider: 'claude', engine: 'claude', model: 'claude-fable-5-2' },
  [FLASH]: { provider: 'gemini', engine: 'opencode', model: 'gemini-3.8-flash' },
  [HAIKU]: { provider: 'claude', engine: 'claude', model: 'claude-haiku-5-5' },
  [KIMI]: { provider: 'kimi', engine: 'kimi', model: 'kimi-k3' },
  [DEEPSEEK]: { provider: 'deepseek', engine: 'opencode', model: 'deepseek-flash' },
  [SOL]: { provider: 'codex', engine: 'codex', model: 'gpt-6.2-sol' },
  [TERRA]: { provider: 'codex', engine: 'codex', model: 'gpt-6.1-terra' },
  [LUNA]: { provider: 'codex', engine: 'codex', model: 'gpt-6-luna' },
  [HYDROGEN]: { provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-hydrogen-low' },
};
const SIZES: readonly ModelTierSize[] = ['S', 'M', 'L', 'XL'];

test('the daily job decides: every rule with its row, its history entry and its notification', {
  skip: !PG_URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(PG_URL);
  const sql = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(PG_URL!);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // ── two owners with an Agent each, and one admin to be told ──
  const [ownerA, ownerB] = [randomUUID(), randomUUID()];
  const agents = new Map<string, string>();
  for (const id of [ownerA, ownerB]) {
    await db.user.create({ data: { id, email: `${id}@tier-deciding.invalid`, name: 'owner', passwordHash: 'h' } });
    agents.set(id, (await db.workspace.create({ data: { ownerId: id, name: 'agent' } })).id);
  }
  const admin = randomUUID();
  await db.user.create({ data: { id: admin, email: `${admin}@tier-deciding.invalid`, name: 'Alex', passwordHash: 'h', role: 'ADMIN' } });

  const table = await modelTierTableOf(db as unknown as ModelTierDb).rows();
  const rowId = (name: string) => {
    const row = table.find((entry) => entry.name === name);
    assert.ok(row, `the migrations seed ${name}`);
    return row.id;
  };

  // ── histories ──
  interface Runs {
    /** The day the runs start on, after day 0; each ends two hours later. */
    on: number;
    /** A second engine the model ran on. */
    as?: RunsAs;
    /** The runs are tier trials of this model's row: asked `tier`, run one tier below. */
    trial?: boolean;
    /** The runs are the control arm of this row's episode: the runs no draw could take. */
    controlOf?: string;
    owner?: string;
  }
  /** `passes` first passes and `fails` first failures of a model at a tier: one task, one work run and its route
   *  decision each, as dispatch records them. */
  async function record(name: string, tier: ModelTierSize, passes: number, fails: number, of: Runs): Promise<void> {
    const ownerId = of.owner ?? ownerA;
    const as = of.as ?? RUNS_AS[name];
    const tasks: Prisma.TaskCreateManyInput[] = [];
    const sessions: Prisma.SessionCreateManyInput[] = [];
    const decisions: Prisma.TaskRouteDecisionCreateManyInput[] = [];
    for (let i = 0; i < passes + fails; i += 1) {
      const passed = i < passes;
      const [taskId, sessionId] = [randomUUID(), randomUUID()];
      const startedAt = new Date(day(of.on).getTime() + i * 1000);
      tasks.push({
        id: taskId, ownerId, creatorType: 'USER', creatorId: ownerId, title: 'tier deciding task', assigneeId: agents.get(ownerId),
        completionCriterion: 'EVIDENCE_JUDGMENT', status: passed ? 'DONE' : 'FAILED',
      });
      sessions.push({
        id: sessionId, ownerId, creatorId: ownerId, title: 'tier deciding run', prompt: 'run', taskId, workspaceId: agents.get(ownerId)!,
        startsTaskWork: true, ...as, effort: 'medium', turnState: turnStateOfWord(passed ? 'SUCCEEDED' : 'FAILED'),
        createdAt: startedAt, finishedAt: new Date(startedAt.getTime() + 2 * 3_600_000),
        ...(passed ? {} : { lastTurnOutcome: 'FAILED', error: 'acceptance command exited 1; expected 0' }),
      });
      decisions.push({
        ownerId, taskId, requestToken: randomUUID(), sessionId, createdAt: startedAt,
        policyVersion: 8, applied: true, level: tier, pickLevel: of.trial ? SIZES[SIZES.indexOf(tier) - 1] : tier,
        provider: as.provider, model: as.model, effort: 'medium', baseline: {}, features: { tierSource: 'hint' }, reasons: [],
        ...(of.trial ? { trialArm: 'trial', trialRowId: rowId(name) } : {}),
        ...(of.controlOf ? { trialArm: 'control', trialRowId: rowId(of.controlOf) } : {}),
      });
    }
    await db.task.createMany({ data: tasks });
    await db.session.createMany({ data: sessions });
    await db.taskRouteDecision.createMany({ data: decisions });
  }
  /** An episode's two arms at tier L, spread over the days named: the row's trial runs, and Fable's runs beside them. */
  async function episode(name: string, trial: [number, number], control: [number, number], days: number[]): Promise<void> {
    const share = (total: number, index: number) => Math.floor(total / days.length) + (index < total % days.length ? 1 : 0);
    for (const [index, on] of days.entries()) {
      await record(name, 'L', share(trial[0], index), share(trial[1], index), { on, trial: true });
      await record(FABLE, 'L', share(control[0], index), share(control[1], index), { on, controlOf: name });
    }
  }

  // ── the job, the notifications it sends, and what it wrote ──
  const sent: Array<{ title: string; message: string; url?: string }> = [];
  const push = {
    notifyOwner: async (userId: string, input: { title: string; message: string; url?: string }) => {
      if (userId === admin) sent.push({ title: input.title, message: input.message, url: input.url });
      return {};
    },
  } as unknown as PushService;
  const job = new ModelTierJob(db as unknown as PrismaService, new ModelTierNotices(db as unknown as PrismaService, push));
  const admins = new AdminModelTiersService(db as unknown as PrismaService);

  interface Entry { id: string; name: string; kind: string; tier: string; before: unknown; after: unknown; evidence: ModelTierEventEvidence; actor: string | null }
  /** The history entries written at one evaluation, by row and kind. */
  const entriesOn = async (on: number) => (await sql.query<Entry>(
    `SELECT id, row_name AS name, kind, tier, tiers_before AS before, tiers_after AS after, evidence, actor_id AS actor
       FROM model_tier_event WHERE created_at = $1 ORDER BY row_name, kind`, [day(on)])).rows;
  interface Stored {
    tiers: Record<string, string>; base: Record<string, string> | null; adjustment: string | null; benched: Date | null;
    trialTier: string | null; trialStartedAt: Date | null; standing: StoredStanding | null; updated: Date;
  }
  const stored = async (name: string) => (await sql.query<Stored>(
    `SELECT tiers, base_tiers AS base, adjustment_event_id AS adjustment, benched_at AS benched, trial_tier AS "trialTier",
            trial_started_at AS "trialStartedAt", standing, updated_at AS updated
       FROM model_tier WHERE id = $1`, [rowId(name)])).rows[0];
  /** The rows on trial, by the tier tried. */
  const onTrial = async () => Object.fromEntries((await sql.query<{ name: string; tier: string }>(
    'SELECT name, trial_tier AS tier FROM model_tier WHERE trial_tier IS NOT NULL ORDER BY position')).rows.map((row) => [row.tier, row.name]));
  /** One evaluation, as of day `on`: what it decided, the notifications it sent, and the entries it wrote. */
  async function evaluate(on: number) {
    const before = sent.length;
    const found = await job.wake(day(on));
    assert.ok(found, `day ${on}: an evaluation is due`);
    const entries = await entriesOn(on);
    assert.ok(entries.every((entry) => entry.actor === null), 'the job has no actor');
    return {
      decided: found.decisions.map((decision) => [decision.rowName, decision.kind, decision.tier]),
      entries,
      entry: (name: string, kind: string) => {
        const entry = entries.find((candidate) => candidate.name === name && candidate.kind === kind);
        assert.ok(entry, `day ${on}: ${name} has a ${kind} entry`);
        return entry;
      },
      told: sent.slice(before),
    };
  }
  const counts = (evidence: ModelTierEventEvidence) => [evidence.rowPasses, evidence.rowRuns, evidence.barPasses, evidence.barRuns];
  const UNDO_OR_LOCK = 'Undo or lock it in Admin → Model tiers.';

  // ── day 0: the histories the first evaluation finds, each run a day old ──
  // Tier M. Sonnet 48 of 60 over both owners; DeepSeek 23 of 24, Sol and Terra 22 of 24, Luna 24 of 24; Hydrogen
  // (S, M) 5 of 16; Gemini 3.8 Flash 4 of 20 on opencode and 12 of 12 on claude.
  await record(SONNET, 'M', 38, 10, { on: -1 });
  await record(SONNET, 'M', 10, 2, { on: -1, owner: ownerB });
  await record(DEEPSEEK, 'M', 23, 1, { on: -1 });
  await record(SOL, 'M', 22, 2, { on: -1 });
  await record(TERRA, 'M', 22, 2, { on: -1 });
  await record(LUNA, 'M', 24, 0, { on: -1 });
  await record(HYDROGEN, 'M', 5, 11, { on: -1 });
  await record(FLASH, 'M', 4, 16, { on: -1 });
  await record(FLASH, 'M', 12, 0, { on: -1, as: { provider: 'gemini', engine: 'claude', model: 'gemini-3.8-flash' } });
  // Tier S. Sonnet 34 of 36; Haiku, whose only tier is S, 4 of 21.
  await record(SONNET, 'S', 34, 2, { on: -1 });
  await record(HAIKU, 'S', 4, 17, { on: -1 });
  // Tiers L and XL. Fable 40 of 44 at each; Kimi K3 (S to XL) 5 of 16 at each.
  for (const tier of ['L', 'XL'] as const) {
    await record(FABLE, tier, 40, 4, { on: -1 });
    await record(KIMI, tier, 5, 11, { on: -1 });
  }
  // SubAgent ratings (§3.5): the same rater gave Luna's answers 2 and Sonnet's 4, fifteen times each.
  const parent = await db.session.create({ data: {
    ownerId: ownerA, creatorId: ownerA, title: 'parent', prompt: 'p', workspaceId: agents.get(ownerA)!, provider: 'claude', engine: 'claude',
    model: 'claude-fable-5-2', turnState: turnStateOfWord('SUCCEEDED'), createdAt: day(-2),
  } });
  for (const [name, score] of [[LUNA, 2], [SONNET, 4]] as const) {
    const ran = { ...RUNS_AS[name], effort: 'medium' };
    await db.subagentRun.createMany({ data: Array.from({ length: 15 }, () => ({
      ownerId: ownerA, sessionId: parent.id, toolUseId: `toolu_${randomUUID()}`, type: 'general', definitionSource: 'builtin',
      status: 'DONE', createdAt: day(-1), endedAt: day(-1),
      decision: { level: 'M', ...ran, applied: true, reasons: [] },
      attempts: [{ ...ran, attempt: 1, outcome: 'DONE', startedAt: day(-1).toISOString() }],
      ratingScore: score, ratedAt: day(-1), raterEngine: 'claude', raterProvider: 'claude', raterModel: 'claude-fable-5-2',
    })) });
  }

  await t.test('day 0: Demote, Bench, a change the engines check holds back, and the first episode', async () => {
    const updated = (await stored(HYDROGEN)).updated;
    const { decided, entry, told } = await evaluate(0);
    assert.deepEqual(decided, [
      [FLASH, 'SKIPPED_ENGINES_DISAGREE', 'M'],
      [HAIKU, 'BENCH', 'S'],
      [KIMI, 'DEMOTE', 'XL'],
      [HYDROGEN, 'DEMOTE', 'M'],
      [DEEPSEEK, 'TRIAL_OPENED', 'L'],
    ], 'by the table\'s order, then the episodes opened');

    // Demote: Hydrogen's top tier goes; the tiers a person set are kept; the entry is the one Undo reverses.
    const demote = entry(HYDROGEN, 'DEMOTE');
    assert.deepEqual([demote.tier, demote.before, demote.after], ['M', { S: 'low', M: 'medium' }, { S: 'low' }]);
    assert.deepEqual(counts(demote.evidence), [5, 16, 155, 188]);
    assert.deepEqual([demote.evidence.level, demote.evidence.margin, demote.evidence.owners, demote.evidence.strataUsed], [0.95, 0.10, 2, ['evidence/hint']]);
    assert.ok(demote.evidence.upper! < -0.10);
    assert.deepEqual(demote.evidence.split, [{ provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-hydrogen-low', runs: 16, passes: 5 }]);
    let row = await stored(HYDROGEN);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.benched, row.trialTier], [{ S: 'low' }, { S: 'low', M: 'medium' }, demote.id, null, null]);
    assert.deepEqual(Object.keys(row.standing ?? {}), ['S'], 'its standing is of the tiers it now has');
    assert.equal(row.updated.getTime(), updated.getTime(), 'the job\'s change is no person\'s edit of the row');
    assert.deepEqual(told.find((notice) => notice.title.startsWith(HYDROGEN)), {
      title: 'Gemini 4 Hydrogen no longer serves tier M',
      message: `5 of 16 first runs at tier M passed (31 %), against 82 % for the other tier M models (155 of 188). It still serves S. ${UNDO_OR_LOCK}`,
      url: told[0].url,
    });
    assert.match(told[0].url ?? '', /\/admin\/model-tiers$/);

    // Bench: Haiku keeps its tier and is no longer routed; its standing is what routing gives as the reason.
    const bench = entry(HAIKU, 'BENCH');
    assert.deepEqual([bench.tier, bench.before, bench.after, counts(bench.evidence)], ['S', { S: 'low' }, { S: 'low' }, [4, 21, 34, 36]]);
    row = await stored(HAIKU);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.benched?.toISOString()], [{ S: 'low' }, null, bench.id, day(0).toISOString()]);
    assert.deepEqual([row.standing?.S?.state, row.standing?.S?.passes, row.standing?.S?.samples, row.standing?.S?.queue], ['worse', 4, 21, null]);
    const copy = await modelTierTableOf(db as unknown as ModelTierDb).rows();
    assert.equal(benchedReason(copy.find((entry) => entry.name === HAIKU)!), 'Benched: below the other tier S models (4 of 21 first runs passed)',
      'this process routes on it at once');
    assert.deepEqual(told.find((notice) => notice.title.startsWith(HAIKU)), {
      title: 'Claude Haiku 5.5 is no longer routed automatically',
      message: 'At tier S, its only tier, 4 of 21 first runs passed (19 %), against 94 % for the other tier S models (34 of 36). '
        + 'It can still be chosen by name. Put it back in Admin → Model tiers.',
      url: told[0].url,
    });

    // One tier per change: Kimi K3 is shown worse at XL and at L, and loses XL alone.
    const first = entry(KIMI, 'DEMOTE');
    assert.deepEqual([first.tier, first.after, counts(first.evidence)], ['XL', { S: 'low', M: 'high', L: 'high' }, [5, 16, 40, 44]]);
    row = await stored(KIMI);
    assert.deepEqual([row.tiers, row.base, row.adjustment], [{ S: 'low', M: 'high', L: 'high' }, { S: 'low', M: 'high', L: 'high', XL: 'max' }, first.id]);
    assert.equal(row.standing?.L?.state, 'worse', 'at L, now its top tier, the Demote rule acts when its wait is over');
    assert.equal(told.find((notice) => notice.title.startsWith(KIMI))?.message,
      `5 of 16 first runs at tier XL passed (31 %), against 91 % for the other tier XL models (40 of 44). It still serves S, M and L. ${UNDO_OR_LOCK}`);

    // The engines check: Gemini 3.8 Flash is shown worse at M, 16 of 32, but not on claude. It is not moved.
    const skipped = entry(FLASH, 'SKIPPED_ENGINES_DISAGREE');
    assert.deepEqual([skipped.tier, skipped.before, skipped.after], ['M', { S: 'low', M: 'medium' }, { S: 'low', M: 'medium' }]);
    assert.deepEqual(skipped.evidence.engines, [{ engine: 'opencode', runs: 20, passes: 4 }, { engine: 'claude', runs: 12, passes: 12 }]);
    assert.deepEqual(counts(skipped.evidence), [16, 32, 144, 172]);
    row = await stored(FLASH);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.standing?.M?.state], [{ S: 'low', M: 'medium' }, null, null, 'worse']);
    assert.deepEqual(told.find((notice) => notice.title.startsWith(FLASH)), {
      title: 'Gemini 3.8 Flash was not moved: its results differ by engine',
      message: 'At tier M, 4 of 20 first runs passed on opencode and 12 of 12 on claude. Lock the row, or change which engines its provider runs on.',
      url: told[0].url,
    });

    // The gate: DeepSeek, Sol, Terra, Sonnet and Luna are all past it at M. One row is tried at L: not Luna, the
    // best of them, which its ratings hold back, but DeepSeek. Opening a trial is history, not a notification.
    const opened = entry(DEEPSEEK, 'TRIAL_OPENED');
    assert.deepEqual([opened.tier, opened.before, opened.after, counts(opened.evidence), opened.evidence.level], [
      'L', { S: 'low', M: 'medium' }, { S: 'low', M: 'medium' }, [23, 24, 137, 180], 0.90,
    ]);
    assert.ok(opened.evidence.lower! >= -0.10);
    row = await stored(DEEPSEEK);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.trialTier, row.trialStartedAt?.toISOString()], [
      { S: 'low', M: 'medium' }, null, null, 'L', day(0).toISOString(),
    ]);
    assert.deepEqual([row.standing?.L?.samples, row.standing?.L?.queue], [0, null], 'the trial\'s runs so far, at the tier tried');
    assert.deepEqual(await onTrial(), { L: DEEPSEEK });
    assert.equal(told.length, 4);
  });

  await t.test('days 1 and 2: nothing is decided or said twice, and a second demotion waits its 3 days', async () => {
    for (const on of [1, 2]) {
      const { decided, entries, told } = await evaluate(on);
      assert.deepEqual([decided, entries, told], [[], [], []], `day ${on}`);
    }
    assert.deepEqual((await stored(KIMI)).tiers, { S: 'low', M: 'high', L: 'high' });
    assert.equal((await stored(FLASH)).standing?.M?.skipped, true, 'the state the admins were told of goes on');
  });

  await t.test('day 3: the second demotion of the row, with both changes in effect', async () => {
    const first = (await stored(KIMI)).adjustment;
    const { decided, entry, told } = await evaluate(3);
    assert.deepEqual(decided, [[KIMI, 'DEMOTE', 'L']]);
    const second = entry(KIMI, 'DEMOTE');
    assert.deepEqual([second.before, second.after, counts(second.evidence)], [{ S: 'low', M: 'high', L: 'high' }, { S: 'low', M: 'high' }, [5, 16, 40, 44]]);
    const row = await stored(KIMI);
    assert.deepEqual([row.tiers, row.base], [{ S: 'low', M: 'high' }, { S: 'low', M: 'high', L: 'high', XL: 'max' }]);
    assert.ok(row.adjustment === second.id && second.id !== first, 'Undo reverses the newest');
    assert.deepEqual(told.map((notice) => notice.title), ['Kimi K3 no longer serves tier L']);
    assert.match(told[0].message, /against 91 % for the other tier L models \(40 of 44\)\. It still serves S and M\./);
  });

  await t.test('day 12: Promote, and the tier\'s next episode opens the same day', async () => {
    // DeepSeek's trial: 27 of 32 tier L tasks, against 96 of 120 of the runs no draw could take (§9.1).
    await episode(DEEPSEEK, [27, 5], [96, 24], [4, 5, 6, 7, 8, 9, 10, 11]);
    const { decided, entry, told } = await evaluate(12);
    assert.deepEqual(decided, [[DEEPSEEK, 'PROMOTE', 'L'], [SOL, 'TRIAL_OPENED', 'L']]);

    const promote = entry(DEEPSEEK, 'PROMOTE');
    assert.deepEqual([promote.tier, promote.before, promote.after], ['L', { S: 'low', M: 'medium' }, { S: 'low', M: 'medium', L: 'high' }]);
    assert.deepEqual(counts(promote.evidence), [27, 32, 96, 120]);
    assert.deepEqual([promote.evidence.row?.size, promote.evidence.bar?.size, promote.evidence.level], [32, 120, 0.90]);
    assert.equal((promote.evidence.lower! * 100).toFixed(1), '-6.4');
    assert.deepEqual(promote.evidence.window, { from: day(0).toISOString(), to: day(12).toISOString(), decayed: false });
    const row = await stored(DEEPSEEK);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.trialTier, row.trialStartedAt], [
      { S: 'low', M: 'medium', L: 'high' }, { S: 'low', M: 'medium' }, promote.id, null, null,
    ]);
    assert.deepEqual([row.standing?.L?.state, row.standing?.L?.passes, row.standing?.L?.samples, row.standing?.L?.effectiveSamples],
      ['below', 27, 32, 0], 'the trial samples that earned it the tier, and no run of its own there yet');
    assert.deepEqual(told, [{
      title: 'DeepSeek V4.1 Flash now also serves tier L',
      message: 'In its tier trial, 27 of 32 tier L tasks passed first time (84 %), against 80 % for the other models on the same kind of task (96 of 120). '
        + UNDO_OR_LOCK,
      url: told[0].url,
    }]);
    // Sol and Terra are level at the gate; Sol stands higher in the table. Luna is still held back by its ratings.
    assert.deepEqual(await onTrial(), { L: SOL });
  });

  await t.test('days 16 and 19: the promoted row keeps the tier it gained for 7 days, then loses it', async () => {
    // Twenty tier L tasks of its own since, and every one failed.
    await record(DEEPSEEK, 'L', 0, 20, { on: 12.5 });
    const early = await evaluate(16);
    assert.deepEqual([early.decided, early.told], [[], []]);
    let row = await stored(DEEPSEEK);
    assert.deepEqual([row.standing?.L?.state, row.standing?.L?.passes, row.standing?.L?.samples, row.tiers.L], ['worse', 27, 52, 'high']);

    const { decided, entry, told } = await evaluate(19);
    assert.deepEqual(decided, [[DEEPSEEK, 'DEMOTE', 'L']]);
    const demote = entry(DEEPSEEK, 'DEMOTE');
    assert.deepEqual([demote.before, demote.after, counts(demote.evidence)], [
      { S: 'low', M: 'medium', L: 'high' }, { S: 'low', M: 'medium' }, [27, 52, 141, 180],
    ]);
    row = await stored(DEEPSEEK);
    assert.deepEqual([row.tiers, row.base, row.adjustment], [{ S: 'low', M: 'medium' }, null, demote.id],
      'its tiers are the ones a person set again, and the demotion is what Undo reverses');
    assert.deepEqual(told.map((notice) => [notice.title, notice.message]), [[
      'DeepSeek V4.1 Flash no longer serves tier L',
      `27 of 52 first runs at tier L passed (52 %), against 78 % for the other tier L models (141 of 180). It still serves S and M. ${UNDO_OR_LOCK}`,
    ]]);
  });

  await t.test('day 20: ready to be promoted and shown worse at its top tier the same day, a row gets one change', async () => {
    // Sol's trial would promote it today: 27 of 32, against 32 of 40. Its own tier M tasks of the same day: 26, all
    // failed.
    await episode(SOL, [27, 5], [32, 8], [19.1, 19.3, 19.5, 19.7]);
    await record(SOL, 'M', 0, 26, { on: 19.5 });
    const { decided, entry, entries, told } = await evaluate(20);
    assert.deepEqual(decided, [[SOL, 'DEMOTE', 'M'], [TERRA, 'TRIAL_OPENED', 'L']]);
    const demote = entry(SOL, 'DEMOTE');
    assert.deepEqual([demote.before, demote.after, counts(demote.evidence)], [{ S: 'low', M: 'medium' }, { S: 'low' }, [22, 50, 138, 180]]);
    assert.deepEqual(demote.evidence.endedTrial, { tier: 'L', startedAt: day(12).toISOString() }, 'the demotion ended its episode');
    assert.deepEqual(entries.filter((candidate) => candidate.name === SOL).map((candidate) => candidate.kind), ['DEMOTE']);
    const row = await stored(SOL);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.trialTier], [{ S: 'low' }, { S: 'low', M: 'medium' }, demote.id, null]);
    assert.deepEqual(Object.keys(row.standing ?? {}), ['S']);
    assert.deepEqual(told.map((notice) => [notice.title, notice.message]), [[
      'GPT-6.2 Sol no longer serves tier M',
      `22 of 50 first runs at tier M passed (44 %), against 77 % for the other tier M models (138 of 180). It still serves S. ${UNDO_OR_LOCK}`,
    ]]);
    // The tier is free: Terra is tried. Not DeepSeek, a day after it lost L.
    assert.deepEqual(await onTrial(), { L: TERRA });
  });

  await t.test('day 26: Trial failed, with its entry and no notification; nothing of the row changes', async () => {
    // Terra's trial: 5 of 14, against 32 of 40.
    await episode(TERRA, [5, 9], [32, 8], [21, 22, 23, 24, 25]);
    const { decided, entry, told } = await evaluate(26);
    assert.deepEqual(decided, [[TERRA, 'TRIAL_FAILED', 'L'], [SONNET, 'TRIAL_OPENED', 'L']]);
    const failed = entry(TERRA, 'TRIAL_FAILED');
    assert.deepEqual([failed.tier, failed.before, failed.after, counts(failed.evidence), failed.evidence.level], [
      'L', { S: 'low', M: 'medium' }, { S: 'low', M: 'medium' }, [5, 14, 32, 40], 0.90,
    ]);
    assert.ok(failed.evidence.upper! < -0.10);
    assert.deepEqual(failed.evidence.window, { from: day(20).toISOString(), to: day(26).toISOString(), decayed: false });
    const row = await stored(TERRA);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.trialTier, row.trialStartedAt], [{ S: 'low', M: 'medium' }, null, null, null, null]);
    assert.deepEqual(Object.keys(row.standing ?? {}).sort(), ['M', 'S']);
    assert.deepEqual(told, [], 'a trial opening or ending is history, not a notification');
    assert.deepEqual(await onTrial(), { L: SONNET });
  });

  await t.test('day 40: Trial not proven for a row no trial run reached; rows inside their 60 days are not tried again', async () => {
    // Two trial runs in Sonnet's first 14 days.
    await record(SONNET, 'L', 2, 0, { on: 30, trial: true });
    const { decided, entry, told } = await evaluate(40);
    assert.deepEqual(decided, [[SONNET, 'TRIAL_NOT_PROVEN', 'L']]);
    const ended = entry(SONNET, 'TRIAL_NOT_PROVEN');
    assert.deepEqual([ended.tier, ended.before, ended.after, ended.evidence.endedBy, ended.evidence.rowPasses, ended.evidence.rowRuns], [
      'L', { S: 'low', M: 'medium' }, { S: 'low', M: 'medium' }, 'unreached', 2, 2,
    ]);
    const row = await stored(SONNET);
    assert.deepEqual([row.tiers, row.base, row.adjustment, row.trialTier], [{ S: 'low', M: 'medium' }, null, null, null]);
    assert.deepEqual(told, []);
    // Tier L has no episode, and four rows are past the gate at M: DeepSeek (demoted from L on day 19), Terra (failed
    // on day 26), Sonnet (not proven today) and Luna (its ratings). None is tried.
    assert.deepEqual(await onTrial(), {});
  });

  await t.test('days 78 to 80: a row is tried at the tier again when its 60 days are over, and not with Tier trials off', async () => {
    const waiting = await evaluate(78);
    assert.deepEqual([waiting.decided, await onTrial()], [[], {}], 'DeepSeek lost L 59 days ago');

    await sql.query('UPDATE model_tier_adaptive_state SET tier_trials = false WHERE id = 1');
    const off = await evaluate(79);
    assert.deepEqual([off.decided, await onTrial()], [[], {}], 'its wait is over, and no episode is opened while the draw is stopped');
    await sql.query('UPDATE model_tier_adaptive_state SET tier_trials = true WHERE id = 1');

    const { decided, told } = await evaluate(80);
    assert.deepEqual(decided, [[DEEPSEEK, 'TRIAL_OPENED', 'L']]);
    assert.deepEqual([await onTrial(), told], [{ L: DEEPSEEK }, []]);
  });

  await t.test('day 88: Trial not proven at 50 trial samples, with its entry and no notification', async () => {
    // DeepSeek's second trial: 37 of 50, against 96 of 120. Neither no worse nor worse, and its runs are spent.
    await episode(DEEPSEEK, [37, 13], [96, 24], [81, 82, 83, 84, 85, 86, 87]);
    const { decided, entry, told } = await evaluate(88);
    assert.deepEqual(decided, [[DEEPSEEK, 'TRIAL_NOT_PROVEN', 'L'], [TERRA, 'TRIAL_OPENED', 'L']]);
    const ended = entry(DEEPSEEK, 'TRIAL_NOT_PROVEN');
    assert.deepEqual([ended.tier, ended.before, ended.after, ended.evidence.endedBy, counts(ended.evidence)], [
      'L', { S: 'low', M: 'medium' }, { S: 'low', M: 'medium' }, 'runs', [37, 50, 96, 120],
    ]);
    assert.ok(ended.evidence.lower! < -0.10 && ended.evidence.upper! >= -0.10, 'between the two bounds');
    const row = await stored(DEEPSEEK);
    assert.deepEqual([row.tiers, row.base, row.trialTier, row.trialStartedAt], [{ S: 'low', M: 'medium' }, null, null, null]);
    assert.deepEqual(told, []);
    // Terra's trial failed on day 26: its 60 days are over, and it is still past the gate at M.
    assert.deepEqual(await onTrial(), { L: TERRA });
  });

  await t.test('the history holds every decision once, with no owner in it, and the admins heard of each change once', async () => {
    const history = (await sql.query<{ name: string; kind: string; tier: string; evidence: unknown }>(
      'SELECT row_name AS name, kind, tier, evidence FROM model_tier_event ORDER BY created_at, row_name, kind')).rows;
    assert.deepEqual(history.map((entry) => `${entry.name} ${entry.kind} ${entry.tier}`), [
      `${HAIKU} BENCH S`, `${DEEPSEEK} TRIAL_OPENED L`, `${FLASH} SKIPPED_ENGINES_DISAGREE M`, `${HYDROGEN} DEMOTE M`, `${KIMI} DEMOTE XL`,
      `${KIMI} DEMOTE L`,
      `${DEEPSEEK} PROMOTE L`, `${SOL} TRIAL_OPENED L`,
      `${DEEPSEEK} DEMOTE L`,
      `${TERRA} TRIAL_OPENED L`, `${SOL} DEMOTE M`,
      `${SONNET} TRIAL_OPENED L`, `${TERRA} TRIAL_FAILED L`,
      `${SONNET} TRIAL_NOT_PROVEN L`,
      `${DEEPSEEK} TRIAL_OPENED L`,
      `${DEEPSEEK} TRIAL_NOT_PROVEN L`, `${TERRA} TRIAL_OPENED L`,
    ]);
    const written = JSON.stringify(history);
    assert.ok(!written.includes(ownerA) && !written.includes(ownerB), 'counts, never an owner');
    assert.deepEqual(sent.map((notice) => notice.title).sort(), [
      'Claude Haiku 5.5 is no longer routed automatically',
      'DeepSeek V4.1 Flash no longer serves tier L',
      'DeepSeek V4.1 Flash now also serves tier L',
      'GPT-6.2 Sol no longer serves tier M',
      'Gemini 3.8 Flash was not moved: its results differ by engine',
      'Gemini 4 Hydrogen no longer serves tier M',
      'Kimi K3 no longer serves tier L',
      'Kimi K3 no longer serves tier XL',
    ]);
  });

  await t.test('an admin undoes and puts back what the job wrote, and the row is theirs for 30 days', async () => {
    // Undo, on day 100: Kimi K3's newest change, the loss of L. The earlier one, the loss of XL, stays its mark.
    const [lostXL, lostL] = (await sql.query<{ id: string }>(
      `SELECT id FROM model_tier_event WHERE row_id = $1 AND kind = 'DEMOTE' ORDER BY created_at`, [rowId(KIMI)])).rows;
    const undone = await admins.undo(admin, rowId(KIMI));
    assert.deepEqual([undone.tiers, undone.baseTiers, undone.adjustedBy, undone.canUndo], [
      { S: 'low', M: 'high', L: 'high' }, { S: 'low', M: 'high', L: 'high', XL: 'max' }, 'performance', true,
    ]);
    assert.equal((await stored(KIMI)).adjustment, lostXL.id);
    assert.ok((await sql.query('SELECT undone_at FROM model_tier_event WHERE id = $1', [lostL.id])).rows[0].undone_at);

    // Put back: Haiku is routed again. Its next 21 tier S tasks fail as the first did.
    const back = await admins.putBack(admin, rowId(HAIKU));
    assert.deepEqual([back.benchedAt, back.adjustment, back.tiers], [null, null, { S: 'low' }]);
    await record(HAIKU, 'S', 0, 21, { on: 101.1 });
    await record(SONNET, 'S', 34, 2, { on: 101.1 });

    // The day after next, the bench test holds on the runs since, and the row is the admin's for 30 days. (Terra's
    // second episode, which no run reached in 14 days, ends here.)
    const theirs = await evaluate(102);
    assert.deepEqual([theirs.decided, theirs.told], [[[TERRA, 'TRIAL_NOT_PROVEN', 'L']], []]);
    let row = await stored(HAIKU);
    assert.deepEqual([row.benched, row.standing?.S?.state, row.standing?.S?.samples], [null, 'worse', 21], 'only the runs since count');

    // Thirty days after the admin's change, the job acts on them.
    const after = await evaluate(131);
    assert.deepEqual(after.decided, [[HAIKU, 'BENCH', 'S']]);
    assert.deepEqual(counts(after.entry(HAIKU, 'BENCH').evidence), [0, 21, 34, 36]);
    row = await stored(HAIKU);
    assert.equal(row.benched?.toISOString(), day(131).toISOString());
    assert.deepEqual(after.told.map((notice) => notice.title), ['Claude Haiku 5.5 is no longer routed automatically']);
    // Kimi K3 kept the tier the admin gave back.
    assert.deepEqual((await stored(KIMI)).tiers, { S: 'low', M: 'high', L: 'high' });
  });
});
