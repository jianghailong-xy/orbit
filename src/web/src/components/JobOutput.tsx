import { Fragment, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ansiSpans } from '../lib/ansi';
import { foldRuns } from '../lib/jobOutput';
import { useLocale } from '../lib/locale';
import { ExportCtx } from './ToolBlocks';

/**
 * A background process's output: a window held at its newest line (docs/mocks/background-job-output, direction A).
 * One block for the Background processes row and the Job card (`tall`: it sits in the page, not above the composer).
 * Scrolling up stops the following; "Newest" goes back. Lines alike but for their numbers fold to the newest. A run
 * opens on the lines the runner sent and says how many more it only counted; one sent as its newest line alone says
 * so and has nothing to press.
 */
export function JobOutput({ lines, counts, empty, note, earlier, tall, drawText = (text) => text, isBad }: {
  lines: readonly string[];
  /** How many lines each of `lines` stands for (the tail route's `lineCounts`); one each when absent. */
  counts?: readonly number[];
  /** What to say when there is no line. */
  empty: string;
  /** A sentence above the lines: where they come from, when they are not the runner's own. */
  note?: string | null;
  /** Older lines exist that are not among `lines`. */
  earlier?: boolean;
  tall?: boolean;
  /** How a piece of a line's text is drawn; as it is when absent. */
  drawText?: (text: string) => ReactNode;
  /** Lines to draw in the error colour, where the program gave them none. */
  isBad?: (line: string) => boolean;
}) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const ref = useRef<HTMLPreElement>(null);
  const [following, setFollowing] = useState(true);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && following && !exp) el.scrollTop = el.scrollHeight;
  }, [lines, opened, following, exp]);

  if (lines.length === 0) {
    return (
      <div className="job-out">
        <div className="job-out-say">{empty}</div>
      </div>
    );
  }
  const toggle = (shape: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(shape)) next.add(shape);
      return next;
    });
  const drawn = exp
    ? lines.map((text, i) => ({ text, hidden: 0, openable: false, unsent: (counts?.[i] ?? 1) - 1, shape: '', foldable: false }))
    : foldRuns(lines, opened, counts);
  return (
    <div className={`job-out${tall ? ' is-tall' : ''}`}>
      <pre
        ref={ref}
        className="job-out-lines"
        // Focusable, so the window scrolls from the keyboard too.
        tabIndex={0}
        aria-label={t('sessions.jobOutputLabel')}
        onScroll={(e) => {
          const el = e.currentTarget;
          setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 8);
        }}
      >
        {note && <div className="job-out-note">{note}</div>}
        {earlier && <div className="job-out-note">{t('sessions.jobOutputEarlier')}</div>}
        {drawn.map((line, i) => (
          <Fragment key={i}>
            {line.unsent > 0 && (
              <div className="job-out-note">
                {t('sessions.jobOutputEarlierAlike', { count: line.unsent })}
              </div>
            )}
            <div className={`job-out-line${isBad?.(line.text) ? ' is-bad' : ''}`}>
              {ansiSpans(line.text).map((span, n) => (
                span.className ? <span key={n} className={span.className}>{drawText(span.text)}</span> : <Fragment key={n}>{drawText(span.text)}</Fragment>
              ))}
              {line.hidden > 0 && !line.openable && (
                <span className="job-out-alike">{t('sessions.jobOutputAlikeNotShown', { count: String(line.hidden) })}</span>
              )}
              {(line.openable || line.foldable) && (
                <button type="button" className="job-out-fold" onClick={() => toggle(line.shape)}>
                  {line.hidden > 0 ? t('sessions.jobOutputAlike', { count: String(line.hidden) }) : t('sessions.jobOutputFold')}
                </button>
              )}
            </div>
          </Fragment>
        ))}
      </pre>
      {!following && (
        <button type="button" className="job-out-newest" onClick={() => setFollowing(true)}>
          {t('sessions.jobOutputNewest')}
        </button>
      )}
    </div>
  );
}

/** The line under the output: how fresh it is or how it ended, and what the reader can do at the right. */
export function JobOutputFoot({ text, warn, children }: { text?: string | null; warn?: boolean; children?: ReactNode }) {
  if (!text && !children) return null;
  return (
    <div className="job-out-foot">
      {text && <span className={warn ? 'is-warn' : undefined}>{text}</span>}
      {children && <span className="job-out-actions">{children}</span>}
    </div>
  );
}
