import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  FEISHU_ACCESS_MODES,
  FEISHU_APP_ID_MAX_LENGTH,
  FEISHU_CHAT_ALLOWED_MAX,
  FEISHU_CHAT_MAX_CONCURRENT_LIMIT,
  FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT,
  FEISHU_APP_SECRET_MAX_LENGTH,
  FEISHU_MESSAGE_DETAILS,
  FEISHU_PLATFORMS,
  FEISHU_SDK_APP_ID_RE,
  type FeishuAccessChange,
  type FeishuAccessMode,
  type FeishuAdminChange,
  type FeishuAppChange,
  type FeishuAppConnect,
  type FeishuChatChange,
  type FeishuChatConfirm,
  type FeishuMessageDetail,
  type FeishuPlatform,
  type FeishuSetupApproveRequest,
  type FeishuSetupStartRequest,
  PermissionMode,
} from '@orbit/shared';
import { IsPublicId } from '../common/public-id';

/** `PUT /integrations/feishu`: the whole app, its secret included (docs/feishu-bot-design.md §4.1). */
export class ConnectFeishuAppDto implements FeishuAppConnect {
  @IsIn(FEISHU_PLATFORMS)
  platform!: FeishuPlatform;

  @IsString()
  @MaxLength(FEISHU_APP_ID_MAX_LENGTH)
  appId!: string;

  @IsString()
  @MaxLength(FEISHU_APP_SECRET_MAX_LENGTH)
  appSecret!: string;
}

/** `PATCH /integrations/feishu`: what an account changes on the app it has. */
export class ChangeFeishuAppDto implements FeishuAppChange {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(FEISHU_MESSAGE_DETAILS)
  messageDetail?: FeishuMessageDetail;

  @IsOptional()
  @IsBoolean()
  approvalsInFeishu?: boolean;

  @IsOptional()
  @IsBoolean()
  showOrbit?: boolean;

  @IsOptional()
  @IsBoolean()
  alertsInFeishu?: boolean;
  /** Where the owner's new direct messages open a session (§7.3); null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsPublicId()
  defaultWorkspaceId?: string | null;
}

/**
 * `PUT /integrations/feishu/access` (owner channel, docs/feishu-bot-design.md §14.1): who can use the bot, and what the
 * sessions other people start run with. The limits take the bounds a connected group's do.
 */
export class SaveFeishuAccessDto implements FeishuAccessChange {
  @IsIn(FEISHU_ACCESS_MODES)
  mode!: FeishuAccessMode;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsPublicId()
  workspaceId?: string | null;

  @IsOptional()
  @IsEnum(PermissionMode)
  permissionMode?: PermissionMode;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_MAX_CONCURRENT_LIMIT)
  maxRunningPerPerson?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT)
  sessionsPerDayPerPerson?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_MAX_CONCURRENT_LIMIT)
  maxRunningTotal?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT)
  sessionsPerDayTotal?: number;
}

/** `PUT /admin/integrations/feishu`: "Allow accounts to connect Feishu bots". */
export class SetFeishuAdminDto implements FeishuAdminChange {
  @IsBoolean()
  allowed!: boolean;
}

/** An open_id as Feishu writes one. */
const OPEN_ID = /^ou_[A-Za-z0-9_-]{1,128}$/;

/** A field left out: null is refused, not taken for that. */
const given = (_: object, value: unknown): boolean => value !== undefined;

/**
 * `POST /integrations/feishu/chats/confirm`: the group a ticket names, connected with the owner's choices (§8.1). Whether all of
 * them are needed depends on the group (§8.5), so FeishuChatRouteService.confirm says it.
 */
export class ConfirmFeishuChatDto implements FeishuChatConfirm {
  @IsString()
  @MaxLength(128)
  ticket!: string;

  @ValidateIf(given)
  @IsPublicId()
  workspaceId?: string;

  @ValidateIf(given)
  @IsEnum(PermissionMode)
  permissionMode?: PermissionMode;

  @IsArray()
  @ArrayMaxSize(FEISHU_CHAT_ALLOWED_MAX)
  @Matches(OPEN_ID, { each: true, message: 'each allowed sender must be a Feishu open_id (ou_…)' })
  allowedOpenIds!: string[];

  @ValidateIf(given)
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_MAX_CONCURRENT_LIMIT)
  maxConcurrentSessions?: number;

  @ValidateIf(given)
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT)
  sessionsPerDay?: number;
}

/** `PATCH /integrations/feishu/chats/:id`: switch a connected group off or on, or change what it was confirmed with. */
export class ChangeFeishuChatDto implements FeishuChatChange {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsEnum(PermissionMode)
  permissionMode?: PermissionMode;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FEISHU_CHAT_ALLOWED_MAX)
  @Matches(OPEN_ID, { each: true, message: 'each allowed sender must be a Feishu open_id (ou_…)' })
  allowedOpenIds?: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_MAX_CONCURRENT_LIMIT)
  maxConcurrentSessions?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT)
  sessionsPerDay?: number;
}

/** `POST /integrations/feishu/setup-sessions`: secret-free staging by an agent (docs/design/feishu-agent-setup.md). */
export class StartFeishuSetupDto implements FeishuSetupStartRequest {
  @IsIn(FEISHU_PLATFORMS)
  platform!: FeishuPlatform;

  @IsString()
  @Matches(FEISHU_SDK_APP_ID_RE, { message: 'App ID must match cli_ followed by 16 hex digits' })
  appId!: string;
}

/** `POST /integrations/feishu/setup-sessions/poll`: scoped read-only status poll. */
export class PollFeishuSetupDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  pollToken!: string;
}

/** `POST /integrations/feishu/setup-sessions/:userCode/approve`: owner enters App Secret and approves. */
export class ApproveFeishuSetupDto implements FeishuSetupApproveRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(FEISHU_APP_SECRET_MAX_LENGTH)
  appSecret!: string;

  @IsOptional()
  @IsBoolean()
  confirmReplace?: boolean;
}
