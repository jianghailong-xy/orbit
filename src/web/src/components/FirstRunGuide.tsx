import { MANAGED_RUNNER_COPY, type ManagedRunnerDisplayKind } from '@orbit/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useLocale } from '../lib/locale';
import { acceptOrbitModelsCredit, ORBIT_MODELS_FREE_USE, orbitModelsStart } from '../lib/orbitModels';
import { freeModelPolicyLine, freeModelTrialQuery, trialModelOf } from '../lib/freeModelTrial';
import {
  MODEL_STEP_AFTER_SKIP,
  MODEL_STEP_CLOUD_WAKE,
  MODEL_STEP_CLOUD_WAKING,
  MODEL_STEP_COMING,
  MODEL_STEP_CONNECTED,
  MODEL_STEP_FREE,
  MODEL_STEP_INTRO,
  MODEL_STEP_ORBIT,
  MODEL_STEP_SKIP,
  MODEL_STEP_SKIPPED,
  MODEL_STEP_STARTING,
  MODEL_STEP_TITLE,
  MODEL_STEP_USE_FREE,
  SETUP_QUESTIONS_MODEL,
  SETUP_QUESTIONS_WORKSPACE,
  guideGreeting,
  modelStepAfterFree,
  modelStepAfterOrbit,
  modelStepDone,
  readModelStepChoice,
  saveModelStepChoice,
  type ModelStepChoice,
} from '../lib/firstRunModelStep';
import { installedLogins } from '../lib/machineSetup';
import { useWakeForSignIn, type ManagedRunner } from '../lib/managedRunner';
import { useHelpDrawer } from '../lib/helpDrawer';
import { meQuery } from '../lib/queries';
import { CONNECT_MODEL_SIGN_IN_GROUP, CONNECT_MODEL_TITLE, ConnectModelDialog, ConnectModelOptions } from './ConnectModelDialog';
import { CreateWorkspaceCard } from './CreateWorkspaceCard';
import { AskConversation, NewAsk } from './help/HelpAsk';
import { ManagedRunnerNotice } from './ManagedRunnerNotice';
import type { Runner } from './TasksSidePanel';
import { Button } from './ui/Button';
import './FirstRunGuide.css';

/**
 * The states the person must know about even while step 1 is open: the Orbit Cloud line keeps the
 * runner's own words for them. Every other state reads Needs a model (board 05 part 1 ④) until a
 * model is connected — asleep and going to sleep included, since the wake below covers the sign-in.
 */
const CLOUD_STATE_LABEL_KINDS: ReadonlySet<ManagedRunnerDisplayKind> = new Set([
  'setup',
  'preparing',
  'waitingCapacity',
  'unresponsive',
  'failed',
  'waitingOperator',
  'removing',
  'removed',
]);

export function FirstRunGuide({ managed, runners }: { managed: ManagedRunner; runners: Runner[] }) {
  const { t } = useLocale();
  const me = useQuery(meQuery());
  const qc = useQueryClient();
  const [conversation, setConversation] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [highlightedStep, setHighlightedStep] = useState<'model' | 'workspace' | null>(null);
  // Kept in this browser only (§4.5): read once the account is known, never sent to the server.
  const [picked, setPicked] = useState<ModelStepChoice | null>(null);
  const location = useLocation();
  const help = useHelpDrawer();

  useEffect(() => {
    const raw = location.hash.replace(/^#/, '');
    if (raw !== 'model' && raw !== 'workspace') return;
    setHighlightedStep(raw);
    const selector = raw === 'model' ? '[data-step="model"], [data-step="model-done"]' : '[data-step="workspace"]';
    const frame = requestAnimationFrame(() => {
      document.querySelector(selector)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    });
    const timer = setTimeout(() => setHighlightedStep((prev) => (prev === raw ? null : prev)), 1500);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [location.hash, location.key]);
  const runnerId = managed.status.runnerId;
  const cloud = runners.find(r => r.id === runnerId);
  const kind = managed.display.kind;
  const trial = useQuery({ ...freeModelTrialQuery(runnerId ?? '', null), enabled: !!runnerId });
  const userId = me.data?.id;
  const choice = picked ?? readModelStepChoice(userId);
  const done = modelStepDone(trial.data);
  // Orbit's own model comes before the free ones, and an acceptance is the account's, on every device.
  const orbit = orbitModelsStart(trial.data?.orbitModels);
  const startOnOrbit = useMutation({
    mutationFn: acceptOrbitModelsCredit,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      // Step 2 opens on this read's `accepted`, so the button stays busy until it is back.
      return qc.invalidateQueries({ queryKey: ['free-model-trial'] });
    },
  });
  const freeModel = !orbit && trial.data?.eligible ? trialModelOf(trial.data) : null;
  const signInEngines = installedLogins(cloud?.engines);
  const choose = (next: ModelStepChoice) => {
    if (userId) saveModelStepChoice(userId, next);
    setPicked(next);
  };
  const signedIn = () => void qc.invalidateQueries({ queryKey: ['free-model-trial'] });
  const onOrbit = !done && !!orbit?.accepted;
  const stepTwo = done || onOrbit || choice !== null;
  const modelLine = done ? MODEL_STEP_CONNECTED : onOrbit ? MODEL_STEP_ORBIT : choice === 'free' ? MODEL_STEP_FREE : MODEL_STEP_SKIPPED;
  // The trial read is the page's word on a model: a failed read is not "no model" (the line keeps
  // the runner's own words then), and a connected model is why no wake is asked for the sign-in.
  const readFailed = trial.isError;
  const needsModel = !done && !readFailed;
  // Asleep and waiting for a sign-in (or draining to sleep), this page asks for the wake as it
  // opens, exactly as the machine page does — once the read says a sign-in could be needed.
  const wake = useWakeForSignIn(needsModel && trial.isFetched ? managed : null);
  const asleep = kind === 'sleeping' || kind === 'stopping';
  const stateLabel = kind !== 'notOffered' && (!needsModel || CLOUD_STATE_LABEL_KINDS.has(kind));
  const wakeable =
    asleep && !!managed.display.signIn && managed.status.actions.canWake && managed.status.desiredState === 'SLEEPING';
  // Waking is said only while a wake is actually under way: the status says waking, the ask is in
  // flight, or this mount's ask is still to fire. After a refused wake, or asleep again later, the
  // line says so and offers the machine menu's own Wake machine.
  const wakingNow = !stateLabel && (kind === 'waking' || wake.pending || (asleep && wakeable && !wake.asked && !wake.refused));
  const wakeAgain = !stateLabel && !wakingNow && asleep && wakeable && (wake.asked || wake.refused);
  const cloudLabel =
    kind === 'notOffered'
      ? null
      : stateLabel
        ? MANAGED_RUNNER_COPY.short[kind]
        : wakingNow
          ? `${MANAGED_RUNNER_COPY.short.modelUnavailable} · ${MODEL_STEP_CLOUD_WAKING}`
          : asleep
            ? `${MANAGED_RUNNER_COPY.short.modelUnavailable} · ${MANAGED_RUNNER_COPY.short[kind]}`
            : MANAGED_RUNNER_COPY.short.modelUnavailable;
  return (
    <section className="first-run-guide panel">
      <header>
        <h1><span className="guide-mark" aria-hidden>✦</span> Getting started</h1>
        <Link to="/" state={{ skipSetup: true }} replace>Skip setup</Link>
      </header>
      <div className="first-run-thread">
        <ol aria-label="Setup progress">
          <li className={stepTwo ? 'done' : undefined} aria-current={stepTwo ? undefined : 'step'}>1 · A model{stepTwo && ` · ${modelLine.toLowerCase()}`}</li>
          <li aria-current={stepTwo ? 'step' : undefined}>2 · A workspace</li>
        </ol>
        <div className="first-run-cloud">
          <span className="first-run-cloud-ic" aria-hidden>☁</span>
          <strong>Orbit Cloud</strong> <span>Your computer, in Orbit’s cloud</span>
          {cloudLabel && <strong role="status" data-attention={stateLabel ? undefined : true}>{cloudLabel}</strong>}
          {wakeAgain && <Button size="small" onClick={() => wake.retry()}>{MODEL_STEP_CLOUD_WAKE}</Button>}
        </div>
        <div className="first-run-say">
          <div className="first-run-say-who"><span className="guide-mark" aria-hidden>✦</span> Orbit Assistant</div>
          <p>{guideGreeting(me.data?.name)}. Orbit gives a coding agent a computer and a project,
            and keeps the conversation and its results here. Your computer is Orbit Cloud, in Orbit’s cloud:
            nothing to install. Two steps: a model for the agent to think with, then a workspace for it to work in.</p>
        </div>
        {stepTwo ? (
          <>
            <div
              className="first-run-model"
              data-step="model-done"
              data-highlighted={highlightedStep === 'model' || undefined}
            >
              <strong>{MODEL_STEP_TITLE}</strong>
              <span>{modelLine}{!done && runnerId && (
                <> · <Button variant="link" size="small" onClick={() => setConnecting(true)}>{CONNECT_MODEL_TITLE}</Button></>
              )}</span>
            </div>
            <div className="first-run-say">
              <div className="first-run-say-who"><span className="guide-mark" aria-hidden>✦</span> Orbit Assistant</div>
              <p>{!done && `${onOrbit ? modelStepAfterOrbit(orbit!.model.label) : choice === 'free' && freeModel ? modelStepAfterFree(freeModel.label) : MODEL_STEP_AFTER_SKIP} `}
                Next, a workspace: the project the agent works in.</p>
            </div>
            <section
              className="first-run-workspace"
              aria-label="Create workspace"
              data-step="workspace"
              data-highlighted={highlightedStep === 'workspace' || undefined}
            >
              <h2>Create workspace <small>Step 2 of 2</small></h2>
              {!cloud || kind === 'failed' ? <ManagedRunnerNotice managed={managed} /> : (
                <CreateWorkspaceCard runner={cloud} runners={runners} managed={managed} preferGithub />
              )}
            </section>
            {runnerId && (
              <ConnectModelDialog open={connecting} onClose={() => { setConnecting(false); signedIn(); }} runnerId={runnerId}
                machine="Orbit Cloud" signInEngines={signInEngines} />
            )}
          </>
        ) : (
          <section
            className="first-run-workspace"
            aria-label={MODEL_STEP_TITLE}
            data-step="model"
            data-highlighted={highlightedStep === 'model' || undefined}
          >
            <h2>{MODEL_STEP_TITLE} <small>Step 1 of 2</small></h2>
            <p className="first-run-fine">{MODEL_STEP_INTRO}</p>
            {runnerId && signInEngines.length === 0 && <div className="fmc-group">{CONNECT_MODEL_SIGN_IN_GROUP}</div>}
            {signInEngines.length === 0 && <p className="first-run-fine">{runnerId ? MODEL_STEP_STARTING : managed.display.detail}</p>}
            {runnerId && <ConnectModelOptions runnerId={runnerId} signInEngines={signInEngines} onSignedIn={signedIn} actionButtons />}
            {/* With no managed runner yet there is no trial to read, so Skip for now does not wait for one. */}
            {(!runnerId || trial.isFetched) && (orbit ? (
              <div className="first-run-way-past" data-variant="orbit">
                <div className="first-run-way-past-row">
                  <p><b>No model yet?</b> Start on Orbit’s model, <b>{orbit.model.label}</b>. Your first {ORBIT_MODELS_FREE_USE} of use is free.</p>
                  <Button variant="primary" size="small" loading={startOnOrbit.isPending} onClick={() => startOnOrbit.mutate()}>
                    {t('sessions.orbitOfferStart')}
                  </Button>
                </div>
                <p className="first-run-fine">{t('sessions.orbitOfferFine')}</p>
                {startOnOrbit.isError && (
                  <p className="fmc-error" role="alert">{t('sessions.orbitOfferFailed', { error: startOnOrbit.error.message })}</p>
                )}
              </div>
            ) : freeModel ? (
              <div className="first-run-way-past" data-variant="free">
                <div className="first-run-way-past-row">
                  <p><b>No model yet?</b> Start on a free one: <b>{freeModel.label}</b>, through OpenCode.</p>
                  <Button variant="primary" size="small" onClick={() => choose('free')}>{MODEL_STEP_USE_FREE}</Button>
                </div>
                <p className="first-run-fine">{freeModelPolicyLine(freeModel)}</p>
              </div>
            ) : (
              <div className="first-run-way-past" data-variant="coming">
                <div className="first-run-way-past-row">
                  <p>{MODEL_STEP_COMING}</p>
                  <Button variant="text" size="small" onClick={() => choose('skipped')}>{MODEL_STEP_SKIP}</Button>
                </div>
              </div>
            ))}
          </section>
        )}
        {conversation ? (
          <AskConversation
            askId={conversation}
            guide={{ flow: 'personal', step: stepTwo ? 'workspace' : 'model' }}
            embedded
            onOpenArticle={slug => help.openHelp({ slug })}
          />
        ) : (
          <NewAsk
            article={null}
            query={null}
            pageChip={false}
            guide={{ flow: 'personal', step: stepTwo ? 'workspace' : 'model' }}
            setupQuestions={[...(stepTwo ? SETUP_QUESTIONS_WORKSPACE : SETUP_QUESTIONS_MODEL)]}
            onAsked={setConversation}
          />
        )}
      </div>
    </section>
  );
}
