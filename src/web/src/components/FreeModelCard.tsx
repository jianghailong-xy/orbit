import { useState } from 'react';
import type { LoginEngine, OpenCodeFreeModel } from '@orbit/shared';
import {
  FREE_TRIAL_ADD_KEY,
  FREE_TRIAL_ADD_KEY_META,
  FREE_TRIAL_BACK,
  FREE_TRIAL_CARD_TITLE,
  FREE_TRIAL_CONNECT,
  FREE_TRIAL_CONNECT_TITLE,
  FREE_TRIAL_SIGN_IN_META,
  FREE_TRIAL_USE,
  freeModelPolicyLine,
  freeTrialSignIn,
} from '../lib/freeModelTrial';
import { ENGINE_NAME, RunnerSignIn } from './RunnerSignIn';
import { Button } from './ui/Button';
import { inAccount } from '../lib/accounts';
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
  const [connecting, setConnectingState] = useState(false);
  const [signingIn, setSigningIn] = useState<LoginEngine | null>(null);
  const setConnecting = (next: boolean) => {
    setConnectingState(next);
    setSigningIn(null);
    onConnecting?.(next);
  };

  if (!connecting) {
    return (
      <div className="fmc" data-step="offer">
        <div className="fmc-title">{FREE_TRIAL_CARD_TITLE}</div>
        <p className="fmc-body">
          Try it now with a free model: <b>{model.label}</b>, through OpenCode.
        </p>
        <p className="fmc-fine">{freeModelPolicyLine(model)}</p>
        <div className="fmc-buttons">
          <Button variant="primary" onClick={onUse}>
            {FREE_TRIAL_USE}
          </Button>
          <Button onClick={() => setConnecting(true)}>
            {FREE_TRIAL_CONNECT}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="fmc" data-step="connect">
      <div className="fmc-title">{FREE_TRIAL_CONNECT_TITLE}</div>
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
              <span>{freeTrialSignIn(ENGINE_NAME[engine])}</span>
              <span className="fmc-option-meta">{FREE_TRIAL_SIGN_IN_META}</span>
            </button>
          ))}
          {/* In a tab of its own, so the held message stays here; it runs once the key is seen. */}
          <a className="fmc-option" href={inAccount('/settings/providers/new')} target="_blank" rel="noopener">
            <span>{FREE_TRIAL_ADD_KEY}</span>
            <span className="fmc-option-meta">{FREE_TRIAL_ADD_KEY_META}</span>
          </a>
        </>
      )}
      <div className="fmc-buttons">
        <Button onClick={() => setConnecting(false)}>{FREE_TRIAL_BACK}</Button>
      </div>
    </div>
  );
}
