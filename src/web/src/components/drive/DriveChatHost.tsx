import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useChatHost } from '../ChatHost';
import type { ChatOrigin } from '../WikiChatPanel';
import {
  DRIVE_CHAT_PANEL_WIDTH,
  DRIVE_CHAT_STORE,
  createDriveChat,
  driveChatContext,
  driveChatExamples,
  driveChatScope,
  driveChatsQuery,
  driveChatToOpen,
} from '../../lib/driveChat';
import { useLocale } from '../../lib/locale';
import { meQuery } from '../../lib/queries';
import { WIKI_CHAT_NO_ATTACHMENTS, wikiChatAttach, type WikiChatFiles, type WikiChatPage } from '../../lib/wikiChat';
import { useDriveChanges } from '../../lib/useDriveChanges';
import { syncRunning, useDriveSyncs } from '../../lib/driveSyncs';
import { useDriveUploads } from '../../lib/driveUploads';
import {
  readDrivePanelView,
  syncNeedsYou,
  writeDrivePanelView,
  type DrivePanelView,
} from '../../lib/driveActivity';
import { DriveActivityView } from './DriveActivityView';

/** The Drive Chat button's state (docs/mocks/page-chat-trigger/01-desktop-board.html): pressed while open, a ring while work runs, an amber count. */
export interface DriveAgents {
  open: boolean;
  working: boolean;
  /** What waits on the owner: chats' approvals, held change groups, open overwrite questions, failed syncs. */
  count: number;
  toggle: () => void;
}

/**
 * Drive's chat (board docs/mocks/drive-chat/01-board.html ② ⑤, docs/mocks/page-chat-trigger/01-desktop-board.html):
 * the shared chat host, docked beside Drive. At ≥ 1200 it opens by default as the right-hand panel on the chat that
 * needs the owner, else the most recent open one, else New chat; closing via ✕ or the header Chat button is remembered
 * per account on this device until opened again. The folder open and the rows selected ride with each message, said in
 * one grey line under the box; a new chat runs on Orbit Cloud, whose state the panel draws only when Cloud cannot take
 * the chat. Only the files view hosts it: Trash, Storage and share pages do not.
 */
export function DriveChatHost({
  folderId,
  folderName,
  selection,
  children,
}: {
  /** The folder open: null for the drive's top level. */
  folderId: string | null;
  /** Its name, or null while the folder is still being read (no chip yet). */
  folderName: string | null;
  /** The rows selected in the list: they ride in the composer's scope line. */
  selection: WikiChatFiles | null;
  /** The page, given the Chat button state. */
  children: ReactNode | ((state: { agents: DriveAgents }) => ReactNode);
}) {
  const { t } = useLocale();
  const me = useQuery(meQuery());
  const list = useQuery(driveChatsQuery());

  // The chats read counts approvals; held groups, open overwrite questions and failed syncs wait on the owner too.
  const changes = useDriveChanges();
  const syncs = useDriveSyncs();
  const { uploads } = useDriveUploads();
  // A sync needs the owner when it failed, or finished with failed files, nobody has handled it and no agent is on it.
  const failedSyncs = syncs.filter(syncNeedsYou).length;
  const count = (list.data?.fab.needsYou ?? 0) + changes.needsYou + failedSyncs;
  const host = useChatHost({
    scope: me.data?.id ?? null,
    store: DRIVE_CHAT_STORE,
    list,
    shown: true,
    needsYou: count > 0,
    toOpen: driveChatToOpen,
    fixedWidth: DRIVE_CHAT_PANEL_WIDTH,
    frameClass: 'is-drive',
    bareHost: true,
  });
  const agents: DriveAgents = {
    open: host.open,
    working:
      (list.data?.fab.working ?? false) ||
      syncs.some(syncRunning) ||
      uploads.some((u) => u.status === 'queued' || u.status === 'uploading'),
    count,
    toggle: host.toggle,
  };

  // The panel shows the chat or the activity log; the choice is kept on this browser. A chat opened or picked turns it
  // back to the chat.
  const [view, setView] = useState<DrivePanelView>(readDrivePanelView);
  const showView = (next: DrivePanelView) => {
    setView(next);
    writeDrivePanelView(next);
  };
  const shownChat = useRef(host.chat);
  useEffect(() => {
    const was = shownChat.current;
    shownChat.current = host.chat;
    // Turning to another chat is going back to chat; the first chat the panel shows (it opens as the list is read) is not.
    if (was !== null && host.chat !== null && was !== host.chat) showView('chat');
  }, [host.chat]);
  const activityOpen = view === 'activity';

  const [attachments, dispatch] = useReducer(wikiChatAttach, WIKI_CHAT_NO_ATTACHMENTS);
  const page = useMemo<WikiChatPage | null>(
    () => (folderName === null ? null : { kind: 'folder', folderId, label: folderName }),
    [folderId, folderName],
  );
  useEffect(() => dispatch({ type: 'follow', page }), [page]);
  useEffect(() => dispatch({ type: 'files', files: selection }), [selection]);

  const origin = useMemo<ChatOrigin>(
    () => ({
      copy: {
        history: t('drive.chatHistory'),
        noHistory: t('drive.chatNoHistory'),
        placeholder: t('drive.chatPlaceholder'),
        examples: driveChatExamples(t),
      },
      listKey: driveChatsQuery().queryKey,
      create: (body, sent) => createDriveChat(body, sent),
      turnContext: (sent) => {
        const driveContext = driveChatContext(sent);
        return driveContext ? { driveContext } : undefined;
      },
      cards: true,
      scopeFooter: (sent) => driveChatScope(sent, t),
      exampleStyle: 'cards',
    }),
    [t],
  );

  const activityTitle = t('drive.activityTitle');
  return host.render(typeof children === 'function' ? children({ agents }) : children, {
    origin,
    attachments,
    dispatch,
    activity: { label: activityTitle, count: agents.count, onOpen: () => showView('activity') },
    view: activityOpen
      ? {
          title: activityTitle,
          onLeave: () => showView('chat'),
          body: (
            <DriveActivityView
              held={changes.held}
              syncs={syncs}
              uploads={uploads}
              onOpenChat={(sessionId) => {
                showView('chat');
                host.openChat(sessionId);
              }}
            />
          ),
        }
      : null,
  });
}
