import { Prisma } from '@prisma/client';

import { ENGINE_INCOMPATIBLE_ERROR_LIKE } from '../providers/custom-provider';
import { NO_MODELS_ERROR_LIKE } from '../providers/preset-overlay';
import { NO_LOGIN_HERE_ERROR_LIKE, NO_TEAM_KEY_ERROR_LIKE } from '../providers/runner-logins';
import {
  ADMIN_ONLY_PROVIDER_ERROR,
  ANTIGRAVITY_RUNNER_UPGRADE_ERROR,
  CURSOR_NOT_INSTALLED_ERROR,
  CURSOR_RUNNER_UPGRADE_ERROR,
  GROK_RUNNER_UPGRADE_ERROR,
  DSH_NOT_INSTALLED_ERROR,
  DSH_PLATFORM_UNSUPPORTED_ERROR,
  DSH_RUNNER_UPGRADE_ERROR,
  DSH_VERSION_INCOMPATIBLE_ERROR,
  OPENCODE_RUNNER_UPGRADE_ERROR,
  PI_RUNNER_UPGRADE_ERROR,
  PROVIDER_UNAVAILABLE_ERROR,
  SOURCE_PROTOCOL_UNSUPPORTED_ERROR,
} from '../runner-api/runner-provider-support';
import { RUNNER_NOT_ADDED_ERROR, RUNNER_NOT_OPENED_ERROR } from '../runners/added-runner';
import { CLAUDE_REGION_ERROR_PREFIX } from '../runners/runner-region';

/**
 * A hold notice: the sentence a queued session carries in `session.error` while something nobody asked for keeps a
 * runner from starting it, which the claim that starts it clears (`QueueService.trySessionClaim`). This module is the
 * one list of those sentences: the claim clears exactly what `holdNoticeSql` matches, and a session payload's
 * `waitingOn: 'HOLD'` (sessions/session-phase.ts) reads a PENDING row's notice with `isHoldNotice`. Any other `error`
 * on a row is not a hold — it is a leftover the claim keeps.
 *
 * Writers, each on a PENDING row or putting a claimed one back to PENDING:
 *   - `QueueService.pausedPendingSessions`: a paused account, an unavailable or admin-only provider, an
 *     engine-incompatible credential, a key with no models, no login of its requester's there, the Claude region check, dsh
 *     not ready, a member's own runner that does not take it;
 *   - `QueueService.trySessionClaim`: its own POOL_ACCOUNT_PAUSED / PROVIDER_ENGINE_INCOMPATIBLE / PROVIDER_NO_MODELS /
 *     NO_LOGIN_HERE refusal;
 *   - `RunnerApiController.dequeueTurn`: the account-pause put-back, a member's own runner's, and no login of its requester's;
 *   - `RunnerApiController.markProviderUpgradeRequired`: the runner-upgrade and provider notices;
 *   - `RunnerApiController.completeTurn` and the region-stop finalize: a turn the region check stopped, its sentence.
 */
export const HOLD_NOTICE_ERRORS: readonly string[] = [
  OPENCODE_RUNNER_UPGRADE_ERROR,
  ANTIGRAVITY_RUNNER_UPGRADE_ERROR,
  DSH_RUNNER_UPGRADE_ERROR,
  CURSOR_RUNNER_UPGRADE_ERROR,
  GROK_RUNNER_UPGRADE_ERROR,
  PI_RUNNER_UPGRADE_ERROR,
  CURSOR_NOT_INSTALLED_ERROR,
  DSH_NOT_INSTALLED_ERROR,
  DSH_PLATFORM_UNSUPPORTED_ERROR,
  DSH_VERSION_INCOMPATIBLE_ERROR,
  PROVIDER_UNAVAILABLE_ERROR,
  ADMIN_ONLY_PROVIDER_ERROR,
  SOURCE_PROTOCOL_UNSUPPORTED_ERROR,
  RUNNER_NOT_OPENED_ERROR,
  RUNNER_NOT_ADDED_ERROR,
];

/** A paused account's sentence, `Account paused until <instant>`, as a LIKE pattern. */
export const ACCOUNT_PAUSED_ERROR_LIKE = 'Account paused until %';

/** Whether `error` is a paused account's hold notice. */
export function isAccountPausedNotice(error: string | null | undefined): boolean {
  return error != null && ACCOUNT_PAUSED_PATTERN.test(error);
}

/** Whether `error` is a Team Cloud Machine no-team-key hold notice. */
export function isNoTeamKeyNotice(error: string | null | undefined): boolean {
  return error != null && NO_TEAM_KEY_PATTERN.test(error);
}

/** A LIKE pattern (with `%` and `_`, no escape) as the anchored regular expression it means. */
function likeToRegExp(pattern: string): RegExp {
  const body = [...pattern]
    .map((ch) => (ch === '%' ? '[\\s\\S]*' : ch === '_' ? '[\\s\\S]' : ch.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')))
    .join('');
  return new RegExp(`^${body}$`, 'u');
}

const ACCOUNT_PAUSED_PATTERN = likeToRegExp(ACCOUNT_PAUSED_ERROR_LIKE);
const NO_TEAM_KEY_PATTERN = likeToRegExp(NO_TEAM_KEY_ERROR_LIKE);
const HOLD_NOTICE_PATTERNS = [
  ACCOUNT_PAUSED_PATTERN,
  NO_TEAM_KEY_PATTERN,
  ...[ENGINE_INCOMPATIBLE_ERROR_LIKE, NO_MODELS_ERROR_LIKE, NO_LOGIN_HERE_ERROR_LIKE].map(likeToRegExp),
];

/** Whether `error` is a hold notice. */
export function isHoldNotice(error: string | null | undefined): boolean {
  if (error == null) return false;
  return HOLD_NOTICE_ERRORS.includes(error)
    || HOLD_NOTICE_PATTERNS.some((pattern) => pattern.test(error))
    || error.startsWith(CLAUDE_REGION_ERROR_PREFIX);
}

/** `isHoldNotice` in SQL, over the error column `error` names. */
export function holdNoticeSql(error: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${error} IN (${Prisma.join(HOLD_NOTICE_ERRORS)})
    OR ${error} LIKE ${ACCOUNT_PAUSED_ERROR_LIKE} OR ${error} LIKE ${ENGINE_INCOMPATIBLE_ERROR_LIKE}
    OR ${error} LIKE ${NO_MODELS_ERROR_LIKE} OR ${error} LIKE ${NO_LOGIN_HERE_ERROR_LIKE}
    OR ${error} LIKE ${NO_TEAM_KEY_ERROR_LIKE}
    -- The region check's hold, released (docs/claude-region-check-contract.md §11), and the sentence a turn it
    -- stopped ended with: both begin with the code.
    OR starts_with(${error}, ${CLAUDE_REGION_ERROR_PREFIX}))`;
}
