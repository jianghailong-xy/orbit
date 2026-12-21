import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CoordinatorHandoffSuccessor } from '@orbit/shared';
import { useCoordinatorEngineChoices } from '../lib/coordinatorEngines';
import { useLocale } from '../lib/locale';
import { sessionQuery } from '../lib/queries';
import { replaceProjectCoordinator, type CoordinatorResult } from './CoordinatorChange';
import { failedSuccessorModelOf, SuccessorPicker } from './CoordinatorHandoff';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

export const REPLACE_COORDINATOR_COPY = {
  titleOpen: 'Complete this conversation and start a new coordinator?',
  titleFinished: 'Start a new coordinator?',
  bodyOpen:
    'The current conversation is completed — a turn in flight finishes first — and this project starts coordinating '
    + 'from a new, empty one. Nothing is deleted: the completed conversation stays readable.',
  bodyFinished:
    'The new coordinator opens empty. The completed conversation stays readable, and stops being the one this '
    + 'project is coordinated from.',
  confirmOpen: 'Complete and start a new one',
  confirmFinished: 'Start a new coordinator',
  cancel: 'Keep this coordinator',
  refused: 'A new coordinator could not be started',
} as const;

/**
 * The project page's "Start a new coordinator": what it does, and what the new one runs on — the same picker the
 * conversation's replace strip has. After a coordinator failed on its model (quota used up, signed out) nothing is
 * preselected, that model is greyed with its reason, and the press waits for a pick.
 */
export function ReplaceCoordinatorDialog({
  projectId,
  workspaceId,
  sessionId,
  outgoingOpen,
  onClose,
  onReplaced,
}: {
  projectId: string;
  /** Where the new one opens: the project's coordination workspace, whose runner decides what it can run on. */
  workspaceId: string | null;
  /** The conversation being replaced, when there is one to read its model and failure from. */
  sessionId: string | null;
  /** Whether that conversation is still open, so the press completes it first. */
  outgoingOpen: boolean;
  onClose: () => void;
  onReplaced: (result: CoordinatorResult) => void;
}) {
  const engines = useCoordinatorEngineChoices(workspaceId);
  const { t } = useLocale();
  const outgoing = useQuery(sessionQuery(sessionId));
  const row = outgoing.data as { engine?: string | null; provider?: string | null; error?: string | null; lastTurnOutcome?: string | null } | undefined;
  const failed = row?.lastTurnOutcome === 'FAILED' ? failedSuccessorModelOf(row, t) : null;
  const [successor, setSuccessor] = useState<CoordinatorHandoffSuccessor>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = REPLACE_COORDINATOR_COPY;
  const replace = async () => {
    setBusy(true);
    setError(null);
    try {
      onReplaced(await replaceProjectCoordinator(projectId, undefined, successor));
    } catch (cause) {
      setError(`${copy.refused}: ${cause instanceof Error ? cause.message : String(cause)}`);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={() => { if (!busy) onClose(); }}
      busy={busy}
      closable={!busy}
      width={480}
      className="handoff-confirm"
      title={outgoingOpen ? copy.titleOpen : copy.titleFinished}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>{copy.cancel}</Button>
          <Button
            variant="primary"
            loading={busy}
            // Its own model can't run, so there is nothing to start until another one is picked.
            disabled={!!failed && engines.length > 0 && !successor}
            onClick={() => void replace()}
          >
            {outgoingOpen ? copy.confirmOpen : copy.confirmFinished}
          </Button>
        </>
      }
    >
      <p className="handoff-confirm-body">{outgoingOpen ? copy.bodyOpen : copy.bodyFinished}</p>
      {engines.length > 0 && (
        <SuccessorPicker engines={engines} successor={successor} failed={failed} onChange={setSuccessor} disabled={busy} />
      )}
      {error && <div className="orbit-confirm-error" role="alert">{error}</div>}
    </Dialog>
  );
}
