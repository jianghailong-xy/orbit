import { createContext, useContext, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, tokenUserId } from '../api';
import { ACCOUNT_HEADER, accountsNow, currentAccount, pinnedHeaders, rememberAccounts, setAccounts, splitAccountPath, useAccounts, useCurrentAccount, type Account } from './accounts';

let readsStarted = 0;
let readKept = 0;

/**
 * Reads the accounts and keeps them, on screen and on this device. Asked in the person's own account (its id is theirs),
 * whichever one the tab is in: asked in a team they were taken out of, it would be refused like everything else there.
 */
export async function refreshAccounts(): Promise<Account[]> {
  const userId = tokenUserId();
  const read = ++readsStarted;
  const accounts = await api<Account[]>('/accounts', { headers: pinnedHeaders(userId) });
  // A later read has landed already, and this older answer may name a team left since.
  if (read < readKept) return accounts;
  readKept = read;
  // Signed out, or in as somebody else, while it was read: it is not this person's list.
  if (userId && userId === tokenUserId()) {
    rememberAccounts(userId, accounts);
    setAccounts(accounts);
  }
  return accounts;
}

/** The pages an id is opened on, and the read that says whether an account has it. */
const ITEM_READS: Record<string, string> = {
  sessions: '/sessions',
  tasks: '/tasks',
  projects: '/projects',
  lists: '/task-lists',
  workspaces: '/workspaces',
  agents: '/workspaces',
};

export function itemRead(path: string): string | null {
  const [, page, id] = path.split('/');
  return page && id && Object.hasOwn(ITEM_READS, page) && id !== 'none' ? `${ITEM_READS[page]}/${encodeURIComponent(id)}` : null;
}

/** The account that has what an address without a team in front opens: the first of these that can read it. */
export async function accountHolding(path: string, accounts: Account[]): Promise<Account | null> {
  const read = itemRead(path);
  if (!read) return null;
  const found = await Promise.all(accounts.map((account) =>
    api(read, { headers: { [ACCOUNT_HEADER]: account.id } }).then(() => account, () => null)));
  return found.find((account) => account !== null) ?? null;
}

/** Every account of this person's, the one on screen first: the order a link pressed here is looked for in. */
const hereFirst = (): Account[] => {
  const here = currentAccount();
  return [...(accountsNow() ?? [])].sort((a, b) => Number(b.id === here?.id) - Number(a.id === here?.id));
};

/** The other account a page pressed here belongs to, or null when it is this one's, or nobody's. */
export async function otherAccountHolding(path: string): Promise<Account | null> {
  const holder = await accountHolding(path, hereFirst());
  return holder && holder.id !== currentAccount()?.id ? holder : null;
}

/** Go to an account, on its home page or the page named; `say` tells the person, who pressed a link and not the switcher. */
export type SwitchAccount = (account: Account, path?: string, options?: { say?: boolean }) => void;
const SwitchAccountContext = createContext<SwitchAccount>(() => undefined);
export const useSwitchAccount = (): SwitchAccount => useContext(SwitchAccountContext);
export const SwitchAccountProvider = SwitchAccountContext.Provider;

/**
 * What pressing a link somebody wrote does for a person in more than one account (board ⑤ of the rules: a link switches
 * to the item's account first, then opens it). One that names another team goes there; one that names no account is
 * looked for, this account first. Null when the link is this account's own and there is nothing to work out.
 */
export function useAccountLink(): (route: string) => { to: string; onClick?: (event: MouseEvent<HTMLAnchorElement>) => void } {
  const switchTo = useSwitchAccount();
  const navigate = useNavigate();
  const accounts = useAccounts();
  const here = useCurrentAccount();
  return (route) => {
    const at = route.search(/[?#]/);
    const [pathname, rest] = at < 0 ? [route, ''] : [route.slice(0, at), route.slice(at)];
    const { slug, path } = splitAccountPath(pathname);
    if (slug && here?.kind === 'TEAM' && here.slug === slug) return { to: path + rest };
    const plain = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (slug) {
      const team = accounts.find((account) => account.kind === 'TEAM' && account.slug === slug);
      return {
        to: route,
        onClick: (event) => {
          if (!plain(event)) return;
          event.preventDefault();
          // Not a team this device knows of: loaded whole, the address says what it is.
          if (team) switchTo(team, path + rest, { say: true });
          else window.location.assign(route);
        },
      };
    }
    if (accounts.length < 2 || !itemRead(path)) return { to: route };
    return {
      to: route,
      onClick: (event) => {
        if (!plain(event)) return;
        event.preventDefault();
        void otherAccountHolding(path).then((other) => {
          if (other) switchTo(other, route, { say: true });
          else navigate(route);
        });
      },
    };
  };
}
