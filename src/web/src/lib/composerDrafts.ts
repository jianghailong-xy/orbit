/**
 * Per-session Composer drafts: local persistence and one-line preview formatting for the session list
 * (Option B + P1: neutral Draft pill on line 2, spinner / Needs you chip preserved).
 */

export interface SessionDraftAttachmentLike {
  mime?: string | null;
}

export interface SessionDraftPreview {
  /** Single-line text rendered beside the Draft pill. */
  text: string;
  /** True when the draft holds staged attachments with no text. */
  attachmentOnly: boolean;
  /** Tooltip / accessible label. */
  hint: string;
}

const STORAGE_KEY = 'orbit.sessionComposerDrafts.v1';
const MAX_STORED_DRAFTS = 200;

/** Formats a session's unsent text and/or staged attachments for its row in the session list. */
export function formatSessionDraftPreview(
  text: string | null | undefined,
  attachments?: ReadonlyArray<SessionDraftAttachmentLike> | null,
): SessionDraftPreview | null {
  const flat = typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : '';
  if (flat) {
    return {
      text: flat,
      attachmentOnly: false,
      hint: `Draft: ${flat}`,
    };
  }
  const count = attachments?.length ?? 0;
  if (count === 0) return null;
  let imageCount = 0;
  for (const item of attachments!) {
    if (typeof item.mime === 'string' && item.mime.toLowerCase().startsWith('image/')) {
      imageCount += 1;
    }
  }
  const label =
    imageCount === count
      ? count === 1
        ? '1 image'
        : `${count} images`
      : imageCount === 0
        ? count === 1
          ? '1 file'
          : `${count} files`
        : `${count} attachments`;
  return {
    text: label,
    attachmentOnly: true,
    hint: `Draft: ${label}`,
  };
}

/** Updates an immutable session-draft map, returning the same reference when unchanged. */
export function syncSessionDraftMap(
  prev: Record<string, string>,
  sessionId: string,
  text: string,
): Record<string, string> {
  const keep = text.trim().length > 0;
  if (!keep) {
    if (!(sessionId in prev)) return prev;
    const next = { ...prev };
    delete next[sessionId];
    return next;
  }
  if (prev[sessionId] === text) return prev;
  return { ...prev, [sessionId]: text };
}

/** Reads all locally persisted per-session drafts from localStorage. */
export function loadStoredSessionDrafts(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key && key !== 'new' && typeof value === 'string' && value.trim().length > 0) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Persists or clears one session's draft text in localStorage, bounded to the most recent entries. */
export function saveStoredSessionDraft(sessionId: string, text: string): void {
  if (!sessionId || sessionId === 'new') return;
  try {
    if (typeof localStorage === 'undefined') return;
    const current = loadStoredSessionDrafts();
    const keep = text.trim().length > 0;
    if (!keep) {
      if (!(sessionId in current)) return;
      delete current[sessionId];
    } else {
      if (current[sessionId] === text) return;
      // Delete and re-insert so the most recently edited session stays at the tail when trimming.
      delete current[sessionId];
      current[sessionId] = text;
      const keys = Object.keys(current);
      if (keys.length > MAX_STORED_DRAFTS) {
        for (const stale of keys.slice(0, keys.length - MAX_STORED_DRAFTS)) {
          delete current[stale];
        }
      }
    }
    if (Object.keys(current).length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    }
  } catch {
    // Private browsing or storage quota exceeded — keep in-memory draft working without crashing.
  }
}

/** Removes a session's stored draft (e.g. after permanent deletion). */
export function clearStoredSessionDraft(sessionId: string): void {
  saveStoredSessionDraft(sessionId, '');
}
