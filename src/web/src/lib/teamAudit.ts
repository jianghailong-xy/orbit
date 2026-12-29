import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { TeamAuditCategory, TeamAuditPage } from '@orbit/shared';
import { api } from '../api';

/** An account as GET /accounts lists it: the reader's own, and each team they are in. */
export type AccountRow = { id: string; kind: 'PERSONAL' | 'TEAM'; name: string | null; role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER' };

/** The teams whose audit log the reader may open: an owner's or an admin's (docs/team-design.md §8). */
export const auditedTeamsQuery = () =>
  queryOptions({
    queryKey: ['accounts'] as const,
    queryFn: () => api<AccountRow[]>('/accounts'),
    select: (accounts) => accounts.filter((account) => account.kind === 'TEAM' && (account.role === 'OWNER' || account.role === 'ADMIN')),
  });

/** A team's audit log, newest first, a page at a time. */
export const teamAuditQuery = (teamId: string) =>
  infiniteQueryOptions({
    queryKey: ['team-audit', teamId] as const,
    queryFn: ({ pageParam }) =>
      api<TeamAuditPage>(`/account/audit-log${pageParam ? `?before=${pageParam}` : ''}`, { headers: { 'x-orbit-account': teamId } }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextBefore,
  });

/** What an entry is about, in the words Settings uses. */
export const AUDIT_CATEGORY: Record<TeamAuditCategory, string> = {
  MEMBERS: 'Members',
  RUNNERS: 'Machines',
  PROVIDERS: 'Providers',
  SECRETS: 'Secrets',
  LANDING: 'Landing rules',
  WORK: 'Work',
  CARDS: 'Access',
};

/** The exact moment, which is what a log is read for: "Dec 24, 2026, 14:02". */
export const auditTime = (iso: string): string =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
