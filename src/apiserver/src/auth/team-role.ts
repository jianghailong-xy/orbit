import { ForbiddenException, SetMetadata } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { AccountRole } from '@prisma/client';
import { isRead } from './impersonation';
import { OWNER_ACTOR_READS, type OwnerActorField } from './owner-actor-reads.decorator';

/**
 * The role ceiling of a team (docs/team-design.md §4): the lowest role each route behind JwtAuthGuard needs in the
 * account a request acts in. JwtAuthGuard refuses everybody below it with `teamRoleOf`, and the censuses read the same
 * function, so what they report is what a member meets. The roster that names every writing route with its role is
 * team-role-cases.ts, and a route missing there is red.
 *
 * In their own account a person is the OWNER, so none of this is ever seen there.
 */
const TEAM_ROLE = 'orbit:team-role';

/** The refusal of a member whose role does not reach what they asked for. */
export const TEAM_ROLE_REQUIRED = 'TEAM_ROLE_REQUIRED';

const RANK: Readonly<Record<AccountRole, number>> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

/** Whether `role` can do what `needed` can: the four roles are one ladder. */
export const roleCovers = (role: AccountRole, needed: AccountRole): boolean => RANK[role] >= RANK[needed];

/**
 * The lowest role a route needs in a team. On a handler it is that route's role whatever the route does. On a
 * controller it is the role of the routes that write; those that read stay open to every member.
 */
export const TeamRole = (role: AccountRole) => SetMetadata(TEAM_ROLE, role);

/**
 * The lowest role a route needs in a team, from what it declares: its own @TeamRole; VIEWER for one that reads
 * (`isRead`); its controller's @TeamRole; VIEWER for one that never reads the account it is asked in (@Reads('actorId')
 * or @ReadsNeither(), held to the code by owner-actor-census.spec.ts), which acts on the person or the server and on
 * nothing of the team's; and otherwise MEMBER, so a route added without a decision is closed to a VIEWER.
 */
export function teamRoleOf(reflector: Reflector, handler: Function, controller: Function, method: string): AccountRole {
  const own = reflector.get<AccountRole | undefined>(TEAM_ROLE, handler);
  if (own) return own;
  if (isRead(reflector, handler, controller, method)) return 'VIEWER';
  const family = reflector.get<AccountRole | undefined>(TEAM_ROLE, controller);
  if (family) return family;
  const reads = reflector.getAllAndOverride<OwnerActorField[] | undefined>(OWNER_ACTOR_READS, [handler, controller]);
  return reads && !reads.includes('ownerId') ? 'VIEWER' : 'MEMBER';
}

const NAMES: Readonly<Record<AccountRole, string>> = { VIEWER: 'a viewer', MEMBER: 'a member', ADMIN: 'an admin', OWNER: 'an owner' };

/** 403 TEAM_ROLE_REQUIRED, naming the role held and the one needed; `what` says it better where a route is refused in part. */
export function teamRoleRefusal(role: AccountRole, needed: AccountRole, what?: string): ForbiddenException {
  return new ForbiddenException({
    code: TEAM_ROLE_REQUIRED,
    role,
    requiredRole: needed,
    message: what ?? `You are ${NAMES[role]} of this team, and this needs ${NAMES[needed]}${needed === 'OWNER' ? '' : ' or above'}`,
  });
}
