import type { ReactNode } from 'react';
import { t as englishT, type UiLanguage } from '@orbit/shared';
import { useLocale, type Translator } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';

/**
 * The composer's `@` and `#` popup (board docs/mocks/session-at-references/board-at-menu.html).
 *
 * One list of rows, each a status mark, a title in the body font, a second line saying where it
 * lives, and on the right the time — with a state word only when it is worth one. Not the `/`
 * command menu it used to borrow: a reference is a thing with a state, not a command name.
 */
export type RefMenuTone = 'run' | 'fail' | 'wait' | 'idle' | 'ok';

export interface RefMenuRow {
  key: string;
  /** A session is a round mark, a project or task a square one, so the two never read alike; a
   *  workspace is a folder and a machine a screen (board docs/mocks/at-workspace-machine). */
  shape: 'round' | 'square' | 'workspace' | 'machine';
  /** The group label drawn above the first row of a run of rows that share it. */
  group?: string;
  tone: RefMenuTone;
  title: string;
  sub: string;
  state?: string | null;
  /** The state word's colour when it is not the mark's: a workspace's "4 running" beside a green folder. */
  stateTone?: RefMenuTone;
  time?: string | null;
}

/** Up to here a query with nothing found still says so; past it the person is writing prose. */
const QUIET_AFTER_WORDS = 3;

/** Whether a query with no match should still show the popup's "nothing matches" line. */
export function showsEmpty(query: string): boolean {
  return query.trim().split(/\s+/).filter(Boolean).length < QUIET_AFTER_WORDS;
}

/** "now", "12m", "3h", "Yesterday", "5d", or the date — short enough for the row's right edge. */
export function rowTime(
  iso: string | Date | null | undefined,
  now: number,
  t: Translator['t'] = englishT,
  language: UiLanguage = 'en',
): string | null {
  if (!iso) return null;
  const at = typeof iso === 'string' ? Date.parse(iso) : iso.getTime();
  if (!Number.isFinite(at)) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return t('sessions.composerRefNow');
  if (minutes < 60) return t('sessions.ownerRequestSpanMinutes', { count: String(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('sessions.ownerRequestSpanHours', { count: String(hours) });
  const days = Math.floor(hours / 24);
  if (days === 1) return t('sessions.listYesterday');
  if (days < 7) return t('sessions.ownerRequestSpanDays', { count: String(days) });
  return new Date(at).toLocaleDateString(dateLocales(language), { month: 'short', day: 'numeric' });
}

/** `text` with the first case-insensitive occurrence of `query` marked. */
function marked(text: string, query: string): ReactNode {
  const q = query.trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** A workspace's folder or a machine's screen, coloured by whether it is up. */
function KindIcon({ kind, tone }: { kind: 'workspace' | 'machine'; tone: RefMenuTone }) {
  return (
    <svg className={`composer-ref-icon is-${tone}`} viewBox="0 0 16 16" aria-hidden="true">
      {kind === 'workspace' ? (
        <path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.6h6a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
      ) : (
        <>
          <rect x="1.5" y="2.5" width="13" height="8.5" rx="1.3" />
          <path d="M5 14h6M8 11v3" />
        </>
      )}
    </svg>
  );
}

export function ComposerRefMenu({
  heading,
  query,
  rows,
  activeIndex,
  loading,
  left,
  hint,
  onPick,
  onHover,
}: {
  heading: string;
  query: string;
  rows: readonly RefMenuRow[];
  activeIndex: number;
  /** The first answer has not come back yet: placeholder rows, so the popup does not jump. */
  loading: boolean;
  /** Where the typed sigil sits, in px from the composer's left edge. */
  left: number;
  /** The footer's right-hand line. */
  hint: string;
  onPick: (index: number) => void;
  onHover: (index: number) => void;
}) {
  const { t } = useLocale();
  const q = query.trim();
  return (
    <div className="composer-ref-menu" role="listbox" aria-label={heading} style={{ left }}>
      <div className="composer-ref-head">
        <span>{heading}</span>
        {/* A grouped list says what it matched in its heading; its groups label the rows. */}
        {q && !rows.some((row) => row.group) && <span className="composer-ref-query">{t('sessions.composerRefMatchingQuery', { query: q })}</span>}
      </div>
      {loading && rows.length === 0 ? (
        <div aria-hidden="true">
          <div className="composer-ref-skel" />
          <div className="composer-ref-skel" />
          <div className="composer-ref-skel" />
        </div>
      ) : rows.length === 0 ? (
        <div className="composer-ref-empty">{t('sessions.composerRefNothing')}</div>
      ) : (
        <div className="composer-ref-rows">
          {rows.map((row, i) => [
            row.group && row.group !== rows[i - 1]?.group ? (
              <div key={`group:${row.group}`} className="composer-ref-group" role="presentation">
                {row.group}
              </div>
            ) : null,
            <div
              key={row.key}
              role="option"
              aria-selected={i === activeIndex}
              className={`composer-ref-row${i === activeIndex ? ' is-active' : ''}`}
              // mousedown (not click) + preventDefault keeps focus in the textarea.
              onMouseDown={(e) => {
                e.preventDefault();
                onPick(i);
              }}
              onMouseEnter={() => onHover(i)}
            >
              {row.shape === 'workspace' || row.shape === 'machine' ? (
                <KindIcon kind={row.shape} tone={row.tone} />
              ) : (
                <span className={`composer-ref-mark composer-ref-mark--${row.shape} is-${row.tone}`} aria-hidden="true" />
              )}
              <span className="composer-ref-main">
                <span className="composer-ref-title">{marked(row.title, q)}</span>
                <span className="composer-ref-sub">{row.sub}</span>
              </span>
              <span className="composer-ref-side">
                {row.state && <span className={`composer-ref-state is-${row.stateTone ?? row.tone}`}>{row.state}</span>}
                {row.time && <span className="composer-ref-time">{row.time}</span>}
              </span>
            </div>,
          ])}
        </div>
      )}
      <div className="composer-ref-foot">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> {t('sessions.composerRefChoose')}
        </span>
        <span>
          <kbd>↵</kbd> {t('sessions.composerRefInsert')}
        </span>
        <span>
          <kbd>esc</kbd> {t('sessions.composerRefClose')}
        </span>
        <span className="composer-ref-hint">{hint}</span>
      </div>
    </div>
  );
}
