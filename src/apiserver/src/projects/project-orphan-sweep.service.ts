import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ProjectStatus, TaskStatus } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';

import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { SessionsService } from '../sessions/sessions.service';
import { COORDINATOR_PAUSE_SELECT, conversationIsPaused } from './coordinator-evidence-queue';
import { type PendingItem, type PendingReadWithEvidence, readPendingWithEvidence } from './pending-addressees';
import { derivedUuid } from './project-dispatch-identity';
import { conversationIsOver } from './project-open-item';

/**
 * THE ORPHAN SWEEP (docs/evidence-always-has-an-addressee-design.md §4, owner decision D3 = A).
 *
 * The backstop under every path that is meant to tell somebody about a pending item: periodically,
 * each open, unpaused project's pending items are read (`readPendingAddressees`), and every ORPHAN —
 * an item nobody can move, or whose addressee was never told — is reported ONCE:
 *
 *   * to the project's coordinator conversation, as one platform turn, when the project is Automatic
 *     and that conversation has not ended (one that is paused is not written to: what it would be told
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

/** The ledger key of reminder `n` (0, 1, 2, …) about one evidence revision. */
export function evidenceReminderKey(evidenceId: string, n: number): string {
  return `EVIDENCE_REMIND:${evidenceId}:${n}`;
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

@Injectable()
export class ProjectOrphanSweepService {
  private readonly logger = new Logger(ProjectOrphanSweepService.name);
  private lastSweepAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    @Optional() private readonly push?: PushService,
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

  /** Every open, unpaused project with an unfinished task. */
  async sweep(readAt: Date = new Date()): Promise<OrphanReport[]> {
    const projects = await this.prisma.project.findMany({
      where: {
        status: ProjectStatus.OPEN,
        pausedAt: null,
        tasks: { some: { status: { in: [TaskStatus.OPEN, TaskStatus.IN_PROGRESS, TaskStatus.FAILED] } } },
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
   * its coordinator holds. Returns the reports and reminders written now.
   */
  async sweepProject(ownerId: string, projectId: string, readAt: Date = new Date()): Promise<OrphanReport[]> {
    const pending = await readPendingWithEvidence(this.prisma, ownerId, projectId, readAt);
    if (!pending) return [];
    return [
      ...await this.reportOrphans(ownerId, projectId, pending),
      ...await this.remindHeld(ownerId, projectId, pending, readAt),
    ];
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
      select: { title: true, coordinatorEnabled: true, coordinatorSession: { select: { id: true, ...COORDINATOR_PAUSE_SELECT } } },
    });
    if (!project) return [];
    const coordinator = project.coordinatorEnabled && project.coordinatorSession
      && !conversationIsOver(project.coordinatorSession)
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
        title: `${project.title}: nobody has this`,
        body: `${root.detail} ${describe(root)}`,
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
