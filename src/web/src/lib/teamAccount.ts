import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query';
import { useContext } from 'react';
import { api, ApiError, tokenUserId, type ApprovalInfo, type SessionListItem } from '../api';
import { ACCOUNT_HEADER, useTeam, type Account, type AccountRole } from './accounts';
import { routeId } from './idCodec';
import { useLocale } from './locale';
import type { OpenListAnswer } from './openListDelta';
import { sessionNeedsOwner } from './sessionGrouping';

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

/** What one member, or the whole team, used in a month (GET /account/usage). */
export interface TeamUse {
  sandboxCoreHours: number;
  driveWrittenBytes: number;
  llm: { inputTokens: number; outputTokens: number; cacheCreationInputTokens: number; cacheReadInputTokens: number; costUsd: number };
}
export interface TeamMemberUse extends TeamUse {
  userId: string;
  name: string | null;
  email: string | null;
  /** Null for somebody who left. */
  role: AccountRole | null;
  sandboxCoreHoursCap: number | null;
}
export interface TeamUsage {
  /** `YYYY-MM`, a calendar month in UTC. */
  month: string;
  /** What the team shares today, whatever the month. */
  allowances: { sandboxCoreHours: number | null; driveBytes: number | null; cloudMachines: number; runningSandboxes: number | null };
  /** The month's use, beside what runs and is stored now. */
  totals: TeamUse & { runningSandboxes: number; cloudMachines: number; driveUsedBytes: number };
  members: TeamMemberUse[];
  unattributed: TeamUse;
  /** Only from a server with billing on: the core-hours of `allowances` are then a billing period's, not a month's. */
  billing?: { period: object | null };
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

/** A task its person asks to take out of the team, as an admin sees it: who asks, and not what is in it. */
export interface MoveRequest {
  id: string;
  kind: string;
  requestedById: string;
  createdAt: string;
}
export const moveRequestsQuery = () => ({
  queryKey: ['account', 'move-requests'] as const,
  queryFn: () => api<MoveRequest[]>('/account/move-requests'),
});

/** The approvals that wait on this person in the account on screen, whether or not they see the conversation. */
export const waitingApprovalsQuery = () => ({
  queryKey: ['account', 'approvals'] as const,
  // Asked or answered, one is an event of its session.
  meta: { entities: ['session'] },
  queryFn: () => api<ApprovalInfo[]>('/account/approvals'),
  // One in a conversation this person does not see sends them no event.
  refetchInterval: 20_000,
});

/** The conversations that wait on this person in another of their accounts, for its rows in "Waiting on you". */
export const waitingInQuery = (account: Pick<Account, 'id'>) => ({
  queryKey: ['account', 'waiting-in', account.id] as const,
  queryFn: async () => {
    const answer = await api<OpenListAnswer<SessionListItem>>('/sessions?view=open', { headers: { [ACCOUNT_HEADER]: account.id } });
    const sessions = Array.isArray(answer) ? answer : answer.full ? answer.sessions : [];
    return sessions.filter(sessionNeedsOwner);
  },
  refetchInterval: 60_000,
});

/** The team's link, by which people ask to join; null while there is none. Owners and admins read it. */
export const joinLinkQuery = () => ({
  queryKey: ['account', 'join-link'] as const,
  queryFn: () => api<{ link: string | null }>('/account/join-link'),
});

/** Somebody who asks to join by that link. */
export interface JoinRequest {
  id: string;
  userId: string;
  name: string;
  email: string;
  createdAt: string;
}
export const joinRequestsQuery = () => ({
  queryKey: ['account', 'join-requests'] as const,
  queryFn: () => api<JoinRequest[]>('/account/join-requests'),
  refetchInterval: 20_000,
});

/** An open invitation to the address this person signs in with, whichever account they are in. */
export interface MyInvite {
  id: string;
  teamName: string;
  invitedBy: string | null;
  role: AccountRole;
  email: string;
  expiresAt: string;
}
export const myInvitesQuery = () => ({
  queryKey: ['account', 'my-invites'] as const,
  queryFn: () => api<MyInvite[]>('/accounts/invites'),
  staleTime: 60_000,
});

/** What the team used in a month. Only an owner is answered; anybody else gets a 403. */
export const teamUsageQuery = (teamId: string, month: string) => ({
  queryKey: ['account', 'usage', teamId, month] as const,
  queryFn: () => api<TeamUsage>(`/account/usage?month=${month}`),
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

/** For a receipt drawn on its own, outside the app that reads the server: it knows no members. */
const NO_CLIENT = new QueryClient();

/** The people of the team on screen, to put a name to an id. Empty in a personal account, which has one. */
export function useTeamPeople(): { members: TeamMember[]; nameOf: (userId: string | null | undefined) => string | null } {
  const team = useTeam();
  const client = useContext(QueryClientContext) ?? NO_CLIENT;
  const members = useQuery({ ...teamMembersQuery(), enabled: !!team }, client).data?.members ?? [];
  return {
    members,
    nameOf: (userId) => {
      const member = userId ? members.find((each) => routeId(each.userId) === routeId(userId)) : undefined;
      return member ? member.name || member.email : null;
    },
  };
}

/**
 * Whom a record of a decision names: null when it was the reader, or in a personal account, where the sentence says
 * "you"; else the words for the member who decided, for the sentence's `ByMember` twin.
 */
export type DecidedBy = (userId: string | null | undefined) => string | null;
/** Everything was decided by the reader: a personal account, and the sentences' own default. */
export const DECIDED_BY_READER: DecidedBy = () => null;

export function useDecidedBy(): DecidedBy {
  const { t } = useLocale();
  const team = useTeam();
  const { members, nameOf } = useTeamPeople();
  if (!team) return DECIDED_BY_READER;
  return (userId) => {
    if (isMe(userId)) return null;
    if (!userId) return t('sessions.deciderMember');
    return nameOf(userId) ?? t(members.length > 0 ? 'sessions.deciderFormerMember' : 'sessions.deciderAnotherMember');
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
