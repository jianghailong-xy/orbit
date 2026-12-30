import { ForbiddenException } from '@nestjs/common';
import { withErrorKey } from '../common/human-error';
import { actingSession } from '../wiki/wiki.controller';

/** A guide door only the account owner, signed in, may use was reached on a session's behalf. */
export const GUIDE_OWNER_CHANNEL_ONLY = 'GUIDE_OWNER_CHANNEL_ONLY';

/**
 * The guide's owner doors refuse a request made on a session's behalf: collecting from a machine, sending what it
 * collected to the model, and approving an action are the person's own presses. A personal access token is refused
 * before this, by @PatForbidden('OWNER_INTERACTIVE').
 */
export function refuseActingSession(headers: Record<string, string | string[] | undefined>): void {
  if (actingSession(headers) !== null) {
    throw new ForbiddenException(withErrorKey({
      code: GUIDE_OWNER_CHANNEL_ONLY,
      message: 'Only the account owner, signed in, can do this; a request on a session\'s behalf cannot.',
    }, 'server.errGuideOwnerChannel'));
  }
}
