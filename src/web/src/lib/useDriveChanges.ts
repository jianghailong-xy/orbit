import { useCallback, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { DriveChatChangeGroup } from '@orbit/shared';
import { driveChatsQuery } from './driveChat';
import {
  driveChangesNeedYou,
  driveGroupNeedsYou,
  driveChatGroupsQuery,
  driveChatQuestionsQuery,
  driveMarks,
  readSeenMarks,
  writeSeenMarks,
  type DriveMark,
} from './driveChanges';
import { meQuery } from './queries';

/** The most open chats whose changes are read for marks and the round button's count. */
const CHATS_READ = 20;

/**
 * What the owner's open Drive chats changed and asked, over all of them (board drive-chat 01 ③ ⑤): how many held groups and
 * open questions wait on the owner, and the marks the list carries once when shown (and cleared right away if opened). One
 * read per chat, shared with the chat's own cards by the query keys.
 */
export function useDriveChanges(): {
  needsYou: number;
  /** The held groups, each with the title of the chat that holds them. */
  held: { group: DriveChatChangeGroup; chatTitle: string }[];
  markOf: (entryId: string) => DriveMark | null;
  /** Mark a row seen right away when opened. */
  opened: (entryId: string) => void;
  /** Record marks shown on screen so they are not shown again on a reload or return, while staying visible for this visit. */
  shown: (entryIds: readonly string[]) => void;
  /** Clear marks already shown during the folder visit that just ended. */
  commitShown: () => void;
} {
  const me = useQuery(meQuery());
  const scope = me.data?.id ?? null;
  const list = useQuery(driveChatsQuery());
  const ids = (list.data?.chats ?? []).filter((chat) => chat.open).slice(0, CHATS_READ).map((chat) => chat.sessionId);
  const working = list.data?.fab.working ?? false;
  const groups = useQueries({ queries: ids.map((id) => driveChatGroupsQuery(id, working)) });
  const questions = useQueries({ queries: ids.map((id) => driveChatQuestionsQuery(id, working)) });

  const allGroups = groups.flatMap((read) => read.data ?? []);
  const allQuestions = questions.flatMap((read) => read.data ?? []);
  const needsYou = driveChangesNeedYou(allGroups, allQuestions);
  const marks = useMemo(
    () => driveMarks(allGroups),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groups.map((read) => read.dataUpdatedAt).join(',')],
  );
  // Snapshot of marks already seen on this device when this account's Drive opened; writing new keys to storage while
  // viewing does not re-read and clear the marks currently on screen until the visit ends.
  const initialSeen = useMemo(() => readSeenMarks(scope), [scope]);
  const [dismissed, setDismissed] = useState<{ scope: string | null; keys: ReadonlySet<string> }>({
    scope,
    keys: new Set(),
  });
  const shownKeysRef = useRef<{ scope: string | null; keys: Set<string> }>({ scope, keys: new Set() });

  const pendingFor = useCallback((currentScope: string): Set<string> => {
    if (shownKeysRef.current.scope !== currentScope) {
      shownKeysRef.current = { scope: currentScope, keys: new Set() };
    }
    return shownKeysRef.current.keys;
  }, []);

  const isSeen = useCallback(
    (key: string): boolean => initialSeen.has(key) || (dismissed.scope === scope && dismissed.keys.has(key)),
    [initialSeen, dismissed, scope],
  );

  const markOf = useCallback(
    (entryId: string): DriveMark | null => {
      if (!scope) return null;
      const found = marks.get(entryId);
      return found && !isSeen(found.key) ? found.mark : null;
    },
    [scope, marks, isSeen],
  );

  const shown = useCallback(
    (entryIds: readonly string[]) => {
      if (!scope) return;
      const pending = pendingFor(scope);
      const toWrite: string[] = [];
      for (const entryId of entryIds) {
        const found = marks.get(entryId);
        if (found && !isSeen(found.key) && !pending.has(found.key)) {
          pending.add(found.key);
          toWrite.push(found.key);
        }
      }
      if (toWrite.length > 0) writeSeenMarks(scope, toWrite);
    },
    [scope, marks, isSeen, pendingFor],
  );

  const opened = useCallback(
    (entryId: string) => {
      if (!scope) return;
      const found = marks.get(entryId);
      if (!found || isSeen(found.key)) return;
      pendingFor(scope).delete(found.key);
      writeSeenMarks(scope, [found.key]);
      setDismissed((prev) => {
        const base = prev.scope === scope ? prev.keys : new Set<string>();
        if (base.has(found.key)) return prev;
        const next = new Set(base);
        next.add(found.key);
        return { scope, keys: next };
      });
    },
    [scope, marks, isSeen, pendingFor],
  );

  const commitShown = useCallback(() => {
    if (!scope) return;
    const pending = pendingFor(scope);
    if (pending.size === 0) return;
    const keys = [...pending];
    pending.clear();
    setDismissed((prev) => {
      const base = prev.scope === scope ? prev.keys : new Set<string>();
      const next = new Set(base);
      for (const key of keys) next.add(key);
      return { scope, keys: next };
    });
  }, [scope, pendingFor]);

  const titles = new Map((list.data?.chats ?? []).map((chat) => [chat.sessionId, chat.title]));
  const held = allGroups.filter(driveGroupNeedsYou).map((group) => ({ group, chatTitle: titles.get(group.sessionId) ?? 'Drive chat' }));
  return { needsYou, held, markOf, opened, shown, commitShown };
}
