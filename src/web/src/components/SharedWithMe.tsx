import { CaretDownOutlined, ExportOutlined, LinkOutlined, LogoutOutlined, MoreOutlined, TeamOutlined } from '@ant-design/icons';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useMatch } from 'react-router-dom';
import type { GuestSessionSummary } from '@orbit/shared';
import { leaveGuestSession, listGuestSessions } from '../api';
import { copyText } from '../lib/clipboard';
import { encodeId, routeId } from '../lib/idCodec';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';
import { sessionStateWord } from '../lib/sessionState';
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
function ago(at: string | null, t: Translator['t'] = englishTranslator.t, now = Date.now()): string {
  if (!at) return '';
  const min = Math.floor((now - new Date(at).getTime()) / 60_000);
  if (!Number.isFinite(min) || min < 1) return t('common.sharedWithMeNow');
  if (min < 60) return t('common.sharedWithMeMinutes', { count: String(min) });
  if (min < 24 * 60) return t('common.sharedWithMeHours', { count: String(Math.floor(min / 60)) });
  return t('common.sharedWithMeDays', { count: String(Math.floor(min / (24 * 60))) });
}

/**
 * Shared with me: the sidebar's last group, the sessions other people invited you to reply in (§4; boards
 * docs/mocks/share-links/10-session-guests-3 and 15-shared-with-me-tidy). Each row is one line, the session's title
 * and when, with who shared it and how it stands in its tooltip; a press opens it, and the row of the one open now is
 * highlighted. Every shared session is listed, whatever its owner has filed it as: Completed is the owner's state,
 * not the guest's. Each row's menu opens it, copies its address or leaves it, which is how a guest clears the list. Nothing of the owner's workspaces or projects is listed. No group while there is none.
 */
export function SharedWithMeGroup({ onOpen }: { onOpen: (path: string) => void }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(true);
  const q = useQuery(guestSessionsQuery());
  const qc = useQueryClient();
  const message = useToast();
  const [confirm, confirmation] = useConfirm();
  const sessions = q.data?.sessions ?? [];
  const openId = routeId(useMatch('/sessions/:id')?.params.id ?? '');
  if (sessions.length === 0) return null;
  const isOpenNow = (s: GuestSessionSummary) => openId != null && routeId(s.id) === openId;
  const menu = (s: GuestSessionSummary): MenuItem[] => [
    { key: 'open', icon: <ExportOutlined />, label: t('common.sharedWithMeOpen'), onSelect: () => onOpen(guestSessionPath(s.id)) },
    {
      key: 'copy',
      icon: <LinkOutlined />,
      label: t('common.sharedWithMeCopyLink'),
      onSelect: () =>
        void copyText(new URL(guestSessionPath(s.id), window.location.origin).href).then((ok) =>
          ok ? message.success(t('common.sharedWithMeLinkCopied')) : message.error(t('common.sharedWithMeCopyFailed')),
        ),
    },
    { type: 'separator' as const, key: 'divider' },
    {
      key: 'leave',
      icon: <LogoutOutlined />,
      label: t('common.sharedWithMeLeaveMenu'),
      danger: true,
      onSelect: () =>
        void confirm({
          title: t('common.sharedWithMeLeaveTitle', { title: titleFirstLine(s.title) }),
          description: t('common.sharedWithMeLeaveDesc', { owner: s.ownerName }),
          confirmText: t('common.sharedWithMeLeaveConfirm'),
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
        <span className="tp-group-name">{t('common.sharedWithMeGroup')}</span>
        <span className="tp-count">{sessions.length}</span>
        <CaretDownOutlined className={`tp-caret ${open ? '' : 'collapsed'}`} />
      </div>
      {open && sessions.map(row)}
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
  const { t } = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const title = titleFirstLine(s.title);
  const about = `${s.ownerName} · ${sharedWithMeStateText(s, t)}`;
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
      {/* The icon column every rail row draws in, so the title lines up with the Project and Workspace names
          (board docs/mocks/share-links/16-shared-with-me-align, option B). */}
      <span className="tp-ico" aria-hidden="true">
        <TeamOutlined />
      </span>
      <Tooltip content={about} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="tp-label">{title}</span>
      </Tooltip>
      <span className="tp-guest-session-time">{ago(s.lastTurnAt ?? s.addedAt, t)}</span>
      {/* Inside the row's link: a press or an Enter on the menu is the menu's, and opens no session. */}
      <span className="tp-workspace-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <Menu
          side="bottom"
          align="end"
          items={menu}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          tooltip={t('common.actions')}
          trigger={
            <button type="button" className="tp-workspace-more" aria-label={t('common.itemActions', { name: title })}>
              <MoreOutlined />
            </button>
          }
        />
      </span>
    </div>
  );
}

/** A guest row's state: from a server that sends the facts, the state word and its marks (lib/sessionDisplay); from
 *  an older one, the shared header's word as before. Never the owner's filing: Completed is theirs, not the guest's. */
function sharedWithMeStateText(s: Parameters<typeof sessionStateWord>[0], t: Translator['t'] = englishTranslator.t): string {
  return sessionDisplayText(s, t) || sessionStateWord({ ...s, lifecycleState: 'OPEN' }, undefined, t);
}
