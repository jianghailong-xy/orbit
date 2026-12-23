import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import {
  authMethodsQuery,
  confirmGoogleLink,
  GOOGLE_LINK_VERIFIER_KEY,
  googleReturnError,
  startGoogleLink,
} from '../lib/googleLink';
import { meQuery, type Me, type SignInMethods } from '../lib/queries';
import { useToast } from '../lib/toast';
import { finishWechat, startWechat } from '../lib/wechat';
import { ChangePasswordDialog } from './ChangePasswordDialog';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { useConfirm } from './ui/ConfirmDialog';

export const SIGN_IN_METHODS_TITLE = 'Sign-in methods';
export const CONNECT_GOOGLE = 'Connect Google';
export const DISCONNECT_GOOGLE = 'Disconnect';
/** The Password row's button; it opens the Change password dialog. */
export const CHANGE_PASSWORD_BUTTON = 'Change';
/** Why Disconnect is off for an account without a password (GOOGLE_UNLINK_WOULD_LOCK_OUT). */
export const GOOGLE_ONLY_WAY_IN = 'Google is the only way you sign in. Ask an administrator to set a password before disconnecting it.';
export const GOOGLE_OFF = 'Google sign-in is turned off on this server.';

/**
 * The profile page's Sign-in methods (docs/google-sign-in-design.md §5.3, §5.4, §8.1): whether the
 * account has a password — and with one, Change, which opens the Change password dialog
 * (docs/mocks/profile-change-password-dialog) — and the Google account linked to it: Disconnect, or
 * Connect Google. It is also where Google sends a Connect back to (`?google_link_ticket=` or
 * `?google_error=`, §4.2), so it is mounted whenever the profile page is. The Google row is drawn only
 * where it has something to say: while Google sign-in is on, or for an account Google already
 * concerns — linked, or without a password. An ordinary account on a server without Google sees the
 * Password row alone.
 */
export function SignInMethodsCard({ me }: { me: Me | undefined }) {
  const message = useToast();
  const qc = useQueryClient();
  const methods = useQuery(authMethodsQuery());
  const [params, setParams] = useSearchParams();
  const [confirm, confirmation] = useConfirm();
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const wechatButton = useRef<HTMLButtonElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const [changing, setChanging] = useState(false);
  const returned = useRef(false);

  /** Every answer here is the account's sign-in methods; they become what every view shows. */
  const adopt = (signInMethods: SignInMethods) =>
    qc.setQueryData(meQuery().queryKey, (account: Me | undefined) => account && { ...account, signInMethods });

  const connect = useMutation({
    mutationFn: () => startGoogleLink(),
    onError: (e: Error) => message.error("Couldn't connect Google", e.message),
  });
  const finish = useMutation({
    mutationFn: (ticket: string) => confirmGoogleLink(ticket),
    onSuccess: ({ signInMethods }) => {
      adopt(signInMethods);
      message.success('Google connected', signInMethods.google?.email);
    },
    onError: (e: Error) => message.error("Couldn't connect Google", e.message),
  });
  const disconnect = useMutation({
    mutationFn: () => api<{ signInMethods: SignInMethods }>('/auth/google/link', { method: 'DELETE' }),
    onSuccess: ({ signInMethods }) => {
      adopt(signInMethods);
      message.success('Google disconnected');
    },
  });

  const wechat = useMutation({
    mutationFn: async (action: 'connect' | 'disconnect' | { ticket: string | null; failure: string | null }) => {
      if (action === 'connect') return startWechat(true);
      const { signInMethods } = action === 'disconnect'
        ? await api<{ signInMethods: SignInMethods }>('/auth/wechat/link', { method: 'DELETE' })
        : (await finishWechat<{ signInMethods: SignInMethods }>(action.failure === null ? action.ticket : null, true)).result;
      // The profile read started on return can still be in flight.
      await qc.cancelQueries({ queryKey: meQuery().queryKey });
      adopt(signInMethods);
      if (!qc.getQueryData(meQuery().queryKey)) await qc.invalidateQueries({ queryKey: meQuery().queryKey });
      message.success(action === 'disconnect' ? 'WeChat disconnected' : 'WeChat connected');
    },
    onError: (e: Error, action) => {
      if (action === 'disconnect') return; // The confirmation dialog shows its own error.
      message.error("Couldn't connect WeChat", action !== 'connect' && action.failure === 'failed'
        ? 'WeChat could not verify this connection. Try again.'
        : e.message);
    },
  });

  // Remove the return parameters once, before spending the ticket.
  const ticket = params.get('google_link_ticket');
  const failed = params.get('google_error');
  useEffect(() => {
    const fromWechat = params.has('wechat_ticket') || params.has('wechat_error');
    if (returned.current || (!fromWechat && ticket === null && failed === null)) return;
    returned.current = true;
    const rest = new URLSearchParams(params);
    rest.delete('google_link_ticket');
    rest.delete('google_error');
    rest.delete('wechat_ticket');
    rest.delete('wechat_error');
    setParams(rest, { replace: true });
    if (fromWechat) {
      wechat.mutate({ ticket: params.get('wechat_ticket'), failure: params.get('wechat_error') });
    } else if (ticket !== null) {
      finish.mutate(ticket);
    } else {
      sessionStorage.removeItem(GOOGLE_LINK_VERIFIER_KEY);
      message.error("Couldn't connect Google", googleReturnError(failed!));
    }
  }, [ticket, failed, params, setParams, finish, wechat, message]);

  if (!me) return null;
  // A server that predates Google sign-in says nothing: the account has a password and nothing else.
  const signIn = me.signInMethods ?? { password: true, google: null };
  const googleOn = methods.data?.google === true;
  const googleRow = googleOn || signIn.google !== null || (!signIn.password && !signIn.wechat && !signIn.apple);
  const wechatOnly = signIn.wechat && !(signIn.password && me.email) && !signIn.google && !signIn.apple;
  const { google } = signIn;

  const askDisconnect = () =>
    void confirm({
      title: 'Disconnect Google?',
      description: `You won't be able to sign in with ${google?.email} any more. You can connect it again later.`,
      confirmText: DISCONNECT_GOOGLE,
      danger: true,
      onConfirm: () => disconnect.mutateAsync(),
      returnFocus: disconnectButton,
    });

  let action = null;
  let note: string | null = null;
  if (methods.isPending) {
    // Whether Google sign-in is on is not known yet: nothing is offered, and it is not called off.
  } else if (!googleOn) {
    note = GOOGLE_OFF;
  } else if (google) {
    if (!signIn.password || !me.email) note = signIn.wechat
      ? 'You need an email and password to disconnect Google.'
      : GOOGLE_ONLY_WAY_IN;
    action = (
      <Button ref={disconnectButton} disabled={!signIn.password || !me.email} onClick={askDisconnect}>
        {DISCONNECT_GOOGLE}
      </Button>
    );
  } else {
    action = (
      <Button loading={connect.isPending || finish.isPending} onClick={() => connect.mutate()}>
        {CONNECT_GOOGLE}
      </Button>
    );
  }

  return (
    <Card title={SIGN_IN_METHODS_TITLE} className="profile-signin">
      <div className="signin-method" data-method="password">
        <div className="signin-method-text">
          <div className="signin-method-name">Password</div>
          <div className="signin-method-detail">
            {signIn.password && me.email
              ? 'You can sign in with your email and password.'
              : signIn.wechat
                ? 'You can sign in with WeChat on orbitd.work.'
                : signIn.apple
                  ? 'You can sign in with Apple.'
                  : 'No password is set: you sign in with Google. An administrator can set one for you.'}
          </div>
        </div>
        <div className="signin-method-actions">
          <Badge tone={signIn.password ? 'success' : 'default'}>{signIn.password ? 'Set' : 'Not set'}</Badge>
          {signIn.password && (
            <Button ref={changeButton} onClick={() => setChanging(true)}>
              {CHANGE_PASSWORD_BUTTON}
            </Button>
          )}
        </div>
      </div>
      {methods.data?.wechatLink && (
        <div className="signin-method" data-method="wechat">
          <div className="signin-method-text">
            <div className="signin-method-name">WeChat</div>
            <div className="signin-method-detail">
              {signIn.wechat ? 'Connected. Sign in on orbitd.work.' : 'Use this account and its workspaces on orbitd.work.'}
            </div>
            {wechatOnly && <div className="signin-method-note">Connect another sign-in method before disconnecting WeChat.</div>}
          </div>
          <Button ref={wechatButton} loading={wechat.isPending} disabled={wechatOnly} onClick={() => {
            if (!signIn.wechat) return wechat.mutate('connect');
            void confirm({
              title: 'Disconnect WeChat?',
              description: 'You will need another sign-in method to access this account.',
              confirmText: 'Disconnect',
              danger: true,
              onConfirm: () => wechat.mutateAsync('disconnect'),
              returnFocus: wechatButton,
            });
          }}>
            {signIn.wechat ? 'Disconnect' : 'Connect WeChat'}
          </Button>
        </div>
      )}
      {googleRow && (
        <div className="signin-method" data-method="google">
          <div className="signin-method-text">
            <div className="signin-method-name">Google</div>
            <div className="signin-method-detail">
              {google ? (
                <>
                  Connected as <strong>{google.email}</strong>
                </>
              ) : (
                'Not connected'
              )}
            </div>
            {note && <div className="signin-method-note">{note}</div>}
          </div>
          {action}
        </div>
      )}
      {signIn.password && (
        <ChangePasswordDialog open={changing} onClose={() => setChanging(false)} returnFocus={changeButton} />
      )}
      {confirmation}
    </Card>
  );
}
