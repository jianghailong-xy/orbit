import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { classifyTransactionFault } from '../common/transaction-retry';
import { APISERVER_RUNNER_IMAGE } from '../managed-runners/apiserver-runner-image';
import { PrismaService } from '../prisma/prisma.service';
import { APISERVER_PROCESS_LOCK_PREFIX, ControlPlaneLeader } from '../realtime/control-plane-leader';

/**
 * Whether a runner is there, and when it was last heard from — the one place this control plane
 * answers either (docs/runner-link-design.md §5.7, §6.5).
 *
 * A runner's beats are kept in two places. `runner_presence` (migration 0444, UNLOGGED) holds the
 * latest one: every heartbeat upserts the runner's row there. `runner.last_heartbeat_at` is the
 * runner's own low-frequency record, written by a heartbeat at most every RUNNER_DURABLE_BEAT_EVERY_MS.
 * A reading takes the later of the two, so it never goes back in time: a presence row PostgreSQL
 * emptied in a crash or a failover leaves the runner's own record to answer. Registering writes
 * neither: a runner that has never beaten was never heard from, and reads offline.
 *
 * Presence is more than the beats (docs/runner-link-design.md §15.16): a runner whose link keeps dropping
 * and reconnecting sends a Hello on every new connection, and the welcome route keeps when it was last
 * heard so (`last_heard_at`, migration 1750; recordRunnerLinkOpened), though its heartbeats are lost to a
 * weak network. Only the Welcome counts: events and RPCs on a stable connection do not, so a process
 * whose work loop is stuck while its engine still emits events goes offline 90 s after its last beat, as
 * it always has. And a Welcome counts for no more than RUNNER_HEARD_CAP_MS past the last beat: a process
 * whose beats never land still goes offline. So two readings: when the runner is present
 * (runnerPresentAt, runnerPresenceSql: beat or Welcome), which every reader of "is it there" asks, and
 * when it last beat (runnerLastBeatAt, runnerLastBeatSql: beats only), which only a reader of what a
 * heartbeat carries asks — a managed runner's telemetry, a delivery that rides the heartbeat's answer.
 *
 * Every reader of liveness goes through here: a Prisma read selects RUNNER_BEATS beside the runner's
 * other fields and asks runnerIsOnline / runnerPresentAt; raw SQL splices runnerPresenceSql or
 * runnerOfflineSql; a payload that shows a runner to a client carries runnerPresentAt as its
 * `lastHeartbeatAt`, which is what every client has always read it from (and reads offline by).
 */

/**
 * How often a runner heartbeats: runner-go's `heartbeatInterval`, and the link gateway's
 * Welcome.heartbeat_interval_ms.
 */
export const RUNNER_HEARTBEAT_EVERY_MS = 30_000;

/**
 * Runners heartbeat every 30 s; three missed beats and a runner reads as offline. This is the display
 * and dispatch rule ("is the machine reachable now"). The reaper, whose verdict destroys work in
 * flight, waits RUNNER_REAP_AFTER_MS (five minutes) instead — reaper.service.ts.
 */
export const RUNNER_OFFLINE_AFTER_MS = 90_000;

/**
 * A beat missed: no beat for a heartbeat period and a half. Not a verdict on any one runner (that is
 * RUNNER_OFFLINE_AFTER_MS); what RunnerPresenceService.cellLosses counts a runner silent by.
 */
export const RUNNER_SILENT_AFTER_MS = 1.5 * RUNNER_HEARTBEAT_EVERY_MS;

/**
 * How often a heartbeat also rewrites the runner row's own record of it (`last_heartbeat_at`). Every
 * beat lands in runner_presence; this record is only what a lost presence row falls back to.
 */
export const RUNNER_DURABLE_BEAT_EVERY_MS = 5 * 60_000;

/**
 * How far past its last beat a Welcome keeps a runner present (runnerPresentAt): above the runner's own rule that ends
 * a connection after three minutes of unanswered beats (runner-go link_heartbeat.go), so a runner that keeps
 * reconnecting with no beat ever landing goes offline at most RUNNER_HEARD_CAP_MS + RUNNER_OFFLINE_AFTER_MS after its
 * last beat. Anything a heartbeat's answer hands out is never withheld from a runner shown present for longer than that.
 */
export const RUNNER_HEARD_CAP_MS = 5 * 60_000;

/** What carried a beat (`runner_presence.link_state`, whose CHECK names the same two). */
export type RunnerLinkState = 'HTTP' | 'LINK';

/** What a runner's presence row is read with wherever its liveness is: its last beat, and when it was last heard. */
export const RUNNER_PRESENCE = { lastBeatAt: true, lastHeardAt: true } as const satisfies Prisma.RunnerPresenceSelect;

/** Selected beside a runner's other fields wherever its liveness is read: both records of its beats, and its heard. */
export const RUNNER_BEATS = {
  lastHeartbeatAt: true,
  presence: { select: RUNNER_PRESENCE },
} as const satisfies Prisma.RunnerSelect;

type Instant = Date | string | null | undefined;

/**
 * A runner as its liveness is read: a row read with RUNNER_BEATS — its own record and its presence
 * row — or a payload whose `lastHeartbeatAt` already carries a reading (the session list's rows,
 * which runnerPresenceSql filled). Either way the later one is the one that counts.
 */
export interface RunnerBeats {
  lastHeartbeatAt?: Instant;
  presence?: { lastBeatAt: Instant; lastHeardAt?: Instant } | null;
}

function epochMs(at: Instant): number {
  if (at instanceof Date) return at.getTime();
  return at ? Date.parse(at) : NaN;
}

function latest(...instants: number[]): Date | null {
  const known = instants.filter(Number.isFinite);
  return known.length === 0 ? null : new Date(Math.max(...known));
}

/**
 * When the runner last beat: the later of its presence row's beat and its own record. Beats only — what a reader of
 * something a heartbeat carries asks (a managed runner's telemetry); whether the runner is there is runnerPresentAt's.
 * Null when it never beat.
 */
export function runnerLastBeatAt(runner: RunnerBeats | null | undefined): Date | null {
  return latest(epochMs(runner?.presence?.lastBeatAt), epochMs(runner?.lastHeartbeatAt));
}

/**
 * When the runner was last present: its last beat, or its last link Welcome (`last_heard_at`) if later —
 * but never more than RUNNER_HEARD_CAP_MS past the presence row's beat — or its own record of a beat, the latest of
 * the three. Null when it was never heard from.
 */
export function runnerPresentAt(runner: RunnerBeats | null | undefined): Date | null {
  const beat = epochMs(runner?.presence?.lastBeatAt);
  const heard = Number.isFinite(beat) ? Math.min(epochMs(runner?.presence?.lastHeardAt), beat + RUNNER_HEARD_CAP_MS) : NaN;
  return latest(beat, heard, epochMs(runner?.lastHeartbeatAt));
}

/**
 * The rule every reader decides "online" by: not signed off — OFFLINE is what a runner reports about
 * itself on its way out — and present within RUNNER_OFFLINE_AFTER_MS (runnerPresentAt).
 */
export function runnerIsOnline(
  runner: ({ status: string } & RunnerBeats) | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!runner || runner.status === 'OFFLINE') return false;
  const present = runnerPresentAt(runner);
  return present !== null && present.getTime() >= now - RUNNER_OFFLINE_AFTER_MS;
}

/**
 * runnerIsOnline by beats alone (runnerLastBeatAt): for a request only a heartbeat's answer delivers, which a runner
 * heard but not beating would not receive until a beat lands (the Codex rate-limit reset).
 */
export function runnerBeatIsOnline(
  runner: ({ status: string } & RunnerBeats) | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!runner || runner.status === 'OFFLINE') return false;
  const beat = runnerLastBeatAt(runner);
  return beat !== null && beat.getTime() >= now - RUNNER_OFFLINE_AFTER_MS;
}

/**
 * A runner row read with RUNNER_BEATS as a client is shown it: `lastHeartbeatAt` is when it was last
 * present (runnerPresentAt), and the presence row it was read from stays behind.
 */
export function withRunnerPresence<T extends RunnerBeats>(
  runner: T,
): Omit<T, 'presence' | 'lastHeartbeatAt'> & { lastHeartbeatAt: Date | null } {
  const { presence: _presence, lastHeartbeatAt: _recorded, ...rest } = runner;
  return { ...rest, lastHeartbeatAt: runnerPresentAt(runner) };
}

/**
 * The runner aliased `runner` in the enclosing SQL, its last beat: the later of its presence row and
 * its own record, as runnerLastBeatAt reads them. Beats only. NULL when it never beat.
 */
export function runnerLastBeatSql(runner: string): Prisma.Sql {
  const r = Prisma.raw(runner);
  return Prisma.sql`GREATEST((SELECT presence."last_beat_at" FROM "runner_presence" presence WHERE presence."runner_id" = ${r}."id"), ${r}."last_heartbeat_at")`;
}

/**
 * The presence row aliased `presence`, when it was last present: its beat, or its heard capped at RUNNER_HEARD_CAP_MS
 * past that beat if later. The CASE is not decoration: LEAST skips a NULL, so LEAST(NULL, beat + cap) would read a row
 * never heard as present until five minutes past its beat.
 */
export function presenceRowPresentSql(presence: string): Prisma.Sql {
  const p = Prisma.raw(presence);
  // The cap is a literal, not a bind: every statement that splices this keeps the binds it had before heard existed.
  const cap = Prisma.raw(`interval '${RUNNER_HEARD_CAP_MS} milliseconds'`);
  return Prisma.sql`GREATEST(${p}."last_beat_at", CASE WHEN ${p}."last_heard_at" IS NOT NULL THEN LEAST(${p}."last_heard_at", ${p}."last_beat_at" + ${cap}) END)`;
}

/**
 * The runner aliased `runner` in the enclosing SQL, when it was last present, as runnerPresentAt reads it: the latest
 * of its presence row's beat, its heard capped at RUNNER_HEARD_CAP_MS past that beat, and its own record. NULL when it
 * was never heard from.
 */
export function runnerPresenceSql(runner: string): Prisma.Sql {
  const r = Prisma.raw(runner);
  return Prisma.sql`GREATEST((SELECT ${presenceRowPresentSql('presence')} FROM "runner_presence" presence WHERE presence."runner_id" = ${r}."id"), ${r}."last_heartbeat_at")`;
}

/**
 * runnerIsOnline's negation in SQL, on Postgres' clock, for the runner aliased `runner`: signed off,
 * never heard from, or not present for longer than RUNNER_OFFLINE_AFTER_MS (runnerPresenceSql).
 */
export function runnerOfflineSql(runner: string): Prisma.Sql {
  const r = Prisma.raw(runner);
  return Prisma.sql`(${r}."status" = 'OFFLINE' OR COALESCE(${runnerPresenceSql(runner)}, '-infinity'::timestamp) < now() - (${RUNNER_OFFLINE_AFTER_MS} * interval '1 millisecond'))`;
}

/**
 * Whether this beat also rewrites the runner row's own record of it: when that record is missing or
 * at least RUNNER_DURABLE_BEAT_EVERY_MS old.
 */
export function durableBeatDue(recorded: Date | null | undefined, at: Date): boolean {
  return !recorded || at.getTime() - recorded.getTime() >= RUNNER_DURABLE_BEAT_EVERY_MS;
}

/** One heartbeat, as presence records it. */
export interface RunnerBeat {
  runnerId: string;
  /** The beating process's lease owner (the heartbeat's `leaseOwner`); null for a runner too old to send one. */
  processId: string | null;
  /** The link gateway node the beat came through; null over HTTP. */
  gatewayId: string | null;
  linkState: RunnerLinkState;
  /** Absent over HTTP, which sends the facts themselves on every beat. */
  factsHash?: string | null;
  /** Absent over HTTP, which reconciles in full on every beat. */
  reconcileHash?: string | null;
  /** The sessions its background jobs hold slots for (runner-background-holders.ts); absent or empty for none. */
  backgroundJobSessionIds?: string[];
  /** Runner slots occupied by executing SubAgents beyond active session turns; absent or 0 for none. */
  subagentSlots?: number;
  /** SubAgent run IDs waiting in FIFO order for a slot on this runner; absent or empty for none. */
  queuedSubagentRunIds?: string[];
  at: Date;
}

/** Write this beat into the runner's presence row: one upsert on its primary key. */
export async function recordRunnerBeat(prisma: PrismaService, beat: RunnerBeat): Promise<void> {
  const row = {
    processId: beat.processId,
    gatewayId: beat.gatewayId,
    lastBeatAt: beat.at,
    linkState: beat.linkState,
    factsHash: beat.factsHash ?? null,
    reconcileHash: beat.reconcileHash ?? null,
    backgroundJobSessionIds: beat.backgroundJobSessionIds ?? [],
    subagentSlots: beat.subagentSlots ?? 0,
    queuedSubagentRunIds: beat.queuedSubagentRunIds ?? [],
  };
  await prisma.runnerPresence.upsert({
    where: { runnerId: beat.runnerId },
    create: { runnerId: beat.runnerId, ...row },
    update: row,
  });
}

/**
 * Something a heartbeat delivers to these runners changed and has committed: a command queued for one, a cancellation,
 * its settings, its workspaces (migration 0447). One more on each one's `changes`, so its next link heartbeat
 * reconciles in full (runner-api/link-heartbeat.ts). One statement on the primary key. A runner with no presence row
 * has nothing to mark: its next beat finds no row, and a beat that finds none reconciles in full anyway.
 */
export async function markRunnersChanged(
  prisma: Pick<PrismaService, '$executeRaw'>,
  runnerIds: readonly string[],
): Promise<number> {
  const ids = [...new Set(runnerIds)];
  if (ids.length === 0) return 0;
  return prisma.$executeRaw`
    UPDATE "runner_presence" SET "changes" = "changes" + 1 WHERE "runner_id" = ANY(${ids}::uuid[])
  `;
}

/**
 * The link gateway is opening a new connection for this runner (the welcome route, which it calls for each one before
 * Welcome, and so before the connection's first beat): the runner's last beat is the last it was heard with before it
 * connected again — before it lost contact, if it did — and is kept as such (`lost_at`, migration 0450). A process just
 * started is kept alike: its predecessor's connection is gone.
 *
 * Except for a renewal. A runner replaces its connection make-before-break 55 minutes after its token was minted
 * (linkRenewBefore, src/runner-go/link_client.go): it mints a fresh token and opens the new connection while the old one
 * still beats, and the gateway then closes the old one as superseded. Nothing was lost. After a fleet-wide restart every
 * runner's renewals fall in the same minute, every hour, and kept as losses they read as a mass disconnection to the
 * reaper (production, 2026-11-08 05:26Z and 06:21Z), which then held the silence of any runner that really went quiet
 * beside them. So nothing is kept when the connection is opened with a token minted within RUNNER_SILENT_AFTER_MS, by the
 * process the presence row last heard over the link, heard within RUNNER_SILENT_AFTER_MS: a process that has not missed a
 * beat and has just minted a token is renewing. A reconnection after a drop opens with the token in hand, minted when the
 * connection before was (up to 55 minutes ago), and is kept as before; one that comes more than RUNNER_SILENT_AFTER_MS
 * after the last beat is kept by that beat in any case (runner-api/link-heartbeat.ts). Decided on the token's own `iat`
 * and this database's clock, so a runner or gateway of any version renews alike.
 *
 * The Welcome is also the one call presence counts besides the heartbeat (migration 1750, docs/runner-link-design.md
 * §15.16): a runner whose link keeps dropping says Hello on every connection while its beats are lost. So the same
 * statement sets `last_heard_at` to now wherever the row is the calling process's over the link (LINK, and `process_id`
 * the token's lease owner: a new process never refreshes an old one's presence) — a renewal and a welcome sent again
 * included — after reading the instants it keeps from the row as it stood: the last the runner was heard with before
 * this connection is the later of its last beat and its last Welcome, GREATEST(last_beat_at, last_heard_at), and so is
 * the renewal's test that the process is still heard. Event batches and RPCs write nothing here: on a stable connection
 * a stuck work loop whose engine still emits events must go offline on its beats alone.
 *
 * One statement on the primary key, which writes nothing when it would change nothing; nothing for a runner with no
 * presence row: after a failover empties the UNLOGGED table, nothing is heard until the next beat recreates it.
 */
export async function recordRunnerLinkOpened(
  prisma: Pick<PrismaService, '$executeRaw'>,
  runnerId: string,
  connection: { leaseOwner: string; tokenMintedAt?: number },
): Promise<void> {
  const silent = Prisma.sql`(${RUNNER_SILENT_AFTER_MS} * interval '1 millisecond')`;
  const mintedAt = connection.tokenMintedAt ?? 0;
  const heardBefore = Prisma.sql`GREATEST("last_beat_at", "last_heard_at")`;
  const sameProcess = Prisma.sql`("link_state" = 'LINK' AND "process_id"::text = lower(${connection.leaseOwner}))`;
  const renewal = Prisma.sql`COALESCE(
             ${sameProcess}
         AND ${heardBefore} >= (now() AT TIME ZONE 'UTC') - ${silent}
         AND (to_timestamp(${mintedAt}::float8) AT TIME ZONE 'UTC') >= (now() AT TIME ZONE 'UTC') - ${silent},
           false)`;
  const keepsLoss = Prisma.sql`(NOT ${renewal} AND "lost_at" IS DISTINCT FROM ${heardBefore})`;
  await prisma.$executeRaw`
    UPDATE "runner_presence"
       SET "lost_at" = CASE WHEN ${keepsLoss} THEN ${heardBefore} ELSE "lost_at" END,
           "last_heard_at" = CASE WHEN COALESCE(${sameProcess}, false) THEN (now() AT TIME ZONE 'UTC') ELSE "last_heard_at" END
     WHERE "runner_id" = ${runnerId}::uuid AND (${keepsLoss} OR COALESCE(${sameProcess}, false))
  `;
}

/** The cell as the reaper reads a mass disconnection off it (RunnerPresenceService.cellLosses). */
export interface CellLosses {
  /** The runners heard from lately: within the window past the silence line. */
  heard: number;
  /** How many of those are past the silence line now: a beat missed. */
  silent: number;
  /** The earliest and the latest of those silent runners' last beats, epoch ms; null when none is silent. */
  silentFrom: number | null;
  silentTo: number | null;
  /**
   * When each runner heard from lost contact, where that was within the window past the silence line: a silent runner
   * at its last beat, any other at the last beat it was heard with before it last lost contact (`lost_at`). Counted by
   * the second, in order: [epoch seconds, runners].
   */
  losses: Array<[number, number]>;
}

/** How often each apiserver process writes its row in `apiserver_process` (migration 0449). */
export const APISERVER_PROCESS_REPORT_EVERY_MS = 10_000;

/** A process whose row has not been written for three reports has gone quiet. */
export const APISERVER_PROCESS_QUIET_AFTER_MS = 3 * APISERVER_PROCESS_REPORT_EVERY_MS;

/**
 * The least time between two of one process's writes of its row when beats fail in a burst: the reaper holds for
 * RUNNER_OFFLINE_AFTER_MS past the last one, so a second a write is all the precision it needs, and a thousand
 * failed beats are not a thousand writes of one row.
 */
const APISERVER_PROCESS_REPORT_SPACING_MS = 1_000;

/**
 * The `held` CTE of a statement that asks which apiserver processes are connected: the session-level advisory locks
 * held now, by key, pg_locks read once however many processes there are. Used as `WITH ${HELD_ADVISORY_LOCKS_CTE}`,
 * and matched with `held."key" = hashtextextended(<APISERVER_PROCESS_LOCK_PREFIX> || p."id"::text, 0)`.
 */
export const HELD_ADVISORY_LOCKS_CTE = Prisma.sql`held AS MATERIALIZED (
        SELECT ((l."classid"::bigint << 32) | l."objid"::bigint) AS "key"
          FROM pg_locks l
         WHERE l."locktype" = 'advisory' AND l."granted" AND l."objsubid" = 1
      )`;

/** Another apiserver process as the reaper reads it (RunnerPresenceService.otherProcesses). */
export interface ApiserverProcessReport {
  id: string;
  /** How long ago it last reported a heartbeat it took failing to be written, or coming back from quiet. */
  beatLostAgoMs: number | null;
  /** How long ago it last wrote its row. */
  seenAgoMs: number;
  /** Whether it still holds the lock it holds while connected (realtime/control-plane-leader.ts). */
  connected: boolean;
}

/**
 * What this control plane knows about presence beyond any one runner: whether the heartbeats its
 * processes took could be written, and how much of the cell has lost contact at once. The reaper asks
 * both before it takes a runner's silence for its death (realtime/reaper.service.ts).
 *
 * The write half has two readers. This process's own failures are kept here, in memory, as they always
 * were (`lastBeatNotRecordedAt`), for the reaper beside it. Every other process reads them from
 * `apiserver_process` (migration 0449): with several apiservers the link gateway spreads beats over all
 * of them, the reaper runs on one (control-plane-leader.ts), and a beat another process failed to write
 * is a silence that reaper must not read as a runner gone. So each process writes its row every
 * APISERVER_PROCESS_REPORT_EVERY_MS and the moment a beat fails (`report`), and the reaper reads the
 * others' rows (`otherProcesses`). The rows go through the same pool the heartbeats do: a process whose
 * pool cannot write a beat cannot write its row either, and goes quiet there, which the reaper reads too.
 * The fleet half reads the database and sees every runner, whichever process took its beats.
 *
 * Only a process that runs beside a ControlPlaneLeader reports or reads other processes; one built
 * without (the specs that build the reaper by hand) is the only process there is, as v1 was.
 */
@Injectable()
export class RunnerPresenceService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('RunnerPresence');
  private lastBeatLostAt: number | null = null;
  /** A lost beat, or a quiet spell, that this process's row does not say yet. */
  private lostUnreported = false;
  /** When this process last wrote its row; null before it first has. */
  private reportedAt: number | null = null;
  private reporting: Promise<void> | null = null;
  private reportAgain = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    /** This process's id, and the sign that there may be others (realtime/control-plane-leader.ts). */
    @Optional() private readonly leader?: ControlPlaneLeader,
    /**
     * The runner image this process pins (managed-runners/apiserver-runner-image.ts), written in its row beside
     * its report. Absent only where no ManagedRunnerModule is built (specs); the row then says NULL, as a process
     * from a release before the column does.
     */
    @Optional() @Inject(APISERVER_RUNNER_IMAGE) private readonly runnerImage?: string,
  ) {}

  onModuleInit(): void {
    if (!this.leader) return;
    void this.report();
    this.timer = setInterval(() => void this.report(), APISERVER_PROCESS_REPORT_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * A heartbeat whose writes failed: the runner reached this process and nothing recorded it. A
   * refusal the data made — the runner deleted under the beat — says nothing about the database, and
   * is not counted. Reported at once, for a reaper on another process to read before its next sweep.
   */
  beatNotRecorded(error: unknown, at: number = Date.now()): void {
    if (classifyTransactionFault(error).family === 'PERMANENT') return;
    this.lastBeatLostAt = at;
    this.lostUnreported = true;
    void this.report();
  }

  /**
   * Write this process's row in `apiserver_process`: seen now, and a beat lost now when one has been
   * since the row last said so — a heartbeat that failed to be written, or a spell longer than
   * APISERVER_PROCESS_QUIET_AFTER_MS in which the row could not be written at all, whose beats may have
   * been lost without any error reaching this process (a pool so busy they waited out their callers).
   * Both at the database's clock. One write at a time: a call while one is out makes one more after it.
   * Never throws; a write that fails leaves what it was to say for the next.
   */
  report(): Promise<void> {
    if (!this.leader) return Promise.resolve();
    if (this.reporting) {
      this.reportAgain = true;
      return this.reporting;
    }
    const processId = this.leader.processId;
    this.reporting = (async () => {
      for (;;) {
        this.reportAgain = false;
        const startedAt = Date.now();
        // A write that failed leaves what it had to say to the timer's next report, rather than asking a
        // database that just refused it again at once.
        if (!(await this.writeReport(processId)) || !this.reportAgain) return;
        await new Promise((resolve) => setTimeout(resolve, startedAt + APISERVER_PROCESS_REPORT_SPACING_MS - Date.now()));
      }
    })().finally(() => {
      this.reporting = null;
    });
    return this.reporting;
  }

  /** One write of this process's row (`report`); whether it landed. */
  private async writeReport(processId: string): Promise<boolean> {
    const wasQuiet = this.reportedAt !== null && Date.now() - this.reportedAt > APISERVER_PROCESS_QUIET_AFTER_MS;
    const lost = this.lostUnreported || wasQuiet;
    this.lostUnreported = false;
    try {
      await this.prisma.$executeRaw`
        INSERT INTO "apiserver_process" ("id", "started_at", "seen_at", "beat_lost_at", "runner_image")
        VALUES (${processId}::uuid, now(), now(), CASE WHEN ${lost}::boolean THEN now() END, ${this.runnerImage ?? null}::text)
        ON CONFLICT ("id") DO UPDATE
          SET "seen_at" = now(),
              "runner_image" = EXCLUDED."runner_image",
              "beat_lost_at" = CASE WHEN ${lost}::boolean THEN now() ELSE "apiserver_process"."beat_lost_at" END`;
      this.reportedAt = Date.now();
      return true;
    } catch (error) {
      if (lost) this.lostUnreported = true;
      this.log.warn(`apiserver process ${processId.slice(0, 8)} could not report itself: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * The other apiserver processes the reaper has to hear about before it reads a runner's silence for its
   * death: each that reported a lost beat within `windowMs`, and each that went quiet — has not written its
   * row for APISERVER_PROCESS_QUIET_AFTER_MS — less than `windowMs` ago, with whether it still holds the
   * lock a process holds while connected. Read on Postgres' clock, the clock the rows are written on. Empty
   * for a process built without a leader, which knows of no other.
   */
  async otherProcesses(windowMs: number): Promise<ApiserverProcessReport[]> {
    if (!this.leader) return [];
    const rows = await this.prisma.$queryRaw<Array<{
      id: string; beatLostAgoMs: number | null; seenAgoMs: number; connected: boolean;
    }>>(Prisma.sql`
      WITH ${HELD_ADVISORY_LOCKS_CTE}
      SELECT p."id",
             (extract(epoch FROM (now() - p."beat_lost_at")) * 1000)::float8 AS "beatLostAgoMs",
             (extract(epoch FROM (now() - p."seen_at")) * 1000)::float8 AS "seenAgoMs",
             EXISTS (
               SELECT 1 FROM held
                WHERE held."key" = hashtextextended(${APISERVER_PROCESS_LOCK_PREFIX}::text || p."id"::text, 0)
             ) AS "connected"
        FROM "apiserver_process" p
       WHERE p."id" <> ${this.leader.processId}::uuid
         AND (p."beat_lost_at" >= now() - (${windowMs} * interval '1 millisecond')
              OR (p."seen_at" < now() - (${APISERVER_PROCESS_QUIET_AFTER_MS} * interval '1 millisecond')
                  AND p."seen_at" >= now() - (${APISERVER_PROCESS_QUIET_AFTER_MS + windowMs} * interval '1 millisecond')))
    `);
    return rows.map((row) => ({
      id: row.id,
      beatLostAgoMs: row.beatLostAgoMs === null ? null : Number(row.beatLostAgoMs),
      seenAgoMs: Number(row.seenAgoMs),
      connected: row.connected,
    }));
  }

  /** When this process last failed to record a heartbeat; null when it never has. */
  lastBeatNotRecordedAt(): number | null {
    return this.lastBeatLostAt;
  }

  /**
   * The cell as the reaper reads a mass disconnection off it (realtime/reaper.service.ts), in one statement, on
   * Postgres' clock like every SQL liveness reading:
   *
   *  - the runners last heard from within `windowMs` before the silence line — at most RUNNER_SILENT_AFTER_MS + windowMs
   *    ago — and how many of those are past the line now, silent for longer than RUNNER_SILENT_AFTER_MS: a beat missed;
   *    with the span of those silent runners' last beats;
   *  - when each of the runners heard lost contact, where that falls inside the same window: a silent runner at its last
   *    beat, any other at the last beat it was heard with before it last lost contact (`lost_at`, kept as the gateway
   *    opens a new connection for it or a link beat comes after a missed one). This is what a runner that is already back
   *    leaves of its loss: a disconnection most runners come back from within seconds is silent at no sweep's moment.
   *    Counted by the second.
   *
   * The line is a missed beat, not the reaper's RUNNER_REAP_AFTER_MS (five minutes; the runner list calls
   * a machine offline at RUNNER_OFFLINE_AFTER_MS, 90 s). Runners cut off at the same moment had their last
   * beats spread across a heartbeat period, so they cross the reap line one by one over a whole period, and
   * a count taken at that line reads an outage as a machine or two until the last of them is across (the
   * C1b drill, 2026-10-26: a sweep between two such crossings saw a tenth of the cell and reaped a run). A
   * line at a period and a half from the last beat is past every one of them long before the first crosses
   * the reap line, and a runner still beating is at most about a period from its last beat: half a period
   * of room on either side.
   *
   * Only runners that can LOSE contact are counted, in any number. Not one marked OFFLINE: that is
   * what a runner's row is created with, before it has beaten, or what a runner reports about itself
   * as it leaves — never a runner cut off. And not a managed runner its manager is putting to
   * sleep or has put to sleep (`managed_runner.management_state` DRAINING or SLEEPING): its silence is
   * the manager's own doing. A fleet of those going quiet together is no outage.
   */
  async cellLosses(windowMs: number): Promise<CellLosses> {
    const silentLine = Prisma.sql`now() - (${RUNNER_SILENT_AFTER_MS} * interval '1 millisecond')`;
    const windowLine = Prisma.sql`now() - (${RUNNER_SILENT_AFTER_MS + windowMs} * interval '1 millisecond')`;
    const [row] = await this.prisma.$queryRaw<Array<CellLosses>>(Prisma.sql`
      WITH heard AS MATERIALIZED (
        SELECT beats."at", beats."at" < ${silentLine} AS "silent",
               CASE WHEN beats."at" < ${silentLine} THEN beats."at" ELSE beats."lostAt" END AS "lost"
          FROM (
            SELECT ${runnerPresenceSql('r')} AS "at",
                   (SELECT presence."lost_at" FROM "runner_presence" presence WHERE presence."runner_id" = r."id") AS "lostAt"
              FROM "runner" r
             WHERE r."status" <> 'OFFLINE'
               AND NOT EXISTS (
                 SELECT 1 FROM "managed_runner" mr
                  WHERE mr."runner_id" = r."id" AND mr."management_state" IN ('DRAINING', 'SLEEPING')
               )
          ) beats
         WHERE beats."at" >= ${windowLine}
      )
      SELECT (SELECT count(*)::int FROM heard) AS "heard",
             (SELECT count(*)::int FROM heard WHERE heard."silent") AS "silent",
             (SELECT (extract(epoch FROM min(heard."at")) * 1000)::float8 FROM heard WHERE heard."silent") AS "silentFrom",
             (SELECT (extract(epoch FROM max(heard."at")) * 1000)::float8 FROM heard WHERE heard."silent") AS "silentTo",
             COALESCE((
               SELECT json_agg(json_build_array(losses."second", losses."runners") ORDER BY losses."second")
                 FROM (
                   SELECT floor(extract(epoch FROM heard."lost"))::bigint AS "second", count(*)::int AS "runners"
                     FROM heard
                    WHERE heard."lost" >= ${windowLine}
                    GROUP BY 1
                 ) losses
             ), '[]'::json) AS "losses"
    `);
    return {
      heard: row?.heard ?? 0,
      silent: row?.silent ?? 0,
      silentFrom: row?.silentFrom == null ? null : Number(row.silentFrom),
      silentTo: row?.silentTo == null ? null : Number(row.silentTo),
      losses: (row?.losses ?? []).map(([second, runners]) => [Number(second), Number(runners)]),
    };
  }
}
