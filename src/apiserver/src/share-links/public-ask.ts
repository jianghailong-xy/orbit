import type { Prisma } from '@prisma/client';
import { type HelpAskMessage, UI_LANGUAGES } from '@orbit/shared';
import { uiTranslator } from '../common/ui-language';
import { messagesOf, statusOf } from '../help/help-ask';
import type { PrismaService } from '../prisma/prisma.service';
import { linkNotFound } from './share-link';

/**
 * What a public link to a conversation with the Orbit Assistant shows (docs/share-links-design.md §11): its questions, its
 * answers and the images put in its questions. Never the page it was asked from, the machine checks, the action cards or the
 * feedback, nor why an answer failed.
 */

export interface PublicAskMessage {
  role: 'user' | 'assistant';
  text: string;
  at: string;
  /** An answer that never came. */
  failed?: true;
  attachmentIds?: string[];
}

export interface PublicAsk {
  title: string;
  /** The last question is still being answered. */
  working: boolean;
  messages: PublicAskMessage[];
}

/** How much an assistant link holds: its questions and answers. */
export interface AskShareCounts {
  messages: number;
}

/** An answer's links to the owner's own sessions, machines, settings and questions read as their words: only help articles stay. */
const ACCOUNT_LINK = /\[([^\]\n]*)\]\(orbit:\/(?!help\/(?!questions(?:\/|\))))[^)\n]*\)/gu;

/**
 * The messages a visitor reads. The question that sends a machine's checks names the machine, and its answer says what they
 * found, so that exchange is left out whole. The question is told by its words (help-ask.ts#sendCheck), in any language, for
 * each machine whose checks were sent.
 */
function shownMessages(messages: readonly HelpAskMessage[], machines: readonly string[]): PublicAskMessage[] {
  const checks = new Set(
    machines.flatMap((machine) => UI_LANGUAGES.map(({ code }) => uiTranslator(code).t('server.helpAskChecksQuestion', { machine }))),
  );
  let hidden = false;
  return messages.flatMap((m): PublicAskMessage[] => {
    if (m.role === 'user') hidden = checks.has(m.text);
    if (hidden) return [];
    return [{
      role: m.role,
      text: m.error ? '' : m.role === 'assistant' ? m.text.replace(ACCOUNT_LINK, '$1') : m.text,
      at: m.at,
      ...(m.error ? { failed: true as const } : {}),
      ...(m.attachmentIds?.length ? { attachmentIds: m.attachmentIds } : {}),
    }];
  });
}

export async function readPublicAsk(prisma: PrismaService, ownerId: string, id: string): Promise<PublicAsk> {
  const row = await prisma.helpAskConversation.findFirst({
    where: { id, ownerId },
    select: {
      title: true, status: true, updatedAt: true, messages: true,
      probes: { where: { state: 'SENT' }, select: { machine: true } },
    },
  });
  if (!row) throw linkNotFound();
  const status = statusOf(row, Date.now());
  const messages = shownMessages(messagesOf(row.messages), row.probes.map((probe) => probe.machine));
  // The wait went stale with the question last, as help-ask.ts#get says it.
  if (status === 'failed' && messages.at(-1)?.role === 'user') {
    messages.push({ role: 'assistant', text: '', at: row.updatedAt.toISOString(), failed: true });
  }
  return { title: row.title, working: status === 'working' && messages.at(-1)?.role === 'user', messages };
}

/** The image `id` as one of the shown questions carries it, or the one 404. */
export async function publicAskAttachmentWhere(
  prisma: PrismaService, ownerId: string, askId: string, id: string,
): Promise<Prisma.AttachmentWhereInput> {
  const { messages } = await readPublicAsk(prisma, ownerId, askId);
  if (!messages.some((m) => m.attachmentIds?.includes(id))) throw linkNotFound();
  return { id, ownerId };
}

export async function askShareCounts(prisma: PrismaService, ownerId: string, id: string): Promise<AskShareCounts> {
  return { messages: (await readPublicAsk(prisma, ownerId, id)).messages.length };
}
