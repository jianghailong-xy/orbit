import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type DingTalkChatRoute as DingTalkChatRouteRow } from '@prisma/client';
import {
  DINGTALK_CHAT_BOT_REMOVED,
  DINGTALK_CHAT_BOT_REMOVED_MESSAGE,
  DINGTALK_CHAT_NOT_FOUND_MESSAGE,
  DINGTALK_CHAT_TICKET_INVALID,
  DINGTALK_CHAT_TICKET_INVALID_MESSAGE,
  type DingTalkChatChange,
  type DingTalkChatConfirm,
  type DingTalkChatDisabledReason,
  type DingTalkChatPerson,
  type DingTalkChatRoute,
  type DingTalkChatRoutes,
} from '@orbit/shared';
import { hashChatTicket } from '../feishu/feishu-chat-route.service';
import { PrismaService } from '../prisma/prisma.service';
import { VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { allowedSendersOf } from './dingtalk-group.service';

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

  constructor(private readonly prisma: PrismaService) {}

  /** `GET /integrations/dingtalk/chats`: the connected groups; and the group a live ticket names, when given one. */
  async list(ownerId: string, ticket?: string): Promise<DingTalkChatRoutes> {
    const rows = await this.prisma.dingTalkChatRoute.findMany({
      where: { app: { ownerId }, confirmedAt: { not: null } }, orderBy: [{ confirmedAt: 'desc' }, { id: 'asc' }], include: { app: APP },
    });
    const pending = ticket === undefined ? null : await this.prisma.dingTalkChatRoute.findFirst({
      where: { app: { ownerId }, ticketHash: hashChatTicket(ticket), ticketExpiresAt: { gt: new Date() } }, include: { app: APP },
    });
    return {
      routes: await Promise.all(rows.map((row) => this.present(row))),
      pending: pending && {
        chatName: pending.chatName,
        expiresAt: pending.ticketExpiresAt!.toISOString(),
        connected: pending.confirmedAt !== null,
        people: await this.people(pending),
      },
    };
  }

  /** `POST /integrations/dingtalk/chats/confirm`. */
  async confirm(ownerId: string, dto: DingTalkChatConfirm): Promise<DingTalkChatRoute> {
    const workspace = await this.prisma.workspace.findFirst({ where: { id: dto.workspaceId, ownerId, ...VISIBLE_WORKSPACE }, select: { id: true } });
    if (!workspace) throw new NotFoundException('No such workspace.');
    const app = await this.prisma.dingTalkApp.findUnique({ where: { ownerId }, select: { id: true, ownerStaffId: true } });
    const live = {
      appId: app?.id, ticketHash: hashChatTicket(dto.ticket), ticketStaffId: app?.ownerStaffId ?? '', ticketExpiresAt: { gt: new Date() },
    };
    const target = app && (await this.prisma.dingTalkChatRoute.findFirst({ where: live, include: { app: APP } }));
    // The UPDATE is the claim: of two confirms with one ticket, one matches and the other finds it used.
    const { count } = !target ? { count: 0 } : await this.prisma.dingTalkChatRoute.updateMany({
      where: { id: target.id, ...live },
      data: {
        workspaceId: workspace.id,
        permissionMode: dto.permissionMode,
        allowedSenders: await this.named(target, dto.allowedStaffIds),
        maxConcurrentSessions: dto.maxConcurrentSessions,
        sessionsPerDay: dto.sessionsPerDay,
        enabled: true,
        disabledReason: null,
        confirmedAt: new Date(),
        ticketHash: null,
        ticketStaffId: null,
        ticketExpiresAt: null,
      },
    });
    if (!target || count === 0) throw new ConflictException({ code: DINGTALK_CHAT_TICKET_INVALID, message: DINGTALK_CHAT_TICKET_INVALID_MESSAGE });
    this.logger.log(`account ${ownerId} connected a DingTalk group to workspace ${workspace.id} (${dto.permissionMode})`);
    return this.presentOne(ownerId, target.id);
  }

  /** `PATCH /integrations/dingtalk/chats/:id`. A group DingTalk said the bot is gone from is not switched on, only connected again. */
  async change(ownerId: string, id: string, dto: DingTalkChatChange): Promise<DingTalkChatRoute> {
    const row = await this.connected(ownerId, id);
    if (dto.enabled === true && row.disabledReason === 'BOT_REMOVED') {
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
    return this.presentOne(ownerId, id);
  }

  /** `DELETE /integrations/dingtalk/chats/:id`: the group is no longer connected. */
  async remove(ownerId: string, id: string): Promise<{ removed: true }> {
    const { count } = await this.prisma.dingTalkChatRoute.deleteMany({ where: { id, app: { ownerId } } });
    if (count === 0) throw new NotFoundException(DINGTALK_CHAT_NOT_FOUND_MESSAGE);
    this.logger.log(`account ${ownerId} removed DingTalk group ${id}`);
    return { removed: true };
  }

  private async connected(ownerId: string, id: string): Promise<Row> {
    const row = await this.prisma.dingTalkChatRoute.findFirst({ where: { id, app: { ownerId }, confirmedAt: { not: null } }, include: { app: APP } });
    if (!row) throw new NotFoundException(DINGTALK_CHAT_NOT_FOUND_MESSAGE);
    return row;
  }

  private async presentOne(ownerId: string, id: string): Promise<DingTalkChatRoute> {
    return this.present(await this.connected(ownerId, id));
  }

  private async present(row: Row): Promise<DingTalkChatRoute> {
    const [today] = await this.prisma.$queryRaw<Array<{ sessions: number }>>`
      SELECT count(*)::int AS "sessions" FROM "dingtalk_thread" AS t JOIN "session" AS s ON s."id" = t."session_id" AND s."owner_id" = ${row.app.ownerId}::uuid
      WHERE t."app_id" = ${row.appId}::uuid AND t."conversation_id" = ${row.conversationId} AND t."is_group"
        AND t."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
    return {
      id: row.id,
      chatName: row.chatName,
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
