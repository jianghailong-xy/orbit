import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, ProjectStatus, TaskStatus } from '@prisma/client';
import { type ProjectPauseReason, RunEventType, type UiLanguage, uuidToBase62 } from '@orbit/shared';

import { preferencesHolderOf, WORK_PREFERENCES } from '../auth/work-people';
import { serverTranslator } from '../common/server-locale';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import {
  COORDINATOR_PAUSE_SELECT,
  conversationIsPaused,
  coordinatorEndedKey,
  deliveryRecordOf,
} from './coordinator-evidence-queue';
import { coordinatorLivenessWindowSecondsOf } from './coordinator-health';
import type { StagedLandingTask } from './coordinator-wake';
import { type PendingItem, type PendingReadWithEvidence, readPendingWithEvidence } from './pending-addressees';
import { derivedUuid } from './project-dispatch-identity';
import { LINE_SYNC_DEDUPE_PREFIX, firstHeldTaskId } from './line-sync-hold';
import { conversationIsOver, openItemsBeingRedone, openItemsNoLongerOwed } from './project-open-item';
import { readSealedUncoveredStagedTasks } from './uncovered-staged-tasks';

/**
 * THE ORPHAN SWEEP (docs/evidence-always-has-an-addressee-design.md §4, owner decision D3 = A).
 *
 * The backstop under every path that is meant to tell somebody about a pending item: periodically,
 * each open, unpaused project's pending items are read (`readPendingAddressees`), and every ORPHAN —
 * an item nobody can move, or whose addressee was never told — is reported ONCE:
 *
 *   * to the project's coordinator conversation, as one platform turn, when the project has one and
 *     that conversation has not ended (one that is paused is not written to: what it would be told
 *     waits for it, as everything owed to it does);
 *   * otherwise to the account owner, as one push.
 *
 * "Once" is the ledger (`project_orphan_notice`, migration 0585): one row per (project, orphan key),
 * and the key names the item and the state it is in, so the same orphan in the same state is never
 * reported again, and a state that changes and goes wrong again is a new key. Dependents waiting
 * behind an orphan share its key and are named in its one report. The coordinator's turn is keyed by
 * the same pair, so a sweep cut off between the turn and its ledger row writes the turn's replay,
 * not a second message.
 *
 * Every unanswered latest revision is read on its own as well (`readPendingWithEvidence`), not only
 * as its task's one pending item: an open exception item about the task hides it there, and that is
 * how M2's undecidable revision sat 33 hours with nobody told (2026-11-12, project 34xLkkpjrrFbUzGhsgy7f).
 *
 * NO CLOCK (docs/evidence-undecided-to-coordinator-design.md §4 item 2, owner decisions of
 * 2026-12-03). The notice is all the sweep does about a revision nobody can decide, or that was
 * handed to nobody: whoever was told (the coordinator, the task's run through the shared undecidable
 * path's turn, `tellEvidenceUndecidable`, or the owner by the one push above) moves it. From
 * 2026-11-24 the sweep also opened an owner `EVIDENCE_UNDECIDED` item, with a push, for such a revision
 * still unanswered the project's `exceptionEscalationSeconds` after its first notice; that item is
 * retired (`evidence-undecided.ts`), and nothing here waits for a deadline or counts down.
 *
 * REMINDERS (the same design, §3 D2 and §4 item 4). A decidable revision a live coordinator has read
 * stays HELD by it with no deadline (`coordinatorHolds`), and is no orphan: it has an addressee that
 * was told. So that it is not forgotten there, the sweep writes that conversation a plain-text turn
 * when the revision has been held for the project's window (`exceptionEscalationSeconds`), twice it,
 * four times it, and so on, counted from when the delivery's turn was taken up (its `deliveredAt`):
 * reminder n is due at window × 2^n. One pass writes at most the latest one due, so a wait nobody
 * swept through (a paused project, a paused conversation) is one reminder and not a burst. None is
 * written to a paused conversation (a turn written there disarms its retry), and none once the
 * revision is decided or replaced: the read lists only unanswered latest revisions. The ledger is
 * the same table, key `EVIDENCE_REMIND:<evidenceId>:<n>`, kind EVIDENCE, recipient COORDINATOR, and
 * the turn is keyed from it, written before the row: a sweep cut off between the two replays that
 * turn rather than writing a second one.
 *
 * WHEN THE COORDINATOR HAS ENDED (the same design, §3 D1 and §4 item 5). In a project that has been
 * started, a revision waits for the project's coordinator even when that conversation is
 * over — ended by a person, completed, filed (`coordinatorHolds`, WHEN THE COORDINATOR HAS ENDED). A
 * conversation that is over is not written to, and waiting for it in silence is how a project stops
 * with nobody told, so the sweep PAUSES the project (`paused_reason` `COORDINATOR_ENDED`,
 * `project-pause.ts`) and tells its owner with one push, once per coordinator conversation: the
 * ledger row is keyed `COORDINATOR_ENDED:<sessionId>` (kind EVIDENCE, recipient OWNER, the waiting
 * revision's task) and written with the pause in one transaction, under the project lock. A project
 * paused here is this pass's whole report; its other orphans are not reported while it is paused,
 * as no paused project's are.
 *
 * The pause LIFTS by itself. A sweep skips paused projects, so the lift is a read of its own: every
 * project paused with this reason whose coordinator conversation is no longer over — the owner wrote
 * to the ended one and revived it, or the project was given a new one (Replace, the hand-over after
 * Trash, an agent's `project_ensure_coordinator`) — has the pause cleared, by a statement that names
 * the reason, so a pause the owner made their own is never lifted here. The evidence queue hands the
 * coordinator what waited (`CoordinatorEvidenceQueueService`); it does not wait for the lift. The
 * owner's Resume project lifts the pause too, without a coordinator: the revision is then their
 * evidence card, and the ledger row keeps the same conversation from pausing the project again.
 */

/** How often the sweep runs; the reconcile tick it rides is a minute. */
export const ORPHAN_SWEEP_INTERVAL_MS = 5 * 60_000;

export interface OrphanReport {
  projectId: string;
  orphanKey: string;
  recipient: 'COORDINATOR' | 'OWNER';
  sessionId: string | null;
  /** The orphan the report is about, and the tasks waiting behind it. */
  taskIds: string[];
}

function describe(item: PendingItem): string {
  if (item.addressee === null) return 'Nobody can move it now.';
  if (item.addressee.kind === 'COORDINATOR') return 'It is the coordinator\'s to move, and it was never handed to the coordinator.';
  if (item.addressee.kind === 'RUN') {
    return `It is for the task's running session ${uuidToBase62(item.addressee.sessionId!)} to move, and that session was never told.`;
  }
  return 'It was never put in front of the one who can move it.';
}

/** The one message an orphan is reported in, with the tasks waiting behind it. */
export function orphanMessage(root: PendingItem, waiting: readonly PendingItem[]): string {
  const behind = waiting.length === 0
    ? ''
    : `\nWaiting behind it: ${waiting.map((item) => `“${item.title}” (${uuidToBase62(item.taskId)})`).join(', ')}.`;
  return (
    `[Nobody has this: a pending item of task “${root.title}”]\n\n`
    + `${root.detail}\n${describe(root)}${behind}\n`
    + `What would move it: ${root.needed}\n\n`
    + 'This is the orphan sweep\'s one notice about this item in this state: it is not repeated while nothing changes, '
    + 'and it starts no clock. Go by the state you read now; it may have moved since this was written.'
  );
}

/** The pause the sweep writes over an ended coordinator, and the only one it lifts. */
const COORDINATOR_ENDED = 'COORDINATOR_ENDED' satisfies ProjectPauseReason;

/** The one push that tells the owner their project was paused over an ended coordinator. */
export function coordinatorEndedPush(
  projectTitle: string,
  waiting: 'EVIDENCE' | 'EXCEPTION_ITEM' = 'EVIDENCE',
  locale: UiLanguage = 'en',
): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  return {
    title: t('server.pushOrphanCoordinatorEndedTitle', { projectTitle }),
    body: waiting === 'EXCEPTION_ITEM'
      ? t('server.pushOrphanCoordinatorEndedException')
      : t('server.pushOrphanCoordinatorEndedEvidence'),
  };
}

/** The ledger key of reminder `n` (0, 1, 2, …) about one evidence revision. */
export function evidenceReminderKey(evidenceId: string, n: number): string {
  return `EVIDENCE_REMIND:${evidenceId}:${n}`;
}

/** Prefix of ledger keys for unacted `LANDING_WORK_READY` stall reminders. */
export const LANDING_WORK_READY_REMINDER_PREFIX = 'LANDING_WORK_READY_REMIND:';

/** The ledger key of reminder `n` (0, 1, 2, …) about an unacted `LANDING_WORK_READY` wake. */
export function landingWorkReadyReminderKey(wakeId: string, n: number): string {
  return `${LANDING_WORK_READY_REMINDER_PREFIX}${wakeId}:${n}`;
}

/**
 * The latest reminder due for a delivery taken up at `takenAt`: the largest n with
 * window × 2^n elapsed at `readAt`, or null inside the first window.
 */
export function evidenceReminderDue(takenAt: Date, windowSeconds: number, readAt: Date): number | null {
  const elapsed = readAt.getTime() - takenAt.getTime();
  let due = windowSeconds * 1_000;
  if (due <= 0 || elapsed < due) return null;
  let n = 0;
  while (elapsed >= due * 2) {
    due *= 2;
    n += 1;
  }
  return n;
}

/** The plain-text turn that reminds a coordinator of a revision it holds. */
export function evidenceReminderMessage(
  task: { id: string; title: string },
  revision: string,
  takenAt: Date,
  n: number,
): string {
  const taskId = uuidToBase62(task.id);
  return (
    `[Reminder ${n + 1}: completion evidence you hold has no decision yet]\n\n`
    + `Revision ${revision} of the completion evidence of task “${task.title}” (${taskId}) was handed to you, `
    + `and you took it up at ${takenAt.toISOString()}. Nobody has decided it.\n`
    + 'It stays yours with no deadline: no timer hands it to the account owner. '
    + `Read it with task_evidence_list (taskId: ${taskId}) and decide it with task_evidence_decide `
    + `(taskId: ${taskId}, evidenceRevision: "${revision}"): CONFIRM if it proves the criterion it quotes, or `
    + 'SEND_BACK with a note saying what the next revision has to prove. A question that really needs the '
    + 'account owner’s call is asked separately with ask_owner.\n\n'
    + 'Orbit reminds you again each time this wait doubles, and stops once the revision is decided or replaced '
    + 'by a newer one. Go by the state you read now; it may have moved since this was written.'
  );
}

/** The plain-text turn that reminds a coordinator of an unacted `LANDING_WORK_READY` wake. */
export function landingWorkReadyReminderMessage(
  project: { id: string; title: string },
  staged: ReadonlyArray<StagedLandingTask>,
  takenAt: Date,
  n: number,
): string {
  const projectId = uuidToBase62(project.id);
  const taskIds = staged.map((entry) => uuidToBase62(entry.taskId));
  const count = staged.length;
  const stagedBlock = staged.map((entry) => {
    const id = uuidToBase62(entry.taskId);
    const title = entry.title.trim() ? ` “${entry.title.trim()}”` : '';
    const shortSha = entry.sha ? ` (${entry.sha.slice(0, 10)})` : '';
    return `- ${id}${title}${shortSha}`;
  }).join('\n');
  return (
    `[Reminder ${n + 1}: staged code work is still waiting for a landing candidate]\n\n`
    + `Project “${project.title}” (${projectId}) still has `
    + `${count === 1 ? '1 uncovered staged task' : `${count} uncovered staged tasks`} `
    + `with no live landing candidate since you took up the LANDING_WORK_READY wake at ${takenAt.toISOString()}:\n`
    + `${stagedBlock}\n\n`
    + 'It stays yours with no deadline: no timer escalates this to the account owner. '
    + `Check project_landing_get (projectId: ${projectId}) and task_list (projectId: ${projectId}), `
    + `and submit a landing candidate with landing_submit_candidate `
    + `(projectId: ${projectId}, taskIds: [${taskIds.join(', ')}]) when ready.\n\n`
    + 'Orbit reminds you again each time this wait doubles, and stops once a live landing candidate '
    + 'covers the staged work or the project is no longer open. Go by the state you read now; it may '
    + 'have moved since this was written.'
  );
}

@Injectable()
export class ProjectOrphanSweepService {
  private readonly logger = new Logger(ProjectOrphanSweepService.name);
  private lastSweepAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    @Optional() private readonly push?: PushService,
    /** A pause written or lifted here changes the project's row on every client, so its readers re-read. */
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  /** The reconcile tick's call: a sweep at most every `ORPHAN_SWEEP_INTERVAL_MS`. Never rejects. */
  async tick(now: Date = new Date()): Promise<void> {
    if (now.getTime() - this.lastSweepAt < ORPHAN_SWEEP_INTERVAL_MS) return;
    this.lastSweepAt = now.getTime();
    try {
      await this.sweep(now);
    } catch (error) {
      this.logger.error(`orphan sweep failed: ${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * Every open, unpaused project with an unfinished task — after the pauses written over an ended
   * coordinator are lifted where the coordinator is back, so a project lifted now is swept now.
   */
  async sweep(readAt: Date = new Date()): Promise<OrphanReport[]> {
    try {
      await this.liftEndedCoordinatorPauses();
    } catch (error) {
      this.logger.warn(`lifting pauses over ended coordinators failed: ${error instanceof Error ? error.message : error}`);
    }
    const projects = await this.prisma.project.findMany({
      where: {
        status: ProjectStatus.OPEN,
        pausedAt: null,
        OR: [
          { tasks: { some: { status: { in: [TaskStatus.OPEN, TaskStatus.IN_PROGRESS, TaskStatus.FAILED] } } } },
          { openItems: { some: { state: 'OPEN', assignee: 'COORDINATOR' } } },
          { coordinatorWakes: { some: { event: 'LANDING_WORK_READY', status: 'DELIVERED' } } },
        ],
      },
      select: { id: true, ownerId: true },
      orderBy: { id: 'asc' },
    });
    const reports: OrphanReport[] = [];
    for (const project of projects) {
      try {
        reports.push(...await this.sweepProject(project.ownerId, project.id, readAt));
      } catch (error) {
        this.logger.warn(`orphan sweep of project ${project.id} failed: ${error instanceof Error ? error.message : error}`);
      }
    }
    return reports;
  }

  /**
   * One project's orphans, each reported unless it already was, and the reminders due about evidence
   * its coordinator holds. Returns the reports and reminders written now. A project with evidence
   * waiting for a coordinator conversation that is over is paused instead, and that is its report.
   */
  async sweepProject(ownerId: string, projectId: string, readAt: Date = new Date()): Promise<OrphanReport[]> {
    const pending = await readPendingWithEvidence(this.prisma, ownerId, projectId, readAt);
    if (!pending) return [];
    const paused = await this.pauseForEndedCoordinator(ownerId, projectId, pending);
    if (paused) return paused;
    return [
      ...await this.reportOrphans(ownerId, projectId, pending),
      ...await this.remindHeld(ownerId, projectId, pending, readAt),
      ...await this.remindUnactedLandingWorkReady(ownerId, projectId, readAt),
    ];
  }

  /**
   * The header's WHEN THE COORDINATOR HAS ENDED: pause a started project whose coordinator
   * conversation is over while evidence waits for it, and tell its owner, once per conversation.
   *
   * Null when no revision waits for an ended coordinator, and the ordinary sweep goes on. Otherwise
   * the report of the pause written now, or none when this pass wrote nothing: another replica
   * paused it first, or the rows moved between the read and the lock — which the next pass reads.
   */
  private async pauseForEndedCoordinator(
    ownerId: string,
    projectId: string,
    pending: PendingReadWithEvidence,
  ): Promise<OrphanReport[] | null> {
    const waitingEvidence = pending.evidence.filter((one) => one.waitsFor !== null);
    const waitingExceptions = pending.read.items.filter(
      (one) => one.kind === 'EXCEPTION_ITEM' && one.addresseeAbsentReason === 'COORDINATOR_ENDED',
    );
    let fallbackExceptionTaskId: string | null = null;
    if (waitingEvidence.length === 0 && waitingExceptions.length === 0) {
      // Also catch coordinator exception items on DONE tasks (e.g. DELIVERY_REVIEW,
      // LANDING_UNOBSERVED) and the line-sync item, which `readPendingWithEvidence` skips because its task population is
      // unfinished tasks only.
      const candidates = await this.prisma.projectOpenItem.findMany({
        where: {
          projectId, ownerId, state: 'OPEN', assignee: 'COORDINATOR',
          OR: [{ taskId: { not: null } }, { dedupeKey: { startsWith: LINE_SYNC_DEDUPE_PREFIX } }],
        },
        select: { id: true, taskId: true, payload: true },
        orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
      });
      if (candidates.length === 0) return null;
      const gone = await openItemsNoLongerOwed(this.prisma, candidates.map((item) => item.id));
      const redone = await openItemsBeingRedone(this.prisma, candidates.map((item) => item.id));
      // A line-sync item is about the project branch and names no task: the first landing it holds stands for it.
      fallbackExceptionTaskId = candidates
        .filter((item) => !gone.has(item.id) && !redone.has(item.id))
        .map((item) => item.taskId ?? firstHeldTaskId(item.payload))
        .find((taskId) => taskId !== null) ?? null;
      if (!fallbackExceptionTaskId) return null;
    }
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ownerId },
      select: {
        title: true,
        startedAt: true,
        coordinatorSession: { select: { id: true, ...COORDINATOR_PAUSE_SELECT } },
      },
    });
    const coordinator = project?.coordinatorSession;
    if (!project || project.startedAt === null || !coordinator) return null;
    if (!conversationIsOver(coordinator)) return null;
    // The waiting evidence revision or coordinator exception item that has waited longest names
    // the pause: the ledger row carries its task and kind.
    const [evidenceTrigger] = waitingEvidence
      .filter((one) => one.waitsFor === coordinator.id)
      .sort((left, right) => left.item.since.getTime() - right.item.since.getTime()
        || left.item.taskId.localeCompare(right.item.taskId));
    const [exceptionTrigger] = waitingExceptions
      .sort((left, right) => left.since.getTime() - right.since.getTime()
        || left.taskId.localeCompare(right.taskId));
    const triggerKind: 'EVIDENCE' | 'EXCEPTION_ITEM' | null =
      evidenceTrigger ? 'EVIDENCE'
        : (exceptionTrigger || fallbackExceptionTaskId) ? 'EXCEPTION_ITEM'
          : null;
    const taskId = evidenceTrigger?.item.taskId ?? exceptionTrigger?.taskId ?? fallbackExceptionTaskId;
    if (!triggerKind || !taskId) return null;

    const orphanKey = coordinatorEndedKey(coordinator.id);
    const paused = await withTransactionRetry(this.prisma, async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{
        startedAt: Date | null;
        pausedAt: Date | null;
        coordinatorSessionId: string | null;
      }>>(Prisma.sql`
        SELECT "started_at" AS "startedAt", "paused_at" AS "pausedAt",
               "coordinator_session_id" AS "coordinatorSessionId"
          FROM "project"
         WHERE "id" = ${projectId}::uuid AND "owner_id" = ${ownerId}::uuid
           FOR NO KEY UPDATE`);
      // Decided again from the row this holds: started, not paused by anybody, and still coordinated
      // from the conversation the read found over.
      if (!locked || locked.startedAt === null || locked.pausedAt !== null) return false;
      if (locked.coordinatorSessionId !== coordinator.id) return false;
      const conversation = await tx.session.findUnique({
        where: { id: coordinator.id },
        select: COORDINATOR_PAUSE_SELECT,
      });
      if (!conversation || !conversationIsOver(conversation)) return false;
      // Once per coordinator conversation: a row that is already there is a pause the owner has since
      // resumed. Nothing is written again.
      const written = await tx.projectOrphanNotice.createMany({
        data: [{ projectId, ownerId, taskId, orphanKey, kind: triggerKind, recipient: 'OWNER', sessionId: coordinator.id }],
        skipDuplicates: true,
      });
      if (written.count === 0) return false;
      await tx.project.update({
        where: { id: projectId },
        data: { pausedAt: new Date(), pausedReason: COORDINATOR_ENDED },
      });
      return true;
    }, loggedRetry(this.logger, 'orphanSweep.pauseForEndedCoordinator'));
    if (!paused) return [];

    this.realtime?.publishForUser(ownerId, RunEventType.PROJECT_CHANGED, projectId);
    void this.push?.notifyProjectOrphan({
      ownerId,
      projectId,
      noticeId: derivedUuid(`project-orphan:v1:${projectId}:${orphanKey}`),
      ...coordinatorEndedPush(project.title, triggerKind),
      render: (locale) => coordinatorEndedPush(project.title, triggerKind, locale),
      taskId,
      // A tap opens the conversation that ended: writing to it is what brings the coordinator back.
      sessionId: coordinator.id,
    });
    return [{ projectId, orphanKey, recipient: 'OWNER', sessionId: null, taskIds: [taskId] }];
  }

  /**
   * The header's lift: every project paused over an ended coordinator whose coordinator conversation
   * is no longer over is resumed. Returns the projects lifted now.
   *
   * One statement per project, and it names the reason: a pause the owner made their own between
   * the read and the write matches nothing. A project with no coordinator conversation at all is
   * left paused — nothing is back — for its owner's Resume project.
   */
  async liftEndedCoordinatorPauses(): Promise<string[]> {
    const paused = await this.prisma.project.findMany({
      where: { pausedReason: COORDINATOR_ENDED, coordinatorSessionId: { not: null } },
      select: { id: true, ownerId: true, coordinatorSession: { select: COORDINATOR_PAUSE_SELECT } },
      orderBy: { id: 'asc' },
    });
    const lifted: string[] = [];
    for (const project of paused) {
      if (!project.coordinatorSession || conversationIsOver(project.coordinatorSession)) continue;
      const written = await this.prisma.project.updateMany({
        where: { id: project.id, pausedReason: COORDINATOR_ENDED },
        data: { pausedAt: null, pausedReason: null },
      });
      if (written.count === 0) continue;
      lifted.push(project.id);
      this.realtime?.publishForUser(project.ownerId, RunEventType.PROJECT_CHANGED, project.id);
    }
    return lifted;
  }

  /** The latest reminder due for each revision a live coordinator holds and has read, unless it was written. */
  private async remindHeld(
    ownerId: string,
    projectId: string,
    pending: PendingReadWithEvidence,
    readAt: Date,
  ): Promise<OrphanReport[]> {
    const held = pending.evidence.flatMap(({ item, held: hold }) => (hold ? [{ item, hold }] : []));
    if (held.length === 0) return [];
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ownerId },
      select: { exceptionEscalationSeconds: true },
    });
    if (!project) return [];
    const due = held.flatMap(({ item, hold }) => {
      const n = evidenceReminderDue(hold.takenAt, project.exceptionEscalationSeconds, readAt);
      return n === null ? [] : [{ item, hold, n, orphanKey: evidenceReminderKey(item.subjectId, n) }];
    });
    if (due.length === 0) return [];
    const written = new Set((await this.prisma.projectOrphanNotice.findMany({
      where: { projectId, orphanKey: { in: due.map((one) => one.orphanKey) } },
      select: { orphanKey: true },
    })).map((row) => row.orphanKey));
    const fresh = due.filter((one) => !written.has(one.orphanKey));
    if (fresh.length === 0) return [];
    // A paused holder is not written to: a turn there disarms its retry. It is reminded once it is back.
    const live = new Set((await this.prisma.session.findMany({
      where: { ownerId, id: { in: [...new Set(fresh.map((one) => one.hold.sessionId))] } },
      select: { id: true, ...COORDINATOR_PAUSE_SELECT },
    })).filter((session) => !conversationIsPaused(session)).map((session) => session.id));

    const reports: OrphanReport[] = [];
    for (const { item, hold, n, orphanKey } of fresh) {
      if (!live.has(hold.sessionId)) continue;
      const clientTurnId = derivedUuid(`project-orphan:v1:${projectId}:${orphanKey}`);
      const content = evidenceReminderMessage({ id: item.taskId, title: item.title }, hold.revision, hold.takenAt, n);
      if (!await this.tell(ownerId, hold.sessionId, clientTurnId, content)) continue;
      await this.prisma.projectOrphanNotice.createMany({
        data: [{
          projectId, ownerId, taskId: item.taskId, orphanKey, kind: 'EVIDENCE',
          recipient: 'COORDINATOR', sessionId: hold.sessionId, clientTurnId,
        }],
        skipDuplicates: true,
      });
      reports.push({ projectId, orphanKey, recipient: 'COORDINATOR', sessionId: hold.sessionId, taskIds: [item.taskId] });
    }
    return reports;
  }

  /**
   * Coordinator-only doubling stall reminder for unacted `LANDING_WORK_READY` wakes on sealed-policy
   * projects (`deliveryMode !== 'AGENT_PUSH'`).
   *
   * Mirrors `remindHeld`: once the account's `coordinatorLivenessWindowSeconds` elapses since the
   * coordinator took up the latest delivered `LANDING_WORK_READY` wake (`deliveredAt` set) and
   * uncovered staged work still remains with no live candidate, writes a plain-text reminder at 1x,
   * 2x, 4x, ... intervals. Holds while the coordinator conversation is paused or over, stops once a
   * live candidate covers the staged work or the project is no longer OPEN, and never escalates or
   * notifies the owner.
   */
  private async remindUnactedLandingWorkReady(
    ownerId: string,
    projectId: string,
    readAt: Date,
  ): Promise<OrphanReport[]> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ownerId },
      select: {
        id: true,
        title: true,
        status: true,
        pausedAt: true,
        ...WORK_PREFERENCES,
        coordinatorSession: { select: { id: true, ...COORDINATOR_PAUSE_SELECT } },
      },
    });
    if (!project || project.status !== ProjectStatus.OPEN || project.pausedAt !== null) return [];
    const coordinator = project.coordinatorSession;
    if (!coordinator || conversationIsOver(coordinator) || conversationIsPaused(coordinator)) return [];

    const staged = await readSealedUncoveredStagedTasks(this.prisma, projectId);
    if (staged.length === 0) return [];

    const wake = await this.prisma.projectCoordinatorWake.findFirst({
      where: { projectId, event: 'LANDING_WORK_READY', status: 'DELIVERED' },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, sessionId: true, delivery: true },
    });
    if (!wake || wake.sessionId !== coordinator.id) return [];
    const record = deliveryRecordOf(wake.delivery);
    if (!record) return [];
    const turn = await this.prisma.conversationTurn.findFirst({
      where: { sessionId: coordinator.id, clientTurnId: record.clientTurnId },
      select: { deliveredAt: true },
    });
    if (!turn?.deliveredAt) return [];

    const windowSeconds = coordinatorLivenessWindowSecondsOf(preferencesHolderOf(project)?.preferences);
    const n = evidenceReminderDue(turn.deliveredAt, windowSeconds, readAt);
    if (n === null) return [];
    const orphanKey = landingWorkReadyReminderKey(wake.id, n);
    const existing = await this.prisma.projectOrphanNotice.findFirst({
      where: { projectId, orphanKey },
      select: { id: true },
    });
    if (existing) return [];

    const clientTurnId = derivedUuid(`project-orphan:v1:${projectId}:${orphanKey}`);
    const content = landingWorkReadyReminderMessage(
      { id: project.id, title: project.title },
      staged,
      turn.deliveredAt,
      n,
    );
    if (!await this.tell(ownerId, coordinator.id, clientTurnId, content)) return [];
    await this.prisma.projectOrphanNotice.createMany({
      data: [{
        projectId,
        ownerId,
        taskId: staged[0]!.taskId,
        orphanKey,
        kind: 'TASK_RUN',
        recipient: 'COORDINATOR',
        sessionId: coordinator.id,
        clientTurnId,
      }],
      skipDuplicates: true,
    });
    return [{
      projectId,
      orphanKey,
      recipient: 'COORDINATOR',
      sessionId: coordinator.id,
      taskIds: staged.map((entry) => entry.taskId),
    }];
  }

  private async reportOrphans(ownerId: string, projectId: string, pending: PendingReadWithEvidence): Promise<OrphanReport[]> {
    const groups = new Map<string, PendingItem[]>();
    for (const item of pending.read.items.filter((candidate) => candidate.orphan)) {
      groups.set(item.orphanKey, [...(groups.get(item.orphanKey) ?? []), item]);
    }
    // A revision hidden behind its task's exception item is reported on its own.
    for (const { item } of pending.evidence) {
      if (item.orphan && !groups.has(item.orphanKey)) groups.set(item.orphanKey, [item]);
    }
    if (groups.size === 0) return [];
    const reported = new Set((await this.prisma.projectOrphanNotice.findMany({
      where: { projectId, orphanKey: { in: [...groups.keys()] } },
      select: { orphanKey: true },
    })).map((row) => row.orphanKey));
    const fresh = [...groups.entries()].filter(([key]) => !reported.has(key));
    if (fresh.length === 0) return [];

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ownerId },
      select: { title: true, coordinatorSession: { select: { id: true, ...COORDINATOR_PAUSE_SELECT } } },
    });
    if (!project) return [];
    const coordinator = project.coordinatorSession && !conversationIsOver(project.coordinatorSession)
      ? project.coordinatorSession
      : null;
    // A paused coordinator is still the one to tell; it is told when it is back, by a later pass.
    if (coordinator && conversationIsPaused(coordinator)) return [];

    const reports: OrphanReport[] = [];
    for (const [orphanKey, items] of fresh) {
      const root = items.find((item) => item.kind !== 'DEPENDENCIES') ?? items[0]!;
      const waiting = items.filter((item) => item !== root);
      const content = orphanMessage(root, waiting);
      const noticeId = derivedUuid(`project-orphan:v1:${projectId}:${orphanKey}`);
      const row = {
        projectId,
        ownerId,
        taskId: root.taskId,
        orphanKey,
        kind: root.kind,
      };
      if (coordinator) {
        if (!await this.tell(ownerId, coordinator.id, noticeId, content)) continue;
        await this.prisma.projectOrphanNotice.createMany({
          data: [{ ...row, recipient: 'COORDINATOR', sessionId: coordinator.id, clientTurnId: noticeId }],
          skipDuplicates: true,
        });
        reports.push({ projectId, orphanKey, recipient: 'COORDINATOR', sessionId: coordinator.id, taskIds: items.map((item) => item.taskId) });
        continue;
      }
      const written = await this.prisma.projectOrphanNotice.createMany({
        data: [{ ...row, recipient: 'OWNER' }],
        skipDuplicates: true,
      });
      if (written.count === 0) continue;
      reports.push({ projectId, orphanKey, recipient: 'OWNER', sessionId: null, taskIds: items.map((item) => item.taskId) });
      void this.push?.notifyProjectOrphan({
        ownerId,
        projectId,
        noticeId,
        title: serverTranslator('en').t('server.pushOrphanNobodyHasThisTitle', { projectTitle: project.title }),
        body: `${root.detail} ${describe(root)}`,
        render: (locale) => ({
          title: serverTranslator(locale).t('server.pushOrphanNobodyHasThisTitle', { projectTitle: project.title }),
          body: `${root.detail} ${describe(root)}`,
        }),
        taskId: root.taskId,
        sessionId: root.kind === 'TASK_RUN' ? root.subjectId : null,
      });
    }
    return reports;
  }

  /** One platform turn on the coordinator's conversation. False when it was not written. */
  private async tell(ownerId: string, sessionId: string, clientTurnId: string, content: string): Promise<boolean> {
    try {
      await this.sessions.createTurn(ownerId, sessionId, { clientTurnId, content, intent: 'NEXT_TURN' });
      return true;
    } catch (error) {
      if (
        error instanceof NotFoundException
        || error instanceof ConflictException
        || error instanceof ForbiddenException
        || error instanceof BadRequestException
      ) {
        this.logger.log(`orphan notice to session ${sessionId} was not written: ${error.message}`);
        return false;
      }
      this.logger.warn(`orphan notice to session ${sessionId} failed: ${error instanceof Error ? error.message : error}`);
      return false;
    }
  }
}
