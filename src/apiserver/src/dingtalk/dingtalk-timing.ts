/**
 * The DingTalk module's clocks (docs/design/dingtalk-bot.md §3.2, §6). A spec speeds them up at once with
 * ORBIT_TEST_DINGTALK_TIME_SCALE (a divisor, e.g. 50; NOT_SCALED keeps its length), which nothing reads under
 * NODE_ENV=production — what the apiserver image sets — so a deployment always runs at these values.
 */
export const DINGTALK_TEST_TIME_SCALE_ENV = 'ORBIT_TEST_DINGTALK_TIME_SCALE';

const BASE = {
  /** How often a process looks at whether it is the leader, so it drops every connection soon after it no longer is. */
  leaderCheckMs: 1_000,
  /** How often the leader compares the connections it holds with the apps that should be connected. */
  reconcileMs: 5_000,
  /** Connections made at once (a takeover, a network that dropped them all) are started this far apart … */
  spreadStepMs: 100,
  /** … but all within this, well inside the minute after which DingTalk is expected to redeliver. */
  spreadCapMs: 30_000,
  /** The first wait after a failed connection; it doubles with each failure in a row. */
  backoffBaseMs: 5_000,
  /** The longest wait between attempts. */
  backoffCapMs: 15 * 60_000,
  /** A connection that lived this long was a good one: the next failure starts the backoff over. */
  stableMs: 60_000,
  /** How long the WebSocket handshake may take. */
  handshakeMs: 15_000,
  /** How often Orbit pings a connection; one that said nothing since the last ping is dropped. */
  pingMs: 20_000,
  /** How often the leader renews the heartbeat of its dingtalk_link rows. */
  heartbeatMs: 30_000,
  /** A dingtalk_link row whose heartbeat is older than this is not counted as connected. */
  staleMs: 90_000,
  /** How long nothing calls DingTalk after it answered that it refuses this server's address (§6: 5 minutes). */
  banMs: 5 * 60_000,
  /** How often the inbox worker looks for work it was not woken for. */
  inboxPollMs: 2_000,
  /** How long a claimed inbox row is held by its worker. Not scaled. */
  inboxLeaseMs: 60_000,
  /** How often the leader deletes inbox rows and call counters older than their retention. */
  purgeMs: 60 * 60_000,
  /** How long a processed or given-up inbox row is kept. Not scaled. */
  inboxRetentionMs: 7 * 24 * 60 * 60_000,
};

export type DingTalkTiming = typeof BASE;

/** What a spec's time scale leaves alone: a lease cut to about a second runs out under a worker a busy host has stalled. */
const NOT_SCALED: readonly (keyof DingTalkTiming)[] = ['inboxLeaseMs', 'inboxRetentionMs'];

export function dingtalkTiming(): DingTalkTiming {
  const raw = process.env.NODE_ENV === 'production' ? undefined : process.env[DINGTALK_TEST_TIME_SCALE_ENV];
  const scale = raw ? Number(raw) : 1;
  const out = { ...BASE };
  if (!Number.isFinite(scale) || scale <= 1) return out;
  for (const key of Object.keys(out) as (keyof DingTalkTiming)[]) {
    if (!NOT_SCALED.includes(key)) out[key] = Math.max(10, Math.round(BASE[key] / scale));
  }
  return out;
}

/** The wait before the next attempt after `failures` (≥ 1) in a row: it doubles up to the cap, plus up to a fifth at random. */
export function backoffMs(failures: number, timing: DingTalkTiming, random: () => number = Math.random): number {
  const wait = Math.min(timing.backoffBaseMs * 2 ** Math.min(Math.max(failures, 1) - 1, 20), timing.backoffCapMs);
  return Math.round(wait * (1 + random() * 0.2));
}

/** How long the `index`th of `count` connections started together waits: one step apart, all within the cap. */
export function spreadMs(index: number, count: number, timing: DingTalkTiming, random: () => number = Math.random): number {
  return Math.round((index + random()) * Math.min(timing.spreadStepMs, timing.spreadCapMs / Math.max(count, 1)));
}
