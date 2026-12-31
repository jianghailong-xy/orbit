import { BadRequestException, Body, Controller, ForbiddenException, Headers, HttpException, HttpStatus, Injectable, Logger, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  RunEventType,
  USER_FEEDBACK_NOTE_CHARS,
  USER_FEEDBACK_STATUSES,
  type FeedbackUnread,
  type FeedbackUnreadList,
  type FeedbackUpdate,
  type UserFeedbackStatus,
  type UserFeedbackUpdateBody,
} from '@orbit/shared';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { humanErrorBody, withErrorKey } from '../common/human-error';
import { redactSecrets } from '../common/secret-redaction';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { FeedbackUpdateLinks } from './feedback-update-links';

/**
 * Updates on a feedback report (docs/guide-in-ask-design.md §4.9, board docs/mocks/guide-in-ask 11; migration 2490): a
 * note, a change of status, or both, from an administrator by hand (user-feedback.ts) or from an agent they gave the
 * report to (FeedbackUpdatesController). The sender has a red dot on their assistant until they open the report.
 */

/** How many updates agents may write to one report in a rolling day. */
export const AGENT_UPDATES_PER_DAY = 20;
const DAY_MS = 86_400_000;

export const UPDATE_SELECT = {
  id: true, note: true, status: true, sessionId: true, authorId: true, createdAt: true, readAt: true, author: { select: { name: true } },
} satisfies Prisma.HelpAskFeedbackUpdateSelect;
export type UpdateRow = Prisma.HelpAskFeedbackUpdateGetPayload<{ select: typeof UPDATE_SELECT }>;
export const OLDEST_FIRST = [{ createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.HelpAskFeedbackUpdateOrderByWithRelationInput[];
export const NEWEST_FIRST = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.HelpAskFeedbackUpdateOrderByWithRelationInput[];

export const updateOf = (row: UpdateRow): FeedbackUpdate => ({
  id: row.id, note: row.note, status: row.status as UserFeedbackStatus | null, by: row.author?.name ?? null,
  agent: row.sessionId !== null, at: row.createdAt.toISOString(), read: row.readAt !== null,
});

export const noFeedback = () => new NotFoundException(humanErrorBody('no such feedback', 'server.errUserFeedbackNotFound'));

function readBody(body: unknown): { status?: UserFeedbackStatus; note: string | null } {
  const { status, note = '' } = (body ?? {}) as Partial<Record<keyof UserFeedbackUpdateBody, unknown>>;
  if ((status !== undefined && !(USER_FEEDBACK_STATUSES as readonly unknown[]).includes(status))
    || typeof note !== 'string' || note.length > USER_FEEDBACK_NOTE_CHARS) throw nothingToSay();
  // Redaction can lengthen a note.
  return { status: status as UserFeedbackStatus | undefined, note: redactSecrets(note.trim()).text.slice(0, USER_FEEDBACK_NOTE_CHARS) || null };
}

const nothingToSay = () => new BadRequestException(humanErrorBody(
  `An update needs a note of at most ${USER_FEEDBACK_NOTE_CHARS} characters, a status it changes (${USER_FEEDBACK_STATUSES.join(', ')}), or both.`,
  'server.errUserFeedbackUpdate',
  { max: String(USER_FEEDBACK_NOTE_CHARS) },
));

@Injectable()
export class FeedbackUpdates {
  private readonly logger = new Logger(FeedbackUpdates.name);

  constructor(private readonly prisma: PrismaService, private readonly realtime: RealtimeService) {}

  /**
   * Writes one update as `authorId`, by hand or from an agent's session. The same one sent twice running is kept once.
   * With `from`, only while the report stands in that status.
   */
  async add(authorId: string, feedbackId: string, sessionId: string | null, body: unknown, from?: UserFeedbackStatus): Promise<void> {
    const { status, note } = readBody(body);
    const ownerId = await withTransactionRetry(this.prisma, async (tx) => {
      const [report] = await tx.$queryRaw<{ status: string; owner_id: string }[]>`
        SELECT status, owner_id FROM help_ask_feedback WHERE id = ${feedbackId}::uuid FOR UPDATE`;
      if (!report) throw noFeedback();
      if (from !== undefined && report.status !== from) return null;
      const moves = status !== undefined && status !== report.status;
      const last = await tx.helpAskFeedbackUpdate.findFirst({
        where: { feedbackId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { authorId: true, sessionId: true, note: true },
      });
      if (!moves && last?.authorId === authorId && last.sessionId === sessionId && last.note === note) return null;
      if (!moves && note === null) throw nothingToSay();
      if (sessionId !== null) {
        const today = await tx.helpAskFeedbackUpdate.count({
          where: { feedbackId, sessionId: { not: null }, createdAt: { gte: new Date(Date.now() - DAY_MS) } },
        });
        if (today >= AGENT_UPDATES_PER_DAY) {
          throw new HttpException(withErrorKey({
            code: 'FEEDBACK_UPDATE_LIMIT', message: `Agents can add ${AGENT_UPDATES_PER_DAY} updates a day to one report. Try again tomorrow.`,
          }, 'server.errFeedbackUpdateLimit', { count: String(AGENT_UPDATES_PER_DAY) }), HttpStatus.TOO_MANY_REQUESTS);
        }
      }
      const createdAt = new Date();
      await tx.helpAskFeedbackUpdate.create({
        data: {
          feedbackId, authorId, sessionId, note, status: moves ? status : null, createdAt,
          // What the sender wrote by hand themselves is no news to them.
          readAt: sessionId === null && report.owner_id === authorId ? createdAt : null,
        },
      });
      if (moves) await tx.helpAskFeedback.update({ where: { id: feedbackId }, data: { status } });
      return report.owner_id;
    }, loggedRetry(this.logger, 'feedbackUpdates.add'));
    if (ownerId) this.tell([ownerId, authorId]);
  }

  /** Takes an update back: it leaves the sender's card. The status stays where it is. */
  async remove(feedbackId: string, id: string): Promise<void> {
    const update = await this.prisma.helpAskFeedbackUpdate.findFirst({ where: { id, feedbackId }, select: { authorId: true, feedback: { select: { ownerId: true } } } });
    if (!update) throw noFeedback();
    await this.prisma.helpAskFeedbackUpdate.deleteMany({ where: { id, feedbackId } });
    this.tell([update.feedback.ownerId, update.authorId]);
  }

  /** The person's reports with updates they have not read, the newest update first. */
  async unread(ownerId: string): Promise<FeedbackUnreadList> {
    const rows = await this.prisma.helpAskFeedbackUpdate.findMany({
      where: { readAt: null, feedback: { ownerId } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { feedbackId: true, note: true, status: true, feedback: { select: { askId: true, title: true } } },
    });
    const reports = new Map<string, FeedbackUnread>();
    for (const { feedbackId, note, status, feedback } of rows) {
      const report = reports.get(feedbackId) ?? { ...feedback, feedbackId, count: 0, status: null, note: null };
      reports.set(feedbackId, { ...report, count: report.count + 1, status: report.status ?? (status as UserFeedbackStatus | null), note: report.note ?? note });
    }
    return { reports: [...reports.values()] };
  }

  /** The sender read their report up to this update. One that came after it stays unread. */
  async read(ownerId: string, askId: string, feedbackId: string, id: string): Promise<void> {
    const last = await this.prisma.helpAskFeedbackUpdate.findFirst({ where: { id, feedbackId, feedback: { ownerId, askId } }, select: { createdAt: true } });
    if (!last) throw noFeedback();
    const where = { feedbackId, readAt: null, createdAt: { lte: last.createdAt } };
    const authors = await this.prisma.helpAskFeedbackUpdate.findMany({ where, select: { authorId: true } });
    const { count } = await this.prisma.helpAskFeedbackUpdate.updateMany({ where, data: { readAt: new Date() } });
    if (count > 0) this.tell([ownerId, ...authors.map((update) => update.authorId)]);
  }

  private tell(people: (string | null)[]): void {
    for (const person of new Set(people)) if (person) this.realtime.publishForUser(person, RunEventType.FEEDBACK_UPDATES_CHANGED, person);
  }
}

const stopped = (message: string) => new ForbiddenException({ code: 'FEEDBACK_LINK_STOPPED', message });

/**
 * POST /api/feedback-updates: an update from an agent, with the token that came with the report (feedback-update-links.ts)
 * as its only credential. The token names the report, the session and the administrator, so nothing in the request does.
 */
@Controller('feedback-updates')
@ReadsNeither()
export class FeedbackUpdatesController {
  constructor(private readonly links: FeedbackUpdateLinks, private readonly updates: FeedbackUpdates, private readonly prisma: PrismaService) {}

  @Post()
  async add(@Headers('authorization') authorization: string | undefined, @Body() body: UserFeedbackUpdateBody): Promise<{ sent: true }> {
    const link = this.links.open(/^Bearer (\S+)$/u.exec(authorization ?? '')?.[1] ?? '');
    if (!link) {
      throw new UnauthorizedException({ code: 'FEEDBACK_LINK_INVALID', message: 'This token is not valid or has expired. Ask the administrator to attach the report again.' });
    }
    const [admin, session] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: link.adminId, role: 'ADMIN', disabledAt: null }, select: { id: true } }),
      this.prisma.session.findFirst({ where: { id: link.sessionId, deletedAt: null, completedAt: null }, select: { taskId: true, task: { select: { projectId: true } } } }),
    ]);
    if (!admin) throw stopped('Whoever gave you this report is no longer an administrator.');
    if (!session) throw stopped('The session this report was given to is completed or deleted.');
    // Others can read a shared session, the token in it included, and a guest can tell its agent what to do.
    const roots = [{ sessionId: link.sessionId }, ...(session.taskId ? [{ taskId: session.taskId }] : []), ...(session.task?.projectId ? [{ projectId: session.task.projectId }] : [])];
    const [shared, guest] = await Promise.all([
      this.prisma.shareLink.findFirst({
        where: { revokedAt: null, AND: [{ OR: roots }, { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }] }, select: { id: true },
      }),
      this.prisma.sessionGuest.findFirst({ where: { sessionId: link.sessionId, removedAt: null }, select: { id: true } }),
    ]);
    if (shared || guest) throw stopped('This session is shared or has guests, so it cannot write to the report. The administrator can write the update on the report\'s page.');
    await this.updates.add(link.adminId, link.feedbackId, link.sessionId, body);
    return { sent: true };
  }
}
