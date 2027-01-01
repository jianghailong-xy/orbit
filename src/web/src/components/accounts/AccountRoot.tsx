import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { ApiError, getToken, tokenUserId } from '../../api';
import { bootSplashMode } from '../../lib/bootScope';
import { servesPublicHome } from '../../lib/publicHome';
import { setBootProgress } from '../BootGate';
import { accountHolding, SwitchAccountProvider, itemRead, refreshAccounts, type SwitchAccount } from '../../lib/accountLinks';
import {
  accountBase, accountsNow, currentAccount, enterAccount, lastAccountId, leavingNow, onAccountsChange, onTeamInDoubt,
  rememberedAccounts, rememberLastAccount, setAccounts, splitAccountPath, type Account,
} from '../../lib/accounts';
import { resetListScopes } from '../../lib/listScope';
import { closeLandingPanel } from '../../lib/landingPanel';
import { createAppQueryClient } from '../../lib/queryClient';
import { resetSettingsReturn } from '../../lib/settingsReturn';
import { useToast } from '../../lib/toast';
import { NotInTeamPage } from './NotInTeamPage';

/** How often the counts of the other accounts are read again. Only for a person in more than one. */
const COUNTS_EVERY_MS = 60_000;
/** The least time between two reads of the accounts that a team in doubt asks for, however many requests are refused. */
const DOUBT_READ_EVERY_MS = 5_000;
/** How long a team's address waits to ask again when the server did not say which accounts there are. */
const ASK_AGAIN_MS = 3_000;

type Place = { kind: 'finding' } | { kind: 'open'; account: Account | null } | { kind: 'no-team'; slug: string };

const ownOf = (accounts: Account[]) => accounts.find((account) => account.kind === 'PERSONAL') ?? null;
const bySlug = (accounts: Account[], slug: string) => accounts.find((account) => account.kind === 'TEAM' && account.slug === slug);

/** Whether the browser entry on screen was opened by this app before: the router numbers each one it has drawn. A page
 *  of a person's own account reloaded, or gone back to, is then known to be that and is not looked for again. */
const openedBefore = () => typeof (window.history.state as { idx?: number } | null)?.idx === 'number';

/** Where the address on screen is, when that can be said without asking the server. */
function placeNow(): Place {
  if (!getToken()) return { kind: 'open', account: null };
  const accounts = accountsNow();
  const { slug, path } = splitAccountPath(window.location.pathname);
  if (!accounts) return { kind: 'finding' };
  if (slug) {
    const team = bySlug(accounts, slug);
    return team ? { kind: 'open', account: team } : { kind: 'finding' };
  }
  if (accounts.length > 1 && !openedBefore() && (path === '/' || itemRead(path))) return { kind: 'finding' };
  return { kind: 'open', account: ownOf(accounts) };
}

/** The same, asking what has to be asked: the accounts themselves, a team joined elsewhere, or which account an item is in.
 *  Null when a team's address could not be placed, because no server answered. */
async function findPlace(): Promise<{ place: Place; moved: boolean } | null> {
  const { slug, path } = splitAccountPath(window.location.pathname);
  let accounts = accountsNow();
  let unanswered = false;
  if (!accounts || (slug && !bySlug(accounts, slug))) {
    accounts = await refreshAccounts().catch((error: unknown) => {
      unanswered = !(error instanceof ApiError && error.status < 500);
      return null;
    });
  }
  // Whether they are in this team is not known, so nothing is said of it.
  if (slug && unanswered) return null;
  // A server with no accounts, or one that did not answer: Orbit as it is without teams.
  if (!accounts) return { place: slug ? { kind: 'no-team', slug } : { kind: 'open', account: null }, moved: false };
  if (slug) {
    const team = bySlug(accounts, slug);
    return { place: team ? { kind: 'open', account: team } : { kind: 'no-team', slug }, moved: false };
  }
  const own = ownOf(accounts);
  if (accounts.length === 1 || openedBefore()) return { place: { kind: 'open', account: own }, moved: false };
  if (path === '/') {
    const userId = tokenUserId();
    const last = userId ? lastAccountId(userId) : null;
    return { place: { kind: 'open', account: accounts.find((account) => account.id === last) ?? own }, moved: false };
  }
  const holder = await accountHolding(path, accounts);
  return { place: { kind: 'open', account: holder ?? own }, moved: holder?.kind === 'TEAM' };
}

/**
 * Around the whole app: which account this tab is in, read from its address. Everything inside is that account's own:
 * its router, whose addresses start with the team's, and its own cache of what was read, kept while the tab is open so
 * that going back to an account shows it at once. Changing account draws the app afresh, with no reload.
 */
export function AccountRoot({ children }: { children: (opening: boolean) => ReactNode }) {
  const [place, setPlace] = useState<Place>(() => {
    const userId = tokenUserId();
    if (userId) {
      const kept = rememberedAccounts(userId);
      if (kept) setAccounts(kept);
    }
    const first = placeNow();
    if (first.kind === 'open') enterAccount(first.account);
    return first;
  });
  // The first account opens behind the splash (BootGate); one switched to does not bring it back.
  const [opening, setOpening] = useState(true);
  const message = useToast();
  const [clients] = useState(() => new Map<string, QueryClient>());

  const open = useCallback((account: Account | null) => {
    enterAccount(account);
    // Where Settings goes back to is an address in the account left behind.
    resetSettingsReturn();
    resetListScopes();
    closeLandingPanel();
    setPlace({ kind: 'open', account });
  }, []);

  const switchTo = useCallback<SwitchAccount>((account, path = '/', { say = false } = {}) => {
    window.history.pushState(null, '', `${accountBase(account)}${path}`);
    setOpening(false);
    open(account);
    if (say) message.success(`Switched to ${account.kind === 'TEAM' ? account.name : 'Personal'}`);
  }, [open, message]);

  // While resolving which account owns this URL (before BootGate mounts), ensure the splash progress bar is shown
  // and visibly steps past the static 8% HTML baseline.
  useLayoutEffect(() => {
    if (!opening || place.kind !== 'finding') return;
    const mode = bootSplashMode(window.location.pathname, {
      signedIn: !!getToken(),
      publicHome: servesPublicHome(),
    });
    if (mode) {
      document.documentElement.setAttribute('data-boot', mode);
      setBootProgress(16);
    }
  }, [opening, place.kind]);

  // The address on screen has to be asked about.
  useEffect(() => {
    if (place.kind !== 'finding') return;
    let dropped = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const find = () => void findPlace().then((answer) => {
      if (dropped) return;
      if (!answer) {
        again = setTimeout(find, ASK_AGAIN_MS);
        return;
      }
      const { place: found, moved } = answer;
      if (found.kind !== 'open') {
        setPlace(found);
        return;
      }
      const { slug, path } = splitAccountPath(window.location.pathname);
      if (!slug && found.account?.kind === 'TEAM') {
        window.history.replaceState(null, '', `${accountBase(found.account)}${path === '/' ? '' : path}${window.location.search}${window.location.hash}`);
      }
      open(found.account);
      if (moved) message.success(`Switched to ${found.account!.name}`);
    });
    find();
    return () => {
      dropped = true;
      clearTimeout(again);
    };
  }, [place, open, message]);

  // Back and Forward can cross from one account's page to another's.
  useEffect(() => {
    const onPop = () => {
      const next = placeNow();
      if (place.kind === 'open' && next.kind === 'open' && next.account?.id === currentAccount()?.id) return;
      setOpening(false);
      if (next.kind === 'open') open(next.account);
      else setPlace(next);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open, place.kind]);

  const account = place.kind === 'open' ? place.account : null;
  const accountId = account?.id;
  useEffect(() => {
    const userId = tokenUserId();
    if (userId && accountId) rememberLastAccount(userId, accountId);
  }, [accountId]);

  // Taken out of a team, or the team deleted: whichever read of the accounts says so, the page goes, and with it what was
  // read of the team. The team on screen is forgotten once its page is gone, which would read it again until then.
  useEffect(() => {
    const follow = () => {
      const accounts = accountsNow();
      if (!accounts) return false;
      const gone = (id: string) => !accounts.some((each) => each.id === id);
      for (const [id, client] of clients) {
        if (id === 'own' || id === accountId || !gone(id)) continue;
        client.clear();
        clients.delete(id);
      }
      return account?.kind === 'TEAM' && gone(account.id);
    };
    follow();
    return onAccountsChange(() => {
      if (follow() && !leavingNow()) setPlace({ kind: 'no-team', slug: account!.slug });
    });
  }, [account, accountId, clients]);

  // What this device kept is read again once, so a team joined or left on another shows here; from then on only a
  // person in more than one account has counts to keep fresh.
  useEffect(() => {
    if (place.kind !== 'open' || !getToken()) return;
    let reading = false;
    const readNow = () => {
      reading = true;
      // A read that fails leaves the list as it was, and the next one tries again.
      void refreshAccounts().catch(() => {}).finally(() => { reading = false; });
    };
    const read = () => {
      if (!document.hidden) readNow();
    };
    // Everything a page reads is refused together, and one read of the accounts answers all of it.
    let doubtedAt = -Infinity;
    const stopHearing = onTeamInDoubt(() => {
      if (reading || Date.now() - doubtedAt < DOUBT_READ_EVERY_MS) return;
      doubtedAt = Date.now();
      readNow();
    });
    read();
    const timer = setInterval(() => {
      if ((accountsNow()?.length ?? 0) > 1) read();
    }, COUNTS_EVERY_MS);
    const onVisible = () => {
      if (!document.hidden && (accountsNow()?.length ?? 0) > 1) read();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopHearing();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [place.kind, accountId]);

  if (place.kind === 'finding') return null;
  if (place.kind === 'no-team') return <NotInTeamPage slug={place.slug} />;

  const key = accountId ?? 'own';
  let client = clients.get(key);
  if (!client) clients.set(key, client = createAppQueryClient());
  return (
    <SwitchAccountProvider value={switchTo}>
      <QueryClientProvider key={key} client={client}>
        <BrowserRouter basename={accountBase(account) || undefined}>{children(opening)}</BrowserRouter>
      </QueryClientProvider>
    </SwitchAccountProvider>
  );
}
