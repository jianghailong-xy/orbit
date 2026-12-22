import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { WorkReader } from '../auth/work-visibility';
import { flagDriveUsage } from '../drive/drive-usage-sql';
import type { FileUpload } from '../files/file-upload-storage';
import { FilesService, type FileView, type FolderView, type OpenedFile, type StorageUsage, type StoredFilesPage, type StoredFilesScope } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { assertEngineSession } from '../sessions/engine-session';
import { assertValidUpload } from './attachments.media';

@Injectable()
export class AttachmentsService {
  private readonly files: FilesService;

  constructor(
    private readonly prisma: PrismaService,
    /** Nest's one instance (FilesModule); a service built by hand keeps bytes through its own, over the
     *  same prisma and the same environment. */
    @Optional() files?: FilesService,
  ) {
    this.files = files ?? new FilesService(prisma);
  }

  /**
   * Persist an uploaded file for `ownerId`, optionally scoped to a session OR a task. Validates
   * size, and — when a scope is given — that the row it names belongs to the caller, so an upload
   * can't be parked on another tenant's session or task. Returns the new id. The bytes, already on
   * disk (FILE_UPLOAD_STORAGE), are kept in the file store only once every check has passed; the
   * route removes the temporary file of an upload refused here (FileUploadCleanupInterceptor).
   *
   * The two scopes mean different things and cannot be combined. A session scope is a blob in a
   * CONVERSATION: it cascade-deletes with the session and is handed to the runner as part of a
   * turn. A task scope is an INPUT TO THE WORK — a design mock, a spec — which outlives every
   * session that runs the task, so it is never handed to a runner directly; each dispatch copies
   * it (`copyTaskAttachments`). Migration 0241's CHECK is the same rule where no writer can route
   * around it; this is the friendly refusal in front of it.
   */
  async create(
    ownerId: string,
    sessionId: string | undefined,
    file: FileUpload | undefined,
    taskId?: string,
  ): Promise<{ id: string }> {
    assertValidUpload(file);
    if (sessionId && taskId) {
      throw new BadRequestException('an attachment is scoped to a session or a task, not both');
    }
    if (sessionId) {
      const session = await this.prisma.session.findFirst({
        where: { id: sessionId, ownerId },
        select: { id: true, sessionKind: true },
      });
      if (!session) throw new NotFoundException('session not found');
      // An upload scoped to a session is an input to an engine turn; a LANDING takes none
      // (§2.9 LS6).
      assertEngineSession(session);
    }
    if (taskId) {
      const task = await this.prisma.task.findFirst({
        where: { id: taskId, ownerId },
        select: { id: true },
      });
      if (!task) throw new NotFoundException('task not found');
    }
    return this.files.createAttachment(file as FileUpload, {
      ownerId,
      sessionId: sessionId ?? null,
      taskId: taskId ?? null,
    });
  }

  /**
   * Keep a session guest's image (session-guests.service.ts uploadImage, which has read the guest's live invitation
   * and checked the image): a row of the owner's session, as the owner's own upload to it would be, that names the
   * guest who uploaded it. The owner's quota counts it, as it counts every file of their sessions.
   */
  createForGuest(ownerId: string, sessionId: string, guestId: string, file: FileUpload): Promise<{ id: string }> {
    return this.files.createAttachment(file, { ownerId, sessionId, uploadedByGuestId: guestId });
  }

  /**
   * Remove one of the caller's TASK inputs.
   *
   * Task-scoped only, and that is the rule rather than an oversight: a session- or turn-scoped row
   * is a picture in a message somebody already sent, and a transcript is a record — deleting from
   * it would rewrite history and blank an image the runner has already been handed. A task input
   * is the opposite: it is a file the work has not been done with yet, and removing one attached
   * by mistake is ordinary editing. Scoping the filter to `taskId: { not: null }` means a request
   * naming a transcript's image 404s exactly as a foreign id does — no existence leak either way.
   *
   * Runs already dispatched keep their own copies (`copyTaskAttachments`), so this changes what
   * FUTURE runs are given and never reaches into one that has started.
   */
  async removeTaskInput(ownerId: string, id: string): Promise<void> {
    const deleted = await this.prisma.attachment.deleteMany({
      where: { id, ownerId, taskId: { not: null } },
    });
    if (deleted.count === 0) throw new NotFoundException('attachment not found');
    await flagDriveUsage(this.prisma, [ownerId]);
  }

  /**
   * Fetch an attachment's bytes for `ownerId`. Filtering by ownerId in the query means a
   * non-owner gets a 404 (no existence leak) — that is the tenant-isolation guarantee.
   */
  async getForOwner(ownerId: string, id: string): Promise<OpenedFile> {
    const file = await this.files.open({ id, ownerId });
    if (!file) throw new NotFoundException('attachment not found');
    return file;
  }

  /** The folder a link to `id` opens, or null when it is one file; another account's is the same 404 as none. */
  async folderForOwner(ownerId: string, id: string): Promise<{ folder: FolderView | null }> {
    const folder = await this.files.folderOf(ownerId, id);
    if (folder === undefined) throw new NotFoundException('attachment not found');
    return { folder };
  }

  /** What this account keeps (§2.10), for its Settings. */
  usage(reader: WorkReader): Promise<StorageUsage> {
    return this.files.usage(reader);
  }

  /** The files one of Settings' storage rows counts; a project or task that is not this account's is the same 404 as none. */
  async storedFiles(reader: WorkReader, scope: StoredFilesScope, order: 'size' | 'newest', cursor: string | null): Promise<StoredFilesPage> {
    const page = await this.files.storedFiles(reader, scope, order, cursor);
    if (!page) throw new NotFoundException(`${scope.kind} not found`);
    return page;
  }

  /** Delete a file everywhere this account keeps it, from Settings → Storage. */
  async deleteEverywhere(reader: WorkReader, id: string): Promise<void> {
    if (!(await this.files.deleteEverywhere(reader, id))) throw new NotFoundException('attachment not found');
  }

  /** Pin one of this account's files or take its pin away; another account's is the same 404 as one that is not there. */
  async setPinned(ownerId: string, id: string, pinned: boolean): Promise<FileView> {
    const file = await this.files.setPinned({ id, ownerId }, pinned);
    if (!file) throw new NotFoundException('attachment not found');
    return file;
  }

  /**
   * The bytes of the attachment `where` finds, or null — for a public link, whose scope
   * (ShareLinksService resolving the token, the capability, with no ownerId check) is the `where`:
   * the session a link opens, or what a task or project link's layers include.
   */
  open(where: Prisma.AttachmentWhereInput): Promise<OpenedFile | null> {
    return this.files.open(where);
  }
}
