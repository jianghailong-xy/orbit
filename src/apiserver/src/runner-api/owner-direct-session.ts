import { ForbiddenException } from '@nestjs/common';
import { OWNER_SESSION_REQUIRED } from '@orbit/shared';
import { feishuDerivedUuid } from '../feishu/feishu-direct.service';
import type { PrismaService } from '../prisma/prisma.service';

const MAX_ANCESTRY_DEPTH = 12;

/**
 * Verify that `sessionId` (and every session in its ancestry: `rootSessionId`, `parentSessionId` chain,
 * and `ConversationTurn.senderSessionId` senders) belongs exclusively to direct owner interaction — never
 * a non-owner Feishu user, a Feishu group topic (even after its route is deleted, or started by the owner,
 * since `feishu_outbox` replies back into the group), a DingTalk group's session likewise, or an invited `ORBIT_GUEST` session (docs/design/feishu-agent-setup.md §4.3).
 */
export async function assertOwnerDirectSession(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
): Promise<void> {
  const ancestry = await collectSessionAncestry(prisma, ownerId, sessionId);
  if (ancestry.length === 0) return;

  const [externalTurn, activeGuest, threads, dingtalkGroup] = await Promise.all([
    prisma.conversationTurn.findFirst({
      where: { sessionId: { in: ancestry }, externalSenderSource: { not: null } },
      select: { id: true },
    }),
    prisma.sessionGuest.findFirst({
      where: { sessionId: { in: ancestry }, removedAt: null },
      select: { id: true },
    }),
    prisma.feishuThread.findMany({
      where: { ownerId, sessionId: { in: ancestry } },
      select: { appId: true, chatId: true, rootMessageId: true, sessionId: true, openAccessOpenId: true, isGroup: true },
    }),
    prisma.dingTalkThread.findFirst({
      where: { app: { ownerId }, sessionId: { in: ancestry }, isGroup: true },
      select: { sessionId: true },
    }),
  ]);

  if (externalTurn || activeGuest || dingtalkGroup) {
    throw ownerSessionRequired();
  }

  if (threads.length > 0) {
    for (const thread of threads) {
      if (thread.openAccessOpenId !== null || thread.isGroup) throw ownerSessionRequired();
      if (thread.sessionId === feishuDerivedUuid('feishu-group-session', thread.appId, thread.rootMessageId)) {
        throw ownerSessionRequired();
      }
    }
    const chatIds = [...new Set(threads.map((t) => t.chatId))];
    const groupRoute = await prisma.feishuChatRoute.findFirst({
      where: { ownerId, chatId: { in: chatIds } },
      select: { id: true },
    });
    if (groupRoute) throw ownerSessionRequired();
  }
}

async function collectSessionAncestry(
  prisma: PrismaService,
  ownerId: string,
  startSessionId: string,
): Promise<string[]> {
  const visited = new Set<string>([startSessionId]);
  let frontier: string[] = [startSessionId];

  for (let depth = 0; depth < MAX_ANCESTRY_DEPTH && frontier.length > 0; depth++) {
    const [sessions, senderTurns] = await Promise.all([
      prisma.session.findMany({
        where: { ownerId, id: { in: frontier } },
        select: { parentSessionId: true, rootSessionId: true },
      }),
      prisma.conversationTurn.findMany({
        where: { sessionId: { in: frontier }, senderSessionId: { not: null } },
        select: { senderSessionId: true },
        distinct: ['senderSessionId'],
      }),
    ]);

    const next: string[] = [];
    const enqueue = (id: string | null | undefined) => {
      if (id && !visited.has(id)) {
        visited.add(id);
        next.push(id);
      }
    };
    for (const s of sessions) {
      enqueue(s.parentSessionId);
      enqueue(s.rootSessionId);
    }
    for (const t of senderTurns) {
      enqueue(t.senderSessionId);
    }
    frontier = next;
  }

  return [...visited];
}

function ownerSessionRequired(): ForbiddenException {
  return new ForbiddenException({
    code: OWNER_SESSION_REQUIRED,
    message: 'Settings and integration tools are only available in the account owner’s direct sessions.',
  });
}
