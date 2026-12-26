import type { AccountRole } from '@prisma/client';
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Which door a request came in through (docs/personal-access-token-design.md §6.1): a login — the
 * JWT the Web and App sign in for — one of the user's personal access tokens, or an administrator
 * viewing Orbit as the user, read-only (auth/impersonation.ts). A login names its login session
 * (docs/push-login-session-design.md) unless its JWT was signed before sessions.
 *
 * FEISHU is not a request at all: an action a Feishu event asks for (docs/feishu-bot-design.md §7.2), which
 * feishu/feishu-router.ts hands straight to a service on the §7.2 allowlist (feishu/feishu-actions.ts), never
 * through JwtAuthGuard. Its user is always the account the app belongs to; `openId` is who acted in Feishu, and
 * `messageId` the message or card they acted on, when the event names one.
 *
 * DINGTALK is the same for a DingTalk bot (docs/design/dingtalk-bot.md §3.3): dingtalk/dingtalk-router.ts hands the action
 * to a service on the list in dingtalk/dingtalk-actions.ts. `appId` is the `dingtalk_app` row, `staffId` the sender's
 * senderStaffId, and `messageId` the message's msgId.
 */
export type AuthCredential =
  | { kind: 'LOGIN'; loginSessionId?: string }
  | { kind: 'PAT'; tokenId: string; scopes: string[]; workspaceIds: string[] }
  | { kind: 'IMPERSONATION'; administratorId: string; expiresAt: number }
  | { kind: 'FEISHU'; appId: string; openId: string; messageId?: string }
  | { kind: 'DINGTALK'; appId: string; staffId: string; messageId?: string };

export interface AuthUser {
  /**
   * The account the request acts in, which every owner filter reads (docs/team-design.md §3.1): for LOGIN the one it
   * names in X-Orbit-Account, a team the person is in, or their own, whose id is theirs; for PAT the one the token was
   * issued in; for IMPERSONATION the account being viewed.
   */
  ownerId: string;
  /**
   * The person making the request, which every write and decision records (docs/team-design.md §3.1): the
   * signed-in user for LOGIN, the one it was issued to for PAT, the viewed user for IMPERSONATION (read-only, so it records nothing; the
   * administrator is `credential.administratorId`), and the app's account for FEISHU, where every `openId` still
   * acts as the app's owner (§8.2).
   */
  actorId: string;
  email: string;
  /**
   * The person's role in that account (docs/team-design.md §4), OWNER in their own. JwtAuthGuard has already refused a
   * route above it (auth/team-role.ts); a handler reads it only where part of what the route does needs more. Absent on
   * a user no request made (FEISHU).
   */
  role?: AccountRole;
  /** Set by JwtAuthGuard. Optional, so code that reads only `ownerId` and `actorId` is unaffected. */
  credential?: AuthCredential;
}

/** Reads the user injected by JwtAuthGuard onto the request. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const req = ctx.switchToHttp().getRequest();
    return req.user as AuthUser;
  },
);
