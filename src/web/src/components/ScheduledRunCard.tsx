import { useContext, useState, type ReactNode } from 'react';
import { CalendarOutlined } from '@ant-design/icons';
import type { ScheduledRunCard as Card } from '@orbit/shared';
import { SCHEDULED_RUN_COPY as C, SCHEDULED_RUN_FOLDED_KEYS, scheduledRunDay, scheduledRunHeld } from '../lib/scheduledRunOpening';
import { useLocale } from '../lib/locale';
import { schedulePath } from '../lib/schedules';
import { AppLink } from './AppLink';
import { ExportCtx, MD, relTime } from './Transcript';

/**
 * The turn that opens a scheduled run, drawn as the run it starts instead of the account owner's own
 * bubble (board docs/mocks/scheduled-run-opening-card).
 *
 * That turn is the control plane's `<scheduled-run>` block, then the schedule's prompt, all written for
 * the agent. The card draws what a person reading the run wants: which run it is, what they asked
 * for, what carries over from the runs before (the last result, the keys already reported, the last
 * run's note) and the prompt, folded. The protocol sentences are not drawn; the turn is one
 * disclosure away at the bottom, verbatim. A run its condition fired says what fired it first.
 *
 * Drawn from the card recorded beside the echo, or read off the text of a turn echoed before it was
 * (lib/scheduledRunOpening); only the recorded card names the schedule to open.
 */
export function ScheduledRunCard({
  card,
  text,
  seq,
  ts,
  undelivered,
  queued,
}: {
  card: Card;
  /** The turn the agent was handed, verbatim. */
  text: string;
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  queued?: ReactNode;
}) {
  const { t } = useLocale();
  const exporting = useContext(ExportCtx) != null;
  const [shown, setShown] = useState(false);
  const open = shown || exporting;
  // Listed oldest first; the folded card names the newest.
  const newestFirst = [...card.reported].reverse();
  const keys = open ? newestFirst : newestFirst.slice(0, SCHEDULED_RUN_FOLDED_KEYS);
  const hidden = newestFirst.length - keys.length + card.reportedMore;
  const fired = card.trigger === 'CONDITION';
  const runNumber = t(C.run, { number: String(card.runNumber) });
  return (
    <div className="tsc-wrap">
      <div className={`tsc src${queued ? ' is-queued' : ''}`} data-seq={seq} data-orbit-round>
        <div className="tsc-head">
          <span className="tsc-mark"><CalendarOutlined /></span>
          <span>{t(fired ? C.firedLabel : C.label)}</span>
          <span className="tsc-auto">{runNumber}</span>
        </div>
        <div className="tsc-title">{card.title}</div>
        {card.intent && <div className="tsc-where">{t(C.asked, { intent: card.intent })}</div>}
        <dl className="src-facts">
          {card.firing && (
            <>
              <dt>{t(C.firedBecause)}</dt>
              <dd>
                {card.firing.condition} · {card.firing.held
                  ? t(C.heldReading, { reading: card.firing.reading, duration: scheduledRunHeld(card.firing.held, t) })
                  : card.firing.reading}
              </dd>
            </>
          )}
          <dt>{t(C.lastRun)}</dt>
          <dd>{card.lastRun ? `${t(C.state[card.lastRun.state])} · ${scheduledRunDay(card.lastRun.date, t)}` : t(C.firstRun)}</dd>
          <dt>{t(C.reported)}</dt>
          <dd>
            {keys.length === 0 && card.reportedMore === 0 ? t(C.nothingReported) : null}
            {keys.map((k) => (
              <span key={k.key} className="src-key">
                {k.key}
                {open && <span className="src-key-when">{k.firstReported ? scheduledRunDay(k.firstReported, t) : t(C.baseline)}</span>}
              </span>
            ))}
            {hidden > 0 && <span className="src-key-more">{t(C.more, { count: String(hidden) })}</span>}
          </dd>
          {card.note && (
            <>
              <dt>{t(C.note)}</dt>
              <dd className={`src-note${open ? '' : ' is-folded'}`}>{card.note}</dd>
            </>
          )}
        </dl>
        {card.prompt && (
          <>
            <div className="tsc-section">{t(C.prompt)}</div>
            <div className={`tsc-desc src-prompt${open ? '' : ' is-folded'}`}><MD breaks>{card.prompt}</MD></div>
          </>
        )}
        {(!exporting || card.scheduleId) && (
          <div className="tsc-links">
            {!exporting && (
              <button type="button" className="tsc-more src-more" onClick={() => setShown(!shown)}>
                {t(shown ? C.hideDetails : C.showDetails)}
              </button>
            )}
            {card.scheduleId && <AppLink to={schedulePath(card.scheduleId)}>{t(C.openSchedule)}</AppLink>}
          </div>
        )}
        <div className="tsc-meta">
          {t(fired ? C.fired : C.planned, { run: runNumber, at: card.plannedLocal })}
          {ts ? ` · ${relTime(ts, t)}` : ''}
        </div>
        {undelivered && <div className="tsc-undelivered">{t('sessions.messageUndelivered')}</div>}
        <details className="tsc-raw src-raw" open={exporting || undefined}>
          <summary>{t(C.raw)}</summary>
          <pre>{text}</pre>
        </details>
        {queued && <div className="tsc-queued">{queued}</div>}
      </div>
    </div>
  );
}
