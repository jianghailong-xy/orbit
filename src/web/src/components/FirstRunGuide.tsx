import { MANAGED_RUNNER_COPY } from '@orbit/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ManagedRunner } from '../lib/managedRunner';
import { useHelpDrawer } from '../lib/helpDrawer';
import { meQuery } from '../lib/queries';
import { welcomeTitle } from '../lib/welcomeCopy';
import { CreateWorkspaceCard } from './CreateWorkspaceCard';
import { AskConversation, NewAsk } from './help/HelpAsk';
import { ManagedRunnerNotice } from './ManagedRunnerNotice';
import type { Runner } from './TasksSidePanel';
import './FirstRunGuide.css';

export function FirstRunGuide({ managed, runners }: { managed: ManagedRunner; runners: Runner[] }) {
  const me = useQuery(meQuery());
  const [conversation, setConversation] = useState<string | null>(null);
  const help = useHelpDrawer();
  const cloud = runners.find(r => r.id === managed.status.runnerId);
  const kind = managed.display.kind;
  return (
    <section className="first-run-guide">
      <header>
        <h1><span className="guide-mark" aria-hidden>✦</span> Getting started</h1>
        <Link to="/" state={{ skipSetup: true }} replace>Skip setup</Link>
      </header>
      <div className="first-run-thread">
        <ol aria-label="Setup progress">
          <li>A model · skipped</li><li aria-current="step">A workspace</li>
        </ol>
        <div className="first-run-cloud">
          <strong>Orbit Cloud</strong> <span>Your computer, in Orbit’s cloud</span>
          <strong role="status">{kind !== 'notOffered' && MANAGED_RUNNER_COPY.short[kind]}</strong>
        </div>
        <p><strong>✦ Guide</strong><br />{welcomeTitle(me.data?.name)}. Orbit gives a coding agent a computer and a project,
          and keeps the conversation and its results here. Your computer is Orbit Cloud, in Orbit’s cloud:
          nothing to install. Two steps: a model for the agent to think with, then a workspace for it to work in.</p>
        <div className="first-run-model"><strong>A model to think with</strong><span>Skipped</span></div>
        <p>Next, a workspace: the project the agent works in.</p>
        <section className="first-run-workspace" aria-label="Create workspace">
          <h2>Create workspace <small>Step 2 of 2</small></h2>
          {!cloud || kind === 'failed' ? <ManagedRunnerNotice managed={managed} /> : (
            <CreateWorkspaceCard runner={cloud} runners={runners} managed={managed} preferGithub />
          )}
        </section>
        {conversation ? <AskConversation askId={conversation} onOpenArticle={slug => help.openHelp({ slug })} /> :
          <NewAsk article={null} query={null} setupQuestions={['Which model should I pick?', 'I don’t have a repository yet', 'Can I use my own computer?']} onAsked={setConversation} />}
      </div>
    </section>
  );
}
