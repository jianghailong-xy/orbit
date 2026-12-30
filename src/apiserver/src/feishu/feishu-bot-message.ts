import type { PrismaClient } from '@prisma/client';
import { feishuDerivedUuid } from './feishu-derived-uuid';
import { quoteOf } from './feishu-quoted-message';

/** The feishu_thread id of a message the bot itself sent: how its chain is told from one a person's message starts. */
export function feishuBotMessageChainId(appId: string, chatId: string, messageId: string): string {
  return feishuDerivedUuid('feishu-bot-message', appId, chatId, messageId);
}

/**
 * Make a message the bot sent in a direct chat — a session's receipt or answer — lead to the session of the chain it was
 * sent in. "Reply in thread" on it starts a thread whose `root_id` is the bot's message, not the chain's root, so it needs
 * a feishu_thread row of its own: the chain's, with the epoch as `last_spoken_at`, since nobody has spoken there yet and
 * the session's answers go to the chain spoken in last. `text` is a session's answer, whose start is kept for a reply to
 * it to quote; a receipt has none. Written once per message, however often it is sent.
 */
export async function registerBotMessage(
  prisma: Pick<PrismaClient, '$executeRaw'>,
  chain: { appId: string; chatId: string; rootMessageId: string },
  messageId: string,
  text: string | null = null,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "feishu_thread" ("id", "owner_id", "app_id", "chat_id", "root_message_id", "session_id", "last_spoken_at", "open_access_open_id", "message_text")
    SELECT ${feishuBotMessageChainId(chain.appId, chain.chatId, messageId)}::uuid, t."owner_id", t."app_id", t."chat_id", ${messageId},
           t."session_id", to_timestamp(0), t."open_access_open_id", ${quoteOf(text)}
    FROM "feishu_thread" t
    WHERE t."app_id" = ${chain.appId} AND t."chat_id" = ${chain.chatId} AND t."root_message_id" = ${chain.rootMessageId}
    ON CONFLICT ("app_id", "chat_id", "root_message_id") DO NOTHING`;
}
