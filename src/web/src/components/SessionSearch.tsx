import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CloseOutlined, FolderOutlined, SearchOutlined } from '@ant-design/icons';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { t as englishT, type createTranslator, type SessionSearchHit, type WikiSearchRow } from '@orbit/shared';
import { encodeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import { sessionSearchQuery, wikiSearchQuery } from '../lib/queries';
import { splitHighlight } from '../lib/searchHighlight';
import { sessionMarks } from '../lib/sessionDisplay';
import { sessionLifecycleStateOf } from '../lib/sessionState';
import { wikiAnchorMark, wikiKindWord, WIKI_SEARCH_PLACEHOLDER } from '../lib/wiki';
import { WikiAnchorMark, WikiKindMark, WikiTrustBadge } from './WikiMarks';
import { SessionMarkChips } from './SessionStateDisplay';
import { StatusIcon, statusLabel } from './WorkspaceView';
import { Dialog } from './ui/Dialog';
import { Spinner } from './ui/Spinner';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// Matches the server's CONTENT_MIN_CHARS. Below it the search only matches names (session title,
// branch, workspace, task) — the palette says so rather than letting the narrower result set read as
// "nothing else exists".
const CONTENT_MIN_CHARS = 3;

// The palette waits this long after the last keystroke before searching. Long enough that typing a
// word is one request rather than five, short enough to feel immediate.
const DEBOUNCE_MS = 200;

const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const SEARCH_HINT = IS_MAC ? '⌘K' : 'Ctrl K';

/**
 * Opens the palette from a click elsewhere in the app — the session column's magnifier, which is
 * how it's reached on a touch device with no keyboard. A DOM event rather than a context: the
 * palette lives in the shell and the button lives inside a routed view, so a context would have to
 * wrap the whole tree to carry one boolean.
 */
const OPEN_EVENT = 'orbit:open-session-search';
export const openSessionSearch = (): void => {
  window.dispatchEvent(new Event(OPEN_EVENT));
};
/** Opens the same palette over the wiki instead: the Wiki page's search line. ⌘K itself lists
 *  sessions only, so this is the one way in to wiki entries. */
const OPEN_WIKI_EVENT = 'orbit:open-wiki-search';
export const openWikiSearch = (): void => {
  window.dispatchEvent(new Event(OPEN_WIKI_EVENT));
};

/** The folder whose page the session list is on. The palette opens scoped to it, however it is
 *  opened (the column's field or ⌘K), and a chip in its field says so until it is taken off. */
export interface SessionSearchScope {
  folderId: string;
  name: string;
}
let listScope: SessionSearchScope | null = null;
/** Set by the session list while a folder's page is open, and cleared when it closes. */
export const setSessionSearchScope = (scope: SessionSearchScope | null): void => {
  listScope = scope;
};

/** Where a hit lives, when that isn't the normal Open list — so a result the user can't find in
 *  the sidebar explains itself instead of looking like a ghost. */
export const scopeBadge = (hit: SessionSearchHit, t: TranslateFn = englishT): string | null => {
  const lifecycle = sessionLifecycleStateOf(hit);
  return lifecycle === 'TRASH' ? t('common.statusTrash') : lifecycle === 'COMPLETED' ? t('common.statusCompleted') : null;
};

/** What the hit matched on, when it isn't the title (which the row already shows). */
const MATCH_KEY = {
  id: 'sessions.listSearchInId',
  prompt: 'sessions.listSearchInPrompt',
  reply: 'sessions.listSearchInReply',
  message: 'sessions.listSearchInMessage',
  branch: 'sessions.listSearchInBranch',
  agent: 'sessions.listSearchInWorkspace',
  task: 'sessions.listSearchInTask',
} as const satisfies Partial<Record<SessionSearchHit['matchField'], string>>;


/** The placeholder: what this palette searches. */
export const SEARCH_PLACEHOLDER = englishT('sessions.listSearchPlaceholder');
/** The foot, when nothing is typed. */
export const SEARCH_FOOT_IDLE = englishT('sessions.listRecentSessions');
/** The same, scoped to a folder. */
export const searchFootIdleIn = (folder: string, t: TranslateFn = englishT): string =>
  t('sessions.listRecentIn', { folder });
/** The placeholder, scoped to a folder. */
export const searchPlaceholderIn = (folder: string, t: TranslateFn = englishT): string =>
  t('sessions.folderSearchInEllipsis', { folder });
/** The scope chip's remove button, and the empty answer's way out of the folder. */
export const SEARCH_SCOPE_REMOVE = englishT('sessions.listSearchEverywhere');
/** A scoped search that found nothing. */
export const searchEmptyIn = (folder: string, q: string, t: TranslateFn = englishT): string =>
  q ? t('sessions.listSearchEmptyMatchIn', { folder, query: q }) : t('sessions.listSearchEmptyIn', { folder });
/** The foot, when something is. */
export const SEARCH_FOOT_SEARCHING = englishT('sessions.listSearchFoot');
/** The wiki palette's foot, before and after something is typed, and its empty answer. */
export const WIKI_FOOT_IDLE = englishT('sessions.listSearchWikiIdle');
export const WIKI_FOOT_SEARCHING = englishT('sessions.listSearchWikiFoot');
export const wikiEmpty = (q: string, t: TranslateFn = englishT): string => t('sessions.listSearchWikiEmpty', { query: q });

/**
 * Where a wiki row's click goes: the entry's own page, which takes its space as well as its id.
 *
 * The space's slug is what `?include=space` is for. A hit answered without one — a control plane
 * that is one release behind — falls back to the Wiki itself rather than to a page built from an
 * id that names no page (`/wiki/<id>` is not a route this deployment serves).
 */
export function wikiRowHref(hit: WikiSearchRow): string {
  return hit.spaceSlug
    ? `/wiki/${encodeURIComponent(hit.spaceSlug)}/e/${encodeURIComponent(hit.id)}`
    : '/wiki';
}

/** One wiki hit: the kind's mark, the title, its trust — then kind, topic and the anchor check. */
function WikiRow({
  hit,
  active,
  onHover,
  onOpen,
}: {
  hit: WikiSearchRow;
  active: boolean;
  onHover: () => void;
  onOpen: () => void;
}) {
  const { t } = useLocale();
  const anchor = wikiAnchorMark({ anchorState: hit.anchorState, anchorCheckedRef: hit.anchorCheckedRef ?? null });
  return (
    <div
      className={`ssearch-row${active ? ' active' : ''}`}
      onMouseEnter={onHover}
      onClick={onOpen}
    >
      <WikiKindMark kind={hit.kind} />
      <div className="ssearch-body">
        <div className="ssearch-title-line">
          <span className="ssearch-title">{hit.title}</span>
          <WikiTrustBadge trust={hit.trust} />
        </div>
        <div className="ssearch-meta">
          <span className="ssearch-workspace">{wikiKindWord(hit.kind)}</span>
          <span>{hit.topics?.[0] ?? t('sessions.listSearchNoTopic')}</span>
          {anchor && <WikiAnchorMark mark={anchor} />}
        </div>
      </div>
    </div>
  );
}

/**
 * The ⌘K search palette. Mounted once by the app shell, so it works from every route.
 *
 * It searches across everything the sidebar can't reach in one place: every workspace, every runner,
 * and the Completed / Trash scopes as well as Open. With an empty query it lists
 * recents, which makes the same keystroke a fast session switcher.
 *
 * ⌘K LISTS SESSIONS ONLY. The wiki is searched by the same palette opened from the Wiki page's
 * search line (`openWikiSearch`), and then it lists entries only. Entries come from `/wiki/search`
 * (`wikiSearchQuery`) and are drawn by `WikiRow` rather than pushed through `SessionSearchHit`: a
 * wiki entry is not a session — the session shape has no room for a kind, a trust or a topic — and
 * a session hit's click goes to `/sessions/<id>`, which is not where an entry lives (design §6,
 * `GET /wiki/search`).
 */
export interface SearchRow {
  key: string;
  hit: SessionSearchHit | WikiSearchRow;
  kind: 'session' | 'wiki';
}
export function SessionSearch() {
  const { t, segments } = useLocale();
  const [open, setOpen] = useState(false);
  // What this opening searches: sessions (⌘K, the session column) or the wiki (the Wiki page).
  const [mode, setMode] = useState<'sessions' | 'wiki'>('sessions');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  // The folder this search is narrowed to, taken from the list when the palette opens.
  const [scope, setScope] = useState<SessionSearchScope | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  // ⌘K / Ctrl+K from anywhere. Deliberately NOT skipped while an input or the composer has focus:
  // it carries a modifier, so it can't collide with typing, and "search from wherever I am" is the
  // whole point. `/` is not bound — it would collide with the composer's slash-command menu.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Esc is handled here rather than left to the dialog, whose own Esc only fires while focus
      // sits inside it. Focus lands in the field when the palette opens, but anything that moves it
      // out — tabbing to another window and back, a click that ends up on the body — would silently
      // kill the key while the footer still promises "esc close". Not preventDefault'd, and a no-op
      // state set while closed, so every other Esc consumer (the composer's slash menu, an open
      // dropdown) is unaffected.
      if (e.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (e.key !== 'k' && e.key !== 'K') return;
      if (!e.metaKey && !e.ctrlKey) return;
      if (e.altKey || e.shiftKey) return;
      e.preventDefault();
      setMode('sessions');
      setOpen((v) => !v);
    };
    const onOpen = (): void => {
      setMode('sessions');
      setOpen(true);
    };
    const onOpenWiki = (): void => {
      setMode('wiki');
      setOpen(true);
    };
    // Capture phase, which on `window` is the very first stop of the whole dispatch. Keyboard
    // extensions (Vimium and friends) bind Esc at document capture to blur the focused field and
    // swallow the key, so a bubble-phase listener never sees the first press: it only unfocuses
    // the search box, and closing takes a second Esc. Capturing here means the palette gets the
    // key first. Still nothing is preventDefault'd or stopped, so those extensions — and every
    // other Esc/⌘K consumer — keep receiving it.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener(OPEN_WIKI_EVENT, onOpenWiki);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener(OPEN_WIKI_EVENT, onOpenWiki);
    };
  }, []);

  // Opening starts from a clean slate: the previous query's results are never what you want next.
  useEffect(() => {
    if (!open) return;
    setQ('');
    setDebounced('');
    setActive(0);
    // The wiki has no folders: a wiki search is never scoped.
    setScope(mode === 'wiki' ? null : listScope);
  }, [open, mode]);
  const unscope = (): void => {
    setScope(null);
    inputRef.current?.focus();
  };

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q]);

  const search = useQuery({
    ...sessionSearchQuery(debounced.trim(), scope?.folderId ?? null),
    enabled: open && mode === 'sessions',
    // Hold the previous results while the next query is in flight, so the list doesn't blank out
    // between keystrokes.
    placeholderData: keepPreviousData,
  });

  // The wiki palette's read. Without a query there is nothing to look up.
  const isWiki = mode === 'wiki';
  const wiki = useQuery({
    ...wikiSearchQuery(debounced.trim()),
    enabled: open && isWiki && debounced.trim() !== '',
  });

  const hits = useMemo(() => (isWiki ? [] : (search.data?.hits ?? [])), [isWiki, search.data]);
  const wikiHits = useMemo(() => (isWiki ? (wiki.data?.hits ?? []) : []), [isWiki, wiki.data]);
  const rows = useMemo<SearchRow[]>(
    () =>
      isWiki
        ? wikiHits.map((hit) => ({ key: `wiki:${hit.id}`, hit, kind: 'wiki' as const }))
        : hits.map((hit) => ({ key: `session:${hit.id}`, hit, kind: 'session' as const })),
    [isWiki, wikiHits, hits],
  );

  // Any new result set re-homes the selection to the top; keeping the old index would leave the
  // highlight on an unrelated row.
  useEffect(() => setActive(0), [search.data, wiki.data]);

  const openRow = useCallback(
    (row: SearchRow | undefined) => {
      if (!row) return;
      setOpen(false);
      if (row.kind === 'wiki') navigate(wikiRowHref(row.hit as WikiSearchRow));
      else navigate(`/sessions/${encodeId((row.hit as SessionSearchHit).id)}`);
    },
    [navigate],
  );

  // The search field is the palette's only control, so focus leaving it means the palette is dead
  // weight — close it. That is also what makes one Esc enough: a keyboard extension (Vimium and
  // friends) treats the first Esc as "leave insert mode", blurs the field and swallows the key
  // with stopImmediatePropagation, which beats even the window-capture listener above and left the
  // palette sitting there until a second press. A click on the palette's own chrome carries a
  // relatedTarget — the dialog is tabindex="-1" and takes the focus — so it doesn't count, and
  // neither does the field going quiet because the whole window moved to another app.
  const onInputBlur = (e: React.FocusEvent<HTMLInputElement>): void => {
    if (e.relatedTarget || !document.hasFocus()) return;
    setOpen(false);
  };

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Backspace' && scope && q === '') {
      e.preventDefault();
      setScope(null);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, rows.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openRow(rows[active]);
    }
  };

  // Keep the highlighted row visible while arrowing past the fold.
  useEffect(() => {
    listRef.current?.querySelector('.ssearch-row.active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const trimmed = debounced.trim();
  const tooShortForContent = !isWiki && trimmed.length > 0 && search.data?.contentSearched === false;
  // Two things produce contentSearched:false and they need different sentences: a query still
  // being typed, and a long query the server had to broaden into words that are individually
  // below the floor (a Chinese query segments into 2-character words). Only the first is fixed by
  // typing more.
  const isShort = [...trimmed].length < CONTENT_MIN_CHARS;
  const missingChars = Math.max(1, CONTENT_MIN_CHARS - [...trimmed].length);
  // The palette shows one page and has no way to ask for a second, so a capped result set has to
  // say so — otherwise "20 hits" for a common word reads as the whole answer.
  const total = search.data?.total ?? hits.length;
  const capped = total > hits.length;

  return (
    // Sits high on the screen like every other command palette (88px down, see .ssearch-modal), with
    // no title row, close button or footer of a dialog: the field is the palette's one control.
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title={null}
      closable={false}
      width={640}
      initialFocus={inputRef}
      className="ssearch-modal"
    >
      <div className="ssearch-head">
        <SearchOutlined className="ssearch-head-icon" />
        {scope && (
          <span className="ssearch-scope">
            <FolderOutlined />
            <span className="ssearch-scope-name">{scope.name}</span>
            <Tooltip content={t('sessions.listSearchEverywhere')} side="bottom">
              <button
                type="button"
                className="ssearch-scope-remove"
                aria-label={t('sessions.listSearchEverywhere')}
                // Keeps the field's focus, whose blur would close the palette.
                onMouseDown={(e) => e.preventDefault()}
                onClick={unscope}
              >
                <CloseOutlined />
              </button>
            </Tooltip>
          </span>
        )}
        <input
          ref={inputRef}
          className="ssearch-input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onInputKey}
          onBlur={onInputBlur}
          placeholder={isWiki ? WIKI_SEARCH_PLACEHOLDER : scope ? searchPlaceholderIn(scope.name, t) : t('sessions.listSearchPlaceholder')}
          spellCheck={false}
          autoComplete="off"
        />
        {(search.isFetching || wiki.isFetching) && <Spinner size="small" />}
      </div>

      <div className="ssearch-list" ref={listRef}>
        {wikiHits.map((hit, i) => (
          <WikiRow
            key={hit.id}
            hit={hit}
            active={i === active}
            onHover={() => setActive(i)}
            onOpen={() => openRow(rows[i])}
          />
        ))}
        {isWiki && trimmed !== '' && wikiHits.length === 0 && !wiki.isFetching && (
          <div className="ssearch-empty">{wikiEmpty(trimmed, t)}</div>
        )}
        {!isWiki && hits.length === 0 && !search.isFetching && (
          <div className="ssearch-empty">
            {scope ? (
              <>
                {searchEmptyIn(scope.name, trimmed, t)}
                <button
                  type="button"
                  className="ssearch-empty-widen"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={unscope}
                >
                  {t('sessions.listSearchEverywhere')}
                </button>
              </>
            ) : trimmed ? t('sessions.listSearchEmptyMatch', { query: trimmed }) : t('sessions.listSearchEmpty')}
          </div>
        )}
        {hits.map((hit, i) => {
          const badge = scopeBadge(hit, t);
          const matchKey = hit.matchField in MATCH_KEY ? MATCH_KEY[hit.matchField as keyof typeof MATCH_KEY] : undefined;
          const at = i;
          return (
            <div
              key={hit.id}
              className={`ssearch-row${at === active ? ' active' : ''}`}
              onMouseEnter={() => setActive(at)}
              onClick={() => openRow(rows[at])}
            >
              <StatusIcon session={hit} />
              <div className="ssearch-body">
                <div className="ssearch-title-line">
                  <span className="ssearch-title">{hit.title}</span>
                  {badge && <span className="ssearch-badge">{badge}</span>}
                </div>
                <div className="ssearch-meta">
                  {hit.agent?.name && <span className="ssearch-workspace">{hit.agent.name}</span>}
                  <span>{statusLabel(hit, null, null, null, t)}</span>
                  <SessionMarkChips marks={sessionMarks(hit)} />
                  {matchKey && <span className="ssearch-in">{t(matchKey)}</span>}
                </div>
                {hit.snippet && hit.matchField !== 'title' && (
                  <div className="ssearch-snippet">
                    {/* Highlighted with the query the server echoed back, not the one in the box:
                        both it and the snippet have had their markdown marks stripped, so pasting
                        "the **merge** button" still lights up the phrase inside the result. */}
                    {splitHighlight(hit.snippet, search.data?.q ?? trimmed).map((seg, si) =>
                      seg.match ? <mark key={si}>{seg.text}</mark> : <span key={si}>{seg.text}</span>,
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="ssearch-foot">
        {tooShortForContent ? (
          <span className="ssearch-hint-warn">
            {isShort ? (
              t('sessions.listSearchTypeMore', { count: missingChars })
            ) : (
              t('sessions.listSearchByWord')
            )}
          </span>
        ) : (
          <span>
            {isWiki
              ? t(trimmed ? 'sessions.listSearchWikiFoot' : 'sessions.listSearchWikiIdle')
              : !trimmed
                ? scope ? searchFootIdleIn(scope.name, t) : t('sessions.listRecentSessions')
                : capped
                  ? t('sessions.listSearchTop', { shown: String(hits.length), total: String(total) })
                  : t('sessions.listSearchFoot')}
          </span>
        )}
        <span className="ssearch-keys">
          {scope && <span className="ssearch-scope-hint">{t('sessions.listSearchRemoveHint')}</span>}
          {renderSegments(segments('sessions.listSearchKeys'), {
            0: (key) => <kbd>{key}</kbd>,
            1: (key) => <kbd>{key}</kbd>,
            2: (key) => <kbd>{key}</kbd>,
          })}
        </span>
      </div>
    </Dialog>
  );
}
