import { MANAGED_RUNNER_COPY } from '@orbit/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { freeModelPolicyLine, freeModelTrialQuery, trialModelOf } from '../lib/freeModelTrial';
import {
  MODEL_STEP_AFTER_SKIP,
  MODEL_STEP_COMING,
  MODEL_STEP_CONNECTED,
  MODEL_STEP_FREE,
  MODEL_STEP_INTRO,
  MODEL_STEP_SKIP,
  MODEL_STEP_SKIPPED,
  MODEL_STEP_STARTING,
  MODEL_STEP_TITLE,
  MODEL_STEP_USE_FREE,
  modelStepAfterFree,
  modelStepDone,
  readModelStepChoice,
  saveModelStepChoice,
  type ModelStepChoice,
} from '../lib/firstRunModelStep';
import { installedLogins } from '../lib/machineSetup';
import type { ManagedRunner } from '../lib/managedRunner';
import { useHelpDrawer } from '../lib/helpDrawer';
import { meQuery } from '../lib/queries';
import { welcomeTitle } from '../lib/welcomeCopy';
import { CONNECT_MODEL_TITLE, ConnectModelDialog, ConnectModelOptions } from './ConnectModelDialog';
import { CreateWorkspaceCard } from './CreateWorkspaceCard';
import { AskConversation, NewAsk } from './help/HelpAsk';
import { ManagedRunnerNotice } from './ManagedRunnerNotice';
import type { Runner } from './TasksSidePanel';
import { Button } from './ui/Button';
import './FirstRunGuide.css';

export function FirstRunGuide({ managed, runners }: { managed: ManagedRunner; runners: Runner[] }) {
  const me = useQuery(meQuery());
  const qc = useQueryClient();
  const [conversation, setConversation] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  // Kept in this browser only (§4.5): read once the account is known, never sent to the server.
  const [picked, setPicked] = useState<ModelStepChoice | null>(null);
  const help = useHelpDrawer();
  const runnerId = managed.status.runnerId;
  const cloud = runners.find(r => r.id === runnerId);
  const kind = managed.display.kind;
  const trial = useQuery({ ...freeModelTrialQuery(runnerId ?? '', null), enabled: !!runnerId });
  const userId = me.data?.id;
  const choice = picked ?? readModelStepChoice(userId);
  const done = modelStepDone(trial.data);
  const freeModel = trial.data?.eligible ? trialModelOf(trial.data) : null;
  const signInEngines = installedLogins(cloud?.engines);
  const choose = (next: ModelStepChoice) => {
    if (userId) saveModelStepChoice(userId, next);
    setPicked(next);
  };
  const signedIn = () => void qc.invalidateQueries({ queryKey: ['free-model-trial'] });
  const stepTwo = done || choice !== null;
  const modelLine = done ? MODEL_STEP_CONNECTED : choice === 'free' ? MODEL_STEP_FREE : MODEL_STEP_SKIPPED;
  return (
    <section className="first-run-guide">
      <header>
        <h1><span className="guide-mark" aria-hidden>✦</span> Getting started</h1>
        <Link to="/" state={{ skipSetup: true }} replace>Skip setup</Link>
      </header>
      <div className="first-run-thread">
        <ol aria-label="Setup progress">
          <li aria-current={stepTwo ? undefined : 'step'}>A model{stepTwo && ` · ${modelLine.toLowerCase()}`}</li>
          <li aria-current={stepTwo ? 'step' : undefined}>A workspace</li>
        </ol>
        <div className="first-run-cloud">
          <strong>Orbit Cloud</strong> <span>Your computer, in Orbit’s cloud</span>
          <strong role="status">{kind !== 'notOffered' && MANAGED_RUNNER_COPY.short[kind]}</strong>
        </div>
        <p><strong>✦ Guide</strong><br />{welcomeTitle(me.data?.name)}. Orbit gives a coding agent a computer and a project,
          and keeps the conversation and its results here. Your computer is Orbit Cloud, in Orbit’s cloud:
          nothing to install. Two steps: a model for the agent to think with, then a workspace for it to work in.</p>
        {stepTwo ? (
          <>
            <div className="first-run-model" data-step="model-done">
              <strong>{MODEL_STEP_TITLE}</strong>
              <span>{modelLine}</span>
              {!done && runnerId && (
                <Button variant="link" size="small" onClick={() => setConnecting(true)}>{CONNECT_MODEL_TITLE}</Button>
              )}
            </div>
            {!done && <p><strong>✦ Guide</strong><br />{choice === 'free' && freeModel ? modelStepAfterFree(freeModel.label) : MODEL_STEP_AFTER_SKIP}</p>}
            <p>Next, a workspace: the project the agent works in.</p>
            <section className="first-run-workspace" aria-label="Create workspace">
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
          <section className="first-run-workspace" aria-label={MODEL_STEP_TITLE} data-step="model">
            <h2>{MODEL_STEP_TITLE} <small>Step 1 of 2</small></h2>
            <p className="first-run-fine">{MODEL_STEP_INTRO}</p>
            {signInEngines.length === 0 && <p className="first-run-fine">{runnerId ? MODEL_STEP_STARTING : managed.display.detail}</p>}
            {runnerId && <ConnectModelOptions runnerId={runnerId} signInEngines={signInEngines} onSignedIn={signedIn} />}
            {/* With no managed runner yet there is no trial to read, so Skip for now does not wait for one. */}
            {(!runnerId || trial.isFetched) && (freeModel ? (
              <div className="first-run-way-past" data-variant="free">
                <p>No model yet? Start on a free one: <b>{freeModel.label}</b>, through OpenCode.</p>
                <Button variant="primary" onClick={() => choose('free')}>{MODEL_STEP_USE_FREE}</Button>
                <p className="first-run-fine">{freeModelPolicyLine(freeModel)}</p>
              </div>
            ) : (
              <div className="first-run-way-past" data-variant="coming">
                <p>{MODEL_STEP_COMING}</p>
                <Button onClick={() => choose('skipped')}>{MODEL_STEP_SKIP}</Button>
              </div>
            ))}
          </section>
        )}
        {conversation ? <AskConversation askId={conversation} onOpenArticle={slug => help.openHelp({ slug })} /> :
          <NewAsk article={null} query={null} setupQuestions={['Which model should I pick?', 'Where do I get an API key?', 'I don’t have a repository yet', 'Can I use my own computer?']} onAsked={setConversation} />}
      </div>
    </section>
  );
}
