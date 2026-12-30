import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import {
  authMethodsQuery,
  confirmGoogleLink,
  GOOGLE_LINK_VERIFIER_KEY,
  googlePasswordError,
  googleReturnError,
  startGoogleLink,
  startGooglePassword,
  takeGooglePasswordVerifier,
} from '../lib/googleLink';
import { englishTranslator, renderSegments, useLocale } from '../lib/locale';
import { meQuery, type Me, type SignInMethods } from '../lib/queries';
import { useToast } from '../lib/toast';
import { ChangePasswordDialog } from './ChangePasswordDialog';
import { SetPasswordDialog, type GoogleConfirmation } from './SetPasswordDialog';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { useConfirm } from './ui/ConfirmDialog';

export const SIGN_IN_METHODS_TITLE = englishTranslator.t('settings.signInMethods');
export const CONNECT_GOOGLE = englishTranslator.t('settings.connectGoogle');
export const DISCONNECT_GOOGLE = englishTranslator.t('settings.disconnect');
/** The Password row's button; it opens the Change password dialog. */
export const CHANGE_PASSWORD_BUTTON = englishTranslator.t('settings.changeAction');
/** The Password row's button for an account without a password; it goes to Google first (§5.4). */
export const SET_PASSWORD_BUTTON = englishTranslator.t('settings.setPassword');
/** Why Disconnect is off for an account without a password (GOOGLE_UNLINK_WOULD_LOCK_OUT). */
export const GOOGLE_ONLY_WAY_IN = englishTranslator.t('settings.googleOnlyWayInSetPassword');
export const GOOGLE_OFF = englishTranslator.t('settings.googleOff');

/**
 * The profile page's Sign-in methods (docs/google-sign-in-design.md §5.3, §5.4, §8.1): whether the
 * account has a password — and with one, Change, which opens the Change password dialog
 * (docs/mocks/profile-change-password-dialog); without one, Set password, which confirms with Google
 * and then opens the Set password dialog — and the Google account linked to it: Disconnect, or
 * Connect Google. It is also where Google sends a Connect back to (`?google_link_ticket=` or
 * `?google_error=`, §4.2) and a Set password (`?google_password_ticket=` or
 * `?google_password_error=`), so it is mounted whenever the profile page is. The Google row is drawn
 * only where it has something to say: while Google sign-in is on, or for an account Google already
 * concerns — linked, or without a password. An ordinary account on a server without Google sees the
 * Password row alone.
 */
export function SignInMethodsCard({ me }: { me: Me | undefined }) {
  const { t, segments } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const methods = useQuery(authMethodsQuery());
  const [params, setParams] = useSearchParams();
  const [confirm, confirmation] = useConfirm();
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const [changing, setChanging] = useState(false);
  const returned = useRef(false);
  const setButton = useRef<HTMLButtonElement>(null);
  /** Google's confirmation, back from a Set password: the dialog is open while there is one. */
  const [confirmed, setConfirmed] = useState<GoogleConfirmation | null>(null);

  /** Every answer here is the account's sign-in methods; they become what every view shows. */
  const adopt = (signInMethods: SignInMethods) =>
    qc.setQueryData(meQuery().queryKey, (account: Me | undefined) => account && { ...account, signInMethods });

  const connect = useMutation({
    mutationFn: () => startGoogleLink(),
    onError: (e: Error) => message.error(t('settings.googleConnectFailed'), e.message),
  });
  const confirmForPassword = useMutation({
    mutationFn: () => startGooglePassword(),
    onError: (e: Error) => message.error(t('settings.passwordSetFailed'), e.message),
  });
  const finish = useMutation({
    mutationFn: (ticket: string) => confirmGoogleLink(ticket),
    onSuccess: ({ signInMethods }) => {
      adopt(signInMethods);
      message.success(t('settings.googleConnected'), signInMethods.google?.email);
    },
    onError: (e: Error) => message.error(t('settings.googleConnectFailed'), e.message),
  });
  const disconnect = useMutation({
    mutationFn: () => api<{ signInMethods: SignInMethods }>('/auth/google/link', { method: 'DELETE' }),
    onSuccess: ({ signInMethods }) => {
      adopt(signInMethods);
      message.success(t('settings.googleDisconnected'));
    },
  });

  // Back from Google: the ticket or the error is taken out of the address before anything else, so a
  // reload cannot present it again, and handled once.
  const ticket = params.get('google_link_ticket');
  const failed = params.get('google_error');
  const passwordTicket = params.get('google_password_ticket');
  const passwordFailed = params.get('google_password_error');
  useEffect(() => {
    if (returned.current || (ticket === null && failed === null && passwordTicket === null && passwordFailed === null)) return;
    returned.current = true;
    const rest = new URLSearchParams(params);
    rest.delete('google_link_ticket');
    rest.delete('google_error');
    rest.delete('google_password_ticket');
    rest.delete('google_password_error');
    setParams(rest, { replace: true });
    if (ticket !== null) {
      finish.mutate(ticket);
    } else if (failed !== null) {
      sessionStorage.removeItem(GOOGLE_LINK_VERIFIER_KEY);
      message.error(t('settings.googleConnectFailed'), googleReturnError(failed));
    } else {
      const codeVerifier = takeGooglePasswordVerifier();
      if (passwordTicket !== null && codeVerifier) setConfirmed({ ticket: passwordTicket, codeVerifier });
      else message.error(t('settings.passwordSetFailed'), googlePasswordError(passwordFailed ?? 'GOOGLE_FLOW_EXPIRED'));
    }
  }, [ticket, failed, passwordTicket, passwordFailed, params, setParams, finish, message, t]);

  if (!me) return null;
  // A server that predates Google sign-in says nothing: the account has a password and nothing else.
  const signIn = me.signInMethods ?? { password: true, google: null };
  const googleOn = methods.data?.google === true;
  const googleRow = googleOn || signIn.google !== null || !signIn.password;
  const { google } = signIn;
  // Google is what confirms the person, so it has to be on and linked (§5.4); otherwise an administrator sets it.
  const canSetPassword = !signIn.password && googleOn && google !== null;

  const askDisconnect = () =>
    void confirm({
      title: t('settings.disconnectGoogleTitle'),
      description: t('settings.disconnectGoogleDetail', { email: google?.email ?? '' }),
      confirmText: t('settings.disconnect'),
      danger: true,
      onConfirm: () => disconnect.mutateAsync(),
      returnFocus: disconnectButton,
    });

  let action = null;
  let note: string | null = null;
  if (methods.isPending) {
    // Whether Google sign-in is on is not known yet: nothing is offered, and it is not called off.
  } else if (!googleOn) {
    note = t('settings.googleOff');
  } else if (google) {
    if (!signIn.password) note = t('settings.googleOnlyWayInSetPassword');
    action = (
      <Button ref={disconnectButton} disabled={!signIn.password} onClick={askDisconnect}>
        {t('settings.disconnect')}
      </Button>
    );
  } else {
    action = (
      <Button loading={connect.isPending || finish.isPending} onClick={() => connect.mutate()}>
        {t('settings.connectGoogle')}
      </Button>
    );
  }

  return (
    <Card title={t('settings.signInMethods')} className="profile-signin">
      <div className="signin-method" data-method="password">
        <div className="signin-method-text">
          <div className="signin-method-name">{t('settings.passwordLabel')}</div>
          <div className="signin-method-detail">
            {signIn.password
              ? t('settings.passwordSetDetail')
              : canSetPassword
                ? t('settings.passwordNotSetConfirmDetail')
                : t('settings.passwordNotSetDetail')}
          </div>
        </div>
        <div className="signin-method-actions">
          <Badge tone={signIn.password ? 'success' : 'default'}>
            {signIn.password ? t('settings.statusSet') : t('settings.statusNotSet')}
          </Badge>
          {signIn.password && (
            <Button ref={changeButton} onClick={() => setChanging(true)}>
              {t('settings.changeAction')}
            </Button>
          )}
          {canSetPassword && (
            <Button ref={setButton} loading={confirmForPassword.isPending} onClick={() => confirmForPassword.mutate()}>
              {t('settings.setPassword')}
            </Button>
          )}
        </div>
      </div>
      {googleRow && (
        <div className="signin-method" data-method="google">
          <div className="signin-method-text">
            <div className="signin-method-name">Google</div>
            <div className="signin-method-detail">
              {google
                ? renderSegments(segments('settings.googleConnectedAs', { email: google.email }), {
                    0: (c) => <strong>{c}</strong>,
                  })
                : t('settings.notConnected')}
            </div>
            {note && <div className="signin-method-note">{note}</div>}
          </div>
          {action}
        </div>
      )}
      {signIn.password && (
        <ChangePasswordDialog open={changing} onClose={() => setChanging(false)} returnFocus={changeButton} />
      )}
      <SetPasswordDialog
        confirmation={confirmed}
        email={me.email}
        onDone={adopt}
        onClose={() => setConfirmed(null)}
        returnFocus={setButton}
      />
      {confirmation}
    </Card>
  );
}
