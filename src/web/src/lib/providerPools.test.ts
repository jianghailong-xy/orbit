import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeId } from './idCodec';
import {
  availableCount,
  canTakeWork,
  formatResetTime,
  memberQuota,
  memberRefusal,
  memberStatus,
  poolEligibleCount,
  poolHeadline,
  poolRefusals,
  poolsAsProviders,
  sessionPoolAccount,
  type PoolMember,
  type ProviderPool,
} from './providerPools';
import type { ProviderRow } from './providerAdmin';
import { AgentProvider } from '@orbit/shared';
import { defaultEngineOf, defaultModelFor, modelOptionsFor } from './workspaceDefaults';

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-09-25T09:00:00.000Z');
const at = (offset: number) => new Date(NOW + offset).toISOString();
const id = (n: number) => encodeId(`0195c0de-0000-7000-8000-${String(n).padStart(12, '0')}`);

const member = (n: number, over: Partial<PoolMember> = {}): PoolMember => ({
  id: id(n),
  slug: `anthropic-${n}`,
  label: `Account ${n}`,
  presetSlug: 'anthropic',
  enabled: true,
  planUsage: null,
  state: 'NO_QUOTA',
  resetsAt: null,
  next: false,
  ...over,
});
const fiveHour = (utilization: number, resetsAt = at(2 * HOUR)) => ({
  provider: 'claude' as never,
  fiveHour: { utilization, resetsAt },
});
/** A ChatGPT account's two windows as Codex reports them: the 5-hour one, then the weekly one. */
const codex = (fiveHourUsed: number, weeklyUsed: number) => ({
  provider: 'codex' as never,
  primary: { utilization: fiveHourUsed, resetsAt: at(2 * HOUR), windowDurationMins: 300 },
  secondary: { utilization: weeklyUsed, resetsAt: at(72 * HOUR), windowDurationMins: 7 * 24 * 60 },
});
const pool = (members: PoolMember[], resetsAt: string | null = null): ProviderPool => ({
  id: id(900),
  slug: 'claude-accounts',
  label: 'Claude accounts',
  resetsAt,
  members,
});

describe("a pool's head line", () => {
  it("shows the gauge of the account the next session runs on — never the members' average", () => {
    const spent = member(1, { state: 'SPENT', planUsage: fiveHour(100), resetsAt: at(HOUR) });
    const fresh = member(2, { state: 'AVAILABLE', planUsage: fiveHour(0), next: true });
    const head = poolHeadline(pool([spent, fresh]));
    expect(head.kind).toBe('next');
    if (head.kind !== 'next') return;
    expect(head.member.label).toBe('Account 2');
    // One spent account and one untouched average to 50%, which no account is at.
    expect(head.quota?.percent).toBe(0);
    expect(head.quota?.percent).not.toBe(50);
  });

  it('names the account even when it has no quota to draw', () => {
    const head = poolHeadline(pool([member(1, { next: true })]));
    expect(head).toMatchObject({ kind: 'next', quota: null });
  });

  it("says when a fully spent pool frees up by the pool's own reset — the earliest account's", () => {
    const early = member(1, { state: 'SPENT', planUsage: fiveHour(100), resetsAt: at(HOUR) });
    const late = member(2, { state: 'SPENT', planUsage: fiveHour(100), resetsAt: at(4 * HOUR) });
    expect(poolHeadline(pool([late, early], at(HOUR)))).toEqual({ kind: 'spent', resetsAt: at(HOUR) });
  });

  it('has no account to name when every account is refused or off', () => {
    expect(poolHeadline(pool([member(1, { state: 'REFUSED' }), member(2, { state: 'DISABLED' })]))).toEqual({
      kind: 'none',
      reason: 'No account can run',
    });
    expect(poolHeadline(pool([]))).toEqual({ kind: 'none', reason: 'No account can run' });
  });

  it("says why a pool nothing in can run is out in the server's words, before any reset", () => {
    expect(poolHeadline({ ...pool([]), unavailable: 'No accounts' })).toEqual({ kind: 'none', reason: 'No accounts' });
    // A member the pool no longer admits can still report a spent window; no reset makes it a candidate.
    const stale = member(1, { state: 'SPENT', planUsage: fiveHour(100), resetsAt: at(HOUR) });
    expect(poolHeadline({ ...pool([stale], at(HOUR)), unavailable: 'No account can run' })).toEqual({
      kind: 'none',
      reason: 'No account can run',
    });
  });
});

describe('an account the pool would no longer admit', () => {
  const metered = { reason: 'NOT_SUBSCRIPTION_TOKEN', message: 'Metered API key — no 5-hour window' };
  const foreign = { reason: 'NOT_ANTHROPIC_ENDPOINT', message: 'Endpoint is not api.anthropic.com' };
  const key = (n: number, poolRefusal: ProviderRow['poolRefusal']) => ({ id: id(n), poolRefusal }) as ProviderRow;
  // As GET /providers/mine gives them: a verdict on every key, whether or not it is in a pool.
  const refusals = poolRefusals([key(1, null), key(2, metered), key(3, foreign), key(4, undefined)]);

  it("is out in the words joining the pool is refused with, whatever the view reads it as", () => {
    for (const state of ['NO_QUOTA', 'AVAILABLE', 'RUNNING', 'SPENT', 'REFUSED'] as const) {
      expect(memberRefusal(member(2, { state }), refusals)).toBe('Metered API key — no 5-hour window');
      expect(memberStatus(member(2, { state }), NOW, memberRefusal(member(2, { state }), refusals))).toEqual({
        label: 'Unavailable',
        color: 'red',
      });
    }
    expect(memberRefusal(member(3), refusals)).toBe('Endpoint is not api.anthropic.com');
    expect(memberRefusal(member(1), refusals)).toBeNull();
    // A key the server gave no verdict for is not refused on a guess.
    expect(memberRefusal(member(4), refusals)).toBeNull();
    expect(memberRefusal(member(5), refusals)).toBeNull();
  });

  it('matches its key whichever id spelling either arrives in', () => {
    const raw = { ...member(2), id: '0195c0de-0000-7000-8000-000000000002' };
    expect(memberRefusal(raw, refusals)).toBe('Metered API key — no 5-hour window');
  });

  it('reads as Disabled once its owner switched it off: the reason the server names first', () => {
    const off = member(2, { state: 'DISABLED', enabled: false });
    expect(memberRefusal(off, refusals)).toBeNull();
    expect(memberStatus(off, NOW, memberRefusal(off, refusals)).label).toBe('Disabled');
  });

  it('is not counted among the accounts a session could start on', () => {
    const claude = pool([
      member(1, { state: 'RUNNING', planUsage: fiveHour(70) }),
      member(2),
      member(3, { state: 'AVAILABLE', planUsage: fiveHour(10) }),
      member(5, { state: 'AVAILABLE', planUsage: fiveHour(20), next: true }),
    ]);
    expect(availableCount(claude, refusals)).toBe(2);
    // Without the keys' verdicts every one of them reads as able to take work.
    expect(availableCount(claude, poolRefusals([]))).toBe(4);
  });

  it('counts an account whose quota could not be read: the claim still starts a session on it', () => {
    const claude = pool([
      member(1, { state: 'USAGE_UNKNOWN' }),
      member(5, { state: 'USAGE_UNKNOWN', next: true }),
      member(6, { state: 'REFUSED' }),
    ]);
    expect(canTakeWork(claude.members[0])).toBe(true);
    expect(availableCount(claude, refusals)).toBe(2);
  });
});

describe("a member's status", () => {
  it('reads each state in words', () => {
    expect(memberStatus(member(1, { state: 'RUNNING' })).label).toBe('Running now');
    expect(memberStatus(member(1, { state: 'AVAILABLE' })).label).toBe('Available');
    expect(memberStatus(member(1, { state: 'REFUSED' })).label).toBe('Unavailable · key refused');
    // Not the refused key's words, and not its colour: the endpoint would not report this credential's
    // quota, which is not the same thing as refusing the credential, and the account still runs.
    expect(memberStatus(member(1, { state: 'USAGE_UNKNOWN' }))).toEqual({
      label: 'Unavailable · usage unreadable',
      color: 'default',
    });
    expect(memberStatus(member(1, { state: 'NO_QUOTA' })).label).toBe('No quota reported');
    expect(memberStatus(member(1, { state: 'SPENT', resetsAt: null })).label).toBe('Spent');
    const resets = at(90 * 60 * 1000);
    expect(memberStatus(member(1, { state: 'SPENT', resetsAt: resets }), NOW).label).toBe(
      `Spent · resets ${formatResetTime(resets, NOW)}`,
    );
  });

  it('says a reset time as h:mm AM/PM today, with the date on any other day however near', () => {
    // Local dates, so the day the reader sees is the day the test means.
    const now = new Date(2026, 9, 29, 15, 0).getTime(); // Thursday afternoon
    expect(formatResetTime(new Date(2026, 9, 29, 16, 40).toISOString(), now)).toBe('4:40 PM');
    // Tomorrow morning is under a day out: a bare `6:00 AM` read as this morning's, already past.
    expect(formatResetTime(new Date(2026, 9, 30, 6, 0).toISOString(), now)).toBe('Fri, Oct 30 at 6:00 AM');
    expect(formatResetTime(new Date(2026, 10, 1, 0, 5).toISOString(), now)).toBe('Sun, Nov 1 at 12:05 AM');
    expect(formatResetTime(new Date(2026, 9, 29, 12, 0).toISOString(), now)).toBe('12:00 PM');
  });

});

describe("the window an account's gauge draws", () => {
  // The windows below reset ahead of NOW, which is behind the real clock.
  beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  it('is the one closest to its limit: a weekly limit at 97% stops it before a 5-hour window at 6%', () => {
    const lin = member(1, { state: 'AVAILABLE', planUsage: codex(6, 97), next: true });
    expect(memberQuota(lin)).toMatchObject({ label: 'Weekly limit', percent: 97, nearLimit: true });
    // What the pool's head reads, for the account the next session runs on.
    expect(poolHeadline(pool([lin]))).toMatchObject({
      kind: 'next',
      quota: { label: 'Weekly limit', percent: 97, nearLimit: true },
    });
    // A Claude account the same: its weekly window, all models.
    const busy = member(2, { state: 'AVAILABLE', planUsage: { ...fiveHour(40), sevenDay: { utilization: 95 } } });
    expect(memberQuota(busy)).toMatchObject({ key: 'sevenDay', percent: 95, nearLimit: true });
  });

  it('is the 5-hour window when that one is the tighter, and when the two are level', () => {
    expect(memberQuota(member(1, { state: 'AVAILABLE', planUsage: codex(64, 41) }))).toMatchObject({
      label: '5h limit',
      percent: 64,
      nearLimit: false,
    });
    expect(memberQuota(member(1, { state: 'RUNNING', planUsage: codex(50, 50) }))?.label).toBe('5h limit');
    expect(memberQuota(member(2, { state: 'AVAILABLE', planUsage: fiveHour(30) }))?.key).toBe('fiveHour');
  });

  it('passes over a window whose reset has passed since the last reading', () => {
    const planUsage = {
      ...codex(96, 41),
      primary: { utilization: 96, windowDurationMins: 300, resetsAt: at(HOUR) },
      secondary: { utilization: 41, windowDurationMins: 10_080, resetsAt: at(48 * HOUR) },
    };
    const busy = member(1, { state: 'AVAILABLE', planUsage });
    expect(memberQuota(busy, NOW)).toMatchObject({ label: '5h limit', percent: 96 });
    expect(memberQuota(busy, NOW + 2 * HOUR)).toMatchObject({ label: 'Weekly limit', percent: 41 });
  });

  it('is, for a spent account, still the window that stopped it', () => {
    const weeklySpent = member(1, {
      state: 'SPENT',
      planUsage: { ...fiveHour(40), sevenDay: { utilization: 100, resetsAt: at(48 * HOUR) } },
    });
    expect(memberQuota(weeklySpent)?.key).toBe('sevenDay');
    // Its 5-hour window stopped it, and that is the one drawn — not the weekly one at 97% beside it.
    const spent = member(2, { state: 'SPENT', planUsage: codex(100, 97), resetsAt: at(2 * HOUR) });
    expect(memberQuota(spent)).toMatchObject({ label: '5h limit', percent: 100, nearLimit: true });
    // And a pool with nothing else to run on still says when it frees up, not a window's reading.
    expect(poolHeadline(pool([spent], at(2 * HOUR)))).toEqual({ kind: 'spent', resetsAt: at(2 * HOUR) });
  });

  it('is none for an account that reports no quota', () => {
    expect(memberQuota(member(3))).toBeNull();
  });
});

describe('the account a session on a pool is on', () => {
  const work = member(1, { label: 'Work', state: 'RUNNING', planUsage: fiveHour(70) });
  const home = member(2, { label: 'Home', state: 'AVAILABLE', planUsage: fiveHour(20), next: true });
  const claude = pool([work, home]);

  it('is the member its last claim recorded — not the pool, and not the pool\'s next pick', () => {
    const account = sessionPoolAccount(claude, work.id);
    expect(account).toEqual({ member: work, current: true });
    expect(account?.member.label).not.toBe(claude.label);
  });

  it('matches the recorded member whichever id spelling it arrives in', () => {
    expect(sessionPoolAccount(claude, '0195c0de-0000-7000-8000-000000000001')?.member).toBe(work);
  });

  it('is the one the claim will pick before there has been a claim', () => {
    expect(sessionPoolAccount(claude, null)).toEqual({ member: home, current: false });
  });

  it('is nobody once the recorded member has left the pool', () => {
    expect(sessionPoolAccount(claude, id(77))).toBeNull();
  });
});

describe('a pool as a provider the composer can run', () => {
  const providers = poolsAsProviders([pool([member(1)])]);
  const catalog = { claude: [{ value: 'claude-opus-5', label: 'Opus 5' }] } as never;

  it("runs on Claude Code, with the Claude CLI's own models", () => {
    expect(defaultEngineOf('claude-accounts', providers)).toBe('claude');
    expect(modelOptionsFor(AgentProvider.CLAUDE, 'claude-accounts', catalog, providers)).toEqual([
      { value: 'claude-opus-5', label: 'Opus 5' },
    ]);
    expect(defaultModelFor(AgentProvider.CLAUDE, 'claude-accounts', catalog, providers)).toBe('claude-opus-5');
  });

  it('carries no quota of its own', () => {
    expect(providers[0].planUsage).toBeNull();
  });
});

describe("a Codex pool as a provider: what its accounts' plans allow", () => {
  const codexPool = (offeredModels?: string[]): ProviderPool => ({
    ...pool([]),
    slug: 'codex-pool',
    engine: AgentProvider.CODEX,
    ...(offeredModels ? { offeredModels } : {}),
  });
  const catalog = {
    codex: [
      { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      { value: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
    ],
  } as never;

  it("keeps the runner's Codex catalogue to the models GET /providers/pools says it offers", () => {
    const providers = poolsAsProviders([codexPool(['gpt-5.6-sol'])]);
    expect(providers[0].offeredModels).toEqual(['gpt-5.6-sol']);
    expect(modelOptionsFor(AgentProvider.CODEX, 'codex-pool', catalog, providers)).toEqual([{ value: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' }]);
  });

  it('offers the whole catalogue when the server names nothing', () => {
    const providers = poolsAsProviders([codexPool()]);
    expect(providers[0]).not.toHaveProperty('offeredModels');
    expect(modelOptionsFor(AgentProvider.CODEX, 'codex-pool', catalog, providers).map((option) => option.value)).toEqual([
      'gpt-6.3-astra',
      'gpt-5.6-sol',
    ]);
  });
});

describe('which keys could join a pool', () => {
  const row = (poolRefusal: ProviderRow['poolRefusal']) => ({ poolRefusal }) as ProviderRow;
  it("counts the server's verdict, and nothing it didn't give", () => {
    expect(
      poolEligibleCount([
        row(null),
        row(null),
        row({ reason: 'NOT_SUBSCRIPTION_TOKEN', message: 'Metered API key — no 5-hour window' }),
        row(undefined),
      ]),
    ).toBe(2);
  });
});
