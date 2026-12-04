import { HttpException, HttpStatus, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { messageOf } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { INCOMING_PREFIX } from '../files/s3-file-store';
import { PrismaService } from '../prisma/prisma.service';
import { DriveChunksService } from './drive-chunks.service';
import { noteDriveDirectProbe } from './drive-direct-metrics';
import { DriveQuotaService } from './drive-quota.service';
import { DriveService } from './drive.service';

/**
 * A chunk smaller than this goes through the chunk door: a direct write costs a grant, a PUT and a confirm where the
 * door costs one request (design §3.3).
 */
export const DRIVE_DIRECT_MIN_BYTES = 1024 * 1024;
/** How long a presigned URL opens its one object. */
export const DRIVE_DIRECT_URL_TTL_SECONDS = 5 * 60;
/** How often the integrity probe runs after the one at start. */
export const DRIVE_DIRECT_PROBE_INTERVAL_MS = 60 * 60 * 1000;
export const DRIVE_CHUNK_GRANT_INVALID = 'DRIVE_CHUNK_GRANT_INVALID';

/** The signing domain: a key of its own derived from JWT_SECRET, as the download links have theirs. */
const KEY_DERIVATION_DOMAIN = 'orbit-drive-chunk-grant-v1';
const PROBE_BYTES = 1024;
const PROBE_REQUEST_TIMEOUT_MS = 30_000;

export interface DriveChunkRef {
  idx: number;
  sha256: string;
  size: number;
}

export type DriveChunkGrant =
  | { idx: number; status: 'HELD' }
  | { idx: number; status: 'DOOR' }
  | { idx: number; status: 'DIRECT'; grantId: string; url: string; headers: Record<string, string>; expiresAt: string };

export interface DriveChunkConfirmation {
  idx: number;
  status: 'KEPT' | 'RESEND';
}

/**
 * Direct chunk transfer (docs/drive-direct-s3-transfer-design.md): chunk bytes go between a runner and the bucket, and
 * this keeps every decision about them.
 *
 *   - A grant answers each chunk HELD (the account holds the bytes; the staging names them now), DOOR (send it through the
 *     chunk door) or DIRECT, with a presigned PUT to a key of the grant's own, `incoming/<grantId>`. Never to the content's
 *     name: objects under `files/` are shared by every account with the same bytes, so a staging row is written only for
 *     an account that showed it had them.
 *   - A confirm looks at `incoming/<grantId>` and keeps it only when the bucket itself says it holds the granted length
 *     and sha256, then copies it to its name inside the bucket, in `FilesService.store`'s order.
 *   - A read is redirected to a presigned GET.
 *
 * All of it is off, every grant DOOR and every read streamed, without ORBIT_DRIVE_S3_DIRECT_ENDPOINT, and while this
 * process's last integrity probe has not passed: with direct writes the bucket is the only thing that hashes a chunk, so
 * the probe proves at start and every hour that it refuses a body that does not hash to what was signed.
 */
@Injectable()
export class DriveDirectService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DriveDirectService.name);
  private readonly grantKey: Buffer;
  private probePassed = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly drive: DriveService,
    private readonly chunks: DriveChunksService,
    // DriveModule provides it. A test harness without it limits no Drive.
    @Optional() private readonly quota?: DriveQuotaService,
  ) {
    const rootSecret = config.get<string>('JWT_SECRET');
    if (!rootSecret) throw new Error('JWT_SECRET is required');
    this.grantKey = createHmac('sha256', rootSecret).update(KEY_DERIVATION_DOMAIN).digest();
  }

  onApplicationBootstrap(): void {
    if (!this.files.directSigner) return;
    // The start does not wait for the bucket; until the probe has passed, chunks go through the door.
    void this.probe();
    this.timer = setInterval(() => void this.probe(), DRIVE_DIRECT_PROBE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Whether chunks go direct now: the deployment names a direct endpoint, and the last probe of it passed. */
  get on(): boolean {
    return this.files.directSigner !== null && this.probePassed;
  }

  /** What each of `chunks` of the staging does next (design §3.1). The caller has checked the staging. */
  async grant(ownerId: string, stagingId: string, chunks: DriveChunkRef[]): Promise<{ chunks: DriveChunkGrant[] }> {
    const held = new Set(await this.drive.heldChunks(ownerId, chunks));
    const toSend = chunks.filter((chunk) => !held.has(chunk.sha256));
    // One check for the batch's sum, not one per chunk against the same cached figure. Nothing is stamped on file_blob
    // here: naming a sha256 without sending its bytes holds nothing from deletion.
    await this.quota?.assertRoom(ownerId, toSend.reduce((sum, chunk) => sum + chunk.size, 0));
    const signer = this.on ? this.files.directSigner : null;
    const expiresAt = new Date(Date.now() + DRIVE_DIRECT_URL_TTL_SECONDS * 1000).toISOString();
    const answers: DriveChunkGrant[] = [];
    for (const chunk of chunks) {
      if (held.has(chunk.sha256)) {
        await this.chunks.holdChunk(ownerId, stagingId, chunk.idx, chunk.sha256, chunk.size, false);
        answers.push({ idx: chunk.idx, status: 'HELD' });
      } else if (!signer || chunk.size < DRIVE_DIRECT_MIN_BYTES) {
        answers.push({ idx: chunk.idx, status: 'DOOR' });
      } else {
        const grantId = this.newGrantId(ownerId, stagingId, chunk);
        const put = signer.presignPut(INCOMING_PREFIX + grantId, chunk.size, chunk.sha256, DRIVE_DIRECT_URL_TTL_SECONDS);
        answers.push({ idx: chunk.idx, status: 'DIRECT', grantId, url: put.url, headers: put.headers, expiresAt });
      }
    }
    // A long batch is not idle to the sleep hold (technical design §8.1).
    await this.prisma.driveStaging.updateMany({ where: { id: stagingId, ownerId }, data: { touchedAt: new Date() } });
    return { chunks: answers };
  }

  /**
   * Keep each chunk whose grant's PUT the bucket accepted (design §3.1). KEPT: the staging names the chunk. RESEND:
   * nothing the bucket vouches for is at the grant's key, so the writer sends the chunk again, by a new grant or through
   * the door. A grant this server did not sign for exactly this chunk of this staging is refused. Repeating a confirm
   * answers KEPT again.
   */
  async confirm(
    ownerId: string,
    stagingId: string,
    chunks: Array<DriveChunkRef & { grantId: string }>,
  ): Promise<{ chunks: DriveChunkConfirmation[] }> {
    for (const chunk of chunks) {
      if (!this.grantIsFor(chunk.grantId, ownerId, stagingId, chunk)) {
        throw new HttpException(
          { code: DRIVE_CHUNK_GRANT_INVALID, message: `Chunk ${chunk.idx} names a grant that was not given for it.`, idx: chunk.idx },
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    const answers: DriveChunkConfirmation[] = [];
    for (const chunk of chunks) {
      answers.push({ idx: chunk.idx, status: (await this.confirmOne(ownerId, stagingId, chunk)) ? 'KEPT' : 'RESEND' });
    }
    return { chunks: answers };
  }

  private async confirmOne(ownerId: string, stagingId: string, chunk: DriveChunkRef & { grantId: string }): Promise<boolean> {
    // Confirmed before: the row a first confirm wrote for this grant's chunk is there, and its incoming object is gone.
    const kept = async () => {
      const row = await this.prisma.driveStagingChunk.findUnique({ where: { stagingId_idx: { stagingId, idx: chunk.idx } } });
      return row !== null && row.ownerId === ownerId && row.sha256 === chunk.sha256 && row.sizeBytes === chunk.size;
    };
    if (await kept()) return true;
    const bucket = this.files.bucket;
    // A probe that failed since the grant: what the bucket says of this object is not relied on either.
    if (!bucket || !this.on) return false;
    await this.quota?.assertRoom(ownerId, chunk.size, chunk.sha256);
    const key = INCOMING_PREFIX + chunk.grantId;
    const incoming = await bucket.headIncoming(key);
    // Nothing there: nothing was sent, or the same confirm, running beside this one, has just kept and removed it.
    if (!incoming) return kept();
    // The bucket's own checksum is the proof that it hashed the bytes it kept. One that is missing is a bucket that
    // checked nothing, never "a bucket that returns none".
    if (incoming.sizeBytes !== chunk.size || incoming.checksumSha256 !== chunk.sha256) {
      await this.removeIncoming(key);
      return false;
    }
    await this.files.storeIncoming(key, incoming.etag, chunk.sha256, chunk.size);
    await this.chunks.holdChunk(ownerId, stagingId, chunk.idx, chunk.sha256, chunk.size);
    await this.removeIncoming(key);
    return true;
  }

  /** A presigned GET of the chunk `sha256`'s bytes in the bucket, or null while reads are not direct. */
  readUrl(sha256: string): string | null {
    const bucket = this.files.bucket;
    const signer = this.on ? this.files.directSigner : null;
    return bucket && signer ? signer.presignGet(bucket.keyOf(sha256), DRIVE_DIRECT_URL_TTL_SECONDS) : null;
  }

  /**
   * The integrity probe (design §4.1), through the direct endpoint with presigned URLs as a writer has them: a body with
   * one byte changed, a checksum other than the signed one and no checksum at all must each be refused and leave nothing;
   * the right body must be accepted, come back on HEAD with the checksum the bucket computed, and read back through a
   * presigned GET. Direct transfer is on exactly while the last run passed. It never throws.
   */
  async probe(): Promise<boolean> {
    try {
      await this.runProbe();
      if (!this.probePassed) this.logger.log('direct chunk transfer is on: the integrity probe of the direct S3 endpoint passed');
      this.probePassed = true;
    } catch (error) {
      this.probePassed = false;
      this.logger.warn(`direct chunk transfer is off, chunks go through the apiserver: the integrity probe failed: ${messageOf(error)}`);
    }
    noteDriveDirectProbe(this.probePassed);
    return this.probePassed;
  }

  private async runProbe(): Promise<void> {
    const bucket = this.files.bucket;
    const signer = this.files.directSigner;
    if (!bucket || !signer) throw new Error('no direct endpoint is set');
    const key = `${INCOMING_PREFIX}probe-${randomBytes(16).toString('hex')}`;
    const body = randomBytes(PROBE_BYTES);
    const sha256 = createHash('sha256').update(body).digest('hex');
    const changed = Buffer.from(body);
    changed[PROBE_BYTES / 2] ^= 1;
    const put = signer.presignPut(key, body.length, sha256, 60);
    const accepted = (status: number) => status >= 200 && status < 300;
    try {
      if (accepted((await probeRequest('PUT', key, put.url, put.headers, changed)).status)) {
        throw new Error('the bucket accepted a body with one byte changed');
      }
      const ownChecksum = { ...put.headers, 'x-amz-checksum-sha256': createHash('sha256').update(changed).digest('base64') };
      if (accepted((await probeRequest('PUT', key, put.url, ownChecksum, changed)).status)) {
        throw new Error('the bucket accepted a checksum other than the signed one');
      }
      if (accepted((await probeRequest('PUT', key, put.url, {}, changed)).status)) {
        throw new Error('the bucket accepted a PUT without the signed checksum');
      }
      if (await bucket.headIncoming(key)) throw new Error('the bucket kept a PUT it refused');
      const kept = await probeRequest('PUT', key, put.url, put.headers, body);
      if (kept.status !== 200) throw new Error(`the bucket refused the right body (${kept.status})`);
      const incoming = await bucket.headIncoming(key);
      if (incoming?.sizeBytes !== body.length || incoming.checksumSha256 !== sha256) {
        throw new Error('the bucket returned no checksum, or another one, for the body it accepted');
      }
      const read = await probeRequest('GET', key, signer.presignGet(key, 60), {});
      if (read.status !== 200 || !read.body.equals(body)) throw new Error(`a presigned GET did not return the body (${read.status})`);
    } finally {
      await this.removeIncoming(key);
    }
  }

  /** Remove an incoming object; a failure is left to the bucket's lifecycle rule on `incoming/` (design §4.3). */
  private async removeIncoming(key: string): Promise<void> {
    try {
      await this.files.bucket?.removeIncoming(key);
    } catch (error) {
      this.logger.warn(`could not remove ${key.slice(0, INCOMING_PREFIX.length + 12)}…: ${messageOf(error)}`);
    }
  }

  /** 128 random bits and an HMAC binding them to this chunk of this staging of this owner: not forged, not used for another. */
  private newGrantId(ownerId: string, stagingId: string, chunk: DriveChunkRef): string {
    const nonce = randomBytes(16).toString('hex');
    return nonce + this.grantMac(nonce, ownerId, stagingId, chunk).toString('hex');
  }

  private grantIsFor(grantId: string, ownerId: string, stagingId: string, chunk: DriveChunkRef): boolean {
    if (!/^[0-9a-f]{96}$/.test(grantId)) return false;
    return timingSafeEqual(Buffer.from(grantId.slice(32), 'hex'), this.grantMac(grantId.slice(0, 32), ownerId, stagingId, chunk));
  }

  private grantMac(nonce: string, ownerId: string, stagingId: string, chunk: DriveChunkRef): Buffer {
    return createHmac('sha256', this.grantKey)
      .update([nonce, ownerId, stagingId, chunk.idx, chunk.sha256, chunk.size].join('\n'))
      .digest();
  }
}

/**
 * One request of the probe to a presigned URL. An error names the method and the key only: the URL carries a signature,
 * and a fetch error's own text may print it.
 */
async function probeRequest(
  method: 'PUT' | 'GET',
  key: string,
  url: string,
  headers: Record<string, string>,
  body?: Buffer,
): Promise<{ status: number; body: Buffer }> {
  try {
    const response = await fetch(url, {
      method,
      headers,
      ...(body ? { body: new Uint8Array(body) } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(PROBE_REQUEST_TIMEOUT_MS),
    });
    return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code ?? (error as Error).name;
    throw new Error(`${method} ${key.slice(0, INCOMING_PREFIX.length + 12)}… did not complete (${cause})`);
  }
}
