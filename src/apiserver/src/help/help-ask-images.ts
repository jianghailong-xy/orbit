import { BadRequestException } from '@nestjs/common';
import { HELP_ASK_IMAGES, toUuid, type HelpAskMessage } from '@orbit/shared';
import { COMPOSER_IMAGE_TYPES, MAX_COMPOSER_IMAGE_BYTES } from '../attachments/attachments.media';
import { humanErrorBody } from '../common/human-error';
import type { FilesService } from '../files/files.service';
import type { PrismaService } from '../prisma/prisma.service';

// The images a person puts in an Ask (docs/guide-in-ask-design.md §4.9, board 09 part 3): uploaded as any composer's are
// (POST /attachments), named by their ids on the question, given to the model with it, and sent on with a feedback report.

const refused = () => new BadRequestException(humanErrorBody(
  `attachmentIds must name at most ${HELP_ASK_IMAGES} of your own PNG, JPEG, WebP or GIF images of up to 5 MB`,
  'server.errHelpAskImages',
  { count: String(HELP_ASK_IMAGES) },
));

/** The ids a body names, as UUIDs, each once; none when it names none. */
export function readImageIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw refused();
  try {
    return [...new Set(value.map((id: string) => toUuid(id)))];
  } catch {
    throw refused();
  }
}

/** The images of one question, each held to be the caller's own upload that belongs to nothing else yet. */
export async function questionImages(prisma: PrismaService, ownerId: string, body: unknown): Promise<string[]> {
  const ids = readImageIds((body as { attachmentIds?: unknown } | null)?.attachmentIds);
  if (ids.length === 0) return ids;
  if (ids.length > HELP_ASK_IMAGES) throw refused();
  const found = await prisma.attachment.count({
    where: {
      id: { in: ids }, ownerId, sessionId: null, turnId: null, taskId: null, expiredAt: null,
      mimeType: { in: [...COMPOSER_IMAGE_TYPES] }, sizeBytes: { lte: MAX_COMPOSER_IMAGE_BYTES },
    },
  });
  if (found !== ids.length) throw refused();
  return ids;
}

/**
 * The conversation's newest HELP_ASK_IMAGES images as data URLs by attachment id, for the model. No more than one
 * question may carry: at 5 MB each they stay under DeepSeek's 48 MiB request. One whose bytes are gone is left out.
 */
export async function readConversationImages(files: FilesService, ownerId: string, messages: readonly HelpAskMessage[]): Promise<Map<string, string>> {
  const ids = messages.flatMap((m) => m.attachmentIds ?? []).slice(-HELP_ASK_IMAGES);
  const read = await Promise.all(ids.map(async (id) => {
    const file = await files.read({ id, ownerId }).catch(() => null);
    return file ? [[id, `data:${file.mimeType};base64,${file.data.toString('base64')}`] as const] : [];
  }));
  return new Map(read.flat());
}
