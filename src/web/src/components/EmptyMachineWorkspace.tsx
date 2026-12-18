import { GuideSession } from './help/HelpLearnMore';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getSessionEventPage } from '../api';
import { encodeId } from '../lib/idCodec';
import { sessionsQuery } from '../lib/queries';
import { SubagentRunsCtx, Transcript } from './Transcript';
import { useSubagentRuns } from '../lib/subagentRuns';
import { Textarea } from './ui/Textarea';
import './settings/WorkspaceMachines.css';
import { Button } from './ui/Button';
import { SettingsCard, SettingsHeader, SettingsRow } from './settings/SettingsBlocks';

export function EmptyMachineWorkspace({ workspace, session }: {
  workspace: { id: string; name: string }; session?: { id: string; title?: string } | null;
}) {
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
  return <section className="wm-empty-console">
    <div className="wm-empty-history">
      <SettingsHeader title={session?.title ?? workspace.name} description="Previous conversations are still available." />
      {session ? <>
        <Link to={'/workspaces/' + encodeId(workspace.id)}>All conversations</Link>
        {history.hasNextPage && <Button loading={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>Load earlier messages</Button>}
        <GuideSession.Provider value={session.id}>
          <SubagentRunsCtx.Provider value={runs}><Transcript events={events} /></SubagentRunsCtx.Provider>
        </GuideSession.Provider>
      </> : <SettingsCard>{list.data?.map(row => <SettingsRow key={row.id}
        title={<Link to={'/sessions/' + encodeId(row.id)}>{row.title || 'Untitled session'}</Link>} description="Previous session · View transcript" />)}</SettingsCard>}
      {(history.error || list.error) && <p role="alert">{(history.error || list.error)?.message}</p>}
    </div>
    <EmptyMachineComposer workspaceId={workspace.id} />
  </section>;
}

export function EmptyMachineComposer({ workspaceId }: { workspaceId: string }) {
  return <div className="wm-empty-composer">
    <div className="wm-recover">
      <p>No machines attached. Add a machine to start new sessions in this workspace.</p>
      <Link className="orbit-button orbit-button-primary orbit-button-middle" to={'/settings/workspaces/' + encodeId(workspaceId) + '?addMachine=1'}>Add a machine</Link>
    </div>
    <Textarea rows={3} variant="borderless" aria-label="Message" placeholder="Attach a machine to start a session" disabled />
    <Button variant="primary" disabled>Send</Button>
  </div>;
}
