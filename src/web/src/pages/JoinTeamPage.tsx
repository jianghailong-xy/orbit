import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, getToken } from '../api';
import { AccountMark } from '../components/accounts/AccountMark';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Spinner } from '../components/ui/Spinner';
import { refreshAccounts, useSwitchAccount } from '../lib/accountLinks';
import { roleAtLeast, type Account } from '../lib/accounts';
import { useLocale } from '../lib/locale';
import { meQuery } from '../lib/queries';
import { WELCOME_PATH } from '../lib/teamSetup';
import { authMethodsQuery, InviteCard, loginFor, signInAsAnother, signupFor, signupLine, takeToken } from './inviteCard';

const TOKEN_KEY = 'orbit_team_join';
const PATH = '/join';
/** How often somebody waiting on this page is told whether they are in. */
const ANSWER_EVERY_MS = 15_000;

/** Where this person stands with the link's team: in it, or what came of asking. */
interface Standing {
  account: Account | null;
  request: { id: string; state: 'PENDING' | 'DECLINED'; teamName: string } | null;
}
// The token stays out of the keys, which a developer's tools list.
const STANDING = ['account', 'join', 'mine'] as const;

/** Asking to join a team by its link (docs/team-onboarding-design.md §5). Nobody is in by it: an owner or admin lets them in. */
export function JoinTeamPage() {
  const { t } = useLocale();
  const [token] = useState(() => takeToken(TOKEN_KEY));
  const navigate = useNavigate();
  const client = useQueryClient();
  const switchTo = useSwitchAccount();
  const signedIn = !!getToken();
  const post = <T,>(path: string) => api<T>(path, { method: 'POST', body: { token } });
  const me = useQuery({ ...meQuery(), enabled: signedIn });
  const methods = useQuery({ ...authMethodsQuery(), enabled: !signedIn && !!token }).data;
  const standing = useQuery({
    queryKey: STANDING,
    queryFn: () => post<Standing>('/accounts/join/mine'),
    enabled: signedIn && !!token,
    refetchInterval: (query) => (query.state.data?.request?.state === 'PENDING' ? ANSWER_EVERY_MS : false),
  });
  const stands = standing.data?.account || standing.data?.request;
  const link = useQuery({
    queryKey: ['account', 'join', 'view'],
    queryFn: () => post<{ teamName: string; invitedBy: string | null }>('/accounts/join/view'),
    // Somebody who asked already is told what came of it, whether or not the link still works.
    enabled: !!token && (!signedIn || (standing.isSuccess && !stands)),
    retry: false,
    staleTime: Infinity,
  });
  const ask = useMutation({
    mutationFn: () => post<Standing>('/accounts/join'),
    onSuccess: (now) => client.setQueryData(STANDING, now),
    // In already, or declined: the page says so once it reads that again.
    onError: () => void standing.refetch(),
  });
  const withdraw = useMutation({
    mutationFn: (id: string) => api(`/accounts/join/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSettled: () => standing.refetch(),
  });
  const open = useMutation({
    mutationFn: async (team: Account) => {
      await refreshAccounts().catch(() => {});
      return team;
    },
    onSuccess: (team) => {
      sessionStorage.removeItem(TOKEN_KEY);
      switchTo(team, roleAtLeast(team.role, 'ADMIN') ? '/' : WELCOME_PATH);
    },
  });
  const leave = () => {
    sessionStorage.removeItem(TOKEN_KEY);
    navigate('/', { replace: true });
  };
  const home = <Button onClick={leave}>{t('settings.teamAskHome')}</Button>;

  if (!token) return <InviteCard title={t('settings.teamAskAgainTitle')} actions={home}>{t('settings.teamAskAgainText')}</InviteCard>;
  const gone = [ask.error, link.error].some((error) => error instanceof ApiError && error.code === 'TEAM_LINK_NOT_FOUND');
  if (gone && !stands) return <InviteCard title={t('settings.teamAskGoneTitle')} actions={home}>{t('settings.teamAskGoneText')}</InviteCard>;
  const failed = [standing, link].find((read) => read.isError && read.data === undefined);
  if (failed) {
    return (
      <InviteCard title={t('settings.teamAskLoadFailed')} actions={<Button loading={failed.isFetching} onClick={() => void failed.refetch()}>{t('common.retry')}</Button>}>
        {failed.error!.message}
      </InviteCard>
    );
  }

  const others = (busy: boolean) => (
    <div className="invite-others">
      <Button variant="text" size="small" disabled={busy} onClick={() => void signInAsAnother(PATH)}>{t('settings.teamJoinOtherAccount')}</Button>
      <Button variant="text" size="small" disabled={busy} onClick={leave}>{t('settings.teamJoinNotNow')}</Button>
    </div>
  );
  const account = standing.data?.account;
  if (account) {
    return (
      <Join team={account.name} title={t('settings.teamAskIn', { team: account.name })}>
        <Button variant="primary" size="large" loading={open.isPending} onClick={() => open.mutate(account)}>{t('settings.teamAskOpen', { team: account.name })}</Button>
      </Join>
    );
  }
  const request = standing.data?.request;
  if (request?.state === 'DECLINED') {
    return <InviteCard title={t('settings.teamAskDeclinedTitle', { team: request.teamName })} actions={home}>{t('settings.teamAskDeclinedText')}</InviteCard>;
  }
  if (request) {
    return (
      <Join team={request.teamName} title={t('settings.teamAskedTitle', { team: request.teamName })}>
        <p role="status">{t('settings.teamAskedText')}</p>
        {withdraw.isError && <Alert type="error" title={t('settings.teamAskWithdrawFailed')} description={withdraw.error.message} />}
        <Button size="large" onClick={leave}>{t('settings.teamAskHome')}</Button>
        <p className="invite-hint">{t('settings.teamJoinAs', { email: me.data?.email ?? '…' })}</p>
        <div className="invite-others">
          <Button variant="text" size="small" loading={withdraw.isPending} onClick={() => withdraw.mutate(request.id)}>{t('settings.teamAskWithdraw')}</Button>
        </div>
      </Join>
    );
  }
  if (!link.data) return <main className="invite-page"><Spinner aria-busy="true" /></main>;

  const { teamName, invitedBy } = link.data;
  return (
    <Join team={teamName} title={t(signedIn ? 'settings.teamAskTitle' : 'settings.teamJoinTitle', { team: teamName })}>
      <p>{invitedBy && t('settings.teamJoinInvited', { name: invitedBy })} {!signedIn && t('settings.teamJoinWhat')}</p>
      <p>{t('settings.teamAskHow')}</p>
      {signedIn ? (
        <>
          <ul className="invite-facts">
            <li>{t('settings.teamJoinSees')}</li>
            <li>{t('settings.teamJoinDoesNotSee')}</li>
          </ul>
          {ask.isError && <Alert type="error" title={t('settings.teamAskFailed')} description={ask.error.message} />}
          <Button variant="primary" size="large" loading={ask.isPending} onClick={() => ask.mutate()}>{t('settings.teamAskAction')}</Button>
          <p className="invite-hint">{t('settings.teamJoinAs', { email: me.data?.email ?? '…' })}</p>
          {others(ask.isPending)}
        </>
      ) : (
        <>
          <Button variant="primary" size="large" onClick={() => navigate(loginFor(PATH))}>{t('settings.teamAskSignIn')}</Button>
          {methods?.emailSignup && (
            <div className="invite-others">
              <Button variant="text" size="small" onClick={() => navigate(signupFor(PATH))}>{t('auth.createAccountLink')}</Button>
            </div>
          )}
          {methods && <p className="invite-hint">{t(signupLine(methods))}</p>}
          <p className="invite-hint">{t('settings.teamAskOpenAgain')}</p>
        </>
      )}
    </Join>
  );
}

function Join({ team, title, children }: { team: string; title: string; children: ReactNode }) {
  return (
    <main className="invite-page">
      <section className="invite-join" aria-labelledby="invite-join-title">
        <AccountMark account={{ kind: 'TEAM', name: team }} size={56} />
        <h2 id="invite-join-title">{title}</h2>
        {children}
      </section>
    </main>
  );
}
