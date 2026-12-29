import { BadRequestException, Body, Controller, Get, GoneException, HttpCode, HttpStatus, Injectable, Logger, NotFoundException, Param, Patch, Post, Put, Query, Req, Res, UseGuards, type StreamableFile } from '@nestjs/common';
import { CreatorType, Prisma } from '@prisma/client';
import {
  USER_FEEDBACK_NOTE_CHARS,
  USER_FEEDBACK_STATUSES,
  type GuideFeedbackKind,
  type UserFeedbackAnswerBody,
  type UserFeedbackDetail,
  type UserFeedbackList,
  type UserFeedbackRow,
  type UserFeedbackSession,
  type UserFeedbackStatus,
} from '@orbit/shared';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { humanErrorBody } from '../common/human-error';
import { PublicIdPipe } from '../common/public-id';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { flagDriveUsage } from '../drive/drive-usage-sql';
import { FilesService, streamable, type OpenedFile } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateTaskDto } from '../tasks/dto';
import { TasksService } from '../tasks/tasks.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { feedbackAnswer } from './help-ask-feedback';
import { refuseActingSession } from './help-ask-owner-door';

/**
 * Admin → User feedback (docs/guide-in-ask-design.md §4.9, board docs/mocks/guide-in-ask 09; migration 2487): the
 * reports people sent from the assistant (help-ask-feedback.ts), read and answered by every administrator. An answer
 * is a status and a note, which the sender reads on their card. A report becomes a task only when an administrator
 * makes one of it, in their own list, not started.
 */

const PAGE = 50;

const ROW_SELECT = {
  id: true, kind: true, title: true, status: true, page: true, attachmentIds: true, startedSessionIds: true, sentAt: true, createdAt: true,
  owner: { select: { name: true, email: true } },
  task: { select: { id: true, title: true, ownerId: true, owner: { select: { name: true } } } },
} satisfies Prisma.HelpAskFeedbackSelect;

const notFound = () => new NotFoundException(humanErrorBody('no such feedback', 'server.errUserFeedbackNotFound'));
const isStatus = (value: unknown): value is UserFeedbackStatus => (USER_FEEDBACK_STATUSES as readonly unknown[]).includes(value);

type Row = Prisma.HelpAskFeedbackGetPayload<{ select: typeof ROW_SELECT }>;

/** A task is in its administrator's own account: the others are told who has it, under the report's own title. */
function rowOf(row: Row, adminId: string, sessions: Map<string, UserFeedbackSession>): UserFeedbackRow {
  return {
    id: row.id,
    feedback: row.kind as GuideFeedbackKind,
    title: row.title,
    status: row.status as UserFeedbackStatus,
    sender: row.owner,
    page: row.page,
    images: row.attachmentIds.length,
    sentAt: (row.sentAt ?? row.createdAt).toISOString(),
    task: row.task && { id: row.task.id, title: row.task.ownerId === adminId ? row.task.title : row.title, ownerName: row.task.owner.name, mine: row.task.ownerId === adminId },
    sessions: row.startedSessionIds.flatMap((id) => sessions.get(id) ?? []),
  };
}

@Injectable()
export class UserFeedbacks {
  private readonly logger = new Logger(UserFeedbacks.name);

  constructor(private readonly prisma: PrismaService, private readonly tasks: TasksService, private readonly files: FilesService) {}

  /** One page of the reports in `status`, or of all, newest first, with how many stand in each. */
  async list(adminId: string, status: unknown, after: string | undefined): Promise<UserFeedbackList> {
    if (status !== undefined && !isStatus(status)) {
      throw new BadRequestException(humanErrorBody('status must be new, planned, resolved or declined', 'server.errUserFeedbackStatus'));
    }
    const [groups, found] = await Promise.all([
      this.prisma.helpAskFeedback.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.helpAskFeedback.findMany({
        where: status ? { status } : {},
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        take: PAGE + 1,
        select: ROW_SELECT,
      }),
    ]);
    const counts = { new: 0, planned: 0, resolved: 0, declined: 0 };
    for (const group of groups) counts[group.status as UserFeedbackStatus] = group._count._all;
    const page = found.slice(0, PAGE);
    const sessions = await this.sessionsOf(page, adminId);
    const rows = page.map((row) => rowOf(row, adminId, sessions));
    return { counts, rows, next: found.length > PAGE ? rows[PAGE - 1].id : null };
  }

  async get(adminId: string, id: string): Promise<UserFeedbackDetail> {
    const row = await this.prisma.helpAskFeedback.findUnique({
      where: { id },
      select: { ...ROW_SELECT, report: true, description: true, client: true, note: true, answeredAt: true, answeredBy: { select: { name: true } } },
    });
    if (!row) throw notFound();
    return { ...rowOf(row, adminId, await this.sessionsOf([row], adminId)), report: row.report, description: row.description, attachmentIds: row.attachmentIds, client: row.client, answer: feedbackAnswer(row) };
  }

  /** The sessions started from these reports that are not deleted, by id. */
  private async sessionsOf(rows: readonly Row[], adminId: string): Promise<Map<string, UserFeedbackSession>> {
    const ids = rows.flatMap((row) => row.startedSessionIds);
    if (ids.length === 0) return new Map();
    const sessions = await this.prisma.session.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, title: true, requestedById: true, createdAt: true, requestedBy: { select: { name: true } } },
    });
    return new Map(sessions.map(({ id, title, requestedById, createdAt, requestedBy }) => {
      const mine = requestedById === adminId;
      return [id, { id, title: mine ? title : null, startedBy: requestedBy?.name ?? null, mine, startedAt: createdAt.toISOString() }];
    }));
  }

  /** Records a session the administrator started, in any of their accounts, as from the report. Recorded once, however often it is sent. */
  async addSession(adminId: string, id: string, sessionId: string): Promise<void> {
    const [report, session] = await Promise.all([
      this.prisma.helpAskFeedback.findUnique({ where: { id }, select: { id: true } }),
      this.prisma.session.findFirst({ where: { id: sessionId, requestedById: adminId }, select: { id: true } }),
    ]);
    if (!report || !session) throw notFound();
    await this.prisma.helpAskFeedback.updateMany({
      where: { id, NOT: { startedSessionIds: { has: sessionId } } },
      data: { startedSessionIds: { push: sessionId } },
    });
  }

  /** The status and the note the sender reads. Of two admins answering at once, the later one stands. */
  async answer(adminId: string, id: string, body: unknown): Promise<UserFeedbackDetail> {
    const { status, note } = (body ?? {}) as Partial<Record<keyof UserFeedbackAnswerBody, unknown>>;
    if (!isStatus(status) || typeof note !== 'string' || note.length > USER_FEEDBACK_NOTE_CHARS) {
      throw new BadRequestException(humanErrorBody(
        `An answer needs a status and a note of at most ${USER_FEEDBACK_NOTE_CHARS} characters.`,
        'server.errUserFeedbackAnswer',
        { max: String(USER_FEEDBACK_NOTE_CHARS) },
      ));
    }
    const { count } = await this.prisma.helpAskFeedback.updateMany({
      where: { id }, data: { status, note: note.trim() || null, answeredById: adminId, answeredAt: new Date() },
    });
    if (count === 0) throw notFound();
    return this.get(adminId, id);
  }

  /** One screenshot of a report: the sender's attachment, opened only as one the report carries. */
  async image(id: string, attachmentId: string): Promise<OpenedFile> {
    const row = await this.prisma.helpAskFeedback.findUnique({ where: { id }, select: { ownerId: true, attachmentIds: true } });
    if (!row?.attachmentIds.includes(attachmentId)) throw notFound();
    const file = await this.files.open({ id: attachmentId, ownerId: row.ownerId });
    // The sender deleted it from their files since.
    if (!file) throw new GoneException(humanErrorBody('this image was deleted by the person who sent it', 'server.errUserFeedbackImageGone'));
    return file;
  }

  /**
   * Create task: an ordinary task in the administrator's own list, not started, with the report and copies of its
   * screenshots. A report has one task: pressed again, or by two administrators at once, the first one's stands and
   * the other is deleted.
   */
  async createTask(adminId: string, id: string): Promise<UserFeedbackDetail> {
    const row = await this.prisma.helpAskFeedback.findUnique({
      where: { id }, select: { ownerId: true, kind: true, title: true, description: true, attachmentIds: true, taskId: true },
    });
    if (!row) throw notFound();
    if (row.taskId) return this.get(adminId, id);
    const task = (await this.tasks.create(adminId, {
      title: `${row.kind === 'bug' ? 'Bug' : 'Feature request'}: ${row.title}`,
      description: row.description,
      completionCriterion: 'OWNER_CONFIRMED',
      acceptanceCriteria: 'The report is fixed, or there is a reason not to.',
      autoRunWhenReady: false,
      labels: ['feedback'],
      idempotencyKey: `user-feedback:${id}`,
    } as CreateTaskDto, { type: CreatorType.USER, id: adminId })) as { id: string };
    const images = await this.prisma.attachment.findMany({
      where: { id: { in: row.attachmentIds }, ownerId: row.ownerId, expiredAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, mimeType: true, sizeBytes: true, width: true, height: true, fileName: true, sha256: true },
    });
    const copies: Prisma.AttachmentCreateManyInput[] = [];
    for (const { id: from, sha256, ...image } of images) {
      copies.push({ ...image, ownerId: adminId, taskId: task.id, sha256: await this.files.referenceOf({ id: from, sha256 }) });
    }
    const linked = await withTransactionRetry(this.prisma, async (tx) => {
      const { count } = await tx.helpAskFeedback.updateMany({ where: { id, taskId: null }, data: { taskId: task.id } });
      if (count === 1) await tx.attachment.createMany({ data: copies });
      return count === 1;
    }, loggedRetry(this.logger, 'userFeedback.createTask'));
    if (linked) await flagDriveUsage(this.prisma, [adminId]);
    const detail = await this.get(adminId, id);
    if (!linked && detail.task && detail.task.id !== task.id) await this.tasks.remove(adminId, task.id);
    return detail;
  }
}

/** /api/admin/user-feedback, for administrators signed in: no access token, and to change anything no session acting for them. */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/user-feedback')
export class UserFeedbackController {
  constructor(private readonly feedback: UserFeedbacks) {}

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

  @Get(':id/images/:attachmentId')
  @ReadsNeither()
  async image(
    @Param('id', PublicIdPipe) id: string,
    @Param('attachmentId', PublicIdPipe) attachmentId: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<StreamableFile> {
    return streamable(await this.feedback.image(id, attachmentId), res);
  }

  @Patch(':id')
  @Reads('actorId')
  answer(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: UserFeedbackAnswerBody,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<UserFeedbackDetail> {
    refuseActingSession(request.headers);
    return this.feedback.answer(user.actorId, id, body);
  }

  @Post(':id/task')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  createTask(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<UserFeedbackDetail> {
    refuseActingSession(request.headers);
    return this.feedback.createTask(user.actorId, id);
  }

  @Put(':id/sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Reads('actorId')
  addSession(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('sessionId', PublicIdPipe) sessionId: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<void> {
    refuseActingSession(request.headers);
    return this.feedback.addSession(user.actorId, id, sessionId);
  }
}
