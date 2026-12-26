import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOutlined, CloseOutlined, DownOutlined, FileTextOutlined, FolderOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { t as englishT, type createTranslator, WIKI_LIMITS, type SessionSearchHit, type WikiDocSearchHit, type WikiSearchRow } from '@orbit/shared';
import { encodeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import { sessionSearchQuery, wikiSearchQuery, wikiSpacesQuery } from '../lib/queries';
import { splitHighlight } from '../lib/searchHighlight';
import { sessionMarks } from '../lib/sessionDisplay';
import { sessionLifecycleStateOf } from '../lib/sessionState';
import { wikiAnchorMark, wikiKindWord } from '../lib/wiki';
import { wikiSpaceNames } from '../lib/wikiSpace';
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
/** The wiki whose page the search was opened from: the palette's chip, until it is taken off. */
export interface WikiSearchScope {
  spaceId: string;
  name: string;
}
/** Opens the same palette over the wiki instead: the Wiki page's search line, scoped to the wiki it is in, and the
 *  all-wikis page's, scoped to none. ⌘K itself lists sessions only, so this is the one way in to wiki entries. */
const OPEN_WIKI_EVENT = 'orbit:open-wiki-search';
export const openWikiSearch = (scope: WikiSearchScope | null = null): void => {
  window.dispatchEvent(new CustomEvent(OPEN_WIKI_EVENT, { detail: scope }));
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
export const wikiEmptyIn = (wiki: string, q: string, t: TranslateFn = englishT): string => t('sessions.listSearchWikiEmptyIn', { wiki, query: q });
/** The palette's two groups. */
export const WIKI_GROUP_DOCS = englishT('sessions.listSearchWikiGroupDocs');
export const WIKI_GROUP_ENTRIES = englishT('sessions.listSearchWikiGroupEntries');
/** How many sections show before "Show all". */
export const WIKI_DOCS_FIRST = 5;
/** The row that opens the rest of the sections in place: all of them, or as many as the server sends. */
export const wikiShowAll = (sent: number, total: number, t: TranslateFn = englishT): string =>
  sent < total
    ? t('sessions.listSearchWikiShowTopSections', { sent: String(sent), total: String(total) })
    : t('sessions.listSearchWikiShowAllSections', { total: String(total) });
/** The foot once the wiki has answered. An answer is one page, so a full one is the top of what matches. */
export const wikiFootFound = (entries: number, docs = { sent: 0, total: 0 }, t: TranslateFn = englishT): string =>
  [
    docs.sent < docs.total
      ? t('sessions.listSearchWikiTopSections', { sent: String(docs.sent), total: String(docs.total) })
      : docs.total > 0
        ? t('sessions.listSearchWikiFoundSections', { count: docs.total })
        : null,
    entries >= WIKI_LIMITS.searchLimitMax
      ? t('sessions.listSearchWikiTop', { count: String(entries) })
      : entries > 0
        ? t('sessions.listSearchWikiFound', { count: entries })
        : null,
  ].filter(Boolean).join(' · ') || t('sessions.listSearchWikiNoResults');
/** The foot when the server left the documents out of the search: a path, or a query too short for them. */
export const WIKI_FOOT_PATH = englishT('sessions.listSearchWikiFootPath');
export const WIKI_FOOT_SHORT = englishT('sessions.listSearchWikiFootShort');
/** A wiki search that failed, which is not one that found nothing, and its way to ask again. */
export const WIKI_SEARCH_FAILED = englishT('sessions.listSearchWikiFailed');
export const WIKI_SEARCH_RETRY = englishT('common.retry');
/** What the field's Backspace does to a wiki's chip. */
export const WIKI_SCOPE_HINT = englishT('sessions.listSearchWikiScopeHint');
/** What a wiki row says when the entry is filed under no topic. */
export const WIKI_ROW_NO_TOPIC = englishT('sessions.listSearchNoTopic');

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

/** Where a document row's click goes: its section, on the document's page. */
export const wikiDocHref = (hit: WikiDocSearchHit): string =>
  `/wiki/${encodeURIComponent(hit.spaceSlug)}/d/${encodeURIComponent(hit.docSlug)}#sec-${encodeURIComponent(hit.sectionKey)}`;

const WIKI_LIST_ID = 'ssearch-wiki-list';
const wikiOptionId = (index: number): string => `${WIKI_LIST_ID}-${index}`;

/** One section of a document: where it is, and the sentence that matched with the matches marked. */
function WikiDocRow({
  id,
  hit,
  q,
  wiki,
  active,
  onHover,
  onOpen,
}: {
  id: string;
  hit: WikiDocSearchHit;
  q: string;
  wiki: string | null;
  active: boolean;
  onHover: () => void;
  onOpen: () => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      className={`ssearch-row${active ? ' active' : ''}`}
      onMouseEnter={onHover}
      onClick={onOpen}
    >
      <FileTextOutlined className="ssearch-doc" />
      <div className="ssearch-body">
        <div className="ssearch-title-line">
          <span className="ssearch-title">
            {hit.docTitle} <span className="ssearch-sep">›</span> {hit.sectionTitle}
          </span>
          {wiki && (
            <span className="ssearch-wiki">
              <BookOutlined /> {wiki}
            </span>
          )}
        </div>
        {hit.snippet && (
          <div className="ssearch-snippet">
            {splitHighlight(hit.snippet, q).map((seg, i) =>
              seg.match ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>,
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** One wiki hit: the kind's mark, the title, its trust — then kind, topic and the anchor check. `wiki` names the wiki it
 *  is in, when the search spans more than one. */
function WikiRow({
  id,
  hit,
  wiki,
  active,
  onHover,
  onOpen,
}: {
  id: string;
  hit: WikiSearchRow;
  wiki: string | null;
  active: boolean;
  onHover: () => void;
  onOpen: () => void;
}) {
  const { t } = useLocale();
  const anchor = wikiAnchorMark({ anchorState: hit.anchorState, anchorCheckedRef: hit.anchorCheckedRef ?? null });
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      className={`ssearch-row${active ? ' active' : ''}`}
      onMouseEnter={onHover}
      onClick={onOpen}
    >
      <WikiKindMark kind={hit.kind} />
      <div className="ssearch-body">
        <div className="ssearch-title-line">
          <span className="ssearch-title">{hit.title}</span>
          <WikiTrustBadge trust={hit.trust} />
          {wiki && (
            <span className="ssearch-wiki">
              <BookOutlined /> {wiki}
            </span>
          )}
        </div>
        <div className="ssearch-meta">
          <span className="ssearch-workspace">{wikiKindWord(hit.kind, t)}</span>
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
 * search line (`openWikiSearch`), and then it lists the documents' sections and the entries only. Both
 * come from `/wiki/search` (`wikiSearchQuery`) and are drawn by rows of their own (`WikiDocRow`,
 * `WikiRow`) rather than pushed through `SessionSearchHit`: a
 * wiki entry is not a session — the session shape has no room for a kind, a trust or a topic — and
 * a session hit's click goes to `/sessions/<id>`, which is not where an entry lives (design §6,
 * `GET /wiki/search`).
 */
export type SearchRow =
  | { key: string; kind: 'session'; hit: SessionSearchHit }
  | { key: string; kind: 'wiki'; hit: WikiSearchRow }
  | { key: string; kind: 'doc'; hit: WikiDocSearchHit }
  | { key: string; kind: 'more' }
  // What the wiki palette offers in place of results, reached by the arrows and Enter as a result is.
  | { key: string; kind: 'retry' }
  | { key: string; kind: 'widen' };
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
  // The same for the wiki: the one its page is on, handed over by the opening event.
  const [wikiScope, setWikiScope] = useState<WikiSearchScope | null>(null);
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
    const onOpenWiki = (e: Event): void => {
      setMode('wiki');
      setWikiScope((e as CustomEvent<WikiSearchScope | null>).detail);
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
    // The wiki has no folders: its own scope comes with the event that opened it.
    setScope(mode === 'wiki' ? null : listScope);
  }, [open, mode]);
  const unscope = (): void => {
    setScope(null);
    setWikiScope(null);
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
    ...wikiSearchQuery(debounced.trim(), wikiScope?.spaceId ?? null),
    enabled: open && isWiki && debounced.trim() !== '',
  });
  const spaces = useQuery({ ...wikiSpacesQuery(), enabled: open && isWiki });
  const wikiNames = useMemo(() => {
    const names = wikiSpaceNames(spaces.data ?? []);
    return new Map((spaces.data ?? []).map((space) => [space.slug, names.get(space.id) ?? space.title]));
  }, [spaces.data]);
  const chip = isWiki ? wikiScope : scope;
  const wikiAsked = isWiki && debounced.trim() !== '' && !wiki.isFetching;
  const wikiFailed = wikiAsked && wiki.isError;
  const wikiNone = wikiAsked && wiki.isSuccess && wiki.data.hits.length === 0 && !wiki.data.docs?.hits.length;
  // With one wiki there is nothing wider to search.
  const canWiden = wikiNone && wikiScope !== null && spaces.data?.length !== 1;

  const hits = useMemo(() => (isWiki ? [] : (search.data?.hits ?? [])), [isWiki, search.data]);
  const wikiHits = useMemo(() => (isWiki && !wikiFailed ? (wiki.data?.hits ?? []) : []), [isWiki, wikiFailed, wiki.data]);
  const wikiDocs = isWiki && !wikiFailed ? wiki.data?.docs : undefined;
  // Whether "Show all" has been taken for this answer.
  const [allDocs, setAllDocs] = useState(false);
  const docHits = useMemo(() => (allDocs ? wikiDocs?.hits : wikiDocs?.hits.slice(0, WIKI_DOCS_FIRST)) ?? [], [allDocs, wikiDocs]);
  const moreDocs = wikiDocs !== undefined && docHits.length < wikiDocs.hits.length;
  /** Where the entries start among the rows: past the documents and their "Show all". */
  const entriesAt = docHits.length + (moreDocs ? 1 : 0);
  const rows = useMemo<SearchRow[]>(
    () =>
      isWiki
        ? wikiFailed
          ? [{ key: 'retry', kind: 'retry' as const }]
          : canWiden
            ? [{ key: 'widen', kind: 'widen' as const }]
            : [
                ...docHits.map((hit) => ({ key: `doc:${wikiDocHref(hit)}`, hit, kind: 'doc' as const })),
                ...(moreDocs ? [{ key: 'more', kind: 'more' as const }] : []),
                ...wikiHits.map((hit) => ({ key: `wiki:${hit.id}`, hit, kind: 'wiki' as const })),
              ]
        : hits.map((hit) => ({ key: `session:${hit.id}`, hit, kind: 'session' as const })),
    [isWiki, wikiFailed, canWiden, docHits, moreDocs, wikiHits, hits],
  );

  // Any new result set re-homes the selection to the top; keeping the old index would leave the
  // highlight on an unrelated row.
  useEffect(() => {
    setActive(0);
    setAllDocs(false);
  }, [search.data, wiki.data]);

  const refetchWiki = wiki.refetch;
  const openRow = useCallback(
    (row: SearchRow | undefined) => {
      if (!row) return;
      if (row.kind === 'retry' || row.kind === 'widen' || row.kind === 'more') {
        if (row.kind === 'retry') void refetchWiki();
        else if (row.kind === 'more') setAllDocs(true);
        else setWikiScope(null);
        inputRef.current?.focus();
        return;
      }
      setOpen(false);
      if (row.kind === 'doc') navigate(wikiDocHref(row.hit));
      else if (row.kind === 'wiki') navigate(wikiRowHref(row.hit));
      else navigate(`/sessions/${encodeId(row.hit.id)}`);
    },
    [navigate, refetchWiki],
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
    if (e.key === 'Backspace' && chip && q === '') {
      e.preventDefault();
      unscope();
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
        {chip && (
          <span className="ssearch-scope">
            {isWiki ? <BookOutlined /> : <FolderOutlined />}
            <span className="ssearch-scope-name">{chip.name}</span>
            <Tooltip content={isWiki ? t('wiki.searchAllPlaceholder') : t('sessions.listSearchEverywhere')} side="bottom">
              <button
                type="button"
                className="ssearch-scope-remove"
                aria-label={isWiki ? t('wiki.searchAllPlaceholder') : t('sessions.listSearchEverywhere')}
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
          placeholder={isWiki ? (wikiScope ? t('wiki.searchPlaceholder') : t('wiki.searchAllPlaceholder')) : scope ? searchPlaceholderIn(scope.name, t) : t('sessions.listSearchPlaceholder')}
          spellCheck={false}
          autoComplete="off"
          {...(isWiki && {
            role: 'combobox',
            'aria-label': wikiScope ? `${t('wiki.searchPlaceholder')}: ${wikiScope.name}` : t('wiki.searchAllPlaceholder'),
            'aria-expanded': rows.length > 0,
            'aria-controls': WIKI_LIST_ID,
            'aria-activedescendant': rows.length > 0 ? wikiOptionId(active) : undefined,
          })}
        />
        {(search.isFetching || wiki.isFetching) && <Spinner size="small" />}
      </div>

      <div
        className="ssearch-list"
        ref={listRef}
        {...(isWiki && { id: WIKI_LIST_ID, role: 'listbox', 'aria-label': t('wiki.searchPlaceholder') })}
      >
        {docHits.length > 0 && (
          <div role="group" aria-label={t('sessions.listSearchWikiGroupDocs')}>
            <div className="ssearch-group" aria-hidden>
              {t('sessions.listSearchWikiGroupDocs')} <span>{wikiDocs?.total}</span>
            </div>
            {docHits.map((hit, i) => (
              <WikiDocRow
                key={wikiDocHref(hit)}
                id={wikiOptionId(i)}
                hit={hit}
                q={wiki.data?.q ?? trimmed}
                wiki={wikiScope ? null : (wikiNames.get(hit.spaceSlug) ?? hit.spaceSlug)}
                active={i === active}
                onHover={() => setActive(i)}
                onOpen={() => openRow(rows[i])}
              />
            ))}
            {moreDocs && wikiDocs && (
              <div
                id={wikiOptionId(docHits.length)}
                role="option"
                aria-selected={active === docHits.length}
                className={`ssearch-row ssearch-more${active === docHits.length ? ' active' : ''}`}
                onMouseEnter={() => setActive(docHits.length)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openRow(rows[docHits.length])}
              >
                <DownOutlined /> {wikiShowAll(wikiDocs.hits.length, wikiDocs.total, t)}
              </div>
            )}
          </div>
        )}
        {wikiHits.length > 0 && (
          <div role="group" aria-label={t('sessions.listSearchWikiGroupEntries')}>
            <div className="ssearch-group" aria-hidden>
              {t('sessions.listSearchWikiGroupEntries')} <span>{wikiHits.length}</span>
            </div>
            {wikiHits.map((hit, i) => {
              const at = entriesAt + i;
              return (
                <WikiRow
                  key={hit.id}
                  id={wikiOptionId(at)}
                  hit={hit}
                  wiki={!wikiScope && hit.spaceSlug ? (wikiNames.get(hit.spaceSlug) ?? hit.spaceSlug) : null}
                  active={at === active}
                  onHover={() => setActive(at)}
                  onOpen={() => openRow(rows[at])}
                />
              );
            })}
          </div>
        )}
        {wikiNone && (
          <div className="ssearch-empty">{wikiScope ? wikiEmptyIn(wikiScope.name, trimmed, t) : wikiEmpty(trimmed, t)}</div>
        )}
        {wikiFailed && <div className="ssearch-empty ssearch-failed">{t('sessions.listSearchWikiFailed')}</div>}
        {(wikiFailed || canWiden) && (
          <div
            id={wikiOptionId(0)}
            role="option"
            aria-selected
            className="ssearch-row ssearch-action active"
            onClick={() => openRow(rows[0])}
          >
            {wikiFailed ? <ReloadOutlined /> : <BookOutlined />}
            {wikiFailed ? t('common.retry') : t('wiki.searchAllPlaceholder')}
          </div>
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
          <span role={isWiki ? 'status' : undefined}>
            {isWiki
              ? !trimmed
                ? t('sessions.listSearchWikiIdle')
                : wikiFailed
                  ? t('sessions.listSearchWikiFailed')
                  : wikiAsked
                    ? wikiDocs?.searched === false
                      ? trimmed.includes('/') ? t('sessions.listSearchWikiFootPath') : t('sessions.listSearchWikiFootShort')
                      : wikiFootFound(wikiHits.length, wikiDocs && { sent: wikiDocs.hits.length, total: wikiDocs.total }, t)
                    : t('sessions.listSearchWikiFoot')
              : !trimmed
                ? scope ? searchFootIdleIn(scope.name, t) : t('sessions.listRecentSessions')
                : capped
                  ? t('sessions.listSearchTop', { shown: String(hits.length), total: String(total) })
                  : t('sessions.listSearchFoot')}
          </span>
        )}
        <span className="ssearch-keys">
          {chip && <span className="ssearch-scope-hint">{isWiki ? t('sessions.listSearchWikiScopeHint') : t('sessions.listSearchRemoveHint')}</span>}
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
