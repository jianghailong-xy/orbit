import { IsBoolean, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import {
  DINGTALK_CLIENT_ID_MAX_LENGTH,
  DINGTALK_CLIENT_SECRET_MAX_LENGTH,
  type DingTalkAdminChange,
  type DingTalkAppChange,
  type DingTalkAppConnect,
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

/** `PATCH /integrations/dingtalk`: the app's own switch, and where the owner's new direct messages start a session. */
export class ChangeDingTalkAppDto implements DingTalkAppChange {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** Null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsPublicId()
  defaultWorkspaceId?: string | null;
}

/** `PUT /admin/integrations/dingtalk`: "Allow accounts to connect DingTalk bots". */
export class SetDingTalkAdminDto implements DingTalkAdminChange {
  @IsBoolean()
  allowed!: boolean;
}
