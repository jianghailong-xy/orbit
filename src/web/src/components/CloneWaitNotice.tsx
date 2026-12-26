import { useQueryClient } from '@tanstack/react-query';
import { renderSegments, useLocale } from '../lib/locale';
import { sessionQuery } from '../lib/queries';
import { cloneStage, cloneWaitTitle } from '../lib/runnerSlots';
import { cloneNow, githubRepositoryOf, useCloneHeard } from '../lib/workspaceClone';
import './MachineSetupCard.css';

/** The session's workspace as the detail carries it: enough to say which repository is cloning. */
export interface CloneWaitWorkspace {
  id: string;
  repoUrl?: string | null;
  cloneState?: string | null;
}

/**
 * Where a held session's clone stands, or null when this is not a GitHub clone still under way (then the
 * plain queued words stand). Failed is not drawn here: RunNeverStartedCard says why, with Retry.
 */
export function useCloneWait(sessionId: string | null | undefined, workspace: CloneWaitWorkspace | null | undefined) {
  const qc = useQueryClient();
  const heard = useCloneHeard(workspace?.cloneState ? workspace.id : null);
  if (!sessionId || !workspace?.cloneState) return null;
  const storedAt = qc.getQueryState(sessionQuery(sessionId).queryKey)?.dataUpdatedAt || undefined;
  const clone = cloneNow(workspace.cloneState, heard, storedAt);
  const repository = githubRepositoryOf(workspace.repoUrl);
  if (!clone || !repository || (clone.state !== 'PENDING' && clone.state !== 'CLONING')) return null;
  return { state: clone.state, progress: clone.progress, repository };
}

/**
 * The waiting card of a session held by its workspace's clone (board docs/mocks/clone-progress-wait-card ②): what is
 * cloning and where, then the stage and git's percentage over a bar, under both lines. Before git has said a
 * percentage the bar moves without a number; after, it fills. The full-height card and the one under a transcript both
 * draw it.
 */
export function CloneWaitNotice({ clone, machine }: { clone: NonNullable<ReturnType<typeof useCloneWait>>; machine: string }) {
  const { t, segments } = useLocale();
  const title = cloneWaitTitle(clone.state, clone.repository, t);
  const known = clone.progress !== null;
  return (
    <>
      <div className="chat-queued-title">{title}</div>
      <div className="chat-queued-desc chat-clone-desc">
        {renderSegments(segments('projects.runnerCloneOn', { machine, starts: t('projects.runnerCloneStarts') }), {
          0: (name) => <b>{name}</b>,
        })}
      </div>
      <div className="chat-clone-meter" aria-live="polite">
        <div className="chat-clone-labels">
          <span className="chat-clone-stage">{cloneStage(clone.state, clone.progress, t)}</span>
          <span className="msc-clone-pct">{known ? `${clone.progress}%` : ''}</span>
        </div>
        <span
          className={known ? 'msc-clone-bar' : 'msc-clone-bar chat-clone-bar-moving'}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={known ? clone.progress! : undefined}
          aria-label={title}
        >
          <i style={known ? { width: `${clone.progress}%` } : undefined} />
        </span>
      </div>
    </>
  );
}
