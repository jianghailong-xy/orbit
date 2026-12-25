import '../../pages/DrivePage.css';
import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import type { DriveChatChangeGroup, DriveChatQuestion } from '@orbit/shared';
import { Button } from '../ui/Button';
import type { TranscriptInsert } from '../Transcript';
import { messageOf } from '../../lib/drive';
import { useLocale } from '../../lib/locale';
import {
  DRIVE_CHANGES_PREVIEW,
  answerDriveChatQuestion,
  applyDriveChatGroup,
  driveChangesDone,
  driveChangesMore,
  driveChangesPending,
  driveChangesSkipped,
  driveChatGroupsQuery,
  driveChatQuestionsQuery,
  driveGroupLines,
  driveQuestionFacts,
  driveQuestionNeedsYou,
  undoDriveChatGroup,
} from '../../lib/driveChanges';

/** One turn's changes (board drive-chat 01 ③): the result first, the first few items, Show all, Undo. */
export function DriveChangesCard({ group }: { group: DriveChatChangeGroup }) {
  const { t } = useLocale();
  const client = useQueryClient();
  const [all, setAll] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const done = () => client.invalidateQueries({ queryKey: ['drive'] });
  const undo = useMutation({ mutationFn: () => undoDriveChatGroup(group.sessionId, group.id), onSuccess: done, onError: (e) => setFailed(messageOf(e)) });
  const apply = useMutation({ mutationFn: () => applyDriveChatGroup(group.sessionId, group.id), onSuccess: done, onError: (e) => setFailed(messageOf(e)) });

  const lines = driveGroupLines(group, t);
  const shown = all ? lines : lines.slice(0, DRIVE_CHANGES_PREVIEW);
  const pending = group.status === 'PENDING';
  const working = group.status === 'APPLYING' || group.status === 'UNDOING' || undo.isPending || apply.isPending;
  const state =
    group.status === 'UNDONE'
      ? t('drive.changesUndone')
      : pending
        ? t('drive.changesNeedsYou')
        : group.status === 'APPLYING'
          ? t('drive.changesApplying')
          : group.status === 'UNDOING'
            ? t('drive.changesUndoing')
            : driveChangesDone(group.total, t);
  return (
    <div className={`drive-card drive-changes${pending ? ' needs-you' : ''}${group.status === 'UNDONE' ? ' undone' : ''}`} data-group={group.id} data-status={group.status}>
      <div className="drive-card-head">
        <span className="drive-card-title">{t('drive.changesTitle')}</span>
        <span className="drive-card-state">{state}</span>
      </div>
      {pending && <div className="drive-card-note">{driveChangesPending(group.heldItems.length, t)}</div>}
      <ul className="drive-card-items">
        {shown.map((line) => (
          <li key={line.id}>
            <b>{line.kind}</b> <span>{line.detail}</span>
          </li>
        ))}
      </ul>
      {!all && lines.length > shown.length && <div className="drive-card-more">{driveChangesMore(lines.length - shown.length, t)}</div>}
      {group.skipped > 0 && <div className="drive-card-note">{driveChangesSkipped(group.skipped, t)}</div>}
      {failed && <div className="drive-card-error" role="alert">{failed}</div>}
      <div className="drive-card-actions">
        {lines.length > DRIVE_CHANGES_PREVIEW && (
          <Button size="small" onClick={() => setAll(!all)}>
            {all ? t('drive.changesShowLess') : t('drive.changesShowAll')}
          </Button>
        )}
        {pending && (
          <Button size="small" variant="primary" disabled={working} onClick={() => { setFailed(null); apply.mutate(); }}>
            {t('drive.changesApply')}
          </Button>
        )}
        {group.status === 'DONE' && (
          <Button size="small" disabled={working} onClick={() => { setFailed(null); undo.mutate(); }}>
            {t('drive.changesUndo')}
          </Button>
        )}
      </div>
    </div>
  );
}

function QuestionFile({ label, file }: { label: string; file: DriveChatQuestion['moving'] }) {
  const { t, resolved } = useLocale();
  const facts = driveQuestionFacts(file, t, resolved);
  return (
    <div className="drive-card-file">
      <b>{label}</b>
      <span className="path">{facts.path}</span>
      <span>{facts.size} · {facts.writer} · {facts.when}</span>
    </div>
  );
}

/** An overwrite the chat would not make on its own (board drive-chat 01 ④): both files, the recommendation, two buttons. */
export function DriveReplaceCard({ question }: { question: DriveChatQuestion }) {
  const { t } = useLocale();
  const client = useQueryClient();
  const [failed, setFailed] = useState<string | null>(null);
  const answer = useMutation({
    mutationFn: (choice: 'KEEP_BOTH' | 'REPLACE') => answerDriveChatQuestion(question.sessionId, question.id, choice),
    onSuccess: () => client.invalidateQueries({ queryKey: ['drive'] }),
    onError: (e) => setFailed(messageOf(e)),
  });
  const open = driveQuestionNeedsYou(question);
  const busy = answer.isPending || question.status === 'ANSWERING';
  return (
    <div className={`drive-card drive-replace${open ? ' needs-you' : ''}`} data-question={question.id} data-status={question.status}>
      <div className="drive-card-head">
        <span className="drive-card-title">{t('drive.replaceTitle')}</span>
        {open && <span className="drive-card-state">{t('drive.changesNeedsYou')}</span>}
      </div>
      <QuestionFile label={t('drive.replaceAlreadyThere')} file={question.existing} />
      <QuestionFile label={t('drive.replaceIncoming')} file={question.moving} />
      {question.status === 'ANSWERED' && (
        <div className="drive-card-note">
          {question.choice === 'REPLACE'
            ? t('drive.replaceReplaced')
            : question.outcome
              ? t('drive.replaceKeptBothSavedAs', { name: question.outcome.name })
              : t('drive.replaceKeptBoth')}
        </div>
      )}
      {question.status === 'STALE' && <div className="drive-card-note">{question.reason ?? t('drive.replaceStale')}</div>}
      {failed && <div className="drive-card-error" role="alert">{failed}</div>}
      {open && (
        <div className="drive-card-actions">
          <Button size="small" variant="primary" disabled={busy} onClick={() => { setFailed(null); answer.mutate('KEEP_BOTH'); }}>
            {t('drive.replaceKeepBoth')}
          </Button>
          <Button size="small" disabled={busy} onClick={() => { setFailed(null); answer.mutate('REPLACE'); }}>
            {t('drive.replaceReplace')}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * A Drive chat's cards, each placed with its turn (board drive-chat 01 ③ ④, as the wiki chat's draft cards sit with
 * theirs): the card of a turn goes right after the last event of that turn in the conversation, so a later turn's
 * messages come after an earlier turn's card. `inserts` are what the conversation draws among its events; `rest` holds
 * the cards whose turn is not among the events read, which go under the conversation, oldest first.
 */
export function useDriveChatCards(
  sessionId: string | null,
  events: ReadonlyArray<{ seq: number; turnId?: string | null }>,
): { inserts: TranscriptInsert[]; rest: ReactNode } {
  const [groups, questions] = useQueries({
    queries: [
      { ...driveChatGroupsQuery(sessionId ?? '', true), enabled: sessionId !== null },
      { ...driveChatQuestionsQuery(sessionId ?? '', true), enabled: sessionId !== null },
    ],
  });
  const lastSeq = events.length > 0 ? events[events.length - 1]!.seq : 0;
  return useMemo(() => {
    const lastOfTurn = new Map<string, number>();
    for (const event of events) {
      if (event.turnId) lastOfTurn.set(event.turnId, Math.max(lastOfTurn.get(event.turnId) ?? -Infinity, event.seq));
    }
    const cards = [
      ...(groups.data ?? []).map((group) => ({ id: group.id, at: group.createdAt, turnId: group.turnId, node: <DriveChangesCard group={group} /> })),
      ...(questions.data ?? []).map((question) => ({ id: question.id, at: question.createdAt, turnId: question.turnId, node: <DriveReplaceCard question={question} /> })),
    ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const inserts: TranscriptInsert[] = [];
    const rest: ReactNode[] = [];
    for (const card of cards) {
      const anchor = lastOfTurn.get(card.turnId);
      if (anchor === undefined) rest.push(<div key={card.id}>{card.node}</div>);
      else inserts.push({ anchor, moment: card.at, key: `drive-card-${card.id}`, element: <div className="drive-cards">{card.node}</div> });
    }
    return { inserts, rest: rest.length > 0 ? <div className="drive-cards">{rest}</div> : null };
    // `events` changes identity as the stream grows; its last seq and length say when to place again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups.data, questions.data, events.length, lastSeq]);
}
