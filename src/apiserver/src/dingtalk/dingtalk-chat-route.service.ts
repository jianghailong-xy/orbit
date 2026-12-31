import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type DingTalkChatRoute as DingTalkChatRouteRow } from '@prisma/client';
import {
  DINGTALK_CHAT_BOT_REMOVED,
  DINGTALK_CHAT_BOT_REMOVED_MESSAGE,
  DINGTALK_CHAT_NOT_FOUND_MESSAGE,
  DINGTALK_CHAT_TICKET_INVALID,
  DINGTALK_CHAT_TICKET_INVALID_MESSAGE,
  PermissionMode,
  type DingTalkChatChange,
  type DingTalkChatConfirm,
  type DingTalkChatDisabledReason,
  type DingTalkChatPerson,
  type DingTalkChatRoute,
  type DingTalkChatRoutes,
  type DingTalkChatSession,
} from '@orbit/shared';
import { visibleWhere, type WorkViewer } from '../auth/work-visibility';
import { hashChatTicket } from '../feishu/feishu-chat-route.service';
import { PrismaService } from '../prisma/prisma.service';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { DingTalkGroupService, allowedSendersOf } from './dingtalk-group.service';

/** How many sessions the page offers a group to follow. */
const SESSIONS_OFFERED = 100;

/** What every read of a group needs of its app: who the owner is, and in which organization. */
const APP = { select: { ownerId: true, ownerStaffId: true, ownerCorpId: true } } as const;
type Row = DingTalkChatRouteRow & { app: { ownerId: string; ownerStaffId: string | null; ownerCorpId: string | null } };

/**
 * The groups connected to an account's DingTalk app, as the account sees and changes them (docs/design/dingtalk-bot.md §5;
 * `dingtalk_chat_route`, migration 2454). The owner's `@bot connect` makes the row with a one-time ticket
 * (DingTalkGroupService). `confirm` writes the workspace, the permission mode, who may send and the limits, switches the group
 * on and spends the ticket, in one conditional UPDATE: a ticket works once, until it runs out, and only while whoever asked for
 * it is still the bot's owner.
 */
@Injectable()
export class DingTalkChatRouteService {
  private readonly logger = new Logger(DingTalkChatRouteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly groups: DingTalkGroupService,
  ) {}

  /** `GET /integrations/dingtalk/chats`: the connected groups; and the group a live ticket names, when given one. */
  async list(viewer: WorkViewer, ticket?: string): Promise<DingTalkChatRoutes> {
    const { ownerId } = viewer;
    const rows = await this.prisma.dingTalkChatRoute.findMany({
      where: { app: { ownerId }, confirmedAt: { not: null } }, orderBy: [{ confirmedAt: 'desc' }, { id: 'asc' }], include: { app: APP },
    });
    const pending = ticket === undefined ? null : await this.prisma.dingTalkChatRoute.findFirst({
      where: { app: { ownerId }, ticketHash: hashChatTicket(ticket), ticketExpiresAt: { gt: new Date() } }, include: { app: APP },
    });
    return {
      routes: await Promise.all(rows.map((row) => this.present(viewer, row))),
      pending: pending && {
        chatName: pending.chatName,
        expiresAt: pending.ticketExpiresAt!.toISOString(),
        connected: pending.confirmedAt !== null,
        people: await this.people(pending),
        sessions: await this.sessions(viewer),
      },
    };
  }

  /** `POST /integrations/dingtalk/chats/confirm`. */
  async confirm(viewer: WorkViewer, dto: DingTalkChatConfirm): Promise<DingTalkChatRoute> {
    const { ownerId } = viewer;
    const { session, ...place } = dto.sessionId === undefined ? await this.startingIn(ownerId, dto) : await this.following(viewer, dto.sessionId);
    const app = await this.prisma.dingTalkApp.findUnique({ where: { ownerId }, select: { id: true, ownerStaffId: true } });
    const live = {
      appId: app?.id, ticketHash: hashChatTicket(dto.ticket), ticketStaffId: app?.ownerStaffId ?? '', ticketExpiresAt: { gt: new Date() },
    };
    const target = app && (await this.prisma.dingTalkChatRoute.findFirst({ where: live, include: { app: APP } }));
    // The UPDATE is the claim: of two confirms with one ticket, one matches and the other finds it used.
    const { count } = !target ? { count: 0 } : await this.prisma.dingTalkChatRoute.updateMany({
      where: { id: target.id, ...live },
      data: {
        ...place,
        sessionId: session?.id ?? null,
        allowedSenders: await this.named(target, dto.allowedStaffIds),
        enabled: true,
        disabledReason: null,
        confirmedAt: new Date(),
        ticketHash: null,
        ticketStaffId: null,
        ticketExpiresAt: null,
      },
    });
    if (!target || count === 0) throw new ConflictException({ code: DINGTALK_CHAT_TICKET_INVALID, message: DINGTALK_CHAT_TICKET_INVALID_MESSAGE });
    if (session) {
      // The session belongs to the group from now on, so what it says before anyone speaks there is answered there too.
      await this.prisma.dingTalkThread.createMany({
        data: [{ appId: target.appId, conversationId: target.conversationId, sessionId: session.id, staffId: app!.ownerStaffId!, isGroup: true }], skipDuplicates: true,
      });
      this.logger.log(`account ${ownerId} connected a DingTalk group to session ${session.id}`);
      await this.groups.announce(target.appId, target.conversationId, session.title);
    } else this.logger.log(`account ${ownerId} connected a DingTalk group to workspace ${place.workspaceId} (${place.permissionMode})`);
    return this.presentOne(viewer, target.id);
  }

  /** What a group that starts sessions is confirmed with. The DTO holds all of it when there is no `sessionId`. */
  private async startingIn(ownerId: string, dto: DingTalkChatConfirm) {
    const workspace = await this.prisma.workspace.findFirst({ where: { id: dto.workspaceId!, ownerId, ...VISIBLE_WORKSPACE }, select: { id: true } });
    if (!workspace) throw new NotFoundException('No such workspace.');
    return {
      session: null, workspaceId: workspace.id, permissionMode: dto.permissionMode!,
      maxConcurrentSessions: dto.maxConcurrentSessions!, sessionsPerDay: dto.sessionsPerDay!,
    };
  }

  /** What a group that follows a session is confirmed with. The workspace and the mode are the session's, for display: its turns run as it does. */
  private async following(viewer: WorkViewer, sessionId: string) {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId: viewer.ownerId, deletedAt: null, workspace: { is: VISIBLE_WORKSPACE }, AND: [visibleWhere(viewer, 'session')] }, select: { id: true, title: true, workspaceId: true, permissionMode: true },
    });
    if (!session) throw new NotFoundException('No such session.');
    return { session, workspaceId: session.workspaceId!, permissionMode: session.permissionMode ?? PermissionMode.DEFAULT };
  }

  /** The sessions a group can follow: those the owner wrote to last, in Orbit or in their direct chat (whose openings `ownerLastSentAt` leaves out). */
  private async sessions(viewer: WorkViewer): Promise<DingTalkChatSession[]> {
    const { ownerId } = viewer;
    const direct = await this.prisma.dingTalkThread.findMany({
      where: { app: { ownerId }, isGroup: false, lastSpokenAt: { not: null } }, orderBy: { lastSpokenAt: 'desc' }, take: SESSIONS_OFFERED, select: { sessionId: true, lastSpokenAt: true },
    });
    const offered = { ownerId, deletedAt: null, workspace: { is: VISIBLE_WORKSPACE }, AND: [visibleWhere(viewer, 'session')] };
    const select = { id: true, title: true, workspaceId: true, permissionMode: true, ownerLastSentAt: true } as const;
    const [spoken, sent] = await Promise.all([
      this.prisma.session.findMany({ where: { ...offered, id: { in: direct.map((thread) => thread.sessionId) } }, select }),
      this.prisma.session.findMany({ where: { ...offered, ownerLastSentAt: { not: null } }, orderBy: { ownerLastSentAt: 'desc' }, take: SESSIONS_OFFERED, select }),
    ]);
    const spokenAt = new Map(direct.map((thread) => [thread.sessionId, thread.lastSpokenAt!.getTime()]));
    const lastAt = (row: { id: string; ownerLastSentAt: Date | null }) => Math.max(spokenAt.get(row.id) ?? 0, row.ownerLastSentAt?.getTime() ?? 0);
    return [...new Map([...spoken, ...sent].map((row) => [row.id, row])).values()]
      .sort((a, b) => lastAt(b) - lastAt(a))
      .slice(0, SESSIONS_OFFERED)
      .map(({ id, title, workspaceId, permissionMode }) => ({ id, title, workspaceId: workspaceId!, permissionMode }));
  }

  /** `PATCH /integrations/dingtalk/chats/:id`. A group the bot is not in is not switched on: it is connected again, or the bot is added to it. */
  async change(viewer: WorkViewer, id: string, dto: DingTalkChatChange): Promise<DingTalkChatRoute> {
    const { ownerId } = viewer;
    const row = await this.connected(ownerId, id);
    if (dto.enabled === true && (row.disabledReason === 'BOT_REMOVED' || row.disabledReason === 'BOT_PENDING')) {
      throw new ConflictException({ code: DINGTALK_CHAT_BOT_REMOVED, message: DINGTALK_CHAT_BOT_REMOVED_MESSAGE });
    }
    const switching = dto.enabled === undefined || dto.enabled === row.enabled ? {}
      : dto.enabled ? { enabled: true, disabledReason: null } : { enabled: false, disabledReason: 'OWNER' };
    const { count } = await this.prisma.dingTalkChatRoute.updateMany({
      // Off since it was read: switching it on must not undo that.
      where: { id, app: { ownerId }, ...(dto.enabled === true ? { OR: [{ disabledReason: null }, { disabledReason: 'OWNER' }] } : {}) },
      data: {
        ...switching,
        ...(dto.permissionMode === undefined ? {} : { permissionMode: dto.permissionMode }),
        ...(dto.allowedStaffIds === undefined ? {} : { allowedSenders: await this.named(row, dto.allowedStaffIds) }),
        ...(dto.maxConcurrentSessions === undefined ? {} : { maxConcurrentSessions: dto.maxConcurrentSessions }),
        ...(dto.sessionsPerDay === undefined ? {} : { sessionsPerDay: dto.sessionsPerDay }),
      },
    });
    if (count === 0) throw new NotFoundException(DINGTALK_CHAT_NOT_FOUND_MESSAGE);
    this.logger.log(`account ${ownerId} changed DingTalk group ${id}`);
    return this.presentOne(viewer, id);
  }

  /**
   * `DELETE /integrations/dingtalk/chats/:id`: the group is no longer connected. Its row stays, unconfirmed and off by the owner, since the
   * bot may still be in the group, where the next mention would otherwise open it again (DingTalkGroupService.openNew).
   */
  async remove(ownerId: string, id: string): Promise<{ removed: true }> {
    const { count } = await this.prisma.dingTalkChatRoute.updateMany({
      where: { id, app: { ownerId }, confirmedAt: { not: null } },
      data: {
        enabled: false, disabledReason: 'OWNER', confirmedAt: null, workspaceId: null, permissionMode: null, sessionId: null,
        allowedSenders: Prisma.DbNull, ticketHash: null, ticketStaffId: null, ticketExpiresAt: null,
      },
    });
    if (count === 0) throw new NotFoundException(DINGTALK_CHAT_NOT_FOUND_MESSAGE);
    this.logger.log(`account ${ownerId} removed DingTalk group ${id}`);
    return { removed: true };
  }

  private async connected(ownerId: string, id: string): Promise<Row> {
    const row = await this.prisma.dingTalkChatRoute.findFirst({ where: { id, app: { ownerId }, confirmedAt: { not: null } }, include: { app: APP } });
    if (!row) throw new NotFoundException(DINGTALK_CHAT_NOT_FOUND_MESSAGE);
    return row;
  }

  private async presentOne(viewer: WorkViewer, id: string): Promise<DingTalkChatRoute> {
    return this.present(viewer, await this.connected(viewer.ownerId, id));
  }

  /** The title of the session it follows only for those who may see that session, which in a team may be private to another member. */
  private async present(viewer: WorkViewer, row: Row): Promise<DingTalkChatRoute> {
    const [today] = await this.prisma.$queryRaw<Array<{ sessions: number }>>`
      SELECT count(*)::int AS "sessions" FROM "dingtalk_thread" AS t JOIN "session" AS s ON s."id" = t."session_id" AND s."owner_id" = ${row.app.ownerId}::uuid
      WHERE t."app_id" = ${row.appId}::uuid AND t."conversation_id" = ${row.conversationId} AND t."is_group"
        AND t."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
    return {
      id: row.id,
      chatName: row.chatName,
      followsSession: row.sessionId === null ? null : {
        id: row.sessionId,
        title: (await this.prisma.session.findFirst({ where: { id: row.sessionId, ownerId: row.app.ownerId, AND: [visibleWhere(viewer, 'session')] }, select: { title: true } }))?.title ?? null,
      },
      // The CHECK on a confirmed row holds both.
      workspaceId: row.workspaceId!,
      permissionMode: row.permissionMode!,
      allowedSenders: allowedSendersOf(row.allowedSenders),
      people: await this.people(row),
      maxConcurrentSessions: row.maxConcurrentSessions,
      sessionsPerDay: row.sessionsPerDay,
      sessionsToday: today!.sessions,
      enabled: row.enabled,
      disabledReason: row.disabledReason as DingTalkChatDisabledReason | null,
      confirmedAt: row.confirmedAt!.toISOString(),
    };
  }

  /**
   * Everyone the owner can allow. DingTalk does not tell an app who is in a group, so they are those allowed already and whoever
   * mentioned the bot there while the inbox keeps it, by the name their latest message gave. The owner always may, and is not listed.
   */
  private async people(row: Row): Promise<DingTalkChatPerson[]> {
    const seen = await this.prisma.$queryRaw<DingTalkChatPerson[]>`
      SELECT DISTINCT ON ("payload"->>'senderStaffId') "payload"->>'senderStaffId' AS "staffId", "payload"->>'senderNick' AS "name"
      FROM "dingtalk_inbound_event"
      WHERE "app_id" = ${row.appId}::uuid AND "payload"->>'conversationId' = ${row.conversationId}
        AND "payload"->>'senderCorpId' = ${row.app.ownerCorpId} AND length("payload"->>'senderStaffId') BETWEEN 1 AND 200
      ORDER BY "payload"->>'senderStaffId', "received_at" DESC`;
    const people = new Map((allowedSendersOf(row.allowedSenders) ?? []).map((person) => [person.staffId, person]));
    for (const { staffId, name } of seen) people.set(staffId, { staffId, name: name?.trim().slice(0, 200) || (people.get(staffId)?.name ?? null) });
    if (row.app.ownerStaffId !== null) people.delete(row.app.ownerStaffId);
    return [...people.values()].sort((a, b) => (a.name ?? a.staffId).localeCompare(b.name ?? b.staffId));
  }

  /** The people a list of ids names, as they are stored; null, everyone in the group, is the column's NULL. */
  private async named(row: Row, staffIds: string[] | null): Promise<Prisma.InputJsonValue | typeof Prisma.DbNull> {
    if (staffIds === null) return Prisma.DbNull;
    const names = new Map((await this.people(row)).map((person) => [person.staffId, person.name]));
    return [...new Set(staffIds)].map((staffId) => ({ staffId, name: names.get(staffId) ?? null }));
  }
}
