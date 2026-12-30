import {
  ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
  ValidateBy, ValidateIf,
} from 'class-validator';
import {
  MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  PermissionMode,
  TRANSLATION_LANGUAGES,
  UI_LANGUAGES,
  type TranslationLanguage,
  type UiLanguagePreference,
} from '@orbit/shared';

import type { BillingCurrency } from '@prisma/client';
import type { PaidPlan } from '../accounts/billing';
import { MAX_CARD_FREE_TASK_CREATES } from '../runner-api/session-create-allowance';

export class CreateUserDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  name?: string;

  /** Omit to have a strong password generated and returned once. */
  @IsOptional()
  @IsString()
  @MinLength(6)
  password?: string;

  /** Reset the password of an existing user instead of failing on conflict. */
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  /**
   * Create the account without a password: it signs in with Google only (docs/google-sign-in-design.md
   * §5.4). Refused together with `password`, and with `force`, which would otherwise erase an existing
   * account's password.
   */
  @IsOptional()
  @IsBoolean()
  passwordless?: boolean;
}

/** The longest display name an account may give itself. */
export const USER_NAME_MAX_CHARS = 80;

/**
 * The current user's own profile. The display name is the one thing on it they change themselves:
 * the email is the sign-in, and stays as the account was created. Trimmed server-side, where a name
 * that is blank once trimmed is refused.
 */
export class UpdateProfileDto {
  @IsString()
  @MaxLength(USER_NAME_MAX_CHARS)
  name!: string;
}

/**
 * Partial patch of the current user's own preferences. Merged server-side into
 * the stored JSON (omitted fields keep their value).
 */
export class UpdatePreferencesDto {
  @IsOptional()
  @IsIn(['system', 'light', 'dark'])
  theme?: 'system' | 'light' | 'dark';

  /**
   * Settings › Appearance (`uiLanguage`, docs/design/language-switching.md): the language Orbit's UI and
   * human-facing server copy use. Independent of Session Translation (`translationLanguage` /
   * `translationAgentLanguage`). Absent = 'system'.
   */
  @IsOptional()
  @IsIn(['system', ...UI_LANGUAGES.map((l) => l.code)])
  uiLanguage?: UiLanguagePreference;

  @IsOptional()
  @IsString()
  defaultModel?: string;

  /** Last-picked model per provider; a patch updates only the named providers. */
  @IsOptional()
  @ValidateBy({
    name: 'defaultModels',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'object' && value !== null && !Array.isArray(value) &&
        Object.values(value).every((model) => typeof model === 'string'),
      defaultMessage: () => 'defaultModels must map provider names to model strings',
    },
  })
  defaultModels?: Record<string, string>;

  @IsOptional()
  @IsEnum(PermissionMode)
  defaultPermissionMode?: PermissionMode;

  /**
   * Default reasoning effort for a new session's composer, remembered account-wide
   * (last-picked-wins). '' = model default; otherwise a Claude/Codex effort level.
   * Kept as a free string (not an enum) so provider-specific levels round-trip.
   */
  @IsOptional()
  @IsString()
  defaultEffort?: string;

  /**
   * Whether a session settling — a run that finished on its own, or failed for good — pushes
   * an alert to this account's registered devices. Default on (an absent key means on), so the
   * switch only ever has to be written to turn it off.
   */
  @IsOptional()
  @IsBoolean()
  notifySessionFinished?: boolean;

  /**
   * Whether an agent may push a line of its own to this account's devices (the `notify` tool /
   * `orbit notify`). Its own switch rather than a share of the one above: that alert is Orbit
   * reporting an outcome, this one is a model deciding you should be interrupted, and a person
   * who wants the first does not necessarily want the second. Default on (absent = on), so the
   * switch is only ever written to turn it off.
   */
  @IsOptional()
  @IsBoolean()
  notifyAgentMessage?: boolean;

  /**
   * Whether this account's sessions may orchestrate — spawn and drive other sessions via the
   * orbit MCP session tools. One switch for every workspace, read live on each claim, spawn and
   * call (common/orchestration-switch.ts), so turning it off revokes the grant everywhere at once.
   * Default on (absent = on), so the switch is only ever written to turn it off.
   */
  @IsOptional()
  @IsBoolean()
  enableOrchestration?: boolean;

  /**
   * Whether smart model selection is on for this account: the master switch over the whole
   * feature, read wherever it acts (common/model-routing-switch.ts). Default OFF (absent = off),
   * unlike the switches above, so it is only ever written to turn it on — or back off.
   */
  @IsOptional()
  @IsBoolean()
  modelRouting?: boolean;

  /**
   * Optimize For, account-wide (owner, 2026-11-19; board docs/mocks/routing-mode-account): how SubAgents and
   * smart-selected task runs on every Agent rank providers (common/model-routing-switch.ts optimizeForOf).
   * Absent means Balance.
   */
  @IsOptional()
  @IsIn(['cost', 'balance', 'intelligence'])
  optimizeFor?: 'cost' | 'balance' | 'intelligence';

  /**
   * Whether this account's Claude sessions offer the engine's guess at the next message once a
   * turn ends (common/prompt-suggestions-switch.ts). Each guess is one more request on the
   * session's account, so it can be turned off. Default on (absent = on), so the switch is only
   * ever written to turn it off. Read at spawn: a running engine keeps what it started with.
   */
  @IsOptional()
  @IsBoolean()
  promptSuggestions?: boolean;

  /**
   * Whether this account's clients show the server's rolling recap of a session
   * (Session.recapText, 0418) in place of the raw last reply. Default on (absent = on), so the
   * switch is only ever written to turn it off. A display preference, read by every client's
   * session list; what the server SPENDS on recaps is the deployment's own switch
   * (ORBIT_RECAP_ENABLED), and the recap itself is not withdrawn from the payload.
   */
  @IsOptional()
  @IsBoolean()
  recaps?: boolean;

  /**
   * Settings › Translation (@orbit/shared translation.ts): whether the owner's messages are translated
   * into English before the engine gets them. Default OFF (absent = off). Read on every send, so it
   * applies from the next message; nothing is backfilled. Without the server's DeepSeek key it does
   * nothing (`translationAvailable` on `me`).
   */
  @IsOptional()
  @IsBoolean()
  translationEnabled?: boolean;

  /** The language the owner writes and reads in: one of TRANSLATION_LANGUAGES. Absent = zh-Hans. */
  @IsOptional()
  @IsIn([...TRANSLATION_LANGUAGES])
  translationLanguage?: TranslationLanguage;

  /** The language agents work in ("Agents work in"): one of TRANSLATION_LANGUAGES, the same list as
   *  the owner's. Absent = English. */
  @IsOptional()
  @IsIn([...TRANSLATION_LANGUAGES])
  translationAgentLanguage?: TranslationLanguage;

  /** "Show both languages": each translated message also shows the words the agent read or wrote,
   *  in the agent language.
   *  Display only, read by every client; absent = off. */
  @IsOptional()
  @IsBoolean()
  translationBilingual?: boolean;

  /**
   * Prompt optimizer (@orbit/shared prompt-optimizer.ts): whether the composer offers ✦ Optimize,
   * which has DeepSeek improve the draft before it is sent. Default ON (absent = on;
   * only `false` turns it off). Without the
   * server's DeepSeek key it does nothing (`promptOptimizerAvailable` on `me`).
   */
  @IsOptional()
  @IsBoolean()
  promptOptimizer?: boolean;

  /**
   * Beta updates (@orbit/shared beta-updates.ts, docs/runner-beta-updates-design.md): whether the account's runners and
   * the Mac app take beta releases. Default OFF (absent = off; only `true` turns it on).
   */
  @IsOptional()
  @IsBoolean()
  acceptBetaUpdates?: boolean;

  /**
   * The provider slugs this account's SubAgents are never routed onto (docs/subagent-design.md §4.2, §6.2).
   * Absent = none blocked; the whole list is replaced on each write, so [] unblocks everything.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  subagentBlockedProviders?: string[];

  /**
   * Whether a task pinned to an account that account health has set aside may run elsewhere
   * (docs/routing-account-health-design.md §7.5, owner decision Q7 as amended): provider first, then engine, the
   * tier kept, a named model never swapped, the providers blocked above never reached. One setting for the account,
   * with no per-task override. Default OFF (absent = off): the pinned task holds, with the pin named.
   */
  @IsOptional()
  @IsBoolean()
  relaxBlockedPins?: boolean;

  /**
   * How many tasks a session may create before its creates are put to the owner on a card
   * (runner-api/session-create-allowance.ts). Absent = unchanged; null = back to the default; 0 = every create
   * is carded.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CARD_FREE_TASK_CREATES)
  cardFreeTaskCreates?: number | null;

  /**
   * Whether this account's sessions, and its owner's own terminal, may create and wake Orbit Cloud sandboxes
   * (Settings › Sandboxes, docs/sandbox-design.md §3). Default on (absent = on), read where a create or a wake is
   * admitted (managed-runners/managed-sandbox-capacity.ts). Turning it off stops every sandbox of the account that
   * runs, its storage kept (managed-runners/sandbox-control.ts `accountTurnedOff`).
   */
  @IsOptional()
  @IsBoolean()
  sandboxesEnabled?: boolean;

  /**
   * Whether this account's sessions may expose preview URLs for its running Linux sandboxes
   * (Settings › Sandboxes, docs/cloud-services-design.md §6). Default on (absent = on), read where a
   * preview is admitted. Agents may propose turning it off, never on (tier 3).
   */
  @IsOptional()
  @IsBoolean()
  previewsEnabled?: boolean;

  /**
   * Whether this account's sessions may create and manage hosted services
   * (Settings › Services, docs/cloud-services-design.md §6). Default on (absent = on), read where a
   * service is admitted. Agents may propose turning it off, never on (tier 3).
   */
  @IsOptional()
  @IsBoolean()
  servicesEnabled?: boolean;

  /**
   * Optional account-level coordinator liveness window in seconds for the G3 Platform Dead-Man's
   * Switch (Agent-First Landing §8.2, R6): how long an open coordinator exception item may sit
   * with zero coordinator turns or tool activity before surfacing to the account owner. Absent =
   * unchanged; null = back to the 2-hour platform default (7200s); never per-project in LANDING.
   */
  @IsOptional()
  @IsInt()
  @Min(MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS)
  @Max(MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS)
  coordinatorLivenessWindowSeconds?: number | null;
}

/** Set a user's access role (admin area). */
export class UpdateRoleDto {
  @IsIn(['MEMBER', 'ADMIN'])
  role!: 'MEMBER' | 'ADMIN';
}

/** Disable an account, or enable it again (admin area, docs/google-sign-in-design.md §5.5). */
export class SetDisabledDto {
  @IsBoolean()
  disabled!: boolean;
}

/**
 * An account's Drive quota (admin area, docs/mocks/drive-account-quota): the instance default, its own number of bytes
 * (`bytes`, required then and only then), or no limit.
 */
export class SetDriveQuotaDto {
  @IsIn(['DEFAULT', 'CUSTOM', 'UNLIMITED'])
  mode!: 'DEFAULT' | 'CUSTOM' | 'UNLIMITED';

  @ValidateIf((dto: SetDriveQuotaDto) => dto.mode === 'CUSTOM' || dto.bytes !== undefined)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  bytes?: number;
}

/** View Orbit as another account, read-only (admin area): why, recorded with it. Trimmed server-side, where a blank one is refused. */
export class ImpersonateDto {
  @IsString()
  @MaxLength(500)
  reason!: string;
}

/** Set or clear a team's seat count on a self-hosted server (admin area, docs/team-design.md §8.1). */
export class SetAdminTeamSeatsDto {
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(10_000)
  seats!: number | null;
}

/** Start an account's plan while billing is on (admin area, docs/account-balance-design.md §3). */
export class StartPlanDto {
  @IsIn(['PRO', 'TEAM'])
  plan!: PaidPlan;

  /** TEAM only. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  seats?: number;

  @IsIn(['USD', 'CNY'])
  currency!: BillingCurrency;
}

/** Set or clear an account's spend cap while billing is on, in the account's currency (admin area). */
export class SetAdminSpendCapDto {
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  spendCap!: number | null;
}

/** Give an account a free amount while billing is on (admin area, docs/account-balance-design.md §6.1). */
export class GrantAmountDto {
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(1_000_000)
  amount!: number;

  /** The account's own, said again so that an amount meant in the other is refused. */
  @IsIn(['USD', 'CNY'])
  currency!: BillingCurrency;

  @IsString()
  @Matches(/\S/, { message: 'reason must say why' })
  @MaxLength(500)
  reason!: string;
}

/** Correct an account's balance, up or down and to a millionth, while billing is on (admin area). */
export class AdjustBalanceDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-1_000_000)
  @Max(1_000_000)
  @ValidateBy({
    name: 'wholeMillionths',
    validator: {
      validate: (value) => typeof value === 'number' && value !== 0 && Math.round(value * 1e6) / 1e6 === value,
      defaultMessage: () => 'amount must not be 0 and has at most six decimals',
    },
  })
  amount!: number;

  @IsIn(['USD', 'CNY'])
  currency!: BillingCurrency;

  @IsString()
  @Matches(/\S/, { message: 'reason must say why' })
  @MaxLength(500)
  reason!: string;
}
