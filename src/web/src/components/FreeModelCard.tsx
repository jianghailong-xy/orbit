import { useRef, useState } from 'react';
import type { LoginEngine, OpenCodeFreeModel, OrbitModel } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import {
  freeModelVendor,
} from '../lib/freeModelTrial';
import { ORBIT_MODELS_FREE_USE } from '../lib/orbitModels';
import { ENGINE_NAME, RunnerSignIn } from './RunnerSignIn';
import { Button } from './ui/Button';
import { inAccount, useManagesAccount } from '../lib/accounts';
import './FreeModelCard.css';

/**
 * The one-tap card (docs/mocks/free-model-trial/01-one-tap-card): under a first message held because no model is
 * connected, in the conversation rather than a pop-up. It names the free model and says where the code goes before
 * anything is sent. "Use the free model" is the one press that accepts the trial and sends the held message;
 * "Connect your own" turns the same card into the connect options, with the message still held.
 */
export function FreeModelCard({
  model,
  runnerId,
  signInEngines,
  onUse,
  onSignedIn,
  onConnecting,
}: {
  model: OpenCodeFreeModel;
  runnerId: string;
  /** The login engines installed on this machine, offered as sign-ins. */
  signInEngines: LoginEngine[];
  onUse: () => void;
  /** A sign-in from the card worked: the held message runs on that engine. */
  onSignedIn: (engine: LoginEngine) => void;
  /** The card shows the connect options (true) or the free model (false). */
  onConnecting?: (connecting: boolean) => void;
}) {
  const { t } = useLocale();
  const [connecting, setConnectingState] = useState(false);
  const setConnecting = (next: boolean) => {
    setConnectingState(next);
    onConnecting?.(next);
  };

  const vendor = freeModelVendor(model.id);
  const where = vendor ? t('sessions.freeTrialWhereVendor', { vendor }) : t('sessions.freeTrialWhereOther');
  const keptKey = model.dataPolicy === 'NONE'
    ? 'sessions.freeTrialKeptNone'
    : model.dataPolicy === 'MAY_TRAIN'
      ? 'sessions.freeTrialKeptMayTrain'
      : 'sessions.freeTrialKeptRetained';
  const policyLine = `${where} ${t(keptKey)} ${t('sessions.freeTrialCaveat')}`;

  if (!connecting) {
    return (
      <div className="fmc" data-step="offer">
        <div className="fmc-title">{t('sessions.freeTrialCardTitle')}</div>
        <p className="fmc-body">
          {t('sessions.freeTrialTryModel', { model: model.label })}
        </p>
        <p className="fmc-fine">{policyLine}</p>
        <div className="fmc-buttons">
          <Button variant="primary" onClick={onUse}>
            {t('sessions.freeTrialUse')}
          </Button>
          <Button onClick={() => setConnecting(true)}>
            {t('sessions.freeTrialConnect')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <ConnectStep
      runnerId={runnerId}
      signInEngines={signInEngines}
      onSignedIn={onSignedIn}
      back={t('sessions.freeTrialBack')}
      onBack={() => setConnecting(false)}
    />
  );
}

/**
 * The same card for Orbit's own model (docs/mocks/orbit-models/01-first-message), shown before the free model's. "Start
 * free" accepts the free credit and sends the held message in one press; a refused acceptance is said here, with the
 * message still held.
 */
export function OrbitModelCard({
  model,
  runnerId,
  signInEngines,
  onStart,
  onSignedIn,
  onConnecting,
}: {
  model: OrbitModel;
  runnerId: string;
  signInEngines: LoginEngine[];
  /** Accepts the free credit and sends the held message; rejects when the credit was not given. */
  onStart: () => Promise<void>;
  onSignedIn: (engine: LoginEngine) => void;
  onConnecting?: (connecting: boolean) => void;
}) {
  const { t } = useLocale();
  const [connecting, setConnectingState] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Read at the press, before the button has drawn itself busy.
  const pressed = useRef(false);
  const setConnecting = (next: boolean) => {
    setConnectingState(next);
    onConnecting?.(next);
  };
  const start = async () => {
    if (pressed.current) return;
    pressed.current = true;
    setStarting(true);
    setError(null);
    try {
      await onStart();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      pressed.current = false;
      setStarting(false);
    }
  };
  if (connecting) {
    return (
      <ConnectStep
        runnerId={runnerId}
        signInEngines={signInEngines}
        onSignedIn={onSignedIn}
        back={t('sessions.orbitOfferBack')}
        onBack={() => setConnecting(false)}
      />
    );
  }
  const [before, after] = t('sessions.orbitOfferTry', { model: '\u0000', amount: ORBIT_MODELS_FREE_USE }).split('\u0000');
  return (
    <div className="fmc" data-step="offer" data-offer="orbit">
      <div className="fmc-title">{t('sessions.freeTrialCardTitle')}</div>
      <p className="fmc-body">
        {before}
        <b>{model.label}</b>
        {after}
      </p>
      <p className="fmc-fine">{t('sessions.orbitOfferFine')}</p>
      {error && (
        <p className="fmc-error" role="alert">
          {t('sessions.orbitOfferFailed', { error })}
        </p>
      )}
      <div className="fmc-buttons">
        <Button variant="primary" loading={starting} onClick={() => void start()}>
          {t('sessions.orbitOfferStart')}
        </Button>
        <Button disabled={starting} onClick={() => setConnecting(true)}>
          {t('sessions.freeTrialConnect')}
        </Button>
      </div>
    </div>
  );
}

/** What "Connect your own" turns either card into, with the message still held. */
function ConnectStep({
  runnerId,
  signInEngines,
  onSignedIn,
  back,
  onBack,
}: {
  runnerId: string;
  signInEngines: LoginEngine[];
  onSignedIn: (engine: LoginEngine) => void;
  back: string;
  onBack: () => void;
}) {
  const { t } = useLocale();
  const manages = useManagesAccount();
  const [signingIn, setSigningIn] = useState<LoginEngine | null>(null);
  return (
    <div className="fmc" data-step="connect">
      <div className="fmc-title">{t('sessions.freeTrialConnectTitle')}</div>
      {signingIn ? (
        <RunnerSignIn
          runnerId={runnerId}
          engine={signingIn}
          onSignedIn={() => onSignedIn(signingIn)}
          onCancel={() => setSigningIn(null)}
          autoStart
        />
      ) : (
        <>
          {signInEngines.map((engine) => (
            <button key={engine} type="button" className="fmc-option" onClick={() => setSigningIn(engine)}>
              <span>{t('sessions.freeTrialSignIn', { engine: ENGINE_NAME[engine] })}</span>
              <span className="fmc-option-meta">{t('sessions.freeTrialSignInMeta')}</span>
            </button>
          ))}
          {/* In a tab of its own, so the held message stays here; it runs once the key is seen. */}
          {manages && (
            <a className="fmc-option" href={inAccount('/settings/providers/new')} target="_blank" rel="noopener">
              <span>{t('sessions.freeTrialAddKey')}</span>
              <span className="fmc-option-meta">{t('sessions.freeTrialAddKeyMeta')}</span>
            </a>
          )}
        </>
      )}
      <div className="fmc-buttons">
        <Button onClick={onBack}>{back}</Button>
      </div>
    </div>
  );
}
