import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { SKILL_ATTACHMENT_TARGET_KINDS, type SkillAttachmentTargetKind } from '@orbit/shared';
import { IsPublicId } from '../common/public-id';
import {
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_MAX_FILES,
  SKILL_MAX_PATH_LENGTH,
  SKILL_NAME_MAX_LENGTH,
  SKILL_SLUG_MAX_LENGTH,
  SKILL_SUMMARY_MAX_LENGTH,
} from './skill-validation';

export class SkillFileInputClassDto {
  @IsString()
  @MaxLength(SKILL_MAX_PATH_LENGTH)
  relPath!: string;

  @IsOptional()
  @IsString()
  content?: string;

  @IsOptional()
  @IsString()
  contentBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  mimeType?: string;

  @IsOptional()
  @IsBoolean()
  executable?: boolean;
}

export class CreateSkillDto {
  @IsString()
  @MaxLength(SKILL_SLUG_MAX_LENGTH)
  slug!: string;

  @IsOptional()
  @IsString()
  @MaxLength(SKILL_NAME_MAX_LENGTH)
  name?: string;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(SKILL_DESCRIPTION_MAX_LENGTH)
  description?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SKILL_MAX_FILES)
  @ValidateNested({ each: true })
  @Type(() => SkillFileInputClassDto)
  files?: SkillFileInputClassDto[];

  @IsOptional()
  @IsString()
  @MaxLength(SKILL_SUMMARY_MAX_LENGTH)
  summary?: string;
}

export class UpdateSkillDto {
  @IsOptional()
  @IsString()
  @MaxLength(SKILL_SLUG_MAX_LENGTH)
  slug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(SKILL_NAME_MAX_LENGTH)
  name?: string;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(SKILL_DESCRIPTION_MAX_LENGTH)
  description?: string | null;

  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

export class PublishSkillVersionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SKILL_MAX_FILES)
  @ValidateNested({ each: true })
  @Type(() => SkillFileInputClassDto)
  files!: SkillFileInputClassDto[];

  @IsOptional()
  @IsString()
  @MaxLength(SKILL_SUMMARY_MAX_LENGTH)
  summary?: string;
}

export class RollbackSkillDto {
  @IsOptional()
  @IsPublicId()
  versionId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  versionNum?: number;

  @IsOptional()
  @IsString()
  @MaxLength(SKILL_SUMMARY_MAX_LENGTH)
  summary?: string;
}

export class UpsertSkillAttachmentDto {
  @IsIn(SKILL_ATTACHMENT_TARGET_KINDS)
  targetKind!: SkillAttachmentTargetKind;

  @IsOptional()
  @IsPublicId()
  targetId?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsPublicId()
  pinnedVersionId?: string | null;
}

export class UpdateSkillAttachmentDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsPublicId()
  pinnedVersionId?: string | null;
}
