import { open } from 'node:fs/promises';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { COMPOSER_IMAGE_TYPES, MAX_UPLOAD_BYTES, imageBytesMatch } from '../attachments/attachments.media';
import { flagDriveUsage } from '../drive/drive-usage-sql';
import { TempFileTooLargeError, filesDirFrom, removeTempFile, uploadTempDir, writeHashedTempFile } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { feishuDerivedUuid } from './feishu-derived-uuid';
import type { FeishuMessageFile } from './feishu-message-content';
import { FeishuOutbound } from './feishu-outbound';
import { credentialsOf, type FeishuOwnerApp } from './feishu-owner.service';

/** How long all of one message's files may take: inside the inbox's lease (feishu-timing.ts, 60 s). */
const DOWNLOAD_BUDGET_MS = 45_000;

/** Feishu's code for a call whose permission the app was not granted. */
const SCOPE_NOT_GRANTED = 99991672;
/** Feishu's code for a resource over its own download limit (100 MB). */
const OVER_FEISHU_LIMIT = 234037;

/**
 * Why a message's files did not arrive, each a clause of `… didn't start a session: <reason>.` Read by people other
 * than the account's owner too, so none names Orbit (§15.1).
 */
export const FEISHU_FILE_REFUSALS = {
  notPermitted:
    "the bot isn't allowed to download files yet. Its owner needs to add the im:message:readonly permission to the app in the developer console and publish a new version",
  tooLarge: `a file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB, the most that can be sent here`,
  empty: 'a file is empty',
  failed: "a file couldn't be downloaded. Try sending it again",
} as const;

/** The message whose files are kept. */
export interface FeishuFilesOf {
  messageId: string;
  files: FeishuMessageFile[];
}

/**
 * The files of a Feishu message as attachments of the account's (docs/feishu-bot-design.md §7.3), for the turn or
 * session the message becomes. A row's id is derived from the message and the file, so an event handled twice (§7.1)
 * names the same attachments: the second handling downloads nothing, and a turn's replay compares equal.
 */
@Injectable()
export class FeishuAttachments {
  private readonly logger = new Logger(FeishuAttachments.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbound: FeishuOutbound,
    private readonly files: FilesService,
  ) {}

  /**
   * Keep every file of the message for `sessionId` (null: a session not made yet) and answer their ids. One that cannot
   * be kept refuses the message whole, with why.
   */
  async keep(app: FeishuOwnerApp, message: FeishuFilesOf, sessionId: string | null): Promise<string[]> {
    const ids: string[] = [];
    if (message.files.length === 0) return ids;
    const signal = AbortSignal.timeout(DOWNLOAD_BUDGET_MS);
    for (const file of message.files) {
      const id = this.idOf(app, message, file);
      const kept = await this.prisma.attachment.findFirst({ where: { id, ownerId: app.ownerId }, select: { id: true } });
      if (!kept) await this.download(app, message.messageId, file, id, sessionId, signal);
      ids.push(id);
    }
    return ids;
  }

  /** Drop what `keep` kept for a message that was then refused. Never a file a turn or another session holds. */
  async discard(app: FeishuOwnerApp, message: FeishuFilesOf, sessionId: string | null): Promise<void> {
    if (message.files.length === 0) return;
    await this.prisma.attachment.deleteMany({
      where: { id: { in: message.files.map((file) => this.idOf(app, message, file)) }, ownerId: app.ownerId, sessionId, turnId: null },
    });
    await flagDriveUsage(this.prisma, [app.ownerId]);
  }

  private idOf(app: FeishuOwnerApp, message: FeishuFilesOf, file: FeishuMessageFile): string {
    return feishuDerivedUuid('feishu-attachment', app.appId, message.messageId, file.key);
  }

  private async download(
    app: FeishuOwnerApp, messageId: string, file: FeishuMessageFile, id: string, sessionId: string | null, signal: AbortSignal,
  ): Promise<void> {
    const credentials = credentialsOf(app);
    if (!credentials) throw new BadRequestException(FEISHU_FILE_REFUSALS.failed);
    const resource = await this.outbound.messageResource(credentials, messageId, file, signal);
    if (!resource.ok) {
      throw new BadRequestException(
        resource.feishuCode === SCOPE_NOT_GRANTED ? FEISHU_FILE_REFUSALS.notPermitted
          : resource.feishuCode === OVER_FEISHU_LIMIT ? FEISHU_FILE_REFUSALS.tooLarge
            : FEISHU_FILE_REFUSALS.failed,
      );
    }
    let written;
    try {
      written = await writeHashedTempFile(resource.stream, uploadTempDir(filesDirFrom()), undefined, MAX_UPLOAD_BYTES);
    } catch (error) {
      if (error instanceof TempFileTooLargeError) throw new BadRequestException(FEISHU_FILE_REFUSALS.tooLarge);
      this.logger.warn(`feishu app ${app.appId}: a message's file was not kept: ${(error as Error).message}`);
      throw new BadRequestException(FEISHU_FILE_REFUSALS.failed);
    }
    try {
      if (written.size === 0) throw new BadRequestException(FEISHU_FILE_REFUSALS.empty);
      const mimetype = (await sniffedType(written.path)) ?? resource.contentType ?? 'application/octet-stream';
      const originalname = file.name ?? `image.${mimetype.startsWith('image/') ? mimetype.slice('image/'.length) : 'bin'}`;
      await this.files.createAttachment({ ...written, fieldname: 'file', originalname, mimetype }, { id, ownerId: app.ownerId, sessionId });
    } catch (error) {
      // Another worker handling the same event kept it first.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    } finally {
      await removeTempFile(written.path);
    }
  }
}

/**
 * The type a file's own first bytes say, for the kinds an engine is shown rather than handed as a file: an engine
 * refuses an image whose declared type is not its real one, and Feishu may call either a plain binary.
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
