import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { LoginEngine } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { CONNECT_OWN_MODEL_HREF } from './ModelOptionName';
import { ENGINE_NAME, RunnerSignIn } from './RunnerSignIn';
import { Button, LinkButton } from './ui/Button';
import { Dialog } from './ui/Dialog';
import './FreeModelCard.css';

export const CONNECT_MODEL_TITLE = 'Connect a model';
export const CONNECT_MODEL_SIGN_IN_GROUP = 'Sign in on this machine';
export const CONNECT_MODEL_KEY_GROUP = 'Or use a key';
/** Antigravity signs in with a Google account rather than a subscription of its own. */
export const CONNECT_MODEL_GOOGLE_META = 'Google account';
export const CONNECT_MODEL_FOOT = 'Account pools and keys you already have are in Settings › Providers.';
export const connectModelFor = (machine: string) => `for ${machine} · your message stays here`;

/**
 * "Connect a model" (board docs/mocks/free-model-trial/04-connect-a-model.png ③): the one place every way to a model
 * leads — the Orbit Cloud banner, the composer's "No model" chip, the free models' menu link. The free-model card's
 * connect step as a dialog: a sign-in on this machine runs here, in place; only Add an API key leaves, in a tab of
 * its own, so the conversation and what is typed in it stay.
 */
export function ConnectModelDialog({
  open,
  onClose,
  runnerId,
  machine,
  signInEngines,
}: {
  open: boolean;
  onClose: () => void;
  runnerId: string;
  /** The machine as its rows name it ("Orbit Cloud", "Build Mac"). */
  machine: string;
  /** The login CLIs installed on it, offered as sign-ins. */
  signInEngines: LoginEngine[];
}) {
  const { t } = useLocale();
  return (
    <Dialog open={open} onClose={onClose} width={440} title={t('sessions.connectModelTitle')} description={t('sessions.connectModelFor', { machine })}>
      <ConnectModelOptions runnerId={runnerId} signInEngines={signInEngines} onDone={onClose} />
    </Dialog>
  );
}

/** Connect a model's options themselves: in the dialog, and drawn inline by first run's model step (board guide-in-ask/05). */
export function ConnectModelOptions({
  runnerId,
  signInEngines,
  onDone,
  onSignedIn,
  actionButtons = false,
}: {
  runnerId: string;
  signInEngines: LoginEngine[];
  /** A sign-in finished, or the person followed the Settings link. */
  onDone?: () => void;
  onSignedIn?: () => void;
  /** Draw each row as text with its own Sign in / Add key button (first run's inline step); the
   *  dialog keeps the plain rows the whole of which is the press. */
  actionButtons?: boolean;
}) {
  const { t } = useLocale();
  const [signingIn, setSigningIn] = useState<LoginEngine | null>(null);
  const close = () => {
    setSigningIn(null);
    onDone?.();
  };
  return (
    <div className="fmc-connect" data-testid="connect-model">
      {signingIn ? (
        <RunnerSignIn
          runnerId={runnerId}
          engine={signingIn}
          onSignedIn={() => {
            onSignedIn?.();
            close();
          }}
          onCancel={() => setSigningIn(null)}
          autoStart
        />
      ) : (
        <>
          {signInEngines.length > 0 && <div className="fmc-group">{t('sessions.connectModelSignInGroup')}</div>}
          {signInEngines.map((engine) =>
            actionButtons ? (
              <div key={engine} className="fmc-option fmc-option--action">
                <span className="fmc-option-text">
                  <b>{ENGINE_NAME[engine]}</b>
                  <span className="fmc-option-meta">{engine === 'antigravity' ? t('sessions.connectModelGoogleMeta') : t('sessions.freeTrialSignInMeta')}</span>
                </span>
                <Button size="small" onClick={() => setSigningIn(engine)}>{t('sessions.connectModelSignIn')}</Button>
              </div>
            ) : (
              <button key={engine} type="button" className="fmc-option" onClick={() => setSigningIn(engine)}>
                <span>{ENGINE_NAME[engine]}</span>
                <span className="fmc-option-meta">{engine === 'antigravity' ? t('sessions.connectModelGoogleMeta') : t('sessions.freeTrialSignInMeta')}</span>
              </button>
            ))}
          <div className="fmc-group">{t('sessions.connectModelKeyGroup')}</div>
          {actionButtons ? (
            <div className="fmc-option fmc-option--action">
              <span className="fmc-option-text">
                <b>{t('sessions.freeTrialAddKey')} ↗</b>
                <span className="fmc-option-meta">{t('sessions.freeTrialAddKeyMeta')}</span>
              </span>
              <LinkButton size="small" href={CONNECT_OWN_MODEL_HREF} target="_blank" rel="noopener">{t('sessions.connectModelAddKey')}</LinkButton>
            </div>
          ) : (
            <a className="fmc-option" href={CONNECT_OWN_MODEL_HREF} target="_blank" rel="noopener">
              <span>{t('sessions.freeTrialAddKey')} ↗</span>
              <span className="fmc-option-meta">{t('sessions.freeTrialAddKeyMeta')}</span>
            </a>
          )}
          <p className="fmc-fine">
            <Link to="/settings/providers" onClick={close}>
              {t('sessions.connectModelFoot')}
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
