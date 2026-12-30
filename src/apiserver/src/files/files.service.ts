import {
  BadRequestException,
  ConflictException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  StreamableFile,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { uuidToBase62 } from '@orbit/shared';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open as openFile, readFile, statfs } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { visibleUnderSql } from '../auth/work-places';
import { seesAll, viewerFrom, visibleSql, type WorkReader } from '../auth/work-visibility';
import { PrismaService } from '../prisma/prisma.service';
import { CANDIDATE_TERMINAL_STATES, MAX_TOTAL_CATCH_UP_LINEAGE } from '../projects/landing-candidate';
import { sessionJudgesEvidence } from '../tasks/task-evidence-decision';
import { citedFileIds, storedEvidenceEnvelope, type EvidenceCheck } from '../tasks/task-evidence-envelope';
import {
  LocalFileStore,
  filesConfigFrom,
  messageOf,
  removeStaleTempFiles,
  removeTempFile,
  uploadTempDir,
  writeHashedTempFile,
  type FileStorage,
  type FileStore,
  type FilesConfig,
  type HashedTempFile,
} from './file-store';
import { FILE_UPLOAD_RETENTION, uploadExpiry } from './file-retention';
import { refuseCredentialIn } from './file-secret-scan';
import type { FileUpload } from './file-upload-storage';
import { IMAGE_HEADER_BYTES, imageSizeOf, uprightImageSizeOf, type ImageSize } from './image-size';
import { S3DirectSigner, S3FileStore } from './s3-file-store';
import { parseTestReport, type TestReportSummary, type TEST_REPORT_UPLOAD } from './test-report';
import { attachmentDisposition, inlineType } from './user-file-response';
import { flagDriveUsage } from '../drive/drive-usage-sql';

/** A FilesConfig to use instead of the environment's; nothing provides one but a spec. */
export const FILES_CONFIG = Symbol('FILES_CONFIG');

/** An attachment's bytes, ready to be answered with. */
export interface OpenedFile {
  /** A stream from the file store, or the bytes of a row from before Drive. */
  content: Readable | Buffer;
  mimeType: string;
  sizeBytes: number;
  fileName: string | null;
}

export { FILE_UPLOAD_RETENTION } from './file-retention';

/** The type of a folder bundle's manifest. It only says how to read the bytes: what makes a row a bundle is `fileBundleId`. */
export const FILE_BUNDLE_MIME_TYPE = 'application/vnd.orbit.file-bundle+json';

/** How long a label may be. */
export const MAX_FILE_LABEL_CHARS = 200;

/**
 * How many files one folder bundle holds. Far above an evidence directory's p90 of 142, and low enough that a mistaken
 * `node_modules` is refused at once instead of being uploaded for an hour. `src/runner-go/file_tools.go` says the same
 * number, to refuse before anything is sent.
 */
export const MAX_BUNDLE_FILES = 1000;

/** How long a file's path in its bundle may be. */
export const MAX_BUNDLE_PATH_CHARS = 1024;

/** How many rows one `file_list` answers: a row per upload, so a folder of any size is one of them. */
const FILE_LIST_LIMIT = 200;

/** How often `open` says that one store made it answer from `data`: a store gone bad does that on every read. */
const STORE_FALLBACK_WARNING_MS = 60_000;
const STORE_USAGE_CACHE_MS = 3 * 60_000;


/** How many projects and tasks the usage read names, largest first. */
const USAGE_RANKING_ROWS = 10;

/** How many weeks the usage read goes back, this one included. */
const USAGE_WEEKS = 8;

/** What Settings shows of an account's files (`FilesService.usage`). */
export interface StorageUsage {
  /** What the account keeps now, each content once. */
  totalBytes: number;
  fileCount: number;
  /** Largest first. A file counts under its task, and its task's project. */
  projects: { projectId: string; title: string; bytes: number; fileCount: number }[];
  tasks: { taskId: string; title: string; bytes: number; fileCount: number }[];
  /** What arrived each week, oldest first, ending with this week, which starts on a Monday, UTC. */
  weeks: { weekStart: string; bytes: number }[];
}

/** What `driveUsage` answers. `totalBytes` is `driveBytes + otherBytes`; `trashBytes` is the part of the drive's share only Trash holds. */
export interface DriveUsage {
  totalBytes: number;
  driveBytes: number;
  trashBytes: number;
  otherBytes: number;
  storeUsedBytes?: number;
  storeQuotaBytes?: number;
  nearQuota?: boolean;
  /** The account's Drive quota, which `driveBytes` counts against; absent when it has none (`DriveQuotaService`). */
  quotaBytes?: number;
  /** When `driveBytes`, `trashBytes` and `otherBytes` were computed (ISO 8601): they are the account's stored figure (drive_usage). */
  asOf?: string;
  /** A change to the Drive or to an attachment may not be counted in them yet; the next round of the worker counts it. */
  stale?: boolean;
}

/** How many files one page of a Storage file list holds. */
export const STORED_FILES_PAGE = 50;

/** What a Storage file list is of: a row of `usage`'s rankings or weeks. */
export type StoredFilesScope = { kind: 'project' | 'task'; id: string } | { kind: 'week'; weekStart: string };

/**
 * What keeps a content from being deleted from Settings. `EVIDENCE`: a task's evidence holds a row of it, so it does not
 * expire (file-retention.ts). `CONVERSATION`: a row of it is part of a session, an image or file sent in it or a task's
 * input handed to a run, which goes with that session.
 */
export type StoredFileHold = 'EVIDENCE' | 'CONVERSATION';

/** The code of a delete refused because something still holds the file. */
export const FILE_HELD = 'FILE_HELD';

/** One content in a Storage file list, counted once however many rows name it, as `usage` counts it. */
export interface StoredFileView {
  /** The row this content is shown by: in the scope, an upload's row first, the earliest of them. */
  id: string;
  fileName: string | null;
  label: string | null;
  mimeType: string;
  sizeBytes: number;
  /** When the scope first kept it. */
  createdAt: Date;
  taskId: string | null;
  taskTitle: string | null;
  sessionId: string | null;
  sessionTitle: string | null;
  /** `upload`: an agent's `file_upload`; `task-input`: attached to a task; `conversation`: sent in a session. */
  source: 'upload' | 'task-input' | 'conversation';
  /** Of every row of this content the account keeps: */
  pinnedAt: Date | null;
  /** Set when no row of it is kept any more: a week's list counts what arrived, deleted or not. */
  expiredAt: Date | null;
  heldBy: StoredFileHold | null;
  /** How many other rows keep the same bytes. */
  alsoIn: number;
}

export interface StoredFilesPage {
  /** The project's or task's title; for a week, its Monday. */
  title: string;
  totalBytes: number;
  fileCount: number;
  files: StoredFileView[];
  /** What asks for the next page, or null on the last. */
  nextCursor: string | null;
}

/** The Monday `weeksAgo` weeks before the week of `now`, as YYYY-MM-DD, in UTC. */
function weekStart(now: Date, weeksAgo: number): string {
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - sinceMonday - 7 * weeksAgo));
  return start.toISOString().slice(0, 10);
}

/** What `file_upload` says of a file it was told is a test report and could not read as one. */
export const NOT_A_TEST_REPORT = 'Not a Playwright JSON or JUnit XML report, so this was kept as a plain file, with no test summary.';

/**
 * An uploaded image's size in pixels as its header states it (uprightImageSizeOf), read from the first IMAGE_HEADER_BYTES
 * of its temporary file: never a decode. Null when the header states none, which keeps the row as every row before 2335.
 */
async function uploadedImageSize(path: string): Promise<ImageSize | null> {
  const file = await openFile(path, 'r');
  try {
    const head = Buffer.alloc(IMAGE_HEADER_BYTES);
    const { bytesRead } = await file.read(head, 0, IMAGE_HEADER_BYTES, 0);
    return uprightImageSizeOf(head.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

/** A folder bundle as a transcript's link to it draws it (`folderOf`). Ids are public ids. */
export interface FolderView {
  id: string;
  /** The folder's name: its manifest's, without the `.json`. */
  name: string | null;
  label: string | null;
  /** Every file in it, by path. */
  files: { id: string; path: string; mimeType: string; sizeBytes: number; expiredAt: Date | null }[];
}

/** One file as the agents' doors describe it (`file_upload`, `file_fetch`, `file_list`). */
export interface FileView {
  id: string;
  /** `bundle` on a folder bundle's manifest, whose bytes say which files are in it. */
  kind: 'file' | 'bundle';
  /** What it is called: for a file in a bundle, its path in the folder. Null on a pasted image. */
  name: string | null;
  label: string | null;
  mimeType: string;
  sizeBytes: number;
  /** An image's size in pixels, read from its header at upload; null on any other file, and on a row from before 2335. */
  width: number | null;
  height: number | null;
  /** Null on a row from before Drive, until its bytes are moved. */
  sha256: string | null;
  sessionId: string | null;
  taskId: string | null;
  /** The bundle a file is in; on a bundle's manifest, its own id. */
  fileBundleId: string | null;
  /** What `file_upload --as test-report` read out of this file; null on every other file. */
  testReport: TestReportSummary | null;
  createdAt: Date;
  /** Always null, because no file expires (file-retention.ts). Installed clients and runners show a date when there is one. */
  expiresAt: null;
  /** When it was deleted, or expired before 2402. The row stays, so everything else here still reads; its bytes go a grace period later. */
  expiredAt: Date | null;
  /** When it was pinned, which keeps its session in Trash; null when it is not. */
  pinnedAt: Date | null;
}

/**
 * Whether the reader sees the file `a`, an `attachment` row. In a team one that is in no task and no session yet is left
 * out: it is its uploader's, whom no row names.
 */
function seenFileSql(reader: WorkReader): Prisma.Sql {
  if (seesAll(viewerFrom(reader))) return Prisma.sql`TRUE`;
  return Prisma.sql`COALESCE(a.task_id, a.session_id) IS NOT NULL AND ${visibleUnderSql(reader, 'attachment', 'a')}`;
}

const FILE_VIEW_SELECT = {
  id: true,
  fileName: true,
  label: true,
  mimeType: true,
  sizeBytes: true,
  width: true,
  height: true,
  sha256: true,
  sessionId: true,
  taskId: true,
  fileBundleId: true,
  testReportSummary: true,
  createdAt: true,
  expiredAt: true,
  pinnedAt: true,
} as const satisfies Prisma.AttachmentSelect;

type FileViewRow = Prisma.AttachmentGetPayload<{ select: typeof FILE_VIEW_SELECT }>;

function fileView({ fileName, testReportSummary, ...row }: FileViewRow): FileView {
  return {
    ...row,
    kind: row.fileBundleId === row.id ? 'bundle' : 'file',
    name: fileName,
    testReport: testReportSummary as unknown as TestReportSummary | null,
    expiresAt: null,
  };
}

/**
 * How many files one page of `evidenceFiles` holds: a whole folder, so most versions are one read. A version cites at most
 * 50 things and each can be a folder of 1000, so the whole list can be 50,000 files, and only a page of it is answered at a
 * time. The largest page, with every path and label at its limit, measures 1.7 MB of JSON.
 */
export const EVIDENCE_FILES_PAGE = MAX_BUNDLE_FILES;

/** The largest revision a `bigint` column holds. */
const MAX_REVISION = 9_223_372_036_854_775_807n;

/**
 * One file of a version of evidence, as an evidence card reads it: `FileView`, and what a card wants beside it. The id is
 * the public id, the one the citation's `ref` holds, and `name` is a file of a folder's path in that folder.
 *
 * When `gone` is true the cited row itself no longer exists, as when its session was deleted. All that is left is what the
 * version recorded: `id`, `sha256` and the image's size. Everything the row held is null.
 */
export interface EvidenceFileView extends Omit<FileView, 'mimeType' | 'sizeBytes' | 'createdAt'> {
  mimeType: string | null;
  sizeBytes: number | null;
  createdAt: Date | null;
  /** The folder it was uploaded in; null on a file cited by itself. */
  folder: string | null;
  /** An image's size in pixels, known only for an image cited by itself. */
  width: number | null;
  height: number | null;
  gone: boolean;
  /** Always false, and `pinnedAt` null: no file expires, so a card has no pin. Installed clients draw one by these. */
  pinnable: false;
}

/** One page of a version's files. `fileCount` and `totalBytes` are the whole list's, whichever page this is. */
export interface EvidenceFileList {
  revision: string;
  submittedAt: Date;
  fileCount: number;
  totalBytes: number;
  files: EvidenceFileView[];
  /** The `offset` of the next page, or null when this is the last. */
  nextOffset: number | null;
}

/** A cited row, or a folder's rows, in the order of the version's citations. */
type EvidenceFileSection =
  | { fileCount: 1; totalBytes: number; file: EvidenceFileView }
  | { fileCount: number; totalBytes: number; folder: FileViewRow };

/** A folder bundle's manifest: what its bytes are (docs/drive-design.md §2.2). Ids are public ids. */
export interface FileBundleManifest {
  kind: 'orbit-file-bundle';
  version: 1;
  name: string;
  label: string | null;
  fileCount: number;
  totalBytes: number;
  /** By path, each with the bytes it was bundled with: a reference to the manifest's sha256 binds all of them. */
  files: { path: string; id: string; sha256: string; sizeBytes: number; mimeType: string }[];
}

/** Refuses a path that could not be written back under a folder: absolute, climbing out of it, or naming nothing. */
function assertBundlePath(filePath: string): void {
  // eslint-disable-next-line no-control-regex
  const refused = /[\\\x00-\x1f\x7f]/.test(filePath) || filePath.split('/').some((part) => ['', '.', '..'].includes(part));
  if (refused) throw new BadRequestException(`a bundle's paths are relative, with / between their parts: ${JSON.stringify(filePath)}`);
}

/** `storeAtName` found the object at the name gone, or no longer the one its caller looked at. */
class NotAtName extends Error {}

/**
 * Drive' storage layer (docs/drive-design.md §2.1): an attachment row describes a file, and
 * its bytes are kept once per content in a file store — the files directory, or an S3-compatible bucket —
 * under their sha256, with a `file_blob` row saying which. Every attachment upload is kept here; every read
 * of an attachment's bytes comes through `open`, which serves a row from before Drive from its own
 * `data` column until the copy of old attachments reaches it (attachment-migration.ts). What agents keep with
 * `file_upload` and find with `file_list` is the same rows, with the doors at the end of this class.
 */
@Injectable()
export class FilesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(FilesService.name);
  readonly config: FilesConfig;
  private readonly local: LocalFileStore;
  private readonly s3: S3FileStore | null;
  /** Signs the URLs of direct chunk transfer; null when the deployment names no direct endpoint. */
  readonly directSigner: S3DirectSigner | null;
  /** When each store last made `open` say so, and how many reads it has made it answer from `data` since. */
  private readonly storeFallbacks = new Map<string, { warnedAt: number; readsSince: number }>();
  /** The bytes last read as kept in S3, and when that figure expires. */
  private storeUsage?: { bytes: number; expiresAt: number };
  /** The read of them now running, which every caller meanwhile shares. */
  private storeUsageRead?: Promise<number>;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(FILES_CONFIG) config?: FilesConfig,
  ) {
    this.config = config ?? filesConfigFrom();
    this.local = new LocalFileStore(this.config.dir);
    this.s3 = this.config.s3 ? new S3FileStore(this.config.s3) : null;
    this.directSigner = this.config.s3 && this.config.s3Direct
      ? new S3DirectSigner(this.config.s3Direct, this.config.s3.bucket, this.config.s3.region)
      : null;
  }

  /**
   * A start removes what a killed process left in the temporary directory, whichever store is in use, since every upload
   * is written there first. The start does not wait for it: a disk that hangs holds up nothing else. Nor for the first
   * read of the S3 store's bytes, which a deployment with a store quota makes here so that no request has to.
   */
  onApplicationBootstrap(): void {
    void removeStaleTempFiles(uploadTempDir(this.config.dir), this.logger);
    // A failure is logged by the read itself.
    if (this.config.storeQuotaBytes !== undefined) void this.readS3StoreUsedBytes().catch(() => {});
  }

  /** The store new bytes go to. */
  private get target(): FileStore {
    return this.s3 ?? this.local;
  }

  storeOf(storage: string): FileStore | null {
    if (storage === 'local') return this.local;
    if (storage === 's3') return this.s3;
    return null;
  }

  /** The bucket, for what only a bucket does (direct chunk transfer); null when the deployment has none. */
  get bucket(): S3FileStore | null {
    return this.s3;
  }

  /**
   * Keep a hashed temporary file's bytes and return their sha256. When the same bytes are already kept,
   * the file is dropped and nothing is written but the file_blob row's `lastReferencedAt`; otherwise it
   * moves into the store new bytes go to. Either way the temporary file is gone afterwards, and the
   * file_blob row exists before the caller writes a row that names it.
   *
   * The stamp comes first, because the retention sweep deletes bytes only under this row's lock and only if the
   * stamp is older than the grace period (file-retention-sweep.ts). So this waits out a delete in progress and then finds
   * the bytes gone, or the sweep leaves them alone from here on: bytes found here stay until the row naming them exists.
   */
  async store(file: HashedTempFile): Promise<string> {
    const { sha256, size } = file;
    return this.keep(sha256, size, {
      alreadyKept: () => removeTempFile(file.path),
      put: async () => {
        await this.target.put(sha256, file.path, size);
        return this.target.storage;
      },
    });
  }

  /**
   * Keep the bytes a writer PUT straight into the bucket at the `incoming/` object `key` (direct chunk transfer,
   * docs/drive-direct-s3-transfer-design.md §3.1), as `store` keeps a temporary file's and in its order: when the same
   * bytes are already kept nothing is copied; otherwise the object whose ETag is `etag` is copied to its name inside the
   * bucket. The caller has checked that the object is `size` bytes whose sha256, as the bucket computed it, is `sha256`.
   * The `incoming/` object is the caller's to remove.
   */
  async storeIncoming(key: string, etag: string, sha256: string, size: number): Promise<string> {
    const bucket = this.s3;
    if (!bucket) throw new Error('no bucket to keep an incoming object in');
    return this.keep(sha256, size, {
      alreadyKept: async () => undefined,
      put: async () => {
        await bucket.copyIncoming(key, etag, sha256);
        return bucket.storage;
      },
    });
  }

  /**
   * Keep the bytes a writer PUT straight to their own name in the bucket (direct chunk transfer, design §3.1), in
   * `store`'s order. Nothing is written but the row: the bytes are there. `vouched` asks the bucket whether the object at
   * the name is still what the caller found, and is asked after the stamp, because only from the stamp on does the
   * retention sweep leave these bytes alone. False, and no row written, when it is not; nothing is ever deleted here.
   */
  async storeAtName(sha256: string, size: number, vouched: () => Promise<boolean>): Promise<boolean> {
    const bucket = this.s3;
    if (!bucket) throw new Error('no bucket to keep an object in');
    try {
      await this.keep(sha256, size, {
        alreadyKept: async () => undefined,
        put: async () => {
          if (!(await vouched())) throw new NotAtName();
          return bucket.storage;
        },
      });
      return true;
    } catch (error) {
      if (error instanceof NotAtName) return false;
      throw error;
    }
  }

  /**
   * Give the bytes an unconfirmed direct PUT left at their name a file_blob row (design §4.3). No row holds them, so the
   * retention sweep lets them go as it lets any released bytes go: after the grace period, under the row's lock, which is
   * the one place bytes are deleted. Nothing is done, and nothing stamped, when a row has the bytes already; nothing
   * either when the bucket does not vouch for what is at the name. Answers whether it wrote the row.
   */
  async adoptAtName(sha256: string): Promise<boolean> {
    const bucket = this.s3;
    if (!bucket) return false;
    const row = await this.prisma.fileBlob.findUnique({ where: { sha256 }, select: { bytesDeletedAt: true } });
    if (row && !row.bytesDeletedAt) return false;
    // The bucket's own checksum, as a confirm asks for it: an object without one is not known to be these bytes.
    const size = async () => {
      const found = await bucket.headFile(sha256);
      return found?.checksumSha256 === sha256 && Number.isSafeInteger(found.sizeBytes) ? found.sizeBytes : null;
    };
    const found = await size();
    return found !== null && this.storeAtName(sha256, found, async () => (await size()) === found);
  }

  /** `store`, `storeIncoming` and `storeAtName`: the stamp, then the bytes unless they are already kept, then the row. */
  private async keep(
    sha256: string,
    size: number,
    bytes: { alreadyKept: () => Promise<void>; put: () => Promise<FileStorage> },
  ): Promise<string> {
    const now = new Date();
    const stamped = await this.prisma.fileBlob.updateMany({ where: { sha256 }, data: { lastReferencedAt: now } });
    const known = stamped.count === 0
      ? null
      : await this.prisma.fileBlob.findUnique({ where: { sha256 }, select: { storage: true, bytesDeletedAt: true } });
    const holder = known && !known.bytesDeletedAt ? this.storeOf(known.storage) : null;
    let storage: FileStorage;
    if (holder && (await holder.has(sha256))) {
      await bytes.alreadyKept();
      storage = holder.storage;
    } else {
      // New bytes, or bytes whose row outlived them (expired and deleted, or a files directory restored older than the
      // database): kept again, where new bytes go.
      storage = await bytes.put();
    }
    await this.prisma.fileBlob.upsert({
      where: { sha256 },
      create: { sha256, sizeBytes: size, storage, lastReferencedAt: now },
      update: { storage, lastReferencedAt: now, releasedAt: null, bytesDeletedAt: null, offHostPruneAt: null },
    });
    return sha256;
  }

  /** Keep bytes a caller already holds (each caller's are bounded by MAX_UPLOAD_BYTES). */
  async storeBytes(data: Uint8Array): Promise<string> {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const temp = await writeHashedTempFile(Readable.from([bytes]), uploadTempDir(this.config.dir));
    try {
      return await this.store(temp);
    } finally {
      await removeTempFile(temp.path);
    }
  }

  /**
   * A new attachment row for an upload the route has accepted: the bytes kept, then the row naming them. Attachments are
   * never limited by a quota (the account's quota is its Drive's, drive/drive-quota.service.ts). The account's stored
   * usage is flagged once the row is there (drive/drive-usage-sql.ts).
   */
  async createAttachment(
    upload: FileUpload,
    scope: {
      /** The row's id, for a caller that derives it so that keeping the same file twice names one row. */
      id?: string;
      ownerId: string;
      sessionId?: string | null;
      taskId?: string | null;
      label?: string | null;
      retention?: string | null;
      testReport?: TestReportSummary | null;
      /** A session guest's image (0880): the guest who uploaded it, on a row of the owner's session. */
      uploadedByGuestId?: string | null;
    },
  ): Promise<{ id: string }> {
    // Read before `store`, which may take the temporary file away.
    const size = upload.mimetype.startsWith('image/') ? await uploadedImageSize(upload.path) : null;
    const sha256 = await this.store(upload);
    const createdAt = new Date();
    const row = await this.prisma.attachment.create({
      data: {
        id: scope.id,
        ownerId: scope.ownerId,
        sessionId: scope.sessionId ?? null,
        taskId: scope.taskId ?? null,
        mimeType: upload.mimetype,
        sizeBytes: upload.size,
        width: size?.width ?? null,
        height: size?.height ?? null,
        fileName: upload.originalname || null,
        sha256,
        label: scope.label ?? null,
        retention: scope.retention ?? null,
        createdAt,
        expiresAt: scope.retention === FILE_UPLOAD_RETENTION ? uploadExpiry(createdAt) : null,
        testReportSummary: (scope.testReport ?? undefined) as Prisma.InputJsonValue | undefined,
        uploadedByGuestId: scope.uploadedByGuestId ?? null,
      },
      select: { id: true },
    });
    await flagDriveUsage(this.prisma, [scope.ownerId]);
    return row;
  }

  /**
   * The bytes of the attachment row `where` finds — `where` says whose it may be, which is the caller's
   * to decide — or null when it finds none. From the store the row's sha256 names, or, for a row whose bytes
   * are not in one, from its `data`.
   */
  async open(where: Prisma.AttachmentWhereInput): Promise<OpenedFile | null> {
    const row = await this.prisma.attachment.findFirst({
      where,
      select: {
        id: true,
        mimeType: true,
        fileName: true,
        sha256: true,
        expiredAt: true,
        blob: { select: { storage: true, sizeBytes: true } },
      },
    });
    if (!row) return null;
    const { mimeType, fileName } = row;
    let storeFailure: unknown;
    if (row.sha256 && row.blob) {
      try {
        const content = await this.storeOf(row.blob.storage)?.open(row.sha256);
        if (content) return { content, mimeType, fileName, sizeBytes: row.blob.sizeBytes };
      } catch (error) {
        // A row the copy has reached is not left to a store that fails while its bytes are still in `data`.
        storeFailure = error;
      }
    }
    const legacy = await this.prisma.attachment.findUnique({ where: { id: row.id }, select: { data: true, sha256: true } });
    if (legacy?.data) {
      if (row.blob) this.warnOfStoreFallback(row.id, row.blob.storage, storeFailure);
      const data = Buffer.from(legacy.data);
      return { content: data, mimeType, fileName, sizeBytes: data.length };
    }
    // Copied and cleared since `row` was read (attachment-migration.ts): the row names its bytes now.
    if (legacy?.sha256 && !row.sha256) return this.open({ id: row.id });
    if (storeFailure) throw storeFailure;
    // Not something gone wrong, so nothing is logged: what is left of the file is what its row says.
    if (row.expiredAt) {
      throw new GoneException({
        statusCode: 410,
        error: 'Gone',
        message: `this file expired on ${row.expiredAt.toISOString().slice(0, 10)} and its bytes have been deleted; its name, size and sha256 remain`,
        // For a client's placeholder, which words the date in the reader's own time as a card's does.
        expiredAt: row.expiredAt.toISOString(),
      });
    }
    this.logger.error(
      `attachment ${row.id} names bytes ${row.sha256} that the ${row.blob?.storage ?? 'configured'} file store does not hold`,
    );
    throw new NotFoundException('attachment bytes are missing');
  }

  /**
   * Say that a copied row was answered from `data` because its store failed or no longer holds the bytes. The reader
   * cannot tell, so without this a store gone bad stays unseen until the clear refuses its rows. At most once a minute for
   * each store, with how many reads went the same way in between.
   */
  private warnOfStoreFallback(id: string, storage: string, failure: unknown): void {
    const now = Date.now();
    const last = this.storeFallbacks.get(storage);
    if (last && now - last.warnedAt < STORE_FALLBACK_WARNING_MS) {
      last.readsSince += 1;
      return;
    }
    this.storeFallbacks.set(storage, { warnedAt: now, readsSince: 0 });
    const why = failure ? `could not be read: ${messageOf(failure)}` : 'does not hold these bytes';
    const since = last?.readsSince ? ` ${last.readsSince} more reads went the same way since the last warning.` : '';
    this.logger.warn(`attachment ${id} was answered from Postgres: the ${storage} file store ${why}.${since}`);
  }

  /** The whole of an attachment's bytes, for a caller that hands them on in one piece. */
  async read(where: Prisma.AttachmentWhereInput): Promise<{ data: Buffer; mimeType: string } | null> {
    const file = await this.open(where);
    if (!file) return null;
    if (Buffer.isBuffer(file.content)) return { data: file.content, mimeType: file.mimeType };
    const chunks: Buffer[] = [];
    for await (const chunk of file.content) chunks.push(chunk as Buffer);
    return { data: Buffer.concat(chunks), mimeType: file.mimeType };
  }

  /** The first `limit` bytes of an attachment, and no more of it than that is read: a stream leaves off at the `break`. */
  private async head(where: Prisma.AttachmentWhereInput, limit: number): Promise<Buffer> {
    const file = await this.open(where);
    if (!file) return Buffer.alloc(0);
    if (Buffer.isBuffer(file.content)) return file.content.subarray(0, limit);
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of file.content) {
      chunks.push(chunk as Buffer);
      length += (chunk as Buffer).length;
      if (length >= limit) break;
    }
    return Buffer.concat(chunks).subarray(0, limit);
  }

  /** The room left on the disk under the files directory. */
  async freeBytes(): Promise<number> {
    await mkdir(this.config.dir, { recursive: true });
    const { bavail, bsize } = await statfs(this.config.dir);
    return bavail * bsize;
  }

  /**
   * What the store `blob` names really holds under its name, read back to the last byte: what the clear checks before it
   * lets a row's `data` go. Null when it holds nothing there, or when this deployment has no such store. The bytes pass
   * through in the store's own chunks, so a file of any size takes the same memory.
   */
  async readBack(blob: { sha256: string; storage: string }): Promise<{ sha256: string; sizeBytes: number } | null> {
    const content = await this.storeOf(blob.storage)?.open(blob.sha256);
    if (!content) return null;
    const hash = createHash('sha256');
    let sizeBytes = 0;
    for await (const chunk of content) {
      hash.update(chunk as Buffer);
      sizeBytes += (chunk as Buffer).length;
    }
    return { sha256: hash.digest('hex'), sizeBytes };
  }

  /**
   * What citing these files as evidence takes from the file store (§2.4), before the transaction that saves it, which holds
   * the task's lock: a row from before Drive gets the sha256 the citation binds, and an image's header says how big
   * it is, which is kept on the citation so that no later read of it has to come here. Keyed by file. The citation
   * itself is judged in that transaction, so this reads the owner's rows whether or not it will hold. An expired row has
   * nothing to take: that transaction refuses a new version citing it. It answers a retry of the version that already did,
   * though one citing an image only while the digest still comes out the same, which it no longer does without this size.
   */
  async prepareCitedFiles(ownerId: string, ids: string[]): Promise<Map<string, ImageSize>> {
    const images = new Map<string, ImageSize>();
    if (ids.length === 0) return images;
    const rows = await this.prisma.attachment.findMany({
      where: { id: { in: ids }, ownerId, expiredAt: null },
      select: { id: true, sha256: true, mimeType: true },
    });
    for (const row of rows) {
      await this.referenceOf(row);
      if (!row.mimeType.startsWith('image/')) continue;
      const size = imageSizeOf(await this.head({ id: row.id }, IMAGE_HEADER_BYTES));
      if (size) images.set(row.id, size);
    }
    return images;
  }

  /**
   * The sha256 a copy of the attachment row `row` names, so that a copy is a row and never the bytes again:
   * the row's own, or — for a row whose bytes are still in `data` — that of those bytes once they are kept,
   * written onto the row so that the next copy reads it there. The copy of old attachments is this, a row at a time
   * (attachment-migration.ts). `data` stays: only the clear takes it.
   */
  async referenceOf(row: { id: string; sha256: string | null }): Promise<string> {
    if (row.sha256) return row.sha256;
    const legacy = await this.prisma.attachment.findUnique({ where: { id: row.id }, select: { data: true, sha256: true, ownerId: true } });
    if (!legacy) throw new NotFoundException('attachment not found');
    if (legacy.sha256) return legacy.sha256;
    // attachment_bytes_present: a row that names no bytes in the store has them in `data`.
    const sha256 = await this.storeBytes(legacy.data as Uint8Array);
    await this.prisma.attachment.updateMany({ where: { id: row.id, sha256: null }, data: { sha256 } });
    // Named, the row counts once with every other row of the same bytes, and not at all when the Drive holds them.
    await flagDriveUsage(this.prisma, [legacy.ownerId]);
    return sha256;
  }

  /**
   * A file an agent keeps (`file_upload`). It is always a row of the session that uploaded it, which is what lets that
   * session fetch it and what makes it its task's: `listFiles` finds it through `session.taskId`, and a row of the
   * task's own would be a template that every later run gets in its prompt (migration 0241,
   * tasks.service.ts#copyTaskAttachments). So `taskId` can only say which task the session believes it is running, and
   * anything else is refused before a row is written.
   *
   * `as` asks for a test report's summary, read here because the temporary file is gone once `store` has kept it. The
   * upload never depends on it: a file that is no report is kept all the same, and the answer's `note` says so.
   */
  async uploadFile(
    upload: FileUpload,
    session: { id: string; ownerId: string; taskId: string | null },
    options: { taskId?: string; label?: string; as?: typeof TEST_REPORT_UPLOAD },
  ): Promise<FileView & { note?: string }> {
    await refuseCredentialIn(upload);
    if (options.taskId !== undefined && options.taskId !== session.taskId) {
      throw new BadRequestException(
        'taskId has to be the task this session is running, or left out: a file stays with the session that uploads it, '
          + "and counts as that session's task. To give a file to another task as an input, use task_create's attachmentIds.",
      );
    }
    const testReport = options.as ? parseTestReport(await readFile(upload.path, 'utf8')) : null;
    const { id } = await this.createAttachment(upload, {
      ownerId: session.ownerId,
      sessionId: session.id,
      label: options.label?.trim() || null,
      retention: FILE_UPLOAD_RETENTION,
      testReport,
    });
    const view = fileView(await this.prisma.attachment.findUniqueOrThrow({ where: { id }, select: FILE_VIEW_SELECT }));
    return options.as && !testReport ? { ...view, note: NOT_A_TEST_REPORT } : view;
  }

  /**
   * Which row a session may read as `fileId` (§2.7), as the `where` for `open` and `describeFile`: a file of its own, or one
   * an evidence revision cites when that task's evidence is this session's to judge (`sessionJudgesEvidence`). Anything
   * else comes to the first, which finds nothing, so that a file a session may not read is a file that is not there.
   *
   * A bundle's files name the revision too, so a judge given the manifest can fetch what it lists. Nothing of another
   * account's is found: every read here is under this session's owner.
   */
  async readableInSession(
    session: { id: string; ownerId: string; taskId: string | null },
    fileId: string,
  ): Promise<Prisma.AttachmentWhereInput> {
    const ownerId = session.ownerId;
    if (await this.landingEvidenceReadable(ownerId, session.id, fileId)) return { id: fileId, ownerId };
    const cited = await this.prisma.attachment.findFirst({
      where: { id: fileId, ownerId, evidenceId: { not: null } },
      select: { evidenceId: true },
    });
    const evidence = cited && await this.prisma.taskCompletionEvidence.findFirst({
      where: { id: cited.evidenceId!, ownerId },
      select: { taskId: true },
    });
    return evidence && (await sessionJudgesEvidence(this.prisma, { ownerId, taskId: evidence.taskId }, session))
      ? { id: fileId, ownerId }
      : { id: fileId, sessionId: session.id };
  }

  private async landingEvidenceReadable(ownerId: string, sessionId: string, fileId: string): Promise<boolean> {
    const caller = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId, deletedAt: null, completedAt: null, finishedAt: null },
      select: { openedBy: true },
    });
    if (caller?.openedBy !== 'POLICY_GATE' && caller?.openedBy !== 'LANDING_VERIFIER') return false;
    const verifierStep = caller.openedBy === 'LANDING_VERIFIER'
      ? await this.prisma.projectLandingPlanStep.findFirst({ where: { ownerId, verifierSessionId: sessionId }, select: { candidateId: true } })
      : null;
    if (caller.openedBy === 'LANDING_VERIFIER' && !verifierStep) return false;
    const candidate = await this.prisma.projectLandingCandidate.findFirst({
      where: {
        ownerId, settledAt: null, state: { notIn: [...CANDIDATE_TERMINAL_STATES] },
        ...(caller.openedBy === 'POLICY_GATE' ? { policySessionId: sessionId } : { id: verifierStep!.candidateId }),
      },
      select: { id: true, projectId: true, catchUpFromId: true },
    });
    if (!candidate) return false;
    const file = await this.prisma.attachment.findFirst({
      where: { id: fileId, ownerId }, select: { id: true, fileBundleId: true, evidenceId: true },
    });
    if (!file) return false;
    const ids = [...new Set([file.id, ...(file.fileBundleId ? [file.fileBundleId] : [])])];
    const cited = await this.prisma.attachment.findMany({
      where: { ownerId, id: { in: ids }, evidenceId: { not: null } }, select: { evidenceId: true },
    });
    if (cited.length && await this.prisma.taskCompletionEvidence.findFirst({
      where: { ownerId, id: { in: cited.map((row) => row.evidenceId!) }, task: { ownerId, projectId: candidate.projectId } },
      select: { id: true },
    })) return true;
    const lineage = [candidate.id];
    let cursor = candidate.catchUpFromId;
    for (let depth = 0; depth < MAX_TOTAL_CATCH_UP_LINEAGE && cursor && !lineage.includes(cursor); depth += 1) {
      const ancestor: { id: string; catchUpFromId: string | null } | null = await this.prisma.projectLandingCandidate.findFirst({
        where: { id: cursor, ownerId, projectId: candidate.projectId }, select: { id: true, catchUpFromId: true },
      });
      if (!ancestor) break;
      lineage.push(ancestor.id);
      cursor = ancestor.catchUpFromId;
    }
    const steps = await this.prisma.projectLandingPlanStep.findMany({
      where: { ownerId, candidateId: { in: lineage } }, select: { evidenceFileIds: true },
    });
    const names = new Set(ids.flatMap((id) => [id, uuidToBase62(id)]));
    return steps.some(({ evidenceFileIds }) => Array.isArray(evidenceFileIds)
      && evidenceFileIds.some((id) => typeof id === 'string' && names.has(id)));
  }

  /** The row `where` finds, as an agent is told of it; null when it finds none. `where` says whose it may be. */
  async describeFile(where: Prisma.AttachmentWhereInput): Promise<FileView | null> {
    const row = await this.prisma.attachment.findFirst({ where, select: FILE_VIEW_SELECT });
    return row && fileView(row);
  }

  /**
   * What a link to a file opens in a transcript: null when the owner's row `id` is a single file, or the folder when it is
   * a bundle's manifest, with its files by path. Read from rows, like the evidence card, so an expired folder still lists
   * what was in it; null for a row that is not the owner's, which the route answers as 404 itself.
   */
  async folderOf(ownerId: string, id: string): Promise<FolderView | null | undefined> {
    const row = await this.prisma.attachment.findFirst({
      where: { id, ownerId },
      select: { id: true, fileBundleId: true, fileName: true, label: true },
    });
    if (!row) return undefined;
    if (row.fileBundleId !== row.id) return null;
    const files = await this.prisma.attachment.findMany({
      where: { ownerId, fileBundleId: row.id, id: { not: row.id } },
      orderBy: [{ fileName: 'asc' }, { id: 'asc' }],
      select: { id: true, fileName: true, mimeType: true, sizeBytes: true, expiredAt: true },
    });
    return {
      id: uuidToBase62(row.id),
      name: row.fileName?.replace(/\.json$/, '') ?? null,
      label: row.label,
      files: files.map((file) => ({
        id: uuidToBase62(file.id),
        path: file.fileName ?? '',
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        expiredAt: file.expiredAt,
      })),
    };
  }

  /**
   * The owner's files of one task, one session or one evidence version, newest first (`file_list`). A task's are its
   * inputs and what the sessions that ran it kept with `file_upload`: not everything in those sessions, because every
   * run holds its own copy of each input (tasks.service.ts#copyTaskAttachments), under another id, and one input would
   * be listed once per run. A bundle is one row, not its files: its manifest lists them, and a folder of any size does
   * not crowd out everything else. An id that names nothing of the owner's is refused rather than answered empty, so
   * that a mistyped id is not read as "no files".
   *
   * An evidence version's are what it cites, read off the version itself because `attachment.evidence_id` names only the
   * newest version citing a file. A file of a bundle cited by itself is listed, being what the version says.
   */
  async listFiles(
    ownerId: string,
    filter: { taskId?: string; sessionId?: string; evidenceId?: string },
  ): Promise<{ files: FileView[]; truncated: boolean }> {
    const { taskId, sessionId, evidenceId } = filter;
    if ([taskId, sessionId, evidenceId].filter((id) => id !== undefined).length !== 1) {
      throw new BadRequestException('name exactly one of taskId, sessionId or evidenceId');
    }
    let scope: Prisma.AttachmentWhereInput;
    if (taskId) {
      const task = await this.prisma.task.findFirst({ where: { id: taskId, ownerId }, select: { id: true } });
      if (!task) throw new NotFoundException('task not found');
      scope = { OR: [{ taskId }, { retention: FILE_UPLOAD_RETENTION, session: { taskId, deletedAt: null } }] };
    } else if (sessionId) {
      const session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId, deletedAt: null }, select: { id: true } });
      if (!session) throw new NotFoundException('session not found');
      scope = { sessionId };
    } else {
      const version = await this.prisma.taskCompletionEvidence.findFirst({ where: { id: evidenceId, ownerId }, select: { evidence: true } });
      if (!version) throw new NotFoundException('evidence not found');
      scope = { id: { in: citedFileIds(storedEvidenceEnvelope(version.evidence)?.checks ?? []) } };
    }
    const rows = await this.prisma.attachment.findMany({
      where: {
        AND: [
          scope,
          { ownerId },
          evidenceId ? {} : { OR: [{ fileBundleId: null }, { fileBundleId: { equals: this.prisma.attachment.fields.id } }] },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: FILE_LIST_LIMIT + 1,
      select: FILE_VIEW_SELECT,
    });
    return { files: rows.slice(0, FILE_LIST_LIMIT).map(fileView), truncated: rows.length > FILE_LIST_LIMIT };
  }

  /**
   * The files one version of a task's evidence cites, for the card that shows them (§2.6): each cited file and each file of
   * a cited folder, in the order the version cites them, and a folder's by path. A file cited twice, or cited beside its
   * folder, is one entry. A task of another account is the same 404 as a task that does not exist.
   *
   * Everything here is read from rows and none of it from the store, a folder's manifest included: expiry takes the bytes
   * and leaves the rows (§2.8), so an expired file reads as it always did. `listFiles` answers the agents' doors, which want
   * a folder as one row; a card wants what is in it.
   */
  async evidenceFiles(ownerId: string, taskId: string, revision: string, offset = 0): Promise<EvidenceFileList> {
    const task = await this.prisma.task.findFirst({ where: { id: taskId, ownerId }, select: { id: true } });
    if (!task) throw new NotFoundException('task not found');
    const number = /^[1-9]\d{0,18}$/.test(revision) ? BigInt(revision) : null;
    const version = number === null || number > MAX_REVISION
      ? null
      : await this.prisma.taskCompletionEvidence.findFirst({
        where: { taskId, ownerId, revision: number },
        select: { revision: true, submittedAt: true, evidence: true },
      });
    if (!version) throw new NotFoundException('evidence not found');
    const checks = new Map((storedEvidenceEnvelope(version.evidence)?.checks ?? []).flatMap((check) => {
      const [id] = citedFileIds([check]);
      return id ? [[id, check] as const] : [];
    }));
    const rows = await this.prisma.attachment.findMany({
      where: { id: { in: [...checks.keys()] }, ownerId },
      select: FILE_VIEW_SELECT,
    });
    const found = new Map(rows.map((row) => [row.id, row]));
    const folders = rows.filter((row) => row.fileBundleId === row.id);
    const held = new Map(await Promise.all(folders.map(async (folder) => {
      const { _count, _sum } = await this.prisma.attachment.aggregate({
        where: membersOf(ownerId, folder),
        _count: { _all: true },
        _sum: { sizeBytes: true },
      });
      return [folder.id, { fileCount: _count._all, totalBytes: _sum.sizeBytes ?? 0 }] as const;
    })));
    const sections = [...checks].flatMap(([id, check]): EvidenceFileSection[] => {
      const row = found.get(id);
      if (!row) return [{ fileCount: 1, totalBytes: 0, file: goneFile(check) }];
      if (row.fileBundleId !== null && row.fileBundleId !== id && held.has(row.fileBundleId)) return [];
      const folder = held.get(id);
      return folder ? [{ ...folder, folder: row }] : [{ fileCount: 1, totalBytes: row.sizeBytes, file: evidenceFile(row, null, check) }];
    });
    const files: EvidenceFileView[] = [];
    let skip = offset;
    for (const section of sections) {
      if (files.length === EVIDENCE_FILES_PAGE) break;
      if (skip >= section.fileCount) {
        skip -= section.fileCount;
      } else if ('file' in section) {
        files.push(section.file);
        skip = 0;
      } else {
        const members = await this.prisma.attachment.findMany({
          where: membersOf(ownerId, section.folder),
          orderBy: [{ fileName: 'asc' }, { id: 'asc' }],
          skip,
          take: EVIDENCE_FILES_PAGE - files.length,
          select: FILE_VIEW_SELECT,
        });
        for (const member of members) files.push(evidenceFile(member, section.folder, checks.get(member.id)));
        skip = 0;
      }
    }
    const fileCount = sections.reduce((sum, section) => sum + section.fileCount, 0);
    const next = offset + files.length;
    return {
      revision: version.revision.toString(),
      submittedAt: version.submittedAt,
      fileCount,
      totalBytes: sections.reduce((sum, section) => sum + section.totalBytes, 0),
      files,
      nextOffset: files.length > 0 && next < fileCount ? next : null,
    };
  }

  /**
   * Pin a row or take its pin away (§2.8), the row `where` finds, which says whose it may be; null when it finds none. A
   * folder bundle's manifest brings the files in it along, since its pin is meant for the folder. A pin keeps the
   * file's session in Trash, and within the grace period it brings a deleted file back; once the bytes have gone it can only
   * say so.
   *
   * The bytes' rows are held while it lifts a tombstone (FOR SHARE), so the sweep sees either the tombstone or the file
   * brought back, and never deletes bytes under a pin it has not seen. The store is asked first as well, because a process
   * killed in the middle of a delete leaves a row that does not yet say its bytes went.
   */
  async setPinned(where: Prisma.AttachmentWhereInput, pinned: boolean): Promise<FileView | null> {
    const row = await this.prisma.attachment.findFirst({ where, select: { id: true, ownerId: true, fileBundleId: true } });
    if (!row) return null;
    const { id, ownerId } = row;
    const scope: Prisma.AttachmentWhereInput = row.fileBundleId === id ? { ownerId, OR: [{ id }, { fileBundleId: id }] } : { id };
    const notInStore = pinned ? await this.expiredBytesNotInStore(scope) : [];
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        if (!pinned) {
          await tx.attachment.updateMany({ where: scope, data: { pinnedAt: null } });
          return;
        }
        const names = await tx.attachment.findMany({ where: { AND: [scope, { sha256: { not: null } }] }, select: { sha256: true } });
        const held = await tx.$queryRaw<Array<{ sha256: string; gone: boolean }>>`
          SELECT sha256, bytes_deleted_at IS NOT NULL AS gone
            FROM file_blob
           WHERE sha256 = ANY(${[...new Set(names.map((name) => name.sha256 as string))]}::text[])
           ORDER BY sha256
           FOR SHARE`;
        const gone = [...held.filter((blob) => blob.gone).map((blob) => blob.sha256), ...notInStore];
        const named = await tx.attachment.findUniqueOrThrow({ where: { id }, select: { sha256: true } });
        if (named.sha256 && gone.includes(named.sha256)) {
          throw new GoneException('this file expired and its bytes have been deleted, so it cannot be pinned; upload it again');
        }
        // A file of a folder whose bytes went stays what it is, and the rest of the folder is kept.
        await tx.attachment.updateMany({
          where: { AND: [scope, { OR: [{ sha256: null }, { sha256: { notIn: gone } }] }] },
          data: { pinnedAt: new Date(), expiredAt: null },
        });
      },
      loggedRetry(this.logger, 'files.setPinned'),
    );
    // A pin lifts a tombstone, and the file counts again.
    if (pinned) await flagDriveUsage(this.prisma, [ownerId]);
    return fileView(await this.prisma.attachment.findUniqueOrThrow({ where: { id }, select: FILE_VIEW_SELECT }));
  }

  /** The sha256 of each expired row `scope` finds whose store no longer holds its bytes. */
  private async expiredBytesNotInStore(scope: Prisma.AttachmentWhereInput): Promise<string[]> {
    const rows = await this.prisma.attachment.findMany({
      where: { AND: [scope, { expiredAt: { not: null } }, { sha256: { not: null } }] },
      distinct: ['sha256'],
      select: { sha256: true, blob: { select: { storage: true } } },
    });
    const missing: string[] = [];
    for (const { sha256, blob } of rows) {
      if (sha256 && blob && !(await this.storeOf(blob.storage)?.has(sha256))) missing.push(sha256);
    }
    return missing;
  }

  /**
   * What an account keeps (§2.10), for its Settings: each content once, however many rows name it, because
   * that is what is kept. A row with a tombstone no longer counts, its bytes being on their way out.
   */
  private async storedTotals(ownerId: string): Promise<{ bytes: number; files: number }> {
    const [totals] = await this.prisma.$queryRaw<Array<{ bytes: bigint; files: bigint }>>`
      SELECT COALESCE(SUM(size), 0)::bigint AS bytes, COUNT(*)::bigint AS files
        FROM (
          SELECT MAX(size_bytes) AS size
            FROM attachment
           WHERE owner_id = ${ownerId}::uuid AND expired_at IS NULL
           GROUP BY COALESCE(sha256, id::text)
        ) AS contents`;
    return { bytes: Number(totals.bytes), files: Number(totals.files) };
  }

  /**
   * What the account keeps in all (§2.5): the drive's share, the rest, and their sum, each content once. A content the
   * drive names (a chunk of a version, current or in Trash, or of a write not committed yet) is the drive's even when an
   * attachment holds the same bytes, so it is never counted twice. `driveBytes` is what the account's Drive quota counts
   * (drive/drive-quota.service.ts). Both shares are `stored`, the account's stored figure with when it was computed
   * (drive/drive-usage.service.ts): nothing of the account is counted here.
   */
  async driveUsage(stored: Pick<DriveUsage, 'driveBytes' | 'trashBytes' | 'otherBytes' | 'asOf' | 'stale'>): Promise<DriveUsage> {
    const usage = { totalBytes: stored.driveBytes + stored.otherBytes, ...stored };
    const { storeQuotaBytes } = this.config;
    if (storeQuotaBytes === undefined) return usage;
    const storeUsedBytes = await this.s3StoreUsedBytes();
    return { ...usage, storeUsedBytes, storeQuotaBytes, nearQuota: storeUsedBytes >= storeQuotaBytes - Math.floor(storeQuotaBytes / 5) };
  }

  /**
   * The bytes Orbit still keeps in S3. A figure once read is answered at once, and an expired one is read again behind
   * that answer; only with no figure yet does the caller wait for the read.
   */
  private async s3StoreUsedBytes(): Promise<number> {
    const kept = this.storeUsage;
    if (!kept) return this.readS3StoreUsedBytes();
    // A failure is logged by the read itself, and the kept figure stays.
    if (Date.now() >= kept.expiresAt) void this.readS3StoreUsedBytes().catch(() => {});
    return kept.bytes;
  }

  /** Count them, once for all who ask while the count runs. */
  private readS3StoreUsedBytes(): Promise<number> {
    this.storeUsageRead ??= this.prisma.fileBlob.aggregate({
      where: { storage: 's3', bytesDeletedAt: null },
      _sum: { sizeBytes: true },
    }).then(({ _sum }) => {
      const bytes = _sum.sizeBytes ?? 0;
      this.storeUsage = { bytes, expiresAt: Date.now() + STORE_USAGE_CACHE_MS };
      return bytes;
    }).catch((error: unknown) => {
      this.logger.warn(`could not read how many bytes the S3 store keeps: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }).finally(() => {
      this.storeUsageRead = undefined;
    });
    return this.storeUsageRead;
  }

  /**
   * What Settings shows of an account's files (§2.10): what it keeps, where most of that is, and how fast it grows. In a
   * team the amounts are the whole team's, and the tasks and projects named are those this reader sees.
   */
  async usage(reader: WorkReader, now: Date = new Date()): Promise<StorageUsage> {
    const { ownerId } = viewerFrom(reader);
    const totals = await this.storedTotals(ownerId);
    // Each content once within a task and within a project, so that the runs of one task do not count its inputs twice.
    const tasks = await this.prisma.$queryRaw<Array<{ id: string; title: string; bytes: bigint; files: bigint }>>`
      SELECT t.id, t.title, SUM(c.size)::bigint AS bytes, COUNT(*)::bigint AS files
        FROM (
          SELECT COALESCE(a.task_id, s.task_id) AS task_id, MAX(a.size_bytes) AS size
            FROM attachment a
            LEFT JOIN session s ON s.id = a.session_id
           WHERE a.owner_id = ${ownerId}::uuid AND a.expired_at IS NULL AND COALESCE(a.task_id, s.task_id) IS NOT NULL
           GROUP BY 1, COALESCE(a.sha256, a.id::text)
        ) AS c
        JOIN task t ON t.id = c.task_id
       WHERE ${visibleSql(reader, 'task', 't')}
       GROUP BY t.id, t.title
       ORDER BY bytes DESC, t.id
       LIMIT ${USAGE_RANKING_ROWS}`;
    const projects = await this.prisma.$queryRaw<Array<{ id: string; title: string; bytes: bigint; files: bigint }>>`
      SELECT p.id, p.title, SUM(c.size)::bigint AS bytes, COUNT(*)::bigint AS files
        FROM (
          SELECT t.project_id, MAX(a.size_bytes) AS size
            FROM attachment a
            LEFT JOIN session s ON s.id = a.session_id
            JOIN task t ON t.id = COALESCE(a.task_id, s.task_id)
           WHERE a.owner_id = ${ownerId}::uuid AND a.expired_at IS NULL AND t.project_id IS NOT NULL
           GROUP BY 1, COALESCE(a.sha256, a.id::text)
        ) AS c
        JOIN project p ON p.id = c.project_id
       WHERE ${visibleSql(reader, 'project', 'p')}
       GROUP BY p.id, p.title
       ORDER BY bytes DESC, p.id
       LIMIT ${USAGE_RANKING_ROWS}`;
    // A content counts in the week the account first kept it. Expired files count: this says what arrived, not what is left.
    const weeks = await this.prisma.$queryRaw<Array<{ week: string; bytes: bigint }>>`
      SELECT to_char(date_trunc('week', first_kept), 'YYYY-MM-DD') AS week, SUM(size)::bigint AS bytes
        FROM (
          SELECT MIN(created_at) AS first_kept, MAX(size_bytes) AS size
            FROM attachment
           WHERE owner_id = ${ownerId}::uuid
           GROUP BY COALESCE(sha256, id::text)
        ) AS contents
       WHERE first_kept >= ${weekStart(now, USAGE_WEEKS - 1)}::timestamp
       GROUP BY 1`;
    const added = new Map(weeks.map(({ week, bytes }) => [week, Number(bytes)]));
    return {
      totalBytes: totals.bytes,
      fileCount: totals.files,
      projects: projects.map(({ id, title, bytes, files }) => ({ projectId: id, title, bytes: Number(bytes), fileCount: Number(files) })),
      tasks: tasks.map(({ id, title, bytes, files }) => ({ taskId: id, title, bytes: Number(bytes), fileCount: Number(files) })),
      weeks: Array.from({ length: USAGE_WEEKS }, (_, index) => {
        const start = weekStart(now, USAGE_WEEKS - 1 - index);
        return { weekStart: start, bytes: added.get(start) ?? 0 };
      }),
    };
  }

  /**
   * The contents one of `usage`'s rows counts (§2.10), each once, largest or newest first: a project's or a task's as
   * `usage` ranks them, kept now, and a week's as it counts them, everything that arrived then, expired or not. What a
   * content's pin, date and holds say is read over every row of it the account keeps, because a delete acts on all of them.
   * Null when the project or task is not this account's. In a team, every row here is one this reader sees.
   */
  async storedFiles(
    reader: WorkReader,
    scope: StoredFilesScope,
    order: 'size' | 'newest',
    cursor: string | null,
  ): Promise<StoredFilesPage | null> {
    const { ownerId } = viewerFrom(reader);
    let title: string;
    let rows: Prisma.Sql;
    if (scope.kind === 'week') {
      title = scope.weekStart;
      const from = new Date(`${scope.weekStart}T00:00:00Z`);
      const to = new Date(from.getTime() + 7 * 24 * 60 * 60 * 1000);
      rows = Prisma.sql`
        SELECT a.* FROM attachment a
         WHERE a.owner_id = ${ownerId}::uuid AND ${seenFileSql(reader)}
           AND COALESCE(a.sha256, a.id::text) IN (
             SELECT COALESCE(sha256, id::text) FROM attachment WHERE owner_id = ${ownerId}::uuid
              GROUP BY 1 HAVING MIN(created_at) >= ${from} AND MIN(created_at) < ${to})`;
    } else {
      const named = scope.kind === 'task'
        ? await this.prisma.task.findFirst({ where: { id: scope.id, ownerId }, select: { title: true } })
        : await this.prisma.project.findFirst({ where: { id: scope.id, ownerId }, select: { title: true } });
      if (!named) return null;
      title = named.title;
      const within = scope.kind === 'task'
        ? Prisma.sql`COALESCE(a.task_id, s.task_id) = ${scope.id}::uuid`
        : Prisma.sql`COALESCE(a.task_id, s.task_id) IN (SELECT id FROM task WHERE project_id = ${scope.id}::uuid)`;
      rows = Prisma.sql`
        SELECT a.* FROM attachment a
          LEFT JOIN session s ON s.id = a.session_id
         WHERE a.owner_id = ${ownerId}::uuid AND a.expired_at IS NULL AND ${within} AND ${seenFileSql(reader)}`;
    }
    const offset = cursor === null ? 0 : Number.parseInt(cursor, 10);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new BadRequestException('cursor is not one this list gave');
    const ordering = order === 'size'
      ? Prisma.sql`c.size DESC, c.first_kept DESC, c.content`
      : Prisma.sql`c.first_kept DESC, c.size DESC, c.content`;
    const found = await this.prisma.$queryRaw<Array<{
      id: string; file_name: string | null; label: string | null; mime_type: string; size: number; first_kept: Date;
      task_id: string | null; task_title: string | null; session_id: string | null; session_title: string | null;
      retention: string | null; own_task_id: string | null; live: number; pinned_at: Date | null;
      expired_at: Date | null; evidence: boolean; conversation: boolean; total_bytes: bigint; total_files: bigint;
    }>>`
      WITH scoped AS (${rows}),
      contents AS (
        SELECT COALESCE(sha256, id::text) AS content, MAX(size_bytes) AS size, MIN(created_at) AS first_kept
          FROM scoped GROUP BY 1
      ),
      shown AS (
        SELECT DISTINCT ON (COALESCE(sha256, id::text)) COALESCE(sha256, id::text) AS content, *
          FROM scoped
         ORDER BY COALESCE(sha256, id::text), (expired_at IS NULL) DESC, (retention = ${FILE_UPLOAD_RETENTION}) DESC NULLS LAST,
                  created_at, id
      ),
      everywhere AS (
        SELECT COALESCE(sha256, id::text) AS content,
               COUNT(*)::int AS live,
               MAX(pinned_at) AS pinned_at,
               bool_or(retention = ${FILE_UPLOAD_RETENTION} AND expires_at IS NULL) AS evidence,
               bool_or(retention IS DISTINCT FROM ${FILE_UPLOAD_RETENTION} AND task_id IS NULL) AS conversation
          FROM attachment a
         WHERE owner_id = ${ownerId}::uuid AND expired_at IS NULL
           AND COALESCE(sha256, id::text) IN (SELECT content FROM contents)
           AND ${seenFileSql(reader)}
         GROUP BY 1
      ),
      totals AS (SELECT COALESCE(SUM(size), 0)::bigint AS total_bytes, COUNT(*)::bigint AS total_files FROM contents)
      SELECT sh.id, sh.file_name, sh.label, sh.mime_type, c.size, c.first_kept,
             t.id AS task_id, t.title AS task_title, se.id AS session_id, se.title AS session_title,
             sh.retention, sh.task_id AS own_task_id,
             COALESCE(e.live, 0) AS live, e.pinned_at, sh.expired_at,
             COALESCE(e.evidence, false) AS evidence, COALESCE(e.conversation, false) AS conversation,
             totals.total_bytes, totals.total_files
        FROM contents c
        JOIN shown sh ON sh.content = c.content
        LEFT JOIN everywhere e ON e.content = c.content
        LEFT JOIN session se ON se.id = sh.session_id
        LEFT JOIN task t ON t.id = COALESCE(sh.task_id, se.task_id)
        CROSS JOIN totals
       ORDER BY ${ordering}
       LIMIT ${STORED_FILES_PAGE + 1} OFFSET ${offset}`;
    const totals = found[0]
      ? { totalBytes: Number(found[0].total_bytes), fileCount: Number(found[0].total_files) }
      : await this.storedFilesTotals(ownerId, rows);
    return {
      title,
      ...totals,
      files: found.slice(0, STORED_FILES_PAGE).map((row) => ({
        id: row.id,
        fileName: row.file_name,
        label: row.label,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size),
        createdAt: row.first_kept,
        taskId: row.task_id,
        taskTitle: row.task_title,
        sessionId: row.session_id,
        sessionTitle: row.session_title,
        source: row.retention === FILE_UPLOAD_RETENTION ? 'upload' : row.own_task_id ? 'task-input' : 'conversation',
        pinnedAt: row.live > 0 ? row.pinned_at : null,
        expiredAt: row.live > 0 ? null : row.expired_at,
        heldBy: row.evidence ? 'EVIDENCE' : row.conversation ? 'CONVERSATION' : null,
        alsoIn: Math.max(0, row.live - (row.expired_at === null ? 1 : 0)),
      })),
      nextCursor: found.length > STORED_FILES_PAGE ? String(offset + STORED_FILES_PAGE) : null,
    };
  }

  /** The totals of a list whose page came back empty: past its end, or of nothing. */
  private async storedFilesTotals(ownerId: string, rows: Prisma.Sql): Promise<{ totalBytes: number; fileCount: number }> {
    const [totals] = await this.prisma.$queryRaw<Array<{ bytes: bigint; files: bigint }>>`
      WITH scoped AS (${rows})
      SELECT COALESCE(SUM(size), 0)::bigint AS bytes, COUNT(*)::bigint AS files
        FROM (SELECT MAX(size_bytes) AS size FROM scoped GROUP BY COALESCE(sha256, id::text)) AS c`;
    return { totalBytes: Number(totals.bytes), fileCount: Number(totals.files) };
  }

  /** The rows of one content this reader sees, as what to add to a `where` of them; nothing for one who sees them all. */
  private async seenFiles(reader: WorkReader, sha256: string): Promise<{ id?: { in: string[] } }> {
    const viewer = viewerFrom(reader);
    if (seesAll(viewer)) return {};
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT a.id FROM attachment a
       WHERE a.owner_id = ${viewer.ownerId}::uuid AND a.sha256 = ${sha256} AND ${seenFileSql(reader)}`;
    return { id: { in: rows.map((row) => row.id) } };
  }

  /**
   * Delete a content from Settings (§2.10): every row of it the account keeps goes. An agent's
   * upload gets its tombstone, and loses a pin; a task's input that no run was handed is deleted, as the task's own door
   * deletes it. The bytes go a grace period after the last row lets them go (file-retention-sweep.ts), and every row keeps
   * its name and size. Refused whole when evidence holds any row of it, or a session does. False when the account has no
   * such file. A content already gone answers true. In a team a copy in work this reader does not see is not theirs to
   * delete: it stays, and so do the bytes.
   */
  async deleteEverywhere(reader: WorkReader, id: string): Promise<boolean> {
    const { ownerId } = viewerFrom(reader);
    const named = await this.prisma.attachment.findFirst({ where: { id, ownerId }, select: { sha256: true } });
    if (!named) return false;
    const content: Prisma.AttachmentWhereInput = named.sha256
      ? { ownerId, sha256: named.sha256, ...await this.seenFiles(reader, named.sha256) }
      : { id, ownerId };
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        // The rows as they are now, locked in id order: evidence that cites one writes it, so it has committed first or
        // will find the tombstone and refuse (task-completion-evidence.service.ts).
        const ids = (await tx.attachment.findMany({ where: { ...content, expiredAt: null }, select: { id: true }, orderBy: { id: 'asc' } }))
          .map((row) => row.id);
        if (ids.length === 0) return;
        await tx.$queryRaw`SELECT id FROM attachment WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
        const live = await tx.attachment.findMany({
          where: { id: { in: ids }, expiredAt: null },
          select: { id: true, retention: true, expiresAt: true, taskId: true },
        });
        const uploads = live.filter((row) => row.retention === FILE_UPLOAD_RETENTION);
        const held: StoredFileHold | null = uploads.some((row) => row.expiresAt === null)
          ? 'EVIDENCE'
          : live.some((row) => row.retention !== FILE_UPLOAD_RETENTION && row.taskId === null)
            ? 'CONVERSATION'
            : null;
        if (held) {
          throw new ConflictException({
            code: FILE_HELD,
            heldBy: held,
            message: held === 'EVIDENCE'
              ? 'Evidence cites this file, so it is kept. It can be deleted once that evidence is sent back or replaced.'
              : 'This file is part of a conversation, and goes when the session is deleted.',
          });
        }
        if (uploads.length > 0) {
          await tx.attachment.updateMany({
            where: { id: { in: uploads.map((row) => row.id) }, expiredAt: null },
            data: { expiredAt: new Date(), pinnedAt: null },
          });
        }
        const inputs = live.filter((row) => row.retention !== FILE_UPLOAD_RETENTION).map((row) => row.id);
        if (inputs.length > 0) await tx.attachment.deleteMany({ where: { id: { in: inputs }, taskId: { not: null } } });
      },
      loggedRetry(this.logger, 'files.deleteEverywhere'),
    );
    await flagDriveUsage(this.prisma, [ownerId]);
    return true;
  }

  /**
   * A folder bundle (§2.2): a manifest, kept like any file, that says which path of the folder each of these uploaded
   * files is. All or nothing: the manifest's row and the files' claim on it commit together, and a file already in a
   * bundle, or claimed by another bundle meanwhile, refuses the whole of it. Only a session's own `file_upload`s can be
   * bundled, and a row is a bundle only because this wrote `file_bundle_id = id`, which no request can: a client chooses
   * its upload's type and name, so neither could say so.
   */
  async createBundle(
    session: { id: string; ownerId: string },
    input: { name: string; label?: string; files: { path: string; id: string }[] },
  ): Promise<FileView> {
    const { ownerId, id: sessionId } = session;
    for (const { path } of input.files) assertBundlePath(path);
    if (new Set(input.files.map((file) => file.path)).size !== input.files.length) {
      throw new BadRequestException('a bundle holds one file at each path');
    }
    if (new Set(input.files.map((file) => file.id)).size !== input.files.length) {
      throw new BadRequestException('a bundle holds each file once');
    }
    const rows = await this.prisma.attachment.findMany({
      where: {
        id: { in: input.files.map((file) => file.id) },
        ownerId,
        sessionId,
        turnId: null,
        fileBundleId: null,
        retention: FILE_UPLOAD_RETENTION,
      },
      select: { id: true, sha256: true, sizeBytes: true, mimeType: true },
    });
    const uploaded = new Map(rows.map((row) => [row.id, row]));
    const label = input.label?.trim() || null;
    const manifest: FileBundleManifest = {
      kind: 'orbit-file-bundle',
      version: 1,
      name: input.name,
      label,
      fileCount: input.files.length,
      totalBytes: rows.reduce((sum, row) => sum + row.sizeBytes, 0),
      files: input.files
        .map(({ path, id }) => {
          const row = uploaded.get(id);
          // By path, which is the caller's own word: an id here would tell one account's id from one that names nothing.
          if (!row?.sha256) throw new NotFoundException(`not a file this session uploaded and has not bundled: ${JSON.stringify(path)}`);
          return { path, id: uuidToBase62(id), sha256: row.sha256, sizeBytes: row.sizeBytes, mimeType: row.mimeType };
        })
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
    };
    const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    const sha256 = await this.storeBytes(bytes);
    const id = randomUUID();
    const createdAt = new Date();
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        await tx.attachment.create({
          data: {
            id,
            ownerId,
            sessionId,
            mimeType: FILE_BUNDLE_MIME_TYPE,
            sizeBytes: bytes.length,
            fileName: `${input.name}.json`,
            sha256,
            label,
            retention: FILE_UPLOAD_RETENTION,
            createdAt,
            expiresAt: uploadExpiry(createdAt),
            fileBundleId: id,
          },
        });
        const claimed = await tx.$executeRaw`
          UPDATE attachment AS a
          SET file_bundle_id = ${id}::uuid, file_name = f.path
          FROM unnest(${input.files.map((file) => file.id)}::uuid[], ${input.files.map((file) => file.path)}::text[]) AS f(id, path)
          WHERE a.id = f.id AND a.session_id = ${sessionId}::uuid AND a.owner_id = ${ownerId}::uuid AND a.file_bundle_id IS NULL`;
        if (claimed !== input.files.length) throw new ConflictException('a file of this bundle is already in another bundle');
      },
      loggedRetry(this.logger, 'files.createBundle'),
    );
    await flagDriveUsage(this.prisma, [ownerId]);
    return fileView(await this.prisma.attachment.findUniqueOrThrow({ where: { id }, select: FILE_VIEW_SELECT }));
  }
}

/** The rows of a folder's files: every one is a row of the session that bundled them, and the manifest is not one of them. */
function membersOf(ownerId: string, folder: FileViewRow): Prisma.AttachmentWhereInput {
  return { ownerId, sessionId: folder.sessionId, fileBundleId: folder.id, id: { not: folder.id } };
}

/** A row as `evidenceFiles` answers it. A manifest's name is the folder's with `.json` after it (`createBundle`). */
function evidenceFile(
  row: FileViewRow,
  folder: FileViewRow | null,
  check?: Pick<EvidenceCheck, 'width' | 'height'>,
): EvidenceFileView {
  return {
    ...fileView(row),
    id: uuidToBase62(row.id),
    folder: folder?.fileName?.replace(/\.json$/, '') ?? null,
    width: check?.width ?? null,
    height: check?.height ?? null,
    gone: false,
    pinnedAt: null,
    pinnable: false,
  };
}

/** A cited row that no longer exists, from what the version itself recorded of it. */
function goneFile({ ref, sha256, width, height }: EvidenceCheck): EvidenceFileView {
  return {
    id: ref,
    kind: 'file',
    name: null,
    label: null,
    mimeType: null,
    sizeBytes: null,
    sha256: sha256 ?? null,
    sessionId: null,
    taskId: null,
    fileBundleId: null,
    testReport: null,
    createdAt: null,
    folder: null,
    width: width ?? null,
    height: height ?? null,
    expiresAt: null,
    expiredAt: null,
    pinnedAt: null,
    gone: true,
    pinnable: false,
  };
}

/**
 * An opened file as a download route answers it: typed and sized, inline only when its type may be shown
 * (UserFileResponseInterceptor) and otherwise saved under its own name. With the route's response, a
 * stream from the store is ended when the response closes, or at once if it has closed already, while the
 * row was read and the store opened: a client that leaves early, at any point, does not hold a file or a
 * connection to the bucket open.
 */
export function streamable(file: OpenedFile, response?: Pick<Response, 'once' | 'destroyed'>): StreamableFile {
  const { content } = file;
  const disposition = inlineType(file.mimeType) ? 'inline' : attachmentDisposition(file.fileName ?? 'attachment');
  const options = { type: file.mimeType, disposition, length: file.sizeBytes };
  if (Buffer.isBuffer(content)) return new StreamableFile(content, options);
  if (response?.destroyed) content.destroy();
  else response?.once('close', () => content.destroy());
  return new StreamableFile(content, options);
}
