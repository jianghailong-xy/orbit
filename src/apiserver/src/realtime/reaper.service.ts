import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma, TaskStatus } from '@prisma/client';
import {
  AgentProvider,
  RunEventType,
  RunStatus,
  SessionEndReason,
  TRASH_RETENTION_DAYS,
  gracefulEndStatus,
  isApiErrorText,
  isAuthErrorText,
  isConnectionFailureText,
  type RecordedFailureCode,
  RunFailureKind,
  UNCLASSIFIED_FAILURE,
} from '@orbit/shared';
import { timeLoopTick, type LoopTick } from '../common/background-loop-metrics';
import { initializesRuntimeDynamically } from '../common/runtime-provider';
import { flagDriveUsage } from '../drive/drive-usage-sql';
import { sessionEngine } from '../providers/session-engine';
import { carryingTurnOf, recordCarryingTurnOutcome } from '../common/carrying-turn';
import { harnessRetryAt } from '../sessions/harness-retry';
import { heldFilter } from '../common/session-release';
import { isSessionExecuting } from '../common/session-working';
import { declareHoldLease } from '../sessions/lost-runner-run';
import { LEGACY_STATUS_SELECT, legacySessionStatus } from '../sessions/session-legacy-words';
import { TURN_STATE_SELECT, turnStateFilter, turnStateOf, type TurnState } from '../sessions/session-turn-state';
import { wasOutOfMemoryStop } from '../managed-runners/managed-runner-fencing';
import { fileSubagentWake, fileWorkflowWake } from '../runner-api/subagent-wake';
import { SessionsService } from '../sessions/sessions.service';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { fileLostJobWake, RUNNER_LIVENESS, settleLostRunnerWork, type RunnerLiveness } from './lost-runner-work';
import {
  QUEUED_TURN_BOUNCE_AFTER_MS,
  RUNNER_UNREACHABLE_BOUNCE_CODE,
  RUNNER_UNREACHABLE_BOUNCE_ERROR,
  keptThroughRunnerSilence,
} from './unreachable-conversation';
import { newTerminalResumeHandoffOwner, retireSessionInboxGeneration } from '../common/session-inbox-fence';
import { PrismaService } from '../prisma/prisma.service';
import { returnWaitingSessionsToOpen } from '../sessions/return-to-open';
import { postRunFailureComment, reclaimStalledTask } from '../tasks/reclaim-stalled-task';
import { deliverRunFailureToCreator } from '../tasks/task-failure-to-creator';
import { RealtimeService } from './realtime.service';
import { announceParkedSessionEnd, claimParkedSessionEnd, parkedDoneSessionShouldStayOpen } from './parked-session-end';
import { readRuntimeStartupFacts, runtimeStartupStage } from './runtime-startup-clock';
import { engineDisplayName, machineName } from '../runners/attention-fix';
import {
  classifyTransactionFault,
  loggedRetry,
  withTransactionRetry,
} from '../common/transaction-retry';
import {
  CURRENT_WORK_SESSION_REAPED,
  terminalizePendingCurrentWorkSteers,
} from '../sessions/current-work-delivery';
import { CLEARED_RUNNING_WORK } from '../sessions/running-work';
import { deadLetterQueuedWatchWakes } from '../watches/watch-wake-drain';
import { TaskFailureHow, returnQueuedTurns } from '../projects/project-open-item';
import { settleDeliveredIdentityAfterFinish } from '../projects/project-integration-job';
import { settleUnrunSessionRequests } from '../sessions/session-request';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { PushService } from '../push/push.service';
import { RUNNER_LINK_REVOCATION_WINDOW_MS } from '../runner-api/runner-link-token';
import { CompletionInputRouter } from '../projects/completion-input-router.service';
import { settleUnrunWakeTurns, signalDrainedWakeups } from '../runner-api/wake-turn-withdraw';
import {
  APISERVER_PROCESS_QUIET_AFTER_MS,
  RUNNER_SILENT_AFTER_MS,
  RUNNER_OFFLINE_AFTER_MS,
  RunnerPresenceService,
  presenceRowPresentSql,
  runnerPresentAt,
  type CellLosses,
  type RunnerBeats,
} from '../runners/runner-presence';
import { keepsSessionInTrash } from '../files/file-retention';
import { reprojectAfterSettledChecks, settleChecksOfEndedRun } from '../projects/criterion-check-ended';
import { ControlPlaneLeader } from './control-plane-leader';

const REAP_INTERVAL_MS = 30_000;
// How often to permanently purge sessions that have sat in Trash past the retention
// window. Coarse (hourly) — the deletion isn't time-critical and the query usually
// removes nothing.
const PURGE_INTERVAL_MS = 60 * 60_000;
const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60_000;
/** How long after an apiserver process was last seen its row in `apiserver_process` is kept (migration 0449). */
const GONE_PROCESS_RETENTION_MS = 24 * 60 * 60_000;
/**
 * How long a runner may be silent before the reaper finalizes a RUNNING session as `runner offline`:
 * five minutes, well past the RUNNER_OFFLINE_AFTER_MS the runner list calls a machine offline by.
 *
 * The two answer different questions. The list says whether a machine is reachable NOW — 90 s of
 * absence is enough for that, and being wrong costs a dot. The reaper decides that work in flight is
 * lost, and that decision cannot be taken back: the task is reclaimed and re-run, while the engine
 * that was in fact still working is told at the next heartbeat that its lease is gone. A runner whose
 * own network blips for one to three minutes — a Wi-Fi or VPN flap — misses heartbeats while its
 * engines keep running, and the runner reconnects by itself; a reap at 90 s throws that work away for
 * nothing. Field case (2026-11-05, runner 01a11ee9): the link dropped at 13:44:42 and was back at
 * 13:46:49, and the reaper had finalized two streaming sessions 55 s before it returned; the same
 * runner's seven-day history is 21 such reaps, one to two minutes after its last stored event each time.
 *
 * A genuinely dead runner is therefore finalized 3.5 minutes later than before, which delays its
 * task's retry by that much and nothing else. The holds in `silenceHold` read the same window: any
 * evidence that the control plane, not the runner, may have produced the silence has to cover the
 * whole span the verdict is taken from.
 */
export const RUNNER_REAP_AFTER_MS = 5 * 60_000;
/**
 * How long after it starts the reaper reaps no session as `runner offline`. Its evidence is the
 * absence of beats in `runner_presence`, an UNLOGGED table a crash or a failover of the primary
 * empties (docs/runner-link-design.md §6.5); a control plane that has just come up — after a deploy,
 * or beside a database that just came back — has not yet had the time to hear every live runner
 * again. Six heartbeat intervals, and shorter than RUNNER_REAP_AFTER_MS. A reaper whose process has
 * just taken the sweeps over from another starts again too (`ReaperService.leading`).
 */
export const STARTUP_GRACE_MS = 3 * 60_000;
/**
 * The share of the cell's runners that losing contact together makes a mass disconnection, whose runners' silence is not
 * read as their death. Machines do not stop a fifth at a time; a link gateway, the network or this control plane does,
 * and the sessions of runners that are only cut off must still be there when they come back.
 */
const MASS_SILENCE_SHARE = 0.2;
/**
 * How far back a sweep looks for runners losing contact, past the silence line (RUNNER_SILENT_AFTER_MS); and how long
 * past that line a mass disconnection holds each of its runners: one silent for longer than RUNNER_SILENT_AFTER_MS + this
 * (MASS_DISCONNECT_HOLD_MS) has not come back from it, and its sessions are reaped as anybody's are.
 */
export const MASS_SILENCE_WINDOW_MS = 10 * 60_000;
/** How long a mass disconnection holds the silence of each of its runners: past the silence line, the whole window. */
export const MASS_DISCONNECT_HOLD_MS = RUNNER_SILENT_AFTER_MS + MASS_SILENCE_WINDOW_MS;
/**
 * "Together": lost contact within this long of each other. Runners cut off at one moment were last heard across one
 * heartbeat period, each at its own point in it (RunnerPresenceService.cellLosses); half a period more is room for beats
 * that land late. A heartbeat period and a half, as RUNNER_SILENT_AFTER_MS is.
 */
export const MASS_DISCONNECT_SPREAD_MS = RUNNER_SILENT_AFTER_MS;
/**
 * How long a runner may have been silent and still be pushed as gone offline (alertRunnerPresence): one that went
 * quiet before that — before this sweep existed, or while no apiserver ran it — is long known, and an owner is not
 * told of every machine they stopped using in one burst.
 */
export const RUNNER_OFFLINE_ALERT_WITHIN_MS = 60 * 60_000;

/**
 * A mass disconnection as the reaper reads and keeps it (migration 0450): the span of the last beats its runners were
 * heard with before they lost contact, epoch ms, both ends included; how many runners lost contact in it, and of how many
 * the cell had heard from.
 */
export interface MassDisconnect {
  from: number;
  to: number;
  runners: number;
  heard: number;
}

/**
 * The mass disconnections a reading of the cell shows (RunnerPresenceService.cellLosses), each the span of the last
 * beats its runners were heard with before they lost contact:
 *
 *  - a fifth or more of the runners heard from losing contact within MASS_DISCONNECT_SPREAD_MS of each other — those
 *    still silent and those already back alike, so that a disconnection most runners return from at once is still one
 *    when the first of the rest crosses the offline line: each such stretch of losses;
 *  - a fifth or more of them silent at once, however their silences are spread: the span of every silent runner's last
 *    beat (a silence spreading across the cell is one too).
 *
 * Spans that meet are one.
 */
export function massDisconnectsIn(cell: CellLosses): MassDisconnect[] {
  if (cell.heard === 0) return [];
  // A share, not a product: exactly a fifth must count however the float rounds (35 * 0.2 > 7).
  const many = (runners: number) => runners / cell.heard >= MASS_SILENCE_SHARE;
  const found: MassDisconnect[] = [];
  if (many(cell.silent) && cell.silentFrom !== null && cell.silentTo !== null) {
    found.push({ from: cell.silentFrom, to: cell.silentTo, runners: cell.silent, heard: cell.heard });
  }
  const spread = MASS_DISCONNECT_SPREAD_MS / 1000;
  let end = 0;
  let within = 0;
  for (const [second, runners] of cell.losses) {
    while (end < cell.losses.length && cell.losses[end]![0] <= second + spread) within += cell.losses[end++]![1];
    if (many(within)) {
      found.push({ from: second * 1000, to: (cell.losses[end - 1]![0] + 1) * 1000 - 1, runners: within, heard: cell.heard });
    }
    within -= runners;
  }
  const spans: MassDisconnect[] = [];
  for (const span of found.sort((a, b) => a.from - b.from)) {
    const last = spans.at(-1);
    if (last && span.from <= last.to + 1) {
      last.to = Math.max(last.to, span.to);
      last.runners = Math.max(last.runners, span.runners);
    } else {
      spans.push({ ...span });
    }
  }
  return spans;
}

/**
 * The mass disconnection that holds this runner's silence, if one does: its last beat falls in the span, and it has been
 * silent for no longer than MASS_DISCONNECT_HOLD_MS.
 */
function massDisconnectOf(
  disconnects: readonly MassDisconnect[],
  runner: RunnerBeats | null | undefined,
  now: number,
): MassDisconnect | undefined {
  const beat = runnerPresentAt(runner)?.getTime();
  if (beat === undefined || now - beat > MASS_DISCONNECT_HOLD_MS) return undefined;
  return disconnects.find((d) => d.from <= beat && beat <= d.to);
}

/** Why a runner's silence is held for a mass disconnection it lost contact in, as the sweep logs it. */
function heldFor(d: MassDisconnect): string {
  return `its runner lost contact in a mass disconnection (${d.runners} of the ${d.heard} runners heard from, last heard `
    + `between ${new Date(d.from).toISOString()} and ${new Date(d.to).toISOString()}) and has been silent for less than `
    + `${Math.round(MASS_DISCONNECT_HOLD_MS / 1000)}s`;
}
// A cancel/end a live (online) runner hasn't honored within this window means the
// session is wedged — e.g. the runner restarted and never re-attached (no reclaim),
// so it can't see the inbox 'end' or the heartbeat cancel. Force-finalize the intent.
const CANCEL_GRACE_MS = 2 * 60_000;
const DYNAMIC_RUNTIME_STARTUP_GRACE_MS = 2 * 60_000;
// Codex may need to build the runner-wide SQLite index from a large local history
// before it can report a runtime id. The runner owns a shorter, bounded startup
// timeout; this is only the control-plane backstop for a live-but-wedged runner.
const CODEX_SHARED_STATE_STARTUP_GRACE_MS = 25 * 60_000;
// OpenCode's safety net, from the turn's delivery: the runner owns a 5-minute first-output deadline that says
// why OpenCode was silent, so the server's verdict must come after it.
const OPENCODE_STARTUP_GRACE_MS = 6 * 60_000;
// From the claim, while the runner has not fetched the turn: it is still preparing the checkout and no engine
// has been started. 90% of measured checkouts finished within 19 minutes.
export const CHECKOUT_PREPARATION_LIMIT_MS = 30 * 60_000;

// Held by a runner past its claim: every turn state of a held session but QUEUED, null being parked. One sweep reads
// every held session, queued ones included, and only so the cancel-grace branch can reach a queued one: claim requires
// `cancel_requested_at IS NULL`, so a cancel that lands on a queued row takes it out of the queue for good, and with
// LIVE alone nothing would ever finalize it — it sits at "Waiting for a free slot" with no owner. Every other branch
// below is guarded on its own turn state and skips these rows. LIVE is forceFinalize's default expected set, which must
// not silently widen to QUEUED.
const LIVE: ReadonlyArray<TurnState | null> = ['IN_FLIGHT', 'ABANDONED', null];

/**
 * Whether a runner has stopped answering, as this service reads it.
 *
 * One function rather than an expression at each site because it is asked TWICE about the same
 * session and the two answers have to be the same question: once from the sweep's snapshot, to
 * decide there is something to do, and once inside the transaction that actually writes FAILED,
 * against whatever the row says by then. Two copies of `now - hb > RUNNER_REAP_AFTER_MS` are two
 * copies that can drift, and the whole point of the second ask is that it is the first one's
 * predicate re-run, not a similar one.
 *
 * `status` is not a second opinion: OFFLINE is what a runner reports about itself on its way out
 * (`runner-api.controller.ts` heartbeat). The one other writer is a managed runner's manager, which marks
 * it OFFLINE when it records a proven stop of its instance (managed-runner-manager.ts `terminated`) and
 * then starts the next generation on the same volume, which reclaims its RUNNING sessions: for a
 * managed runner OFFLINE is no sign-off, and its heartbeat's age is read as for a crash. A crashed
 * machine leaves ONLINE behind, so the heartbeat's age is the whole of the signal. It is read against
 * RUNNER_REAP_AFTER_MS, not the shorter RUNNER_OFFLINE_AFTER_MS the runner list calls a machine
 * offline by: this verdict destroys work in flight, and a runner whose own network blipped while its
 * engines kept running must not lose that work to it (see the constant).
 *
 * Save for one thing the runner says just as surely: `claimedAt`, the session's own claim of the
 * run (`run_claimed_at`), is the runner process asking for this very run, and one inside the window
 * is presence. A process that has just started claims at once, and until its first heartbeat lands
 * (runner-go runloop.go) the runner's last beat is still its predecessor's. A managed runner woken
 * from sleep is exactly that, every time: on the lab's real k3s (task T06, 2026-10-18) the run a
 * woken runner claimed at 00:56:34.7
 * was finalized `runner offline` at 00:56:35.4, its heartbeat six minutes old from before the sleep.
 * The finalizing write asks the same of the row it writes (`claimedLongAgo`), under its lock.
 *
 * The beat is read as every reader of presence reads it (runners/runner-presence.ts): both records
 * of it, selected with RUNNER_BEATS, the later winning.
 */
function runnerLooksOffline(
  runner: RunnerLiveness | null | undefined,
  now: number,
  claimedAt?: Date | null,
): boolean {
  if (!runner) return true;
  if (claimedAt && now - claimedAt.getTime() <= RUNNER_REAP_AFTER_MS) return false;
  if (signedOff(runner)) return true;
  return now - (runnerPresentAt(runner)?.getTime() ?? 0) > RUNNER_REAP_AFTER_MS;
}

/**
 * Whether an offline verdict was read from silence: the runner is there and has not signed off. The
 * other two ways `runnerLooksOffline` says offline are facts on the record — a runner marked OFFLINE
 * (reported by a runner about itself as it leaves, or a runner's row before it ever beat), or no
 * runner at all — and `silenceHold`, which is about silence, does not hold them.
 */
function offlineFromSilence(runner: RunnerLiveness | null | undefined): boolean {
  return !!runner && !signedOff(runner);
}

/** OFFLINE, said by the runner itself: a managed runner's OFFLINE is its manager's record of a stop (see above). */
function signedOff(runner: RunnerLiveness): boolean {
  return runner.status === 'OFFLINE' && !runner.managedRunner;
}

/**
 * Whether the run of an auto-run task whose runner has gone silent is HELD for that runner rather than released
 * (sessions/lost-runner-run.ts): a task that auto-runs, and a runner that is there and has not signed off. An
 * Orbit-managed runner is one (owner decision, 2026-12-17), whether or not its manager has recorded a stop: with none
 * recorded it may be partitioned and alive, and is waited for up to 60 minutes; with one recorded its next generation
 * comes up on the same volume, and resumes this session. A runner that signed off went away on purpose, and its run is
 * released as before. Field case 2026-12-16: a managed runner silent for 40 minutes had not stopped, and its run,
 * released at five, was done twice.
 */
function heldForItsRunner(s: {
  taskId: string | null;
  task: { autoRunWhenReady: boolean } | null;
  assignedRunner: RunnerLiveness | null | undefined;
}): boolean {
  return s.taskId != null && s.task?.autoRunWhenReady === true && runnerNotSignedOff(s.assignedRunner);
}

/** The runner half of `heldForItsRunner`: there, and not signed off. Re-asked of the row the hold writes. */
function runnerNotSignedOff(runner: RunnerLiveness | null | undefined): boolean {
  return !!runner && !signedOff(runner);
}

/** `runnerLooksOffline`'s claim clause as the finalizing write's WHERE: not claimed inside the window. */
function claimedLongAgo(now: number) {
  return { OR: [{ runClaimedAt: null }, { runClaimedAt: { lt: new Date(now - RUNNER_REAP_AFTER_MS) } }] };
}

/**
 * How many held sessions the sweep reads in one page (`heldSessions`): a page's runner presence binds at most this many
 * runner ids plus one, well under the 32,766 values Prisma lets one PostgreSQL statement bind.
 */
const SWEEP_PAGE = 5_000;

/**
 * How many runners one statement of alertRunnerPresence reads. Each read binds a few values and no relation (the presence
 * row is joined, not loaded by id), so this bounds what a page holds in memory, not what it binds: read with Prisma's
 * `presence` relation, the cell's whole live fleet was one statement binding every runner id, which past 32,766 of them
 * failed every sweep (P2029, the 2026-12-01 GCP cell load test; runner-presence-alert-scale.pg.spec.ts).
 */
const PRESENCE_ALERT_PAGE = 5_000;

/** The runner aliased `runner`, joined to its presence row aliased `presence`, when it was last present (runnerPresentAt). */
const PRESENT_AT = Prisma.sql`GREATEST(${presenceRowPresentSql('presence')}, runner."last_heartbeat_at")`;

/** A runner's `timestamp(3)` columns hold UTC with no zone: bound as an ISO string, cast to exactly that instant. */
function at(ms: number): Prisma.Sql {
  return Prisma.sql`${new Date(ms).toISOString()}::timestamp`;
}

/** The runners past `after` in id order, a page of them: the keyset alertRunnerPresence pages its reads by. */
function presencePage(after: string | null): { from: Prisma.Sql; to: Prisma.Sql } {
  return {
    from: after === null ? Prisma.empty : Prisma.sql`AND runner."id" > ${after}::uuid`,
    to: Prisma.sql`ORDER BY runner."id" LIMIT ${PRESENCE_ALERT_PAGE}`,
  };
}

/**
 * The runners pushed offline that are online again at `now` (runnerIsOnline): not signed off, and present within
 * RUNNER_OFFLINE_AFTER_MS. Only these, never the rest of the alerted ones, a page past `after`.
 */
export function runnersBackSql(now: number, after: string | null): Prisma.Sql {
  const page = presencePage(after);
  return Prisma.sql`
    SELECT runner."id", runner."offline_alerted_at" AS "offlineAlertedAt"
      FROM "runner" runner LEFT JOIN "runner_presence" presence ON presence."runner_id" = runner."id"
     WHERE runner."offline_alerted_at" IS NOT NULL
       AND runner."status" <> 'OFFLINE'
       AND ${PRESENT_AT} >= ${at(now - RUNNER_OFFLINE_AFTER_MS)}
       ${page.from}
     ${page.to}`;
}

/**
 * The runners not yet pushed offline whose silence is news at `now`, a page past `after`: last present (runnerPresentAt)
 * more than RUNNER_REAP_AFTER_MS ago but within RUNNER_OFFLINE_ALERT_WITHIN_MS, with a beat — its own record or its
 * presence row's — inside that hour; not signed off, not draining (NULL, from a runner too old to say, is not), and not
 * Orbit-managed. The silence is judged here, so the read returns the silent runners and never the live fleet.
 */
export function runnersGoneSilentSql(now: number, after: string | null): Prisma.Sql {
  const since = at(now - RUNNER_OFFLINE_ALERT_WITHIN_MS);
  const page = presencePage(after);
  return Prisma.sql`
    SELECT runner."id", ${PRESENT_AT} AS "presentAt"
      FROM "runner" runner LEFT JOIN "runner_presence" presence ON presence."runner_id" = runner."id"
     WHERE runner."offline_alerted_at" IS NULL
       AND runner."status" <> 'OFFLINE'
       AND runner."heartbeat_draining" IS NOT TRUE
       AND NOT EXISTS (SELECT 1 FROM "managed_runner" managed WHERE managed."runner_id" = runner."id")
       AND (runner."last_heartbeat_at" >= ${since} OR presence."last_beat_at" >= ${since})
       AND ${PRESENT_AT} >= ${since}
       AND ${PRESENT_AT} < ${at(now - RUNNER_REAP_AFTER_MS)}
       ${page.from}
     ${page.to}`;
}

/**
 * Background sweeper for interactive sessions (Route B). Without it, a session
 * whose runner dies mid-turn would sit RUNNING forever, leaking an active-turn slot.
 * An AWAITING_INPUT session is intentionally independent of runner liveness. One apiserver process
 * sweeps at a time: the one holding the singleton sweeps' lock (control-plane-leader.ts, `leading`).
 */
@Injectable()
export class ReaperService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Reaper');
  private timer?: ReturnType<typeof setInterval>;
  private purgeTimer?: ReturnType<typeof setInterval>;
  /**
   * Whether the PREVIOUS sweep watched the database refuse a unit of work.
   *
   * Carried across the sweep boundary because the verdict is about a span, not an instant: a
   * session is called offline on RUNNER_REAP_AFTER_MS of silence, and sweeps are 30s apart, so the
   * silence a sweep is reading overlaps the sweeps before it. A refusal in any of them is a refusal
   * that could have produced the silence. One sweep the database answers in full clears it — this is
   * disqualified evidence, not a latch, or the first storm would stop the reaper for the life of
   * the process.
   */
  private databaseRefusedWorkLastSweep = false;
  /** When the reaper started (onModuleInit): the clock STARTUP_GRACE_MS runs on. */
  private startedAt: number | null = null;
  /** The instant this process took the singleton sweeps' lock, as the last sweep saw it (`leading`). */
  private ledSince: number | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    /** Hands the exception items this sweep opens to whoever is responsible for them (§4.4). */
    @Optional() private readonly openItems?: ProjectOpenItemService,
    /**
     * Whether heartbeat writes have been landing, and how much of the cell has lost contact at once
     * (runners/runner-presence.ts) — two of the reasons a runner's silence is not evidence
     * (`silenceHold`, `massDisconnects`). RealtimeModule provides it beside this service, so production
     * always has it; `@Optional()` for the specs that build the reaper by hand about something else.
     */
    @Optional() private readonly presence?: RunnerPresenceService,
    /**
     * Which apiserver process sweeps (control-plane-leader.ts). RealtimeModule provides it beside this
     * service; `@Optional()` for the specs that build the reaper by hand, which sweep whenever they ask.
     */
    @Optional() private readonly leader?: ControlPlaneLeader,
    /**
     * Tells an owner that a one-shot wakeup of theirs was dropped with its FAILED session when a reap
     * drained the turn it was filed onto (runner-api/wake-turn-withdraw.ts, contract §4). RealtimeModule
     * imports PushModule, so production always has it (`reaper-push-wiring.spec.ts` builds that module and
     * checks); `@Optional()` for the specs that build the reaper by hand about something else.
     */
    @Optional() private readonly push?: PushService,
    /**
     * How the reaper finds SessionsService to file the wakes a lost runner's work owes (settleLostWork), without
     * RealtimeModule importing SessionsModule. `@Optional()` for the specs that build the reaper by hand.
     */
    @Optional() private readonly moduleRef?: ModuleRef,
    /**
     * The completion doors a project's facts go out through. A DONE task whose route this reap decided
     * (§12.15 P-M1) re-derives the settled fact its deferred landing held. CoordinatorJudgmentModule,
     * which RealtimeModule imports, provides it; `@Optional()` for the specs that build the reaper by hand.
     */
    @Optional() private readonly completionInputs?: CompletionInputRouter,
  ) {}

  onModuleInit(): void {
    this.startedAt = Date.now();
    this.timer = setInterval(() => {
      this.tick().catch((e) => this.log.error('sweep failed: ' + (e as Error).message));
    }, REAP_INTERVAL_MS);
    this.timer.unref(); // don't keep the process alive just for the reaper
    this.purgeTimer = setInterval(() => {
      if (!this.leading()) return;
      void timeLoopTick('reaper_sweep', (tick) => this.purge(tick));
    }, PURGE_INTERVAL_MS);
    this.purgeTimer.unref();
  }

  /** What the purge timer runs every PURGE_INTERVAL_MS: the four purges side by side, each failing alone. Never rejects. */
  private async purge(tick: LoopTick): Promise<void> {
    const failed = (what: string) => (e: unknown) => {
      tick.failed();
      this.log.error(`${what} purge failed: ` + (e as Error).message);
    };
    await Promise.all([
      this.purgeTrash(tick).catch(failed('trash')),
      this.purgeLapsedLinkRevocations(tick).catch(failed('runner link revocation')),
      this.purgeGoneProcesses(tick).catch(failed('apiserver process')),
      this.purgeLapsedMassDisconnects(tick).catch(failed('mass disconnection')),
    ]);
  }

  /** What the timer runs every REAP_INTERVAL_MS: a sweep, on the one process that sweeps (`leading`). */
  async tick(): Promise<void> {
    if (!this.leading()) return;
    await timeLoopTick('reaper_sweep', (tick) => this.sweepOnce(tick));
  }

  private async sweepOnce(tick: LoopTick): Promise<void> {
    // Its own failure, never the sweep's: a session waiting on the owner comes back to Open whatever
    // happened to the runs this sweep reaps.
    await this.returnWaitingSessions().catch((e: unknown) => {
      tick.failed();
      this.log.error('waiting-session sweep failed: ' + (e as Error).message);
    });
    await this.sweep(tick);
    await this.alertRunnerPresence().catch((e: unknown) => {
      tick.failed();
      this.log.error('runner presence alert failed: ' + (e as Error).message);
    });
  }

  /**
   * Push the owner of a runner that went offline without saying so, once, and once more when it is back.
   *
   * Offline is read as the reaper reads it, from RUNNER_REAP_AFTER_MS of silence, so a network flap the runner comes back
   * from sends nothing; and it is held by everything that holds the reaping (`silenceHold`, a refusal of the database, a
   * mass disconnection), since a silence the control plane may have caused is not news about the machine. A runner that
   * signed off (OFFLINE) or whose last beat said it was draining — a stop or an update — went away on purpose, and an
   * Orbit-managed runner sleeps by design: none of them is pushed. `offline_alerted_at` records the alert (migration
   * 1800); set and cleared by a conditional update, so each is sent once whichever process sweeps. Only a runner whose
   * offline push was sent is pushed back online.
   *
   * Both reads judge presence in SQL and are paged by runner id (`runnersBackSql`, `runnersGoneSilentSql`): they return
   * the runners back and the runners gone silent, never the live fleet around them.
   */
  async alertRunnerPresence(now: number = Date.now()): Promise<void> {
    if (!this.push) return;
    for await (const r of this.pagesOf<{ id: string; offlineAlertedAt: Date }>((after) => runnersBackSql(now, after))) {
      const cleared = await this.prisma.runner.updateMany({
        where: { id: r.id, offlineAlertedAt: r.offlineAlertedAt },
        data: { offlineAlertedAt: null },
      });
      if (cleared.count === 1) void this.push.notifyRunnerPresence(r.id, 'online');
    }
    if (this.databaseRefusedWorkLastSweep || (await this.silenceHold(now)) !== null) return;
    let held: MassDisconnect[] | undefined;
    for await (const r of this.pagesOf<{ id: string; presentAt: Date }>((after) => runnersGoneSilentSql(now, after))) {
      held ??= (await this.prisma.runnerMassDisconnect.findMany({
        where: { lostTo: { gte: new Date(now - MASS_DISCONNECT_HOLD_MS) } },
      })).map((row) => ({ from: row.lostFrom.getTime(), to: row.lostTo.getTime(), runners: row.runners, heard: row.heard }));
      if (massDisconnectOf(held, { lastHeartbeatAt: r.presentAt }, now)) continue;
      const alerted = await this.prisma.runner.updateMany({
        where: { id: r.id, offlineAlertedAt: null },
        data: { offlineAlertedAt: new Date(now) },
      });
      if (alerted.count === 1) void this.push.notifyRunnerPresence(r.id, 'offline');
    }
  }

  /** The rows of a read keyed by runner id, PRESENCE_ALERT_PAGE at a time: `page(after)` reads the ones past `after`. */
  private async *pagesOf<Row extends { id: string }>(page: (after: string | null) => Prisma.Sql): AsyncGenerator<Row> {
    for (let after: string | null = null; ;) {
      const rows: Row[] = await this.prisma.$queryRaw<Row[]>(page(after));
      yield* rows;
      if (rows.length < PRESENCE_ALERT_PAGE) return;
      after = rows.at(-1)!.id;
    }
  }

  /**
   * Every session filed in Completed or Trash that still has a question waiting on the owner comes
   * back to Open (`returnWaitingSessionsToOpen`), whatever filed it there. The writers that file a
   * session already do this after their own commit; this catches every other path, and its first
   * run after boot is the backfill for sessions filed away before it existed.
   */
  async returnWaitingSessions(): Promise<number> {
    const back = await returnWaitingSessionsToOpen(this.prisma, this.log);
    for (const { id } of back) this.realtime.publishSessionCreated(id);
    if (back.length) this.log.log(`brought ${back.length} session(s) with a question waiting back to Open`);
    return back.length;
  }

  /**
   * Whether this process sweeps now: it holds the singleton sweeps' lock (control-plane-leader.ts), or
   * it was built without a leader and is the only reaper there is.
   *
   * Holding the lock since an instant the last sweep did not see is a takeover — from another process,
   * or by this one again after its connection dropped — and a takeover is a start. What this reaper
   * carried in memory (when it started, a refusal of the database it watched) was read by sweeps that
   * may not have been the last ones: the process that held the lock in between may have been killed in
   * the middle of a refusal, or have been cut off from a cell this one never read. So the reaper starts
   * again from the instant the lock was taken, inside STARTUP_GRACE_MS, as a reaper that has just come up
   * does; the grace outlasts a refusal, which holds one sweep. A mass disconnection is not in memory: the
   * sweep that saw it kept it in `runner_mass_disconnect`, whichever process ran it, and the reaper that
   * takes over holds its runners from there (`massDisconnects`).
   */
  private leading(): boolean {
    if (!this.leader) return true;
    const since = this.leader.leadingSince();
    if (since === null) return false;
    if (since !== this.ledSince) {
      this.ledSince = since;
      this.startedAt = since;
      this.databaseRefusedWorkLastSweep = false;
    }
    return true;
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.purgeTimer) clearInterval(this.purgeTimer);
  }

  /**
   * Permanently delete sessions that have sat in Trash (deletedAt) past the retention
   * window. The DB-level ON DELETE CASCADE drops each session's events, turns, tool calls,
   * usage, approvals, diff and session-scoped attachments along with it. This is the only
   * path that actually removes session data — soft-delete just hides it.
   *
   * A session holding a file somebody pinned or evidence cites waits in Trash until that stops, with everything else in it
   * (docs/drive-design.md §2.8): the row would go with the session, and nobody asked for that. A person who empties
   * Trash by hand (`SessionsService.purge`) is asking for exactly that, and gets it.
   */
  private async purgeTrash(tick?: LoopTick): Promise<void> {
    const cutoff = new Date(Date.now() - TRASH_RETENTION_MS);
    const where = { deletedAt: { lt: cutoff }, attachments: { none: keepsSessionInTrash() } };
    // Whose sessions go: their files go with them, and each account's stored usage is flagged for it
    // (drive/drive-usage-sql.ts).
    const owners = await this.prisma.session.findMany({ where, select: { ownerId: true }, distinct: ['ownerId'] });
    const res = await this.prisma.session.deleteMany({ where });
    tick?.handled(res.count);
    await flagDriveUsage(this.prisma, owners.map((session) => session.ownerId));
    if (res.count > 0) {
      this.log.log(`purged ${res.count} trashed session(s) past ${TRASH_RETENTION_DAYS}-day retention`);
    }
  }

  /**
   * Delete the runner link revocations older than a connection token's lifetime (migration 0443):
   * every token minted with those credentials has expired, so they can refuse nothing. Runs whether
   * or not the link is configured, because the trigger that writes them runs either way.
   */
  private async purgeLapsedLinkRevocations(tick?: LoopTick): Promise<void> {
    const cutoff = new Date(Date.now() - RUNNER_LINK_REVOCATION_WINDOW_MS);
    const { count } = await this.prisma.runnerLinkRevocation.deleteMany({ where: { revokedAt: { lt: cutoff } } });
    tick?.handled(count);
  }

  /**
   * Delete the rows of apiserver processes last seen more than a day ago (migration 0449): every running
   * process writes its own every ten seconds, so these are processes that have gone, long past any hold
   * they could put on the reaping (`silenceHold`).
   */
  private async purgeGoneProcesses(tick?: LoopTick): Promise<void> {
    const cutoff = new Date(Date.now() - GONE_PROCESS_RETENTION_MS);
    const { count } = await this.prisma.apiserverProcess.deleteMany({ where: { seenAt: { lt: cutoff } } });
    tick?.handled(count);
  }

  /**
   * Delete the mass disconnections that can hold nothing any more (migration 0450): every runner whose last beat falls
   * in one has been silent for longer than MASS_DISCONNECT_HOLD_MS, or has been heard again. Sweeps read none of them.
   */
  private async purgeLapsedMassDisconnects(tick?: LoopTick): Promise<void> {
    const cutoff = new Date(Date.now() - MASS_DISCONNECT_HOLD_MS);
    const { count } = await this.prisma.runnerMassDisconnect.deleteMany({ where: { lostTo: { lt: cutoff } } });
    tick?.handled(count);
  }

  /**
   * Every held session the sweep judges, a page of SWEEP_PAGE at a time: their ids in one statement, then each page's rows
   * with their task and runner. Prisma lets one PostgreSQL statement bind 32,766 values (P2029) and does not split every
   * relation load to fit: read in one, a runner's presence was a statement binding every distinct assigned runner, so past
   * ~32,765 of them every sweep failed and nothing was reaped (the 2026-11-30 runner-link load test;
   * reaper-sweep-scale.pg.spec.ts). A page binds its ids, and each relation load at most a few times its size.
   *
   * Each row is judged by the same rules against the sweep's one `now`, as the single read's rows were; a page is only
   * read later. A session released before its page is read is not held any more and is not read, as the next sweep's read
   * would not read it; one whose task a page before it changed is judged on that task as it now stands.
   */
  private async *heldSessions() {
    // A LANDING row is platform-driven and has no runner: it must never read as a dropped run,
    // be force-finalized or be armed for a retry (§2.9 LS6).
    const where = { ...heldFilter(), sessionKind: 'CONVERSATION' };
    const ids = (await this.prisma.session.findMany({ where, select: { id: true } })).map((s) => s.id);
    for (let i = 0; i < ids.length; i += SWEEP_PAGE) {
      yield* await this.prisma.session.findMany({
        where: { ...where, id: { in: ids.slice(i, i + SWEEP_PAGE) } },
        select: {
          id: true,
          taskId: true,
          assignedRunnerId: true,
          // Where the turn stands for the runner (sessions/session-turn-state.ts).
          ...TURN_STATE_SELECT,
          provider: true,
          providerBuiltin: true,
          engine: true,
          ownerId: true,
          runtimeSessionId: true,
          lastTurnAt: true,
          // The claim of the current run: presence as much as a heartbeat (runnerLooksOffline).
          runClaimedAt: true,
          cancelRequestedAt: true,
          endReason: true,
          // The failure a held session's last turn reported under the new runner protocol, whose release never came:
          // the cancel-grace branch keeps it (SESSION_RELEASE_V1).
          lastTurnOutcome: true,
          // And, for that hold, what its task is told: the failure's words, and whether a retry was armed for it.
          error: true,
          retryAt: true,
          // §13.6 SU6: whether this run is DOING the task's work or looking at it. Only the first
          // follows the task's lifecycle; see `shouldEndTerminalTask`.
          startsTaskWork: true,
          // `autoRunWhenReady` is read for the offline branch of `sweep`: it is the column every
          // auto-run candidate scan requires, so it is the column that says whether the retry
          // this reaper stands aside for exists at all.
          task: { select: { status: true, autoRunWhenReady: true } },
          assignedRunner: { select: RUNNER_LIVENESS },
          // What is executing outside a turn, for an idle-looking session whose runner is lost (settleLostWork).
          engineTurnActive: true,
          runningSubagents: true,
          runningBgJobs: true,
        },
      });
    }
  }

  private async sweep(tick?: LoopTick): Promise<void> {
    const now = Date.now();
    const sessions = this.heldSessions();
    // Whether THIS sweep has watched the database refuse a unit of work; see the field above for
    // why the answer outlives the sweep. Read together with it, so a refusal fences the rest of
    // this sweep as well as the next one.
    let databaseRefusedWork = false;
    const heartbeatEvidenceIsDisqualified = () =>
      databaseRefusedWork || this.databaseRefusedWorkLastSweep;
    // The cell, read for a mass disconnection at every sweep past the startup grace, whatever the sweep finds to reap, and
    // any it shows kept (`massDisconnects`). A reading the database refused holds every silence this sweep, and fences the
    // next sweep like any other refusal.
    let disconnects: MassDisconnect[] = [];
    let cellUnread: string | null = null;
    let cellRefused = false;
    if (!this.inStartupGrace(now)) {
      try {
        disconnects = await this.massDisconnects(now);
      } catch (e) {
        cellRefused = classifyTransactionFault(e).family === 'RESOURCE';
        cellUnread = `the cell's presence could not be read (${(e as Error).message})`;
      }
    }
    // Whether runner silence is evidence at all this sweep (`silenceHold`). Asked once, and only when
    // some session would be reaped for it: most sweeps find none. A reading the database refused is a
    // hold too, and fences the next sweep like any other refusal.
    let hold: Promise<string | null> | undefined;
    const silenceHeld = () => (hold ??= this.silenceHold(now).catch((e: unknown) => {
      if (classifyTransactionFault(e).family === 'RESOURCE') databaseRefusedWork = true;
      return `the other apiserver processes could not be read (${(e as Error).message})`;
    }));
    // The sessions not reaped for their runner's silence, by why: logged once for the sweep, below.
    const held = new Map<string, string[]>();
    for await (const s of sessions) {
      tick?.handled(1);
      try {
        const turn = turnStateOf(s);
        const offline = runnerLooksOffline(s.assignedRunner, now, s.runClaimedAt);
        // A runner that hasn't honored a cancel/end in time is wedged. Handle this
        // before ordinary offline liveness so a graceful end remains graceful even if
        // the runner disappeared while tearing down.
        const cancelAt = s.cancelRequestedAt?.getTime() ?? 0;
        if (cancelAt && now - cancelAt > CANCEL_GRACE_MS) {
          const graceful = gracefulEndStatus(s.endReason);
          // A session still queued never reached a runner: no work could have failed, and
          // there is no process that could have honored the cancel. It settles CANCELLED —
          // the same terminal state transitionEnd gives a cancel that lands while the
          // session is still queued — rather than FAILED with a "not honored" error blaming
          // a runner that was never handed it.
          const queued = !graceful && turn === 'QUEUED';
          const status = graceful ?? (queued ? RunStatus.CANCELLED : undefined);
          // The hold a failed turn leaves under the new runner protocol (SESSION_RELEASE_V1), whose release never
          // came: no end asked, and its failure already on the turn and copied to last_turn_outcome.
          const failedTurnHeld = !status && turn === 'IN_FLIGHT' && s.endReason == null
            && s.lastTurnOutcome === 'FAILED';
          await this.forceFinalize(
            s.id,
            s.assignedRunnerId,
            s.taskId,
            graceful
              ? `${s.endReason} end not honored`
              : queued
                ? 'cancelled while queued'
                : 'cancel not honored',
            {
              ...(status ? { status } : {}),
              expectedTurnStates: [turn],
              // An end somebody asked for settles as asked (a graceful end, or a cancel that found the session
              // still queued). Not honoured, it is released FAILED (forceFinalize's default), with end_reason kept
              // as asked.
              // Not honoured, the end still is one somebody asked for: the turn it cut off ends CANCELLED, and nothing
              // records a failure (design §12.1 W7). Only a session with a turn in flight had one: idle, none was.
              // Except the hold a failed turn leaves under the new runner protocol (SESSION_RELEASE_V1): no end asked,
              // the queue drained, and its failure already on the turn and copied to last_turn_outcome. Its release
              // never came; released here, it reads as the failure it is, as the old protocol's would have.
              ...(!status && turn === 'IN_FLIGHT' && !failedTurnHeld
                ? { carryingTurn: { outcome: 'CANCELLED' as const, orLatest: false } }
                : {}),
              // Its task is told what the release would have told it (the old protocol's failed turn): FAILED with
              // the run-failure comment, or, with a retry armed, nothing yet.
              ...(failedTurnHeld
                ? (s.retryAt == null
                  ? { resetTaskTo: TaskStatus.FAILED, taskFailure: 'RUN_FAILED' as const, failureDetail: s.error ?? undefined }
                  : { keepTask: true })
                : {}),
              // And the session keeps the failure's own words, which its turn report wrote, as the release it stands
              // in for would have: "cancel not honored" is this sweep's reason, not what failed (step 6.2's walk).
              ...(failedTurnHeld ? { keepError: true } : {}),
            },
          );
          continue;
        }
        // A cancel/end still inside its grace window gets the same chance to settle
        // cleanly even if the runner heartbeat has just gone stale. Once the grace
        // expires the branch above applies the intended (including graceful) outcome.
        if (cancelAt) continue;
        const taskEndReason =
          s.task?.status === TaskStatus.DONE
            ? SessionEndReason.TASK_DONE
            : s.task?.status === TaskStatus.CANCELLED
              ? SessionEndReason.TASK_CANCELLED
              : null;
        // §13.6 SU6: only a run that is DOING the task's work follows the task's lifecycle.
        //
        // A salvage session — `startsTaskWork = false`, which is what an explicit session_create
        // against a task writes — is somebody reading a run that already happened. Migration 0130
        // permits exactly that against a retired (and therefore CANCELLED or FAILED) task, and
        // ending it here on the next sweep would make the permission worthless: the conversation
        // gets one tick, is closed as TASK_CANCELLED, and the categorical revive rule then refuses
        // to bring it back. A window that closes itself is not a window.
        const shouldEndTerminalTask = turn === null && taskEndReason !== null && s.startsTaskWork;
        if (offline && !shouldEndTerminalTask) {
          // A turn in flight cannot survive losing its runner. A parked or abandoned session
          // consumes no slot and remains resumable; its next message simply waits queued
          // until this runner is online.
          if (turn === 'IN_FLIGHT') {
            // "Offline" is read off the ABSENCE of a heartbeat write, so it is only a fact about
            // the runner while the writes this control plane takes were landing. Once they were
            // not, the silence is as likely to be ours; leave the session for a sweep that can
            // tell the difference. Named in the log, because the whole reason this exists is that
            // `runner offline` sent the 2026-09-15 investigation to the machines.
            if (heartbeatEvidenceIsDisqualified()) {
              this.log.warn(
                `not reaping ${s.id}: this control plane could not reach its own database within ` +
                  `the window its ${RUNNER_REAP_AFTER_MS}ms of runner silence was read from`,
              );
              continue;
            }
            // The same rule, widened to the rest of what makes silence ours: just started, heartbeat
            // writes failing (`silenceHold`) or the cell unread, which hold every silence; or a mass
            // disconnection this runner lost contact in, which holds its own (`massDisconnectOf`). A
            // runner that signed off said so itself, which is no silence, and is reaped as it always was.
            if (offlineFromSilence(s.assignedRunner)) {
              const disconnect = massDisconnectOf(disconnects, s.assignedRunner, now);
              const why = (await silenceHeld()) ?? cellUnread ?? (disconnect ? heldFor(disconnect) : null);
              if (why) {
                held.set(why, [...(held.get(why) ?? []), s.id]);
                continue;
              }
            }
            // A plain conversation whose runner has only gone quiet is not finalized (unreachable-conversation.ts): its
            // turn goes on on the machine and keeps its slot there, and it reads "Runner unreachable" from presence.
            // What waits behind that turn bounces at its deadline instead, so nothing waits for the runner forever.
            if (keptThroughRunnerSilence(s)) {
              await this.bounceQueuedTurns(s.id, s.assignedRunnerId);
              continue;
            }
            const holdForRunner = heldForItsRunner(s);
            await this.forceFinalize(s.id, s.assignedRunnerId, s.taskId, 'runner offline', {
              expectedTurnStates: ['IN_FLIGHT'],
              onlyIfNotCancelling: true,
              // The verdict above came from ONE snapshot taken at the top of this sweep, and this
              // write happens a transaction-per-session later. Re-ask inside the transaction.
              requireRunnerStillOffline: true,
              // Losing the runner says nothing about the work — the same message succeeds on a plain
              // re-send — so this is the one finalize here that auto-retry can undo by itself, and it
              // arms one on THIS session. Arming is also the outcome that keeps the work: auto-retry
              // resumes this session, and the runner keys a checkout by session id
              // (runner-go/worktree.go), so it re-attaches the same worktree on the same branch; a
              // fresh dispatch is a new session id, and therefore a new worktree and a new branch,
              // with the uncommitted work left behind in the old one.
              //
              // Two retries of one task are the hazard, and which retries is decided here, by whether
              // anything else would. All three auto-run candidate scans require
              // `t.auto_run_when_ready = true` (tasks.service.ts AUTO_RUN_READY_SQL,
              // PROJECT_INDEPENDENT_READY_SQL, AUTO_RUN_RETRY_CANDIDATE_SQL), as does the instant edge
              // that dispatches a dependent when its prerequisite completes, so:
              //
              //  - A task that auto-runs has its scheduler too. Its run on a runner that has only gone
              //    quiet is HELD rather than released (heldForItsRunner, sessions/lost-runner-run.ts):
              //    it keeps the task's one execution claim — `session_task_execution_claim_idx_finished_at`
              //    (migration 1426), a partial UNIQUE index on `session(task_id)` over the sessions not
              //    released — and every scheduler scan stands aside, since each asks that no held
              //    session hold the task. The scheduler moves only once this retry is spent or turned
              //    off (TasksService.replaceLostRuns, which reads `retry_at` and `retry_claimed_at` as
              //    RUN_RETRY_ARMED), and its replacement releases this run in the transaction that
              //    inserts its own session (releaseLostRun). A resume of this run after that is a revive,
              //    and it loses at the index: a 23505 the transaction classifier calls permanent, refused
              //    as the task already running, so auto-retry takes its ordinary backoff rather than
              //    spinning (realtime/lost-runner-replacement.pg.spec.ts). On a runner that signed off the
              //    run is released and its task reclaimed as before, with nothing armed: the scheduler's
              //    re-dispatch is its one retry.
              //  - A task that does not auto-run is retried by nobody else, so its run is released with
              //    the retry armed on it. It used to be left to a scheduler that would never select it:
              //    two of the four sessions reaped on 2026-09-15 were, one of them holding 88 uncommitted
              //    lines that only a hand-exported patch saved. Should its opt-in flip to true meanwhile,
              //    the scheduler finds a released run with its retry armed or claimed and stands aside
              //    (RUN_RETRY_ARMED, autoRunRetryDecisions); a dispatch that raced past that read meets
              //    the revive at the same index, where whichever writes second loses.
              //  - A plain conversation here is on a runner that signed off — a managed one's OFFLINE is
              //    its manager's record of a stop (the others are kept through the silence above) — and
              //    nothing else retries it either.
              //
              // Neither §13.6 SU6 nor §13.1 AG6 answers any of this; they are about supersession and
              // aggregate parents, and neither looks at who else is running.
              armRetry: !s.taskId || !s.task?.autoRunWhenReady || holdForRunner,
              holdForRunner,
              taskFailure: 'ATTEMPT_LOST_RUNNER_OFFLINE',
              carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'RUNNER_LOST' },
            });
          } else if (isSessionExecuting(s)) {
            // Not a dispatched turn, so not failed — but something was executing on the lost machine: an engine turn of
            // its own, a SubAgent or a runner-hosted job, none of which will report an end (lost-runner-work.ts). Held by
            // exactly what holds the in-flight verdict above, for the same reasons.
            if (heartbeatEvidenceIsDisqualified()) {
              this.log.warn(
                `not settling ${s.id}'s work: this control plane could not reach its own database within ` +
                  `the window its ${RUNNER_REAP_AFTER_MS}ms of runner silence was read from`,
              );
              continue;
            }
            if (offlineFromSilence(s.assignedRunner)) {
              const disconnect = massDisconnectOf(disconnects, s.assignedRunner, now);
              const why = (await silenceHeld()) ?? cellUnread ?? (disconnect ? heldFor(disconnect) : null);
              if (why) {
                held.set(why, [...(held.get(why) ?? []), s.id]);
                continue;
              }
            }
            // Nor are a plain conversation's SubAgents and jobs ended while its runner is only unreachable: they run on
            // that machine, and the runner reports them again when it is back.
            if (keptThroughRunnerSilence(s)) continue;
            await this.settleLostWork(s.id, s.assignedRunnerId);
          }
          continue;
        }
        // The engine the session runs on — its own (Session.engine), not the one its slug reads as:
        // a Codex, Kimi, OpenCode, Antigravity or Harness session on a key or a pool initializes its
        // runtime the same way the built-in one does, and stalls the same way. One nobody can place
        // (its credential gone before an engine was recorded) is not judged here.
        const provider = turn === 'IN_FLIGHT' && !s.runtimeSessionId ? await sessionEngine(this.prisma, s) : null;
        const lastTurn = s.lastTurnAt?.getTime() ?? 0;
        const runtimeStartupGrace =
          provider === AgentProvider.CODEX
            ? CODEX_SHARED_STATE_STARTUP_GRACE_MS
            : provider === AgentProvider.OPENCODE
              ? OPENCODE_STARTUP_GRACE_MS
              : DYNAMIC_RUNTIME_STARTUP_GRACE_MS;
        // Both clocks start no earlier than lastTurnAt and the checkout limit is the longer, so nothing is read before this.
        const startup =
          provider &&
          initializesRuntimeDynamically(provider) &&
          turn === 'IN_FLIGHT' &&
          !s.runtimeSessionId &&
          now - lastTurn > runtimeStartupGrace
            // Not the time a runner restart or Update Now kept the turn waiting, nor the checkout (runtime-startup-clock.ts).
            ? runtimeStartupStage(await readRuntimeStartupFacts(this.prisma, s.id, s.lastTurnAt))
            : null;
        if (provider && startup?.stage === 'checkout' && now - startup.from > CHECKOUT_PREPARATION_LIMIT_MS) {
          const runner = s.assignedRunnerId
            ? await this.prisma.runner.findUnique({
                where: { id: s.assignedRunnerId },
                select: { displayName: true, name: true, hostname: true },
              })
            : null;
          await this.forceFinalize(
            s.id,
            s.assignedRunnerId,
            s.taskId,
            `${machineName(runner ?? {})} did not finish preparing the checkout within 30 minutes, so `
              + `${engineDisplayName(provider)} was never started. Nothing ran.`,
            {
              expectedTurnStates: ['IN_FLIGHT'],
              onlyIfNotCancelling: true,
              taskFailure: 'ATTEMPT_LOST_CHECKOUT_NOT_PREPARED',
              // The run did not come up in time: Orbit's, not the task's (HARNESS).
              carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'ENGINE_START_TIMEOUT' },
              harnessRetry: true,
            },
          );
          continue;
        }
        if (provider && startup?.stage === 'engine' && now - startup.from > runtimeStartupGrace) {
          await this.forceFinalize(
            s.id,
            s.assignedRunnerId,
            s.taskId,
            `${provider} runtime not initialized`,
            {
              expectedTurnStates: ['IN_FLIGHT'],
              onlyIfNotCancelling: true,
              taskFailure: 'ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED',
              carryingTurn: { outcome: 'FAILED', orLatest: false, failureCode: 'RUNTIME_NOT_INITIALIZED' },
              harnessRetry: true,
            },
          );
          continue;
        }
        // Backstop for a task run whose last turn ended in a Claude API error (e.g.
        // content filtering), a failure of the connection to the API, or an expired sign-in:
        // the SDK reports it as a successful turn, so an older runner parks the session
        // and the task stays IN_PROGRESS with nothing watching. (Current runners
        // flag the turn FAILED at the source, so this only catches sessions a stale runner left
        // behind — which outlive a release, since a runner only self-updates at startup.) Finalize
        // FAILED and reclaim the task as FAILED. Task-bound, online, not-being-cancelled only.
        if (turn === null && s.taskId && !s.cancelRequestedAt) {
          const last = await this.prisma.runEvent.findFirst({
            where: { sessionId: s.id, type: RunEventType.ASSISTANT },
            orderBy: { seq: 'desc' },
            select: { payload: true },
          });
          const text = (last?.payload as { text?: string } | null)?.text;
          if (isApiErrorText(text) || isAuthErrorText(text) || isConnectionFailureText(text)) {
            const why = isAuthErrorText(text) ? 'run failed (sign-in expired)' : 'run failed (API error)';
            await this.forceFinalize(s.id, s.assignedRunnerId, s.taskId, why, {
              resetTaskTo: TaskStatus.FAILED,
              failureDetail: text,
              expectedTurnStates: [null],
              onlyIfNotCancelling: true,
              taskFailure: 'REAPED_API_ERROR',
              // Nothing is in flight: the turn the error answered is the latest, and it fails with the reply as its error.
              // An older runner's backstop read from the reply's words, which no code names: recorded unclassified, with
              // the kind the words settle, which the failure's class is read from (sessionFailureReason).
              carryingTurn: { outcome: 'FAILED', orLatest: true, failureCode: UNCLASSIFIED_FAILURE },
              failureKind: isAuthErrorText(text)
                ? RunFailureKind.CREDENTIAL_REFUSED
                : isConnectionFailureText(text) ? RunFailureKind.TRANSPORT : undefined,
            });
            continue;
          }
        }
        // A task-bound runtime has no more work once its task is terminal. This is a
        // business completion, not idle expiry: DONE moves its execution session to
        // Completed, while a cancelled task and ordinary AWAITING_INPUT sessions stay Open.
        // Terminal tasks deliberately reach this point even with an offline runner: the
        // durable end claim starts the cancel grace timer, whose later sweep can finalize
        // without that runner. Ordinary parked sessions still returned above.
        if (shouldEndTerminalTask) {
          await this.endParked(s.id, s.assignedRunnerId, taskEndReason, offline);
        }
      } catch (e) {
        // Isolate per-session failures so one doesn't skip the rest; retried next sweep. A failure
        // that was the DATABASE refusing the work — rather than the data answering — also fences
        // the offline branch above, for this sweep and the next.
        if (classifyTransactionFault(e).family === 'RESOURCE') databaseRefusedWork = true;
        this.log.error(`reap of ${s.id} failed: ${(e as Error).message}`);
      }
    }
    this.databaseRefusedWorkLastSweep = databaseRefusedWork || cellRefused;
    for (const [why, ids] of held) {
      const named = ids.slice(0, 10).join(', ') + (ids.length > 10 ? ` and ${ids.length - 10} more` : '');
      this.log.warn(`not reaping ${ids.length} session(s) whose runner looks offline (${named}): ${why}`);
    }
  }

  /**
   * Settles an idle-looking session whose runner is lost while something was executing in it (lost-runner-work.ts): its
   * sets emptied, its SubAgent and workflow runs ended owing their wakes, and a wake filed for each runner-hosted job it
   * had. The wakes are filed after the commit, through SessionsService, which this module reaches at call time as
   * MergeReceiptService does (RealtimeModule cannot import SessionsModule); the SubAgent and workflow wakes that are not
   * filed here are filed by the wake sweep (ScheduledWakeupWorker).
   */
  private async settleLostWork(sessionId: string, runnerId: string | null): Promise<void> {
    if (!runnerId) return;
    const settled = await withTransactionRetry(
      this.prisma,
      (tx) => settleLostRunnerWork(tx, sessionId, runnerId, new Date(Date.now() - RUNNER_REAP_AFTER_MS), (runner) =>
        runnerLooksOffline(runner, Date.now())),
      loggedRetry(this.log, 'reaper.settleLostWork'),
    );
    if (!settled) return;
    this.log.warn(
      `settled ${sessionId}'s work on lost runner ${runnerId}: ${settled.jobs.length} job(s), ` +
        `${settled.subagentRuns.length} SubAgent run(s), ${settled.workflowRuns.length} workflow run(s)`,
    );
    this.realtime.publishSessionUpdated(sessionId);
    const sessions = this.sessionsForWakes();
    if (!sessions) {
      if (settled.jobs.length > 0) this.log.warn(`no session service here to wake ${sessionId} for its lost job(s)`);
      return;
    }
    for (const job of settled.jobs) {
      try {
        await fileLostJobWake(sessions, settled.ownerId, sessionId, job);
      } catch (error) {
        this.log.warn(`the wake for lost job ${job.jobId} of ${sessionId} was not filed: ${(error as Error).message}`);
      }
    }
    for (const runId of settled.subagentRuns) {
      await fileSubagentWake(this.prisma, sessions, runId).catch((error: unknown) =>
        this.log.warn(`the wake for interrupted SubAgent run ${runId} was not filed yet: ${(error as Error).message}`));
    }
    for (const runId of settled.workflowRuns) {
      await fileWorkflowWake(this.prisma, sessions, runId).catch((error: unknown) =>
        this.log.warn(`the wake for interrupted workflow run ${runId} was not filed yet: ${(error as Error).message}`));
    }
  }

  /**
   * Bounce what waits behind the turn of a conversation whose runner is unreachable (unreachable-conversation.ts): each
   * turn still queued that was sent QUEUED_TURN_BOUNCE_AFTER_MS ago or more is answered unrun. Messages, `!cmd` turns and
   * steers sent with no intent are retired in place, outcome FAILED with RUNNER_UNREACHABLE_BOUNCE_ERROR, which the
   * queued-turn listing shows their sender as not delivered (BOUNCED_TURN_WHERE); a CURRENT_WORK steer gets its
   * failed-delivery receipt (current-work-delivery.ts). What rides
   * on a bounced turn is settled as a withdrawal settles it: a Watch wake dead-lettered, a job's wakes and a due wakeup
   * settled, an exception item kept for its coordinator, a session's request closed UNDELIVERED (RUNNER_UNREACHABLE).
   *
   * The turn the runner was handed is never one of them, and nor is the head of the queue when nothing is leased yet:
   * the claim has already reserved the runner's slot for it, so it is the runner's, as the turn in flight is
   * (SessionsService.interrupt refuses to drop it for the same reason). Re-read under the session lock: still held, a
   * turn in flight, no end asked, the runner still offline.
   */
  private async bounceQueuedTurns(sessionId: string, runnerId: string | null): Promise<void> {
    if (!runnerId) return;
    const bounced = await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { assignedRunnerId: true, cancelRequestedAt: true, ...TURN_STATE_SELECT },
      });
      if (!session || session.assignedRunnerId !== runnerId || session.cancelRequestedAt
        || turnStateOf(session) !== 'IN_FLIGHT') return [];
      const runner = await tx.runner.findUnique({ where: { id: runnerId }, select: RUNNER_LIVENESS });
      if (!runnerLooksOffline(runner, Date.now()) || !keptThroughRunnerSilence({ taskId: null, assignedRunner: runner })) {
        return [];
      }
      const waiting = await tx.conversationTurn.findMany({
        where: { sessionId, kind: { in: ['message', 'shell', 'steer'] }, status: { in: ['PENDING', 'IN_FLIGHT'] } },
        orderBy: { seq: 'asc' },
        select: { id: true, kind: true, status: true, sendIntent: true, createdAt: true },
      });
      const executable = (t: { kind: string }) => t.kind === 'message' || t.kind === 'shell';
      const handed = waiting.some((t) => executable(t) && t.status === 'IN_FLIGHT')
        ? null
        : waiting.find((t) => executable(t) && t.status === 'PENDING')?.id ?? null;
      const due = new Date(Date.now() - QUEUED_TURN_BOUNCE_AFTER_MS);
      const turns = waiting.filter((t) => t.status === 'PENDING' && t.id !== handed && t.createdAt <= due);
      if (turns.length === 0) return [];
      const ids = turns.map((t) => t.id);
      for (const turnId of ids) {
        await deadLetterQueuedWatchWakes(tx, sessionId, { code: 'OBSERVER_RUNNER_UNREACHABLE', turnId });
        await settleUnrunWakeTurns(tx, sessionId, { turnId });
        await returnQueuedTurns(tx, sessionId, { code: 'TURN_WITHDRAWN', turnId });
      }
      await settleUnrunSessionRequests(tx, sessionId, { code: 'RUNNER_UNREACHABLE', turnIds: ids });
      const steers = turns.filter((t) => t.kind === 'steer' && t.sendIntent === 'CURRENT_WORK').map((t) => t.id);
      if (steers.length > 0) {
        await terminalizePendingCurrentWorkSteers(tx, sessionId, {
          turnIds: steers,
          code: RUNNER_UNREACHABLE_BOUNCE_CODE,
          reason: RUNNER_UNREACHABLE_BOUNCE_ERROR,
        });
      }
      const now = new Date();
      await tx.conversationTurn.updateMany({
        where: { sessionId, id: { in: ids.filter((id) => !steers.includes(id)) }, status: 'PENDING' },
        data: {
          status: 'ANSWERED', answeredAt: now, outcome: 'FAILED', error: RUNNER_UNREACHABLE_BOUNCE_ERROR,
          // The turn's failure, never the session's: it was never handed to the runner that went quiet.
          failureCode: 'RUNNER_LOST',
        },
      });
      return ids;
    }, loggedRetry(this.log, 'reaper.bounceQueuedTurns'));
    if (bounced.length === 0) return;
    this.realtime.publishQueuedTurnsChanged(sessionId);
    this.realtime.publishSessionUpdated(sessionId);
    this.log.warn(`bounced ${bounced.length} turn(s) queued to ${sessionId}: its runner ${runnerId} is unreachable`);
  }

  /** SessionsService, resolved when a wake is to be filed: by then every module is loaded. */
  private sessionsForWakes(): Pick<SessionsService, 'createTurn'> | undefined {
    try {
      return this.moduleRef?.get(SessionsService, { strict: false });
    } catch {
      return undefined;
    }
  }

  /** LandingCandidateService, resolved after commit when a reaped session may be POLICY_GATE / LANDING_VERIFIER. */
  private landingCandidatesForReap(): Pick<LandingCandidateService, 'handleSessionEnded'> | undefined {
    try {
      const candidate = this.moduleRef?.get(LandingCandidateService, { strict: false });
      return candidate && typeof candidate.handleSessionEnded === 'function' ? candidate : undefined;
    } catch {
      return undefined;
    }
  }

  /** Whether the reaper started, or took the sweeps over, less than STARTUP_GRACE_MS ago. */
  private inStartupGrace(now: number): boolean {
    return this.startedAt !== null && now - this.startedAt < STARTUP_GRACE_MS;
  }

  /**
   * The mass disconnections that may hold a runner's silence at this sweep: every one a sweep has kept that can still
   * hold (`runner_mass_disconnect`, migration 0450), once this sweep has read the cell and kept, or widened, any it shows
   * (`massDisconnectsIn`).
   *
   * Asked by every sweep past the startup grace, whether or not it finds anything to reap, because what it reads is there
   * for a while only. A runner back within seconds of a disconnection never misses a beat — one gateway node of three
   * stops, and its runners connect through the other two — and by the time the first runner still out crosses the
   * offline line, most of the rest are back: a sweep that counted the runners silent then counted a few, and reaped the
   * runs of the runners still waiting out their reconnection backoff (task C2b, 2026-10-28: 975 in one load test run, 194
   * in another). Each runner's loss outlives its return in `runner_presence.lost_at`, until its next one; the
   * disconnection outlives them all here, for whichever process sweeps next. Not asked inside the grace, which holds every
   * silence anyway, and in which a presence table a crash emptied reads as a cell gone quiet at once.
   */
  private async massDisconnects(now: number): Promise<MassDisconnect[]> {
    if (!this.presence) return [];
    const found = massDisconnectsIn(await this.presence.cellLosses(MASS_SILENCE_WINDOW_MS));
    const rows = await this.prisma.runnerMassDisconnect.findMany({
      where: { lostTo: { gte: new Date(now - MASS_DISCONNECT_HOLD_MS) } },
      orderBy: { lostFrom: 'asc' },
    });
    const kept = rows.map((row) => ({
      id: row.id, from: row.lostFrom.getTime(), to: row.lostTo.getTime(), runners: row.runners, heard: row.heard,
    }));
    for (const span of found) {
      const known = kept.find((k) => k.from <= span.to && span.from <= k.to);
      if (known && known.from <= span.from && span.to <= known.to && span.runners <= known.runners) continue;
      if (known) {
        known.from = Math.min(known.from, span.from);
        known.to = Math.max(known.to, span.to);
        known.runners = Math.max(known.runners, span.runners);
        known.heard = span.heard;
        await this.prisma.runnerMassDisconnect.update({
          where: { id: known.id },
          data: {
            lostFrom: new Date(known.from), lostTo: new Date(known.to), runners: known.runners, heard: known.heard,
            updatedAt: new Date(),
          },
        });
      } else {
        const row = await this.prisma.runnerMassDisconnect.create({
          data: { lostFrom: new Date(span.from), lostTo: new Date(span.to), runners: span.runners, heard: span.heard },
        });
        kept.push({ id: row.id, ...span });
      }
      const d = known ?? span;
      this.log.warn(`${known ? 'a mass disconnection widened' : 'a mass disconnection'}: ${d.runners} of the ${d.heard} `
        + `runners heard from lost contact, last heard between ${new Date(d.from).toISOString()} and `
        + `${new Date(d.to).toISOString()}; their silence is not read as their death until each has been silent for `
        + `${Math.round(MASS_DISCONNECT_HOLD_MS / 1000)}s`);
    }
    return kept;
  }

  /**
   * Why a runner's silence is not evidence that it died, this sweep — or null when it is.
   *
   * "Offline" is read off the ABSENCE of a beat in `runner_presence`, so it says something about the
   * runner only while this control plane could have heard one. The database rule in `sweep`
   * (`databaseRefusedWorkLastSweep`) is one case of that, and a mass disconnection another, which holds
   * the silence of its own runners (`massDisconnects`); these are the rest (docs/runner-link-design.md
   * §6.5), and each holds the offline reaping whole:
   *
   *  - The reaper started less than STARTUP_GRACE_MS ago. The presence table is UNLOGGED, so a crash
   *    or a failover of the primary empties it, and a process that has just come up — after a deploy,
   *    or beside a database that just came back — has not yet had the time to hear every live runner.
   *  - A heartbeat write failed in this process within RUNNER_REAP_AFTER_MS: the beat that would have
   *    answered may be one the database refused, here.
   *  - The same, in another apiserver process (RunnerPresenceService.otherProcesses): the link gateway
   *    spreads beats over every process, so a runner whose beats went to one that could not write them
   *    is silent here. Read from that process's row in `apiserver_process`, which says when a beat it
   *    took last failed. And a process that has stopped writing its row (APISERVER_PROCESS_QUIET_AFTER_MS)
   *    may be failing every beat it takes without being able to say so — its pool exhausted, or the
   *    database out of its reach — so it holds too: for RUNNER_REAP_AFTER_MS past the line whatever it is,
   *    since a process just cut off and one just killed look the same from here; and for as long as
   *    MASS_SILENCE_WINDOW_MS while it is still connected (it still holds its own lock,
   *    control-plane-leader.ts), which a process that has gone does not. Coming back, it says a beat was
   *    lost then, so the runners whose beats it could not write get a whole window to be heard again.
   *
   * None of them is a latch. The grace ends; a failed write ages out; a process that stays quiet stops
   * holding MASS_SILENCE_WINDOW_MS past its line at the latest. Nor is a mass disconnection: a runner of
   * one still silent MASS_DISCONNECT_HOLD_MS after its last beat is reaped like any other. Nothing else
   * here waits on them: a cancel or an end the runner never honored is still finalized, and so is the run
   * of a runner that signed off (`offlineFromSilence`), since neither verdict is read from silence.
   */
  private async silenceHold(now: number): Promise<string | null> {
    const s = (ms: number) => `${Math.round(ms / 1000)}s`;
    if (this.inStartupGrace(now)) {
      return `the reaper started ${s(now - this.startedAt!)} ago, inside its ${s(STARTUP_GRACE_MS)} startup grace`;
    }
    if (!this.presence) return null;
    const lostAt = this.presence.lastBeatNotRecordedAt();
    if (lostAt !== null && now - lostAt <= RUNNER_REAP_AFTER_MS) {
      return `a heartbeat write failed ${s(now - lostAt)} ago, inside the ${s(RUNNER_REAP_AFTER_MS)} runner silence is read from`;
    }
    const others = await this.presence.otherProcesses(MASS_SILENCE_WINDOW_MS);
    const lostElsewhere = others.find((p) => p.beatLostAgoMs !== null && p.beatLostAgoMs <= RUNNER_REAP_AFTER_MS);
    if (lostElsewhere) {
      return `a heartbeat write failed on apiserver process ${lostElsewhere.id.slice(0, 8)} `
        + `${s(lostElsewhere.beatLostAgoMs!)} ago, inside the ${s(RUNNER_REAP_AFTER_MS)} runner silence is read from`;
    }
    const quiet = others.find((p) => {
      const past = p.seenAgoMs - APISERVER_PROCESS_QUIET_AFTER_MS;
      return past >= 0 && (past <= RUNNER_REAP_AFTER_MS || (p.connected && past <= MASS_SILENCE_WINDOW_MS));
    });
    if (quiet) {
      return `apiserver process ${quiet.id.slice(0, 8)} has not reported for ${s(quiet.seenAgoMs)}`
        + `${quiet.connected ? ' though it is still connected' : ''}, so the heartbeats it takes may not be landing`;
    }
    return null;
  }

  /**
   * Finalize a stalled live session, drain queued turns, signal + publish terminal.
   * `status` is FAILED for a genuine breakdown — `reason` is then recorded as the session's
   * error — or the benign terminal state a graceful end would have reached (CANCELLED/
   * SUCCEEDED) when the runner merely never acknowledged that end; there `reason` is only a
   * log/publish detail and no error is written. `resetTaskTo` is how a now-stalled
   * IN_PROGRESS task is reclaimed: OPEN for a retryable end (dead/partitioned runner,
   * unhonored cancel) or FAILED for a genuine run failure. A SUCCEEDED finish leaves the
   * task alone — the workspace owns DONE.
   */
  private async forceFinalize(
    sessionId: string,
    runnerId: string | null,
    taskId: string | null,
    reason: string,
    opts: {
      status?: RunStatus;
      resetTaskTo?: TaskStatus;
      // Detail recorded on the task comment for a genuine failure (resetTaskTo=FAILED);
      // defaults to `reason`. Lets the API-error backstop surface the actual error text.
      failureDetail?: string;
      /** The turn state observed by the sweep; prevents a stale decision finalizing a newer turn. LIVE without it. */
      expectedTurnStates?: ReadonlyArray<TurnState | null>;
      /** Non-cancel decisions must not overwrite an end/cancel that won the race. */
      onlyIfNotCancelling?: boolean;
      /** Re-ask `runnerLooksOffline` inside this transaction before writing. Only the offline
       *  branch sets it: it is the one decision here made about a row OTHER than the session's,
       *  read from a snapshot this write can be a whole sweep younger than. */
      requireRunnerStillOffline?: boolean;
      /** Hand this session to AutoRetryService instead of leaving it for the user to
       *  re-send by hand. Only for a finalize that says nothing about the work itself. */
      armRetry?: boolean;
      /**
       * Keep the session HELD for its runner instead of releasing it (sessions/lost-runner-run.ts): an auto-run task's
       * run whose runner has not signed off. The same write otherwise — its turn failed, its retry armed (with
       * `armRetry`), the queue drained — but no `finished_at` and no `cancel_requested_at`, so it keeps its task's
       * execution claim and parks for the retry; its inbox lease reserved for a claim, and `runner_lost_at` written.
       * Its task is left as it is. Re-asked of the runner read under the lock (`runnerNotSignedOff`); a session the hold
       * cannot be written on (filed away) is released as before.
       */
      holdForRunner?: boolean;
      /**
       * How this attempt ended, for the project's exception item (contract §4.3 D). Present on every
       * branch that ends a run badly — including the two that put the task back in the pool rather
       * than writing FAILED, because an attempt that was lost is still an attempt that failed and
       * the task going quiet is exactly what nobody hears about. Absent for a cancel somebody asked
       * for: that ending says nothing about the work.
       */
      taskFailure?: TaskFailureHow;
      /**
       * How the turn that carries this release ends (design §12.1, `common/carrying-turn.ts`), recorded in this
       * transaction with its error (`failureDetail`, else `reason`), and copied to `last_turn_outcome` in the release's
       * own write. FAILED for a failure, with the code this decision records it with (migration 2324), written on the
       * turn and copied to the session beside the outcome; CANCELLED for the turn an end nobody honoured cut off, asked
       * only of a session with a turn in flight, the one that has such a turn. Absent, no turn outcome is written.
       */
      carryingTurn?:
        | { outcome: 'FAILED'; orLatest: boolean; failureCode: RecordedFailureCode }
        | { outcome: 'CANCELLED'; orLatest: boolean };
      /** What the failure was, where the words the decision read settle it. */
      failureKind?: RunFailureKind;
      /**
       * The failure is Orbit's own and the server is what ended the run (a HARNESS code on `carryingTurn`): it is re-sent
       * once, 30 seconds later, when no engine event is under the turn it cut off (sessions/harness-retry.ts). The
       * server's measurement of "nothing ran", for a run whose runner reported no end; with no turn to read, nothing is
       * armed.
       */
      harnessRetry?: boolean;
      /** Leave the task as it is: a retry armed for the run's failure goes on with it (the new runner protocol's held
       *  failed turn, released by the cancel grace). */
      keepTask?: boolean;
      /** Leave the session's `error` as it is rather than writing `reason` over it: the failure a held failed turn's
       *  report already recorded (the new runner protocol's hold, released by the cancel grace). */
      keepError?: boolean;
    },
  ): Promise<void> {
    const status = opts.status ?? RunStatus.FAILED;
    const failed = status === RunStatus.FAILED;
    // Due immediately (see below), and carried on the published STATUS so that event says the
    // same thing the row does: this end is one the server means to undo, not a settlement.
    let retryAt = null as Date | null;
    const resetTaskTo = opts.resetTaskTo ?? TaskStatus.OPEN;
    // Retried whole. The reaper re-reads the session under its row lock and decides from that read,
    // so a re-run either finds the same stalled run or finds that somebody finished it first.
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      // Before anything is written: is the thing this decision was made ABOUT still true? The
      // sweep's verdict came from one snapshot read at the top of a loop that awaits a transaction
      // per session, so under the database stress that produces "no heartbeat for five minutes" in the
      // first place, this write can be minutes younger than the read that authorised it — and a
      // runner that came back inside that gap was killed by a fact that had expired. The row lock
      // this takes is the session's, not the runner's: a heartbeat committing between this read
      // and the update below still wins the old way, but that window is a statement rather than a
      // sweep, and locking runners against their own heartbeats would be the more expensive bug.
      if (opts.requireRunnerStillOffline) {
        const runner = runnerId
          ? await tx.runner.findUnique({
              where: { id: runnerId },
              select: {
                ...RUNNER_LIVENESS,
                managedRunner: {
                  select: { id: true, desiredState: true, managementState: true, concurrencyCap: true, fencingReceipt: true, nextAttemptAt: true },
                },
              },
            })
          : null;
        if (!runnerLooksOffline(runner, Date.now())) {
          return { ok: false, taskReclaimed: false, currentWorkTerminalized: 0, recanted: true };
        }
        // A proven OOM stop may leave turns for the replacement to reclaim. During that
        // restart, even expired heartbeat evidence must leave those turns for reclaim.
        const mapping = runner?.managedRunner;
        if (mapping?.desiredState === 'RUNNING' && mapping.concurrencyCap !== null && wasOutOfMemoryStop(mapping.fencingReceipt)
          && (
            mapping.managementState === 'REQUESTED' || mapping.managementState === 'WAITING_CAPACITY'
            || mapping.managementState === 'PROVISIONING' || mapping.managementState === 'STARTING'
            || (mapping.managementState === 'FAILED' && mapping.nextAttemptAt !== null)
          )) {
          return { ok: false, taskReclaimed: false, currentWorkTerminalized: 0 };
        }
        // The hold is for a runner that has only gone quiet, asked again of the row read here: one that signed off
        // since is left for the next sweep, which releases it as before.
        if (opts.holdForRunner && !runnerNotSignedOff(runner)) {
          return { ok: false, taskReclaimed: false, currentWorkTerminalized: 0 };
        }
      }
      const carrying = opts.carryingTurn;
      // The hold (sessions/lost-runner-run.ts): the release's write below, less the release. Held, so the run keeps its
      // task's execution claim (migration 1426) and nothing else can start the task's work; parked with no end asked,
      // so the auto-retry sweep may fire the retry armed beside it (auto-retry-eligibility.ts); its inbox lease
      // reserved for a claim, as a revive reserves it, so the engine process that held it is told its lease is lost and
      // the claim that brings the run its next turn takes the lease over; `runner_lost_at` the auto-retry's clock. The
      // engine's own turn and what ran outside the turn went with that process, as at a takeover. Only on a session
      // nobody completed or trashed, as the arm below: one that is is released as before.
      const holdSession = (arm: Date) => tx.session.updateMany({
        where: {
          id: sessionId,
          completedAt: null,
          archivedAt: null,
          deletedAt: null,
          cancelRequestedAt: null,
          AND: [turnStateFilter(opts.expectedTurnStates ?? LIVE)],
          ...claimedLongAgo(Date.now()),
        },
        data: {
          turnState: null,
          error: reason,
          retryAt: arm,
          runnerLostAt: arm,
          ...(carrying ? { lastTurnOutcome: carrying.outcome } : {}),
          ...(carrying?.outcome === 'FAILED' ? { failureCode: carrying.failureCode } : {}),
          inboxLeaseOwner: newTerminalResumeHandoffOwner(),
          engineTurnActive: false,
          ...CLEARED_RUNNING_WORK,
        },
      });
      // One write that ends the session, in at most two attempts: with the retry armed only on a session
      // nobody completed or trashed (that is out of the auto-retry sweep, so an arm written on it could never
      // fire and would only hold its runner awake: sessions/auto-retry-eligibility.ts), and, when that matches
      // nothing, without it. The condition is in the statement, so a complete() cannot land between a read and it.
      const endSession = (arm: Date | null) => tx.session.updateMany({
        where: {
          id: sessionId,
          ...(arm ? { completedAt: null, archivedAt: null, deletedAt: null } : {}),
          ...(opts.onlyIfNotCancelling ? { cancelRequestedAt: null } : {}),
          // Held, in the expected turn state. In an AND list: the filter has an OR of its own, beside the claim's.
          AND: [turnStateFilter(opts.expectedTurnStates ?? LIVE)],
          // The claim half of the re-ask above, on the row this writes: a run claimed inside the
          // window — since the sweep looked, too — is a runner answering.
          ...(opts.requireRunnerStillOffline ? claimedLongAgo(Date.now()) : {}),
        },
        // Set cancelRequestedAt too so the heartbeat cancel-drain tells a runner
        // recovering from a partition to stop (the session is already finalized here).
        data: {
          // A released session holds no turn (plan §2.2).
          turnState: null,
          ...(failed && !opts.keepError ? { error: reason } : {}),
          // Due immediately: AutoRetryService's own sweep is what waits for the runner to
          // come back, so arming for "now" makes the first sweep after this the first check
          // rather than a fixed delay guessing when the runner returns.
          ...(arm ? { retryAt: arm } : {}),
          finishedAt: new Date(),
          // The carrying turn's outcome, copied in the release's own write (design §12.1).
          ...(carrying ? { lastTurnOutcome: carrying.outcome } : {}),
          // And the code a failure was recorded with, beside it (migration 2324).
          ...(carrying?.outcome === 'FAILED' ? { failureCode: carrying.failureCode } : {}),
          ...(opts.failureKind ? { failureKind: opts.failureKind } : {}),
          cancelRequestedAt: new Date(),
          // Every status this writes is terminal, so the run this reaps stops being live here and
          // what it had running goes with it (CLEARED_RUNNING_WORK). A runner that is merely
          // unreachable — the partition this sweep's own comment describes — drains its jobs when
          // it comes back and finds the session closed, and that report is refused for exactly the
          // reason this row is: not OPEN any more.
          ...CLEARED_RUNNING_WORK,
        },
      });
      const arm = new Date();
      // The one retry of a failure of Orbit's own that this sweep ended (`harnessRetry`), or null. Read before the
      // write below, which expects the turn state the sweep saw (`expectedTurnStates`): a completion that moved the
      // turn since makes that write match nothing, and nothing is armed.
      const harnessArm = opts.harnessRetry && carrying?.outcome === 'FAILED' && !opts.armRetry
        ? await harnessRetryOfReapedRun(tx, sessionId, carrying.failureCode, arm)
        : null;
      // The reserved lease is written on a held row, which the engine acquisition guards (common/session-scheduling.ts)
      // exempt only on a revive, so what they ask is declared first. The runner's row in somebody else's hands: the
      // guards would drop the hold, and the run is left for the next sweep rather than ended.
      if (opts.holdForRunner === true && opts.armRetry === true && !(await declareHoldLease(tx, sessionId))) {
        return { ok: false, taskReclaimed: false, currentWorkTerminalized: 0 };
      }
      const held = opts.holdForRunner === true && opts.armRetry === true && (await holdSession(arm)).count > 0;
      const armAt = opts.armRetry ? arm : harnessArm;
      let res = held ? { count: 1 } : armAt ? await endSession(armAt) : { count: 0 };
      retryAt = res.count > 0 ? armAt : null;
      if (res.count === 0) res = await endSession(null);
      if (res.count === 0) return { ok: false, taskReclaimed: false, currentWorkTerminalized: 0 };
      // What the drain below says the run came to: released, in the word its status is; or held for its runner.
      const came = held ? 'held for its runner' : `reaped as ${status}`;
      // The word the released row answers with (sessions/session-legacy-words.ts), for the STATUS event below. The
      // sentences this writes keep the word computed above (plan §3.4).
      const released = await tx.session.findUnique({ where: { id: sessionId }, select: LEGACY_STATUS_SELECT });
      const word = released ? legacySessionStatus(released) : status;
      // The turn that carries it, read under the Session row lock the write above took, before the drain below
      // answers it.
      const carryingTurnId = carrying ? await carryingTurnOf(tx, sessionId, { orLatest: carrying.orLatest }) : null;
      if (carrying && carryingTurnId) {
        if (carrying.outcome === 'FAILED') {
          await recordCarryingTurnOutcome(tx, carryingTurnId, 'FAILED', opts.failureDetail ?? reason, carrying.failureCode);
        } else {
          await recordCarryingTurnOutcome(tx, carryingTurnId, carrying.outcome, opts.failureDetail ?? reason);
        }
      }
      // This finish may be the one a DONE task's identity was waiting for (§10.5 O-L4 3). A hold is no finish.
      const delivered = taskId && !held
        ? await settleDeliveredIdentityAfterFinish(tx, await tx.session.findUnique({
          where: { id: sessionId },
          select: { id: true, ownerId: true, taskId: true, startsTaskWork: true },
        }))
        : null;
      // The engine generation the lost process held is tombstoned, released or held alike: whatever takes the run up
      // next proves it retired before installing its own (a hold's lease is already reserved for that claim).
      await retireSessionInboxGeneration(tx, sessionId, { held });
      const currentWork = await terminalizePendingCurrentWorkSteers(tx, sessionId, {
        includeInFlight: true,
        inFlightOutcome: 'UNCONFIRMED',
        code: CURRENT_WORK_SESSION_REAPED,
        reason:
          `Delivery could not be confirmed because the runner disappeared before acknowledgement; `
          + `the session was ${came}.`,
      });
      const currentWorkTerminalized = currentWork.terminalizedTurnIds.length;
      // A Watch wake still queued goes with the drain below, unrun: its delivery stops reading
      // DELIVERED first (watches/watch-wake-drain.ts).
      await deadLetterQueuedWatchWakes(tx, sessionId, {
        code: 'OBSERVER_SESSION_ENDED',
        ending: `${came}: ${reason}`,
      });
      // And an exception item queued for this conversation (projects/project-open-item.ts). A held run lives on, as an
      // interrupted one does: its coordinator's item stays its coordinator's, for when its next turn ends.
      await returnQueuedTurns(tx, sessionId, held ? { code: 'TURN_INTERRUPTED' } : { code: 'SESSION_ENDED', ending: true });
      // And what rides on session requests: the status write above has already closed what the end
      // closes, so what is left is a run with a retry armed (sessions/session-request.ts) — the turn
      // still in flight included, since the drain below answers it without its engine finishing it.
      await settleUnrunSessionRequests(tx, sessionId, {
        code: 'SESSION_ENDED',
        closesRequests: true,
        retryArmed: retryAt != null,
      });
      // And a wakeup filed onto a `bg-wake:` turn still queued — a tick due while the runner was already
      // dead, before this reap — which the drain below answers unrun: settled by the status written above,
      // held for the retry or dropped, and taken out of its loop's runs (runner-api/wake-turn-withdraw.ts).
      // Left DELIVERED, it would point at a turn no engine was ever handed.
      const droppedWakeups = await settleUnrunWakeTurns(tx, sessionId, { drained: true });
      await tx.conversationTurn.updateMany({
        where: { sessionId, status: { not: 'ANSWERED' } },
        data: { status: 'ANSWERED', answeredAt: new Date() },
      });
      // An Agent check this run was, ended without its verdict (projects/criterion-check-ended.ts).
      const checksSettled = retryAt != null ? [] : await settleChecksOfEndedRun(
        tx,
        { sessionId, taskId },
        `its run was reaped as ${status} (${reason})`,
      );
      // Reclaim a now-stalled IN_PROGRESS task so it stops showing as running. A held run still holds it, and a run
      // with the one retry of an Orbit fault armed goes on in 30 seconds: its task is told nothing yet (`keepTask`).
      const harnessRetryArmed = harnessArm != null && retryAt === harnessArm;
      const taskReclaimed = taskId && status !== RunStatus.SUCCEEDED && !opts.keepTask && !held && !harnessRetryArmed
        ? await reclaimStalledTask(
            tx,
            taskId,
            resetTaskTo,
            opts.taskFailure
              ? { sessionId, how: opts.taskFailure, error: opts.failureDetail ?? reason }
              : undefined,
          )
        : false;
      // For a genuine failure, record it on the task timeline (independent of whether
      // the task was IN_PROGRESS, so a run that never reached IN_PROGRESS is covered).
      if (taskId && failed && resetTaskTo === TaskStatus.FAILED && !held) {
        await postRunFailureComment(tx, taskId, sessionId, opts.failureDetail ?? reason);
      }
      // Unretried genuine reaper failures (e.g. REAPED_API_ERROR, ATTEMPT_LOST_RUNTIME_NOT_INITIALIZED, ATTEMPT_LOST_CHECKOUT_NOT_PREPARED)
      // notify the standalone task's creating session after commit, independent of task status.
      const runFailed = Boolean(
        taskId && failed && !held && retryAt == null
        && (resetTaskTo === TaskStatus.FAILED || opts.taskFailure != null),
      );
      return {
        ok: true,
        word,
        held,
        taskReclaimed,
        runFailed,
        currentWorkTerminalized,
        // Or the WORK_ELSEWHERE item an identity frozen here opened (§12.15 P-M1). The dependents of a
        // task that delivered nothing are released by the 60 s ready sweep, which asks the same predicate.
        identitySettled: delivered === 'IDENTITY_UNKNOWN' || delivered === 'FROZEN',
        droppedWakeups,
        checksSettled,
      };
    }, loggedRetry(this.log, 'reaper.forceFinalize'));
    if (!outcome.ok) {
      if ('recanted' in outcome) {
        this.log.log(`not reaping ${sessionId}: its runner answered again before the write landed`);
      }
      return;
    }
    // The one-shot wakeups this reap dropped with the session it FAILED, retry unarmed: their owner is told,
    // once, now that the drop has committed (contract §4).
    signalDrainedWakeups(this.push, this.log, outcome.droppedWakeups ?? []);
    if ('checksSettled' in outcome) await reprojectAfterSettledChecks(this.prisma, outcome.checksSettled, this.log);
    // The session summary refreshes the task's own running/queued overlay. A reclaimed status also
    // changes prerequisite dependents, whose complete reverse fan-out is not known here; the
    // compatibility helper deliberately emits an explicit resync for that rare abnormal path.
    if (outcome.taskReclaimed && taskId) {
      this.realtime.publishTaskChanged(sessionId, taskId);
      // And the exception item this sweep opened goes to whoever is responsible for it (§4.4 X-D4 1).
      await this.openItems?.deliverForTasks([taskId]);
    }
    if ('runFailed' in outcome && outcome.runFailed && taskId) {
      const sessions = this.sessionsForWakes();
      if (sessions) {
        await deliverRunFailureToCreator(this.prisma, sessions, taskId, sessionId)
          .catch((error) => this.log.warn(
            `task failure of ${taskId} not handed to its creating session: `
            + `${error instanceof Error ? error.message : error}`,
          ));
      }
    }
    // The item a DONE task's unknown identity opened when this finish settled its work (O-T1), or the
    // WORK_ELSEWHERE item its frozen identity opened (§12.15 P-M1).
    if ('identitySettled' in outcome && outcome.identitySettled && taskId) {
      await this.openItems?.deliverForTasks([taskId]);
      // §12.5 W7: a failed landing this session held, handed back by this finish (TURN_FAILED), whatever it names.
      await this.openItems?.offerLandingFixesTo(sessionId);
      // And the project facts the deferred landing held (PROJECT_TASKS_SETTLED / looks-finished),
      // re-derived now that it is decided. The dependents themselves are the 60 s ready sweep's.
      if (this.completionInputs) {
        const settled = await this.prisma.task.findUnique({ where: { id: taskId }, select: { projectId: true } });
        await this.completionInputs.routeSettledWork([settled?.projectId]);
      }
    }
    if (outcome.currentWorkTerminalized > 0) {
      this.realtime.publishQueuedTurnsChanged(sessionId);
    }
    const landingCandidates = this.landingCandidatesForReap();
    if (landingCandidates) {
      await landingCandidates.handleSessionEnded(sessionId, 'REAP').catch((error) => this.log.warn(
        `landing candidate reap hook for ${sessionId} failed: `
        + `${error instanceof Error ? error.message : error}`,
      ));
    }
    // A held run is not ending: nothing is cancelled. Its lease, reserved for a claim, is what tells the engine process
    // that held it to let go, at its next heartbeat (leaseLostSessionIds).
    if (runnerId && !outcome.held) this.realtime.requestCancel(runnerId, sessionId);
    this.realtime.publish(sessionId, {
      seq: Number.MAX_SAFE_INTEGER,
      type: RunEventType.STATUS,
      ts: new Date().toISOString(),
      // `final`: the turn is over, held or released; `retryAt` beside it says the run is not (RunnerApiController's
      // failed turn says the same).
      payload: { status: outcome.word, final: true, reason, ...(retryAt ? { retryAt: retryAt.toISOString() } : {}) },
    });
    const msg = outcome.held
      ? `held session ${sessionId} for its runner ${runnerId} (${reason}), its retry armed`
      : `reaped session ${sessionId} -> ${status} (${reason})`;
    if (failed) this.log.warn(msg);
    else this.log.log(msg);
  }

  /**
   * Gracefully tear down a session parked at AWAITING_INPUT (inbox 'end' turn +
   * cancel). Triggered only when the session's task is already terminal; a DONE task
   * atomically files its execution session in Completed as part of the claim. Ordinary
   * process-idle expiry is runner-local and leaves the Session AWAITING_INPUT.
   */
  private async endParked(
    sessionId: string,
    runnerId: string | null,
    reason: SessionEndReason,
    runnerOffline: boolean,
  ): Promise<void> {
    // Claim the teardown atomically: re-evaluate the trigger at execution time and put
    // the cancelRequestedAt flip + the 'end' turn in ONE transaction so a seq P2002
    // rolls BOTH back (no half-ended, wedged session). Retried next sweep if so. The
    // re-check mirrors sweep() — still parked and its task is terminal — so a turn
    // that arrived since the sweep read doesn't get cut off. The same claim a DONE
    // makes at once for its task's idle work (parked-session-end.ts, §12.15 P-M1);
    // this sweep is the backstop for what that one left.
    // Retried whole, for the same reason as forceFinalize above.
    // R2 (§12.5 W6, W7) and live SubAgents/workflows: leave a DONE task's parked session alone while work is actively
    // executing on its runner (a SubAgent, workflow or engine turn) or while it holds an OPEN landing-fix item with a
    // wake source — it ends at its own park, or on a later sweep, once nothing does — unless its runner is gone, when
    // nothing will.
    const done = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        if (reason === SessionEndReason.TASK_DONE && !runnerOffline
          && (await parkedDoneSessionShouldStayOpen(tx, sessionId))) return false;
        return claimParkedSessionEnd(tx, sessionId, reason);
      },
      loggedRetry(this.log, 'reaper.endParked'),
    );
    if (!done) return;
    if (runnerId) this.realtime.requestCancel(runnerId, sessionId);
    announceParkedSessionEnd(this.realtime, { sessionId, reason });
    if (reason === SessionEndReason.TASK_DONE) {
      // A run filed in Completed with a question still waiting on the owner comes straight back.
      const back = await returnWaitingSessionsToOpen(this.prisma, this.log, { sessionIds: [sessionId] })
        .catch((e: unknown) => {
          this.log.warn(`could not bring session ${sessionId} back to Open: ${(e as Error).message}`);
          return [];
        });
      for (const { id } of back) this.realtime.publishSessionCreated(id);
    }
    this.log.log(`recycling parked session ${sessionId}`);
  }
}

/**
 * What a reaped run's engine wrote under a turn says nothing ran in it: the delivery itself, the runner's and the
 * server's own notes, and the failure. Any other event under the turn (a reply, thinking, a tool call or its result,
 * one this server does not know) is the engine having run, and such a turn is never sent again.
 */
const WRITTEN_WITHOUT_THE_ENGINE: RunEventType[] = [
  RunEventType.USER, RunEventType.USER_DELIVERY, RunEventType.SYSTEM, RunEventType.STATUS, RunEventType.ERROR,
];

/**
 * When a run the reaper ends on a failure of Orbit's own is re-sent (sessions/harness-retry.ts), or null: the server's
 * measurement of "nothing ran" is that no engine event is under the turn the run was on. No such turn is nothing
 * measured, which arms nothing; so does a retry already armed.
 */
async function harnessRetryOfReapedRun(
  tx: Prisma.TransactionClient,
  sessionId: string,
  code: RecordedFailureCode,
  now: Date,
): Promise<Date | null> {
  const session = await tx.session.findUnique({ where: { id: sessionId }, select: { retryAt: true, retryAttempts: true } });
  if (!session || session.retryAt != null) return null;
  // The turn the run was on: in flight, else the queued one its claim was for, which no engine was handed.
  const turnId = await carryingTurnOf(tx, sessionId, { orLatest: false });
  if (!turnId) return null;
  const ran = await tx.runEvent.findFirst({
    where: { sessionId, turnId, type: { notIn: WRITTEN_WITHOUT_THE_ENGINE } },
    select: { id: true },
  });
  return harnessRetryAt({ code, nothingRan: ran === null, attempts: session.retryAttempts }, now);
}
