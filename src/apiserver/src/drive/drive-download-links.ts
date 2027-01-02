import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { DriveContentService, type DriveContent } from './drive-content.service';
import { videoTypeOf } from './drive-video-types';
import { DRIVE_ENTRY_NOT_FOUND, DRIVE_NOT_A_FILE, DRIVE_VERSION_NOT_FOUND } from './drive.service';

/**
 * How long a minted download URL opens its file: a day, so a browser's `Range` resumes a multi-gigabyte download
 * after a connection drop, a deploy or a pause rather than losing what it has already written to disk.
 */
export const DRIVE_DOWNLOAD_LINK_TTL_SECONDS = 24 * 60 * 60;
/**
 * How long a play URL opens its video (board drive-video-player 01, Q3 A): a `<video>` asks for ranges all through an
 * episode and on every seek, so it outlives a long film rather than the start of a download.
 */
export const DRIVE_PLAY_LINK_TTL_SECONDS = 6 * 60 * 60;
/** A file that is not a video, asked for a play URL. */
export const DRIVE_NOT_A_VIDEO = 'DRIVE_NOT_A_VIDEO';
/** The one answer every URL that opens nothing gets: forged, expired, or naming a version that is gone. */
export const DRIVE_DOWNLOAD_LINK_NOT_FOUND = 'DRIVE_DOWNLOAD_LINK_NOT_FOUND';
/** The signing domain: a key of its own derived from JWT_SECRET, so a login never verifies as one of these, nor one of
 *  these as a login. */
const KEY_DERIVATION_DOMAIN = 'orbit-drive-download-link-v1';
const KIND = 'drive-dl';
const PLAY_KIND = 'drive-play';


interface Claims {
  sub: string;
  e: string;
  v: string;
  k: string;
}

const gone = () =>
  new HttpException(
    { code: DRIVE_DOWNLOAD_LINK_NOT_FOUND, message: 'This download link has expired or opens nothing. Download the file again from Files.' },
    HttpStatus.NOT_FOUND,
  );

/**
 * A file's download as the browser's own download (docs/drive-technical-design.md §4.1, D12): the content
 * route takes a bearer header, which a navigation cannot send, so the Files page first asks for a short-lived URL bound
 * to the owner, the file and one version, and navigates to it. The browser then streams the bytes to disk with its
 * download manager, whatever their size, and a Range resumes it.
 *
 * Stateless: the URL's token is signed and says what it opens and until when; nothing is written to mint or open one.
 */
@Injectable()
export class DriveDownloadLinks {
  private readonly jwt: JwtService;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly content: DriveContentService,
  ) {
    const rootSecret = config.get<string>('JWT_SECRET');
    if (!rootSecret) throw new Error('JWT_SECRET is required');
    this.jwt = new JwtService({ secret: createHmac('sha256', rootSecret).update(KEY_DERIVATION_DOMAIN).digest() });
  }

  /**
   * Mint a URL for `entryId`'s current version, or `versionId` of it: a live file of the owner's. With `play`, a video's
   * URL for the viewer's `<video>`: it lasts DRIVE_PLAY_LINK_TTL_SECONDS and answers with the video's type.
   */
  async mint(ownerId: string, entryId: string, versionId?: string, play = false): Promise<{ path: string; expiresAt: string }> {
    const entry = await this.prisma.driveEntry.findFirst({ where: { id: entryId, ownerId, trashedAt: null } });
    if (!entry) throw new HttpException({ code: DRIVE_ENTRY_NOT_FOUND, message: 'No such file or folder.' }, HttpStatus.NOT_FOUND);
    if (entry.kind !== 'FILE' || !entry.currentVersionId) {
      throw new HttpException({ code: DRIVE_NOT_A_FILE, message: 'A folder has no content to download.' }, HttpStatus.CONFLICT);
    }
    if (play && !videoTypeOf(entry.name)) {
      throw new HttpException({ code: DRIVE_NOT_A_VIDEO, message: 'Only a video plays in Drive.' }, HttpStatus.CONFLICT);
    }
    let version = entry.currentVersionId;
    if (versionId) {
      const found = await this.prisma.driveVersion.findFirst({ where: { id: versionId, ownerId, entryId }, select: { id: true } });
      if (!found) throw new HttpException({ code: DRIVE_VERSION_NOT_FOUND, message: 'No such version.' }, HttpStatus.NOT_FOUND);
      version = found.id;
    }
    const ttl = play ? DRIVE_PLAY_LINK_TTL_SECONDS : DRIVE_DOWNLOAD_LINK_TTL_SECONDS;
    const claims: Claims = { sub: ownerId, e: entryId, v: version, k: play ? PLAY_KIND : KIND };
    const token = await this.jwt.signAsync(claims, { expiresIn: ttl });
    return {
      path: `/api/drive/dl/${token}`,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  }

  /** What a URL opens: the version it was minted for, while it has not expired and still belongs to that live file. */
  async open(token: string, request: { range?: string; ifRange?: string; ifNoneMatch?: string }): Promise<DriveContent> {
    let claims: Claims;
    try {
      claims = await this.jwt.verifyAsync<Claims>(token);
    } catch {
      throw gone();
    }
    if ((claims.k !== KIND && claims.k !== PLAY_KIND) || !claims.sub || !claims.e || !claims.v) throw gone();
    const version = await this.prisma.driveVersion.findFirst({
      where: { id: claims.v, ownerId: claims.sub, entryId: claims.e, entry: { trashedAt: null } },
      select: { id: true },
    });
    if (!version) throw gone();
    return this.content.ofVersion(claims.sub, version.id, request, { asVideo: claims.k === PLAY_KIND });
  }
}
