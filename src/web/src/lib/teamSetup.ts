import { useQuery } from '@tanstack/react-query';
import { api, type SessionListItem } from '../api';
import { roleAtLeast, useTeam, type Account } from './accounts';
import { workspacesQuery } from './queries';
import { taskPagePath, type TaskPage } from './taskPages';
import type { WorkAccess } from './teamAccount';
import { firstOpenableWorkspace, type OrderableWorkspace } from './workspaceOrder';

/** What a new team still needs, and what its members shared (docs/team-onboarding-design.md §3, §5). */

export const GET_STARTED_PATH = '/get-started';
export const WELCOME_PATH = '/welcome';
export const INVITE_PATH = '/invite';
export const NEW_TEAM_PATH = '/teams/new';

export type SharedItem = WorkAccess & { id: string; title?: string | null };
export interface SharedWork {
  sessions: SharedItem[];
  projects: SharedItem[];
  tasks: SharedItem[];
}

const sharedSessions = (limit: number) => api<SessionListItem[]>(`/sessions?view=all&limit=${limit}&scope=team`);
const sharedProjects = () => api<SharedItem[]>('/projects?scope=team');
const sharedTasks = (limit: number) => api<TaskPage<SharedItem>>(taskPagePath({ limit, scope: 'team' })).then((page) => page.items);

/** The newest of what the members shared, `limit` of each kind. */
export const sharedWorkQuery = (limit: number) => ({
  queryKey: ['account', 'shared-work', limit] as const,
  meta: { entities: ['session', 'project', 'task'] },
  queryFn: async (): Promise<SharedWork> => {
    const [sessions, projects, tasks] = await Promise.all([sharedSessions(limit), sharedProjects(), sharedTasks(limit)]);
    return { sessions, projects: projects.slice(0, limit), tasks };
  },
});

/** Whether anything at all is shared: asked a kind at a time, so a team at work answers with its first. */
const anySharedQuery = () => ({
  queryKey: ['account', 'any-shared'] as const,
  meta: { entities: ['session', 'project', 'task'] },
  queryFn: async () => (await sharedSessions(1)).length > 0 || (await sharedTasks(1)).length > 0 || (await sharedProjects()).length > 0,
});

export interface TeamSetup {
  team: Account;
  people: boolean;
  /** Its first workspace, where a session can start. */
  workspace: (OrderableWorkspace & { name?: string }) | undefined;
  shared: boolean;
  /** Whether a line of Get started is known to be open. False while that is still being read. */
  unfinished: boolean;
}

/** How far the team on screen is set up, for the owners and admins who can finish it: null for anybody else. */
export function useTeamSetup(): TeamSetup | null {
  const current = useTeam();
  const team = current && roleAtLeast(current.role, 'ADMIN') ? current : null;
  const workspaces = useQuery({ ...workspacesQuery(), enabled: !!team });
  // Work once shared is the end of the line, so a team at work is not asked again.
  const shared = useQuery({ ...anySharedQuery(), enabled: (query) => !!team && query.state.data !== true });
  if (!team) return null;
  const workspace = workspaces.data && firstOpenableWorkspace(workspaces.data);
  const people = team.memberCount > 1;
  return {
    team,
    people,
    workspace,
    shared: shared.data === true,
    unfinished: !people || (workspaces.isSuccess && !workspace) || shared.data === false,
  };
}
