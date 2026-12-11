import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { EffectiveSkillsResponse } from '@orbit/shared';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import {
  CreateSkillDto,
  PublishSkillVersionDto,
  RollbackSkillDto,
  UpdateSkillAttachmentDto,
  UpdateSkillDto,
  UpsertSkillAttachmentDto,
} from './dto';
import { SkillsService } from './skills.service';

const SKILL_READ = { workspaceConfinable: false } as const;
const SKILL_WRITE = { workspaceConfinable: false } as const;

@UseGuards(JwtAuthGuard)
@Controller('skills')
export class SkillsController {
  constructor(private readonly skills: SkillsService) {}

  @Get()
  @PatScope('workspaces:read', SKILL_READ)
  list(
    @CurrentUser() user: AuthUser,
    @Query('includeArchived') includeArchived?: string,
    @Query('q') q?: string,
  ) {
    return this.skills.listSkills(user.userId, {
      includeArchived: includeArchived === 'true' || includeArchived === '1',
      q,
    });
  }

  @Post()
  @PatScope('workspaces:write', SKILL_WRITE)
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSkillDto) {
    return this.skills.createSkill(user.userId, user.userId, dto);
  }

  @Get('effective')
  @PatScope('workspaces:read', SKILL_READ)
  async effective(
    @CurrentUser() user: AuthUser,
    @Query('projectId', PublicIdPipe) projectId?: string,
    @Query('workspaceId', PublicIdPipe) workspaceId?: string,
    @Query('agentId', PublicIdPipe) agentId?: string,
  ): Promise<EffectiveSkillsResponse> {
    const skills = await this.skills.resolveEffectiveSkills({
      ownerId: user.userId,
      projectId,
      workspaceId,
      agentId,
    });
    return { skills };
  }

  @Get('attachments')
  @PatScope('workspaces:read', SKILL_READ)
  listAttachments(
    @CurrentUser() user: AuthUser,
    @Query('skillId', PublicIdPipe) skillId?: string,
    @Query('targetKind') targetKind?: string,
    @Query('targetId', PublicIdPipe) targetId?: string,
  ) {
    return this.skills.listAttachments(user.userId, { skillId, targetKind, targetId });
  }

  @Patch('attachments/:attachmentId')
  @PatScope('workspaces:write', SKILL_WRITE)
  updateAttachment(
    @CurrentUser() user: AuthUser,
    @Param('attachmentId', PublicIdPipe) attachmentId: string,
    @Body() dto: UpdateSkillAttachmentDto,
  ) {
    return this.skills.updateAttachment(user.userId, attachmentId, dto);
  }

  @Delete('attachments/:attachmentId')
  @PatScope('workspaces:write', SKILL_WRITE)
  deleteAttachment(
    @CurrentUser() user: AuthUser,
    @Param('attachmentId', PublicIdPipe) attachmentId: string,
  ) {
    return this.skills.deleteAttachment(user.userId, attachmentId);
  }

  @Get(':id')
  @PatScope('workspaces:read', SKILL_READ)
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.skills.getSkill(user.userId, id);
  }

  @Patch(':id')
  @PatScope('workspaces:write', SKILL_WRITE)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: UpdateSkillDto,
  ) {
    return this.skills.updateSkill(user.userId, id, dto);
  }

  @Delete(':id')
  @PatScope('workspaces:write', SKILL_WRITE)
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('permanent') permanent?: string,
  ) {
    return this.skills.deleteSkill(user.userId, id, {
      permanent: permanent === 'true' || permanent === '1',
    });
  }

  @Get(':id/versions')
  @PatScope('workspaces:read', SKILL_READ)
  listVersions(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.skills.listVersions(user.userId, id);
  }

  @Post(':id/versions')
  @PatScope('workspaces:write', SKILL_WRITE)
  publishVersion(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: PublishSkillVersionDto,
  ) {
    return this.skills.publishVersion(user.userId, user.userId, id, dto);
  }

  @Get(':id/versions/:versionId')
  @PatScope('workspaces:read', SKILL_READ)
  getVersion(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('versionId', PublicIdPipe) versionId: string,
  ) {
    return this.skills.getVersion(user.userId, id, versionId);
  }

  @Get(':id/versions/:versionId/file')
  @PatScope('workspaces:read', SKILL_READ)
  async readVersionFile(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('versionId', PublicIdPipe) versionId: string,
    @Query('path') relPath: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!relPath) throw new BadRequestException('Query parameter "path" is required');
    const file = await this.skills.openVersionFile(user.userId, id, versionId, relPath);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', `"${file.sha256}"`);
    return new StreamableFile(file.content);
  }

  @Post(':id/rollback')
  @PatScope('workspaces:write', SKILL_WRITE)
  rollback(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RollbackSkillDto,
  ) {
    return this.skills.rollbackSkill(user.userId, user.userId, id, dto);
  }

  @Get(':id/attachments')
  @PatScope('workspaces:read', SKILL_READ)
  listSkillAttachments(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.skills.listAttachments(user.userId, { skillId: id });
  }

  @Post(':id/attachments')
  @PatScope('workspaces:write', SKILL_WRITE)
  upsertAttachment(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: UpsertSkillAttachmentDto,
  ) {
    return this.skills.upsertAttachment(user.userId, id, dto);
  }
}
