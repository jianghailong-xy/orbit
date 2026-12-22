import { SetMetadata } from '@nestjs/common';

/**
 * What a route reads of the request's AuthUser (docs/team-design.md §3.1): the account it acts in (`ownerId`), the
 * person making it (`actorId`), both, or neither. Every controller route declares one, and
 * `owner-actor-census.spec.ts` fails on a route that declares none, and on a declaration its handler contradicts.
 * JwtAuthGuard reads it too: a route that never reads the account acts on nothing of a team's (team-role.ts).
 *
 * A route behind a runner's or a machine's own credential (CurrentRunner and the like) reads neither: its account is
 * the runner's owner, and no person makes it (§3.1).
 */
export const OWNER_ACTOR_READS = 'ownerActorReads';

export type OwnerActorField = 'ownerId' | 'actorId';

/**
 * The route reads these of its AuthUser: `@Reads('ownerId')`, `@Reads('actorId')` or `@Reads('ownerId', 'actorId')`.
 * On a handler, never on a controller: what a route reads is decided route by route.
 */
export const Reads = (...fields: [OwnerActorField, ...OwnerActorField[]]): MethodDecorator =>
  SetMetadata(OWNER_ACTOR_READS, [...new Set(fields)].sort());

/**
 * The route reads neither the account nor the person: it has no signed-in user, or it does not look at the one it
 * has. On a handler, or on a controller for every route it has and will have; the census still holds each of them
 * to it.
 */
export const ReadsNeither = () => SetMetadata(OWNER_ACTOR_READS, []);
