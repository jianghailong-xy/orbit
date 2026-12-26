import { useEffect, useMemo, useReducer, type ReactNode } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionScheduleCardsQuery, viewerTimezone } from '../lib/schedules';
import { SCHEDULE_COPY, schedulePageChatOpening, type SchedulePageChatResponse } from '@orbit/shared';
import { useChatHost } from './ChatHost';
import type { ChatOrigin } from './WikiChatPanel';
import { meQuery, runnersQuery, sessionsQuery, workspacesQuery } from '../lib/queries';
import { WIKI_CHAT_NO_ATTACHMENTS, sendChatTurn, wikiChatAttach, type WikiChatSchedule } from '../lib/wikiChat';
import type { ScheduleChatHost } from '../lib/scheduleChatHost';
import { useLocale } from '../lib/locale';
import {
  SCHEDULED_CHAT_CHOOSE_WORKSPACE,
  SCHEDULED_CHAT_HISTORY,
  SCHEDULED_CHAT_NO_HISTORY,
  SCHEDULED_CHAT_NO_WORKSPACE,
  SCHEDULED_CHAT_PLACEHOLDER,
  SCHEDULED_CHAT_RANGE,
  SCHEDULED_CHAT_STORE,
  SCHEDULED_CHAT_WIDTH,
  createScheduledChat,
  scheduledChatContext,
  scheduledChatDefaultWorkspace,
  scheduledChatHistoryQuery,
  scheduledChatHostList,
  scheduledChatQuery,
  scheduledChatToOpen,
  scheduledChatWorkspace,
} from '../lib/scheduledChat';

type WorkspaceRow = { id: string; name: string; createdAt: string; position?: number | null; runnerId?: string | null };

/**
 * The Scheduled page's chat (docs/scheduled-chat-design.md §2, §3, §6; board scheduled-chat 01 parts 1–2): a thin host
 * of the shared chat panel — the session page's SessionConversation and SessionComposer, the history, `+`, `↗` and `✕` —
 * docked on the right of the Scheduled page. What is the page's own:
 *
 * - it opens only on a press of the page's Chat button (`toggle`), never by itself, and whether it was left open is kept
 *   on this device (D3 A). The address names the chat shown (`?chat=<session>`), so a reload keeps it;
 * - a new chat shows Orbit's opening (`GET /api/schedules/chat`) and Runs in, whose default is the page's workspace
 *   filter, else the account's default workspace, never the last one used (§5). Its first message opens it (`POST`);
 * - its history is the account's Scheduled chats; its width 400, dragged between 400 and 480 (§6);
 * - at 1200–1439 the app sidebar folds to its icon rail, below 1200 it slides over the page, below 640 it is a sheet.
 */
export function useScheduledChatPanel({
  workspaceFilter,
  selected,
  host: scheduleHost,
  onChanged,
}: {
  workspaceFilter: string | null;
  /** The row selected in the list: it rides along as the composer's chip. */
  selected: WikiChatSchedule | null;
  /** Opens a schedule's row in the inspector, which takes the chat's place in the page's one right-hand column. */
  host: ScheduleChatHost;
  /** A change the chat made: the page flashes the row. */
  onChanged: (scheduleId: string) => void;
}) {
  const qc = useQueryClient();
  const { t, resolved } = useLocale();
  const me = useQuery(meQuery());
  const sessions = useQuery(sessionsQuery());
  const workspaces = useQuery(workspacesQuery());
  const runners = useQuery(runnersQuery());

  // Where a new chat may run: the owner's workspaces that have a machine, named with it and whether it is online.
  const choices = useMemo(
    () =>
      workspaces.data
        ? (workspaces.data as WorkspaceRow[]).filter((row) => row.runnerId).map((row) => scheduledChatWorkspace(row, runners.data ?? []))
        : undefined,
    [workspaces.data, runners.data],
  );
  const defaultId = scheduledChatDefaultWorkspace(workspaceFilter, (workspaces.data ?? []) as WorkspaceRow[])?.id ?? null;
  const defaultWorkspace = choices?.find((choice) => choice.id === defaultId) ?? null;

  const ready = sessions.data !== undefined && workspaces.data !== undefined;
  const listData = useMemo(
    () => (ready ? scheduledChatHostList(sessions.data ?? [], defaultWorkspace, t) : undefined),
    [ready, sessions.data, defaultWorkspace, t],
  );
  // The account's open chat as the opening last read it, when it has been read; else the newest open one listed.
  const toOpen = useMemo(
    () => (chats: Parameters<typeof scheduledChatToOpen>[0]) =>
      scheduledChatToOpen(chats, qc.getQueryData<SchedulePageChatResponse>(scheduledChatQuery().queryKey)?.sessionId),
    [qc],
  );

  // A card the chat put up waits on the person's Allow (design §3): read from each open chat's own schedule cards,
  // never stored. A chat's row says only that a turn runs or an approval waits.
  const chatIds = useMemo(() => (listData?.chats ?? []).map((chat) => chat.sessionId), [listData]);
  const cardReads = useQueries({ queries: chatIds.map((id) => sessionScheduleCardsQuery(id)) });
  const waitingCards = cardReads.reduce(
    (n, read) => n + (read.data?.cards ?? []).filter((card) => card.state === 'PENDING').length,
    0,
  );
  const working = listData?.fab.working ?? false;
  const needsYouCount = (listData?.fab.needsYou ?? 0) + waitingCards;

  const host = useChatHost({
    scope: me.data?.id ?? null,
    store: SCHEDULED_CHAT_STORE,
    list: { data: listData, isPending: !ready },
    shown: true,
    needsYou: needsYouCount > 0,
    opens: 'on-press',
    toOpen,
    fixedWidth: SCHEDULED_CHAT_WIDTH,
    range: SCHEDULED_CHAT_RANGE,
    frameClass: 'is-sched',
    bareHost: true,
  });

  // Orbit's opening is read while the panel is open: a closed panel reads nothing of its own.
  const opening = useQuery({ ...scheduledChatQuery(), enabled: host.open });
  const [attachments, dispatch] = useReducer(wikiChatAttach, WIKI_CHAT_NO_ATTACHMENTS);
  // The selected row follows into the composer as a chip until the message is sent (design §2.4).
  const selectedId = selected?.id ?? null;
  const selectedTitle = selected?.title ?? '';
  useEffect(() => {
    dispatch({ type: 'schedule', schedule: selectedId ? { id: selectedId, title: selectedTitle } : null });
  }, [selectedId, selectedTitle]);
  // The server words the opening in English beside the facts it is about; another language words those facts here.
  const said = opening.data?.opening;
  const words = useMemo(
    () => said && resolved !== 'en' ? schedulePageChatOpening({ counts: said.counts, next: said.next, now: new Date(), viewerTimezone: viewerTimezone() }, t) : said,
    [said, resolved, t],
  );
  const origin = useMemo<ChatOrigin>(
    () => ({
      copy: {
        history: t(SCHEDULED_CHAT_HISTORY),
        noHistory: t(SCHEDULED_CHAT_NO_HISTORY),
        // Orbit's opening (§4.1): the counts and the next run, then the examples, then what applies at once.
        emptyHint: words
          ? words.nextText ? t(SCHEDULE_COPY.sentences, { first: words.summary, second: words.nextText }) : words.summary
          : '',
        emptyNote: words?.examplesLead ?? '',
        examples: words?.examples,
        closing: words?.closing,
        placeholder: t(SCHEDULED_CHAT_PLACEHOLDER),
        noWorkspace: t(SCHEDULED_CHAT_NO_WORKSPACE),
        chooseWorkspace: t(SCHEDULED_CHAT_CHOOSE_WORKSPACE),
      },
      listKey: ['schedules', 'chat'],
      create: async (body) => {
        const created = await createScheduledChat(body);
        void qc.invalidateQueries({ queryKey: ['sessions'] });
        return created;
      },
      turnContext: (sent) => scheduledChatContext(workspaceFilter, sent),
      schedules: { host: scheduleHost, changed: onChanged },
      choices,
      history: (q) => scheduledChatHistoryQuery(qc, q, t),
    }),
    [words, choices, workspaceFilter, qc, scheduleHost, onChanged, t],
  );

  /**
   * While the panel is open the quick-add line's sentence goes into the chat (design §2.8): a new chat opens with it in
   * the Runs in workspace, an open one takes it as its next message with the page's view — one composer, one set of
   * workspace rules.
   */
  const sendIntoChat = async (text: string): Promise<void> => {
    const open = host.shownChat;
    if (!open) {
      if (!defaultWorkspace) throw new Error(t(SCHEDULED_CHAT_NO_WORKSPACE));
      const created = await createScheduledChat({ workspaceId: defaultWorkspace.id, content: text });
      void qc.invalidateQueries({ queryKey: ['sessions'] });
      host.openChat(created.sessionId);
      return;
    }
    await sendChatTurn(open, text, scheduledChatContext(workspaceFilter, attachments));
    dispatch({ type: 'sent' });
    void qc.invalidateQueries({ queryKey: ['session', open] });
  };

  return {
    open: host.open,
    toggle: host.toggle,
    close: host.close,
    sendIntoChat,
    working,
    needsYouCount,
    render: (children: ReactNode) => host.render(children, { origin, attachments, dispatch }),
  };
}
