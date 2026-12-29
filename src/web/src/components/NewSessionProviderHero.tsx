import { CodeOutlined, FolderOutlined, SearchOutlined } from '@ant-design/icons';
import { useState, type ComponentPropsWithRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AgentProvider } from '@orbit/shared';
import { useManagesAccount } from '../lib/accounts';
import { encodeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import { PROVIDER_GLYPHS } from '../lib/providerGlyphs';
import { providerNameOn, type EngineChoice } from '../lib/sessionProviderChoices';
import { Menu, type MenuItem } from './ui/Menu';
import { Popover } from './ui/Popover';
import { Tooltip } from './ui/Tooltip';

/** The brand mark. Same artwork and tile as /providers, sized up: at hero size it carries a soft
 *  shadow in its own brand colour, which a 20px row chip can't. The composer's Provider menu draws
 *  its keys' and pools' vendor marks with it too. */
export function BrandMark({ choice, size }: { choice: Pick<EngineChoice, 'brand' | 'glyphKey'>; size: number }) {
  const glyph = choice.glyphKey ? PROVIDER_GLYPHS[choice.glyphKey] : undefined;
  return (
    <span
      className="provider-tile np-mark"
      // Decorative: the name beside it says the same thing.
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.26),
        background: `linear-gradient(135deg, ${choice.brand.from}, ${choice.brand.to})`,
        // A near-black tile keeps an edge against a dark page (Cursor's cube, Pi).
        border: choice.glyphKey === 'cursor-api' || choice.glyphKey === 'pi' ? '1px solid rgba(255,255,255,0.16)' : undefined,
        boxShadow: size >= 40 ? `0 8px 22px ${hexAlpha(choice.brand.to, 0.34)}` : undefined,
      }}
    >
      {glyph ? (
        <svg
          viewBox="0 0 24 24"
          width={Math.round(size * 0.56)}
          height={Math.round(size * 0.56)}
          fill="currentColor"
          style={{ color: '#fff' }}
          dangerouslySetInnerHTML={{ __html: glyph }}
        />
      ) : (
        <span style={{ fontSize: Math.round(size * 0.42) }}>{choice.brand.mono}</span>
      )}
    </span>
  );
}

/** #rrggbb → rgba(), for the mark's own-colour shadow. */
function hexAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  if (Number.isNaN(n)) return `rgba(0, 0, 0, ${alpha})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** A machine's name inside a sentence: the line may wrap around it but never inside it, at a hyphen
 *  of `windows-t4-walk`. */
function MachineName({ name }: { name: ReactNode }) {
  return <span className="np-machine">{name}</span>;
}

/** Where a new session will run: its workspace and, where the workspace has folders, its folder. */
export interface NewSessionPlace {
  workspace: { id: string; name: string };
  /** Every workspace a session can start in, in sidebar order. */
  workspaces: { id: string; name: string }[];
  /** The folder the session starts in; null is none. */
  folder: { id: string; name: string } | null;
  /** The folders a session can be filed in, of every workspace above: each workspace's are its submenu. */
  folders: { id: string; name: string; workspaceId: string }[];
  /** A workspace, and a folder of it or none: one pick moves the draft to both. */
  onPick: (workspaceId: string, folderId: string | null) => void;
}

/** A component rather than a wrapped element, so the menu's trigger props reach the button through the tooltip. */
function PlaceButton({ place, label, ...props }: ComponentPropsWithRef<'button'> & { place: NewSessionPlace; label: string }) {
  return (
    <Tooltip content={label} truncatedOnly>
      <button {...props}>
        <CodeOutlined />
        <span className="np-place-name">{place.workspace.name}</span>
        {place.folder && (
          <>
            <span className="np-place-slash">/</span>
            <FolderOutlined />
            <span className="np-place-name">{place.folder.name}</span>
          </>
        )}
        <span className="np-chev">▾</span>
      </button>
    </Tooltip>
  );
}

/**
 * Under the engine (docs/mocks/new-session-place, option A's pill, board 02 option D's menu): one bordered pill that
 * says where the session runs, `[workspace] / [folder] ▾`, naming the folder only when one is picked. Its menu lists
 * the workspaces alone, this one first; a workspace with folders opens them one level down, under None, so a folder of
 * any workspace is one pick. A search pinned over the list turns both levels into one list of matches.
 */
function PlacePill({ place }: { place: NewSessionPlace }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const label = place.folder ? `${place.workspace.name} / ${place.folder.name}` : place.workspace.name;
  const pick = (workspaceId: string, folderId: string | null) => {
    setOpen(false);
    setQuery('');
    if (workspaceId !== place.workspace.id || folderId !== (place.folder?.id ?? null)) place.onPick(workspaceId, folderId);
  };
  const foldersOf = (workspaceId: string) => place.folders.filter((f) => f.workspaceId === workspaceId);
  const current = (workspaceId: string, folderId: string | null) =>
    workspaceId === place.workspace.id && folderId === (place.folder?.id ?? null);
  const folderRow = (f: { id: string; name: string; workspaceId: string }, where?: string): MenuItem => ({
    key: `f-${f.id}`,
    textValue: f.name,
    icon: <FolderOutlined />,
    selected: current(f.workspaceId, f.id),
    label: where ? <>{f.name}<span className="np-place-where">{t('sessions.pickerPlaceIn', { where })}</span></> : f.name,
    onSelect: () => pick(f.workspaceId, f.id),
  });
  // This workspace first, then the rest in sidebar order.
  const workspaces = [place.workspace, ...place.workspaces.filter((w) => w.id !== place.workspace.id)];
  const needle = query.trim().toLowerCase();
  let items: MenuItem[];
  if (needle) {
    const nameOf = new Map(place.workspaces.map((w) => [w.id, w.name]));
    const wsHits = workspaces.filter((w) => w.name.toLowerCase().includes(needle));
    const folderHits = place.folders.filter((f) => nameOf.has(f.workspaceId) && f.name.toLowerCase().includes(needle));
    items = wsHits.length + folderHits.length === 0
      ? [{ key: 'none', label: t('sessions.listNoMatches'), disabled: true }]
      : [
          ...(wsHits.length > 0 ? [{ key: 'ws', type: 'group' as const, label: t('common.navWorkspaces'), children: wsHits.map((w): MenuItem => ({
            key: `w-${w.id}`, textValue: w.name, icon: <CodeOutlined />, selected: current(w.id, null), label: w.name, onSelect: () => pick(w.id, null),
          })) }] : []),
          ...(folderHits.length > 0 ? [{ key: 'fd', type: 'group' as const, label: t('sessions.pickerPlaceFolders'),
            children: folderHits.map((f) => folderRow(f, nameOf.get(f.workspaceId))) }] : []),
        ];
  } else {
    items = workspaces.map((w): MenuItem => {
      const folders = foldersOf(w.id);
      const here = w.id === place.workspace.id;
      const name = <span className="np-place-ws">{w.name}{folders.length > 0 && <span className="np-place-count">{folders.length}</span>}</span>;
      return folders.length === 0
        ? { key: `w-${w.id}`, textValue: w.name, icon: <CodeOutlined />, selected: here, label: name, onSelect: () => pick(w.id, null) }
        : {
            key: `w-${w.id}`, textValue: w.name, icon: <CodeOutlined />, selected: here, label: name, popupClassName: 'np-place-level',
            children: [
              { key: `n-${w.id}`, textValue: t('common.none'), className: 'np-place-none', selected: current(w.id, null), label: t('common.none'), onSelect: () => pick(w.id, null) },
              ...folders.map((f) => folderRow(f)),
            ],
          };
    });
  }
  return (
    <div className="np-place">
      <Menu
        trigger={
          <PlaceButton
            type="button"
            className={`np-place-pill${open ? ' open' : ''}`}
            aria-label={t('sessions.pickerPlaceRunsIn', { place: label })}
            place={place}
            label={label}
          />
        }
        items={items}
        side="bottom"
        align="center"
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery('');
        }}
        popupClassName="np-place-menu"
        header={
          <div className="np-place-search">
            <SearchOutlined aria-hidden />
            <input
              aria-label={t('sessions.pickerPlaceFind')}
              placeholder={t('sessions.pickerPlaceFind')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        }
      />
    </div>
  );
}

/**
 * The New Session middle area: which engine runs this session — fixed for its life once it starts.
 *
 * Collapsed to a single identity by default — the engine is a sticky choice, so showing every
 * option on every new session would charge the full visual cost for the rare switch. The list
 * opens on click, and the pick is remembered on the workspace, so the common path is: read it, ignore
 * it, start typing. Which credential the engine spends — its own sign-in, an account pool, a key it
 * runs, and which account — is picked in the composer's Provider menu, as it is on a session that is
 * already running, and only there: the card names the engine alone.
 */
export function NewSessionProviderHero({
  current,
  engines,
  onPick,
  runnerId,
  disabled,
  note,
  currentModelLabel,
  projectIntent = false,
  fellBackFrom = null,
  machine,
  cantRun = false,
  place = null,
  audience = null,
}: {
  /** The engine the draft runs on, landing on the provider it will spend. */
  current: EngineChoice;
  engines: EngineChoice[];
  /** Another engine was picked, with the provider of it to start on (`EngineChoice.provider`). */
  onPick: (engine: AgentProvider, provider: string) => void;
  /** The machine these engines live on — the sign-in link has to name it, since Infrastructure
   *  lists every machine and only this one's row is the answer. */
  runnerId: string;
  /** A live/locked session has no choice to make; the hero then reads as a label. */
  disabled?: boolean;
  /** Transient line under the summary (what a switch just changed, and where it was saved). */
  note?: string | null;
  /** What the workspace last ran on, when it can't run on this machine and the draft moved off it
   *  (draftFallback): the hero says what it uses instead, and why. */
  fellBackFrom?: EngineChoice | null;
  /** This machine's name, as the reasons above say it. */
  machine?: string;
  /** Nothing on this machine can run the draft: the send waits, and the hero offers the way out. */
  cantRun?: boolean;
  /** The model this draft will actually send with; engine rows carry the runner default instead. */
  currentModelLabel?: string;
  /** The Projects entry point still uses this same picker; only its framing copy changes. */
  projectIntent?: boolean;
  /** Where the session runs, said and picked under the engine; none before the workspace is known. */
  place?: NewSessionPlace | null;
  /** In a team, who will see the session. */
  audience?: string | null;
}) {
  const { t, segments } = useLocale();
  // A team's keys are its owners' and admins' to add.
  const manages = useManagesAccount();
  const [open, setOpen] = useState(false);
  const displayed = engines.some((engine) => engine.slug === current.slug) ? engines : [current, ...engines];

  // Naming the runner and the engine, so Infrastructure can unfold that machine's card and
  // point at the row — where its Install and Sign in buttons are — instead of leaving the user to
  // find it among every runner they own. A problem that is not this machine's (an account pool none
  // of whose accounts can run, a DeepSeek key not connected yet) names its own page instead.
  const fixLink = (choice: Pick<EngineChoice, 'slug' | 'fixEngine' | 'fixHref'>) =>
    choice.fixHref ?? `/settings/machines/${encodeId(runnerId)}?engine=${choice.fixEngine ?? choice.slug}`;
  const modelLabel = currentModelLabel ?? current.provider?.modelLabel ?? '';

  // An engine none of whose credentials this runner can run can't start a session, so the row doesn't
  // pick it — it goes where the fix lives instead. The identity greys out (it isn't usable yet) while
  // the reason stays lit as the link it now is, so the row states the problem and offers the fix
  // rather than disappearing and leaving the absence to be explained.
  const row = (engine: EngineChoice) =>
    engine.unavailable || !engine.provider ? (
      <Tooltip key={engine.slug} content={t(
        engine.regionBlocked
          ? engine.fixHref ? 'sessions.pickerReasonNamed' : 'sessions.pickerReasonNamedHere'
          : engine.fixHref ? 'sessions.pickerReasonNamedFix' : 'sessions.pickerReasonNamedHereFix',
        { name: engine.label, reason: String(engine.unavailable) },
      )}>
        <Link
          to={fixLink(engine)}
          className="np-row np-unavailable"
          data-row-focus=""
          onClick={() => setOpen(false)}
        >
          <BrandMark choice={engine} size={20} />
          <span className="np-row-name">{engine.label}</span>
          <span className="np-row-model np-fix">{engine.unavailable}</span>
        </Link>
      </Tooltip>
    ) : (
      <button
        key={engine.slug}
        type="button"
        className={`np-row${engine.slug === current.slug ? ' on' : ''}`}
        data-row-focus=""
        onClick={() => {
          setOpen(false);
          if (engine.slug !== current.slug && engine.provider) onPick(engine.slug, engine.provider.slug);
        }}
      >
        <BrandMark choice={engine} size={20} />
        <span className="np-row-name">{engine.label}</span>
        <span className="np-row-model" title={engine.provider.modelLabel}>
          {engine.provider.modelLabel}
        </span>
      </button>
    );

  const list = (
    <div className="np-list">
      {displayed.map(row)}
      {manages && (
        <>
          <div className="np-sep" />
          <Link to="/settings/providers/new" className="np-row np-connect" data-row-focus="" onClick={() => setOpen(false)}>
            <span className="np-plus">+</span>
            <span className="np-row-name">{t('sessions.listConnectProvider')}</span>
          </Link>
        </>
      )}
    </div>
  );

  const card = (
    <button
      type="button"
      className={`np-card${open ? ' open' : ''}`}
      disabled={disabled}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={t('sessions.pickerEngineNamed', { engine: current.label })}
    >
      <BrandMark choice={current} size={56} />
      <span className="np-name">
        {current.label}
        {!disabled && <span className="np-chev">▾</span>}
      </span>
    </button>
  );

  // The pick is sticky, so the current one can be a credential that machine can no longer run — and
  // a session started on it fails minutes later, at the runner. Say so here instead. A reason nothing
  // on the page fixes — the runner's Claude region — links to its explanation rather than a fix.
  const blocked = current.provider?.unavailable ? current.provider : null;
  const fixSummary = blocked && (
    <div className="np-summary">
      <b>{providerNameOn(current.slug, blocked)}</b>
      <span className="np-dot">·</span>
      {blocked.fixHref ? blocked.unavailable : t('sessions.pickerReasonHere', { reason: String(blocked.unavailable) })}
      <span className="np-dot">·</span>
      <Link to={fixLink({ slug: current.slug, fixEngine: blocked.fixEngine, fixHref: blocked.fixHref })}>
        {t(blocked.regionBlocked ? 'settings.claudeRegionDetails' : 'sessions.listFixIt')}
      </Link>
    </div>
  );

  // The draft moved off what the workspace last ran on (board docs/mocks/new-session-usable-default
  // ② ③): which credential it uses now, or which engine could not run, and why — said where the
  // default is read, so the move is never silent. The reason's link is the one the blocked line had.
  const from = fellBackFrom?.provider?.unavailable ? fellBackFrom.provider : null;
  // Only a reason this machine has names it (OrbitKit's `fallbackLine` says the same).
  const machineName = { 0: (name: ReactNode) => <MachineName name={name} /> };
  const fallbackSummary = fellBackFrom && from && current.provider && (
    <div className="np-summary np-fallback">
      {fellBackFrom.slug === current.slug ? (
        <>
          <span>
            {renderSegments(segments('sessions.pickerUsing', { provider: providerNameOn(current.slug, current.provider) }), {
              0: (name) => <b>{name}</b>,
            })}
          </span>
          <span className="np-dot">·</span>
          {from.regionBlocked && machine ? (
            <span>{renderSegments(segments('sessions.pickerAnthropicUnavailableOn', { machine }), machineName)}</span>
          ) : (
            <span>
              {!from.fixEngine
                ? t('sessions.pickerReasonNamed', { name: providerNameOn(fellBackFrom.slug, from), reason: String(from.unavailable) })
                : machine
                  ? renderSegments(segments('sessions.pickerReasonNamedOn', {
                      name: providerNameOn(fellBackFrom.slug, from), reason: String(from.unavailable), machine }), machineName)
                  : t('sessions.pickerReasonNamedHere', { name: providerNameOn(fellBackFrom.slug, from), reason: String(from.unavailable) })}
            </span>
          )}
        </>
      ) : (
        <span>
          {!from.fixEngine
            ? t('sessions.pickerCantRun', { engine: fellBackFrom.label, reason: String(from.unavailable) })
            : machine
              ? renderSegments(segments('sessions.pickerCantRunOn', { engine: fellBackFrom.label, reason: String(from.unavailable), machine }), machineName)
              : t('sessions.pickerCantRunHere', { engine: fellBackFrom.label, reason: String(from.unavailable) })}
        </span>
      )}
      <span className="np-dot">·</span>
      <Link to={fixLink({ slug: fellBackFrom.slug, fixEngine: from.fixEngine, fixHref: from.fixHref })}>
        {t(from.regionBlocked ? 'settings.claudeRegionDetails' : 'sessions.listFixIt')}
      </Link>
    </div>
  );
  // Claude Code on a key while the machine's own Claude sign-in is out (docs/mocks/claude-account-on-hold B): which key it
  // spends, and the way to sign in. Quiet, since the key runs; said for as long as Claude is signed out.
  const ownClaude = current.slug === 'claude' ? current.providers.find((choice) => choice.kind === 'login') : undefined;
  const keySummary = !disabled && machine && current.provider && current.provider.kind !== 'login'
    && ownClaude?.unavailable === t('settings.poolNotSignedIn') && (
    <div className="np-summary">
      <span>
        {renderSegments(segments('sessions.pickerUsing', { provider: providerNameOn(current.slug, current.provider) }), {
          0: (name) => <b>{name}</b>,
        })}
      </span>
      <span className="np-dot">·</span>
      <span>{renderSegments(segments('sessions.pickerNotSignedInOn', { engine: current.label, machine }), machineName)}</span>
      <span className="np-dot">·</span>
      <Link to={fixLink({ slug: current.slug, fixEngine: ownClaude?.fixEngine })}>{t('sessions.composerSignIn')}</Link>
    </div>
  );
  // Nothing here runs it (board ④): another provider's key is the way out on this machine.
  const cantRunNote = cantRun && (
    <div className="np-cant-run">
      {machine
        ? renderSegments(segments('sessions.pickerNothingRunsOn', { machine }), machineName)
        : t('sessions.pickerNothingRunsHere')}{' '}
      <Link to="/settings/providers">{t('settings.claudeRegionUseAnotherProvider')}</Link>
    </div>
  );

  return (
    <div className="np-hero">
      {projectIntent && (
        <>
          <div className="np-title">{t('sessions.listNewProjectTitle')}</div>
          <div className="np-sub">{t('sessions.listNewProjectDetail')}</div>
        </>
      )}
      {disabled ? (
        card
      ) : (
        <Popover
          title={null}
          trigger={card}
          side="bottom"
          open={open}
          onOpenChange={setOpen}
          arrow={false}
          popupClassName="np-pop"
        >
          {list}
        </Popover>
      )}
      {place && <PlacePill place={place} />}
      {audience && <p className="np-audience">{audience}</p>}
      {fixSummary ??
        fallbackSummary ??
        (keySummary || (projectIntent ? (
          <div className="np-summary">
            <b>{current.provider ? providerNameOn(current.slug, current.provider) : current.label}</b>
            <span className="np-dot">·</span>
            {modelLabel}
            <span className="np-dot">·</span>
            <Link to={`/settings/machines/${encodeId(runnerId)}`}>{t('common.menuBarManage')}</Link>
          </div>
        ) : null))}
      {cantRunNote}
      {note && <div className="np-note">{note}</div>}
    </div>
  );
}
