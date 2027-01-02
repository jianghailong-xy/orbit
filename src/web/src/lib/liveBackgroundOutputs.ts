import type { RunEvent } from './useSessionStream';

const NON_DURABLE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'text_delta',
  'thinking_delta',
  'tool_output',
  'background_output',
  'task_progress',
  'approval_request',
  'approval_resolved',
  'queued_turns_changed',
  'translation',
  'resync',
  'ping',
]);

/**
 * Whether an event is durable transcript history with a real 1-based server seq.
 *
 * Broadcast-only frames (`seq: 0`, e.g. Runner Link `background_output`) and terminal sentinels
 * (`Number.MAX_SAFE_INTEGER`) must never sit in the cached transcript window or IndexedDB: sorting
 * puts `seq: 0` ahead of the window and makes `oldestSeq: 0, hasMoreOlder: false` look like the
 * start of the conversation.
 */
export function isDurableTranscriptEvent(e: { seq: unknown; type?: unknown }): boolean {
  return (
    typeof e.seq === 'number' &&
    Number.isSafeInteger(e.seq) &&
    e.seq > 0 &&
    e.seq !== Number.MAX_SAFE_INTEGER &&
    (e.type === undefined || (typeof e.type === 'string' && !NON_DURABLE_EVENT_TYPES.has(e.type)))
  );
}

/**
 * Live output tails for background shells (`background_output`), kept out of the durable
 * transcript window for the same reason `tool_output` and `task_progress` are: they are
 * broadcast-only animation (carrying `seq: 0` over Runner Link) and must never enter `seen`,
 * advance `lastSeq`, or be written to the browser's transcript cache as `seq: 0` rows.
 */
export type LiveBackgroundOutputs = ReadonlyMap<string, RunEvent>;

export type SessionLiveBackgroundOutputs = {
  sessionId: string | null;
  outputs: LiveBackgroundOutputs;
};

export const EMPTY_LIVE_BACKGROUND_OUTPUTS: LiveBackgroundOutputs = new Map();

const TERMINAL = new Set(['completed', 'failed', 'killed', 'stopped']);

function shellKey(payload: Record<string, unknown>): string {
  if (typeof payload.toolUseId === 'string' && payload.toolUseId) return payload.toolUseId;
  if (typeof payload.shellId === 'string' && payload.shellId) return payload.shellId;
  return '';
}

/** Apply one SSE event to the live background-shell output map. */
export function reduceLiveBackgroundOutputs(
  current: LiveBackgroundOutputs,
  event: RunEvent,
  afterSeq: number,
): LiveBackgroundOutputs {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (event.type === 'background_output') {
    const key = shellKey(payload);
    if (!key || typeof payload.content !== 'string') return current;
    const rawSeq =
      typeof event.seq === 'number' &&
      Number.isSafeInteger(event.seq) &&
      event.seq > 0 &&
      event.seq !== Number.MAX_SAFE_INTEGER
        ? event.seq
        : 0;
    const seq = Math.max(rawSeq, afterSeq + 1);
    const prev = current.get(key);
    if (prev && prev.payload?.content === payload.content && prev.seq >= seq) return current;
    const next = new Map(current);
    next.set(key, { ...event, seq });
    return next;
  }
  if (event.type === 'background_task' && TERMINAL.has(String(payload.status ?? ''))) {
    const keys = [
      typeof payload.toolUseId === 'string' ? payload.toolUseId : '',
      typeof payload.shellId === 'string' ? payload.shellId : '',
    ].filter(Boolean);
    if (!keys.some((k) => current.has(k))) return current;
    const next = new Map(current);
    for (const k of keys) next.delete(k);
    return next.size > 0 ? next : EMPTY_LIVE_BACKGROUND_OUTPUTS;
  }
  if (
    (payload.final === true || (event.type === 'system' && payload.subtype === 'resumed')) &&
    current.size > 0
  ) {
    return EMPTY_LIVE_BACKGROUND_OUTPUTS;
  }
  return current;
}
