// The background-shell derivation now lives in @orbit/shared so the apiserver (which serves the
// authoritative, complete list at GET /sessions/:id/background — derived over ALL persisted
// events) and this client (which derives over its loaded event window for a live overlay) can
// never drift. This module re-exports it and adds the client-only merge that folds the two
// sources into the list the tray renders.
export type { BgShell, BgShellStatus, BgShellCtx } from '@orbit/shared';
export { deriveBackgroundShells, classifyShellStatus } from '@orbit/shared';

import { deriveBackgroundShells, type BgShell } from '@orbit/shared';
import type { RunEvent, TaskActivity } from '../components/Transcript';
import { EMPTY_LIVE_TASK_PROGRESS } from './liveTaskProgress';

/**
 * Fold the server's authoritative list (`server` — every shell the session ever launched, with
 * output recovered from the workspace's persisted Read polls) together with the list derived from the
 * currently-loaded event window (`live` — fewer shells, but the freshest tail for anything still
 * running and any launch that streamed in after the server fetch).
 *
 * Per shell id: a *running* shell prefers `live` (its background_output tail advances live and
 * isn't persisted), everything else prefers `server` (a completed shell's authoritative output
 * comes from a Read poll that may sit outside the loaded window, so `live` can lack it). A shell
 * present in only one source is taken as-is — so older completed shells (server-only) and brand-new
 * launches that arrived over SSE after the fetch (live-only) both survive. Sorted by launch order.
 */
export function mergeBackgroundShells(server: BgShell[], live: BgShell[]): BgShell[] {
  const byId = new Map<string, BgShell>();
  for (const s of server) byId.set(s.shellId, s);
  for (const l of live) {
    const s = byId.get(l.shellId);
    // Keep the server row for a shell that already terminated there, unless the live row is fresher
    // (only possible while it's still running); otherwise the live row wins / introduces the shell.
    //
    // "While it's still running" is not the only way the live row can be the newer one. The server
    // row is a SNAPSHOT taken when this session was opened (one read per open, held for the
    // stream-aware staleTime — useSessionStream's sessionBackgroundQuery): a shell that was running then and has terminated since is reported by the live
    // stream and by nothing else this client will see. Keeping the snapshot there left the tray
    // spinning — and its completion toast silent, which is the one signal that toast exists for —
    // for a process the person had just watched stop (a Stop's kill among them). So a live row
    // that has left `running` also wins over a server row still in it; the two terminal rows
    // together still keep the server's authoritative copy, and its output is not lost either way
    // (keepNewerOutput).
    if (s && (l.status === 'running' || s.status === 'running')) byId.set(l.shellId, keepServerFacts(keepNewerOutput(l, s), s));
    else if (!s) byId.set(l.shellId, l);
  }
  return [...byId.values()].sort((a, b) => a.startedSeq - b.startedSeq);
}

/** What only the server states about a shell, kept on the live row that wins: whether its owner can stop it. */
function keepServerFacts(row: BgShell, server: BgShell): BgShell {
  return server.stoppable === undefined ? row : { ...row, stoppable: server.stoppable };
}

/**
 * Take the running shell's live row but keep whichever *output snapshot* is newer. The server
 * scans every persisted event and reads each Read poll whole; this client derives from a loaded
 * window whose bulky tool results arrive clipped to a preview (api.ts MAX_EVENT_PAYLOAD). So when
 * the server's snapshot is at least as recent, it's the better copy — the live row only genuinely
 * leads once its own (never-clipped, never-persisted) background_output tail has advanced past it.
 */
function keepNewerOutput(live: BgShell, server: BgShell): BgShell {
  if (server.latestOutputSeq == null) return live;
  if (live.latestOutputSeq != null && live.latestOutputSeq > server.latestOutputSeq) return live;
  return {
    ...live,
    latestOutput: server.latestOutput,
    latestOutputSeq: server.latestOutputSeq,
    latestOutputTs: server.latestOutputTs,
  };
}

/**
 * Which background Agent/Workflow calls are still at work, read off the transcript alone, for a page that has no
 * session stream (a share link, a guest's page): the owner's own live overlay (useSessionStream), without the server
 * list. A call's result is only its launch receipt, so without this its card is checked off the moment it starts.
 */
export function transcriptTaskActivity(events: readonly RunEvent[], sessionLive: boolean): TaskActivity {
  const running = new Set<string>();
  for (const s of deriveBackgroundShells(events as RunEvent[], { sessionLive })) {
    if ((s.kind === 'agent' || s.kind === 'workflow') && s.status === 'running') running.add(s.toolUseId);
  }
  return { live: EMPTY_LIVE_TASK_PROGRESS, running };
}
