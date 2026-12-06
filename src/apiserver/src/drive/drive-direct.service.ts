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
/** The hex characters of a grant's random part, which is also its drive_direct_grant row's key. */
const GRANT_NONCE_HEX = 32;
const PROBE_BYTES = 1024;
const PROBE_REQUEST_TIMEOUT_MS = 30_000;

export interface DriveChunkRef {
  idx: number;
  sha256: string;
  size: number;
}

/** Where a grant's PUT goes: the chunk's own name, or a key of the grant's under `incoming/`. */
type GrantKind = 'files' | 'incoming';

export type DriveChunkGrant =
  | { idx: number; status: 'HELD' }
  | { idx: number; status: 'DOOR' }
  | { idx: number; status: 'DIRECT'; grant: string; url: string; headers: Record<string, string>; expiresAt: string };

export interface DriveChunkConfirmation {
  idx: number;
  status: 'KEPT' | 'RESEND';
}

/**
 * Direct chunk transfer (docs/drive-direct-s3-transfer-design.md): chunk bytes go between a runner and the bucket, and
 * this keeps every decision about them.
 *
 *   - A grant answers each chunk HELD (the account holds the bytes; the staging names them now), DOOR (send it through the
 *     chunk door) or DIRECT, with a presigned PUT. The PUT goes to the chunk's own name, `files/<xx>/<sha256>`, and can
 *     only create it: the bucket refuses it, 412, when an object is there, and the object it creates carries the grant as
 *     its metadata. A writer the bucket refused asks again, naming that grant, and gets a PUT to a key of the new grant's
 *     own, `incoming/<grantId>`. Which of the two a grant gives never depends on what the deployment keeps: objects under
 *     `files/` are shared by every account with the same bytes, and a grant tells no account what another holds.
 *   - A confirm keeps a chunk only for the grant whose holder sent its bytes: at the chunk's name, an object of the
 *     granted length whose sha256 the bucket computed and whose metadata is this grant; under `incoming/`, an object of
 *     the granted length and sha256, which it copies to its name inside the bucket. Both in `FilesService.store`'s order.
 *     A staging row is so written only for an account that showed it had the bytes.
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

  /**
   * What each of `chunks` of the staging does next (design §3.1). The caller has checked the staging. `refused` on a
   * chunk is the grant whose PUT to the chunk's name the bucket answered 412: this time the chunk gets a key of its own.
   */
  async grant(
    ownerId: string,
    stagingId: string,
    chunks: Array<DriveChunkRef & { refused?: string }>,
  ): Promise<{ chunks: DriveChunkGrant[] }> {
    for (const chunk of chunks) {
      if (chunk.refused !== undefined && this.grantKind(chunk.refused, ownerId, stagingId, chunk) !== 'files') {
        throw this.grantInvalid(chunk.idx);
      }
    }
    const held = new Set(await this.drive.heldChunks(ownerId, chunks));
    const toSend = chunks.filter((chunk) => !held.has(chunk.sha256));
    const bucket = this.files.bucket;
    const signer = this.on ? this.files.directSigner : null;
    // One check for the batch's sum, not one per chunk against the same cached figure, with what the account's open
    // grants may still write (design §4.3). A grant the bucket refused counts until its URL closes, like any other: to
    // let it go sooner the bucket would have to be asked what is at the name, and the room the account then had would
    // tell it. Nothing is stamped on file_blob here: naming a sha256 without sending its bytes holds nothing from
    // deletion.
    const sendBytes = toSend.reduce((sum, chunk) => sum + chunk.size, 0);
    if (this.quota && sendBytes > 0) await this.quota.assertRoom(ownerId, sendBytes, undefined, await this.openGrantBytes(ownerId));
    const expires = new Date(Date.now() + DRIVE_DIRECT_URL_TTL_SECONDS * 1000);
    const expiresAt = expires.toISOString();
    const answers: DriveChunkGrant[] = [];
    const opened: Array<{ grant: string; ownerId: string; sha256: string; sizeBytes: number; expiresAt: Date }> = [];
    for (const chunk of chunks) {
      if (held.has(chunk.sha256)) {
        await this.chunks.holdChunk(ownerId, stagingId, chunk.idx, chunk.sha256, chunk.size, false);
        answers.push({ idx: chunk.idx, status: 'HELD' });
      } else if (!signer || !bucket || chunk.size < DRIVE_DIRECT_MIN_BYTES) {
        answers.push({ idx: chunk.idx, status: 'DOOR' });
      } else if (chunk.refused !== undefined) {
        const grantId = this.newGrantId('incoming', ownerId, stagingId, chunk);
        const put = signer.presignPut(INCOMING_PREFIX + grantId, chunk.size, chunk.sha256, DRIVE_DIRECT_URL_TTL_SECONDS);
        answers.push({ idx: chunk.idx, status: 'DIRECT', grant: grantId, url: put.url, headers: put.headers, expiresAt });
      } else {
        // To the chunk's own name, whatever is or is not there: the answer says nothing of what the deployment keeps.
        const grantId = this.newGrantId('files', ownerId, stagingId, chunk);
        const put = signer.presignPut(bucket.keyOf(chunk.sha256), chunk.size, chunk.sha256, DRIVE_DIRECT_URL_TTL_SECONDS, grantId);
        opened.push({ grant: grantId.slice(0, GRANT_NONCE_HEX), ownerId, sha256: chunk.sha256, sizeBytes: chunk.size, expiresAt: expires });
        answers.push({ idx: chunk.idx, status: 'DIRECT', grant: grantId, url: put.url, headers: put.headers, expiresAt });
      }
    }
    // Before any of the URLs is answered: an object one of them leaves unconfirmed is found again by this row alone.
    if (opened.length > 0) await this.prisma.driveDirectGrant.createMany({ data: opened });
    // A long batch is not idle to the sleep hold (technical design §8.1).
    await this.prisma.driveStaging.updateMany({ where: { id: stagingId, ownerId }, data: { touchedAt: new Date() } });
    return { chunks: answers };
  }

  /** What the account's open grants to chunk names may still write: granted, not confirmed, their URL not closed yet. */
  private async openGrantBytes(ownerId: string): Promise<number> {
    const open = await this.prisma.driveDirectGrant.aggregate({ _sum: { sizeBytes: true }, where: { ownerId, expiresAt: { gt: new Date() } } });
    return open._sum.sizeBytes ?? 0;
  }

  /**
   * Keep each chunk whose grant's PUT the bucket accepted (design §3.1). KEPT: the staging names the chunk. RESEND:
   * nothing the bucket vouches for as this grant's is there, so the writer sends the chunk again, by a new grant or
   * through the door. A grant this server did not sign for exactly this chunk of this staging is refused. Repeating a
   * confirm answers KEPT again.
   */
  async confirm(
    ownerId: string,
    stagingId: string,
    chunks: Array<DriveChunkRef & { grant: string }>,
  ): Promise<{ chunks: DriveChunkConfirmation[] }> {
    const kinds = chunks.map((chunk) => {
      const kind = this.grantKind(chunk.grant, ownerId, stagingId, chunk);
      if (!kind) throw this.grantInvalid(chunk.idx);
      return kind;
    });
    const answers: DriveChunkConfirmation[] = [];
    for (const [i, chunk] of chunks.entries()) {
      answers.push({ idx: chunk.idx, status: (await this.confirmOne(ownerId, stagingId, chunk, kinds[i]!)) ? 'KEPT' : 'RESEND' });
    }
    return { chunks: answers };
  }

  private grantInvalid(idx: number): HttpException {
    return new HttpException(
      { code: DRIVE_CHUNK_GRANT_INVALID, message: `Chunk ${idx} names a grant that was not given for it.`, idx },
      HttpStatus.BAD_REQUEST,
    );
  }

  private async confirmOne(ownerId: string, stagingId: string, chunk: DriveChunkRef & { grant: string }, kind: GrantKind): Promise<boolean> {
    // Confirmed before: the row a first confirm wrote for this grant's chunk is there.
    const kept = async () => {
      const row = await this.prisma.driveStagingChunk.findUnique({ where: { stagingId_idx: { stagingId, idx: chunk.idx } } });
      return row !== null && row.ownerId === ownerId && row.sha256 === chunk.sha256 && row.sizeBytes === chunk.size;
    };
    if (await kept()) return true;
    const bucket = this.files.bucket;
    // A probe that failed since the grant: what the bucket says of this object is not relied on either.
    if (!bucket || !this.on) return false;
    await this.quota?.assertRoom(ownerId, chunk.size, chunk.sha256);
    if (kind === 'files') {
      // At the chunk's own name the bytes are this grant's only when the object carries it: the bucket hashed what that
      // PUT sent, and no other PUT can have put the grant there. Another writer's object, the door's, or none: RESEND,
      // and nothing is deleted, because what is at a content's name may be what a row names.
      const vouched = async () => {
        const found = await bucket.headFile(chunk.sha256);
        return found !== null && found.sizeBytes === chunk.size && found.checksumSha256 === chunk.sha256 && found.grant === chunk.grant;
      };
      // Looked at before anything is stamped (a confirm without bytes holds nothing from deletion), and again after.
      if (!(await vouched()) || !(await this.files.storeAtName(chunk.sha256, chunk.size, vouched))) return kept();
      await this.chunks.holdChunk(ownerId, stagingId, chunk.idx, chunk.sha256, chunk.size);
      await this.prisma.driveDirectGrant.deleteMany({ where: { grant: chunk.grant.slice(0, GRANT_NONCE_HEX) } });
      return true;
    }
    const key = INCOMING_PREFIX + chunk.grant;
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
   * The integrity probe (design §4.1), through the direct endpoint with presigned URLs as a writer has them, signed as a
   * grant to a chunk's name is. A body with one byte changed, a checksum other than the signed one and no checksum at all
   * must each be refused and leave nothing; the right body must be accepted, come back on HEAD with the checksum the
   * bucket computed and the grant the PUT signed, and read back with the bucket owner's key (HEAD and GET: the URL's
   * user is another) and through a presigned GET. With the key there, another
   * grant's PUT must be refused and leave the object as it was, a body that does not match must be answered as it was
   * before the key existed, and a copy source outside the signature must copy nothing. Direct transfer is on exactly
   * while the last run passed. It never throws.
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
    const copyKey = `${key}-copy`;
    const body = randomBytes(PROBE_BYTES);
    const sha256 = createHash('sha256').update(body).digest('hex');
    const changed = Buffer.from(body);
    changed[PROBE_BYTES / 2] ^= 1;
    const mark = randomBytes(48).toString('hex');
    const put = signer.presignPut(key, body.length, sha256, 60, mark);
    const accepted = (status: number) => status >= 200 && status < 300;
    try {
      const whileAbsent = await probeRequest('PUT', key, put.url, put.headers, changed);
      if (accepted(whileAbsent.status)) throw new Error('the bucket accepted a body with one byte changed');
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
      // The URL's user is not the bucket's owner (design §9.5), whose key makes the confirm's HEAD and the door's reads:
      // the owner must read what a URL wrote, with HEAD in checksum mode and with GET (design §4.1).
      const asOwner = async <T>(method: string, read: () => Promise<T>): Promise<T> => {
        try {
          return await read();
        } catch (error) {
          throw new Error(`the bucket's owner could not ${method} the object a direct URL wrote: ${messageOf(error)}`);
        }
      };
      const incoming = await asOwner('HEAD', () => bucket.headIncoming(key));
      if (incoming?.sizeBytes !== body.length || incoming.checksumSha256 !== sha256) {
        throw new Error('the bucket returned no checksum, or another one, for the body it accepted');
      }
      if (incoming.grant !== mark) throw new Error('the bucket did not return the metadata the PUT signed');
      const owned = await asOwner('GET', () => bucket.readIncoming(key));
      if (!owned?.equals(body)) throw new Error("the bucket's owner read other bytes than the ones a direct URL wrote");
      const read = await probeRequest('GET', key, signer.presignGet(key, 60), {});
      if (read.status !== 200 || !read.body.equals(body)) throw new Error(`a presigned GET did not return the body (${read.status})`);

      // The key is there now, and a grant to a chunk's name must find it closed (design §3.1).
      const other = signer.presignPut(key, body.length, sha256, 60, randomBytes(48).toString('hex'));
      const whilePresent = await probeRequest('PUT', key, other.url, other.headers, changed);
      if (whilePresent.status !== whileAbsent.status || errorCodeOf(whilePresent.body) !== errorCodeOf(whileAbsent.body)) {
        // It would tell whoever holds a URL, and not the bytes, that the deployment keeps this content.
        throw new Error('the bucket answers a body that does not match its checksum differently once the key exists');
      }
      if (accepted((await probeRequest('PUT', key, other.url, other.headers, body)).status)) {
        throw new Error('the bucket replaced an object through a PUT signed If-None-Match: *');
      }
      const after = await bucket.headIncoming(key);
      if (after?.grant !== mark || after.checksumSha256 !== sha256 || after.etag !== incoming.etag) {
        throw new Error('a PUT the bucket refused changed the object that was there');
      }
      // A copy needs no bytes: one made for a URL that signed no copy source would hand its holder another's chunk.
      const copy = signer.presignPut(copyKey, body.length, sha256, 60);
      await probeRequest('PUT', copyKey, copy.url, { ...copy.headers, 'x-amz-copy-source': bucket.copySourceOf(key) }, changed);
      if (await bucket.headIncoming(copyKey)) throw new Error('the bucket copied an object for a PUT that signed no copy source');
    } finally {
      await this.removeIncoming(key);
      await this.removeIncoming(copyKey);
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

  /**
   * 128 random bits and an HMAC binding them to this chunk of this staging of this owner, and to where its PUT goes: not
   * forged, not used for another chunk, and a grant to an `incoming/` key is not one to a chunk's name.
   */
  private newGrantId(kind: GrantKind, ownerId: string, stagingId: string, chunk: DriveChunkRef): string {
    const nonce = randomBytes(GRANT_NONCE_HEX / 2).toString('hex');
    return nonce + this.grantMac(kind, nonce, ownerId, stagingId, chunk).toString('hex');
  }

  /** Where the grant's PUT goes, when this server signed it for exactly this chunk of this staging of this owner. */
  private grantKind(grantId: string, ownerId: string, stagingId: string, chunk: DriveChunkRef): GrantKind | null {
    if (!/^[0-9a-f]{96}$/.test(grantId)) return null;
    const mac = Buffer.from(grantId.slice(GRANT_NONCE_HEX), 'hex');
    for (const kind of ['files', 'incoming'] as const) {
      if (timingSafeEqual(mac, this.grantMac(kind, grantId.slice(0, GRANT_NONCE_HEX), ownerId, stagingId, chunk))) return kind;
    }
    return null;
  }

  private grantMac(kind: GrantKind, nonce: string, ownerId: string, stagingId: string, chunk: DriveChunkRef): Buffer {
    return createHmac('sha256', this.grantKey)
      .update([kind, nonce, ownerId, stagingId, chunk.idx, chunk.sha256, chunk.size].join('\n'))
      .digest();
  }
}

/** The `<Code>` of an S3 error body; empty when it has none. */
function errorCodeOf(body: Buffer): string {
  return /<Code>([^<]*)<\/Code>/.exec(body.subarray(0, 4096).toString('utf8'))?.[1] ?? '';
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
