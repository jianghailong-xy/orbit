import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import {
  AgentProvider,
  codexAccountOfEnv,
  codexAccountSnapshot,
  codexRateLimitResetOf,
  planUsageBlockedUntil,
  planUsageReported,
  type PlanUsage,
  type PlanUsageRateLimitReset,
  type PlanUsageSnapshot,
  type RunnerEngineHealth,
  type RunnerHeartbeatRequest,
} from '@orbit/shared';
import { storeRefreshedCodexResetBlock } from '../runner-api/codex-reset-plan-usage';
import { RunnerApiController, type RetryPlanTransaction, type UsageLimitTransaction } from '../runner-api/runner-api.controller';
import { transactionDouble } from '../test-support/prisma-transaction-double';
import { CLAUDE_ACCOUNT_MOVE_V1, CODEX_ACCOUNT_MOVE_V1 } from './account-move-capability';
import { resolveProviderExec } from './custom-provider';
import {
  accountAfterUsageLimit,
  accountAfterUsageLimitAt,
  accountBeforeDispatch,
  accountLabel,
  accountSwitchNotice,
  automaticAccount,
  automaticCodexAccount,
  runAccount,
  sanitizePlanUsageAccounts,
} from './plan-usage-accounts';
import type { AccountRunner } from './account';

/**
 * Codex plan usage by account. A runner with more than one Codex account reports Default's quota as
 * its Codex snapshot's own windows and every other account's under `accounts`
 * (src/runner-go/codex_account_usage.go). Here the heartbeat's planUsage write stores each account
 * as its own snapshot — read back, no account's windows are another's, whatever the Default reset
 * block's compare-and-set does to the snapshot around them — and a run's quota is judged by the
 * account it spends.
 *
 * The runner row is an in-memory double whose `updateMany` matches `planUsage` by JSON value, as
 * PostgreSQL compares jsonb (the same double codex-reset-plan-usage.spec.ts drives).
 */

const FIXTURES = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../contracts/codex-rate-limit-reset.fixtures.json'), 'utf8'),
) as { heartbeats: Record<'nestedReset', RunnerHeartbeatRequest> };

const RUNNER = { id: '11111111-1111-4111-8111-111111111111', version: null };
/** The fixture heartbeat's process. */
const A = '6f1c2b7e-4d3a-4b8e-9c21-7a5e0d3f9b12';
/** Work: an account the runner added, by its slot id. */
const WORK = '3fa91c2e';
const WORK_HOME = '/root/.orbit/codex-accounts/3fa91c2e';
const NOW = new Date('2026-09-11T04:22:00Z');
/** When Default's and Work's windows reset: far enough out that a gate reading the real clock
 *  still finds them ahead of it. */
const DEFAULT_RESET = '2099-01-01T08:00:00Z';
const WORK_RESET = '2099-01-01T09:30:00Z';

const clone = <T>(value: T): T => structuredClone(value);

/** A runner as the account helpers read it: its report, its quota and its pauses, with no Default
 *  removed from Orbit. */
const on = (engines: unknown, planUsage: unknown = null, accountPauses: unknown = null): AccountRunner =>
  ({ engines, defaultRemoved: [], accountPauses, planUsage, noLoginFor: null });

const window = (utilization: number, resetsAt: string) => ({ utilization, resetsAt, label: '5h limit', windowDurationMins: 300 });

/** Work's snapshot as the runner reads it: its own windows, never a reset block. */
const work = (utilization: number, resetsAt = WORK_RESET): PlanUsageSnapshot => ({
  provider: AgentProvider.CODEX,
  primary: window(utilization, resetsAt),
  limitId: 'codex',
  rateLimits: [{ limitId: 'codex', primary: window(utilization, resetsAt) }],
  fetchedAt: '2026-09-11T04:21:40Z',
});

/**
 * The contract's nested heartbeat from process A, Default's window `defaultUsed`% spent, its block
 * changed by `block`, and Work's snapshot beside Default's.
 */
function beat(defaultUsed: number, workSnapshot: PlanUsageSnapshot | null, block: Partial<PlanUsageRateLimitReset> = {}): RunnerHeartbeatRequest {
  const fixture = clone(FIXTURES.heartbeats.nestedReset);
  const codex = fixture.planUsage!.codex!;
  codex.primary!.utilization = defaultUsed;
  codex.rateLimits![0].primary!.utilization = defaultUsed;
  codex.rateLimitReset = { ...codex.rateLimitReset!, ...block };
  if (workSnapshot) codex.accounts = { [WORK]: workSnapshot };
  return fixture;
}

function jsonEqual(left: unknown, right: unknown): boolean {
  try {
    assert.deepStrictEqual(left, right);
    return true;
  } catch {
    return false;
  }
}

function harness(initial: unknown = null) {
  const row = { planUsage: clone(initial), writes: 0 };
  const prisma = {
    runnerPresence: { upsert: async () => ({}) },
    runner: {
      update: async () => ({ maxConcurrent: 4, minFreeDiskMb: null }),
      findUnique: async ({ select }: { select?: Record<string, boolean> }) =>
        select?.planUsage ? { planUsage: clone(row.planUsage) } : null,
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!('planUsage' in data)) return { count: 0 };
        const filter = where.planUsage as { equals: unknown } | undefined;
        const matches =
          filter === undefined || (filter.equals === Prisma.AnyNull ? row.planUsage === null : jsonEqual(filter.equals, row.planUsage));
        if (!matches) return { count: 0 };
        row.planUsage = clone(data.planUsage);
        row.writes += 1;
        return { count: 1 };
      },
    },
    session: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    workspace: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
  };
  const realtime = { drainCancellations: async () => [], drainArtifactRequests: async () => [] };
  const controller = new RunnerApiController(
    prisma as never,
    {} as never,
    realtime as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  return {
    row,
    prisma,
    heartbeat: (dto: RunnerHeartbeatRequest) => controller.heartbeat(RUNNER, clone(dto)),
    /** The stored Codex snapshot of one account, as every reader takes it. */
    account: (id: string) => codexAccountSnapshot((row.planUsage as PlanUsage).codex!, id),
  };
}

test("a heartbeat stores each Codex account as its own snapshot, and each reads back as its own", async () => {
  const h = harness();
  await h.heartbeat(beat(62, work(8)));

  assert.equal(h.row.writes, 1);
  assert.equal(h.account('default')!.primary!.utilization, 62);
  assert.equal(h.account(WORK)!.primary!.utilization, 8);
  assert.deepEqual(h.account(WORK), work(8), "Work's snapshot is stored exactly as reported");
  // Default's reset block is Default's: stored where it always was, and nowhere on Work.
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage), beat(62, null).planUsage!.codex!.rateLimitReset);
  assert.equal(h.account(WORK)!.rateLimitReset, undefined);
  assert.equal(h.account('default')!.accounts, undefined, "Default's part does not carry the others");
  // The Claude snapshot beside it is untouched.
  assert.deepEqual((h.row.planUsage as PlanUsage).claude, FIXTURES.heartbeats.nestedReset.planUsage!.claude);
});

test('a later heartbeat moves each account by its own report, even where the Default block it carries is refused', async () => {
  const h = harness();
  await h.heartbeat(beat(62, work(8), { fetchedAt: '2026-09-11T04:21:31.000Z', sequence: 8 }));
  const stored = codexRateLimitResetOf(h.row.planUsage as PlanUsage);
  // An older read of Default's block: the compare-and-set keeps the stored one and rewrites the
  // snapshot around it. Both accounts' windows are still the ones this heartbeat reported.
  await h.heartbeat(beat(70, work(9), { fetchedAt: '2026-09-11T04:21:30.123Z', sequence: 7 }));
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage), stored, 'the refused block did not replace the stored one');
  assert.equal(h.account('default')!.primary!.utilization, 70);
  assert.equal(h.account(WORK)!.primary!.utilization, 9);

  // A report of Default alone leaves no stale Work behind, and a report of both brings it back.
  await h.heartbeat(beat(71, null, { fetchedAt: '2026-09-11T04:21:50.000Z', sequence: 9 }));
  assert.equal(h.account(WORK), undefined);
  assert.equal(h.account('default')!.primary!.utilization, 71);
  await h.heartbeat(beat(72, work(10), { fetchedAt: '2026-09-11T04:21:55.000Z', sequence: 10 }));
  assert.equal(h.account('default')!.primary!.utilization, 72);
  assert.equal(h.account(WORK)!.primary!.utilization, 10);
});

test("the block a reset refresh writes lands on Default and leaves Work's snapshot where it was", async () => {
  const h = harness();
  await h.heartbeat(beat(62, work(8)));
  const refreshed = {
    ...codexRateLimitResetOf(h.row.planUsage as PlanUsage)!,
    fetchedAt: '2026-09-11T04:21:45.000Z',
    sequence: 9,
    rateLimitResetCredits: { availableCount: 6, credits: null },
  };
  assert.equal(await storeRefreshedCodexResetBlock(h.prisma as never, RUNNER.id, refreshed, A), true);
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage), refreshed);
  assert.deepEqual(h.account(WORK), work(8));
  assert.equal(h.account('default')!.primary!.utilization, 62);
});

test('a heartbeat carrying only other accounts stores no quota and no block for Default', async () => {
  const h = harness();
  await h.heartbeat(beat(62, work(8)));
  // A runner process that has read Work but not yet Default reports Work on a snapshot holding
  // nothing of Default's. Grafting the stored block onto it would read as usage data (contract §2).
  const onlyWork: RunnerHeartbeatRequest = {
    ...clone(FIXTURES.heartbeats.nestedReset),
    planUsage: { codex: { provider: AgentProvider.CODEX, accounts: { [WORK]: work(8) } } },
  };
  await h.heartbeat(onlyWork);
  assert.deepEqual(h.row.planUsage, onlyWork.planUsage);
  assert.equal(codexRateLimitResetOf(h.row.planUsage as PlanUsage), undefined);
  assert.equal(h.account('default'), undefined);
  assert.equal(planUsageReported(h.row.planUsage as PlanUsage, 'codex', 'default'), false);
  assert.equal(h.account(WORK)!.primary!.utilization, 8);
  // Nor does a reset refresh give such a snapshot a block of its own.
  const block = beat(62, null).planUsage!.codex!.rateLimitReset!;
  assert.equal(await storeRefreshedCodexResetBlock(h.prisma as never, RUNNER.id, { ...block, sequence: 99 }, A), false);
  assert.equal(codexRateLimitResetOf(h.row.planUsage as PlanUsage), undefined);
});

test('an account entry is stored as that account’s own windows, under an id a runner could have added', async () => {
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`0000000${i.toString(16)}`.slice(-8), work(i)]));
  const reported: PlanUsage = {
    provider: AgentProvider.CODEX,
    primary: window(62, DEFAULT_RESET),
    accounts: {
      // Default is the snapshot's own windows, never an entry.
      default: work(1),
      '3FA91C2E': work(2),
      '../x': work(3),
      [WORK]: { ...work(8), rateLimitReset: beat(62, null).planUsage!.codex!.rateLimitReset, accounts: { [WORK]: work(4) } },
      'deadbeef': 'not a snapshot' as unknown as PlanUsageSnapshot,
    },
  };
  // Work's own reset block stays on it (contract v2 §12.1); its nested `accounts` does not.
  const workBlock = beat(62, null).planUsage!.codex!.rateLimitReset!;
  assert.deepEqual(sanitizePlanUsageAccounts(reported), {
    provider: AgentProvider.CODEX,
    primary: window(62, DEFAULT_RESET),
    accounts: { [WORK]: { ...work(8), rateLimitReset: workBlock } },
  });
  // Nested: the other runtimes' snapshots are left as reported.
  const nested = sanitizePlanUsageAccounts({ claude: { provider: AgentProvider.CLAUDE }, codex: { provider: AgentProvider.CODEX, accounts: many } });
  assert.equal(Object.keys(nested.codex!.accounts!).length, 16);
  assert.deepEqual(nested.claude, { provider: AgentProvider.CLAUDE });
  // Nothing usable left: no `accounts` at all, which reads as a runner with one account.
  assert.deepEqual(sanitizePlanUsageAccounts({ provider: AgentProvider.CODEX, accounts: { default: work(1) } }), { provider: AgentProvider.CODEX });
  const plain = { provider: AgentProvider.CODEX, primary: window(5, DEFAULT_RESET) } as PlanUsage;
  assert.equal(sanitizePlanUsageAccounts(plain), plain, 'a report without accounts is passed through untouched');
  // Each account's own windows ride under its engine's snapshot, and are sanitized the same way
  // there — Claude Code keeps a login per CLAUDE_CONFIG_DIR too.
  const claudeNested = sanitizePlanUsageAccounts({
    claude: {
      provider: AgentProvider.CLAUDE,
      fiveHour: window(12, DEFAULT_RESET),
      accounts: { [WORK]: { provider: AgentProvider.CLAUDE, fiveHour: window(44, DEFAULT_RESET) } },
    },
  });
  assert.deepEqual(Object.keys(claudeNested.claude!.accounts!), [WORK]);
  assert.equal(claudeNested.claude!.fiveHour!.utilization, 12, "Default's own window is untouched");

  const h = harness();
  await h.heartbeat({ ...beat(62, null), planUsage: { codex: { ...beat(62, null).planUsage!.codex!, accounts: reported.accounts } } });
  assert.deepEqual(Object.keys((h.row.planUsage as PlanUsage).codex!.accounts!), [WORK]);
  assert.deepEqual(h.account(WORK)!.rateLimitReset, workBlock, "Work's block is stored under Work");
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK), workBlock);
});

/** The contract's per-account heartbeat: Default and two added Codex slots, each with its own block. */
const PER_ACCOUNT = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../contracts/codex-rate-limit-reset.fixtures.json'), 'utf8'),
).heartbeats.perAccount as RunnerHeartbeatRequest;
const SPARE = '7b04d1e9';

/** The per-account fixture with Work's block changed by `work`, and Default's by `default`. */
function perAccount(work: Partial<PlanUsageRateLimitReset> = {}, defaults: Partial<PlanUsageRateLimitReset> = {}): RunnerHeartbeatRequest {
  const fixture = clone(PER_ACCOUNT);
  const codex = fixture.planUsage!.codex!;
  codex.rateLimitReset = { ...codex.rateLimitReset!, ...defaults };
  codex.accounts![WORK].rateLimitReset = { ...codex.accounts![WORK].rateLimitReset!, ...work };
  return fixture;
}

test("sanitizePlanUsageAccounts keeps each Codex account's well-formed reset block and drops a malformed one", () => {
  const reported = clone(PER_ACCOUNT.planUsage!);
  const blocks = reported.codex!.accounts!;
  // As the runner reports it, every block is kept, each on its own account.
  assert.deepEqual(sanitizePlanUsageAccounts(reported), reported);
  assert.equal(codexRateLimitResetOf(sanitizePlanUsageAccounts(reported), WORK)!.accountFingerprint, 'cxa1_ba0f094a2ee93e11858a0c7e88850745');
  assert.equal(codexRateLimitResetOf(sanitizePlanUsageAccounts(reported), SPARE)!.support, 'CREDITS_UNAVAILABLE');

  // Malformed blocks go, and only they do: the account's windows stay, and the other account's block too.
  const malformed: unknown[] = [
    'not a block',
    null,
    { ...blocks[WORK].rateLimitReset, protocolVersion: 2 },
    { ...blocks[WORK].rateLimitReset, accountFingerprint: 'alice@example.com' },
    { ...blocks[WORK].rateLimitReset, fetchedAt: 'yesterday' },
    { ...blocks[WORK].rateLimitReset, sequence: 0 },
  ];
  for (const block of malformed) {
    const bad = clone(reported);
    (bad.codex!.accounts![WORK] as Record<string, unknown>).rateLimitReset = block;
    const kept = sanitizePlanUsageAccounts(bad);
    assert.equal(kept.codex!.accounts![WORK].rateLimitReset, undefined, JSON.stringify(block));
    assert.deepEqual(kept.codex!.accounts![WORK], (({ rateLimitReset: _b, ...own }) => own)(blocks[WORK]), 'its windows are kept');
    assert.deepEqual(kept.codex!.accounts![SPARE], blocks[SPARE], "the other account's block is kept");
    assert.deepEqual(kept.codex!.rateLimitReset, reported.codex!.rateLimitReset, "Default's block is untouched");
  }

  // The flat snapshot of an older runner, the same way.
  const flat = sanitizePlanUsageAccounts({ ...clone(reported.codex!), accounts: { [WORK]: clone(blocks[WORK]) } });
  assert.deepEqual(flat.accounts![WORK].rateLimitReset, blocks[WORK].rateLimitReset);

  // A block on another engine's account is never kept: only Codex accounts carry one.
  const claude = sanitizePlanUsageAccounts({
    claude: { provider: AgentProvider.CLAUDE, accounts: { [WORK]: { provider: AgentProvider.CLAUDE, rateLimitReset: blocks[WORK].rateLimitReset } } },
  });
  assert.equal(claude.claude!.accounts![WORK].rateLimitReset, undefined);
});

test("each added account's block is ordered on its own: an older one never overwrites a newer one", async () => {
  const h = harness();
  await h.heartbeat(perAccount({ fetchedAt: '2026-09-11T04:21:40.000Z', sequence: 10 }));
  const newer = codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK)!;
  assert.equal(newer.sequence, 10);
  const spare = codexRateLimitResetOf(h.row.planUsage as PlanUsage, SPARE)!;

  // An older read of Work, beside a newer read of Default: Work keeps its stored block, Default takes its new
  // one, and Work's windows are still the ones this heartbeat reported.
  const older = perAccount(
    { fetchedAt: '2026-09-11T04:21:35.000Z', sequence: 11, rateLimitResetCredits: { availableCount: 9, credits: null } },
    { fetchedAt: '2026-09-11T04:21:50.000Z', sequence: 12 },
  );
  older.planUsage!.codex!.accounts![WORK].primary!.utilization = 42;
  await h.heartbeat(older);
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK), newer, "the older block did not replace Work's");
  assert.equal(h.account(WORK)!.primary!.utilization, 42);
  assert.equal(codexRateLimitResetOf(h.row.planUsage as PlanUsage)!.sequence, 12, "Default's newer block was taken");
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, SPARE), spare);

  // The same instant and process: only a higher sequence within Work's own block moves it.
  await h.heartbeat(perAccount({ fetchedAt: '2026-09-11T04:21:40.000Z', sequence: 9 }, { fetchedAt: '2026-09-11T04:21:50.000Z', sequence: 13 }));
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK), newer, 'a lower sequence at the same instant');
  // Another process's block, not this heartbeat's own: refused, Work's stays.
  await h.heartbeat(perAccount({ fetchedAt: '2026-09-11T04:21:59.000Z', generation: '0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b' }));
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK), newer, "another process's read");
  // A heartbeat that reports Work without a block keeps Work's stored one, as Default's is kept.
  const blockless = perAccount();
  delete blockless.planUsage!.codex!.accounts![WORK].rateLimitReset;
  await h.heartbeat(blockless);
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK), newer, 'a heartbeat without a block');

  // A newer read replaces it.
  await h.heartbeat(perAccount({ fetchedAt: '2026-09-11T04:22:05.000Z', sequence: 20 }));
  assert.equal(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK)!.sequence, 20);

  // A block never moves between accounts: Spare's stored block is no older block for Work, and Work's is not Spare's.
  assert.equal(codexRateLimitResetOf(h.row.planUsage as PlanUsage, SPARE)!.sequence, 41);
  // A slot the runner no longer reports goes, block and all.
  const withoutSpare = perAccount({ fetchedAt: '2026-09-11T04:22:05.000Z', sequence: 20 });
  delete withoutSpare.planUsage!.codex!.accounts![SPARE];
  await h.heartbeat(withoutSpare);
  assert.equal(h.account(SPARE), undefined);
  assert.equal(codexRateLimitResetOf(h.row.planUsage as PlanUsage, SPARE), undefined);
});

test("the block a reset refresh writes for an added account lands on that account alone, and only forwards", async () => {
  const h = harness();
  await h.heartbeat(perAccount({ fetchedAt: '2026-09-11T04:21:40.000Z', sequence: 10 }));
  const before = clone(h.row.planUsage as PlanUsage);
  const stored = codexRateLimitResetOf(before, WORK)!;
  const refreshed = { ...stored, fetchedAt: '2026-09-11T04:21:45.000Z', sequence: 11, rateLimitResetCredits: { availableCount: 1, credits: null } };
  assert.equal(await storeRefreshedCodexResetBlock(h.prisma as never, RUNNER.id, refreshed, A, WORK), true);
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK), refreshed);
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage), codexRateLimitResetOf(before), "Default's block is untouched");
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, SPARE), codexRateLimitResetOf(before, SPARE));
  assert.equal(h.account(WORK)!.primary!.utilization, before.codex!.accounts![WORK].primary!.utilization);
  // An older one is not written, nor one for a slot the runner does not report.
  assert.equal(await storeRefreshedCodexResetBlock(h.prisma as never, RUNNER.id, { ...stored, sequence: 9 }, A, WORK), false);
  assert.deepEqual(codexRateLimitResetOf(h.row.planUsage as PlanUsage, WORK), refreshed);
  assert.equal(await storeRefreshedCodexResetBlock(h.prisma as never, RUNNER.id, { ...refreshed, sequence: 30 }, A, 'abcdef01'), false);
  assert.equal(codexRateLimitResetOf(h.row.planUsage as PlanUsage, 'abcdef01'), undefined);
});

/** The runner's report of its engines: Codex and Claude Code, each with Default and Work. */
const ENGINES: RunnerEngineHealth[] = [
  {
    engine: 'codex',
    installed: true,
    auth: 'yes',
    accounts: [
      { id: 'default', home: '/root/.codex', codexHome: '/root/.codex', auth: 'yes' },
      { id: WORK, name: 'Work', home: WORK_HOME, codexHome: WORK_HOME, auth: 'yes' },
    ],
  },
  {
    engine: 'claude',
    installed: true,
    auth: 'yes',
    accounts: [
      { id: 'default', home: '/root/.claude', auth: 'yes' },
      { id: WORK, name: 'Work', home: WORK_HOME, auth: 'yes' },
    ],
  },
];

/** Codex's words when a run hits its limit without naming when it lifts. */
const CODEX_LIMIT = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits.";

/** retryPlanFor for a quota-killed Codex session in a workspace with env `env` and the Codex account
 *  `codexAccount` picked — and `sessionAccount` picked for the session itself — on a runner reporting
 *  `planUsage`. */
async function retryAtFor(
  env: Record<string, string> | null,
  planUsage: PlanUsage,
  codexAccount: string | null = null,
  sessionAccount: string | null = null,
  claude?: { claudeAccount: string | null; text: string },
): Promise<Date | null | undefined> {
  const tx = transactionDouble<RetryPlanTransaction>({
    runEvent: { findFirst: async () => null },
    session: {
      findMany: async () => [],
      findUnique: async () => ({
        provider: claude ? AgentProvider.CLAUDE : AgentProvider.CODEX,
        taskId: null,
        retryAttempts: 0,
        codexAccount: sessionAccount,
        workspace: { env, codexAccount, claudeAccount: claude?.claudeAccount ?? null },
      }),
    },
    runner: { findUnique: async () => ({ planUsage, engines: ENGINES, capabilities: [] }) },
  });
  const controller = new RunnerApiController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const plan = await (
    controller as unknown as {
      retryPlanFor(tx: RetryPlanTransaction, id: string, runnerId: string, text: string): Promise<{ retryAt?: Date | null }>;
    }
  ).retryPlanFor(tx, 'session-1', RUNNER.id, claude?.text ?? CODEX_LIMIT);
  return plan.retryAt;
}

const withinJitterOf = (at: Date | null | undefined, reset: string) =>
  !!at && at.getTime() >= Date.parse(reset) && at.getTime() < Date.parse(reset) + 60_000;

test('a quota-killed run is armed by the quota of the account it spends, never by Default’s for another account', async () => {
  const defaultSpent: PlanUsage = { provider: AgentProvider.CODEX, primary: window(100, DEFAULT_RESET), accounts: { [WORK]: work(8) } };
  const workSpent: PlanUsage = { provider: AgentProvider.CODEX, primary: window(62, DEFAULT_RESET), accounts: { [WORK]: work(100) } };

  assert.ok(withinJitterOf(await retryAtFor(null, defaultSpent), DEFAULT_RESET), 'a run on Default waits for Default');
  // Work's window has room: Default's spent quota says nothing about when a run on Work may go.
  assert.equal(await retryAtFor({ CODEX_HOME: WORK_HOME }, defaultSpent), undefined);
  assert.ok(withinJitterOf(await retryAtFor({ CODEX_HOME: WORK_HOME }, workSpent), WORK_RESET), 'a run on Work waits for Work');
  assert.equal(await retryAtFor(null, workSpent), undefined, "Work's spent quota does not hold Default back");
});

test("a Claude session is armed by the quota of the Claude account its workspace picked, never by Default's", async () => {
  // Claude Code's words when a run hits its 5-hour window, without the reset time it usually adds.
  const CLAUDE_LIMIT = "You've hit your session limit";
  const claudeUsage = (defaultUsed: number, workUsed: number): PlanUsage => ({
    claude: {
      provider: AgentProvider.CLAUDE,
      fiveHour: window(defaultUsed, DEFAULT_RESET),
      accounts: { [WORK]: { provider: AgentProvider.CLAUDE, fiveHour: window(workUsed, WORK_RESET) } },
    },
  });
  const on = (claudeAccount: string | null) => ({ claudeAccount, text: CLAUDE_LIMIT });

  assert.ok(withinJitterOf(await retryAtFor(null, claudeUsage(62, 100), null, null, on(WORK)), WORK_RESET), 'a run on Work waits for Work');
  assert.equal(await retryAtFor(null, claudeUsage(100, 8), null, null, on(WORK)), undefined, "Default's spent quota says nothing about it");
  assert.ok(withinJitterOf(await retryAtFor(null, claudeUsage(100, 8), null, null, on(null)), DEFAULT_RESET), 'a run on Default waits for Default');
  assert.equal(await retryAtFor(null, claudeUsage(62, 100), null, null, on(null)), undefined, "Work's spent quota does not hold Default back");
});

test('a session that picked its own account is armed by that account\'s quota, not its workspace\'s', async () => {
  const defaultSpent: PlanUsage = { provider: AgentProvider.CODEX, primary: window(100, DEFAULT_RESET), accounts: { [WORK]: work(8) } };
  const workSpent: PlanUsage = { provider: AgentProvider.CODEX, primary: window(62, DEFAULT_RESET), accounts: { [WORK]: work(100) } };

  // Work picked for the session, on a workspace that picked none.
  assert.ok(withinJitterOf(await retryAtFor(null, workSpent, null, WORK), WORK_RESET), 'a run on Work waits for Work');
  assert.equal(await retryAtFor(null, defaultSpent, null, WORK), undefined, "Default's spent quota says nothing about it");
  // Default picked for the session, on a workspace set to Work.
  assert.ok(withinJitterOf(await retryAtFor(null, defaultSpent, WORK, 'default'), DEFAULT_RESET), 'a run on Default waits for Default');
  assert.equal(await retryAtFor(null, workSpent, WORK, 'default'), undefined, "Work's spent quota does not hold it back");
});

test("the gates' question — which account does this run spend — is its workspace's, on its runner", () => {
  assert.equal(runAccount('codex', null, { codexAccount: null }, on(ENGINES)), 'default');
  assert.equal(runAccount('codex', { CODEX_HOME: WORK_HOME }, { codexAccount: null }, on(ENGINES)), WORK);
  assert.equal(runAccount('codex', { CODEX_HOME: '/srv/elsewhere' }, { codexAccount: null }, on(ENGINES)), null);
  assert.equal(runAccount('codex', { CODEX_API_KEY: 'sk-test' }, { codexAccount: null }, on(ENGINES)), null);
  // Accounts are Codex's; any other provider's gate asks as before.
  // Claude keeps a login per directory too: the account its own variable selects is the one judged,
  // and the codex-named variable says nothing about it.
  assert.equal(
    runAccount('claude', { CLAUDE_CONFIG_DIR: WORK_HOME }, { claudeAccount: WORK }, on(ENGINES)),
    WORK,
  );
  // The workspace's pick wins over the env it sits beside (dispatch injects it the same way), and
  // the codex-named variable says nothing about a Claude account.
  assert.equal(runAccount('claude', { CODEX_HOME: WORK_HOME }, { claudeAccount: WORK }, on(ENGINES)), WORK);
  // With nothing picked, the env's own CLAUDE_CONFIG_DIR is the account.
  assert.equal(runAccount('claude', { CLAUDE_CONFIG_DIR: WORK_HOME }, {}, on(ENGINES)), WORK);
  assert.equal(runAccount('claude', { CLAUDE_CONFIG_DIR: '/srv/elsewhere' }, {}, on(ENGINES)), null);
  assert.equal(runAccount('claude', { ANTHROPIC_AUTH_TOKEN: 'tok' }, { claudeAccount: WORK }, on(ENGINES)), null);
  // OpenCode keeps no login of the machine's to choose: there is no account to judge a run by.
  assert.equal(runAccount('opencode', { HOME: '/root' }, { claudeAccount: WORK }, on(ENGINES)), undefined);

  const usage: PlanUsage = { provider: AgentProvider.CODEX, primary: window(100, DEFAULT_RESET), accounts: { [WORK]: work(8) } };
  const spent = (env: Record<string, string> | null) =>
    planUsageBlockedUntil(usage, 'codex', NOW, runAccount('codex', env, { codexAccount: null }, on(ENGINES)));
  assert.deepEqual(spent(null), new Date(DEFAULT_RESET));
  assert.equal(spent({ CODEX_HOME: WORK_HOME }), null);
  assert.equal(spent({ CODEX_HOME: '/srv/elsewhere' }), null);
});

/** A slot id the runner does not report: the workspace's pick lives on another machine, or was removed. */
const GONE = 'c0ffee42';

/** Default's 5-hour window spent, Work's with room; and the other way round. */
const DEFAULT_SPENT: PlanUsage = { provider: AgentProvider.CODEX, primary: window(100, DEFAULT_RESET), accounts: { [WORK]: work(8) } };
const WORK_SPENT: PlanUsage = { provider: AgentProvider.CODEX, primary: window(62, DEFAULT_RESET), accounts: { [WORK]: work(100) } };

/**
 * The account a Codex session in this workspace is dispatched on: the env dispatch hands the runner
 * (resolveProviderExec), read as the runner reads it. The gates judge a run by the account they name,
 * so each case below also holds that it is this one.
 */
function dispatchedOn(
  env: Record<string, string> | null,
  codexAccount: string | null | undefined,
  engines: RunnerEngineHealth[] = ENGINES,
): string | null {
  const exec = resolveProviderExec({
    declaredProvider: AgentProvider.CODEX,
    customRow: null,
    workspaceEnv: env,
    codexAccount,
    runner: on(engines),
  });
  return codexAccountOfEnv(exec.env, engines.find((engine) => engine.engine === 'codex')?.accounts);
}

test("a workspace that picked an account its runner reports is judged by that account's snapshot: Default's spent quota does not hold it back", async () => {
  // The pick is what the run spends, whatever CODEX_HOME the workspace's env was given by hand.
  for (const env of [null, { CODEX_HOME: '/root/.codex' }, { CODEX_HOME: '/srv/elsewhere' }]) {
    assert.equal(runAccount('codex', env, { codexAccount: WORK }, on(ENGINES)), WORK);
    assert.equal(dispatchedOn(env, WORK), WORK);
  }
  // A key of the run's own still spends no account, there as at dispatch.
  assert.equal(runAccount('codex', { CODEX_API_KEY: 'sk-test' }, { codexAccount: WORK }, on(ENGINES)), null);
  assert.equal(dispatchedOn({ CODEX_API_KEY: 'sk-test' }, WORK), null);

  const onWork = runAccount('codex', null, { codexAccount: WORK }, on(ENGINES));
  assert.equal(planUsageBlockedUntil(DEFAULT_SPENT, 'codex', NOW, onWork), null);
  assert.deepEqual(planUsageBlockedUntil(WORK_SPENT, 'codex', NOW, onWork), new Date(WORK_RESET));
  assert.equal(planUsageReported(DEFAULT_SPENT, 'codex', onWork), true);
  // The same through a quota-killed run's retry time.
  assert.equal(await retryAtFor(null, DEFAULT_SPENT, WORK), undefined, "Default's spent quota names no moment for a run on Work");
  assert.ok(withinJitterOf(await retryAtFor(null, WORK_SPENT, WORK), WORK_RESET), 'a run on Work waits for Work');
});

test('a workspace that picked an account its runner does not report is judged by Default, where dispatch runs it', async () => {
  /** A runner too old to list its accounts. */
  const unlisted: RunnerEngineHealth[] = [{ engine: 'codex', installed: true, auth: 'yes' }];
  assert.equal(runAccount('codex', null, { codexAccount: GONE }, on(ENGINES)), 'default');
  assert.equal(dispatchedOn(null, GONE), 'default');
  assert.equal(runAccount('codex', null, { codexAccount: WORK }, on(unlisted)), 'default');
  assert.equal(dispatchedOn(null, WORK, unlisted), 'default');

  const onGone = runAccount('codex', null, { codexAccount: GONE }, on(ENGINES));
  assert.deepEqual(planUsageBlockedUntil(DEFAULT_SPENT, 'codex', NOW, onGone), new Date(DEFAULT_RESET));
  assert.equal(planUsageBlockedUntil(WORK_SPENT, 'codex', NOW, onGone), null);
  assert.ok(withinJitterOf(await retryAtFor(null, DEFAULT_SPENT, GONE), DEFAULT_RESET), 'the run waits for Default');
  // A CODEX_HOME the env was given is then what the run spends, as it is without a pick.
  assert.equal(runAccount('codex', { CODEX_HOME: WORK_HOME }, { codexAccount: GONE }, on(ENGINES)), WORK);
  assert.equal(dispatchedOn({ CODEX_HOME: WORK_HOME }, GONE), WORK);
});

test('a workspace that picked no account is judged by its env, as before accounts could be picked', async () => {
  const accounts = ENGINES[0].accounts;
  const envs: Array<Record<string, string> | null> = [
    null,
    { CODEX_HOME: WORK_HOME },
    { CODEX_HOME: '/root/.codex' },
    { CODEX_HOME: '/srv/elsewhere' },
    { HOME: '/home/ada' },
    { CODEX_API_KEY: 'sk-test' },
  ];
  for (const env of envs) {
    // No pick, and Default picked by name, are one choice.
    for (const pick of [null, undefined, 'default']) {
      assert.equal(runAccount('codex', env, { codexAccount: pick }, on(ENGINES)), codexAccountOfEnv(env, accounts), `${JSON.stringify(env)} / ${pick}`);
      assert.equal(dispatchedOn(env, pick), codexAccountOfEnv(env, accounts), `${JSON.stringify(env)} / ${pick}`);
    }
  }
  assert.ok(withinJitterOf(await retryAtFor(null, DEFAULT_SPENT, null), DEFAULT_RESET), 'a run on Default waits for Default');
  assert.equal(await retryAtFor({ CODEX_HOME: WORK_HOME }, DEFAULT_SPENT, null), undefined);
  assert.ok(withinJitterOf(await retryAtFor({ CODEX_HOME: WORK_HOME }, WORK_SPENT, null), WORK_RESET));
});

test('a new session nothing picked an account for starts on the one Automatic picks, unless the workspace decides', () => {
  const now = new Date();
  const defaultSpent = { codex: { provider: AgentProvider.CODEX, primary: window(100, DEFAULT_RESET), accounts: { [WORK]: work(8) } } };
  assert.equal(automaticCodexAccount({ env: null, codexAccount: null }, on(ENGINES, defaultSpent), now), WORK);
  assert.equal(automaticCodexAccount(null, on(ENGINES, defaultSpent), now), WORK, 'a session with no workspace');
  // The workspace's own pick, Default included, decides; so does a CODEX_HOME or a key in its env.
  assert.equal(automaticCodexAccount({ env: null, codexAccount: 'default' }, on(ENGINES, defaultSpent), now), null);
  assert.equal(automaticCodexAccount({ env: null, codexAccount: WORK }, on(ENGINES, defaultSpent), now), null);
  assert.equal(automaticCodexAccount({ env: { CODEX_HOME: WORK_HOME }, codexAccount: null }, on(ENGINES, defaultSpent), now), null);
  assert.equal(automaticCodexAccount({ env: { CODEX_API_KEY: 'sk-test' }, codexAccount: null }, on(ENGINES, defaultSpent), now), null);
  // A runner that has reported nothing has nothing to choose between.
  assert.equal(automaticCodexAccount({ env: null, codexAccount: null }, on(null, null), now), null);
});

test("a session its account's usage limit stopped moves to another account with room, unless it or its workspace decides", () => {
  const now = new Date();
  const defaultSpent = { codex: { provider: AgentProvider.CODEX, primary: window(100, DEFAULT_RESET), accounts: { [WORK]: work(8) } } };
  const automatic = { env: null, codexAccount: null };
  const after = (account: string | null, workspace: Parameters<typeof accountAfterUsageLimit>[2], usage: unknown = defaultSpent, pinned = false, engines: unknown = ENGINES) =>
    accountAfterUsageLimit('codex', { account, pinned }, workspace, on(engines, usage), now);
  // Stopped on Default — picked for it, or the account of an older session that picked none — it moves
  // to Work, which has room.
  assert.deepEqual(after('default', automatic), { from: 'default', to: WORK });
  assert.deepEqual(after(null, automatic), { from: 'default', to: WORK });
  assert.deepEqual(after('default', null), { from: 'default', to: WORK });
  // An account somebody picked by hand stays, and waits for its reset.
  assert.equal(after('default', automatic, defaultSpent, true), null);
  // Stopped on Work before its snapshot caught up: never onto a spent account, so it stays and waits.
  assert.equal(after(WORK, automatic), null);
  const workSpent = { codex: { provider: AgentProvider.CODEX, primary: window(20, DEFAULT_RESET), accounts: { [WORK]: work(100) } } };
  assert.deepEqual(after(WORK, automatic, workSpent), { from: WORK, to: 'default' });
  // A workspace that decides the account keeps the session where it is: its pick, Default included, or
  // a CODEX_HOME or a key of its own in its env.
  for (const workspace of [
    { env: null, codexAccount: 'default' },
    { env: null, codexAccount: WORK },
    { env: { CODEX_HOME: WORK_HOME }, codexAccount: null },
    { env: { CODEX_API_KEY: 'sk-test' }, codexAccount: null },
  ]) {
    assert.equal(after('default', workspace), null, JSON.stringify(workspace));
  }
  // A signed-out account is nowhere to go, and a runner with one account has nowhere else.
  const workSignedOut = ENGINES.map((engine) =>
    engine.engine === 'codex'
      ? { ...engine, accounts: engine.accounts!.map((account) => (account.id === WORK ? { ...account, auth: 'no' as const } : account)) }
      : engine,
  );
  assert.equal(after('default', automatic, defaultSpent, false, workSignedOut), null);
  assert.equal(after('default', automatic, defaultSpent, false, [{ engine: 'codex', installed: true, auth: 'yes' }]), null);
});

test("a Claude session is picked and moved by its own accounts' quota, as a Codex one is", () => {
  const now = new Date();
  // Default's weekly window spent while its 5-hour one reads 0%: Work, with room, is where it goes.
  const claudeUsage = {
    claude: {
      provider: AgentProvider.CLAUDE,
      fiveHour: { utilization: 0, resetsAt: DEFAULT_RESET },
      sevenDay: { utilization: 100, resetsAt: DEFAULT_RESET },
      accounts: { [WORK]: { provider: AgentProvider.CLAUDE, fiveHour: { utilization: 19, resetsAt: WORK_RESET }, sevenDay: { utilization: 28, resetsAt: WORK_RESET } } },
    },
  };
  const automatic = { env: null, codexAccount: null, claudeAccount: null };
  assert.equal(automaticAccount('claude', automatic, on(ENGINES, claudeUsage), now), WORK);
  assert.deepEqual(accountAfterUsageLimit('claude', { account: 'default' }, automatic, on(ENGINES, claudeUsage), now), { from: 'default', to: WORK });
  // The workspace's Claude pick decides for its Claude sessions, and its Codex pick does not.
  assert.equal(automaticAccount('claude', { ...automatic, claudeAccount: 'default' }, on(ENGINES, claudeUsage), now), null);
  assert.equal(automaticAccount('claude', { ...automatic, codexAccount: 'default' }, on(ENGINES, claudeUsage), now), WORK);
  assert.equal(accountAfterUsageLimit('claude', { account: 'default', pinned: true }, automatic, on(ENGINES, claudeUsage), now), null);
  assert.equal(
    accountSwitchNotice('claude', { from: 'default', to: WORK }, { engines: ENGINES, accountNames: null }),
    'Switched to Work — the usage limit on Default is reached',
  );
});

test("a Kimi session is picked, moved and dispatched by its own accounts' quota, as a Claude one is", () => {
  const now = new Date();
  const KIMI_WORK_HOME = '/root/.orbit/kimi-accounts/3fa91c2e';
  const engines: RunnerEngineHealth[] = [...ENGINES, {
    engine: 'kimi',
    installed: true,
    auth: 'yes',
    kimiRegion: 'mainland-cn',
    accounts: [
      { id: 'default', home: '/root/.kimi-code', auth: 'yes', kimiRegion: 'mainland-cn' },
      { id: WORK, name: 'Work', home: KIMI_WORK_HOME, auth: 'yes', kimiRegion: 'global' },
    ],
  }];
  // Default's coding month spent while its 5 hours read 0%: Work, with room, is where it goes.
  const kimiUsage: PlanUsage = {
    kimi: {
      provider: AgentProvider.KIMI,
      fiveHour: { utilization: 0, resetsAt: DEFAULT_RESET },
      monthCode: { utilization: 100, resetsAt: DEFAULT_RESET },
      accounts: {
        [WORK]: { provider: AgentProvider.KIMI, fiveHour: { utilization: 19, resetsAt: WORK_RESET }, month: { utilization: 28, resetsAt: WORK_RESET } },
      },
    },
  };
  const automatic = { env: null, kimiAccount: null };
  assert.equal(automaticAccount('kimi', automatic, on(engines, kimiUsage), now), WORK);
  assert.deepEqual(accountBeforeDispatch('kimi', { account: 'default' }, automatic, on(engines, kimiUsage), now), { from: 'default', to: WORK });
  assert.deepEqual(accountAfterUsageLimit('kimi', { account: 'default' }, automatic, on(engines, kimiUsage), now), { from: 'default', to: WORK });
  assert.equal(accountAfterUsageLimit('kimi', { account: 'default', pinned: true }, automatic, on(engines, kimiUsage), now), null);
  // The workspace's Kimi pick decides for its Kimi sessions, and its Claude pick does not.
  assert.equal(automaticAccount('kimi', { ...automatic, kimiAccount: 'default' }, on(engines, kimiUsage), now), null);
  assert.equal(automaticAccount('kimi', { ...automatic, claudeAccount: 'default' }, on(engines, kimiUsage), now), WORK);
  // A workspace naming a model and key of its own spends no account: Orbit neither picks nor moves.
  const ownModel = { KIMI_MODEL_NAME: 'kimi-for-coding', KIMI_MODEL_API_KEY: 'sk-test' };
  assert.equal(automaticAccount('kimi', { env: ownModel }, on(engines, kimiUsage), now), null);

  // What a gate judges is the account dispatch runs the session on, which it hands over as KIMI_CODE_HOME.
  assert.equal(runAccount('kimi', null, { kimiAccount: WORK }, on(engines)), WORK);
  assert.equal(runAccount('kimi', { KIMI_CODE_HOME: KIMI_WORK_HOME }, {}, on(engines)), WORK);
  assert.equal(runAccount('kimi', null, { kimiAccount: GONE }, on(engines)), 'default');
  assert.equal(runAccount('kimi', ownModel, { kimiAccount: WORK }, on(engines)), null);
  assert.equal(runAccount('kimi', { KIMI_MODEL_API_KEY: 'sk-test' }, { kimiAccount: WORK }, on(engines)), WORK);
  const exec = resolveProviderExec({
    declaredProvider: AgentProvider.KIMI,
    declaredProviderBuiltin: true,
    customRow: null,
    workspaceEnv: { KIMI_CODE_HOME: '/srv/hand-typed', ORBIT_TEST: '1' },
    kimiAccount: WORK,
    runner: on(engines),
  });
  assert.deepEqual(exec.env, { KIMI_CODE_HOME: KIMI_WORK_HOME, ORBIT_TEST: '1' });
  assert.deepEqual(planUsageBlockedUntil(kimiUsage, 'kimi', now, 'default'), new Date(DEFAULT_RESET));
  assert.equal(planUsageBlockedUntil(kimiUsage, 'kimi', now, WORK), null);

  // Stored the way Codex's and Claude's accounts are: each under an id a runner could have added.
  const stored = sanitizePlanUsageAccounts({
    kimi: { ...kimiUsage.kimi!, accounts: { ...kimiUsage.kimi!.accounts, default: work(1), '../x': work(2) } },
  });
  assert.deepEqual(Object.keys(stored.kimi!.accounts!), [WORK]);
  assert.equal(stored.kimi!.monthCode!.utilization, 100, "Default's own window is untouched");
});

test('a session no other account has room for waits for the first account to free up, unless it or its workspace decides', () => {
  const now = new Date();
  // Both Claude accounts spent: Default's week until DEFAULT_RESET, Work's 5 hours until the later WORK_RESET.
  const work5h = (utilization: number) => ({ provider: AgentProvider.CLAUDE, fiveHour: { utilization, resetsAt: WORK_RESET } });
  const usage = (workUsed: number) => ({
    claude: { provider: AgentProvider.CLAUDE, sevenDay: { utilization: 100, resetsAt: DEFAULT_RESET }, accounts: { [WORK]: work5h(workUsed) } },
  });
  const automatic = { env: null, claudeAccount: null };
  const at = (account: string, workspace: Parameters<typeof accountAfterUsageLimitAt>[2] = automatic, workUsed = 100, pinned = false) =>
    accountAfterUsageLimitAt('claude', { account, pinned }, workspace, on(ENGINES, usage(workUsed)), now);
  // On Work, Default comes back first; on Default, Work is the only other account there is.
  assert.deepEqual(at(WORK), new Date(DEFAULT_RESET));
  assert.deepEqual(at('default'), new Date(WORK_RESET));
  // With room on the other one, now: accountAfterUsageLimit moves it there.
  assert.deepEqual(at('default', automatic, 8), now);
  // Picked by hand, or decided by its workspace: only its own account's reset says when.
  assert.equal(at(WORK, automatic, 100, true), null);
  assert.equal(at(WORK, { env: null, claudeAccount: WORK }), null);
  assert.equal(at(WORK, { env: { CLAUDE_CONFIG_DIR: WORK_HOME }, claudeAccount: null }), null);
});

test("a usage limit no other account has room for is armed for the first account to free up, that one or another", async () => {
  const controller = new RunnerApiController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const runner = (planUsage: PlanUsage, capabilities: string[]) => ({ planUsage, engines: ENGINES, accountNames: null, accountPauses: null, defaultRemoved: [], capabilities });

  // Claude's words without the reset time it usually adds, so the snapshot says when: Default's week
  // comes back before Work's.
  const claudeSpent: PlanUsage = {
    claude: {
      provider: AgentProvider.CLAUDE,
      sevenDay: { utilization: 100, resetsAt: DEFAULT_RESET },
      accounts: { [WORK]: { provider: AgentProvider.CLAUDE, sevenDay: { utilization: 100, resetsAt: WORK_RESET } } },
    },
  };
  const claude = async (claudeAccount: string, pinned = false, capabilities = [CLAUDE_ACCOUNT_MOVE_V1]) => {
    const tx = transactionDouble<RetryPlanTransaction>({
      runEvent: { findFirst: async () => null },
      session: {
        findMany: async () => [],
        findUnique: async () => ({
          ownerId: 'owner-1',
          provider: AgentProvider.CLAUDE,
          retryAttempts: 0,
          codexAccount: null,
          claudeAccount,
          claudeAccountPinned: pinned,
          kimiAccount: null,
          poolSwitchNotice: null,
          workspace: { env: null, codexAccount: null, claudeAccount: null, kimiAccount: null },
        }),
      },
      runner: { findUnique: async () => runner(claudeSpent, capabilities) },
    });
    const plan = await (
      controller as unknown as {
        retryPlanFor(tx: RetryPlanTransaction, id: string, runnerId: string, text: string): Promise<{ retryAt?: Date | null; claudeAccount?: string }>;
      }
    ).retryPlanFor(tx, 'session-1', RUNNER.id, "You've hit your weekly limit");
    assert.equal(plan.claudeAccount, undefined, 'moved onto a spent account');
    return plan.retryAt;
  };
  assert.ok(withinJitterOf(await claude(WORK), DEFAULT_RESET), "a run on Work waited for Work's week while Default's came back first");
  assert.ok(withinJitterOf(await claude('default'), DEFAULT_RESET), 'a run on Default waits for Default, which comes back first');
  assert.ok(withinJitterOf(await claude(WORK, true), WORK_RESET), 'a run pinned to Work waits for Work');
  assert.ok(withinJitterOf(await claude(WORK, false, []), WORK_RESET), 'a runner that cannot move it keeps it waiting on Work');

  // Codex says it as the turn's error (usageLimitRetry), and the same holds.
  const codexSpent: PlanUsage = { codex: { provider: AgentProvider.CODEX, primary: window(100, DEFAULT_RESET), accounts: { [WORK]: work(100) } } };
  const codex = async (pinned: boolean) => {
    const tx = transactionDouble<UsageLimitTransaction>({
      session: { findMany: async () => [] },
      workspace: { findUnique: async () => null },
      runner: { findUnique: async () => runner(codexSpent, [CODEX_ACCOUNT_MOVE_V1]) },
    });
    const retry = await (
      controller as unknown as {
        usageLimitRetry(
          tx: UsageLimitTransaction,
          runnerId: string,
          engine: 'codex' | 'kimi',
          session: Record<string, unknown>,
          text: string,
        ): Promise<{ retryAt: Date; move?: unknown } | null>;
      }
    ).usageLimitRetry(tx, RUNNER.id, 'codex', {
      ownerId: 'owner-1',
      provider: AgentProvider.CODEX,
      codexAccount: WORK,
      codexAccountPinned: pinned,
      kimiAccount: null,
      kimiAccountPinned: false,
      workspaceId: null,
    }, CODEX_LIMIT);
    assert.equal(retry?.move, undefined, 'moved onto a spent account');
    return retry?.retryAt;
  };
  assert.ok(withinJitterOf(await codex(false), DEFAULT_RESET), 'a Codex run on Work waited for Work while Default came back first');
  assert.ok(withinJitterOf(await codex(true), WORK_RESET), 'a Codex run pinned to Work waits for Work');
});

// Claude Code 2.1.312 renamed its 5-hour window: "You've hit your 5-hour limit". Read as an ordinary
// failure, a session it stopped moved to no account with room and armed no retry: it sat FAILED.
test("a Claude session its 5-hour limit stopped moves to an account with room, in either of the runtime's words for it", async () => {
  const controller = new RunnerApiController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  // Default's 5 hours spent, Work's with room.
  const planUsage: PlanUsage = {
    claude: {
      provider: AgentProvider.CLAUDE,
      fiveHour: { utilization: 100, resetsAt: DEFAULT_RESET },
      accounts: { [WORK]: { provider: AgentProvider.CLAUDE, fiveHour: { utilization: 19, resetsAt: WORK_RESET } } },
    },
  };
  for (const text of [
    "You've hit your session limit · resets 1:30pm (America/Los_Angeles)",
    "You've hit your 5-hour limit · resets 1:30pm (America/Los_Angeles)",
  ]) {
    const tx = transactionDouble<RetryPlanTransaction>({
      runEvent: { findFirst: async () => null },
      session: {
        findMany: async () => [],
        findUnique: async () => ({
          ownerId: 'owner-1',
          provider: AgentProvider.CLAUDE,
          retryAttempts: 0,
          codexAccount: null,
          claudeAccount: 'default',
          claudeAccountPinned: false,
          kimiAccount: null,
          poolSwitchNotice: null,
          workspace: { env: null, codexAccount: null, claudeAccount: null, kimiAccount: null },
        }),
      },
      runner: {
        findUnique: async () => ({
          planUsage, engines: ENGINES, accountNames: null, accountPauses: null, defaultRemoved: [], capabilities: [CLAUDE_ACCOUNT_MOVE_V1],
        }),
      },
    });
    const plan = await (
      controller as unknown as {
        retryPlanFor(tx: RetryPlanTransaction, id: string, runnerId: string, text: string): Promise<{ retryAt?: Date | null; claudeAccount?: string; poolSwitchNotice?: string }>;
      }
    ).retryPlanFor(tx, 'session-1', RUNNER.id, text);
    assert.equal(plan.claudeAccount, WORK, text);
    assert.ok(plan.retryAt instanceof Date && plan.retryAt.getTime() <= Date.now(), `re-sent at once: ${text}`);
    assert.equal(plan.poolSwitchNotice, 'Switched to Work — the usage limit on Default is reached', text);
  }
});

test('the line a moved session carries names both accounts the way the picker names them', () => {
  const runner = { engines: ENGINES, accountNames: null };
  assert.equal(accountSwitchNotice('codex', { from: 'default', to: WORK }, runner), 'Switched to Work — the usage limit on Default is reached');
  assert.equal(accountSwitchNotice('codex', { from: WORK, to: 'default' }, runner), 'Switched to Default — the usage limit on Work is reached');
  assert.equal(
    accountSwitchNotice('codex', { from: 'default', to: 'c0ffee42' }, runner),
    'Switched to Account c0ffee42 — the usage limit on Default is reached',
  );
});

test('the line names an account by what it was renamed to in Orbit — Default too — and only on its own engine', () => {
  const runner = { engines: ENGINES, accountNames: { claude: { default: 'jianghailong.main', [WORK]: 'Research' } } };
  assert.equal(
    accountSwitchNotice('claude', { from: WORK, to: 'default' }, runner),
    'Switched to jianghailong.main — the usage limit on Research is reached',
  );
  assert.equal(accountLabel('claude', 'default', runner), 'jianghailong.main');
  // Codex's Default and Work are other accounts, named only by what the runner reports.
  assert.equal(
    accountSwitchNotice('codex', { from: WORK, to: 'default' }, runner),
    'Switched to Default — the usage limit on Work is reached',
  );
});

/** ENGINES with `engine`'s accounts named in `out` reported signed out, as a runner reports a lapsed login. */
const signedOutOn = (engine: string, out: string[], auth: 'no' | 'unknown' = 'no'): RunnerEngineHealth[] =>
  ENGINES.map((entry) =>
    entry.engine === engine
      ? { ...entry, accounts: entry.accounts!.map((account) => (out.includes(account.id) ? { ...account, auth } : account)) }
      : entry,
  );

test('a session on an account its runner reports signed out is moved before its turn goes out, unless it or its workspace decides', () => {
  const now = new Date();
  const automatic = { env: null, codexAccount: null, claudeAccount: null };
  const before = (
    engine: 'claude' | 'codex',
    engines: RunnerEngineHealth[],
    workspace: Parameters<typeof accountBeforeDispatch>[2] = automatic,
    pinned = false,
    usage: unknown = null,
  ) => accountBeforeDispatch(engine, { account: WORK, pinned }, workspace, on(engines, usage), now);
  // Work's login lapsed and nobody's quota is spent: Default, signed in, is where the next turn goes.
  assert.deepEqual(before('claude', signedOutOn('claude', [WORK])), { from: WORK, to: 'default', signedOut: true });
  assert.deepEqual(before('codex', signedOutOn('codex', [WORK])), { from: WORK, to: 'default', signedOut: true });
  // Signed in where it is, it stays — and a sign-in the runner could not read is not a sign-out.
  assert.equal(before('claude', ENGINES), null);
  assert.equal(before('claude', signedOutOn('claude', [WORK], 'unknown')), null);
  // An account picked by hand stays, and so does one its workspace decides.
  assert.equal(before('claude', signedOutOn('claude', [WORK]), automatic, true), null);
  assert.equal(before('claude', signedOutOn('claude', [WORK]), { env: null, claudeAccount: WORK }), null);
  assert.equal(before('claude', signedOutOn('claude', [WORK]), { env: { CLAUDE_CONFIG_DIR: WORK_HOME }, claudeAccount: null }), null);
  // Nowhere to go: every other account signed out too, or out of quota.
  assert.equal(before('claude', signedOutOn('claude', [WORK, 'default'])), null);
  const defaultSpent = { claude: { provider: AgentProvider.CLAUDE, fiveHour: { utilization: 100, resetsAt: DEFAULT_RESET } } };
  assert.equal(before('claude', signedOutOn('claude', [WORK]), automatic, false, defaultSpent), null);
  // The line it carries says why it moved.
  assert.equal(
    accountSwitchNotice('claude', { from: WORK, to: 'default', signedOut: true }, { engines: ENGINES, accountNames: null }),
    'Switched to Default — Work is signed out',
  );
});

test('a Claude session whose sign-in its runtime refused moves to a signed-in account and is re-sent at once', async () => {
  const controller = new RunnerApiController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const refused = 'Failed to authenticate: OAuth session expired and could not be refreshed';
  const plan = async (pinned: boolean, engines: RunnerEngineHealth[] = ENGINES, capabilities = [CLAUDE_ACCOUNT_MOVE_V1]) => {
    const tx = transactionDouble<RetryPlanTransaction>({
      runEvent: { findFirst: async () => null },
      session: {
        findMany: async () => [],
        findUnique: async () => ({
          ownerId: 'owner-1',
          provider: AgentProvider.CLAUDE,
          retryAttempts: 0,
          codexAccount: null,
          claudeAccount: WORK,
          claudeAccountPinned: pinned,
          kimiAccount: null,
          poolSwitchNotice: null,
          workspace: { env: null, codexAccount: null, claudeAccount: null, kimiAccount: null },
        }),
      },
      runner: {
        findUnique: async () => ({ planUsage: null, engines, accountNames: null, accountPauses: null, defaultRemoved: [], capabilities }),
      },
    });
    return (
      controller as unknown as {
        retryPlanFor(tx: RetryPlanTransaction, id: string, runnerId: string, text: string): Promise<{ retryAt?: Date | null; retryAttempts?: number; claudeAccount?: string; poolSwitchNotice?: string }>;
      }
    ).retryPlanFor(tx, 'session-1', RUNNER.id, refused);
  };
  // Work's login lapsed mid-run, before the runner's next probe could say so: Default is signed in.
  const moved = await plan(false);
  assert.equal(moved.claudeAccount, 'default');
  assert.ok(moved.retryAt instanceof Date && moved.retryAt.getTime() <= Date.now(), 're-sent at once');
  assert.equal(moved.poolSwitchNotice, 'Switched to Default — Work is signed out');
  // Pinned, with no other account signed in, or on a runner that cannot carry the conversation: it
  // stays, and nothing is armed — signing in is the remedy, as before.
  const stays = { retryAt: null, retryAttempts: 0 };
  assert.deepEqual(await plan(true), stays);
  assert.deepEqual(await plan(false, signedOutOn('claude', ['default'])), stays);
  assert.deepEqual(await plan(false, ENGINES, []), stays);
});

// A failure of the connection to the API — Cloudflare's block page, a dropped socket — is dressed in
// the runtime's sign-in prefix, but the credentials are intact and it clears on its own. Reading it
// as a refusal moves the session off an account that never left and tells the user that account was
// signed out (2026-11-13: two dozen sessions on three machines, every account still signed in). It is
// a transient API error instead: the session stays where it is and is re-sent on the API-error ladder.
test('a failure of the connection is re-sent on the account it ran on, not moved and called a sign-out', async () => {
  const controller = new RunnerApiController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: unknown, content?: string) => content } as never,
  );
  const tx = transactionDouble<RetryPlanTransaction>({
    runEvent: { findFirst: async () => null },
    session: {
      findMany: async () => [],
      findUnique: async () => ({
        ownerId: 'owner-1',
        provider: AgentProvider.CLAUDE,
        retryAttempts: 0,
        codexAccount: null,
        claudeAccount: WORK,
        claudeAccountPinned: false,
        kimiAccount: null,
        poolSwitchNotice: null,
        workspace: { env: null, codexAccount: null, claudeAccount: null, kimiAccount: null },
      }),
    },
    runner: {
      // Default is signed in and has room: the sign-in path would move the session there, so a
      // move here would be the misjudgment.
      findUnique: async () => ({ planUsage: null, engines: ENGINES, accountNames: null, accountPauses: null, defaultRemoved: [], capabilities: [CLAUDE_ACCOUNT_MOVE_V1] }),
    },
  });
  for (const text of [
    'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare',
    'Failed to authenticate. API Error: 403 ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()',
  ]) {
    const plan = await (
      controller as unknown as {
        retryPlanFor(tx: RetryPlanTransaction, id: string, runnerId: string, text: string): Promise<{ retryAt?: Date | null; claudeAccount?: string; poolSwitchNotice?: string }>;
      }
    ).retryPlanFor(tx, 'session-1', RUNNER.id, text);
    assert.equal(plan.claudeAccount, undefined, `moved off an account whose credentials are intact: ${text}`);
    assert.equal(plan.poolSwitchNotice, undefined, `called a signed-out account: ${text}`);
    assert.ok(plan.retryAt instanceof Date && plan.retryAt.getTime() > Date.now(), `re-sent, after the API-error ladder rather than at once: ${text}`);
  }
});
