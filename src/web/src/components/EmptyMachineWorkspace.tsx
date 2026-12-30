import { GuideSession } from './help/HelpLearnMore';
import { useMemo } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getSessionEventPage, retryReplyTranslation } from '../api';
import { encodeId } from '../lib/idCodec';
import { meQuery, sessionsQuery } from '../lib/queries';
import { useQuestionTranslations } from '../lib/questionTranslations';
import { useToast } from '../lib/toast';
import { agentLanguageOf, bilingualOn, translationOn } from '../lib/translation';
import { SubagentRunsCtx, Transcript } from './Transcript';
import { QuestionTranslationsCtx, TranslationCtx, type TranslationActions } from './TranslationParts';
import { useSubagentRuns } from '../lib/subagentRuns';
import { Textarea } from './ui/Textarea';
import './settings/WorkspaceMachines.css';
import { Button } from './ui/Button';
import { SettingsCard, SettingsHeader, SettingsRow } from './settings/SettingsBlocks';
import { useLocale } from '../lib/locale';

const NO_APPROVALS: readonly never[] = [];

export function EmptyMachineWorkspace({ workspace, session }: {
  workspace: { id: string; name: string }; session?: { id: string; title?: string } | null;
}) {
  const { t } = useLocale();
  const message = useToast();
  const me = useQuery(meQuery());
  const list = useQuery({ ...sessionsQuery({ workspaceId: workspace.id, view: 'all' }), enabled: !session });
  const history = useInfiniteQuery({
    queryKey: ['session', session?.id, 'read-only-history'],
    meta: { entities: ['session'] },
    enabled: !!session,
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) => getSessionEventPage(session!.id,
      pageParam == null ? { tail: 100, signal } : { before: pageParam, limit: 100, signal }),
    getNextPageParam: page => page.hasMore ? page.events[0]?.seq : undefined,
  });
  const events = history.data?.pages.slice().reverse().flatMap(page => page.events) ?? [];
  const runs = useSubagentRuns(session?.id ?? '', events);
  const translationIsOn = translationOn(me.data);
  const translationBilingual = bilingualOn(me.data);
  const translationAgentLanguage = agentLanguageOf(me.data);
  const questionTranslations = useQuestionTranslations(session?.id ?? null, NO_APPROVALS, translationIsOn);
  const translationActions = useMemo<TranslationActions>(() => ({
    on: translationIsOn,
    bilingual: translationBilingual,
    agentLanguage: translationAgentLanguage,
    retryTurn: () => Promise.resolve(),
    sendAsWritten: () => Promise.resolve(),
    retryReply: (seq) =>
      session?.id
        ? retryReplyTranslation(session.id, seq).catch((e: unknown) =>
            message.error(t('projects.machineRetryTranslationFailed'), e instanceof Error ? e.message : undefined),
          )
        : Promise.resolve(),
  }), [translationIsOn, translationBilingual, translationAgentLanguage, session?.id, message, t]);
  return <section className="wm-empty-console">
    <div className="wm-empty-history">
      <SettingsHeader title={session?.title ?? workspace.name} description={t('sessions.consolePreviousAvailable')} />
      {session ? <>
        <Link to={'/workspaces/' + encodeId(workspace.id)}>{t('sessions.consoleAllConversations')}</Link>
        {history.hasNextPage && <Button loading={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t('projects.machineLoadEarlier')}</Button>}
        <GuideSession.Provider value={session.id}>
          <TranslationCtx.Provider value={translationActions}>
            <QuestionTranslationsCtx.Provider value={questionTranslations}>
              <SubagentRunsCtx.Provider value={runs}><Transcript events={events} /></SubagentRunsCtx.Provider>
            </QuestionTranslationsCtx.Provider>
          </TranslationCtx.Provider>
        </GuideSession.Provider>
      </> : <SettingsCard>{list.data?.map(row => <SettingsRow key={row.id}
        title={<Link to={'/sessions/' + encodeId(row.id)}>{row.title || t('settings.secretsUntitledSession')}</Link>} description={t('projects.machinePreviousSession')} />)}</SettingsCard>}
      {(history.error || list.error) && <p role="alert">{(history.error || list.error)?.message}</p>}
    </div>
    <EmptyMachineComposer workspaceId={workspace.id} />
  </section>;
}

export function EmptyMachineComposer({ workspaceId }: { workspaceId: string }) {
  const { t } = useLocale();
  return <div className="wm-empty-composer">
    <div className="wm-recover">
      <p>{t('sessions.consoleMachinesNone')}</p>
      <Link className="orbit-button orbit-button-primary orbit-button-middle" to={'/settings/workspaces/' + encodeId(workspaceId) + '?addMachine=1'}>{t('settings.addMachine')}</Link>
    </div>
    <Textarea rows={3} variant="borderless" aria-label={t('sessions.exchangeMessage')} placeholder={t('sessions.composerAttachMachine')} disabled />
    <Button variant="primary" disabled>{t('sessions.composerSend')}</Button>
  </div>;
}
