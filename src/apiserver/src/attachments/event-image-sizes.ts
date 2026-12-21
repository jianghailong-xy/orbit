import { attachmentLinkIds, RunEventType, toUuid, type EventImageSizes, type ImageSize } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

type Payload = Record<string, unknown>;

/**
 * Write the stored pixel size of each image a transcript event shows into the event, so a client reserves the picture's
 * space before its bytes arrive (migration 2335). A `user` event's `payload.attachments[]` items get `width` and
 * `height`; a `user` or `assistant` event whose text links `orbit-attachment:<id>` gets `payload.imageSizes`, keyed by the
 * id as the text writes it. Only rows of `ownerId` whose size is known are read, so an id that is another account's, an
 * older row or a file that is no image adds nothing, and the event stays as it was.
 *
 * Called by the runner event ingest (runner-api.controller.ts ingestSteps) before the events are stored and announced:
 * whichever engine and runner path wrote an attachment's ref or its link, the size reaches every client the same way.
 * One read, and none for a batch that names no attachment.
 */
export async function addEventImageSizes(
  db: Pick<Prisma.TransactionClient, 'attachment'>,
  ownerId: string,
  events: Array<{ type: string; payload: unknown }>,
): Promise<void> {
  const shown = events.filter((event) => (event.type === RunEventType.USER || event.type === RunEventType.ASSISTANT)
    && !!event.payload && typeof event.payload === 'object');
  const named = new Map<string, string>(); // as written → uuid
  const name = (id: unknown) => {
    if (typeof id !== 'string' || named.has(id)) return;
    try {
      named.set(id, toUuid(id));
    } catch {
      // Not an attachment id: nothing to look up.
    }
  };
  for (const event of shown) {
    const payload = event.payload as Payload;
    if (Array.isArray(payload.attachments)) for (const ref of payload.attachments) name((ref as { id?: unknown } | null)?.id);
    if (typeof payload.text === 'string') attachmentLinkIds(payload.text).forEach(name);
  }
  if (named.size === 0) return;
  const rows = await db.attachment.findMany({
    where: { ownerId, id: { in: [...new Set(named.values())] }, width: { not: null }, height: { not: null } },
    select: { id: true, width: true, height: true },
  });
  if (rows.length === 0) return;
  const byUuid = new Map(rows.map((row) => [row.id, { width: row.width!, height: row.height! }]));
  const sizeOf = (id: unknown): ImageSize | undefined =>
    typeof id === 'string' && named.has(id) ? byUuid.get(named.get(id)!) : undefined;
  for (const event of shown) {
    let payload = event.payload as Payload;
    if (Array.isArray(payload.attachments)) {
      const attachments = payload.attachments.map((ref) => {
        const size = sizeOf((ref as { id?: unknown } | null)?.id);
        return size ? { ...(ref as object), ...size } : ref;
      });
      payload = { ...payload, attachments };
    }
    if (typeof payload.text === 'string') {
      const imageSizes: EventImageSizes = {};
      for (const id of attachmentLinkIds(payload.text)) {
        const size = sizeOf(id);
        if (size) imageSizes[id] = size;
      }
      if (Object.keys(imageSizes).length > 0) payload = { ...payload, imageSizes };
    }
    event.payload = payload;
  }
}
