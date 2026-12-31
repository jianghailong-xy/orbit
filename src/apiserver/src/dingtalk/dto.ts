import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import {
  DINGTALK_CHAT_ALLOWED_MAX,
  DINGTALK_CHAT_MAX_CONCURRENT_LIMIT,
  DINGTALK_CHAT_SESSIONS_PER_DAY_LIMIT,
  DINGTALK_CLIENT_ID_MAX_LENGTH,
  DINGTALK_CLIENT_SECRET_MAX_LENGTH,
  DINGTALK_GROUP_TEMPLATE_ID_MAX_LENGTH,
  PermissionMode,
  type DingTalkAdminChange,
  type DingTalkAppChange,
  type DingTalkAppConnect,
  type DingTalkChatChange,
  type DingTalkChatConfirm,
  type DingTalkSessionModel,
  type DingTalkSetupApproveRequest,
  type DingTalkSetupStartRequest,
} from '@orbit/shared';
import { IsPublicId } from '../common/public-id';

/** `PUT /integrations/dingtalk`: the whole app, its secret included. */
export class ConnectDingTalkAppDto implements DingTalkAppConnect {
  @IsString()
  @MaxLength(DINGTALK_CLIENT_ID_MAX_LENGTH)
  clientId!: string;

  @IsString()
  @MaxLength(DINGTALK_CLIENT_SECRET_MAX_LENGTH)
  clientSecret!: string;
}

/** What the sessions the bot starts run on. Whether it can is the service's to say. */
export class DingTalkSessionModelDto implements DingTalkSessionModel {
  @IsString()
  @Length(1, 64)
  engine!: string;

  @IsString()
  @Length(1, 200)
  provider!: string;

  /** Null is the provider's own default, so leaving it out is a 400 rather than that. */
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Length(1, 500)
  model!: string | null;
}

/** `PATCH /integrations/dingtalk`: the app's own switch, where the owner's new direct messages start a session, and what else goes to them. */
export class ChangeDingTalkAppDto implements DingTalkAppChange {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** Null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsPublicId()
  defaultWorkspaceId?: string | null;

  /** Null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => DingTalkSessionModelDto)
  newSessionModel?: DingTalkSessionModelDto | null;

  /** DingTalk's own id, not one of Orbit's. Null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(DINGTALK_GROUP_TEMPLATE_ID_MAX_LENGTH)
  groupTemplateId?: string | null;

  /** "Send alerts to DingTalk". */
  @IsOptional()
  @IsBoolean()
  alertsInDingTalk?: boolean;

  /** "Answer approvals in DingTalk". */
  @IsOptional()
  @IsBoolean()
  approvalsInDingTalk?: boolean;

  /** "Show Orbit in DingTalk". */
  @IsOptional()
  @IsBoolean()
  showOrbit?: boolean;

  /** "Show replies as they are written". */
  @IsOptional()
  @IsBoolean()
  liveReplies?: boolean;
}

/** `PUT /admin/integrations/dingtalk`: "Allow accounts to connect DingTalk bots". */
export class SetDingTalkAdminDto implements DingTalkAdminChange {
  @IsBoolean()
  allowed!: boolean;
}

const startsSessions = (dto: { sessionId?: string }): boolean => dto.sessionId === undefined;

/** `POST /integrations/dingtalk/chats/confirm`: the group a ticket names, connected with the owner's choices. */
export class ConfirmDingTalkChatDto implements DingTalkChatConfirm {
  @IsString()
  @MaxLength(128)
  ticket!: string;

  /** The one session the group follows. */
  @ValidateIf((_, value) => value !== undefined)
  @IsPublicId()
  sessionId?: string;

  /** What a group that starts sessions needs, and one that follows a session does not. */
  @ValidateIf(startsSessions)
  @IsPublicId()
  workspaceId?: string;

  @ValidateIf(startsSessions)
  @IsEnum(PermissionMode)
  permissionMode?: PermissionMode;

  /** Null is everyone in the group, so leaving it out is a 400 rather than that. */
  @ValidateIf((_, value) => value !== null)
  @IsArray()
  @ArrayMaxSize(DINGTALK_CHAT_ALLOWED_MAX)
  @IsString({ each: true })
  @Length(1, 200, { each: true })
  allowedStaffIds!: string[] | null;

  @ValidateIf(startsSessions)
  @IsInt()
  @Min(1)
  @Max(DINGTALK_CHAT_MAX_CONCURRENT_LIMIT)
  maxConcurrentSessions?: number;

  @ValidateIf(startsSessions)
  @IsInt()
  @Min(1)
  @Max(DINGTALK_CHAT_SESSIONS_PER_DAY_LIMIT)
  sessionsPerDay?: number;
}

/** `PATCH /integrations/dingtalk/chats/:id`: switch a connected group off or on, or change what it was confirmed with. */
export class ChangeDingTalkChatDto implements DingTalkChatChange {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsEnum(PermissionMode)
  permissionMode?: PermissionMode;

  /** Null is everyone in the group. */
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsArray()
  @ArrayMaxSize(DINGTALK_CHAT_ALLOWED_MAX)
  @IsString({ each: true })
  @Length(1, 200, { each: true })
  allowedStaffIds?: string[] | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(DINGTALK_CHAT_MAX_CONCURRENT_LIMIT)
  maxConcurrentSessions?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(DINGTALK_CHAT_SESSIONS_PER_DAY_LIMIT)
  sessionsPerDay?: number;
}

/**
 * `POST /integrations/dingtalk/setup-sessions`: the Client ID an agent stages. Anyone may send one and the owner reads it
 * before approving, so it holds an id's characters only.
 */
export class StartDingTalkSetupDto implements DingTalkSetupStartRequest {
  @IsString()
  @MaxLength(DINGTALK_CLIENT_ID_MAX_LENGTH)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: 'Client ID must be the letters and digits the DingTalk developer console shows, such as dingabcdefghijklmnop' })
  clientId!: string;
}

/** `POST /integrations/dingtalk/setup-sessions/poll`. */
export class PollDingTalkSetupDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  pollToken!: string;
}

/** `POST /integrations/dingtalk/setup-sessions/:userCode/approve`. */
export class ApproveDingTalkSetupDto implements DingTalkSetupApproveRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(DINGTALK_CLIENT_SECRET_MAX_LENGTH)
  clientSecret!: string;

  @IsOptional()
  @IsBoolean()
  confirmReplace?: boolean;
}
