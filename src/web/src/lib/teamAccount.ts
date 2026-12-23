import { useQuery } from '@tanstack/react-query';
import { api, ApiError, tokenUserId } from '../api';
import { useTeam, type AccountRole } from './accounts';
import { routeId } from './idCodec';

/** The team a tab is in: its people, who may see new work of mine in it, and whether it may push under my name. */

export type Visibility = 'PRIVATE' | 'TEAM';

/** What a piece of a team's work says of itself wherever it is listed or opened. A personal account's says none of it. */
export interface WorkAccess {
  /** Who sees it in effect: a task in a project says what the project does. */
  visibility?: Visibility;
  requestedById?: string | null;
  responsibleId?: string | null;
  /** Its person left, and the owners answer for it together. */
  handedOverToOwners?: boolean;
}

export interface TeamMember {
  userId: string;
  role: AccountRole;
  addedAt: string;
  name: string;
  email: string;
}
export interface TeamInvite {
  id: string;
  email: string;
  role: AccountRole;
  createdAt: string;
  expiresAt: string;
}
export interface PushAsMe {
  answer: 'ALLOWED' | 'REFUSED' | null;
  answeredAt: string | null;
  /** Whether to ask now: unanswered, and an answer would change something. */
  ask: boolean;
}

export const teamMembersQuery = () => ({
  queryKey: ['account', 'members'] as const,
  queryFn: () => api<{ members: TeamMember[]; invites: TeamInvite[] }>('/account/members'),
  staleTime: 30_000,
});
export const visibilityDefaultQuery = () => ({
  queryKey: ['account', 'visibility-default'] as const,
  queryFn: () => api<{ visibility: Visibility }>('/account/visibility-default'),
  staleTime: 30_000,
});
export const pushAsMeQuery = () => ({
  queryKey: ['account', 'push-as-me'] as const,
  queryFn: () => api<PushAsMe>('/account/push-as-me'),
});

/** The signed-in person's id, in the spelling every id here is compared in. */
export const myId = (): string | null => routeId(tokenUserId());
export const isMe = (userId: string | null | undefined): boolean => !!userId && routeId(userId) === myId();

/**
 * Whether what waits on a person here waits on somebody else: in a team a shared conversation is listed for everybody,
 * and only the one in charge of it is asked. False in a personal account, whose rows name nobody.
 */
export const waitsOnAnother = (work: WorkAccess): boolean =>
  !!work.visibility && !!work.responsibleId && !work.handedOverToOwners && !isMe(work.responsibleId);

/** The people of the team on screen, to put a name to an id. Empty in a personal account, which has one. */
export function useTeamPeople(): { members: TeamMember[]; nameOf: (userId: string | null | undefined) => string | null } {
  const team = useTeam();
  const members = useQuery({ ...teamMembersQuery(), enabled: !!team }).data?.members ?? [];
  return {
    members,
    nameOf: (userId) => {
      const member = userId ? members.find((each) => routeId(each.userId) === routeId(userId)) : undefined;
      return member ? member.name || member.email : null;
    },
  };
}

/** A team's refusal in words that say what to do about it; anything else as the server said it. */
export function teamRefusal(error: unknown): string {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : String(error);
  switch (error.code) {
    case 'WORK_PART_OF_OTHER_WORK':
      return 'This belongs to a task or project. Change it there.';
    case 'TEAM_VIEWER_NOT_IN_CHARGE':
      return "A viewer can't be in charge of work. Choose a member, an admin or an owner.";
    case 'NOT_IN_CHARGE':
      return 'Somebody else is in charge of this now, so only they can change it.';
    case 'TEAM_LAST_OWNER':
      return 'A team needs an owner. Make somebody else an owner first.';
    default:
      return error.message;
  }
}
