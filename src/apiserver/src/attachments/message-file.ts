import { open } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { Prisma } from '@prisma/client';
import { TempFileTooLargeError, filesDirFrom, removeTempFile, uploadTempDir, writeHashedTempFile } from '../files/file-store';
import type { FilesService } from '../files/files.service';
import { COMPOSER_IMAGE_TYPES, MAX_UPLOAD_BYTES, imageBytesMatch } from './attachments.media';

/** Why a file of a chat message was not kept. */
export type MessageFileRefusal = 'tooLarge' | 'empty' | 'failed';

/**
 * Keep one file of a message sent to a bot (Feishu, DingTalk) as an attachment under `row.id`, which its caller derives from
 * the message, so another worker that kept it first is no error. Null once it is kept. `failed` is told why, for a log.
 */
export async function keepMessageFile(
  files: FilesService,
  file: { stream: Readable; contentType: string | null; name: string | null },
  row: { id: string; ownerId: string; sessionId: string | null },
  failed: (reason: string) => void,
): Promise<MessageFileRefusal | null> {
  let written;
  try {
    written = await writeHashedTempFile(file.stream, uploadTempDir(filesDirFrom()), undefined, MAX_UPLOAD_BYTES);
  } catch (error) {
    if (error instanceof TempFileTooLargeError) return 'tooLarge';
    failed((error as Error).message);
    return 'failed';
  }
  try {
    if (written.size === 0) return 'empty';
    const mimetype = (await sniffedType(written.path)) ?? file.contentType ?? 'application/octet-stream';
    const originalname = file.name ?? `image.${mimetype.startsWith('image/') ? mimetype.slice('image/'.length) : 'bin'}`;
    await files.createAttachment({ ...written, fieldname: 'file', originalname, mimetype }, row);
  } catch (error) {
    // Another worker handling the same event kept it first.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  } finally {
    await removeTempFile(written.path);
  }
  return null;
}

/**
 * The type a file's own first bytes say, for the kinds an engine is shown rather than handed as a file: an engine
 * refuses an image whose declared type is not its real one, and a chat's server may call either a plain binary.
 */
async function sniffedType(path: string): Promise<string | null> {
  const handle = await open(path, 'r');
  try {
    const { buffer } = await handle.read(Buffer.alloc(16), 0, 16, 0);
    if (buffer.toString('latin1').startsWith('%PDF-')) return 'application/pdf';
    return COMPOSER_IMAGE_TYPES.find((type) => imageBytesMatch(type, buffer)) ?? null;
  } finally {
    await handle.close();
  }
}
