import { BadRequestException, Body, Controller, Delete, Get, GoneException, HttpCode, HttpStatus, Injectable, Param, Post, Put, Query, Req, Res, UseGuards, type StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  USER_FEEDBACK_STATUSES,
  type GuideFeedbackKind,
  type UserFeedbackDetail,
  type UserFeedbackList,
  type UserFeedbackRow,
  type UserFeedbackSession,
  type UserFeedbackSessionReport,
  type UserFeedbackStatus,
  type UserFeedbackUpdate,
  type UserFeedbackUpdateBody,
} from '@orbit/shared';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { humanErrorBody } from '../common/human-error';
import { PublicIdPipe } from '../common/public-id';
import { FilesService, streamable, type OpenedFile } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { readSessionPhaseFields } from '../sessions/session-phase';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { FeedbackUpdates, noFeedback, OLDEST_FIRST, UPDATE_SELECT, updateOf, type UpdateRow } from './feedback-updates';
import { refuseActingSession } from './help-ask-owner-door';

/**
 * Admin → User feedback (docs/guide-in-ask-design.md §4.9, board docs/mocks/guide-in-ask 09; migration 2487): the
 * reports people sent from the assistant (help-ask-feedback.ts), read and answered by every administrator. What
 * they tell the sender is the report's updates (feedback-updates.ts). The work on a report is the sessions administrators
 * start from it (board 10), which carry it as an `orbit-feedback:` reference (tasks/reference-expansion.ts). A task
 * made from one before that stays listed.
 */

const PAGE = 50;

const ROW_SELECT = {
  id: true, kind: true, title: true, status: true, page: true, attachmentIds: true, startedSessionIds: true, sentAt: true, createdAt: true,
  owner: { select: { name: true, email: true } },
  task: { select: { id: true, title: true, status: true, ownerId: true, owner: { select: { name: true } } } },
} satisfies Prisma.HelpAskFeedbackSelect;

const isStatus = (value: unknown): value is UserFeedbackStatus => (USER_FEEDBACK_STATUSES as readonly unknown[]).includes(value);

/** A reply of the sender's that no administrator has read. */
const NEW_REPLY = { fromSender: true, readAt: null } satisfies Prisma.HelpAskFeedbackUpdateWhereInput;
const LIST_SELECT = { ...ROW_SELECT, updates: { where: NEW_REPLY, select: { id: true }, take: 1 } } satisfies Prisma.HelpAskFeedbackSelect;

type Row = Prisma.HelpAskFeedbackGetPayload<{ select: typeof ROW_SELECT }>;

/** A task is in its administrator's own account: the others are told who has it, under the report's own title. */
function rowOf(row: Row, adminId: string, sessions: Map<string, UserFeedbackSession>, newReply: boolean): UserFeedbackRow {
  return {
    id: row.id,
    feedback: row.kind as GuideFeedbackKind,
    title: row.title,
    status: row.status as UserFeedbackStatus,
    sender: row.owner,
    page: row.page,
    images: row.attachmentIds.length,
    sentAt: (row.sentAt ?? row.createdAt).toISOString(),
    newReply,
    task: row.task && { id: row.task.id, title: row.task.ownerId === adminId ? row.task.title : row.title, status: row.task.status, ownerName: row.task.owner.name, mine: row.task.ownerId === adminId },
    sessions: row.startedSessionIds.flatMap((id) => sessions.get(id) ?? []),
  };
}

@Injectable()
export class UserFeedbacks {
  constructor(private readonly prisma: PrismaService, private readonly files: FilesService) {}

  /** One page of the reports in `status`, or of all, newest first, with how many stand in each. */
  async list(adminId: string, status: unknown, after: string | undefined): Promise<UserFeedbackList> {
    if (status !== undefined && !isStatus(status)) {
      throw new BadRequestException(humanErrorBody('status must be new, planned, resolved or declined', 'server.errUserFeedbackStatus'));
    }
    const [groups, found, waiting] = await Promise.all([
      this.prisma.helpAskFeedback.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.helpAskFeedback.findMany({
        where: status ? { status } : {},
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        take: PAGE + 1,
        select: LIST_SELECT,
      }),
      this.prisma.helpAskFeedback.count({ where: { OR: [{ status: 'new' }, { updates: { some: NEW_REPLY } }] } }),
    ]);
    const counts = { new: 0, planned: 0, resolved: 0, declined: 0 };
    for (const group of groups) counts[group.status as UserFeedbackStatus] = group._count._all;
    const page = found.slice(0, PAGE);
    const more = found.length > PAGE;
    // One with a new reply is on the first page however old it is: nobody would find it behind Show more.
    const older = !more || after ? [] : await this.prisma.helpAskFeedback.findMany({
      where: { ...(status ? { status } : {}), id: { notIn: page.map((row) => row.id) }, updates: { some: NEW_REPLY } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: LIST_SELECT,
    });
    const shown = [...page, ...older];
    const sessions = await this.sessionsOf(shown, adminId);
    return { waiting, counts, rows: shown.map((row) => rowOf(row, adminId, sessions, row.updates.length > 0)), next: more ? page[PAGE - 1].id : null };
  }

  async get(adminId: string, id: string): Promise<UserFeedbackDetail> {
    const row = await this.prisma.helpAskFeedback.findUnique({
      where: { id },
      select: { ...ROW_SELECT, report: true, description: true, client: true, updates: { orderBy: OLDEST_FIRST, select: UPDATE_SELECT } },
    });
    if (!row) throw noFeedback();
    return { ...rowOf(row, adminId, await this.sessionsOf([row], adminId), row.updates.some((update) => update.fromSender && !update.readAt)), report: row.report, description: row.description, attachmentIds: row.attachmentIds, client: row.client, updates: await this.updatesOf(row.updates, adminId) };
  }

  /** The updates as this administrator reads them: the session one was written from is named to whose it is. */
  private async updatesOf(rows: readonly UpdateRow[], adminId: string): Promise<UserFeedbackUpdate[]> {
    const ids = rows.flatMap((row) => row.sessionId ?? []);
    const sessions = ids.length === 0 ? [] : await this.prisma.session.findMany({
      where: { id: { in: ids }, requestedById: adminId, deletedAt: null }, select: { id: true, title: true },
    });
    return rows.map((row) => ({ ...updateOf(row), mine: row.authorId === adminId, session: sessions.find(({ id }) => id === row.sessionId) ?? null }));
  }

  /** The sessions started from these reports that are not deleted, by id. */
  private async sessionsOf(rows: readonly Row[], adminId: string): Promise<Map<string, UserFeedbackSession>> {
    const ids = rows.flatMap((row) => row.startedSessionIds);
    if (ids.length === 0) return new Map();
    const [sessions, facts] = await Promise.all([
      this.prisma.session.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: {
          id: true, title: true, requestedById: true, createdAt: true, completedAt: true, mergeStatus: true,
          requestedBy: { select: { name: true } }, workspace: { select: { name: true } },
        },
      }),
      readSessionPhaseFields(this.prisma, ids),
    ]);
    return new Map(sessions.map((session) => {
      const { id } = session;
      const mine = session.requestedById === adminId;
      return [id, {
        id,
        title: mine ? session.title : null,
        workspace: mine ? session.workspace?.name ?? null : null,
        startedBy: session.requestedBy?.name ?? null,
        mine,
        startedAt: session.createdAt.toISOString(),
        facts: facts.get(id) ?? null,
        merged: session.mergeStatus === 'merged',
        completed: session.completedAt !== null,
      }];
    }));
  }

  /** The report a session was started from, or null: what the session's page links back to. */
  async ofSession(sessionId: string): Promise<UserFeedbackSessionReport> {
    const report = await this.prisma.helpAskFeedback.findFirst({
      where: { startedSessionIds: { has: sessionId } }, select: { id: true, title: true, status: true },
    });
    return { report: report && { ...report, status: report.status as UserFeedbackStatus } };
  }

  /** Records a session the administrator started, in any of their accounts, as from the report. Recorded once, however often it is sent: whether this was the time. */
  async addSession(adminId: string, id: string, sessionId: string): Promise<boolean> {
    const [report, session] = await Promise.all([
      this.prisma.helpAskFeedback.findUnique({ where: { id }, select: { id: true } }),
      this.prisma.session.findFirst({ where: { id: sessionId, requestedById: adminId }, select: { id: true } }),
    ]);
    if (!report || !session) throw noFeedback();
    const { count } = await this.prisma.helpAskFeedback.updateMany({
      where: { id, NOT: { startedSessionIds: { has: sessionId } } },
      data: { startedSessionIds: { push: sessionId } },
    });
    return count > 0;
  }

  /** One screenshot of a report: the sender's attachment, opened only as one the report carries. */
  async image(id: string, attachmentId: string): Promise<OpenedFile> {
    const row = await this.prisma.helpAskFeedback.findUnique({ where: { id }, select: { ownerId: true, attachmentIds: true } });
    if (!row?.attachmentIds.includes(attachmentId)) throw noFeedback();
    const file = await this.files.open({ id: attachmentId, ownerId: row.ownerId });
    // The sender deleted it from their files since.
    if (!file) throw new GoneException(humanErrorBody('this image was deleted by the person who sent it', 'server.errUserFeedbackImageGone'));
    return file;
  }
}

/** /api/admin/user-feedback, for administrators signed in: no access token, and to change anything no session acting for them. */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/user-feedback')
export class UserFeedbackController {
  constructor(private readonly feedback: UserFeedbacks, private readonly updates: FeedbackUpdates) {}

  @Get()
  @Reads('actorId')
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string, @Query('after', PublicIdPipe) after?: string): Promise<UserFeedbackList> {
    return this.feedback.list(user.actorId, status, after);
  }

  @Get(':id')
  @Reads('actorId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<UserFeedbackDetail> {
    return this.feedback.get(user.actorId, id);
  }

  @Get('of-session/:sessionId')
  @ReadsNeither()
  ofSession(@Param('sessionId', PublicIdPipe) sessionId: string): Promise<UserFeedbackSessionReport> {
    return this.feedback.ofSession(sessionId);
  }

  @Get(':id/images/:attachmentId')
  @ReadsNeither()
  async image(
    @Param('id', PublicIdPipe) id: string,
    @Param('attachmentId', PublicIdPipe) attachmentId: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<StreamableFile> {
    return streamable(await this.feedback.image(id, attachmentId), res);
  }

  @Post(':id/updates')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  async addUpdate(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: UserFeedbackUpdateBody,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<UserFeedbackDetail> {
    refuseActingSession(request.headers);
    await this.updates.add(user.actorId, id, null, body);
    return this.feedback.get(user.actorId, id);
  }

  /** An administrator has the report open: the sender's replies up to this one are new to nobody. */
  @Post(':id/updates/:updateId/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ReadsNeither()
  readReplies(
    @Param('id', PublicIdPipe) id: string,
    @Param('updateId', PublicIdPipe) updateId: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<void> {
    refuseActingSession(request.headers);
    return this.updates.readReplies(id, updateId);
  }

  @Delete(':id/updates/:updateId')
  @Reads('actorId')
  async removeUpdate(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('updateId', PublicIdPipe) updateId: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<UserFeedbackDetail> {
    refuseActingSession(request.headers);
    await this.updates.remove(id, updateId);
    return this.feedback.get(user.actorId, id);
  }

  @Put(':id/sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Reads('actorId')
  async addSession(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('sessionId', PublicIdPipe) sessionId: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<void> {
    refuseActingSession(request.headers);
    const added = await this.feedback.addSession(user.actorId, id, sessionId);
    // Work on it has started. A status an administrator chose stays.
    if (added) await this.updates.add(user.actorId, id, null, { status: 'planned' }, 'new');
  }
}
