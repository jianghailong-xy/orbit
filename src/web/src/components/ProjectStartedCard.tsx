import { createContext, useContext, useState, type ReactNode } from 'react';
import { PlayCircleFilled } from '@ant-design/icons';
import { t as englishT, type createTranslator, type ProjectStartedCard as Started } from '@orbit/shared';
import type { RecordedStandardSetConfirmation } from '../lib/acceptanceConfirmation';
import { routeId } from '../lib/idCodec';
import { startConfirmationProjectKey } from '../lib/projectStarted';
import { useLocale } from '../lib/locale';
import { AcceptanceReceiptFold } from './AcceptanceConfirmationCard';
import { AppLink } from './AppLink';
import { RunSettingsSummary } from './RunSettingsSummary';
import { relTime } from './Transcript';
import { useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The message telling a coordinator its project was started, drawn as a card — instead of a screen
 * of prose inside the reader's own bubble (design: docs/mocks/project-started-card.png).
 *
 * The prose is written for the AGENT: tool names, ids, `autoRunWhenReady`. A person watching the
 * conversation needs three facts from it — how the project was started, which project, and which of
 * its tasks now wait on the coordinator — and this draws those from the payload the control plane
 * recorded beside the turn (`ProjectStartedCard`, read by lib/projectStarted). The words the agent
 * read are one disclosure away at the foot, as on the exception item's card (`OpenItemDeliveryCard`),
 * whose shape this is, in the brand tone: nothing here failed.
 *
 * A start that recorded what it left the project running with carries one more line under the
 * title — the line, Automatic, concurrency and the merge check (`RunSettingsSummary`) — with every
 * setting the owner changed from the coordinator's suggestion marked, so the coordinator reading its
 * own conversation can see what it did not ask for.
 *
 * Every word is shared with the native card (OrbitKit `ProjectStartedCard`), and
 * `ProjectStartedCopyParityTests.swift` reads the declarations below to hold the two to it; the
 * settings line's words are `lib/projectStart.ts`'s.
 */

/** What the card says when no task waits on the coordinator. */
export const PROJECT_STARTED_NONE_HELD = englishT('projects.startStartedNoneHeld');
export const PROJECT_STARTED_NOTIFICATION = englishT('projects.startStartedNotification');
export const PROJECT_STARTED_TOLD = englishT('projects.startStartedTold');
/** How many waiting tasks the card lists before folding the rest away. */
export const PROJECT_STARTED_TASKS_SHOWN = 3;

/** The card's name for each way a project is started. */
export function projectStartedLabel(by: Started['by'], t: TranslateFn = englishT): string {
  return by === 'CONFIRMATION' ? t('projects.startStartedLabel') : t('projects.startStartedSwitchedOn');
}

/** The chip beside it: what the press was. */
export function projectStartedKind(by: Started['by'], t: TranslateFn = englishT): string {
  return by === 'CONFIRMATION' ? t('projects.startStartedKindConfirmation') : t('projects.startStartedKindSwitch');
}

/** The line over the waiting tasks. */
export function projectStartedHeldLead(count: number, t: TranslateFn = englishT): string {
  return t('projects.startStartedHeldLead', { count });
}

/** Who started it and how, as the foot line opens. */
export function projectStartedBy(card: Pick<Started, 'by' | 'criteriaCount'>, t: TranslateFn = englishT, name: string | null = null): string {
  if (name) {
    if (card.by === 'SWITCH') return t('projects.startStartedBySwitchByMember', { name });
    return card.criteriaCount === null
      ? t('projects.startStartedByMember', { name })
      : t('projects.startStartedByMemberConfirming', { name, count: card.criteriaCount });
  }
  if (card.by === 'SWITCH') return t('projects.startStartedBySwitch');
  if (card.criteriaCount === null) return t('projects.startStartedByYou');
  return t('projects.startStartedByConfirming', { count: card.criteriaCount });
}

export function projectStartedShowMore(count: number, t: TranslateFn = englishT): string {
  return t('projects.startStartedShowMore', { count: String(count) });
}

/** The waiting tasks beyond the ones the message listed, which only the project page names. */
export function projectStartedMoreInProject(count: number, t: TranslateFn = englishT): string {
  return t('projects.startStartedMoreInProject', { count: String(count) });
}

/**
 * The project's start confirmation (`confirmation.startedWith != null`), handed down by the
 * conversation (`WorkspaceView`) so `ProjectStartedCard` folds `What this confirmed · N criteria`
 * inline instead of drawing a second `Decision recorded` receipt card beside it.
 */
export const StartConfirmationCtx = createContext<{
  projectId: string;
  confirmation: RecordedStandardSetConfirmation;
} | null>(null);

export function ProjectStartedCard({
  card,
  text,
  seq,
  ts,
  undelivered = false,
  queued,
  confirmation: givenConfirmation,
}: {
  card: Started;
  /** The words the agent was handed, verbatim — the record this card is drawn from. */
  text: string;
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  /** The queue's own line, while the turn still waits behind a running one. */
  queued?: ReactNode;
  /** Optional start confirmation record (defaults to `StartConfirmationCtx`). */
  confirmation?: RecordedStandardSetConfirmation | null;
}) {
  const { t } = useLocale();
  const [allTasks, setAllTasks] = useState(false);
  const decidedBy = useDecidedBy();
  const startCtx = useContext(StartConfirmationCtx);
  const confirmed = (() => {
    if (card.by !== 'CONFIRMATION') return null;
    if (givenConfirmation !== undefined) {
      return givenConfirmation?.startedWith ? givenConfirmation : null;
    }
    if (
      startCtx
      && startCtx.confirmation.startedWith
      && startConfirmationProjectKey(startCtx.projectId) === startConfirmationProjectKey(card.projectId)
    ) {
      return startCtx.confirmation;
    }
    return null;
  })();
  const label = projectStartedLabel(card.by, t);
  const tasks = allTasks ? card.held : card.held.slice(0, PROJECT_STARTED_TASKS_SHOWN);
  const folded = card.held.length - PROJECT_STARTED_TASKS_SHOWN;
  const unlisted = card.heldCount - card.held.length;
  // Out of a payload read defensively, so through the codec that degrades on a spelling it does
  // not know instead of the one that throws: a card must not take the transcript down with it.
  const projectPublic = routeId(card.projectId);
  const projectHref = projectPublic ? `/projects/${encodeURIComponent(projectPublic)}` : null;
  return (
    <div className="psc-wrap">
      {/* `data-orbit-round`: Orbit opened this round, so the sticky bar at the top of the transcript
          hides over it rather than naming a message nobody typed (WorkspaceView). */}
      <div
        className={`psc${queued ? ' is-queued' : ''}`}
        data-seq={seq}
        data-orbit-round
      >
        <div className="psc-head">
          <span className="psc-mark"><PlayCircleFilled /></span>
          <span>{label}</span>
          <span className="psc-kind">{projectStartedKind(card.by, t)}</span>
        </div>
        <div className="psc-title">{card.projectTitle}</div>
        {card.settings ? (
          <RunSettingsSummary
            className="psc-settings"
            settings={card.settings}
            differs={card.differsFromRequest ?? []}
          />
        ) : null}
        {card.heldCount === 0 ? (
          <div className="psc-lead">{t('projects.startStartedNoneHeld')}</div>
        ) : (
          <>
            <div className="psc-lead">{projectStartedHeldLead(card.heldCount, t)}</div>
            {tasks.length > 0 && (
              <ul className="psc-tasks">
                {tasks.map((task) => {
                  const taskPublic = routeId(task.id);
                  return (
                    <li key={task.id}>
                      {taskPublic
                        ? <AppLink to={`/tasks/${encodeURIComponent(taskPublic)}`}>{task.title}</AppLink>
                        : task.title}
                    </li>
                  );
                })}
              </ul>
            )}
            {folded > 0 && (
              <button className="psc-more" onClick={() => setAllTasks(!allTasks)}>
                {allTasks ? t('projects.startStartedShowFewer') : projectStartedShowMore(folded, t)}
              </button>
            )}
            {unlisted > 0 && projectHref && (allTasks || folded <= 0) && (
              <div className="psc-unlisted">
                <AppLink to={projectHref}>{projectStartedMoreInProject(unlisted, t)}</AppLink>
              </div>
            )}
          </>
        )}
        {confirmed ? <AcceptanceReceiptFold confirmation={confirmed} /> : null}
        <div className="psc-meta">
          {projectStartedBy(card, t, decidedBy(card.confirmedById))} · {t('projects.startStartedNotification')}
          {ts ? ` · ${relTime(ts, t)}` : ''}
        </div>
        {undelivered && (
          <div className="psc-undelivered">{t('sessions.ownerAnswerUndelivered')}</div>
        )}
        <details className="psc-raw">
          <summary>{t('projects.startStartedTold')}</summary>
          <pre>{text}</pre>
        </details>
        {queued && <div className="psc-queued">{queued}</div>}
      </div>
    </div>
  );
}
