import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PlanUsage, RunnerEngineAccount } from './dto';
import {
  accountCapWindows,
  accountOfEnv,
  antigravityModelBuckets,
  antigravityModelQuota,
  antigravitySpentBuckets,
  codexAccountOfEnv,
  codexAccountSnapshot,
  planUsageBlockedUntil,
  planUsageReported,
  codexAccountToMoveTo,
  codexAccountToStartOn,
  accountToStartOn,
  accountToMoveTo,
  accountToMoveToAt,
  longBuckets,
  modelLongBuckets,
  quotaExpiresAt,
  quotaNearLimit,
  withEnginePlanUsage,
  ACCOUNT_DIR_VAR,
} from './planUsage';

const NOW = new Date('2026-08-03T13:00:00Z');
const LATER = '2026-08-09T05:26:43Z';
const EARLIER = '2026-08-04T01:00:00Z';

/** Shape of the snapshot a Codex runner actually reports with its weekly limit spent. */
const codexExhausted: PlanUsage = {
  provider: 'codex',
  limitId: 'codex',
  planType: 'pro',
  rateLimitReachedType: 'rate_limit_reached',
  primary: { label: 'Weekly limit', utilization: 100, resetsAt: LATER, windowDurationMins: 10080 },
  rateLimits: [
    { limitId: 'codex', primary: { label: 'Weekly limit', utilization: 100, resetsAt: LATER } },
  ],
  fetchedAt: '2026-08-03T12:22:23Z',
};

describe('planUsageBlockedUntil', () => {
  it('reports the reset time of an exhausted window', () => {
    expect(planUsageBlockedUntil(codexExhausted, 'codex', NOW)).toEqual(new Date(LATER));
  });

  it('is null while the window still has room', () => {
    const usage: PlanUsage = { provider: 'codex', primary: { utilization: 99.9, resetsAt: LATER } };
    expect(planUsageBlockedUntil(usage, 'codex', NOW)).toBeNull();
  });

  it('waits for the last of several exhausted windows to clear', () => {
    const usage: PlanUsage = {
      provider: 'claude',
      fiveHour: { utilization: 100, resetsAt: EARLIER },
      sevenDay: { utilization: 100, resetsAt: LATER },
    };
    expect(planUsageBlockedUntil(usage, 'claude', NOW)).toEqual(new Date(LATER));
  });

  it('ignores an exhausted window whose reset has already passed', () => {
    const usage: PlanUsage = {
      provider: 'codex',
      primary: { utilization: 100, resetsAt: '2026-08-03T12:00:00Z' },
    };
    expect(planUsageBlockedUntil(usage, 'codex', NOW)).toBeNull();
  });

  it('does not block when the provider reported no reset time', () => {
    // Nothing defensible to wait for — the caller's failure backoff handles this instead.
    const usage: PlanUsage = { provider: 'codex', primary: { utilization: 100 } };
    expect(planUsageBlockedUntil(usage, 'codex', NOW)).toBeNull();
  });

  it('reads the per-provider snapshot a multi-runtime runner nests', () => {
    const usage: PlanUsage = {
      claude: { fiveHour: { utilization: 12, resetsAt: LATER } },
      codex: { primary: { utilization: 100, resetsAt: LATER } },
    };
    expect(planUsageBlockedUntil(usage, 'codex', NOW)).toEqual(new Date(LATER));
    expect(planUsageBlockedUntil(usage, 'claude', NOW)).toBeNull();
  });

  it('never charges one provider with another provider quota', () => {
    // A BYOK slug borrows a built-in runtime but bills its own key, so a spent codex
    // subscription must not hold it back.
    expect(planUsageBlockedUntil(codexExhausted, 'claude', NOW)).toBeNull();
    expect(planUsageBlockedUntil(codexExhausted, 'deepseek', NOW)).toBeNull();
  });

  it('handles a runner that reports no usage at all', () => {
    expect(planUsageBlockedUntil(null, 'codex', NOW)).toBeNull();
    expect(planUsageBlockedUntil({}, 'codex', NOW)).toBeNull();
  });
});

/** Work's slot id, as the runner names a slot it added. */
const WORK = '3fa91c2e';

/** A runner with two Codex accounts: Default's windows as the snapshot's own, Work's under its id. */
const twoAccounts = (defaultUsed: number, workUsed: number): PlanUsage => ({
  provider: 'codex',
  primary: { utilization: defaultUsed, resetsAt: EARLIER, windowDurationMins: 300 },
  accounts: {
    [WORK]: { provider: 'codex', primary: { utilization: workUsed, resetsAt: LATER, windowDurationMins: 300 } },
  },
});

describe('a runner with more than one Codex account', () => {
  it("judges the account a run spends, and Default's windows only for Default", () => {
    const defaultSpent = twoAccounts(100, 8);
    expect(planUsageBlockedUntil(defaultSpent, 'codex', NOW, 'default')).toEqual(new Date(EARLIER));
    // Before accounts every Codex run was Default's, so a caller naming none still asks about Default.
    expect(planUsageBlockedUntil(defaultSpent, 'codex', NOW)).toEqual(new Date(EARLIER));
    expect(planUsageBlockedUntil(defaultSpent, 'codex', NOW, WORK)).toBeNull();

    const workSpent = twoAccounts(62, 100);
    expect(planUsageBlockedUntil(workSpent, 'codex', NOW, WORK)).toEqual(new Date(LATER));
    expect(planUsageBlockedUntil(workSpent, 'codex', NOW, 'default')).toBeNull();
  });

  it('reads the accounts of a multi-runtime runner the same way', () => {
    const { provider: _codex, ...codex } = twoAccounts(100, 8);
    const usage: PlanUsage = { claude: { fiveHour: { utilization: 12, resetsAt: LATER } }, codex };
    expect(planUsageBlockedUntil(usage, 'codex', NOW, 'default')).toEqual(new Date(EARLIER));
    expect(planUsageBlockedUntil(usage, 'codex', NOW, WORK)).toBeNull();
    expect(planUsageReported(usage, 'codex', WORK)).toBe(true);
  });

  it('knows nothing about an account that has not been read, nor about a run on no account', () => {
    const usage = twoAccounts(100, 100);
    for (const account of ['0badf00d', null]) {
      expect(planUsageBlockedUntil(usage, 'codex', NOW, account)).toBeNull();
      expect(planUsageReported(usage, 'codex', account)).toBe(false);
    }
    expect(planUsageReported(usage, 'codex', 'default')).toBe(true);
    // An engine that keeps one login for the machine has no accounts: its question is answered as before.
    expect(planUsageReported({ provider: 'opencode', primary: { utilization: 1 } }, 'opencode', null)).toBe(true);
  });

  it("does not call Default reported when the snapshot holds only other accounts", () => {
    const { primary: _default, ...onlyWork } = twoAccounts(0, 100);
    expect(codexAccountSnapshot(onlyWork, 'default')).toBeUndefined();
    expect(planUsageReported(onlyWork, 'codex', 'default')).toBe(false);
    expect(planUsageReported(onlyWork, 'codex')).toBe(false);
    expect(planUsageBlockedUntil(onlyWork, 'codex', NOW, WORK)).toEqual(new Date(LATER));
  });

  it("gives each account its own part, and no account another's", () => {
    const usage = twoAccounts(62, 8);
    expect(codexAccountSnapshot(usage, 'default')).toEqual({
      provider: 'codex',
      primary: { utilization: 62, resetsAt: EARLIER, windowDurationMins: 300 },
    });
    expect(codexAccountSnapshot(usage, WORK)?.primary?.utilization).toBe(8);
    expect(codexAccountSnapshot(usage, 'constructor')).toBeUndefined();
    // A snapshot from before accounts is Default's whole.
    expect(codexAccountSnapshot(codexExhausted, 'default')).toBe(codexExhausted);
  });
});

describe('a runner with more than one Claude account', () => {
  /** Default's windows as the Claude snapshot's own, Work's under its id — the shape the runner
   *  reports (src/runner-go/claude_account_usage.go), nested beside a Codex snapshot. */
  const claudeAccounts = (defaultUsed: number, workUsed: number): PlanUsage => ({
    claude: {
      fiveHour: { utilization: defaultUsed, resetsAt: EARLIER },
      accounts: { [WORK]: { fiveHour: { utilization: workUsed, resetsAt: LATER } } },
    },
    codex: { primary: { utilization: 3, resetsAt: LATER } },
  });

  it("judges the account a run spends, and Default's windows only for Default", () => {
    const defaultSpent = claudeAccounts(100, 8);
    expect(planUsageBlockedUntil(defaultSpent, 'claude', NOW, 'default')).toEqual(new Date(EARLIER));
    expect(planUsageBlockedUntil(defaultSpent, 'claude', NOW)).toEqual(new Date(EARLIER));
    expect(planUsageBlockedUntil(defaultSpent, 'claude', NOW, WORK)).toBeNull();

    const workSpent = claudeAccounts(62, 100);
    expect(planUsageBlockedUntil(workSpent, 'claude', NOW, WORK)).toEqual(new Date(LATER));
    expect(planUsageBlockedUntil(workSpent, 'claude', NOW, 'default')).toBeNull();
  });

  it("starts a session on the account whose week ends first, until that one's 5-hour window passes 80%", () => {
    const accounts: RunnerEngineAccount[] = [
      { id: 'default', home: '/root/.claude', auth: 'yes' },
      { id: WORK, home: `/root/.orbit/claude-accounts/${WORK}`, auth: 'yes' },
    ];
    /** 2026-10-02 on wikova, in miniature: Work's week ends days before Default's, and every new
     *  session went to Work while Default sat at 1% of its 5 hours. */
    const usage = (workFiveHour: number): PlanUsage => ({
      claude: {
        fiveHour: { utilization: 1, resetsAt: EARLIER },
        sevenDay: { utilization: 0, resetsAt: '2026-08-09T03:59:59Z' },
        accounts: {
          [WORK]: {
            fiveHour: { utilization: workFiveHour, resetsAt: EARLIER },
            sevenDay: { utilization: 59, resetsAt: '2026-08-06T21:59:59Z' },
          },
        },
      },
    });
    expect(accountToStartOn('claude', accounts, usage(79), NOW)).toBe(WORK);
    expect(accountToStartOn('claude', accounts, usage(85), NOW)).toBe('default');
  });

  it('knows nothing about an account that has not been read, nor about a run on a key of its own', () => {
    const usage = claudeAccounts(100, 100);
    for (const account of ['0badf00d', null]) {
      expect(planUsageBlockedUntil(usage, 'claude', NOW, account)).toBeNull();
      expect(planUsageReported(usage, 'claude', account)).toBe(false);
    }
    expect(planUsageReported(usage, 'claude', WORK)).toBe(true);
  });
});

describe('accountOfEnv', () => {
  // The same rule for every engine whose CLI keeps one login per directory.
  const claudeAccounts: RunnerEngineAccount[] = [
    { id: 'default', home: '/root/.claude', auth: 'yes' },
    { id: WORK, name: 'Work', home: '/root/.orbit/claude-accounts/3fa91c2e', auth: 'yes' },
  ];

  it('names the Claude account a session\'s CLAUDE_CONFIG_DIR selects', () => {
    expect(accountOfEnv('claude', null, claudeAccounts)).toBe('default');
    expect(accountOfEnv('claude', { HOME: '/root' }, claudeAccounts)).toBe('default');
    expect(accountOfEnv('claude', { CLAUDE_CONFIG_DIR: '/root/.orbit/claude-accounts/3fa91c2e' }, claudeAccounts)).toBe(WORK);
    // One engine's variable says nothing about another's account.
    expect(accountOfEnv('claude', { CODEX_HOME: '/root/.orbit/claude-accounts/3fa91c2e' }, claudeAccounts)).toBe('default');
    expect(accountOfEnv('codex', { CLAUDE_CONFIG_DIR: '/root/.orbit/claude-accounts/3fa91c2e' }, claudeAccounts)).toBe('default');
  });

  it('is no account for a login of the session\'s own, or an engine that keeps none', () => {
    expect(accountOfEnv('claude', { ANTHROPIC_AUTH_TOKEN: 'tok' }, claudeAccounts)).toBeNull();
    expect(accountOfEnv('claude', { ANTHROPIC_BASE_URL: 'https://x.invalid' }, claudeAccounts)).toBeNull();
    expect(accountOfEnv('claude', { CLAUDE_CONFIG_DIR: '/srv/claude' }, claudeAccounts)).toBeNull();
    // OpenCode keeps one login for the whole machine: nothing to name.
    expect(accountOfEnv('opencode', { HOME: '/root' }, claudeAccounts)).toBeNull();
  });
});

describe('codexAccountOfEnv', () => {
  const accounts: RunnerEngineAccount[] = [
    { id: 'default', codexHome: '/root/.codex', auth: 'yes' },
    { id: WORK, name: 'Work', codexHome: '/root/.orbit/codex-accounts/3fa91c2e', auth: 'yes' },
  ];

  it('is Default for a session that names no CODEX_HOME, or names Default\'s', () => {
    expect(codexAccountOfEnv(null, accounts)).toBe('default');
    expect(codexAccountOfEnv({ ORBIT_TEST: '1', CODEX_API_KEY: ' ', OPENAI_API_KEY: '' }, accounts)).toBe('default');
    expect(codexAccountOfEnv({ CODEX_HOME: '/root/.codex' }, accounts)).toBe('default');
    expect(codexAccountOfEnv({ HOME: '/root' }, accounts)).toBe('default');
    // An older runner lists no accounts; a session naming none was, and is, Default's.
    expect(codexAccountOfEnv({}, undefined)).toBe('default');
  });

  it('is the account whose CODEX_HOME the session runs in', () => {
    expect(codexAccountOfEnv({ CODEX_HOME: '/root/.orbit/codex-accounts/3fa91c2e' }, accounts)).toBe(WORK);
    expect(codexAccountOfEnv({ CODEX_HOME: '/root/.orbit/./codex-accounts//3fa91c2e/' }, accounts)).toBe(WORK);
  });

  it('is no account for a CODEX_HOME none lives in, or a key of the session\'s own', () => {
    expect(codexAccountOfEnv({ CODEX_HOME: '/srv/codex' }, accounts)).toBeNull();
    expect(codexAccountOfEnv({ HOME: '/home/ada' }, accounts)).toBeNull();
    // Relative to wherever the session runs, which is not known here.
    expect(codexAccountOfEnv({ CODEX_HOME: '.codex' }, accounts)).toBeNull();
    expect(codexAccountOfEnv({ CODEX_HOME: '/root/.codex' }, undefined)).toBeNull();
    expect(codexAccountOfEnv({ CODEX_API_KEY: 'sk-test' }, accounts)).toBeNull();
    expect(codexAccountOfEnv({ CODEX_HOME: '/root/.orbit/codex-accounts/3fa91c2e', OPENAI_BASE_URL: 'https://x.invalid/v1' }, accounts)).toBeNull();
  });
});

describe('quotaExpiresAt — when what an account has left goes to waste', () => {
  const IN_TWO_HOURS = '2026-08-03T15:00:00Z';
  const IN_THREE_DAYS = '2026-08-06T13:00:00Z';

  it("is the reset of the account's longest window: its week, not its 5 hours", () => {
    const claude = {
      provider: 'claude' as const,
      fiveHour: { utilization: 40, resetsAt: IN_TWO_HOURS },
      sevenDay: { utilization: 10, resetsAt: IN_THREE_DAYS },
    };
    expect(quotaExpiresAt(claude, NOW)).toBe(Date.parse(IN_THREE_DAYS));
    const codex = {
      provider: 'codex' as const,
      primary: { utilization: 40, windowDurationMins: 300, resetsAt: IN_TWO_HOURS },
      secondary: { utilization: 10, windowDurationMins: 10080, resetsAt: IN_THREE_DAYS },
    };
    expect(quotaExpiresAt(codex, NOW)).toBe(Date.parse(IN_THREE_DAYS));
    // A Pro login reporting a weekly window alone.
    expect(quotaExpiresAt({ provider: 'codex', primary: codex.secondary }, NOW)).toBe(Date.parse(IN_THREE_DAYS));
  });

  it('is never, for nothing known to expire: no reading, no reset, or a reset already behind us', () => {
    expect(quotaExpiresAt(null, NOW)).toBe(Number.POSITIVE_INFINITY);
    expect(quotaExpiresAt({ provider: 'claude', fiveHour: { utilization: 40 } }, NOW)).toBe(Number.POSITIVE_INFINITY);
    const lapsedWeek = {
      provider: 'claude' as const,
      fiveHour: { utilization: 40, resetsAt: IN_TWO_HOURS },
      sevenDay: { utilization: 10, resetsAt: '2026-08-03T12:00:00Z' },
    };
    // The week it describes is over, so the 5 hours are what is left to go by.
    expect(quotaExpiresAt(lapsedWeek, NOW)).toBe(Date.parse(IN_TWO_HOURS));
  });

  it('calls a 5-hour window nearly spent at 80%, a longer one at 90%, until its reset has passed', () => {
    const claude = (fiveHour: number, sevenDay: number) => ({
      provider: 'claude' as const,
      fiveHour: { utilization: fiveHour, resetsAt: IN_TWO_HOURS },
      sevenDay: { utilization: sevenDay, resetsAt: IN_THREE_DAYS },
    });
    expect(quotaNearLimit(claude(79, 89), NOW)).toBe(false);
    expect(quotaNearLimit(claude(80, 0), NOW)).toBe(true);
    expect(quotaNearLimit(claude(0, 90), NOW)).toBe(true);
    // By the window's length, never its slot: Codex reports a Plus login's 5-hour window and a Pro
    // login's weekly one alike, as its `primary`.
    const codex = (utilization: number, windowDurationMins?: number) => ({
      provider: 'codex' as const,
      primary: { utilization, resetsAt: IN_TWO_HOURS, ...(windowDurationMins ? { windowDurationMins } : {}) },
    });
    expect(quotaNearLimit(codex(80, 300), NOW)).toBe(true);
    expect(quotaNearLimit(codex(89, 10080), NOW)).toBe(false);
    expect(quotaNearLimit(codex(90, 10080), NOW)).toBe(true);
    // One that does not say how long it is is held to the longer windows' mark.
    expect(quotaNearLimit(codex(89), NOW)).toBe(false);
    const lapsed = { provider: 'claude' as const, fiveHour: { utilization: 100, resetsAt: '2026-08-03T12:00:00Z' } };
    expect(quotaNearLimit(lapsed, NOW)).toBe(false);
    expect(quotaNearLimit(null, NOW)).toBe(false);
  });
});

describe('codexAccountToStartOn — where a session with no account picked starts', () => {
  const PRO = '1fda3f43';
  const account = (id: string, auth: 'yes' | 'no' | 'unknown' = 'yes'): RunnerEngineAccount => ({
    id,
    home: id === 'default' ? '/root/.codex' : `/root/.orbit/codex-accounts/${id}`,
    auth,
  });
  const both = [account('default'), account(PRO)];
  const win = (utilization: number, mins: number, resetsAt: string | undefined = LATER) => ({
    utilization,
    windowDurationMins: mins,
    ...(resetsAt ? { resetsAt } : {}),
  });
  /** Default a Plus login (a 5-hour and a weekly window), Pro reporting only a weekly one. */
  const usage = (fiveHour: number, weekly: number, pro: number | null, proReset?: string): PlanUsage => ({
    codex: {
      provider: 'codex',
      primary: win(fiveHour, 300, EARLIER),
      secondary: win(weekly, 10080),
      ...(pro === null ? {} : { accounts: { [PRO]: { provider: 'codex', primary: win(pro, 10080, proReset) } } }),
    },
  });

  it('spends the quota that resets soonest first, so none of it goes unused', () => {
    // Pro's week ends in two days, Default's in six: Pro, though it has used more of it. Default's
    // 5-hour window resets sooner still, and loses nothing its week does not cap anyway.
    expect(codexAccountToStartOn(both, usage(5, 18, 40, '2026-08-05T13:00:00Z'), NOW)).toBe(PRO);
    expect(codexAccountToStartOn(both, usage(5, 18, 40, '2026-08-10T00:00:00Z'), NOW)).toBe('default');
  });

  it('takes an account with a window nearly spent last, however soon it resets', () => {
    expect(codexAccountToStartOn(both, usage(5, 18, 92, '2026-08-05T13:00:00Z'), NOW)).toBe('default');
    expect(codexAccountToStartOn(both, usage(95, 18, 40), NOW)).toBe(PRO);
    // Last is still a place: it takes the run over a spent account.
    expect(codexAccountToStartOn(both, usage(100, 18, 92), NOW)).toBe(PRO);
  });

  it("leaves the last fifth of a Plus login's 5 hours to the sessions already on it, and a Pro login's week its last tenth", () => {
    // Default's week ends first, so it takes the run — until its 5-hour window passes 80%.
    expect(codexAccountToStartOn(both, usage(79, 18, 40, '2026-08-10T00:00:00Z'), NOW)).toBe('default');
    expect(codexAccountToStartOn(both, usage(80, 18, 40, '2026-08-10T00:00:00Z'), NOW)).toBe(PRO);
    // Pro reports its week in the slot Plus reports its 5 hours in: at 85% it is not nearly spent, and
    // its week ending first still takes the run.
    expect(codexAccountToStartOn(both, usage(5, 18, 85, '2026-08-05T13:00:00Z'), NOW)).toBe(PRO);
  });

  it("passes over a spent account, and on equal expiry ranks the rest by each one's tightest window", () => {
    // Default's 5-hour window spent: Pro, whatever its weekly use.
    expect(codexAccountToStartOn(both, usage(100, 18, 70), NOW)).toBe(PRO);
    // Default's tightest window is its weekly 18%, Pro's its weekly 0%.
    expect(codexAccountToStartOn(both, usage(5, 18, 0), NOW)).toBe(PRO);
    // Pro has used more of its only window than Default of either of its own.
    expect(codexAccountToStartOn(both, usage(5, 18, 40), NOW)).toBe('default');
    // A tie goes to Default.
    expect(codexAccountToStartOn(both, usage(18, 18, 18), NOW)).toBe('default');
  });

  it('ranks an account nothing was read for after every one with room, but still takes it over a spent one', () => {
    expect(codexAccountToStartOn(both, usage(79, 18, null), NOW)).toBe('default');
    // Ahead of one nearly spent, though: nothing says the unread one is.
    expect(codexAccountToStartOn(both, usage(80, 18, null), NOW)).toBe(PRO);
    expect(codexAccountToStartOn(both, usage(100, 18, null), NOW)).toBe(PRO);
  });

  it('never picks an account the CLI says is signed out', () => {
    expect(codexAccountToStartOn([account('default'), account(PRO, 'no')], usage(90, 18, 0), NOW)).toBe('default');
    expect(codexAccountToStartOn([account('default', 'no'), account(PRO, 'no')], usage(0, 0, 0), NOW)).toBeNull();
  });

  it('with every account spent, starts where the first window frees up', () => {
    // Default's 5-hour window resets EARLIER, Pro's weekly LATER.
    expect(codexAccountToStartOn(both, usage(100, 18, 100), NOW)).toBe('default');
    expect(codexAccountToStartOn(both, usage(100, 18, 100, '2026-08-03T14:00:00Z'), NOW)).toBe(PRO);
  });

  it('counts a spent window with no reset time as spent, and one past its reset as not', () => {
    const noReset: PlanUsage = {
      codex: { provider: 'codex', primary: win(100, 300, undefined), accounts: { [PRO]: { provider: 'codex', primary: win(60, 10080) } } },
    };
    expect(codexAccountToStartOn(both, noReset, NOW)).toBe(PRO);
    // Past its reset, a full window is no longer spent: Default, read, beats Pro, unread.
    const lapsed: PlanUsage = { codex: { provider: 'codex', primary: win(100, 300, '2026-08-03T12:00:00Z') } };
    expect(codexAccountToStartOn(both, lapsed, NOW)).toBe('default');
  });

  it('has nothing to choose with fewer than two accounts', () => {
    expect(codexAccountToStartOn([account('default')], usage(100, 18, null), NOW)).toBeNull();
    expect(codexAccountToStartOn([], usage(100, 18, null), NOW)).toBeNull();
    expect(codexAccountToStartOn(undefined, null, NOW)).toBeNull();
  });

  it('with Default removed from Orbit, chooses among the accounts that remain — the only one too', () => {
    const removed = { defaultRemoved: true };
    // Default has room and Pro has none: Pro all the same, as the only account left.
    expect(accountToStartOn('codex', [account(PRO)], usage(5, 18, 100), NOW, removed)).toBe(PRO);
    expect(accountToStartOn('codex', both, usage(5, 18, 100), NOW, removed)).toBe(PRO);
    // Pro signed out: still Pro, whose sign-in the session waits on.
    expect(accountToStartOn('codex', [account('default'), account(PRO, 'no')], usage(5, 18, 0), NOW, removed)).toBe(PRO);
    // Two remaining, both spent: the one that frees up first.
    const TEAM = '7b02d9e1';
    const spent: PlanUsage = {
      codex: {
        provider: 'codex',
        primary: win(5, 300, EARLIER),
        accounts: {
          [PRO]: { provider: 'codex', primary: win(100, 10080, LATER) },
          [TEAM]: { provider: 'codex', primary: win(100, 10080, '2026-08-03T14:00:00Z') },
        },
      },
    };
    expect(accountToStartOn('codex', [...both, account(TEAM)], spent, NOW, removed)).toBe(TEAM);
    // Nothing remains: nothing to choose.
    expect(accountToStartOn('codex', [account('default')], usage(5, 18, null), NOW, removed)).toBeNull();
    // Not removed, the answers are the ones above.
    expect(accountToStartOn('codex', both, usage(5, 18, 100), NOW, { defaultRemoved: false })).toBe('default');
  });
});

describe('codexAccountToMoveTo — where a session whose account hit its limit goes, between turns', () => {
  const PRO = '1fda3f43';
  const WORK = '3fa91c2e';
  const account = (id: string, auth: 'yes' | 'no' | 'unknown' = 'yes'): RunnerEngineAccount => ({
    id,
    home: id === 'default' ? '/root/.codex' : `/root/.orbit/codex-accounts/${id}`,
    auth,
  });
  const three = [account('default'), account(PRO), account(WORK)];
  const win = (utilization: number, resetsAt = LATER) => ({ utilization, windowDurationMins: 300, resetsAt });
  const usage = (def: number, pro: number, work: number): PlanUsage => ({
    codex: {
      provider: 'codex',
      primary: win(def),
      accounts: {
        [PRO]: { provider: 'codex', primary: win(pro) },
        [WORK]: { provider: 'codex', primary: win(work) },
      },
    },
  });

  it('moves to the other account a new session would start on, never back onto the one it leaves', () => {
    expect(codexAccountToMoveTo(three, usage(100, 40, 10), NOW, 'default')).toBe(WORK);
    // The one whose quota resets soonest, as a new session's start: Pro's window ends first.
    const proEndsSooner: PlanUsage = {
      codex: {
        provider: 'codex',
        primary: win(100),
        accounts: { [PRO]: { provider: 'codex', primary: win(40, EARLIER) }, [WORK]: { provider: 'codex', primary: win(10) } },
      },
    };
    expect(codexAccountToMoveTo(three, proEndsSooner, NOW, 'default')).toBe(PRO);
    // The account being left ranks first on paper (its snapshot has not caught up with the limit yet),
    // and is still passed over: the run just said it is spent.
    expect(codexAccountToMoveTo(three, usage(5, 40, 10), NOW, 'default')).toBe(WORK);
    expect(codexAccountToMoveTo(three, usage(100, 40, 10), NOW, WORK)).toBe(PRO);
  });

  it('never moves onto a spent or signed-out account: then the session waits for its own reset', () => {
    expect(codexAccountToMoveTo(three, usage(100, 100, 100), NOW, 'default')).toBeNull();
    expect(codexAccountToMoveTo([account('default'), account(PRO, 'no')], usage(100, 0, 0), NOW, 'default')).toBeNull();
  });

  it('takes an account nothing was read for, over none at all', () => {
    const unread: PlanUsage = { codex: { provider: 'codex', primary: win(100) } };
    expect(codexAccountToMoveTo([account('default'), account(PRO)], unread, NOW, 'default')).toBe(PRO);
  });

  it('has nowhere to go without a second account', () => {
    expect(codexAccountToMoveTo([account('default')], usage(100, 0, 0), NOW, 'default')).toBeNull();
    expect(codexAccountToMoveTo(undefined, null, NOW, 'default')).toBeNull();
  });
});

describe('accountToMoveToAt — when a session whose account hit its limit can go again on another', () => {
  const ACCOUNT_2 = '1e84046c';
  const ACCOUNT_3 = '44bf2acd';
  const account = (id: string, auth: 'yes' | 'no' | 'unknown' = 'yes', pausedUntil?: string): RunnerEngineAccount => ({
    id,
    home: id === 'default' ? '/root/.claude' : `/root/.orbit/claude-accounts/${id}`,
    auth,
    ...(pausedUntil ? { pausedUntil } : {}),
  });
  const three = [account('default'), account(ACCOUNT_2), account(ACCOUNT_3)];
  const IN_AN_HOUR = '2026-08-03T14:00:00Z';
  /** 2026-10-08 on HPC, in miniature: Account 3's week spent for days while Account 2's 5 hours came
   *  back within the hour — and the session on Account 3 waited for its own week. */
  const usage = (def: number, two: number, three: number): PlanUsage => ({
    claude: {
      sevenDay: { utilization: def, resetsAt: EARLIER },
      accounts: {
        [ACCOUNT_2]: { fiveHour: { utilization: two, resetsAt: IN_AN_HOUR } },
        [ACCOUNT_3]: { sevenDay: { utilization: three, resetsAt: LATER } },
      },
    },
  });

  it('is now while another account has room', () => {
    expect(accountToMoveToAt('claude', three, usage(100, 40, 100), NOW, ACCOUNT_3)).toEqual(NOW);
    expect(accountToMoveToAt('claude', three, usage(40, 100, 100), NOW, ACCOUNT_3)).toEqual(NOW);
  });

  it('with every other account spent, is the first of their resets, not the reset of the one it leaves', () => {
    expect(accountToMoveToAt('claude', three, usage(100, 100, 100), NOW, ACCOUNT_3)).toEqual(new Date(IN_AN_HOUR));
    expect(accountToMoveToAt('claude', three, usage(100, 100, 100), NOW, ACCOUNT_2)).toEqual(new Date(EARLIER));
  });

  it("counts a paused account's pause, and passes over one signed out", () => {
    const paused = [account('default', 'yes', LATER), account(ACCOUNT_2), account(ACCOUNT_3)];
    expect(accountToMoveToAt('claude', paused, usage(40, 100, 100), NOW, ACCOUNT_3)).toEqual(new Date(IN_AN_HOUR));
    const signedOut = [account('default'), account(ACCOUNT_2, 'no'), account(ACCOUNT_3)];
    expect(accountToMoveToAt('claude', signedOut, usage(100, 40, 100), NOW, ACCOUNT_3)).toEqual(new Date(EARLIER));
  });

  it('is null when no other account names a moment, or there is no other account', () => {
    const noReset: PlanUsage = { claude: { sevenDay: { utilization: 100 } } };
    expect(accountToMoveToAt('claude', [account('default'), account(ACCOUNT_3)], noReset, NOW, ACCOUNT_3)).toBeNull();
    expect(accountToMoveToAt('claude', [account('default', 'no'), account(ACCOUNT_3)], usage(0, 0, 100), NOW, ACCOUNT_3)).toBeNull();
    expect(accountToMoveToAt('claude', [account(ACCOUNT_3)], usage(0, 0, 100), NOW, ACCOUNT_3)).toBeNull();
    expect(accountToMoveToAt('claude', undefined, null, NOW, ACCOUNT_3)).toBeNull();
  });

  it('scopes Antigravity account failover by model bucket group when model is provided', () => {
    const agyAccounts: RunnerEngineAccount[] = [
      { id: 'default', home: '/root/.orbit/antigravity/google', auth: 'yes' },
      { id: ACCOUNT_2, home: `/root/.orbit/antigravity/accounts/${ACCOUNT_2}`, auth: 'yes' },
    ];
    const agyUsage: PlanUsage = {
      antigravity: {
        buckets: [
          { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0, resetTime: LATER },
          { id: '3p-weekly', window: 'weekly', remainingFraction: 0.8, resetTime: LATER },
        ],
        accounts: {
          [ACCOUNT_2]: {
            buckets: [
              // Gemini bucket has room, 3p bucket is spent until LATER.
              { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.7, resetTime: LATER },
              { id: '3p-weekly', window: 'weekly', remainingFraction: 0, resetTime: LATER },
            ],
          },
        },
      },
    };
    // For a Gemini model, Account 2 has room (its spent 3p bucket is irrelevant).
    expect(
      accountToMoveTo('antigravity', agyAccounts, agyUsage, NOW, 'default', { model: 'gemini-3.8-flash' }),
    ).toBe(ACCOUNT_2);
    expect(
      accountToMoveToAt('antigravity', agyAccounts, agyUsage, NOW, 'default', 'gemini-3.8-flash'),
    ).toEqual(NOW);
    // For a 3p model, Account 2's 3p bucket is spent until LATER.
    expect(
      accountToMoveTo('antigravity', agyAccounts, agyUsage, NOW, 'default', { model: 'claude-opus-5-5' }),
    ).toBeNull();
    expect(
      accountToMoveToAt('antigravity', agyAccounts, agyUsage, NOW, 'default', 'claude-opus-5-5'),
    ).toEqual(new Date(LATER));
  });
});

describe('an account takes no more than its share of the active sessions', () => {
  const ACCOUNT_2 = '1e84046c';
  const ACCOUNT_3 = '44bf2acd';
  const IN_TWO_HOURS = '2026-08-03T15:00:00Z';
  const IN_FOUR_DAYS = '2026-08-07T13:00:00Z';
  const IN_A_DAY = new Date('2026-08-04T13:00:00Z').toISOString();
  const account = (id: string, activeSessions?: number, extra: Partial<RunnerEngineAccount> = {}): RunnerEngineAccount => ({
    id,
    home: `/homes/${id}`,
    auth: 'yes',
    ...(activeSessions === undefined ? {} : { activeSessions }),
    ...extra,
  });
  const fiveHour = (utilization: number, resetsAt = IN_TWO_HOURS) => ({
    fiveHour: { utilization, windowDurationMins: 300, resetsAt },
  });
  const usage = (def: number, two: number, three: number, defaultResets = IN_TWO_HOURS): PlanUsage => ({
    claude: {
      ...fiveHour(def, defaultResets),
      accounts: { [ACCOUNT_2]: fiveHour(two), [ACCOUNT_3]: fiveHour(three) },
    },
  });
  const spread = (def: number, two: number, three: number) => [account('default', def), account(ACCOUNT_2, two), account(ACCOUNT_3, three)];

  it('moves a spent account\'s sessions onto the others up to an even split, and the rest stay', () => {
    // 15 sessions over three accounts is five each, so the first-ranked one takes five and no more.
    expect(accountToMoveTo('claude', spread(15, 0, 0), usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_2);
    expect(accountToMoveTo('claude', spread(11, 4, 0), usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_2);
    expect(accountToMoveTo('claude', spread(10, 5, 0), usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_3);
    expect(accountToMoveTo('claude', spread(6, 5, 4), usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_3);
    expect(accountToMoveTo('claude', spread(5, 5, 5), usage(100, 10, 20), NOW, 'default')).toBeNull();
  });

  it('still reaches for any account with room when somebody is waiting on this move', () => {
    const beyondShare = { beyondShare: true };
    expect(accountToMoveTo('claude', spread(5, 5, 5), usage(100, 10, 20), NOW, 'default', beyondShare)).toBe(ACCOUNT_2);
    // Within the share comes first all the same.
    expect(accountToMoveTo('claude', spread(10, 5, 0), usage(100, 10, 20), NOW, 'default', beyondShare)).toBe(ACCOUNT_3);
    expect(accountToMoveTo('claude', spread(5, 5, 5), usage(100, 100, 100), NOW, 'default', beyondShare)).toBeNull();
  });

  it('never holds an account back below three sessions, however few are running', () => {
    expect(accountToMoveTo('claude', spread(1, 2, 2), usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_2);
    expect(accountToMoveTo('claude', spread(1, 3, 2), usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_3);
    expect(accountToMoveTo('claude', spread(3, 3, 3), usage(100, 10, 20), NOW, 'default')).toBeNull();
  });

  it('splits among the accounts that are back within five hours, not one out for days', () => {
    // Back in two hours, the spent account keeps its place in the split: 20 over three is seven each.
    expect(accountToMoveTo('claude', spread(6, 7, 7), usage(100, 10, 20), NOW, 'default')).toBeNull();
    // Out for four days it has none: 20 over the two that can run is ten each.
    expect(accountToMoveTo('claude', spread(6, 7, 7), usage(100, 10, 20, IN_FOUR_DAYS), NOW, 'default')).toBe(ACCOUNT_2);
    // A long pause is the same, on the account being left or on a third.
    const paused = [account('default', 6), account(ACCOUNT_2, 7), account(ACCOUNT_3, 7, { pausedUntil: IN_A_DAY })];
    expect(accountToMoveTo('claude', paused, usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_2);
  });

  it('holds nothing back while nothing was counted', () => {
    const uncounted = [account('default'), account(ACCOUNT_2), account(ACCOUNT_3)];
    expect(accountToMoveTo('claude', uncounted, usage(100, 10, 20), NOW, 'default')).toBe(ACCOUNT_2);
    expect(accountToStartOn('claude', uncounted, usage(10, 20, 30), NOW)).toBe('default');
    expect(accountToMoveToAt('claude', uncounted, usage(100, 10, 20), NOW, 'default')).toEqual(NOW);
  });

  it('starts a new session on the account it would have, until that account has its share', () => {
    expect(accountToStartOn('claude', spread(2, 0, 0), usage(10, 20, 30), NOW)).toBe('default');
    // 3 sessions and this one over three accounts is below the floor: three stay on the first, the next spreads.
    expect(accountToStartOn('claude', spread(3, 0, 0), usage(10, 20, 30), NOW)).toBe(ACCOUNT_2);
    // 11 and this one make four each.
    expect(accountToStartOn('claude', spread(4, 4, 3), usage(10, 20, 30), NOW)).toBe(ACCOUNT_3);
    expect(accountToStartOn('claude', spread(3, 4, 4), usage(10, 20, 30), NOW)).toBe('default');
  });

  it('does not start a session on a nearly spent account for the sake of the split', () => {
    // Default is within its share but nearly spent, and the others are full: as ever, it comes after them.
    expect(accountToStartOn('claude', spread(0, 5, 5), usage(85, 10, 20), NOW)).toBe(ACCOUNT_2);
  });

  it('starts on the first-ranked account with room when every one is full, and on no spent one', () => {
    expect(accountToStartOn('claude', spread(4, 4, 4), usage(10, 20, 30), NOW)).toBe('default');
    expect(accountToStartOn('claude', spread(1, 6, 6), usage(100, 20, 30), NOW)).toBe(ACCOUNT_2);
  });

  it('says when another account can take a session, by the same split', () => {
    expect(accountToMoveToAt('claude', spread(10, 5, 0), usage(100, 10, 20), NOW, 'default')).toEqual(NOW);
    // Every other account is full: no moment to name, and the session's own reset says when.
    expect(accountToMoveToAt('claude', spread(5, 5, 5), usage(100, 10, 20), NOW, 'default')).toBeNull();
    // A spent account within its share frees up at its reset; one over it does not count.
    expect(accountToMoveToAt('claude', spread(11, 5, 2), usage(100, 100, 100), NOW, 'default')).toEqual(new Date(IN_TWO_HOURS));
    expect(accountToMoveToAt('claude', spread(5, 5, 5), usage(100, 100, 100), NOW, 'default')).toBeNull();
  });
});

describe('a runner with more than one Antigravity Google account', () => {
  const WORK = '5c2e91a0';
  const SPARE = 'a81d07e3';
  const WEEK_END = '2026-08-06T17:31:03Z';
  const bucket = (id: string, window: string, remainingFraction: number, resetTime?: string) =>
    ({ id, window, remainingFraction, ...(resetTime ? { resetTime } : {}) });
  const accounts: RunnerEngineAccount[] = [
    { id: 'default', home: '/root/.orbit/antigravity/google', auth: 'yes' },
    { id: WORK, home: `/root/.orbit/antigravity-accounts/${WORK}`, auth: 'yes' },
    { id: SPARE, home: `/root/.orbit/antigravity-accounts/${SPARE}`, auth: 'no' },
  ];
  // As the runner reports it: on the engine's health, Default's buckets and every other account's.
  const engines = (defaultFive: number) => [{
    engine: 'antigravity' as const, installed: true, auth: 'yes' as const, accounts,
    planUsage: {
      provider: 'antigravity' as never,
      buckets: [bucket('gemini-weekly', 'weekly', 0.9, LATER), bucket('gemini-5h', '5h', defaultFive, EARLIER)],
      accounts: { [WORK]: { buckets: [bucket('gemini-weekly', 'weekly', 0.5, WEEK_END), bucket('gemini-5h', '5h', 1, EARLIER)] } },
    },
  }];

  it("folds the engine's quota into the runner's under antigravity, beside what was there", () => {
    const usage = withEnginePlanUsage(codexExhausted, engines(1));
    expect(usage?.antigravity?.buckets).toHaveLength(2);
    expect(usage?.primary).toEqual(codexExhausted.primary);
    expect(withEnginePlanUsage(codexExhausted, [])).toBe(codexExhausted);
    // Alone, it names its provider, and so never reads as anybody else's snapshot.
    expect(withEnginePlanUsage(null, engines(1))?.provider).toBe('antigravity');
  });

  it("weighs a bucket's remaining fraction as the share it has spent", () => {
    const usage = withEnginePlanUsage(null, engines(0));
    expect(planUsageBlockedUntil(usage, 'antigravity', NOW, 'default')).toEqual(new Date(EARLIER));
    expect(planUsageBlockedUntil(usage, 'antigravity', NOW, WORK)).toBeNull();
    expect(planUsageReported(usage, 'antigravity', SPARE)).toBe(false);
  });

  it('starts a session on the account whose week ends first, and passes over a spent or signed-out one', () => {
    expect(accountToStartOn('antigravity', accounts, withEnginePlanUsage(null, engines(1)), NOW)).toBe(WORK);
    expect(accountToStartOn('antigravity', accounts, withEnginePlanUsage(null, engines(0)), NOW)).toBe(WORK);
    expect(accountToMoveTo('antigravity', accounts, withEnginePlanUsage(null, engines(0)), NOW, WORK)).toBeNull();
  });

  it("names the account a session's ORBIT_ANTIGRAVITY_GOOGLE_DIR selects, Default when it names none", () => {
    expect(ACCOUNT_DIR_VAR.antigravity).toBe('ORBIT_ANTIGRAVITY_GOOGLE_DIR');
    expect(accountOfEnv('antigravity', {}, accounts)).toBe('default');
    expect(accountOfEnv('antigravity', { HOME: '/home/someone' }, accounts)).toBe('default');
    expect(accountOfEnv('antigravity', { ORBIT_ANTIGRAVITY_GOOGLE_DIR: `/root/.orbit/antigravity-accounts/${WORK}/` }, accounts)).toBe(WORK);
    expect(accountOfEnv('antigravity', { ORBIT_ANTIGRAVITY_GOOGLE_DIR: '/elsewhere' }, accounts)).toBeNull();
    // A Gemini key of the session's own spends no account's subscription.
    expect(accountOfEnv('antigravity', { GEMINI_API_KEY: 'key' }, accounts)).toBeNull();
  });
});

describe('antigravityModelBuckets — the buckets a run on one model spends', () => {
  // agy 1.4.12's /usage on a Pro plan (2026-11-01), as the runner flattens it: Gemini 4 Argon's own
  // week spent while the Gemini group the Flash models share has plenty left.
  const buckets = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.97, resetTime: '2026-11-08T12:28:16Z' },
    { id: 'gemini-5h', window: '5h', remainingFraction: 0.93, resetTime: '2026-11-01T17:28:16Z' },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 1, resetTime: '2026-11-08T12:40:00Z' },
    { id: '3p-5h', window: '5h', remainingFraction: 1, resetTime: '2026-11-01T17:40:00Z' },
    { id: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: 0, resetTime: '2026-11-07T17:41:35Z' },
  ];
  const ids = (model: string | null | undefined) => antigravityModelBuckets(buckets, model).map((bucket) => bucket.id);

  it("gives a Gemini Flash or Pro model the Gemini group's, never Argon's", () => {
    expect(ids('gemini-3.8-flash')).toEqual(['gemini-weekly', 'gemini-5h']);
    expect(ids('gemini-3.8-flash-high')).toEqual(['gemini-weekly', 'gemini-5h']);
    expect(ids('gemini-3.1-pro')).toEqual(['gemini-weekly', 'gemini-5h']);
  });

  it('gives Gemini 4 Argon the group that names it, and the Gemini one where it has none of its own', () => {
    expect(ids('gemini-4-argon')).toEqual(['gemini-argon-wtu-weekly']);
    expect(ids('gemini-4-argon-medium')).toEqual(['gemini-argon-wtu-weekly']);
    // An Ultra plan's Argon draws on the Gemini group, and agy reports no group of its own.
    expect(antigravityModelBuckets(buckets.slice(0, 4), 'gemini-4-argon').map((bucket) => bucket.id)).toEqual([
      'gemini-weekly',
      'gemini-5h',
    ]);
  });

  it("gives Claude and GPT-OSS the third-party group's", () => {
    expect(ids('claude-opus-5-5')).toEqual(['3p-weekly', '3p-5h']);
    expect(ids('gpt-oss-120b')).toEqual(['3p-weekly', '3p-5h']);
  });

  it("keeps every bucket for agy's own default model, and for a model no group is", () => {
    expect(ids('')).toHaveLength(5);
    expect(ids(null)).toHaveLength(5);
    expect(antigravityModelBuckets(buckets.slice(0, 2), 'claude-opus-5-5')).toHaveLength(2);
  });

  it('antigravitySpentBuckets never falls back to another family, and accountCapWindows never caps the whole Antigravity account', () => {
    expect(antigravitySpentBuckets(buckets.slice(0, 2), 'claude-opus-5-5')).toEqual([]);
    expect(antigravitySpentBuckets(buckets.slice(2, 4), 'gemini-4-carbon')).toEqual([]);
    expect(accountCapWindows({ provider: 'antigravity', buckets })).toEqual([]);
  });

  it('antigravityModelQuota and model-scoped planUsageBlockedUntil isolate Gemini from a spent 3p-weekly bucket', () => {
    const at = new Date('2026-12-07T07:00:00Z');
    const weekReset = '2026-12-13T12:00:00Z';
    const fiveReset = '2026-12-07T11:00:00Z';
    const incident = [
      { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.9366, resetTime: weekReset },
      { id: 'gemini-5h', window: '5h', remainingFraction: 0.9079, resetTime: fiveReset },
      { id: '3p-weekly', window: 'weekly', remainingFraction: 0, resetTime: weekReset },
      { id: '3p-5h', window: '5h', remainingFraction: 1, resetTime: fiveReset },
    ];
    const carbon = antigravityModelQuota(incident, 'gemini-4-carbon', at);
    expect(carbon).toEqual({
      quota: { utilization: 9.21, window: '5-hour', group: 'gemini', groupName: 'Gemini' },
      nearLimit: false,
      expiresAt: Date.parse(weekReset),
      expiryWindowMins: 7 * 24 * 60,
      matched: true,
    });
    const thirdParty = antigravityModelQuota(incident, 'claude-sonnet-5-5-high', at);
    expect(thirdParty).toEqual({
      quota: { utilization: 100, window: 'weekly', group: '3p', groupName: 'third-party' },
      nearLimit: true,
      expiresAt: Date.parse(weekReset),
      expiryWindowMins: 7 * 24 * 60,
      matched: true,
    });
    const usage: PlanUsage = { antigravity: { provider: 'antigravity', buckets: incident } };
    expect(planUsageBlockedUntil(usage, 'antigravity', at, 'default', 'gemini-4-carbon')).toBeNull();
    expect(planUsageBlockedUntil(usage, 'antigravity', at, 'default', 'claude-sonnet-5-5-high')).toEqual(new Date(weekReset));
    // No Gemini buckets reported at all: 3p-weekly does not block gemini-4-carbon, and matched is false.
    const only3p = incident.slice(2);
    expect(antigravityModelQuota(only3p, 'gemini-4-carbon', at)).toEqual({
      quota: null, nearLimit: false, expiresAt: null, expiryWindowMins: null, matched: false,
    });
    expect(planUsageBlockedUntil({ antigravity: { provider: 'antigravity', buckets: only3p } }, 'antigravity', at, 'default', 'gemini-4-carbon')).toBeNull();
  });
});

describe('a runner with more than one Kimi Code account', () => {
  const WORK = 'c41e0b7a';
  const SPARE = '9d20f6e1';
  const accounts: RunnerEngineAccount[] = [
    { id: 'default', home: '/root/.kimi-code', auth: 'yes', kimiRegion: 'mainland-cn' },
    { id: WORK, home: `/root/.orbit/kimi-accounts/${WORK}`, auth: 'yes', kimiRegion: 'global' },
    { id: SPARE, home: `/root/.orbit/kimi-accounts/${SPARE}`, auth: 'no' },
  ];
  const FIVE_HOURS_END = '2026-08-03T16:00:00Z';
  const WEEK_END = '2026-08-07T00:00:00Z';
  const MONTH_END = '2026-09-01T00:00:00Z';
  const EARLY_MONTH_END = '2026-08-15T00:00:00Z';
  /** Kimi's four `usages` limits as the runner reports them (PlanUsageSnapshot): limit_5h, limit_7d,
   *  limit_month_total and limit_month_code, each used_ratio × 100 with its reset_time. */
  const windows = (fiveHour: number, sevenDay: number, month: number, monthCode: number, monthEnd = MONTH_END) => ({
    fiveHour: { utilization: fiveHour, resetsAt: FIVE_HOURS_END },
    sevenDay: { utilization: sevenDay, resetsAt: WEEK_END },
    month: { utilization: month, resetsAt: monthEnd },
    monthCode: { utilization: monthCode, resetsAt: monthEnd },
  });
  /** Default's windows as the Kimi snapshot's own, Work's under its id — beside a spent Codex window
   *  that is never Kimi's to count. */
  const usage = (own: ReturnType<typeof windows>, work?: ReturnType<typeof windows>): PlanUsage => ({
    codex: { primary: { utilization: 100, resetsAt: LATER } },
    kimi: { provider: 'kimi', ...own, ...(work ? { accounts: { [WORK]: { provider: 'kimi', ...work } } } : {}) },
  });

  it('holds an account back on any of its four windows spent, until that one resets', () => {
    expect(planUsageBlockedUntil(usage(windows(100, 10, 10, 10)), 'kimi', NOW, 'default')).toEqual(new Date(FIVE_HOURS_END));
    expect(planUsageBlockedUntil(usage(windows(10, 100, 10, 10)), 'kimi', NOW, 'default')).toEqual(new Date(WEEK_END));
    expect(planUsageBlockedUntil(usage(windows(10, 10, 100, 10)), 'kimi', NOW, 'default')).toEqual(new Date(MONTH_END));
    expect(planUsageBlockedUntil(usage(windows(10, 10, 10, 100, EARLY_MONTH_END)), 'kimi', NOW, 'default')).toEqual(new Date(EARLY_MONTH_END));
    // Every window has room: the Codex window beside it is not Kimi's.
    expect(planUsageBlockedUntil(usage(windows(99, 99, 99, 99)), 'kimi', NOW, 'default')).toBeNull();
  });

  it("goes to waste at its month's end, and is nearly spent at 80% of its 5 hours or 90% of a month", () => {
    expect(quotaExpiresAt({ provider: 'kimi', ...windows(40, 40, 40, 40) }, NOW)).toBe(Date.parse(MONTH_END));
    expect(quotaNearLimit({ provider: 'kimi', ...windows(80, 0, 0, 0) }, NOW)).toBe(true);
    expect(quotaNearLimit({ provider: 'kimi', ...windows(79, 89, 89, 89) }, NOW)).toBe(false);
    expect(quotaNearLimit({ provider: 'kimi', ...windows(0, 0, 90, 0) }, NOW)).toBe(true);
    expect(quotaNearLimit({ provider: 'kimi', ...windows(0, 0, 0, 90) }, NOW)).toBe(true);
  });

  it("judges the account a run spends: Default's windows for Default, every other account's under accounts", () => {
    const defaultSpent = usage(windows(100, 10, 10, 10), windows(10, 10, 10, 10));
    expect(planUsageBlockedUntil(defaultSpent, 'kimi', NOW, 'default')).toEqual(new Date(FIVE_HOURS_END));
    expect(planUsageBlockedUntil(defaultSpent, 'kimi', NOW)).toEqual(new Date(FIVE_HOURS_END));
    expect(planUsageBlockedUntil(defaultSpent, 'kimi', NOW, WORK)).toBeNull();

    const workSpent = usage(windows(10, 10, 10, 10), windows(10, 10, 10, 100));
    expect(planUsageBlockedUntil(workSpent, 'kimi', NOW, WORK)).toEqual(new Date(MONTH_END));
    expect(planUsageBlockedUntil(workSpent, 'kimi', NOW, 'default')).toBeNull();
    expect(codexAccountSnapshot(workSpent.kimi!, WORK)?.monthCode?.utilization).toBe(100);
    expect(codexAccountSnapshot(workSpent.kimi!, 'default')?.accounts).toBeUndefined();
    // An account nothing was read for, and a run on a model of its own, are nothing this runner reports.
    expect(planUsageReported(workSpent, 'kimi', WORK)).toBe(true);
    expect(planUsageReported(workSpent, 'kimi', SPARE)).toBe(false);
    expect(planUsageReported(workSpent, 'kimi', null)).toBe(false);
  });

  it('starts a session on the account whose month ends first, passing over a spent, nearly spent or signed-out one', () => {
    expect(accountToStartOn('kimi', accounts, usage(windows(5, 5, 5, 5), windows(40, 40, 40, 40, EARLY_MONTH_END)), NOW)).toBe(WORK);
    expect(accountToStartOn('kimi', accounts, usage(windows(5, 5, 5, 5, EARLY_MONTH_END), windows(40, 40, 40, 40)), NOW)).toBe('default');
    // Work's month ends first, but its coding month is spent.
    expect(accountToStartOn('kimi', accounts, usage(windows(5, 5, 5, 5), windows(0, 0, 0, 100, EARLY_MONTH_END)), NOW)).toBe('default');
    // ...or its 5-hour window has passed 80%: the sessions already on it spend what is left.
    expect(accountToStartOn('kimi', accounts, usage(windows(5, 5, 5, 5), windows(80, 0, 0, 0, EARLY_MONTH_END)), NOW)).toBe('default');
    // Both spent: the one that frees up first, never the signed-out one nothing was read for.
    expect(accountToStartOn('kimi', accounts, usage(windows(100, 5, 5, 5), windows(5, 5, 100, 5, EARLY_MONTH_END)), NOW)).toBe('default');
  });

  it('moves a session off a spent account onto one with room, and nowhere when every other is spent', () => {
    expect(accountToMoveTo('kimi', accounts, usage(windows(100, 5, 5, 5), windows(5, 5, 5, 5)), NOW, 'default')).toBe(WORK);
    expect(accountToMoveTo('kimi', accounts, usage(windows(100, 5, 5, 5), windows(5, 5, 5, 100)), NOW, 'default')).toBeNull();
  });

  it("names the account a session's KIMI_CODE_HOME selects, and none for a model of the session's own", () => {
    expect(ACCOUNT_DIR_VAR.kimi).toBe('KIMI_CODE_HOME');
    expect(accountOfEnv('kimi', {}, accounts)).toBe('default');
    expect(accountOfEnv('kimi', { HOME: '/root' }, accounts)).toBe('default');
    expect(accountOfEnv('kimi', { KIMI_CODE_HOME: '/root/.kimi-code' }, accounts)).toBe('default');
    expect(accountOfEnv('kimi', { KIMI_CODE_HOME: `/root/.orbit/kimi-accounts/${WORK}/` }, accounts)).toBe(WORK);
    expect(accountOfEnv('kimi', { HOME: '/home/ada' }, accounts)).toBeNull();
    expect(accountOfEnv('kimi', { KIMI_CODE_HOME: '/srv/kimi' }, accounts)).toBeNull();
    // Kimi runs on a model of the session's own only when the session names both the model and its key
    // (runner kimiUsesEnvModel): then it spends no account. Either alone still runs on the account.
    expect(accountOfEnv('kimi', { KIMI_MODEL_NAME: 'kimi-for-coding', KIMI_MODEL_API_KEY: 'sk-test' }, accounts)).toBeNull();
    expect(accountOfEnv('kimi', { KIMI_MODEL_API_KEY: 'sk-test' }, accounts)).toBe('default');
    expect(accountOfEnv('kimi', { KIMI_MODEL_NAME: 'kimi-for-coding' }, accounts)).toBe('default');
    expect(
      accountOfEnv('kimi', { KIMI_MODEL_NAME: 'kimi-for-coding', KIMI_MODEL_API_KEY: ' ', KIMI_CODE_HOME: `/root/.orbit/kimi-accounts/${WORK}` }, accounts),
    ).toBe(WORK);
    // KIMI_API_KEY is read from Kimi's config file alone: in the environment it changes nothing.
    expect(accountOfEnv('kimi', { KIMI_API_KEY: 'sk-test' }, accounts)).toBe('default');
  });
});

/**
 * `kimi-plan-usage.fixture.json` is Kimi Code quota from end to end: src/runner-go turns each case's
 * raw `/usages` readings into its `planUsage` heartbeat (kimi_usage_test.go), and from that heartbeat
 * the control plane has to start sessions on, and hold runs back from, the accounts the case says.
 */
describe('kimi-plan-usage.fixture.json', () => {
  const fixture = JSON.parse(readFileSync(path.join(__dirname, 'kimi-plan-usage.fixture.json'), 'utf8')) as {
    now: string;
    accounts: RunnerEngineAccount[];
    cases: Array<{ name: string; planUsage: PlanUsage; startOn: string; blockedUntil: Record<string, string | null> }>;
  };
  const now = new Date(fixture.now);

  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(accountToStartOn('kimi', fixture.accounts, c.planUsage, now)).toBe(c.startOn);
      for (const [account, until] of Object.entries(c.blockedUntil)) {
        expect(planUsageBlockedUntil(c.planUsage, 'kimi', now, account)?.getTime() ?? null).toBe(
          until === null ? null : Date.parse(until),
        );
      }
    });
  }
});

describe('longBuckets / modelLongBuckets: the weekly or monthly quota a model spends, for a task run\'s pace', () => {
  const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
  const fetchedAt = NOW.toISOString();

  it('reads a 60%-used 5-hour window and a 4%-used week as the week alone, not the fullest window\'s mix', () => {
    const buckets = longBuckets('claude', {
      fiveHour: { utilization: 60, resetsAt: at(2) }, sevenDay: { utilization: 4, resetsAt: at(100) }, fetchedAt,
    });
    expect(buckets).toEqual([
      { id: 'sevenDay', name: '', scope: 'all', utilization: 4, resetsAt: at(100), windowMins: 10080, observedAt: fetchedAt },
    ]);
  });

  it('gives a Claude family its own week beside the account\'s', () => {
    const buckets = longBuckets('claude', {
      sevenDay: { utilization: 10, resetsAt: at(100) }, sevenDayOpus: { utilization: 70, resetsAt: at(100) },
      modelLimits: [{ model: 'Fable', utilization: 30, resetsAt: at(50), active: true }],
    });
    expect(modelLongBuckets('claude', buckets, 'claude-opus-5-5').map((b) => b.id)).toEqual(['sevenDay', 'sevenDayOpus']);
    expect(modelLongBuckets('claude', buckets, 'claude-fable-5-2').map((b) => b.id)).toEqual(['sevenDay', 'fable']);
    expect(modelLongBuckets('claude', buckets, 'claude-sonnet-5-5').map((b) => b.id)).toEqual(['sevenDay']);
  });

  it('resolves Antigravity\'s Gemini week for a Gemini model, the third-party week for any other, a model\'s own group first', () => {
    const buckets = longBuckets('antigravity', {
      buckets: [
        { id: 'gemini-5h', window: '5h', remainingFraction: 0.1, resetTime: at(1) },
        { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.96, resetTime: at(100) },
        { id: '3p-weekly', window: 'weekly', remainingFraction: 0.5, resetTime: at(100) },
        { id: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: 0.2, resetTime: at(100) },
      ],
      fetchedAt,
    });
    expect(buckets.map((b) => [b.id, b.scope, b.name])).toEqual([
      ['gemini-weekly', 'gemini', 'Gemini'], ['3p-weekly', '3p', 'third-party'], ['gemini-argon-wtu-weekly', 'gemini-argon-wtu', 'gemini-argon-wtu'],
    ]);
    expect(modelLongBuckets('antigravity', buckets, 'gemini-4-hydrogen').map((b) => b.id)).toEqual(['gemini-weekly']);
    expect(modelLongBuckets('antigravity', buckets, 'claude-sonnet-5-5-high').map((b) => b.id)).toEqual(['3p-weekly']);
    expect(modelLongBuckets('antigravity', buckets, 'gemini-4-argon').map((b) => b.id)).toEqual(['gemini-argon-wtu-weekly']);
    // No weekly Gemini bucket reported: another group's week is not one a Gemini model spends.
    expect(modelLongBuckets('antigravity', buckets.filter((b) => b.scope !== 'gemini'), 'gemini-4-hydrogen')).toEqual([]);
  });

  it('reads Codex\'s window only when it says it is a week or longer, and Kimi Code\'s week and months', () => {
    expect(longBuckets('codex', {
      primary: { utilization: 50, resetsAt: at(3), windowDurationMins: 300 },
      secondary: { utilization: 20, resetsAt: at(100), windowDurationMins: 10080 },
    }).map((b) => b.id)).toEqual(['secondary']);
    expect(longBuckets('codex', { primary: { utilization: 20, resetsAt: at(100) } })).toEqual([]);
    expect(longBuckets('kimi', {
      fiveHour: { utilization: 1, resetsAt: at(2) }, sevenDay: { utilization: 2, resetsAt: at(50) },
      month: { utilization: 3, resetsAt: at(500) }, monthCode: { utilization: 4, resetsAt: at(500) },
    }).map((b) => [b.id, b.windowMins])).toEqual([['sevenDay', 10080], ['month', 43200], ['monthCode', 43200]]);
    expect(longBuckets('opencode', { sevenDay: { utilization: 2, resetsAt: at(50) } })).toEqual([]);
  });
});
