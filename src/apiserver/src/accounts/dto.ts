import type { AccountRole, PushAsMeAnswer, WorkVisibility } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { IsPublicId } from '../common/public-id';

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const ROLES: readonly AccountRole[] = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'];

export class TeamNameDto {
  /** One line: it is the subject of an invitation email. */
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Matches(/^[^\p{Cc}]*$/u, { message: 'name must be one line of text' })
  name!: string;
}

export class CreateTeamDto extends TeamNameDto {
  /** Made by the client for one press of Create team, and sent again with every retry of it. */
  @IsOptional()
  @IsUUID()
  key?: string;
}

export class DeleteTeamDto {
  /** The team's name as it is now, typed by the owner: the server compares it. */
  @Transform(trimmed)
  @IsString()
  @MaxLength(80)
  name!: string;
}

export class InviteMemberDto {
  @Transform(trimmed)
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsIn(ROLES)
  role!: AccountRole;
}

/** The token of an invitation's link or a team's, to read what it is for and to take it up. */
export class AcceptInviteDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  token!: string;
}

export class MakeJoinLinkDto {
  /** A new link in place of the one there is, which stops working. */
  @IsOptional()
  @IsBoolean()
  replace?: boolean;
}

export class LetInDto {
  @IsIn(['MEMBER', 'VIEWER'])
  role!: 'MEMBER' | 'VIEWER';
}

export class ChangeRoleDto {
  @IsIn(ROLES)
  role!: AccountRole;
}

export class HandOverDto {
  /** The member in charge from now on. */
  @IsPublicId()
  userId!: string;
}

export class WorkVisibilityDto {
  @IsIn(['PRIVATE', 'TEAM'])
  visibility!: WorkVisibility;
}

export class PushAsMeAnswerDto {
  @IsIn(['ALLOWED', 'REFUSED'])
  answer!: PushAsMeAnswer;
}

export class ConfirmPoolMoveDto {
  /** The card's `confirm`, which names what was read. */
  @IsString()
  @MaxLength(64)
  confirm!: string;
}

export class SetTeamSeatsDto {
  @IsInt()
  @Min(1)
  @Max(10_000)
  seats!: number;
}

export class SetSpendCapDto {
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  spendCapUsd!: number | null;
}

export class SetOrbitModelsDto {
  /** Whether the balance pays for Orbit models once the free credit is used up. */
  @IsBoolean()
  paying!: boolean;

  /** The most they may cost in a month, in the account's currency. Required while paying is on. */
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @IsPositive()
  monthlyLimit!: number | null;

  /** Whether work goes on with Orbit models when the account's own quota runs out. */
  @IsBoolean()
  continueOnQuota!: boolean;
}

export class SetMemberCapDto {
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1_000_000)
  sandboxCoreHoursCap!: number | null;
}
