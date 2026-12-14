import { PanelResizer } from '../components/ui/PanelResizer';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckOutlined, DownOutlined, HistoryOutlined, PlusOutlined, SearchOutlined, SettingOutlined } from '@ant-design/icons';
import { Menu, type MenuItem } from '../components/ui/Menu';
import { OrbitLinkCardsProvider } from '../components/OrbitLinkCard';
import { statusLabel } from '../components/WorkspaceView';
import { WikiActivityButton, WikiActivityPage } from '../components/WikiActivityPage';
import { WikiArticleRoute } from '../components/WikiArticlePage';
import { WikiBrowsePage } from '../components/WikiBrowsePage';
import { WikiDocRoute } from '../components/WikiDocPage';
import { WikiCard, WikiEmpty } from '../components/WikiCards';
import { WikiChatHost } from '../components/WikiChat';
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
import { WikiSettingsPage } from '../components/WikiSettingsPage';
import { WikiCreateDialog } from '../components/WikiSetUpDialog';
import { WikiFirstStartCard } from '../components/WikiStartCard';
import { openSessionSearch } from '../components/SessionSearch';
import { wikiLinkHost } from '../components/WikiSources';
import { wikiEntriesQuery, wikiEntryQuery, wikiHealthQuery, wikiSpacesQuery } from '../lib/queries';
import { routeId } from '../lib/idCodec';
import { WIKI_NEW } from '../lib/wikiStart';
import {
  WIKI_ACTIVITY,
  WIKI_DISABLED_NOTE,
  WIKI_NO_SPACES,
  WIKI_NO_SUCH_SPACE,
  WIKI_SEARCH_PLACEHOLDER,
  WIKI_SEARCH_SHORTCUT,
  WIKI_SPACE_PICKER_HINT,
  WIKI_ENTRY_NOUN,
  WIKI_MANAGE_SPACES,
  WIKI_TITLE,
  WIKI_TO_REVIEW,
  wikiActivityPath,
  wikiAnchorsVerified,
  wikiSpacePath,
  wikiWaitingOnYou,
  type WikiSpaceRow,
} from '../lib/wiki';
import { wikiArticlePath, wikiCount } from '../lib/wikiArticles';
import { useWikiDirectoryWidth } from '../lib/wikiDirectoryWidth';
import { wikiStatusParts, wikiStatusText } from '../lib/wikiHealth';
import { WIKI_NO_DOCUMENTS, wikiDocPath, wikiDocumentCount } from '../lib/wikiDocs';
import { wikiSettingsPath } from '../lib/wikiReviewMode';
import {
  readWikiFromWorkspace,
  readWikiLastSpace,
  wikiDefaultSpace,
  wikiSpaceNames,
  wikiSpaceOption,
  wikiWaiting,
  wikiWaitingIn,
  writeWikiLastSpace,
} from '../lib/wikiSpace';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from '../components/ui/Tooltip';

/**
 * The Wiki's routes, and the chrome they share.
 *
 * ONE PAGE COMPONENT, because the views differ only in the body under the header: the header — the
 * space picker, the search line, the status row — belongs to the space rather than to any one view,
 * and the drawer is an OVERLAY on whatever is behind it. That is the design's own arrangement
 * (mock 03): `/wiki/:space/e/:entry` leaves the entry's topic page in place and slides the drawer
 * over it, so the page a reader came from is still there when they close it.
 *
 * A SPACE IS A CODEBASE, addressed by slug. `/wiki` is one space rather than a space list: a wiki
 * belongs to the account, one of its spaces is what a reader means when they open the Wiki — the one
 * bound to the workspace they came from, else the one they last looked at, else the one with the most
 * written (`wikiDefaultSpace`, design §12.3.4) — and the picker in the header is how they mean another.
 */

export type WikiRoute = 'home' | 'activity' | 'topic' | 'entry' | 'review' | 'settings' | 'run' | 'browse' | 'index' | 'doc' | 'plan' | 'planDoc' | 'planSection';

type SpaceRow = WikiSpaceRow;

export function WikiPage({ route }: { route: WikiRoute }) {
  const spaces = useQuery(wikiSpacesQuery());
  const params = useParams();
  const asked = params.space ?? null;
  // Where the reader came from and what they last looked at are read once per answer of the list, so
  // the space this page opens does not move under them when it records itself as the last one.
  const resolved = useMemo(
    () =>
      asked
        ? (spaces.data?.find((row) => row.slug === asked) ?? null)
        : wikiDefaultSpace(spaces.data ?? [], { workspaceId: readWikiFromWorkspace(), lastSlug: readWikiLastSpace() }),
    [spaces.data, asked],
  );
  // Review's own route asks across every space, so it is no look at the space `/wiki` would open.
  const looked = route === 'review' && !asked ? null : (resolved?.slug ?? null);
  useEffect(() => {
    if (looked) writeWikiLastSpace(looked);
  }, [looked]);

  // Pages outside WikiChatHost (disabled, account-wide Review, missing/loading space, Settings) own their own
  // single document panel inside BareView.
  const docPanel = (content: React.ReactNode) => <div className="app-view--doc panel">{content}</div>;

  // The server has not switched the wiki on for this account (WIKI_DISABLED): every route below it
  // would be refused, so the page says why instead of drawing a wiki with nothing in it.
  if (spaces.data === null) {
    return docPanel(
      <WikiFrame space={null}>
        <WikiEmpty>{WIKI_DISABLED_NOTE}</WikiEmpty>
      </WikiFrame>,
    );
  }
  // Review's own route carries no space and asks across every one of them, which is a different
  // question from the one its /wiki/:space/review sibling asks (see `wikiReviewQuery`).
  if (route === 'review' && !asked) {
    return docPanel(
      <WikiFrame space={null}>
        <WikiReviewPage spaceSlug={null} />
      </WikiFrame>,
    );
  }
  if (spaces.isSuccess && !resolved) {
    return docPanel(
      <WikiFrame space={null}>
        {asked ? (
          <WikiCard title={WIKI_TITLE}>
            <WikiEmpty>{WIKI_NO_SUCH_SPACE}</WikiEmpty>
          </WikiCard>
        ) : (
          <WikiFirstStartCard />
        )}
      </WikiFrame>,
    );
  }
  if (!resolved) {
    // Still reading the list (a page opened by its address, before the drawer read it): nothing is known
    // yet, so nothing is said — not that there is no space.
    return docPanel(<WikiFrame space={null}>{spaces.isPending ? null : <WikiEmpty>{WIKI_NO_SPACES}</WikiEmpty>}</WikiFrame>);
  }

  const space: SpaceRow = resolved;
  // The space's own settings are a page of their own, the app's Settings page for one space (mock 19):
  // no search line or status row over them, and no chat (design §3).
  if (route === 'settings') return docPanel(<WikiSettingsPage space={resolved} />);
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
        <button type="button" className="wk-scrim" aria-label="Close" onClick={() => navigate(back)} />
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
      <button type="button" className="wk-scrim" aria-label="Close" onClick={() => navigate(back)} />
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
  const spaces = useQuery(wikiSpacesQuery());
  const rows = spaces.data ?? (space ? [space] : []);
  const activity = at?.view === 'activity';
  const home = at?.view === 'home';
  const column = useWikiDirectoryWidth();
  // A desktop draws the space's name and the directory as one column (boards docs/mocks/wiki-rail ③, wiki-rail-name); the
  // head row and the search line above stay for a phone and for a docked chat that folds the column away.
  const search = (
    <div className="wk-search" role="search">
      {/* The palette's own search: ⌘K answers entries in its Wiki group, so this line opens it. */}
      <button type="button" className="wk-search-open" onClick={openSessionSearch}>
        <SearchOutlined className="ic" />
        <span className="grow">{WIKI_SEARCH_PLACEHOLDER}</span>
        <kbd className="wk-kbd">{WIKI_SEARCH_SHORTCUT}</kbd>
      </button>
    </div>
  );

  const page = (
    <div
      className={`wk-page${at && !home && !activity ? ' wk-page--reading' : ''}${activity ? ' wk-page--activity' : ''}${space && at ? ' wk-page--railed' : ''}`}
      style={{ '--wk-dir-w': `${column.width}px` } as CSSProperties}
    >
      <div className="wk-title-row">
        {/* With a space, its name is the title (board docs/mocks/wiki-rail-name B); without one, the Wiki's. */}
        {space ? (
          <h1 className="page-title wk-name-title">
            <WikiHeadSpace space={space} spaces={rows} />
          </h1>
        ) : (
          <h1 className="page-title">{WIKI_TITLE}</h1>
        )}
        <div className="wk-actions">
          {space && at && <WikiContentsButton />}
          {space && <WikiActivityButton spaceSlug={space.slug} waiting={wikiWaiting(rows)} on={activity} />}
          {space && <WikiSettingsButton spaceSlug={space.slug} />}
          {space && <WikiShareButton spaceId={space.id} spaceSlug={space.slug} />}
        </div>
      </div>

      {space && (home || activity) && <WikiHomeState spaceId={space.id} />}

      {space && search}

      {space && at ? (
        <div className={`wk-layout${home ? ' home' : ''}`}>
          <div className="wk-dir-col autohide-scrollbar">
            {/* The space's name alone, in the heading's type (board docs/mocks/wiki-rail-name B): the app's sidebar
                already lights Wiki, and ⌘K opens the search from any page. */}
            <div className="wk-rail-top">
              <h1 className="page-title wk-name-title wk-rail-head">
                <WikiHeadSpace space={space} spaces={rows} />
              </h1>
            </div>
            <WikiDirectory
              spaceId={space.id}
              spaceSlug={space.slug}
              at={at}
              activity={<WikiActivityRow space={space} waiting={wikiWaiting(rows)} on={activity} />}
            />
            <div className="wk-rail-foot">
              <WikiSettingsButton spaceSlug={space.slug} />
              <WikiShareButton spaceId={space.id} spaceSlug={space.slug} />
            </div>
            <PanelResizer className="wk-dir-resizer" aria-label="Resize directory" {...column.handleProps} />
          </div>
          <div className="wk-main">{children}</div>
        </div>
      ) : (
        <div className="wk-body">{children}</div>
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
  const health = useQuery(wikiHealthQuery(space.id));
  const parts = health.data?.maintenance ? wikiStatusParts(health.data, Date.now()) : [];
  const dots = parts.filter((part) => part.mark === 'dot' && (part.tone === 'error' || part.tone === 'warn'));
  const tone = dots.some((part) => part.tone === 'error') ? 'error' : dots.length > 0 ? 'warn' : null;
  return (
    <Link className={`wk-toc-item${on ? ' active' : ''}`} data-row-focus="" to={wikiActivityPath(space.slug)} aria-current={on ? 'page' : undefined}>
      <span className="tp-ico">
        <HistoryOutlined />
      </span>
      <span className="lb">{WIKI_ACTIVITY}</span>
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
      const line = [row.repoUrlNorm || null, row.docs ? wikiDocumentCount(row.docs.total) : WIKI_NO_DOCUMENTS].filter(Boolean).join(' · ');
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
    { key: 'new', label: WIKI_NEW, icon: <PlusOutlined />, onSelect: () => setCreating(true) },
    { key: 'manage', label: WIKI_MANAGE_SPACES, icon: <SettingOutlined />, onSelect: () => navigate(wikiSettingsPath(space.slug)) },
  ];
  return (
    <>
      <Menu
        popupClassName="wk-space-menu"
        tooltip={WIKI_SPACE_PICKER_HINT}
        items={items}
        trigger={
          <button type="button" className="wk-select" aria-label={`${name}: ${WIKI_SPACE_PICKER_HINT}`}>
            <span className="v">{name}</span>
            <DownOutlined className="ic caret" />
          </button>
        }
      />
      {creating && <WikiCreateDialog onClose={() => setCreating(false)} />}
    </>
  );
}

/** The status row: what the space holds, how fresh its anchors are, and where maintenance stands. */
function WikiStatusRow({ space }: { space: SpaceRow | null }) {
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
                  <b>{space.pendingOps}</b> {WIKI_TO_REVIEW}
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
          </div>
        </div>
      )}
    </>
  );
}
