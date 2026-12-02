import { CaretDownOutlined, CaretRightOutlined, ExportOutlined, LinkOutlined, LogoutOutlined, MoreOutlined } from '@ant-design/icons';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useMatch } from 'react-router-dom';
import type { GuestSessionSummary } from '@orbit/shared';
import { leaveGuestSession, listGuestSessions } from '../api';
import { copyText } from '../lib/clipboard';
import { encodeId, routeId } from '../lib/idCodec';
import { useToast } from '../lib/toast';
import { sessionLifecycleLabel, sessionLifecycleStateOf, sessionStateWord } from '../lib/sessionState';
import { sessionDisplayText } from '../lib/sessionDisplay';
import type { SessionReach } from '../lib/sessionReach';
import { titleFirstLine } from '../lib/title';
import { useConfirm } from './ui/ConfirmDialog';
import { Menu, type MenuItem } from './ui/Menu';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

export const guestSessionsQueryKey = ['guest-sessions'] as const;
/** How often Shared with me is read again: a session can be shared with you, or stop being, at any time. */
const SHARED_WITH_ME_POLL_MS = 60_000;

/** The sessions other people shared with this reader. */
export const guestSessionsQuery = () =>
  queryOptions({
    queryKey: guestSessionsQueryKey,
    // Other owners' sessions: this reader's stream carries none of their events (lib/sessionReach).
    meta: { entities: ['session'], sessionReach: 'none' satisfies SessionReach },
    queryFn: listGuestSessions,
    refetchInterval: SHARED_WITH_ME_POLL_MS,
  });

/**
 * Where a session shared with you opens: the same `/sessions/<id>` its owner opens, which draws the guest view for
 * you (board docs/mocks/share-links/11-guest-one-link, D8).
 */
export const guestSessionPath = (id: string) => `/sessions/${encodeId(id)}`;

/** How long ago, in the list's shortest words: `2m`, `1h`, `2d`. */
function ago(at: string | null, now = Date.now()): string {
  if (!at) return '';
  const min = Math.floor((now - new Date(at).getTime()) / 60_000);
  if (!Number.isFinite(min) || min < 1) return 'now';
  if (min < 60) return `${min}m`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h`;
  return `${Math.floor(min / (24 * 60))}d`;
}

/**
 * Shared with me: the sidebar's last group, the sessions other people invited you to reply in (§4; boards
 * docs/mocks/share-links/10-session-guests-3 and 15-shared-with-me-tidy). Each row is one line, the session's title
 * and when, with who shared it and how it stands in its tooltip; a press opens it, and the row of the one open now is
 * highlighted. The rail lists what is still open, as Projects does: the completed ones fold under one "N completed"
 * line, shut until pressed, and the head counts the open ones. Each row's menu opens it, copies its address or leaves
 * it. Nothing of the owner's workspaces or projects is listed. No group while there is none.
 */
export function SharedWithMeGroup({ onOpen }: { onOpen: (path: string) => void }) {
  const [open, setOpen] = useState(true);
  const [completedOpen, setCompletedOpen] = useState(false);
  const q = useQuery(guestSessionsQuery());
  const qc = useQueryClient();
  const message = useToast();
  const [confirm, confirmation] = useConfirm();
  const sessions = q.data?.sessions ?? [];
  const openId = routeId(useMatch('/sessions/:id')?.params.id ?? '');
  if (sessions.length === 0) return null;
  const isOpenNow = (s: GuestSessionSummary) => openId != null && routeId(s.id) === openId;
  const live = sessions.filter((s) => sessionLifecycleStateOf(s) !== 'COMPLETED');
  const completed = sessions.filter((s) => sessionLifecycleStateOf(s) === 'COMPLETED');
  const menu = (s: GuestSessionSummary): MenuItem[] => [
    { key: 'open', icon: <ExportOutlined />, label: 'Open', onSelect: () => onOpen(guestSessionPath(s.id)) },
    {
      key: 'copy',
      icon: <LinkOutlined />,
      label: 'Copy link',
      onSelect: () =>
        void copyText(new URL(guestSessionPath(s.id), window.location.origin).href).then((ok) =>
          ok ? message.success('Link copied') : message.error("Couldn't copy the link"),
        ),
    },
    { type: 'separator' as const, key: 'divider' },
    {
      key: 'leave',
      icon: <LogoutOutlined />,
      label: 'Leave…',
      danger: true,
      onSelect: () =>
        void confirm({
          title: `Leave “${titleFirstLine(s.title)}”?`,
          description: `It leaves Shared with me, and you can no longer open it or reply in it. Your messages still waiting to be sent are withdrawn. ${s.ownerName} can invite you again.`,
          confirmText: 'Leave',
          danger: true,
          onConfirm: async () => {
            await leaveGuestSession(s.id);
            if (isOpenNow(s)) onOpen('/');
            await qc.invalidateQueries({ queryKey: guestSessionsQueryKey });
          },
        }),
    },
  ];
  const row = (s: GuestSessionSummary) => (
    <GuestSessionRow key={s.id} session={s} active={isOpenNow(s)} onOpen={() => onOpen(guestSessionPath(s.id))} menu={menu(s)} />
  );
  return (
    <>
      <div className="tp-divider" />
      <div className="tp-group tp-group-shared-with-me">
      <div className="tp-group-head" onClick={() => setOpen((o) => !o)}>
        <span className="tp-group-name">Shared with me</span>
        <span className="tp-count">{live.length}</span>
        <CaretDownOutlined className={`tp-caret ${open ? '' : 'collapsed'}`} />
      </div>
      {open && live.map(row)}
      {open && completed.length > 0 && (
        <>
          <button
            type="button"
            className="tp-shared-completed"
            aria-expanded={completedOpen}
            onClick={() => setCompletedOpen((o) => !o)}
          >
            {completedOpen ? <CaretDownOutlined aria-hidden /> : <CaretRightOutlined aria-hidden />}
            {completed.length} completed
          </button>
          {completedOpen && completed.map(row)}
        </>
      )}
      {confirmation}
      </div>
    </>
  );
}

function GuestSessionRow({
  session: s,
  active,
  onOpen,
  menu,
}: {
  session: GuestSessionSummary;
  active: boolean;
  onOpen: () => void;
  menu: MenuItem[];
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const title = titleFirstLine(s.title);
  const about = `${s.ownerName} · ${sharedWithMeStateText(s)}`;
  return (
    <div
      className={`tp-item tp-guest-session${active ? ' active' : ''}${menuOpen ? ' menu-open' : ''}`}
      aria-current={active ? 'page' : undefined}
      aria-label={`${title}, ${about}`}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        onOpen();
      }}
      role="link"
      tabIndex={0}
    >
      <Tooltip content={about} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="tp-label">{title}</span>
      </Tooltip>
      <span className="tp-guest-session-time">{ago(s.lastTurnAt ?? s.addedAt)}</span>
      {/* Inside the row's link: a press or an Enter on the menu is the menu's, and opens no session. */}
      <span className="tp-workspace-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <Menu
          side="bottom"
          align="end"
          items={menu}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          tooltip="Actions"
          trigger={
            <button type="button" className="tp-workspace-more" aria-label={`${title} actions`}>
              <MoreOutlined />
            </button>
          }
        />
      </span>
    </div>
  );
}

/** A guest row's state: from a server that sends the facts, the state word and its marks, then Completed for a filed
 *  session (lib/sessionDisplay); from an older one, the shared header's word as before. */
function sharedWithMeStateText(s: Parameters<typeof sessionStateWord>[0]): string {
  const shown = sessionDisplayText(s);
  if (!shown) return sessionStateWord(s);
  return sessionLifecycleStateOf(s) === 'COMPLETED' ? `${shown} · ${sessionLifecycleLabel('COMPLETED')}` : shown;
}
