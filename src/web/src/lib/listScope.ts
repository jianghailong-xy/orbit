import { useSyncExternalStore } from 'react';
import { useTeam } from './accounts';

/**
 * Whose work a list in a team shows (docs/mocks/team-accounts ⑭⑮): Mine, what I asked for or am in charge of, private
 * or shared, or Team, what its members shared. Every list opens on Mine. The choice lasts as long as the tab is in that
 * team, and a personal account has none to make.
 */
export type ListScope = 'mine' | 'team';
export type ScopedList = 'tasks' | 'projects' | 'sessions' | 'scheduled';

/** The lists showing Team, of the team this tab is in. */
let showingTeam: ReadonlySet<ScopedList> = new Set();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function show(next: ReadonlySet<ScopedList>): void {
  showingTeam = next;
  for (const listener of listeners) listener();
}

export function useListScope(list: ScopedList): [ListScope, (scope: ListScope) => void] {
  const team = useTeam();
  const chosen = useSyncExternalStore(subscribe, () => showingTeam, () => showingTeam);
  return [
    team && chosen.has(list) ? 'team' : 'mine',
    (scope) => {
      const next = new Set(showingTeam);
      if (scope === 'team') next.add(list);
      else next.delete(list);
      show(next);
    },
  ];
}

/** Every list back on Mine: a tab that has just entered an account. */
export const resetListScopes = (): void => show(new Set());

/** A team's Team list beside its Mine list, whose key and address are what they are in an account with one person. */
export const teamKey = (scope: ListScope): ['team'] | [] => (scope === 'team' ? ['team'] : []);
