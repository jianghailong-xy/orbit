import http from 'node:http';
import https from 'node:https';
import { addAbortSignal, type Readable } from 'node:stream';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { MAX_UPLOAD_BYTES } from '../attachments/attachments.media';
import { keepMessageFile } from '../attachments/message-file';
import { flagDriveUsage } from '../drive/drive-usage-sql';
import { feishuDerivedUuid as derivedUuid } from '../feishu/feishu-derived-uuid';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { pinPublicHost, resolveHost, type HostResolver } from '../providers/gateway-upstream';
import { readableSecret } from './dingtalk-app.service';
import { DingTalkClient, describeFailure } from './dingtalk-client';
import { dingtalkApiOrigin } from './dingtalk-protocol';

/** How long all of one message's pictures may take: well inside the inbox's lease (dingtalk-timing.ts, 60 s). */
const DOWNLOAD_BUDGET_MS = 25_000;
/** The most pictures one message may carry. */
export const DINGTALK_MAX_IMAGES = 9;

/** Why a message's pictures did not arrive, each a clause of `… was not sent: <reason>.` A group reads them too, so none names Orbit. */
export const DINGTALK_IMAGE_REFUSALS = {
  tooMany: `it has more than ${DINGTALK_MAX_IMAGES} images, the most that can be sent at once`,
  tooLarge: `an image is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB, the most that can be sent here`,
  empty: 'an image is empty',
  failed: "an image couldn't be downloaded. Try sending it again",
} as const;

/** The app and the message whose pictures are kept. */
interface ImagesApp { id: string; ownerId: string; clientId: string }
interface ImagesOf { msgId: string; images: string[] }

/**
 * The pictures of a DingTalk message as attachments of the account's (docs/design/dingtalk-images-model-streaming.md §2), as
 * FeishuAttachments are Feishu's. A row's id is derived from the message and the picture's place in it, so a message handled
 * twice names the same attachments, and the second handling downloads nothing.
 */
@Injectable()
export class DingTalkImages {
  private readonly logger = new Logger(DingTalkImages.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: DingTalkClient,
    private readonly files: FilesService,
  ) {}

  /** Keep every picture of the message for `sessionId` (null: a session not made yet) and answer their ids. One that cannot be kept refuses the message whole, with why. */
  async keep(app: ImagesApp, message: ImagesOf, sessionId: string | null): Promise<string[]> {
    if (message.images.length > DINGTALK_MAX_IMAGES) throw new BadRequestException(DINGTALK_IMAGE_REFUSALS.tooMany);
    const ids = this.idsOf(app, message);
    if (ids.length === 0) return ids;
    const kept = new Set((await this.prisma.attachment.findMany({ where: { id: { in: ids }, ownerId: app.ownerId }, select: { id: true } })).map((row) => row.id));
    const signal = AbortSignal.timeout(DOWNLOAD_BUDGET_MS);
    for (const [i, id] of ids.entries()) {
      if (!kept.has(id)) await this.download(app, message.images[i], { id, ownerId: app.ownerId, sessionId }, signal);
    }
    return ids;
  }

  /** Drop what `keep` kept for a message that was then refused. Never a picture a turn or another session holds. */
  async discard(app: ImagesApp, message: ImagesOf, sessionId: string | null): Promise<void> {
    if (message.images.length === 0) return;
    await this.prisma.attachment.deleteMany({ where: { id: { in: this.idsOf(app, message) }, ownerId: app.ownerId, sessionId, turnId: null } });
    await flagDriveUsage(this.prisma, [app.ownerId]);
  }

  private idsOf(app: ImagesApp, message: ImagesOf): string[] {
    return message.images.map((_code, i) => derivedUuid('dingtalk-image', app.id, message.msgId, String(i)));
  }

  private async download(app: ImagesApp, code: string, row: { id: string; ownerId: string; sessionId: string | null }, signal: AbortSignal): Promise<void> {
    const failed = (reason: string) => this.logger.warn(`dingtalk app ${app.clientId}: a message's image was not downloaded: ${reason}`);
    const refuse = (reason: string): never => {
      failed(reason);
      throw new BadRequestException(DINGTALK_IMAGE_REFUSALS.failed);
    };
    const saved = await this.prisma.dingTalkApp.findUnique({ where: { id: app.id }, select: { clientSecretEnc: true, robotCode: true } });
    const clientSecret = saved && readableSecret(saved.clientSecretEnc);
    if (!saved || !clientSecret) return refuse('the saved Client Secret can no longer be decrypted');
    const answer = await this.client.fileLink({ clientId: app.clientId, clientSecret, robotCode: saved.robotCode }, code, signal);
    if (!answer.ok) return refuse(describeFailure(answer));
    const image = await openLink(answer.link, signal).catch((error: Error) => refuse(error.message));
    const refused = await keepMessageFile(this.files, { ...image, name: null }, row, failed);
    if (refused) throw new BadRequestException(DINGTALK_IMAGE_REFUSALS[refused]);
  }
}

/**
 * Open a link DingTalk gave for a picture. The link is an outside answer, so it is held to what a public file server is: https
 * (DingTalk's own example is http, and the same signed link is asked for over https), every address of its host public, the
 * connection made to the address that was checked, no redirect followed, and no token of ours sent. Only the fake DingTalk of a
 * spec is reached otherwise. What is thrown names the host at most: the link itself lets whoever has it read the picture.
 */
export async function openLink(link: string, signal: AbortSignal, resolve: HostResolver = resolveHost): Promise<{ stream: Readable; contentType: string | null }> {
  if (!URL.canParse(link)) throw new Error('the link is not a URL');
  const url = new URL(link);
  const fake = url.protocol === 'http:' && url.origin === new URL(dingtalkApiOrigin()).origin;
  if (url.protocol === 'http:' && !fake) url.protocol = 'https:';
  if (url.protocol !== 'https:' && !fake) throw new Error('the link is not an https one');
  const pinned = fake ? {} : { lookup: (await pinPublicHost(url.hostname, resolve)).lookup };
  return new Promise((done, fail) => {
    const request = (fake ? http : https).get(url, { ...pinned, agent: false, signal }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        fail(new Error(`${url.hostname} answered HTTP ${response.statusCode}`));
        return;
      }
      const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
      done({ stream: addAbortSignal(signal, response), contentType: type || null });
    });
    request.on('error', (error) => fail(new Error(`${url.hostname}: ${error.message}`)));
  });
}
