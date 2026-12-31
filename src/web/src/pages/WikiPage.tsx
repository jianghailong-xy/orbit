import { PanelResizer } from '../components/ui/PanelResizer';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AppstoreOutlined, ArrowLeftOutlined, CheckOutlined, DownOutlined, HistoryOutlined, PlusOutlined, SearchOutlined, SettingOutlined } from '@ant-design/icons';
import { Menu, type MenuItem } from '../components/ui/Menu';
import { PageAccountChip } from '../components/accounts/AccountMark';
import { OrbitLinkCardsProvider } from '../components/OrbitLinkCard';
import { statusLabel } from '../components/WorkspaceView';
import { WikiActivityButton, WikiActivityPage } from '../components/WikiActivityPage';
import { WikiArticleRoute } from '../components/WikiArticlePage';
import { WikiBrowsePage } from '../components/WikiBrowsePage';
import { WikiDocRoute } from '../components/WikiDocPage';
import { WikiCard, WikiEmpty } from '../components/WikiCards';
import { WikiChatHost, WikiChatTrigger, useWikiChat } from '../components/WikiChat';
import { WikiContentsButton, WikiContentsProvider, WikiDirectory, type WikiDirectoryAt } from '../components/WikiDirectory';
import { WikiEntryDrawer } from '../components/WikiEntryDrawer';
import { WikiHome, WikiHomeState } from '../components/WikiHome';
import { WikiIndexPage } from '../components/WikiIndexPage';
import { WikiMaintenanceStatus } from '../components/WikiMaintenanceStatus';
import { WikiPlanRoute } from '../components/WikiPlanPage';
import { WikiReviewPage } from '../components/WikiReviewPage';
import { WikiRunDrawer } from '../components/WikiRunPage';
import { WikiSettingsButton } from '../components/WikiSettingsButton';
import { WikiShareButton } from '../components/WikiShareButton';
import { WikiCreateDialog } from '../components/WikiSetUpDialog';
import { WikiFirstStartCard } from '../components/WikiStartCard';
import { WikiSpacesPage } from '../components/WikiSpacesPage';
import { openWikiSearch } from '../components/SessionSearch';
import { wikiLinkHost } from '../components/WikiSources';
import { wikiEntriesQuery, wikiEntryQuery, wikiHealthQuery, wikiSpacesQuery } from '../lib/queries';
import { routeId } from '../lib/idCodec';
import type { WikiSpaceHealth } from '@orbit/shared';
import { Button } from '../components/ui/Button';
import { useToast } from '../lib/toast';
import { wikiPageRunNow } from '../lib/wikiRepoCard';
import { runWikiMaintenanceNow, useWikiWrite } from '../lib/wikiWrites';
import {
  WIKI_ENTRY_NOUN,
  WIKI_PATH,
  wikiActivityPath,
  wikiAnchorsVerified,
  wikiSpacePath,
  wikiWaitingOnYou,
  type WikiSpaceRow,
} from '../lib/wiki';
import { wikiArticlePath, wikiCount } from '../lib/wikiArticles';
import { useWikiDirectoryWidth } from '../lib/wikiDirectoryWidth';
import { wikiStatusParts, wikiStatusText } from '../lib/wikiHealth';
import { wikiDocPath, wikiDocumentCount } from '../lib/wikiDocs';
import { wikiSettingsPath } from '../lib/wikiReviewMode';
import {
  wikiSpaceNames,
  wikiSpaceOption,
  wikiWaitingIn,
  writeWikiLastSpace,
} from '../lib/wikiSpace';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../components/ui/Tooltip';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';

/**
 * The Wiki's routes, and the chrome they share.
 *
 * ONE PAGE COMPONENT, because the views differ only in the body under the header: the header — the
 * space picker, the search line, the status row — belongs to the space rather than to any one view,
 * and the drawer is an OVERLAY on whatever is behind it. That is the design's own arrangement
 * (mock 03): `/wiki/:space/e/:entry` leaves the entry's topic page in place and slides the drawer
 * over it, so the page a reader came from is still there when they close it.
 *
 * A SPACE IS A CODEBASE, addressed by slug. `/wiki` renders the all-wikis directory (`WikiSpacesPage`,
 * board docs/mocks/wiki-index, Option A) rather than auto-entering one space, so every wiki's waiting
 * count reconciles with the sidebar badge; 0 wikis keeps `WikiFirstStartCard`. Inside `/wiki/:space`,
 * the rail shows `← All wikis` above the quick-switcher dropdown (`WikiHeadSpace`, Variant 1).
 */

export type WikiRoute = 'home' | 'activity' | 'topic' | 'entry' | 'review' | 'run' | 'browse' | 'index' | 'doc' | 'plan' | 'planDoc' | 'planSection';

type SpaceRow = WikiSpaceRow;

export function WikiPage({ route }: { route: WikiRoute }) {
  useLocale();
  const spaces = useQuery(wikiSpacesQuery());
  const params = useParams();
  const asked = params.space ?? null;
  const resolved = useMemo(
    () => (asked ? (spaces.data?.find((row) => row.slug === asked) ?? null) : null),
    [spaces.data, asked],
  );
  const looked = resolved?.slug ?? null;
  useEffect(() => {
    if (looked) writeWikiLastSpace(looked);
  }, [looked]);

  // Pages outside WikiChatHost (disabled, directory, missing/loading space) own their own
  // single document panel inside BareView.
  const docPanel = (content: React.ReactNode) => <div className="app-view--doc panel">{content}</div>;

  // The server has not switched the wiki on for this account (WIKI_DISABLED): every route below it
  // would be refused, so the page says why instead of drawing a wiki with nothing in it.
  if (spaces.data === null) {
    return docPanel(
      <WikiFrame space={null}>
        <WikiEmpty>{currentTranslator().t('wiki.disabledNote')}</WikiEmpty>
      </WikiFrame>,
    );
  }
  if (!asked) {
    if (spaces.isSuccess) {
      return docPanel(
        spaces.data.length > 0 ? (
          <WikiSpacesPage spaces={spaces.data} />
        ) : (
          <WikiFrame space={null}>
            <WikiFirstStartCard />
          </WikiFrame>
        ),
      );
    }
    return docPanel(<WikiFrame space={null}>{spaces.isPending ? null : <WikiEmpty>{currentTranslator().t('wiki.noSpaces')}</WikiEmpty>}</WikiFrame>);
  }
  if (spaces.isSuccess && !resolved) {
    return docPanel(
      <WikiFrame space={null}>
        <WikiCard title={currentTranslator().t('wiki.title')}>
          <WikiEmpty>{currentTranslator().t('wiki.noSuchSpace')}</WikiEmpty>
        </WikiCard>
      </WikiFrame>,
    );
  }
  if (!resolved) {
    // Still reading the list (a page opened by its address, before the drawer read it): nothing is known
    // yet, so nothing is said — not that there is no space.
    return docPanel(<WikiFrame space={null}>{spaces.isPending ? null : <WikiEmpty>{currentTranslator().t('wiki.noSpaces')}</WikiEmpty>}</WikiFrame>);
  }

  const space: SpaceRow = resolved;
  // Every other page of the space wears the chat's round button and docks its panel (design §3–§4): one host
  // over all of them, so turning a page keeps the panel and what its composer holds.
  return (
    <WikiChatHost space={space} route={route}>
      <WikiSpaceRoute route={route} space={space} spaces={spaces.data ?? [space]} />
    </WikiChatHost>
  );
}

/** A page of one space, under the chat's host: the routes' bodies, each in the frame its view wears. */
function WikiSpaceRoute({ route, space, spaces }: { route: WikiRoute; space: SpaceRow; spaces: SpaceRow[] }) {
  useLocale();
  const params = useParams();
  if (route === 'run') return <RunRoute space={space} runParam={params.run ?? ''} />;
  if (route === 'review') {
    return (
      <WikiFrame space={space}>
        <WikiReviewPage spaceSlug={space.slug} />
      </WikiFrame>
    );
  }
  // What the home said besides its content (design §12.3.2): the status row moves under its title.
  if (route === 'activity') {
    return (
      <WikiFrame space={space} at={{ view: 'activity' }}>
        <WikiActivityPage key={space.slug} space={space} spaces={spaces} status={<WikiStatusRow space={space} />} />
      </WikiFrame>
    );
  }
  if (route === 'topic') {
    const topic = params.topic ?? '';
    const part = wikiPartParam(params.part);
    return (
      <WikiFrame space={space} at={{ view: 'topic', topic, part }}>
        <WikiArticleRoute spaceId={space.id} spaceSlug={space.slug} topicSlug={topic} part={part} />
      </WikiFrame>
    );
  }
  // A document of the confirmed plan (mocks 23–24), and the plan itself (mocks 21–22) with a phone's page
  // for one of its documents and one of their sections.
  if (route === 'doc') {
    const slug = params.doc ?? '';
    return (
      <WikiFrame space={space} at={{ view: 'doc', slug }}>
        <WikiDocRoute spaceId={space.id} spaceSlug={space.slug} slug={slug} />
      </WikiFrame>
    );
  }
  if (route === 'plan' || route === 'planDoc' || route === 'planSection') {
    const section = Number(params.section ?? 0);
    return (
      <WikiFrame space={space} at={{ view: 'plan' }}>
        <WikiPlanRoute
          spaceId={space.id}
          spaceSlug={space.slug}
          docSlug={route === 'plan' ? null : (params.doc ?? null)}
          section={route === 'planSection' && Number.isInteger(section) && section > 0 ? section : null}
        />
      </WikiFrame>
    );
  }
  if (route === 'browse') {
    return (
      <WikiFrame space={space} at={{ view: 'browse' }}>
        <WikiBrowsePage spaceId={space.id} spaceSlug={space.slug} />
      </WikiFrame>
    );
  }
  if (route === 'index') {
    return (
      <WikiFrame space={space} at={{ view: 'index' }}>
        <WikiIndexPage spaceId={space.id} spaceSlug={space.slug} />
      </WikiFrame>
    );
  }
  if (route === 'entry') {
    return <EntryRoute space={space} entryParam={params.entry ?? ''} />;
  }
  return (
    <WikiFrame space={space} at={{ view: 'home' }}>
      <WikiHome space={space} />
    </WikiFrame>
  );
}

/** A subtopic article's number from its URL segment; anything that is not one is the topic's own article. */
function wikiPartParam(raw: string | undefined): number {
  const part = Number(raw ?? 0);
  return Number.isInteger(part) && part > 0 ? part : 0;
}

/**
 * `/wiki/:space/e/:entry`: the entry's own first topic stays behind the drawer.
 *
 * Its FIRST topic, because that is the page a reader would have come from and where its title and
 * facts were read. An entry filed under nothing has no such page, so the drawer opens over the
 * space's home instead of over a topic that does not exist.
 *
 * AN ENTRY OPENED FROM AN ARTICLE'S FOOTNOTE keeps that article behind it instead: the footnote says
 * where it came from (`state.wikiBack`), and closing the drawer returns to the sentence the reader
 * was on rather than to whichever topic the entry names first.
 */
function EntryRoute({ space, entryParam }: { space: SpaceRow; entryParam: string }) {
  useLocale();
  const navigate = useNavigate();
  const location = useLocation();
  const entryId = routeId(entryParam) ?? entryParam;
  const entry = useQuery(wikiEntryQuery(entryId));
  const from = (location.state as { wikiBack?: { topic?: string; part?: number; doc?: string } } | null)?.wikiBack ?? null;
  // An entry opened from a document's footnote or its entries keeps that document behind it.
  const doc = from?.doc ?? null;
  const topic = doc ? null : (from?.topic ?? entry.data?.topics?.[0] ?? null);
  const part = from?.part ?? 0;
  const back = doc ? wikiDocPath(space.slug, doc) : topic ? wikiArticlePath(space.slug, topic, part) : wikiSpacePath(space.slug);

  return (
    // The drawer draws its sources with the conversation's own link cards, and those ask a provider
    // for what has been registered with it — so the drawer needs one of its own here, because
    // `WikiFrame` mounts its provider inside the page it draws and the drawer is a SIBLING of that
    // page rather than a child of it.
    <OrbitLinkCardsProvider stateWord={statusLabel} host={wikiLinkHost()}>
      <div className="wk-with-drawer">
        <div className="wk-drawer-bg" aria-hidden="true">
          {doc ? (
            <WikiFrame space={space} at={{ view: 'doc', slug: doc }}>
              <WikiDocRoute spaceId={space.id} spaceSlug={space.slug} slug={doc} />
            </WikiFrame>
          ) : topic ? (
            <WikiFrame space={space} at={{ view: 'topic', topic, part }}>
              <WikiArticleRoute spaceId={space.id} spaceSlug={space.slug} topicSlug={topic} part={part} />
            </WikiFrame>
          ) : (
            <WikiFrame space={space} at={{ view: 'home' }}>
              <WikiHome space={space} />
            </WikiFrame>
          )}
        </div>
        <button type="button" className="wk-scrim" aria-label={currentTranslator().t('wiki.close')} onClick={() => navigate(back)} />
        <WikiEntryDrawer entryId={entryId} spaceSlug={space.slug} onClose={() => navigate(back)} />
      </div>
    </OrbitLinkCardsProvider>
  );
}

/**
 * `/wiki/:space/run/:run`: one run as a drawer over the space's home, the way an entry's drawer
 * stands over the page it was opened from (mock 17 ⑧).
 */
function RunRoute({ space, runParam }: { space: SpaceRow; runParam: string }) {
  useLocale();
  const navigate = useNavigate();
  const changesetId = routeId(runParam) ?? runParam;
  const back = wikiSpacePath(space.slug);
  return (
    <div className="wk-with-drawer">
      <div className="wk-drawer-bg" aria-hidden="true">
        <WikiFrame space={space} at={{ view: 'home' }}>
          <WikiHome space={space} />
        </WikiFrame>
      </div>
      <button type="button" className="wk-scrim" aria-label={currentTranslator().t('wiki.close')} onClick={() => navigate(back)} />
      <WikiRunDrawer spaceSlug={space.slug} changesetId={changesetId} onClose={() => navigate(back)} />
    </div>
  );
}

/**
 * The chrome every Wiki view wears: the title row (the space, Contents, Activity, Settings, Share — no New entry since
 * board 45: an entry of the owner's own is said in the chat, whose card writes it as theirs)
 * and the search line. On a desktop beside the directory they are the directory's column instead: the space's name
 * as its title (board docs/mocks/wiki-rail-name), Activity among the rows and Settings and Share at its foot (board docs/mocks/wiki-rail ③). It is the project page's own title row and toolbar, which is
 * what the design's mock links and draws — the counts are the page's counts, not a new row of numbers.
 *
 * ONLY ACTIVITY HAS THE STATUS ROW (design §12.3.1, board docs/mocks/wiki-rail ③): the line under the home's head says
 * what the space holds (`WikiHomeState`, mocks 30 ③ and 33 ①), how the space is kept is Activity's, and a reading
 * page leaves it out; the desktop column's Activity row carries its dot.
 *
 * THE DIRECTORY STANDS BESIDE EVERY READING VIEW (`at`: the home, a topic's article, Browse, the
 * index — mocks 11, 13, 15): a column on a desktop, and on anything narrower the Contents drawer the
 * head's list button opens. On a phone a reading view other than the home also drops the head — its
 * crumb row carries the list button instead (mock 14 ①). Review and the settings are not reading
 * views and keep the frame as it was.
 *
 * ACTIVITY (design §12.3.2) stands beside the directory too, with none of its rows lit, under the home's
 * head and its line, and takes the status row under its own title (mock 33 ④ ⑤); a phone draws it
 * under its own head instead of this one (mock 31 ②), as Review's mock does (09).
 */
function WikiFrame({
  space,
  at = null,
  children,
}: {
  space: SpaceRow | null;
  at?: WikiDirectoryAt | null;
  children: React.ReactNode;
}) {
  useLocale();
  const spaces = useQuery(wikiSpacesQuery());
  const rows = spaces.data ?? (space ? [space] : []);
  const activity = at?.view === 'activity';
  const home = at?.view === 'home';
  const reading = Boolean(at && !home && !activity);
  const railed = Boolean(space && at);
  const column = useWikiDirectoryWidth();
  const wikiChat = useWikiChat();
  const isMobile = (wikiChat?.windowWidth ?? 1440) <= 960;
  // Mount exactly one `<PageChatButton />`: inside `.wk-actions` whenever `.wk-title-row` is shown, or in the sticky
  // top-right `.wk-chat-corner` slot when `.wk-title-row` is hidden (railed desktop, or phone reading/activity/review).
  const titleRowHidden = isMobile ? reading || activity || (!at && Boolean(space)) : railed && !(wikiChat?.folds ?? false);
  // A desktop draws the space's name and the directory as one column (boards docs/mocks/wiki-rail ③, wiki-rail-name); the
  // head row and the search line above stay for a phone and for a docked chat that folds the column away; the column has
  // the same line under the name. Only one of the two is ever drawn (index.css).
  const openSearch = () =>
    openWikiSearch(space && { spaceId: space.id, name: wikiSpaceNames(rows).get(space.id) ?? space.title });
  const search = (
    <div className="wk-search" role="search">
      {/* Opens the search palette over this wiki: ⌘K itself lists sessions only. */}
      <button type="button" className="wk-search-open" onClick={openSearch}>
        <SearchOutlined className="ic" />
        <span className="grow">{currentTranslator().t('wiki.searchPlaceholder')}</span>
      </button>
    </div>
  );

  const page = (
    <div
      className={`wk-page${at && !home && !activity ? ' wk-page--reading' : ''}${activity ? ' wk-page--activity' : ''}${space && at ? ' wk-page--railed' : ''}`}
      style={{ '--wk-dir-w': `${column.width}px` } as CSSProperties}
    >
      <div className="wk-title-row">
        {/* With a space, ← All wikis sits over its name (board docs/mocks/wiki-index Variant 1); without one, the Wiki's. */}
        {space ? (
          <div className="wk-title-stack">
            <Link className="wk-all-wikis-back" to={WIKI_PATH}>
              <ArrowLeftOutlined className="ic" />
              <span>{currentTranslator().t('wiki.allWikis')}</span>
            </Link>
            <h1 className="page-title wk-name-title">
              <WikiHeadSpace space={space} spaces={rows} />
              <PageAccountChip />
            </h1>
          </div>
        ) : (
          <div className="tasks-title-row">
            <h1 className="page-title">{currentTranslator().t('wiki.title')}</h1>
            <PageAccountChip />
          </div>
        )}
        <div className="wk-actions">
          {space && at && <WikiContentsButton />}
          {space && <WikiActivityButton spaceSlug={space.slug} waiting={wikiWaitingIn(space)} on={activity} />}
          {space && <WikiSettingsButton spaceSlug={space.slug} />}
          {space && <WikiShareButton spaceId={space.id} spaceSlug={space.slug} />}
          {space && !titleRowHidden && <WikiChatTrigger />}
        </div>
      </div>

      {/* The home has no status row, so Run now stands at the end of its content line, or beside Agent in the corner
          when Agent is there; Activity's is in its status row. */}
      {space && (home || activity) && (
        <WikiHomeState spaceId={space.id} action={home && !titleRowHidden ? <WikiHomeRunNow spaceId={space.id} /> : undefined} />
      )}

      {space && search}

      {space && at ? (
        <div className={`wk-layout${home ? ' home' : ''}`}>
          <div className="wk-dir-col autohide-scrollbar">
            {/* The space's name alone, in the heading's type (board docs/mocks/wiki-rail-name B): the app's sidebar
                already lights Wiki. The search under it stays put while the rows scroll (docs/mocks/wiki-page-search). */}
            <div className="wk-rail-top">
              <Link className="wk-all-wikis-back" to={WIKI_PATH}>
                <ArrowLeftOutlined className="ic" />
                <span>{currentTranslator().t('wiki.allWikis')}</span>
              </Link>
              <h1 className="page-title wk-name-title wk-rail-head">
                <WikiHeadSpace space={space} spaces={rows} />
                <PageAccountChip />
              </h1>
              {search}
            </div>
            <WikiDirectory
              spaceId={space.id}
              spaceSlug={space.slug}
              at={at}
              draftSlot
              activity={<WikiActivityRow space={space} waiting={wikiWaitingIn(space)} on={activity} />}
            />
            <div className="wk-rail-foot">
              <WikiSettingsButton spaceSlug={space.slug} />
              <WikiShareButton spaceId={space.id} spaceSlug={space.slug} />
            </div>
            <PanelResizer className="wk-dir-resizer" aria-label={currentTranslator().t('wiki.resizeDirectory')} {...column.handleProps} />
          </div>
          <div className="wk-main">{children}</div>
        </div>
      ) : (
        <div className="wk-body">{children}</div>
      )}

      {space && titleRowHidden && (
        <div className="wk-chat-corner">
          {home && <WikiHomeRunNow spaceId={space.id} />}
          {/* These are a phone's pages without the search line: a reading page, Activity and Review. */}
          {isMobile && <Button className="wk-corner-search" icon={<SearchOutlined />} aria-label={currentTranslator().t('wiki.searchPlaceholder')} onClick={openSearch} />}
          <WikiChatTrigger />
        </div>
      )}
    </div>
  );

  return (
    <OrbitLinkCardsProvider stateWord={statusLabel} host={wikiLinkHost()}>
      {space && at ? (
        <WikiContentsProvider spaceId={space.id} spaceSlug={space.slug} at={at}>
          {page}
        </WikiContentsProvider>
      ) : (
        page
      )}
    </OrbitLinkCardsProvider>
  );
}

/**
 * Activity as the desktop column's row (board docs/mocks/wiki-rail ③): the head button's amber count, and a dot when the
 * status line Activity carries has one, coloured as that line colours it — so a broken maintenance shows from every page
 * though the line itself is drawn on Activity alone.
 */
function WikiActivityRow({ space, waiting, on }: { space: SpaceRow; waiting: number; on: boolean }) {
  useLocale();
  const health = useQuery(wikiHealthQuery(space.id));
  const parts = health.data?.maintenance ? wikiStatusParts(health.data, Date.now()) : [];
  const dots = parts.filter((part) => part.mark === 'dot' && (part.tone === 'error' || part.tone === 'warn'));
  const tone = dots.some((part) => part.tone === 'error') ? 'error' : dots.length > 0 ? 'warn' : null;
  return (
    <Link className={`wk-toc-item${on ? ' active' : ''}`} data-row-focus="" to={wikiActivityPath(space.slug)} aria-current={on ? 'page' : undefined}>
      <span className="tp-ico">
        <HistoryOutlined />
      </span>
      <span className="lb">{currentTranslator().t('wiki.activity')}</span>
      {tone && <Tooltip content={wikiStatusText(dots)} align="end" delay={TEXT_TOOLTIP_DELAY_MS}><span className={`wk-toc-alarm wk-toc-alarm--${tone}`} role="img" aria-label={wikiStatusText(dots)} /></Tooltip>}
      {waiting > 0 && (
        <Tooltip content={wikiWaitingOnYou(waiting)} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="tp-count needs-you">
            {waiting}
          </span>
        </Tooltip>
      )}
    </Link>
  );
}

/**
 * The head's space (design §12.3.4, mock 31 ④): a menu, one space or several, since it is the way to New wiki…
 * (no sidebar has that row; board 47) — closed, the name alone; open, every space with what waits in
 * it, then New wiki… under a divider (docs/wiki-explicit-creation-design.md §3.4), which opens the Create
 * wiki form and leaves the head on this space. The name is the repository's (`wikiSpaceNames`), not the slug.
 */
function WikiHeadSpace({ space, spaces }: { space: SpaceRow; spaces: readonly SpaceRow[] }) {
  useLocale();
  const navigate = useNavigate();
  const names = useMemo(() => wikiSpaceNames(spaces), [spaces]);
  const [creating, setCreating] = useState(false);
  const name = names.get(space.id) ?? space.title;
  // The console's own menu, as the Tasks title's scope picker opens (board docs/mocks/wiki-space-menu): a row a space —
  // its name, the repository and its documents under it, what waits in it as the sidebar's amber count — the current one
  // lit, and Manage spaces at the foot, into Wiki settings, as the native pickers end (iOS and Android `WikiSpacePicker`).
  const items: MenuItem[] = [
    ...spaces.map((row): MenuItem => {
      const rowName = names.get(row.id) ?? row.title;
      const waiting = wikiWaitingIn(row);
      const line = [row.repoUrlNorm || null, row.docs ? wikiDocumentCount(row.docs.total) : currentTranslator().t('wiki.noDocuments')].filter(Boolean).join(' · ');
      const current = row.id === space.id;
      return {
        key: row.slug,
        // What a screen reader says and typeahead reads: the name, and what waits in it in words.
        textValue: wikiSpaceOption(names.get(row.id) ?? row.title, row),
        selected: current,
        icon: current ? <CheckOutlined /> : <span />,
        label: (
          <span className="wk-space-row">
            <span className="wk-space-row-text">
              <span className="n">{rowName}</span>
              <span className="s">{line}</span>
            </span>
            {waiting > 0 && (
              <Tooltip content={wikiWaitingOnYou(waiting)} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
                <span className="tp-count needs-you">
                  {waiting}
                </span>
              </Tooltip>
            )}
          </span>
        ),
        onSelect: current ? undefined : () => navigate(wikiSpacePath(row.slug)),
      };
    }),
    { type: 'separator', key: 'rule' },
    { key: 'new', label: currentTranslator().t('wiki.newWiki'), icon: <PlusOutlined />, onSelect: () => setCreating(true) },
    { key: 'all', label: currentTranslator().t('wiki.viewAllWikis'), icon: <AppstoreOutlined />, onSelect: () => navigate(WIKI_PATH) },
    { key: 'manage', label: currentTranslator().t('wiki.manageSpaces'), icon: <SettingOutlined />, onSelect: () => navigate(wikiSettingsPath(space.slug)) },
  ];
  return (
    <>
      <Menu
        popupClassName="wk-space-menu"
        tooltip={currentTranslator().t('wiki.spacePickerHint')}
        items={items}
        trigger={
          <button type="button" className="wk-select" aria-label={`${name}: ${currentTranslator().t('wiki.spacePickerHint')}`}>
            <span className="v">{name}</span>
            <DownOutlined className="ic caret" />
          </button>
        }
      />
      {creating && <WikiCreateDialog onClose={() => setCreating(false)} />}
    </>
  );
}

/** Run now at the end of the status row: one maintenance run at once, off with its reason when it cannot be asked for. */
function WikiStatusRunNow({ spaceId, health }: { spaceId: string; health: WikiSpaceHealth }) {
  useLocale();
  const toast = useToast();
  const run = useWikiWrite(() => runWikiMaintenanceNow(spaceId));
  const offer = wikiPageRunNow(health);
  if (!offer) return null;
  const start = async () => {
    try {
      await run.mutateAsync(undefined);
      toast.success(currentTranslator().t('wiki.runStarted'));
    } catch (error) {
      toast.error(currentTranslator().t('wiki.runRefused'), error instanceof Error ? error.message : undefined);
    }
  };
  const button = (
    <Button variant="primary" size="small" className="wk-status-run" disabled={!offer.canRun} loading={run.isPending} onClick={() => void start()}>
      {currentTranslator().t('wiki.runNow')}
    </Button>
  );
  return offer.blocked ? <Tooltip content={offer.blocked}><span className="wk-status-run">{button}</span></Tooltip> : button;
}

/** Run now on the home, read from the space's health as the status row reads it. */
function WikiHomeRunNow({ spaceId }: { spaceId: string }) {
  useLocale();
  const health = useQuery(wikiHealthQuery(spaceId));
  return health.data ? <WikiStatusRunNow spaceId={spaceId} health={health.data} /> : null;
}

/** The status row: what the space holds, how fresh its anchors are, and where maintenance stands. */
function WikiStatusRow({ space }: { space: SpaceRow | null }) {
  useLocale();
  const entries = useQuery(wikiEntriesQuery(space?.id ?? null));
  // The status line's health (criterion 5): every active entry of the space — the entry list stops at
  // 200, so its length is the count only until the health read is in — and where maintenance stands.
  const health = useQuery(wikiHealthQuery(space?.id ?? null));
  const count = health.data?.entries ?? entries.data?.length ?? 0;
  return (
    <>
      {space && (
        <div className="project-integration wk-status-row">
          <div className="project-integration-row">
            <span className="project-integration-facts">
              <span>
                <b>{wikiCount(count)}</b> {WIKI_ENTRY_NOUN(count)}
              </span>
              {/* The phone's amber banner says this one (mock 12 ①), so its status line leaves it out. */}
              <span className="wk-status-review">
                <span className="wk-sep">·</span>
                <span className={space.pendingOps > 0 ? 'wk-warn-text' : ''}>
                  <b>{space.pendingOps}</b> {currentTranslator().t('wiki.toReview')}
                </span>
              </span>
              {space.rootCommitSha && (
                <>
                  <span className="wk-sep">·</span>
                  <span>{wikiAnchorsVerified(space.rootCommitSha.slice(0, 7), '')}</span>
                </>
              )}
              {/* The maintenance run's part of this line, after the anchors, on every width (mocks 11 ②,
                  12 ④): `Maintained 2h ago ✓ · 6 to catch up` and its other looks. */}
              {health.data && <WikiMaintenanceStatus health={health.data} spaceSlug={space.slug} />}
            </span>
            {health.data && <WikiStatusRunNow spaceId={space.id} health={health.data} />}
          </div>
        </div>
      )}
    </>
  );
}
