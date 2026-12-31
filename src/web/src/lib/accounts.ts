import { useSyncExternalStore } from 'react';

/**
 * The accounts a person is in, and the one this tab is in (docs/team-design.md §3.1, boards 1 to 3).
 *
 * A person's own account has no mark on it: its addresses are the ones Orbit always had. A team's carry it in front,
 * `/a/<slug>/tasks/<id>`, which is the router's `basename`, so every path the app writes stays as it is and the address
 * bar still says whose page it is. Every request in a team names it (`X-Orbit-Account`, or `account=` where a stream can
 * set no header); one in a person's own account names nothing, as before there were teams.
 */

export type AccountRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

export interface Account {
  id: string;
  kind: 'PERSONAL' | 'TEAM';
  name: string;
  slug: string;
  role: AccountRole;
  memberCount: number;
  /** How many answers wait on this person there. */
  waitingCount: number;
  /** How many people ask to join it, for its owners and admins. */
  joinRequests?: number;
}

/** What waits on this person in an account: its conversations, and the people who ask to join it. */
export const waitingIn = (account: Account): number => account.waitingCount + (account.joinRequests ?? 0);

export const ACCOUNT_HEADER = 'x-orbit-account';

// ── addresses ───────────────────────────────────────────────────────────────────────────────────

/** `/a/acme/tasks/x` read as the team it names and the page inside it; a path with no team in front is all page. */
export function splitAccountPath(pathname: string): { slug: string | null; path: string } {
  const match = /^\/a\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match) return { slug: null, path: pathname };
  let slug = match[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // Not an escape the browser wrote: no team has it, and the page says so.
  }
  return { slug, path: match[2] || '/' };
}

/** What goes in front of an account's addresses: nothing for a person's own. */
export const accountBase = (account: Pick<Account, 'kind' | 'slug'> | null): string =>
  account?.kind === 'TEAM' ? `/a/${encodeURIComponent(account.slug)}` : '';

/** The page this tab is on, without the team in front of it: what the router's own location says. */
export const pagePath = (): string => splitAccountPath(window.location.pathname).path;

// ── the current account ─────────────────────────────────────────────────────────────────────────

interface AccountsState {
  /** Null until they have been read once on this device. */
  accounts: Account[] | null;
  /** The team this tab is in; null in the person's own account. */
  teamId: string | null;
}

let state: AccountsState = { accounts: null, teamId: null };
const listeners = new Set<() => void>();

function set(next: Partial<AccountsState>): void {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Hear the accounts change: a read of them landed, or this tab went to another. Returns the unsubscribe. */
export const onAccountsChange = subscribe;

export const accountsNow = (): Account[] | null => state.accounts;
export const setAccounts = (accounts: Account[] | null): void => set({ accounts });
export const enterAccount = (account: Account | null): void =>
  set({ teamId: account?.kind === 'TEAM' ? account.id : null });

const currentOf = (s: AccountsState): Account | null =>
  s.accounts?.find((account) => (s.teamId ? account.id === s.teamId : account.kind === 'PERSONAL')) ?? null;

/** The account this tab is in, or null while nothing is known of it (a server without accounts, or a failed read). */
export const currentAccount = (): Account | null => currentOf(state);

/** The current account as a request says it: nothing in a person's own. */
export const accountHeaders = (): Record<string, string> => (state.teamId ? { [ACCOUNT_HEADER]: state.teamId } : {});

/** The same for a stream, which can set no header: appended to an address that already has a query. */
export const accountQuery = (): string => (state.teamId ? `&account=${encodeURIComponent(state.teamId)}` : '');

const doubtListeners = new Set<() => void>();
/** Hear that this person may not be in this tab's team any more, which a read of the accounts settles. Returns the unsubscribe. */
export function onTeamInDoubt(listener: () => void): () => void {
  doubtListeners.add(listener);
  return () => {
    doubtListeners.delete(listener);
  };
}
/** Says so of the team this tab is in, if it is in one: the server refused it, or ended its stream, as it does at once
 *  for somebody taken out of it. */
export function doubtTeam(): void {
  if (state.teamId && !leaving) doubtListeners.forEach((listener) => listener());
}

let leaving = false;
/** Whether this person is leaving or deleting this tab's team themselves: they are on their way home, not taken out of it. */
export const leavingNow = (): boolean => leaving;
/** Does that, going home included: the server ends the team's stream before it answers the request. */
export async function leavingTeam<T>(leave: () => Promise<T>): Promise<T> {
  leaving = true;
  try {
    return await leave();
  } finally {
    leaving = false;
  }
}

/** Looks at an answer for that refusal, which names itself: a 404 of anything else is only something not found. */
export async function noteTeamRefusal(res: Response, accountId: string | undefined): Promise<void> {
  if (res.status !== 404 || !accountId || accountId !== state.teamId) return;
  const body = (await res.clone().json().catch(() => null)) as { code?: unknown } | null;
  if (body?.code === 'ACCOUNT_NOT_FOUND' && accountId === state.teamId) doubtTeam();
}

/** A page of the current account as a whole URL, for Copy link. */
export const appUrl = (path: string): string => `${window.location.origin}${inAccount(path)}`;

/** A page of the current account, for an address no router writes: a plain link, a new tab. */
export const inAccount = (path: string): string => `${accountBase(currentAccount())}${path}`;

/**
 * The current account by name, a person's own included, for work that outlives this page (an upload): sent on its every
 * request, it goes on in the account it was started in, whichever one the tab has moved to since.
 */
export function pinnedAccount(): string | null {
  return currentAccount()?.id ?? null;
}
export const pinnedHeaders = (accountId: string | null | undefined): Record<string, string> => (accountId ? { [ACCOUNT_HEADER]: accountId } : {});

const useAccountsState = () => useSyncExternalStore(subscribe, () => state, () => state);

export const useAccounts = (): Account[] => useAccountsState().accounts ?? [];
export const useCurrentAccount = (): Account | null => currentOf(useAccountsState());

/** The team this tab is in, or null in the person's own account. */
export function useTeam(): Account | null {
  const account = useCurrentAccount();
  return account?.kind === 'TEAM' ? account : null;
}

/** Whether this person is in more than one account, and so sees which one they are in. */
export const useSeveralAccounts = (): boolean => useAccounts().length > 1;

// ── what a role may do (apiserver auth/team-role.ts) ────────────────────────────────────────────

const RANK: Record<AccountRole, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };
export const roleAtLeast = (role: AccountRole | undefined, least: AccountRole): boolean => !!role && RANK[role] >= RANK[least];
/** Whether this person may start and change work here: everybody but a team's viewer. */
export function useMayWork(): boolean {
  const team = useTeam();
  return !team || roleAtLeast(team.role, 'MEMBER');
}
/** Whether this person may change what is the account's own, its keys and pools: a team's owners and admins, and anybody at home. */
export function useManagesAccount(): boolean {
  const team = useTeam();
  return !team || roleAtLeast(team.role, 'ADMIN');
}
export const ROLE_LABEL: Record<AccountRole, string> = { OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Member', VIEWER: 'Viewer' };

// ── kept on this device ─────────────────────────────────────────────────────────────────────────

const listKey = (userId: string) => `orbit_accounts:${userId}`;
const lastKey = (userId: string) => `orbit_last_account:${userId}`;

/** The list as this device last read it, so that somebody in no team waits for nothing when Orbit opens. */
export function rememberedAccounts(userId: string): Account[] | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(listKey(userId)) ?? 'null');
    return Array.isArray(kept) && kept.length > 0 ? (kept as Account[]) : null;
  } catch {
    return null;
  }
}

export function rememberAccounts(userId: string, accounts: Account[]): void {
  try {
    localStorage.setItem(listKey(userId), JSON.stringify(accounts));
  } catch {
    // Storage that is full or off: the next opening reads the list again.
  }
}

/** The account used last on this device, which is the one signing in opens. */
export const lastAccountId = (userId: string): string | null => localStorage.getItem(lastKey(userId));
export function rememberLastAccount(userId: string, accountId: string): void {
  try {
    localStorage.setItem(lastKey(userId), accountId);
  } catch {
    // As above.
  }
}

// ── a team's colour ─────────────────────────────────────────────────────────────────────────────

/** Each solid, and the text drawn in its place on a dark background. The same eight, in the same order, on every client. */
const TEAM_COLORS = [
  { solid: '#2563eb', onDark: '#8ab0ff' },
  { solid: '#7c3aed', onDark: '#b79bff' },
  { solid: '#be185d', onDark: '#f58ab5' },
  { solid: '#4d7c0f', onDark: '#a3cf5f' },
  { solid: '#b45309', onDark: '#f0a35e' },
  { solid: '#0369a1', onDark: '#64bdf0' },
  { solid: '#a21caf', onDark: '#e58bee' },
  { solid: '#0f8a7e', onDark: '#4fd1c3' },
] as const;

/** Which of the eight a team has: FNV-1a over the UTF-8 of its trimmed, lower-cased name. */
export function teamColorIndex(name: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(name.trim().toLowerCase())) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash % TEAM_COLORS.length;
}

export const teamColor = (name: string): { solid: string; onDark: string } => TEAM_COLORS[teamColorIndex(name)];
