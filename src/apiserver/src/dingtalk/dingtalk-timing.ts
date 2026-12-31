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
  /**
   * When many connections are to be made at once (a takeover, a network that dropped them all), they are started this far
   * apart: 50 a second, half of what the deployment may call (dingtalk-limiter.ts), so 1,000 take 20 s. Until its
   * connection is open, what people send an app is lost: DingTalk repeats only what a connection received. Not scaled.
   */
  turnMs: 20,
  /** The first wait after a failed connection; it doubles with each failure in a row. */
  backoffBaseMs: 5_000,
  /** The longest wait after a refusal that will not fix itself, such as wrong credentials. */
  backoffCapMs: 15 * 60_000,
  /** The longest wait after any other failure (no answer, a dropped handshake): it may be over at any moment. */
  transientCapMs: 30_000,
  /** A connection that lived this long was a good one: the next failure starts the backoff over. */
  stableMs: 60_000,
  /** How long the WebSocket handshake may take. */
  handshakeMs: 15_000,
  /** How long a connection DingTalk is about to end may take to finish what it has in hand; DingTalk ends it after as long. */
  drainMs: 10_000,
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
  /** How often the outbox worker looks for replies to send. */
  outboxPollMs: 2_000,
  /** How long a reply being sent is held by its worker, longer than a send can take. After it, whether it went is unknown. Not scaled. */
  outboxLeaseMs: 5 * 60_000,
  /** The longest wait before a refused reply is tried again; the first is `backoffBaseMs`. */
  outboxRetryCapMs: 10 * 60_000,
  /** While the organization is over its quota, how long an app sends nothing between two tries (§6). */
  quotaProbeMs: 60 * 60_000,
  /** The wait before a progress card is first drawn again; it doubles each time (dingtalk-progress.ts). */
  progressBaseMs: 1_000,
  /** The longest of those waits. */
  progressCapMs: 15_000,
  /** How long a turn may write nothing before its progress is no longer followed. */
  progressIdleMs: 10 * 60_000,
  /** The longest a turn's progress is followed. */
  progressMaxMs: 60 * 60_000,
  /** How often the leader deletes inbox rows and call counters older than their retention. */
  purgeMs: 60 * 60_000,
  /** How long a processed or given-up inbox row, and a settled outbox row, is kept. Not scaled. */
  inboxRetentionMs: 7 * 24 * 60 * 60_000,
};

export type DingTalkTiming = typeof BASE;

/**
 * What a spec's time scale leaves alone: a lease cut to about a second runs out under a worker a busy host has stalled, and
 * so does what a draining connection has in hand; the turns keep to a limit per second that is not scaled.
 */
const NOT_SCALED: readonly (keyof DingTalkTiming)[] = ['turnMs', 'drainMs', 'inboxLeaseMs', 'outboxLeaseMs', 'inboxRetentionMs'];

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

/** The wait before the next attempt after `failures` (≥ 1) in a row: it doubles, plus up to a fifth at random, up to `capMs`. */
export function backoffMs(failures: number, capMs: number, timing: DingTalkTiming, random: () => number = Math.random): number {
  const wait = timing.backoffBaseMs * 2 ** Math.min(Math.max(failures, 1) - 1, 20);
  return Math.round(Math.min(wait * (1 + random() * 0.2), capMs));
}
