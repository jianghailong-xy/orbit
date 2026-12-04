/**
 * The adaptive tiers' daily job, measuring (docs/model-tier-adaptive-design.md §7.1, §6.7, §6.8), on a real PostgreSQL:
 * the real ModelTierJob and ModelTierNotices over seeded run histories of two owners, evaluated day after day.
 *
 * What it holds: every cell's standing and its counts, each explored tier's queue and no queue for a tier that is not
 * explored, one SHOWN_WORSE entry with its notification when a cell is shown worse at a tier below its row's top and
 * none at the top, the date and the eligible first runs a day; and that none of it happens twice: not on a wake before
 * the day is over, not when two processes wake at once, not after an evaluation that stopped half-way, and never while
 * an admin's write holds the table's lock.
 *
 * The same evaluations decide, and these histories give them three things to decide: a row loses its top tier, a row
 * is tried a tier up, and a row is benched. They are counted here and held in model-tier-job-deciding.pg.spec.ts.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/model-tier-job.pg.spec.ts
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { Prisma, Task } from '@prisma/client';
import type { ModelTierEventEvidence } from '@orbit/shared';
import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { shownWorse } from '../tasks/model-routing';
import type { StoredStanding } from '../tasks/model-tier-evaluation';
import { TIER_EVIDENCE_RULE_VERSION } from '../tasks/model-tier-evidence';
import { modelTierTableOf, type ModelTierDb, type ModelTierSize } from '../tasks/model-tier-table';
import type { SessionFixture } from '../test-support/session-word';
import { ModelTierJob } from './model-tier-job';
import { ModelTierNotices } from './model-tier-notices';

const PG_URL = process.env.COORDINATOR_PG_URL;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const DAY_1 = new Date(Date.UTC(2026, 11, 1, 12));
const later = (days: number, hours = 0) => new Date(DAY_1.getTime() + days * DAY + hours * HOUR);

const SONNET = 'Claude Sonnet 5.5';
const FLASH = 'Gemini 3.8 Flash';
const HAIKU = 'Claude Haiku 5.5';
const KIMI = 'Kimi K3';
const DEEPSEEK = 'DeepSeek V4.1 Flash';
const GROK = 'Grok 4.7';
const SOL = 'GPT-6.2 Sol';
const TERRA = 'GPT-6.1 Terra';
const LUNA = 'GPT-6 Luna';
const HYDROGEN = 'Gemini 4 Hydrogen';

/** How each model's runs are recorded: the session's provider, engine and model. */
const RUNS_AS: Record<string, { provider: string; engine: string; model: string }> = {
  [SONNET]: { provider: 'claude', engine: 'claude', model: 'claude-sonnet-5-5' },
  'Claude Fable 5.2': { provider: 'claude', engine: 'claude', model: 'claude-fable-5-2' },
  [FLASH]: { provider: 'gemini', engine: 'opencode', model: 'gemini-3.8-flash' },
  [HAIKU]: { provider: 'claude', engine: 'claude', model: 'claude-haiku-5-5' },
  [KIMI]: { provider: 'kimi', engine: 'kimi', model: 'kimi-k3' },
  [DEEPSEEK]: { provider: 'deepseek', engine: 'opencode', model: 'deepseek-flash' },
  [GROK]: { provider: 'xai', engine: 'opencode', model: 'grok-4.7' },
  // An Antigravity id carries its level as a suffix.
  [HYDROGEN]: { provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-hydrogen-low' },
};

test('the daily job measures: standings, queues and SHOWN_WORSE, once a day whoever leads', {
  skip: !PG_URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(PG_URL);
  const sql = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(PG_URL!);
  const other = prismaClientFor(PG_URL!);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await other.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // ── two owners with an Agent each, and one admin to be told ──
  const [ownerA, ownerB] = [randomUUID(), randomUUID()];
  const agents = new Map<string, string>();
  for (const id of [ownerA, ownerB]) {
    await db.user.create({ data: { id, email: `${id}@tier-job.invalid`, name: 'owner', passwordHash: 'h' } });
    agents.set(id, (await db.workspace.create({ data: { ownerId: id, name: 'agent' } })).id);
  }
  const admin = randomUUID();
  await db.user.create({ data: { id: admin, email: `${admin}@tier-job.invalid`, name: 'admin', passwordHash: 'h', role: 'ADMIN' } });

  const table = await modelTierTableOf(db as unknown as ModelTierDb).rows();
  const rowId = (name: string) => {
    const row = table.find((entry) => entry.name === name);
    assert.ok(row, `the migrations seed ${name}`);
    return row.id;
  };
  const nameOf = (id: string) => table.find((entry) => entry.id === id)?.name ?? id;

  // ── histories ──
  interface First {
    owner?: string;
    tier?: ModelTierSize;
    /** Days before DAY_1 the run started and ended; `ended` null for one still running. */
    started?: number;
    ended?: number | null;
    outcome?: 'pass' | 'fail' | 'open';
    explore?: boolean;
  }
  /** One task's first work run on `name`, routed to its own tier. By default a pass at M that ended a day before DAY_1. */
  async function first(name: string, of: First = {}): Promise<Task> {
    const ownerId = of.owner ?? ownerA;
    const tier = of.tier ?? 'M';
    const outcome = of.outcome ?? 'pass';
    const started = of.started ?? 1;
    const ended = of.ended === undefined ? started : of.ended;
    const as = RUNS_AS[name];
    const subject = await db.task.create({ data: {
      ownerId, creatorType: 'USER', creatorId: ownerId, title: 'tier job task', assigneeId: agents.get(ownerId),
      completionCriterion: 'EVIDENCE_JUDGMENT', status: outcome === 'pass' ? 'DONE' : outcome === 'fail' ? 'FAILED' : 'IN_PROGRESS',
    } });
    const failed: SessionFixture = outcome === 'fail'
      ? { lastTurnOutcome: 'FAILED', error: 'acceptance command exited 1; expected 0' } : {};
    const status = ended === null ? 'RUNNING' : outcome === 'fail' ? 'FAILED' : 'SUCCEEDED';
    const session = await db.session.create({ data: {
      ownerId, creatorId: ownerId, title: 'tier job run', prompt: 'run', taskId: subject.id, workspaceId: agents.get(ownerId)!,
      startsTaskWork: true, ...as, effort: 'medium', turnState: turnStateOfWord(status),
      createdAt: later(-started), finishedAt: ended === null ? null : later(-ended), ...failed,
    } });
    await db.taskRouteDecision.create({ data: {
      ownerId, taskId: subject.id, requestToken: randomUUID(), sessionId: session.id, createdAt: later(-started),
      policyVersion: 6, applied: true, level: tier, pickLevel: tier, provider: as.provider, model: as.model, effort: 'medium',
      baseline: {}, features: { tierSource: 'hint' }, reasons: [],
      ...(of.explore ? { trialArm: 'explore', trialRowId: rowId(name) } : {}),
    } satisfies Prisma.TaskRouteDecisionUncheckedCreateInput });
    return subject;
  }
  const times = async (count: number, make: () => Promise<unknown>) => {
    for (let i = 0; i < count; i += 1) await make();
  };
  /** `passes` first passes and `fails` failures of a model at a tier, a day before DAY_1. */
  const record = async (name: string, tier: ModelTierSize, passes: number, fails: number, of: First = {}) => {
    await times(passes, () => first(name, { tier, ...of }));
    await times(fails, () => first(name, { tier, outcome: 'fail', ...of }));
  };

  // Tier M. Sonnet holds its own, over both owners; Kimi K3 (S to XL) and Hydrogen (S, M) pass 5 of 16; DeepSeek has
  // 6 settled runs and two still open; Grok has three passes and is locked.
  await record(SONNET, 'M', 30, 6);
  await record(SONNET, 'M', 10, 0, { owner: ownerB });
  await record(KIMI, 'M', 5, 9);
  await record(KIMI, 'M', 0, 2, { owner: ownerB });
  await record(HYDROGEN, 'M', 5, 11, { explore: true });
  await record(DEEPSEEK, 'M', 5, 1);
  await first(DEEPSEEK, { outcome: 'open', started: 2.5, ended: 2.4 });
  await first(DEEPSEEK, { outcome: 'open', started: 0.5, ended: null });
  await record(GROK, 'M', 3, 0);
  // Tier S. Sonnet again; Gemini 3.8 Flash (S, M) passes 4 of 16; Haiku, whose only tier is S, 4 of 16.
  await record(SONNET, 'S', 34, 2);
  await record(FLASH, 'S', 4, 12);
  await record(HAIKU, 'S', 4, 12);
  // Tier L: four runs, too few a day for the tier to be explored. Tier XL: none.
  await record('Claude Fable 5.2', 'L', 4, 0);
  await sql.query(`UPDATE model_tier SET auto_locked = true WHERE id = $1`, [rowId(GROK)]);
  // Kimi (top tier XL) and Gemini 3.8 Flash (top tier M) are shown worse below it, with too few runs at the top: the
  // Demote rule would now read the lower tier (§12). A person changed both 10 days ago, so each waits 30 days, and
  // this spec keeps measuring cells shown worse. The runs still count, having started after that.
  await sql.query(`UPDATE model_tier SET evidence_since = $2 WHERE id = ANY($1::uuid[])`,
    [[rowId(KIMI), rowId(FLASH)], new Date(DAY_1.getTime() - 10 * 86_400_000)]);

  // ── the job, as two apiserver processes would hold it ──
  const sent: Array<{ userId: string; title: string; message: string; url?: string }> = [];
  const push = {
    notifyOwner: async (userId: string, input: { title: string; message: string; url?: string }) => {
      if (userId === admin) sent.push({ userId, ...input });
      return {};
    },
  } as unknown as PushService;
  const jobOn = (client: typeof db) =>
    new ModelTierJob(client as unknown as PrismaService, new ModelTierNotices(client as unknown as PrismaService, push));
  const job = jobOn(db);

  type Stored = Record<string, StoredStanding | null>;
  /** Every row's standing as stored, by name. */
  const standings = async (): Promise<Stored> => Object.fromEntries(
    (await sql.query<{ name: string; standing: StoredStanding | null }>('SELECT name, standing FROM model_tier ORDER BY position')).rows
      .map((row) => [row.name, row.standing]));
  /** A tier's queue as stored: the rows by their place, which has to be 1, 2, 3 … with no gap. Each place has its
   *  part of the queue beside it, the cells owed runs before the ones keeping a share, and no other cell has a part. */
  const placedOf = (stored: Stored, tier: ModelTierSize) => {
    const cells = Object.entries(stored).flatMap(([name, standing]) => (standing?.[tier] ? [{ name, cell: standing[tier]! }] : []));
    const placed = cells.flatMap(({ name, cell }) => (typeof cell.queue === 'number' ? [{ name, place: cell.queue, part: cell.part }] : []))
      .sort((a, b) => a.place - b.place);
    assert.deepEqual(placed.map((entry) => entry.place), placed.map((_, index) => index + 1), `tier ${tier}'s places`);
    const owed = placed.filter((entry) => entry.part === 'below').length;
    assert.deepEqual(placed.map((entry) => entry.part), placed.map((_, index) => (index < owed ? 'below' : 'share')), `tier ${tier}'s parts`);
    assert.deepEqual(cells.filter(({ cell }) => cell.queue === null && 'part' in cell).map(({ name }) => name), [], `tier ${tier}: a part with no place`);
    return placed;
  };
  const queueOf = (stored: Stored, tier: ModelTierSize) => placedOf(stored, tier).map((entry) => entry.name);
  /** The rows of a tier's queue that are owed runs: its first part. */
  const owedOf = (stored: Stored, tier: ModelTierSize) => placedOf(stored, tier).filter((entry) => entry.part === 'below').map((entry) => entry.name);
  const cellOf = (stored: Stored, name: string, tier: ModelTierSize) => {
    const cell = stored[name]?.[tier];
    assert.ok(cell, `${name} has a standing at ${tier}`);
    return [cell.state, cell.passes, cell.samples, cell.open, cell.since] as const;
  };
  const events = async () => (await sql.query<{ name: string; kind: string; tier: string; before: unknown; after: unknown; evidence: ModelTierEventEvidence; actor: string | null; at: Date }>(
    `SELECT row_name AS name, kind, tier, tiers_before AS before, tiers_after AS after, evidence, actor_id AS actor, created_at AS at
       FROM model_tier_event ORDER BY created_at, row_name`)).rows;
  const state = async () => (await sql.query<{ at: Date | null; version: number | null; runs: Record<string, number> | null }>(
    'SELECT last_evaluated_at AS at, rule_version AS version, eligible_first_runs AS runs FROM model_tier_adaptive_state WHERE id = 1')).rows[0];
  const everything = async () => JSON.stringify([await standings(), await events(), await state()]);
  const day1 = DAY_1.toISOString();

  await t.test('the first evaluation writes every cell, each explored tier\'s queue, and what it counted', async () => {
    const updatedBefore = (await sql.query('SELECT id, updated_at FROM model_tier ORDER BY position')).rows;
    assert.equal((await modelTierTableOf(db as unknown as ModelTierDb).rows()).find((row) => row.name === SONNET)!.standing, null);

    const found = await job.wake(DAY_1);
    assert.ok(found, 'never evaluated before, so it is due');
    const stored = await standings();

    // A locked row is left alone: Grok has no standing, and its three passes still count in the others' bars.
    assert.equal(stored[GROK], null);
    // Every other row has a cell for each tier it holds now, one more for a tier it is tried at, and no other.
    const decided = await modelTierTableOf(db as unknown as ModelTierDb).rows();
    for (const row of decided.filter((entry) => entry.name !== GROK)) {
      assert.deepEqual(Object.keys(stored[row.name] ?? {}).sort(), [...Object.keys(row.tiers), ...(row.trial ? [row.trial.tier] : [])].sort(), row.name);
    }
    assert.deepEqual(decided.filter((row) => row.trial).map((row) => [row.name, row.trial!.tier]), [[SONNET, 'L']], 'Sonnet, past the gate at M');

    // Tier M.
    assert.deepEqual(cellOf(stored, SONNET, 'M'), ['share', 40, 46, 0, day1]);
    assert.deepEqual(stored[SONNET]!.M!.bar, { passes: 18, samples: 41 }, 'Kimi 5 of 16, Hydrogen 5 of 16, DeepSeek 5 of 6, Grok 3 of 3');
    assert.equal(stored[SONNET]!.M!.effectiveSamples.toFixed(3), '46.000', 'runs of one day weigh the same');
    assert.equal(stored[SONNET]!.M!.effectivePasses.toFixed(3), '40.000');
    assert.deepEqual(cellOf(stored, KIMI, 'M'), ['worse', 5, 16, 0, day1]);
    assert.deepEqual(stored[KIMI]!.M!.bar, { passes: 53, samples: 71 });
    // Hydrogen (S, M) was shown worse at M too, its top tier: the Demote rule took the tier in this evaluation.
    assert.deepEqual(Object.keys(stored[HYDROGEN]!), ['S']);
    assert.deepEqual(cellOf(stored, DEEPSEEK, 'M'), ['below', 5, 6, 2, day1], 'a run not judged yet and one still running are open');
    assert.deepEqual(cellOf(stored, FLASH, 'M'), ['below', 0, 0, 0, day1]);
    // Tier S. Haiku's only tier is S, where it is the bench test that shows a row worse, from 20 first runs: 16 are
    // too few, though the same 4 of 16 show Gemini 3.8 Flash worse.
    assert.deepEqual(cellOf(stored, SONNET, 'S'), ['share', 34, 36, 0, day1]);
    assert.deepEqual(cellOf(stored, FLASH, 'S'), ['worse', 4, 16, 0, day1]);
    assert.deepEqual(cellOf(stored, HAIKU, 'S'), ['below', 4, 16, 0, day1]);
    assert.deepEqual(stored[HAIKU]!.S!.bar, { passes: 38, samples: 52 });
    // Tier L: Fable's four runs have no bar to be held against.
    assert.deepEqual(cellOf(stored, 'Claude Fable 5.2', 'L'), ['below', 4, 4, 0, day1]);
    assert.equal(stored['Claude Fable 5.2']!.L!.bar, undefined);

    // The queues: first the cells below the minimum, which are all below it since today and so stand in the table's
    // order, then the cells in the share. A cell shown worse and a locked row's cells are not in one.
    assert.deepEqual(queueOf(stored, 'M'), [FLASH, DEEPSEEK, SOL, TERRA, LUNA, SONNET]);
    assert.deepEqual(queueOf(stored, 'S'), [HAIKU, KIMI, DEEPSEEK, SOL, TERRA, LUNA, HYDROGEN, SONNET]);
    // The part of the queue each stands in is written beside its place: all but Sonnet are owed runs, DeepSeek too,
    // whose two open runs make eight of the 20.
    assert.deepEqual(owedOf(stored, 'M'), [FLASH, DEEPSEEK, SOL, TERRA, LUNA]);
    assert.deepEqual(owedOf(stored, 'S'), [HAIKU, KIMI, DEEPSEEK, SOL, TERRA, LUNA, HYDROGEN]);
    // L and XL had fewer than 2 eligible first runs a day: not explored, so nothing is queued there.
    assert.deepEqual(queueOf(stored, 'L'), []);
    assert.deepEqual(queueOf(stored, 'XL'), []);

    // What it counted: the eligible first runs of the days since the pick tier was first recorded, over no fewer
    // than seven, and the date and the rules' version.
    const counted = await state();
    assert.equal(counted.at?.toISOString(), day1);
    assert.equal(counted.version, TIER_EVIDENCE_RULE_VERSION);
    assert.deepEqual(Object.fromEntries(Object.entries(counted.runs!).map(([tier, runs]) => [tier, runs.toFixed(2)])), {
      S: (68 / 7).toFixed(2), M: (89 / 7).toFixed(2), L: (4 / 7).toFixed(2), XL: '0.00',
    });
    assert.deepEqual(found.eligibleFirstRuns, counted.runs);

    // A standing is no edit of the row, and this process's copy of the table is read again at once.
    assert.deepEqual((await sql.query('SELECT id, updated_at FROM model_tier ORDER BY position')).rows, updatedBefore);
    const copy = await modelTierTableOf(db as unknown as ModelTierDb).rows();
    assert.equal(copy.find((row) => row.name === SONNET)!.standing?.M?.state, 'share');
    assert.deepEqual([SONNET, DEEPSEEK, KIMI].map((name) => copy.find((row) => row.name === name)!.standing?.M?.part), ['share', 'below', undefined]);
    // Routing reads it: Kimi K3 ranks last at M, and at L and XL too until it has first runs of its own there.
    const kimi = copy.find((row) => row.name === KIMI)!;
    assert.deepEqual((['S', 'M', 'L', 'XL'] as const).map((tier) => shownWorse(kimi, tier)?.tier ?? null), [null, 'M', 'M', 'M']);
  });

  await t.test('a cell shown worse below its row\'s top tier is one history entry and one notification; at the top, neither', async () => {
    const all = await events();
    const written = all.filter((event) => event.kind === 'SHOWN_WORSE');
    assert.deepEqual(written.map((event) => [event.name, event.kind, event.tier, event.actor, event.at.toISOString()]), [
      [FLASH, 'SHOWN_WORSE', 'S', null, day1],
      [KIMI, 'SHOWN_WORSE', 'M', null, day1],
    ], 'not Hydrogen, shown worse at M, its top tier: that is the Demote rule\'s to act on');
    const decided = all.filter((event) => event.kind !== 'SHOWN_WORSE');
    assert.deepEqual(decided.map((event) => [event.name, event.kind, event.tier]), [[SONNET, 'TRIAL_OPENED', 'L'], [HYDROGEN, 'DEMOTE', 'M']]);
    assert.deepEqual(decided[1].evidence.split, [{ provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-hydrogen-low', runs: 16, passes: 5 }],
      'an Antigravity id is its row\'s without the level suffix');
    const [flash, kimi] = written;
    assert.deepEqual([kimi.before, kimi.after], [{ S: 'low', M: 'high', L: 'high', XL: 'max' }, { S: 'low', M: 'high', L: 'high', XL: 'max' }]);
    assert.deepEqual([flash.before, flash.after], [{ S: 'low', M: 'medium' }, { S: 'low', M: 'medium' }]);

    const numbers = kimi.evidence;
    assert.deepEqual([numbers.rowPasses, numbers.rowRuns, numbers.barPasses, numbers.barRuns], [5, 16, 53, 71]);
    assert.deepEqual([numbers.row!.size.toFixed(2), numbers.row!.rate.toFixed(4)], ['16.00', (5 / 16).toFixed(4)]);
    assert.deepEqual([numbers.bar!.size.toFixed(2), numbers.bar!.rate.toFixed(4)], ['71.00', (53 / 71).toFixed(4)]);
    assert.equal(numbers.difference!.toFixed(4), (5 / 16 - 53 / 71).toFixed(4));
    assert.ok(numbers.upper! < -0.10 && numbers.lower! < numbers.upper!, 'shown worse: the upper bound is under the margin');
    assert.deepEqual([numbers.level, numbers.margin, numbers.ruleVersion], [0.95, 0.10, TIER_EVIDENCE_RULE_VERSION]);
    assert.deepEqual(numbers.window, { from: later(-90).toISOString(), to: day1, decayed: true });
    assert.deepEqual([numbers.strataUsed, numbers.strataLeftOut], [['evidence/hint'], []]);
    assert.equal(numbers.owners, 2, 'both owners\' tasks are counted, and neither is named');
    assert.deepEqual(numbers.split, [{ provider: 'kimi', engine: 'kimi', model: 'kimi-k3', runs: 16, passes: 5 }]);
    assert.deepEqual(numbers.presumedTiers, ['L', 'XL']);
    assert.deepEqual([flash.evidence.rowPasses, flash.evidence.rowRuns, flash.evidence.barPasses, flash.evidence.barRuns], [4, 16, 38, 52]);
    assert.deepEqual(flash.evidence.presumedTiers, ['M']);
    assert.ok(!JSON.stringify(all).includes(ownerA) && !JSON.stringify(all).includes(ownerB));

    assert.deepEqual(sent.map((notice) => notice.title).sort(), [
      'Gemini 3.8 Flash is below the other tier S models',
      'Gemini 4 Hydrogen no longer serves tier M',
      'Kimi K3 is below the other tier M models',
    ]);
    const told = sent.find((notice) => notice.title.startsWith('Kimi'))!;
    assert.equal(told.message,
      '5 of 16 first runs at tier M passed (31 %), against 75 % for the other tier M models (53 of 71). '
      + 'It keeps tiers S, M, L and XL: only a model\'s top tier is changed automatically, and tiers L and XL have too few runs to judge it there. '
      + 'It now ranks last at M, L and XL and gets no more exploration runs at M. '
      + 'Change its tiers or lock it in Admin → Model tiers.');
    assert.match(told.url ?? '', /\/admin\/model-tiers$/);
  });

  await t.test('a wake before the day is over evaluates nothing, and neither does one with Adaptive tiers off', async () => {
    const before = await everything();
    assert.equal(await job.wake(DAY_1), null, 'a restart in the same minute');
    assert.equal(await jobOn(other).wake(later(0, 23)), null, 'another process, 23 hours on');
    await sql.query('UPDATE model_tier_adaptive_state SET enabled = false WHERE id = 1');
    assert.equal(await job.wake(later(1)), null, 'due, and switched off');
    assert.equal(await everything(), before);
    assert.equal(sent.length, 3);
    await sql.query('UPDATE model_tier_adaptive_state SET enabled = true WHERE id = 1');
  });

  await t.test('the next day: each state keeps its date, a new one starts today, and nothing is announced twice', async () => {
    // Five more failures bring Haiku to 21 first runs, and Grok is unlocked.
    await times(5, () => first(HAIKU, { tier: 'S', outcome: 'fail', started: -0.4 }));
    await sql.query(`UPDATE model_tier SET auto_locked = false WHERE id = $1`, [rowId(GROK)]);
    const day2 = later(1).toISOString();

    assert.ok(await job.wake(later(1)));
    const stored = await standings();
    assert.deepEqual(cellOf(stored, SONNET, 'M'), ['share', 40, 46, 0, day1]);
    assert.deepEqual(cellOf(stored, KIMI, 'M'), ['worse', 5, 16, 0, day1]);
    assert.deepEqual(cellOf(stored, DEEPSEEK, 'M'), ['below', 5, 6, 2, day1]);
    // The bench test holds from 20 first runs: Haiku is shown worse at S, its only and so its top tier.
    assert.deepEqual(cellOf(stored, HAIKU, 'S'), ['worse', 4, 21, 0, day2]);
    assert.ok(stored[HAIKU]!.S!.effectiveSamples >= 20 && stored[HAIKU]!.S!.effectiveSamples < 21, 'yesterday\'s runs weigh a little less than today\'s');
    assert.deepEqual(cellOf(stored, GROK, 'M'), ['below', 3, 3, 0, day2]);
    // Grok is below the minimum since today, so it waits behind the cells that were below it yesterday, whatever its
    // position in the table; Haiku has left tier S's queue.
    assert.deepEqual(queueOf(stored, 'M'), [FLASH, DEEPSEEK, SOL, TERRA, LUNA, GROK, SONNET]);
    assert.deepEqual(queueOf(stored, 'S'), [KIMI, DEEPSEEK, SOL, TERRA, LUNA, HYDROGEN, GROK, SONNET]);
    assert.deepEqual(owedOf(stored, 'M'), [FLASH, DEEPSEEK, SOL, TERRA, LUNA, GROK]);

    // Kimi and Gemini 3.8 Flash are still shown worse: no second entry. The one entry and the one notification of the
    // day are Haiku's bench.
    assert.deepEqual((await events()).filter((event) => event.at.toISOString() === day2).map((event) => [event.name, event.kind]), [[HAIKU, 'BENCH']]);
    assert.deepEqual(sent.slice(3).map((notice) => notice.title), ['Claude Haiku 5.5 is no longer routed automatically']);
    assert.equal((await state()).at?.toISOString(), day2);
  });

  await t.test('two processes that both wake when a day is due evaluate it once', async () => {
    const day3 = later(2);
    const done = await Promise.all([job.wake(day3), jobOn(other).wake(day3)]);
    assert.equal(done.filter(Boolean).length, 1, 'the second waits for the lock, finds the date, and stops');
    assert.equal((await state()).at?.toISOString(), day3.toISOString());
    assert.equal((await events()).length, 5);
    assert.equal(sent.length, 4);
  });

  await t.test('an evaluation waits for an admin\'s write of the table, and is not due twice after it', async () => {
    const day4 = later(3);
    const admins = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 5_000 });
    await admins.connect();
    try {
      await admins.query('BEGIN');
      await admins.query('SELECT pg_advisory_xact_lock(4002143, 0)');
      let settled = false;
      const waking = job.wake(day4).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 750));
      assert.equal(settled, false, 'it holds the same lock, so it waits');
      assert.equal((await state()).at?.toISOString(), later(2).toISOString());
      // The admin locks Kimi K3 in that write.
      await admins.query(`UPDATE model_tier SET auto_locked = true WHERE id = $1`, [rowId(KIMI)]);
      await admins.query('COMMIT');
      assert.ok(await waking);
    } finally {
      await admins.end().catch(() => undefined);
    }
    // It judged the table as the admin left it: Kimi K3 is locked, so its cells keep their counts and leave the queue.
    const stored = await standings();
    assert.deepEqual(cellOf(stored, KIMI, 'M'), ['worse', 5, 16, 0, day1]);
    assert.equal(stored[KIMI]!.S!.queue, null);
    assert.deepEqual(queueOf(stored, 'S'), [DEEPSEEK, SOL, TERRA, LUNA, HYDROGEN, GROK, SONNET]);
    assert.equal((await state()).at?.toISOString(), day4.toISOString());
  });

  await t.test('an evaluation that stops half-way leaves nothing, and the next wake does the whole of it once', async () => {
    const day5 = later(4);
    // Three more passes for DeepSeek, and Kimi K3 is unlocked: this evaluation has standings to move.
    await record(DEEPSEEK, 'M', 3, 0, { started: -3.5 });
    await sql.query(`UPDATE model_tier SET auto_locked = false WHERE id = $1`, [rowId(KIMI)]);
    await sql.query(`
      CREATE FUNCTION tier_job_stop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the process died here'; END $$;
      CREATE TRIGGER tier_job_stop BEFORE UPDATE ON model_tier_adaptive_state FOR EACH ROW EXECUTE FUNCTION tier_job_stop();
    `);
    const before = await everything();
    await assert.rejects(job.wake(day5), /the process died here/);
    assert.equal(await everything(), before, 'the standings it had written went with the transaction');
    await sql.query('DROP TRIGGER tier_job_stop ON model_tier_adaptive_state; DROP FUNCTION tier_job_stop();');

    // Another process takes over an hour later.
    const hourLater = later(4, 1);
    assert.ok(await jobOn(other).wake(hourLater));
    const stored = await standings();
    assert.deepEqual(cellOf(stored, DEEPSEEK, 'M'), ['below', 8, 9, 2, day1]);
    // Kimi K3 was shown worse all along: unlocking it starts no new state, so there is no new entry.
    assert.deepEqual(cellOf(stored, KIMI, 'M'), ['worse', 5, 16, 0, day1]);
    assert.equal((await events()).length, 5);
    assert.equal(sent.length, 4);
    assert.equal((await state()).at?.toISOString(), hourLater.toISOString());
    assert.equal(await job.wake(later(4, 2)), null, 'and the day is done');
  });
});
