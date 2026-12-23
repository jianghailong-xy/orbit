import { IsBoolean, IsString, MaxLength } from 'class-validator';
import {
  DINGTALK_CLIENT_ID_MAX_LENGTH,
  DINGTALK_CLIENT_SECRET_MAX_LENGTH,
  type DingTalkAdminChange,
  type DingTalkAppChange,
  type DingTalkAppConnect,
} from '@orbit/shared';

/** `PUT /integrations/dingtalk`: the whole app, its secret included. */
export class ConnectDingTalkAppDto implements DingTalkAppConnect {
  @IsString()
  @MaxLength(DINGTALK_CLIENT_ID_MAX_LENGTH)
  clientId!: string;

  @IsString()
  @MaxLength(DINGTALK_CLIENT_SECRET_MAX_LENGTH)
  clientSecret!: string;
}

/** `PATCH /integrations/dingtalk`: the app's own switch, all there is to change so far. */
export class ChangeDingTalkAppDto implements DingTalkAppChange {
  @IsBoolean()
  enabled!: boolean;
}

/** `PUT /admin/integrations/dingtalk`: "Allow accounts to connect DingTalk bots". */
export class SetDingTalkAdminDto implements DingTalkAdminChange {
  @IsBoolean()
  allowed!: boolean;
}
