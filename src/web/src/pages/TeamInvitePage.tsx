import { useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, clearToken, getToken, logoutSession } from '../api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { refreshAccounts, useSwitchAccount } from '../lib/accountLinks';
import type { Account } from '../lib/accounts';
import { meQuery } from '../lib/queries';
import { unregisterWebPushOnSignOut } from '../lib/webPush';

const TOKEN_KEY = 'orbit_team_invite';
const PATH = '/team-invite';

/**
 * The invitation in the link's `#`, which no server is sent. It is off the address and out of history as soon as it is
 * read, and kept in this tab while its person signs in.
 */
function takeToken(): string | null {
  const token = window.location.hash.slice(1);
  if (token) {
    sessionStorage.setItem(TOKEN_KEY, token);
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }
  return sessionStorage.getItem(TOKEN_KEY);
}
const dropToken = () => sessionStorage.removeItem(TOKEN_KEY);

const toLogin = `/login?next=${encodeURIComponent(PATH)}`;

/** Why it cannot be accepted (board ㉔). Any other refusal is said as it came, and can be tried again. */
const REFUSED: Record<string, { title: string; text: string }> = {
  TEAM_INVITE_OTHER_EMAIL: {
    title: 'This invitation is for another address',
    text: 'It was sent to a different email than the one you are signed in with. Sign in with that address, or ask for a new invitation.',
  },
  TEAM_INVITE_EXPIRED: {
    title: 'This invitation has expired',
    text: 'Invitations last 7 days. Ask an owner or admin of the team for a new one.',
  },
  TEAM_INVITE_NOT_FOUND: {
    title: 'This invitation is no longer valid',
    text: 'It was used or withdrawn. Ask an owner or admin of the team for a new one.',
  },
};

/** Joining a team from the link in an invitation (docs/mocks/team-accounts ㉓㉔). */
export function TeamInvitePage() {
  const [token] = useState(takeToken);
  const navigate = useNavigate();
  const switchTo = useSwitchAccount();
  const signedIn = !!getToken();
  const me = useQuery({ ...meQuery(), enabled: signedIn });
  const join = useMutation({
    mutationFn: async () => {
      const team = await api<Account>('/accounts/invites/accept', { method: 'POST', body: { token } });
      dropToken();
      // Joined, whatever the next read says: the answer itself is enough to open the team.
      await refreshAccounts().catch(() => {});
      return team;
    },
    onSuccess: (team) => switchTo(team),
    onError: (error) => {
      if (error instanceof ApiError && (error.code === 'TEAM_INVITE_EXPIRED' || error.code === 'TEAM_INVITE_NOT_FOUND')) dropToken();
    },
  });
  const leave = () => {
    dropToken();
    navigate('/', { replace: true });
  };
  const signInAsAnother = async () => {
    await unregisterWebPushOnSignOut();
    await logoutSession();
    clearToken();
    window.location.href = toLogin;
  };

  if (!token) {
    return (
      <InviteCard title="Open your invitation again" actions={<Button onClick={leave}>Go to Orbit</Button>}>
        This page needs the link from your invitation email. Open that link again.
      </InviteCard>
    );
  }
  if (!signedIn) {
    return (
      <InviteCard title="Sign in to join the team" actions={<Button variant="primary" onClick={() => navigate(toLogin)}>Sign in</Button>}>
        Use the email address the invitation was sent to. You come back here afterwards.
      </InviteCard>
    );
  }
  const code = join.error instanceof ApiError ? join.error.code : undefined;
  const refused = code ? REFUSED[code] : undefined;
  if (refused) {
    return (
      <InviteCard
        title={refused.title}
        actions={code === 'TEAM_INVITE_OTHER_EMAIL'
          ? <><Button onClick={leave}>Not now</Button><Button variant="primary" onClick={() => void signInAsAnother()}>Use another account</Button></>
          : <Button onClick={leave}>Go to Orbit</Button>}
      >
        {refused.text}
      </InviteCard>
    );
  }
  return (
    <InviteCard
      title="Join a team on Orbit"
      actions={
        <>
          <Button disabled={join.isPending} onClick={leave}>Not now</Button>
          <Button variant="primary" loading={join.isPending} onClick={() => join.mutate()}>Join the team</Button>
        </>
      }
      error={join.isError ? join.error.message : null}
    >
      You are signed in as <b>{me.data?.email ?? '…'}</b>. Joining adds the team beside your own account. Your own work stays yours, and nobody in the team can see it.
    </InviteCard>
  );
}

function InviteCard({ title, children, actions, error = null }: { title: string; children: ReactNode; actions: ReactNode; error?: string | null }) {
  return (
    <main className="invite-page">
      <Card title={title}>
        <p>{children}</p>
        {error && <Alert type="error" title="Couldn’t join the team" description={error} />}
        <div className="waiting-card-actions">{actions}</div>
      </Card>
    </main>
  );
}
