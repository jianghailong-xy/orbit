import { useContext, useState, type ReactNode } from 'react';
import { PlayCircleFilled, SafetyCertificateOutlined } from '@ant-design/icons';
import type { TaskStartCard as Card } from '@orbit/shared';
import { routeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import {
  taskJudgedBy,
  taskStartFoldsDescription,
  taskStartHasDetails,
  taskStartJudgedHow,
} from '../lib/taskStartCard';
import { AppLink } from './AppLink';
import { ExportCtx, MD, relTime } from './Transcript';

/**
 * The turn that starts a task's run, drawn as the task it was built from — instead of the whole
 * brief in the account owner's own bubble.
 *
 * The brief is written for the AGENT: the task's description and criteria, then four steps of
 * protocol about which tools to call and which statuses never to write. A person reading the
 * conversation wants the first half and none of the second, so the card draws the task (its title,
 * its project, the start of its description, how it will be judged) and folds the rest behind Show
 * details. The protocol is not on the card at all: the brief is one disclosure away at the bottom,
 * verbatim.
 *
 * Drawn from the payload the control plane recorded beside the echo (`taskStart`, read by
 * lib/taskStartCard); an exact retry may carry that same snapshot forward, but a card is never
 * inferred from the brief's text.
 */
export function TaskStartCard({
  card,
  text,
  seq,
  ts,
  undelivered,
  attachments,
  queued,
}: {
  card: Card;
  /** The brief the agent was handed, verbatim — the record this card is drawn from. */
  text: string;
  /** Unset while the brief is still queued: it is no event yet, so ⌘F has nothing to land on. */
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  /** The task's inputs the turn carried (images, files), drawn under the description. */
  attachments?: ReactNode;
  /** The queue's own line, while a resumed run's brief still waits behind a running turn. */
  queued?: ReactNode;
}) {
  const { t, segments } = useLocale();
  // An export is read on paper, where nothing can be opened: it gets the card open.
  const exporting = useContext(ExportCtx) != null;
  const [shown, setShown] = useState(false);
  const [wholeCommand, setWholeCommand] = useState(false);
  const open = shown || exporting;
  const judged = taskJudgedBy(card.completionCriterion, t) ?? null;
  const how = taskStartJudgedHow(card, t);
  const command = card.completionCriterion === 'EXECUTABLE' ? card.acceptanceCommand : null;
  const taskPublic = routeId(card.taskId);
  const taskHref = taskPublic ? `/tasks/${encodeURIComponent(taskPublic)}` : null;
  const projectPublic = card.project ? routeId(card.project.id) : null;
  const projectHref = projectPublic ? `/projects/${encodeURIComponent(projectPublic)}` : null;
  return (
    <div className="tsc-wrap">
      {/* `data-orbit-round`: Orbit opened this round, so the sticky bar at the top of the transcript
          hides over it rather than naming a message nobody typed (WorkspaceView). */}
      <div
        className={`tsc${queued ? ' is-queued' : ''}`}
        data-seq={seq}
        data-orbit-round
      >
        <div className="tsc-head">
          <span className="tsc-mark"><PlayCircleFilled /></span>
          <span>{t('projects.taskStartLabel')}</span>
          {card.auto && <span className="tsc-auto">{t('projects.taskStartAuto')}</span>}
        </div>
        <div className="tsc-title">{card.title}</div>
        {card.project && (
          <div className="tsc-where">
            {renderSegments(segments('projects.taskStartProject', { title: card.project.title }), {
              0: (title) => (projectHref ? <AppLink to={projectHref}>{title}</AppLink> : title),
            })}
          </div>
        )}
        {card.description && (
          <div className={`tsc-desc${!open && taskStartFoldsDescription(card) ? ' is-folded' : ''}`}>
            <MD breaks>{card.description}</MD>
          </div>
        )}
        {attachments}
        {open && card.acceptanceCriteria && (
          <>
            <div className="tsc-section">{t('projects.taskStartCriteria')}</div>
            {/* As written, the way the task page shows it: criteria are checks, not documents, and
                their globs (`RunnerEngines*`) and paths read as emphasis when parsed as Markdown. */}
            <div className="tsc-body tsc-plain">{card.acceptanceCriteria}</div>
          </>
        )}
        {open && card.projectInstructions && (
          <>
            <div className="tsc-section">{t('projects.taskStartProjectInstructions')}</div>
            <div className="tsc-body"><MD breaks>{card.projectInstructions}</MD></div>
          </>
        )}
        {/* A run started before task lists went still says what its list told it. */}
        {open && card.listInstructions && (
          <>
            <div className="tsc-section">{t('projects.taskStartInstructions')}</div>
            <div className="tsc-body"><MD breaks>{card.listInstructions}</MD></div>
          </>
        )}
        {judged && (
          <div className="tsc-judged">
            <div className="tsc-judged-line"><SafetyCertificateOutlined /> {judged}</div>
            {how && <div className="tsc-judged-how">{how}</div>}
            {command && (
              <pre className={`tsc-command${open && wholeCommand ? '' : open ? ' is-clamped' : ' is-one-line'}`}>
                {command}
              </pre>
            )}
            {command && open && !exporting && (
              <button type="button" className="tsc-more" onClick={() => setWholeCommand(!wholeCommand)}>
                {wholeCommand ? t('common.showLess') : t('projects.taskStartShowCommand')}
              </button>
            )}
          </div>
        )}
        <div className="tsc-links">
          {taskStartHasDetails(card) && !exporting && (
            <button type="button" className="tsc-more" onClick={() => setShown(!shown)}>
              {shown ? t('projects.taskStartHideDetails') : t('projects.taskStartShowDetails')}
            </button>
          )}
          {taskHref && <AppLink to={taskHref}>{t('projects.taskStartOpenTask')}</AppLink>}
        </div>
        <div className="tsc-meta">
          {t('projects.taskStartTaskId', { id: taskPublic ?? card.taskId })}
          {ts ? ` · ${relTime(ts, t)}` : ''}
        </div>
        {undelivered && (
          <div className="tsc-undelivered">{t('projects.taskStartUndelivered')}</div>
        )}
        <details className="tsc-raw" open={exporting || undefined}>
          <summary>{t('projects.taskStartRaw')}</summary>
          <pre>{text}</pre>
        </details>
        {queued && <div className="tsc-queued">{queued}</div>}
      </div>
    </div>
  );
}
