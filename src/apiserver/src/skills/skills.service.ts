import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  SKILL_ATTACHMENT_TARGET_KINDS,
  type CreateSkillBody,
  type PublishSkillVersionBody,
  type ResolvedSkillDto,
  type RollbackSkillBody,
  type SkillAttachmentDto,
  type SkillAttachmentTargetKind,
  type SkillCompatWarningDto,
  type SkillDetailDto,
  type SkillSummaryDto,
  type SkillVersionDetailDto,
  type SkillVersionFileDto,
  type SkillVersionSummaryDto,
  type UpdateSkillAttachmentBody,
  type UpdateSkillBody,
  type UpsertSkillAttachmentBody,
} from '@orbit/shared';
import { Prisma } from '@prisma/client';
import type { Readable } from 'node:stream';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertValidSkillDescription,
  assertValidSkillName,
  assertValidSkillRelPath,
  assertValidSkillSlug,
  assertValidSkillSummary,
  computeSkillManifestSha256,
  prepareSkillFiles,
} from './skill-validation';

export interface ResolveEffectiveSkillsInput {
  ownerId: string;
  projectId?: string | null;
  workspaceId?: string | null;
  agentId?: string | null;
}

export interface OpenedSkillVersionFile {
  content: Readable;
  relPath: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
}

/** Deterministic precedence rank (smaller number = higher precedence). */
const TARGET_KIND_RANK: Readonly<Record<SkillAttachmentTargetKind, number>> = {
  WORKSPACE: 0,
  PROJECT: 1,
  AGENT: 2,
  ACCOUNT: 3,
};

const VERSION_FILE_SELECT = {
  relPath: true,
  sha256: true,
  sizeBytes: true,
  mimeType: true,
  executable: true,
} as const satisfies Prisma.SkillVersionFileSelect;

const VERSION_SUMMARY_SELECT = {
  id: true,
  skillId: true,
  versionNum: true,
  manifestSha256: true,
  totalBytes: true,
  fileCount: true,
  frontmatterJson: true,
  compatWarningsJson: true,
  summary: true,
  createdByUserId: true,
  createdAt: true,
} as const satisfies Prisma.SkillVersionSelect;

const VERSION_DETAIL_SELECT = {
  ...VERSION_SUMMARY_SELECT,
  files: {
    select: VERSION_FILE_SELECT,
    orderBy: { relPath: 'asc' },
  },
} as const satisfies Prisma.SkillVersionSelect;

const ATTACHMENT_SELECT = {
  id: true,
  skillId: true,
  targetKind: true,
  targetId: true,
  enabled: true,
  pinnedVersionId: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.SkillAttachmentSelect;

type VersionSummaryRow = Prisma.SkillVersionGetPayload<{ select: typeof VERSION_SUMMARY_SELECT }>;
type VersionDetailRow = Prisma.SkillVersionGetPayload<{ select: typeof VERSION_DETAIL_SELECT }>;
type AttachmentRow = Prisma.SkillAttachmentGetPayload<{ select: typeof ATTACHMENT_SELECT }>;

function isUniqueConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function toVersionSummary(row: VersionSummaryRow): SkillVersionSummaryDto {
  return {
    id: row.id,
    skillId: row.skillId,
    versionNum: row.versionNum,
    manifestSha256: row.manifestSha256,
    totalBytes: row.totalBytes,
    fileCount: row.fileCount,
    frontmatter: (row.frontmatterJson ?? {}) as Record<string, unknown>,
    compatWarnings: (row.compatWarningsJson ?? []) as unknown as SkillCompatWarningDto[],
    summary: row.summary,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
  };
}

function toVersionDetail(row: VersionDetailRow): SkillVersionDetailDto {
  return {
    ...toVersionSummary(row),
    files: row.files.map((f): SkillVersionFileDto => ({
      relPath: f.relPath,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
      mimeType: f.mimeType,
      executable: f.executable,
    })),
  };
}

function toAttachmentDto(row: AttachmentRow): SkillAttachmentDto {
  return {
    id: row.id,
    skillId: row.skillId,
    targetKind: row.targetKind as SkillAttachmentTargetKind,
    targetId: row.targetId,
    enabled: row.enabled,
    pinnedVersionId: row.pinnedVersionId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function assertValidTargetKind(kind: string): SkillAttachmentTargetKind {
  if (!(SKILL_ATTACHMENT_TARGET_KINDS as readonly string[]).includes(kind)) {
    throw new BadRequestException(
      `Invalid targetKind "${kind}". Expected one of: ${SKILL_ATTACHMENT_TARGET_KINDS.join(', ')}`,
    );
  }
  return kind as SkillAttachmentTargetKind;
}

@Injectable()
export class SkillsService {
  private readonly logger = new Logger(SkillsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
  ) {}

  async listSkills(
    ownerId: string,
    options: { includeArchived?: boolean; q?: string } = {},
  ): Promise<SkillSummaryDto[]> {
    const q = options.q?.trim();
    const rows = await this.prisma.skill.findMany({
      where: {
        ownerId,
        ...(options.includeArchived ? {} : { archivedAt: null }),
        ...(q
          ? {
              OR: [
                { slug: { contains: q, mode: 'insensitive' } },
                { name: { contains: q, mode: 'insensitive' } },
                { description: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ updatedAt: 'desc' }, { slug: 'asc' }],
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        currentVersionId: true,
        createdAt: true,
        updatedAt: true,
        archivedAt: true,
        currentVersion: { select: VERSION_SUMMARY_SELECT },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      currentVersionId: row.currentVersionId,
      currentVersion: row.currentVersion ? toVersionSummary(row.currentVersion) : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    }));
  }

  async getSkill(ownerId: string, skillId: string): Promise<SkillDetailDto> {
    const row = await this.prisma.skill.findFirst({
      where: { id: skillId, ownerId },
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        currentVersionId: true,
        createdAt: true,
        updatedAt: true,
        archivedAt: true,
        currentVersion: { select: VERSION_DETAIL_SELECT },
        attachments: {
          select: ATTACHMENT_SELECT,
          orderBy: [{ targetKind: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    if (!row) throw new NotFoundException('Skill not found');
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      currentVersionId: row.currentVersionId,
      currentVersion: row.currentVersion ? toVersionDetail(row.currentVersion) : null,
      attachments: row.attachments.map(toAttachmentDto),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    };
  }

  async createSkill(ownerId: string, actorUserId: string, body: CreateSkillBody): Promise<SkillDetailDto> {
    const slug = assertValidSkillSlug(body.slug);
    const snapshot = body.files !== undefined ? prepareSkillFiles(body.files) : null;
    const summary = assertValidSkillSummary(body.summary);

    const name = body.name !== undefined
      ? assertValidSkillName(body.name)
      : (snapshot?.derivedName ?? slug);
    const description = body.description !== undefined
      ? assertValidSkillDescription(body.description)
      : (snapshot?.derivedDescription ?? null);

    // Check active slug availability before writing blobs to storage.
    const existing = await this.prisma.skill.findFirst({
      where: { ownerId, slug, archivedAt: null },
      select: { id: true },
    });
    if (existing) throw new ConflictException(`An active skill with slug "${slug}" already exists`);

    const storedFiles = snapshot ? await this.storePreparedFiles(snapshot.files) : null;
    const manifestSha256 = storedFiles ? computeSkillManifestSha256(storedFiles) : null;

    let skillId: string;
    try {
      skillId = await withTransactionRetry(
        this.prisma,
        async (tx) => {
          const created = await tx.skill.create({
            data: {
              ownerId,
              slug,
              name,
              description,
            },
            select: { id: true },
          });

          if (snapshot && storedFiles && manifestSha256) {
            const version = await tx.skillVersion.create({
              data: {
                skillId: created.id,
                ownerId,
                versionNum: 1,
                manifestSha256,
                totalBytes: snapshot.totalBytes,
                fileCount: snapshot.fileCount,
                frontmatterJson: snapshot.frontmatter as Prisma.InputJsonValue,
                compatWarningsJson: snapshot.compatWarnings as unknown as Prisma.InputJsonValue,
                summary: summary ?? 'Initial version',
                createdByUserId: actorUserId,
              },
              select: { id: true },
            });

            await tx.skillVersionFile.createMany({
              data: storedFiles.map((file) => ({
                versionId: version.id,
                relPath: file.relPath,
                ownerId,
                sha256: file.sha256,
                sizeBytes: file.sizeBytes,
                mimeType: file.mimeType,
                executable: file.executable,
              })),
            });

            await tx.skill.update({
              where: { id: created.id },
              data: { currentVersionId: version.id },
            });
          }

          return created.id;
        },
        loggedRetry(this.logger, 'skills.createSkill'),
      );
    } catch (error) {
      if (isUniqueConflict(error)) {
        throw new ConflictException(`An active skill with slug "${slug}" already exists`);
      }
      throw error;
    }

    return this.getSkill(ownerId, skillId);
  }

  async updateSkill(ownerId: string, skillId: string, body: UpdateSkillBody): Promise<SkillDetailDto> {
    const existing = await this.prisma.skill.findFirst({
      where: { id: skillId, ownerId },
      select: { id: true, slug: true, archivedAt: true },
    });
    if (!existing) throw new NotFoundException('Skill not found');

    const data: Prisma.SkillUpdateInput = {};
    if (body.slug !== undefined) data.slug = assertValidSkillSlug(body.slug);
    if (body.name !== undefined) data.name = assertValidSkillName(body.name);
    if (body.description !== undefined) data.description = assertValidSkillDescription(body.description);
    if (body.archived !== undefined) {
      data.archivedAt = body.archived ? (existing.archivedAt ?? new Date()) : null;
    }

    if (Object.keys(data).length > 0) {
      try {
        const updated = await this.prisma.skill.updateMany({
          where: { id: skillId, ownerId },
          data: {
            ...(data.slug !== undefined ? { slug: data.slug as string } : {}),
            ...(data.name !== undefined ? { name: data.name as string } : {}),
            ...(body.description !== undefined ? { description: data.description as string | null } : {}),
            ...(body.archived !== undefined ? { archivedAt: data.archivedAt as Date | null } : {}),
          },
        });
        if (updated.count === 0) throw new NotFoundException('Skill not found');
      } catch (error) {
        if (isUniqueConflict(error)) {
          throw new ConflictException('An active skill with this slug already exists');
        }
        throw error;
      }
    }

    return this.getSkill(ownerId, skillId);
  }

  async deleteSkill(
    ownerId: string,
    skillId: string,
    options: { permanent?: boolean } = {},
  ): Promise<{ id: string; deleted: boolean; archived: boolean }> {
    if (options.permanent) {
      const removed = await this.prisma.skill.deleteMany({ where: { id: skillId, ownerId } });
      if (removed.count === 0) throw new NotFoundException('Skill not found');
      return { id: skillId, deleted: true, archived: false };
    }

    const archived = await this.prisma.skill.updateMany({
      where: { id: skillId, ownerId, archivedAt: null },
      data: { archivedAt: new Date() },
    });
    if (archived.count === 0) {
      const exists = await this.prisma.skill.findFirst({
        where: { id: skillId, ownerId },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Skill not found');
    }
    return { id: skillId, deleted: false, archived: true };
  }

  async listVersions(ownerId: string, skillId: string): Promise<SkillVersionSummaryDto[]> {
    const skill = await this.prisma.skill.findFirst({
      where: { id: skillId, ownerId },
      select: { id: true },
    });
    if (!skill) throw new NotFoundException('Skill not found');

    const rows = await this.prisma.skillVersion.findMany({
      where: { skillId, ownerId },
      orderBy: { versionNum: 'desc' },
      select: VERSION_SUMMARY_SELECT,
    });
    return rows.map(toVersionSummary);
  }

  async getVersion(ownerId: string, skillId: string, versionId: string): Promise<SkillVersionDetailDto> {
    const row = await this.prisma.skillVersion.findFirst({
      where: { id: versionId, skillId, ownerId },
      select: VERSION_DETAIL_SELECT,
    });
    if (!row) throw new NotFoundException('Skill version not found');
    return toVersionDetail(row);
  }

  async openVersionFile(
    ownerId: string,
    skillId: string,
    versionId: string,
    rawRelPath: string,
  ): Promise<OpenedSkillVersionFile> {
    const relPath = assertValidSkillRelPath(rawRelPath);
    const row = await this.prisma.skillVersionFile.findFirst({
      where: {
        versionId,
        relPath,
        ownerId,
        version: { skillId, ownerId },
      },
      select: {
        relPath: true,
        sha256: true,
        sizeBytes: true,
        mimeType: true,
        blob: { select: { storage: true, bytesDeletedAt: true } },
      },
    });
    if (!row) throw new NotFoundException('Skill version file not found');
    if (row.blob.bytesDeletedAt) {
      throw new NotFoundException('Skill file blob bytes are missing');
    }
    const store = this.files.storeOf(row.blob.storage);
    const content = await store?.open(row.sha256);
    if (!content) {
      throw new NotFoundException('Skill file blob bytes are missing from storage');
    }
    return {
      content,
      relPath: row.relPath,
      sha256: row.sha256,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
    };
  }

  async publishVersion(
    ownerId: string,
    actorUserId: string,
    skillId: string,
    body: PublishSkillVersionBody,
  ): Promise<SkillVersionDetailDto> {
    const snapshot = prepareSkillFiles(body.files);
    const summary = assertValidSkillSummary(body.summary);

    // Verify ownership and active state before storing blobs.
    const precheck = await this.prisma.skill.findFirst({
      where: { id: skillId, ownerId },
      select: { id: true, archivedAt: true },
    });
    if (!precheck) throw new NotFoundException('Skill not found');
    if (precheck.archivedAt) throw new BadRequestException('Cannot publish a new version for an archived skill');

    const storedFiles = await this.storePreparedFiles(snapshot.files);
    const manifestSha256 = computeSkillManifestSha256(storedFiles);

    const versionId = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const [locked] = await tx.$queryRaw<Array<{ id: string; archived_at: Date | null }>>`
          SELECT id, archived_at
            FROM skill
           WHERE id = ${skillId}::uuid
             AND owner_id = ${ownerId}::uuid
           FOR UPDATE`;
        if (!locked) throw new NotFoundException('Skill not found');
        if (locked.archived_at) throw new BadRequestException('Cannot publish a new version for an archived skill');

        const [latest] = await tx.$queryRaw<Array<{ max_num: number }>>`
          SELECT COALESCE(MAX(version_num), 0)::int AS max_num
            FROM skill_version
           WHERE skill_id = ${skillId}::uuid
             AND owner_id = ${ownerId}::uuid`;
        const versionNum = (latest?.max_num ?? 0) + 1;

        const created = await tx.skillVersion.create({
          data: {
            skillId,
            ownerId,
            versionNum,
            manifestSha256,
            totalBytes: snapshot.totalBytes,
            fileCount: snapshot.fileCount,
            frontmatterJson: snapshot.frontmatter as Prisma.InputJsonValue,
            compatWarningsJson: snapshot.compatWarnings as unknown as Prisma.InputJsonValue,
            summary,
            createdByUserId: actorUserId,
          },
          select: { id: true },
        });

        await tx.skillVersionFile.createMany({
          data: storedFiles.map((file) => ({
            versionId: created.id,
            relPath: file.relPath,
            ownerId,
            sha256: file.sha256,
            sizeBytes: file.sizeBytes,
            mimeType: file.mimeType,
            executable: file.executable,
          })),
        });

        await tx.skill.update({
          where: { id: skillId },
          data: { currentVersionId: created.id },
        });

        return created.id;
      },
      loggedRetry(this.logger, 'skills.publishVersion'),
    );

    return this.getVersion(ownerId, skillId, versionId);
  }

  /**
   * Roll back a skill to an earlier immutable version by creating a new immutable version copying
   * the target version's exact file references, manifest hash, and frontmatter metadata.
   */
  async rollbackSkill(
    ownerId: string,
    actorUserId: string,
    skillId: string,
    body: RollbackSkillBody,
  ): Promise<SkillVersionDetailDto> {
    if (!body.versionId && body.versionNum === undefined) {
      throw new BadRequestException('Either versionId or versionNum must be provided to roll back a skill');
    }
    if (body.versionNum !== undefined && (!Number.isInteger(body.versionNum) || body.versionNum < 1)) {
      throw new BadRequestException('versionNum must be a positive integer');
    }
    const customSummary = assertValidSkillSummary(body.summary);

    const newVersionId = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const [locked] = await tx.$queryRaw<Array<{ id: string; archived_at: Date | null }>>`
          SELECT id, archived_at
            FROM skill
           WHERE id = ${skillId}::uuid
             AND owner_id = ${ownerId}::uuid
           FOR UPDATE`;
        if (!locked) throw new NotFoundException('Skill not found');
        if (locked.archived_at) throw new BadRequestException('Cannot roll back an archived skill');

        const target = await tx.skillVersion.findFirst({
          where: {
            skillId,
            ownerId,
            ...(body.versionId ? { id: body.versionId } : {}),
            ...(body.versionNum !== undefined ? { versionNum: body.versionNum } : {}),
          },
          select: {
            id: true,
            versionNum: true,
            manifestSha256: true,
            totalBytes: true,
            fileCount: true,
            frontmatterJson: true,
            compatWarningsJson: true,
            files: {
              select: VERSION_FILE_SELECT,
              orderBy: { relPath: 'asc' },
            },
          },
        });
        if (!target) throw new NotFoundException('Target skill version not found');

        const [latest] = await tx.$queryRaw<Array<{ max_num: number }>>`
          SELECT COALESCE(MAX(version_num), 0)::int AS max_num
            FROM skill_version
           WHERE skill_id = ${skillId}::uuid
             AND owner_id = ${ownerId}::uuid`;
        const versionNum = (latest?.max_num ?? 0) + 1;

        const created = await tx.skillVersion.create({
          data: {
            skillId,
            ownerId,
            versionNum,
            manifestSha256: target.manifestSha256,
            totalBytes: target.totalBytes,
            fileCount: target.fileCount,
            frontmatterJson: target.frontmatterJson as Prisma.InputJsonValue,
            compatWarningsJson: target.compatWarningsJson as Prisma.InputJsonValue,
            summary: customSummary ?? `Rolled back to v${target.versionNum}`,
            createdByUserId: actorUserId,
          },
          select: { id: true },
        });

        await tx.skillVersionFile.createMany({
          data: target.files.map((file) => ({
            versionId: created.id,
            relPath: file.relPath,
            ownerId,
            sha256: file.sha256,
            sizeBytes: file.sizeBytes,
            mimeType: file.mimeType,
            executable: file.executable,
          })),
        });

        await tx.skill.update({
          where: { id: skillId },
          data: { currentVersionId: created.id },
        });

        return created.id;
      },
      loggedRetry(this.logger, 'skills.rollbackSkill'),
    );

    return this.getVersion(ownerId, skillId, newVersionId);
  }

  async listAttachments(
    ownerId: string,
    filters: { skillId?: string; targetKind?: string; targetId?: string } = {},
  ): Promise<SkillAttachmentDto[]> {
    const targetKind = filters.targetKind ? assertValidTargetKind(filters.targetKind) : undefined;
    if (filters.skillId) {
      const skill = await this.prisma.skill.findFirst({
        where: { id: filters.skillId, ownerId },
        select: { id: true },
      });
      if (!skill) throw new NotFoundException('Skill not found');
    }

    const rows = await this.prisma.skillAttachment.findMany({
      where: {
        ownerId,
        ...(filters.skillId ? { skillId: filters.skillId } : {}),
        ...(targetKind ? { targetKind } : {}),
        ...(filters.targetId ? { targetId: filters.targetId } : {}),
      },
      orderBy: [{ targetKind: 'asc' }, { createdAt: 'asc' }],
      select: ATTACHMENT_SELECT,
    });
    return rows.map(toAttachmentDto);
  }

  async upsertAttachment(
    ownerId: string,
    skillId: string,
    body: UpsertSkillAttachmentBody,
  ): Promise<SkillAttachmentDto> {
    const targetKind = assertValidTargetKind(body.targetKind);
    const targetId = await this.resolveAndVerifyTarget(ownerId, targetKind, body.targetId);

    const skill = await this.prisma.skill.findFirst({
      where: { id: skillId, ownerId },
      select: { id: true, archivedAt: true },
    });
    if (!skill) throw new NotFoundException('Skill not found');
    if (skill.archivedAt) throw new BadRequestException('Cannot attach an archived skill');

    const pinnedVersionId = body.pinnedVersionId ?? null;
    if (pinnedVersionId) {
      const version = await this.prisma.skillVersion.findFirst({
        where: { id: pinnedVersionId, skillId, ownerId },
        select: { id: true },
      });
      if (!version) throw new NotFoundException('Pinned skill version not found');
    }

    const enabled = body.enabled ?? true;
    const row = await this.prisma.skillAttachment.upsert({
      where: {
        ownerId_skillId_targetKind_targetId: {
          ownerId,
          skillId,
          targetKind,
          targetId,
        },
      },
      create: {
        ownerId,
        skillId,
        targetKind,
        targetId,
        enabled,
        pinnedVersionId,
      },
      update: {
        enabled,
        ...(body.pinnedVersionId !== undefined ? { pinnedVersionId } : {}),
      },
      select: ATTACHMENT_SELECT,
    });

    return toAttachmentDto(row);
  }

  async updateAttachment(
    ownerId: string,
    attachmentId: string,
    body: UpdateSkillAttachmentBody,
  ): Promise<SkillAttachmentDto> {
    const updated = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const existing = await tx.skillAttachment.findFirst({
          where: { id: attachmentId, ownerId },
          select: { id: true, skillId: true },
        });
        if (!existing) throw new NotFoundException('Skill attachment not found');

        if (body.pinnedVersionId !== undefined && body.pinnedVersionId !== null) {
          const version = await tx.skillVersion.findFirst({
            where: { id: body.pinnedVersionId, skillId: existing.skillId, ownerId },
            select: { id: true },
          });
          if (!version) throw new NotFoundException('Pinned skill version not found');
        }

        return tx.skillAttachment.update({
          where: { id: existing.id },
          data: {
            ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
            ...(body.pinnedVersionId !== undefined ? { pinnedVersionId: body.pinnedVersionId } : {}),
          },
          select: ATTACHMENT_SELECT,
        });
      },
      loggedRetry(this.logger, 'skills.updateAttachment'),
    );

    return toAttachmentDto(updated);
  }

  async deleteAttachment(ownerId: string, attachmentId: string): Promise<{ id: string; deleted: true }> {
    const removed = await this.prisma.skillAttachment.deleteMany({
      where: { id: attachmentId, ownerId },
    });
    if (removed.count === 0) throw new NotFoundException('Skill attachment not found');
    return { id: attachmentId, deleted: true };
  }

  /**
   * Resolve effective skills for a session/target context in deterministic precedence order:
   *   WORKSPACE > PROJECT > AGENT > ACCOUNT
   * Respects explicit disable overrides (`enabled = false` at a higher scope suppresses lower-scope
   * enablement of the same skill), supports `pinnedVersionId` overrides, skips archived or
   * versionless skills, and deduplicates by skill and slug.
   */
  async resolveEffectiveSkills(input: ResolveEffectiveSkillsInput): Promise<ResolvedSkillDto[]> {
    const { ownerId, projectId, workspaceId, agentId } = input;
    const scopeClauses: Prisma.SkillAttachmentWhereInput[] = [
      { targetKind: 'ACCOUNT', targetId: ownerId },
    ];
    if (agentId) scopeClauses.push({ targetKind: 'AGENT', targetId: agentId });
    if (workspaceId) scopeClauses.push({ targetKind: 'WORKSPACE', targetId: workspaceId });
    if (projectId) scopeClauses.push({ targetKind: 'PROJECT', targetId: projectId });

    const attachments = await this.prisma.skillAttachment.findMany({
      where: {
        ownerId,
        OR: scopeClauses,
      },
      select: {
        id: true,
        skillId: true,
        targetKind: true,
        targetId: true,
        enabled: true,
        pinnedVersionId: true,
        skill: {
          select: {
            id: true,
            slug: true,
            name: true,
            description: true,
            archivedAt: true,
            currentVersion: { select: VERSION_DETAIL_SELECT },
          },
        },
        pinnedVersion: { select: VERSION_DETAIL_SELECT },
      },
    });

    // Pick the single highest-precedence attachment per skillId.
    type AttachmentCandidate = (typeof attachments)[number] & { rank: number };
    const winnerBySkill = new Map<string, AttachmentCandidate>();
    for (const attachment of attachments) {
      const kind = attachment.targetKind as SkillAttachmentTargetKind;
      const rank = TARGET_KIND_RANK[kind];
      const existing = winnerBySkill.get(attachment.skillId);
      if (!existing || rank < existing.rank) {
        winnerBySkill.set(attachment.skillId, { ...attachment, rank });
      }
    }

    const candidates: Array<{ rank: number; resolved: ResolvedSkillDto }> = [];
    for (const winner of winnerBySkill.values()) {
      if (!winner.enabled) continue;
      if (winner.skill.archivedAt !== null) continue;
      const version = winner.pinnedVersion ?? winner.skill.currentVersion;
      if (!version) continue;

      candidates.push({
        rank: winner.rank,
        resolved: {
          skillId: winner.skill.id,
          slug: winner.skill.slug,
          name: winner.skill.name,
          description: winner.skill.description,
          versionId: version.id,
          versionNum: version.versionNum,
          manifestSha256: version.manifestSha256,
          totalBytes: version.totalBytes,
          fileCount: version.fileCount,
          frontmatter: (version.frontmatterJson ?? {}) as Record<string, unknown>,
          compatWarnings: (version.compatWarningsJson ?? []) as unknown as SkillCompatWarningDto[],
          source: winner.targetKind as SkillAttachmentTargetKind,
          targetId: winner.targetId,
          skillAttachmentId: winner.id,
          pinnedVersionId: winner.pinnedVersionId,
          files: version.files.map((f): SkillVersionFileDto => ({
            relPath: f.relPath,
            sha256: f.sha256,
            sizeBytes: f.sizeBytes,
            mimeType: f.mimeType,
            executable: f.executable,
          })),
        },
      });
    }

    candidates.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.resolved.slug !== b.resolved.slug) {
        return a.resolved.slug < b.resolved.slug ? -1 : 1;
      }
      return a.resolved.skillId < b.resolved.skillId ? -1 : a.resolved.skillId > b.resolved.skillId ? 1 : 0;
    });

    const seenSlugs = new Set<string>();
    const result: ResolvedSkillDto[] = [];
    for (const { resolved } of candidates) {
      if (seenSlugs.has(resolved.slug)) continue;
      seenSlugs.add(resolved.slug);
      result.push(resolved);
    }
    return result;
  }

  private async storePreparedFiles(
    prepared: ReadonlyArray<{ relPath: string; bytes: Buffer; sizeBytes: number; mimeType: string; executable: boolean }>,
  ): Promise<Array<{ relPath: string; sha256: string; sizeBytes: number; mimeType: string; executable: boolean }>> {
    const out: Array<{ relPath: string; sha256: string; sizeBytes: number; mimeType: string; executable: boolean }> = [];
    for (const file of prepared) {
      const sha256 = await this.files.storeBytes(file.bytes);
      out.push({
        relPath: file.relPath,
        sha256,
        sizeBytes: file.sizeBytes,
        mimeType: file.mimeType,
        executable: file.executable,
      });
    }
    return out;
  }

  private async resolveAndVerifyTarget(
    ownerId: string,
    targetKind: SkillAttachmentTargetKind,
    targetId: string | undefined,
  ): Promise<string> {
    if (targetKind === 'ACCOUNT') {
      const resolved = targetId ?? ownerId;
      if (resolved !== ownerId) {
        throw new NotFoundException('Account target not found');
      }
      return resolved;
    }

    if (!targetId) {
      throw new BadRequestException(`targetId is required for ${targetKind} attachments`);
    }

    if (targetKind === 'WORKSPACE') {
      const workspace = await this.prisma.workspace.findFirst({
        where: { id: targetId, ownerId, deletedAt: null },
        select: { id: true },
      });
      if (!workspace) throw new NotFoundException('Workspace not found');
      return workspace.id;
    }

    if (targetKind === 'PROJECT') {
      const project = await this.prisma.project.findFirst({
        where: { id: targetId, ownerId },
        select: { id: true },
      });
      if (!project) throw new NotFoundException('Project not found');
      return project.id;
    }

    // AGENT target: accepts either an explicit Agent row or a Workspace row (aliased as Agent in Orbit APIs).
    const [agent, workspace] = await Promise.all([
      this.prisma.agent.findFirst({
        where: { id: targetId, ownerId, deletedAt: null },
        select: { id: true },
      }),
      this.prisma.workspace.findFirst({
        where: { id: targetId, ownerId, deletedAt: null },
        select: { id: true },
      }),
    ]);
    if (!agent && !workspace) throw new NotFoundException('Agent not found');
    return targetId;
  }
}
