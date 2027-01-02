import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, getToken } from '../api';
import { AccountMark } from '../components/accounts/AccountMark';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Spinner } from '../components/ui/Spinner';
import { refreshAccounts, useSwitchAccount } from '../lib/accountLinks';
import { roleAtLeast, type Account, type AccountRole } from '../lib/accounts';
import { useLocale } from '../lib/locale';
import { meQuery } from '../lib/queries';
import { WELCOME_PATH } from '../lib/teamSetup';
import { myInvitesQuery } from '../lib/teamAccount';
import { authMethodsQuery, InviteCard, loginFor, signInAsAnother, signupFor, signupLine, takeToken } from './inviteCard';

/** What an invitation is for, as its link alone may say it: the address it was sent to is partly hidden. */
interface InviteView {
  teamName: string;
  invitedBy: string | null;
  role: AccountRole;
  email: string;
  expiresAt: string;
}

const TOKEN_KEY = 'orbit_team_invite';
const PATH = '/team-invite';

const dropToken = () => sessionStorage.removeItem(TOKEN_KEY);

/** Why it cannot be accepted (board ㉔). Any other refusal is said as it came, and can be tried again. */
const REFUSED = {
  TEAM_INVITE_OTHER_EMAIL: {
    title: 'settings.teamJoinRefuseOtherTitle',
    text: 'settings.teamJoinRefuseOtherText',
  },
  TEAM_INVITE_EXPIRED: {
    title: 'settings.teamJoinRefuseExpiredTitle',
    text: 'settings.teamJoinRefuseExpiredText',
  },
  TEAM_INVITE_NOT_FOUND: {
    title: 'settings.teamJoinRefuseNotFoundTitle',
    text: 'settings.teamJoinRefuseNotFoundText',
  },
} as const;

/** Joining a team from the link in an invitation, or from the account menu, which names it by its id (docs/team-onboarding-design.md §5, docs/mocks/team-accounts ㉔). */
export function TeamInvitePage() {
  const { t } = useLocale();
  const [token] = useState(() => takeToken(TOKEN_KEY));
  const id = useSearchParams()[0].get('id');
  const back = id ? `${PATH}?id=${encodeURIComponent(id)}` : PATH;
  const navigate = useNavigate();
  const switchTo = useSwitchAccount();
  const signedIn = !!getToken();
  const me = useQuery({ ...meQuery(), enabled: signedIn });
  const methods = useQuery({ ...authMethodsQuery(), enabled: !signedIn && !!token && !id }).data;
  const invite = useQuery({
    // The token stays out of the key, which a developer's tools list.
    queryKey: ['account', 'invite', id],
    queryFn: async () => {
      if (!id) return api<InviteView>('/accounts/invites/view', { method: 'POST', body: { token } });
      const mine = (await myInvitesQuery().queryFn()).find((each) => each.id === id);
      if (!mine) throw new ApiError('This invitation is no longer valid', 404, 'TEAM_INVITE_NOT_FOUND');
      return mine;
    },
    enabled: id ? signedIn : !!token,
    retry: false,
    // Asked once: joining, or the days running out, is said by the answer to Join.
    staleTime: Infinity,
  });
  const join = useMutation({
    mutationFn: async () => {
      const team = id
        ? await api<Account>(`/accounts/invites/${encodeURIComponent(id)}/accept`, { method: 'POST' })
        : await api<Account>('/accounts/invites/accept', { method: 'POST', body: { token } });
      dropToken();
      // Joined, whatever the next read says: the answer itself is enough to open the team.
      await refreshAccounts().catch(() => {});
      return team;
    },
    onSuccess: (team) => switchTo(team, roleAtLeast(team.role, 'ADMIN') ? '/' : WELCOME_PATH),
  });
  const refusal = join.error ?? invite.error;
  const code = refusal instanceof ApiError ? refusal.code : undefined;
  // Nobody can use it any more, so it is not worth keeping.
  useEffect(() => {
    if (code === 'TEAM_INVITE_EXPIRED' || code === 'TEAM_INVITE_NOT_FOUND') dropToken();
  }, [code]);
  const leave = () => {
    dropToken();
    navigate('/', { replace: true });
  };

  if (id && !signedIn) return <Navigate to={loginFor(back)} replace />;
  if (!token && !id) {
    return (
      <InviteCard title={t('settings.teamJoinAgainTitle')} actions={<Button onClick={leave}>{t('settings.teamAskHome')}</Button>}>
        {t('settings.teamJoinAgainText')}
      </InviteCard>
    );
  }
  const refused = code && code in REFUSED ? REFUSED[code as keyof typeof REFUSED] : undefined;
  if (refused) {
    return (
      <InviteCard
        title={t(refused.title)}
        actions={code === 'TEAM_INVITE_OTHER_EMAIL'
          ? <><Button onClick={leave}>{t('settings.teamJoinNotNow')}</Button><Button variant="primary" onClick={() => void signInAsAnother(back)}>{t('settings.teamJoinOtherAccount')}</Button></>
          : <Button onClick={leave}>{t('settings.teamAskHome')}</Button>}
      >
        {t(refused.text)}
      </InviteCard>
    );
  }
  if (invite.isError) {
    return (
      <InviteCard title={t('settings.teamJoinLoadFailed')} actions={<Button loading={invite.isFetching} onClick={() => void invite.refetch()}>{t('common.retry')}</Button>}>
        {invite.error.message}
      </InviteCard>
    );
  }
  if (!invite.data) return <main className="invite-page"><Spinner aria-busy="true" /></main>;

  const { teamName, invitedBy, role, email } = invite.data;
  return (
    <main className="invite-page">
      <section className="invite-join" aria-labelledby="invite-join-title">
        <AccountMark account={{ kind: 'TEAM', name: teamName }} size={56} />
        <h2 id="invite-join-title">{t('settings.teamJoinTitle', { team: teamName })}</h2>
        <p>{invitedBy && t('settings.teamJoinInvited', { name: invitedBy })} {!signedIn && t('settings.teamJoinWhat')}</p>
        <p>{t(AS_ROLE[role])}</p>
        {signedIn ? (
          <>
            <ul className="invite-facts">
              <li>{t('settings.teamJoinSees')}</li>
              <li>{t('settings.teamJoinDoesNotSee')}</li>
            </ul>
            {join.isError && <Alert type="error" title={t('settings.teamJoinFailed')} description={join.error.message} />}
            <Button variant="primary" size="large" loading={join.isPending} onClick={() => join.mutate()}>{t('settings.teamJoinAction', { team: teamName })}</Button>
            <p className="invite-hint">{t('settings.teamJoinAs', { email: me.data?.email ?? '…' })}</p>
            <div className="invite-others">
              <Button variant="text" size="small" disabled={join.isPending} onClick={() => void signInAsAnother(back)}>{t('settings.teamJoinOtherAccount')}</Button>
              <Button variant="text" size="small" disabled={join.isPending} onClick={leave}>{t('settings.teamJoinNotNow')}</Button>
            </div>
          </>
        ) : (
          <>
            <p>{t('settings.teamJoinAddress', { email })}</p>
            <Button variant="primary" size="large" onClick={() => navigate(loginFor(PATH))}>{t('settings.teamJoinSignIn')}</Button>
            {methods?.emailSignup && (
              <div className="invite-others">
                <Button variant="text" size="small" onClick={() => navigate(signupFor(PATH))}>{t('auth.createAccountLink')}</Button>
              </div>
            )}
            {methods && <p className="invite-hint">{t(signupLine(methods))}</p>}
            <p className="invite-hint">{t('settings.teamJoinOpenAgain')}</p>
          </>
        )}
      </section>
    </main>
  );
}

const AS_ROLE = {
  OWNER: 'settings.teamJoinRoleOwner', ADMIN: 'settings.teamJoinRoleAdmin', MEMBER: 'settings.teamJoinRoleMember', VIEWER: 'settings.teamJoinRoleViewer',
} as const;
