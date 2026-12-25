import { parseTimelineMarkerId } from '@orbit/shared';
import { canonicalTimelineMarkerId } from './decisionReceipt';
import { encodeId } from './idCodec';

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * A link to one record of a session's transcript — a turn, an event or a tool call — and what the
 * session page does with it: `/sessions/<session>?at=<record>` opens the session scrolled to that
 * record and marks it for a moment (criterion 10 v2: a wiki footnote's location link).
 *
 * The link names the record, never a seq. A seq is the transcript's own ordering and means nothing
 * outside it, while the record's id is what a wiki source stores and what the server resolves:
 * `GET /sessions/:id/events/page?around=<record>` answers with the page the record sits in and the seq
 * it resolved to (an event is itself, a turn the message it sent, a tool call its tool_use).
 *
 * OrbitKit's `DeepLink.swift` reads the same parameter on iOS, from `orbit://session/<id>?at=<record>`
 * and from a page URL of this deployment, so a link opens on the same record in either client.
 */

/** The query parameter a session URL names its record in. */
export const RECORD_PARAM = 'at';

/** The query parameter a session URL uses to name an owner-item card. */
export const ITEM_PARAM = 'item';

/** How long the record a link opened stays marked — long enough to find it after the jump. */
export const RECORD_FLASH_MS = 2400;

// The words the page says about a link to a record — the same sentences iOS says
// (OrbitKit `SessionRecordLink.Copy`, which `TranscriptDeepLinkTests` compares with these).

/** A link to a record that is not in the session it names: a turn that never reached the transcript,
 *  another session's record, one since deleted. The session opens as it would open anyway. */
export const RECORD_NOT_FOUND = 'That message is not in this session';
/** The jump-to-latest control, while the window opened at a record stops short of the tail. */
export const JUMP_TO_LATEST = 'Jump to latest';
/** The newer page such a window is pulling in as the reader scrolls down. */
export const LOADING_NEWER = 'Loading newer messages…';

/** The page that opens a session at one record, both ids in their public spelling. */
export function sessionRecordHref(sessionId: string, recordId: string): string {
  return `/sessions/${encodeURIComponent(encodeId(sessionId))}?${RECORD_PARAM}=${encodeURIComponent(encodeId(recordId))}`;
}

/** A link to the owner-item card delivered into a session. */
export function sessionItemHref(sessionId: string, itemId: string): string {
  return `/sessions/${encodeURIComponent(encodeId(sessionId))}?${ITEM_PARAM}=${encodeURIComponent(encodeId(itemId))}`;
}

/** Explicit owner-item aliases used by callers that name the card rather than the query slot. */
export const sessionOwnerItemHref = sessionItemHref;

/**
 * The record, timeline marker (`<kind>:<refId>`), or ISO 8601 timestamp a session URL names —
 * or null when it names none, or names something invalid: a malformed link opens the session
 * at its latest message, as a link without the parameter does, rather than at an error.
 */
export function recordAtOf(search: URLSearchParams): string | null {
  const raw = search.get(RECORD_PARAM)?.trim();
  if (!raw || raw.length > 200) return null;
  try {
    return encodeId(raw);
  } catch {
    // Fall through to TimelineMarker ids and ISO timestamps supported by `?around=`.
  }
  const marker = parseTimelineMarkerId(raw);
  if (marker && /^[A-Za-z0-9_.:@-]{1,200}$/.test(raw)) {
    return canonicalTimelineMarkerId(marker.kind, marker.refId);
  }
  if (ISO_TIMESTAMP_RE.test(raw) && !Number.isNaN(Date.parse(raw))) {
    return raw;
  }
  return null;
}

/** The owner-item id a session URL names, or null for a malformed/missing parameter. */
export function itemAtOf(search: URLSearchParams): string | null {
  const raw = search.get(ITEM_PARAM)?.trim();
  if (!raw) return null;
  try {
    return encodeId(raw);
  } catch {
    return null;
  }
}

export const ownerItemAtOf = itemAtOf;

/**
 * The page a link card for a session leads to: the session's own page, keeping the record a pasted
 * URL named (`https://<host>/sessions/<id>?at=<record>`) — the card stands for the link, and the link
 * named a place in the conversation, not only the conversation.
 */
export function sessionCardHref(href: string, url: string): string {
  let record: string | null = null;
  try {
    record = recordAtOf(new URL(url).searchParams);
  } catch {
    return href;
  }
  return record ? `${href}?${RECORD_PARAM}=${encodeURIComponent(record)}` : href;
}

/**
 * The element a seq's card starts at: the `data-seq` stamp with the greatest seq at or before it (the
 * last such stamp in the document when several share it). An event folded inside a card — a tool
 * result under its call, a run of grouped calls, a turn Orbit opened under its fold's line —
 * resolves to the card that shows it. Read by seq rather than by document order, because a fold's
 * task tree draws its turns by task, not in the order they happened. The same rule ⌘F lands on a hit
 * with.
 */
export function elementForSeq(root: ParentNode, seq: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestSeq = -Infinity;
  for (const el of root.querySelectorAll<HTMLElement>('[data-seq]')) {
    const s = Number(el.dataset.seq);
    if (Number.isFinite(s) && s <= seq && s >= bestSeq) {
      best = el;
      bestSeq = s;
    }
  }
  return best;
}

/**
 * How far to scroll the transcript so a record sits where a reader looks first: centred when it fits
 * in the view with room to spare, otherwise its top `margin` under the top of the view — a long reply
 * is read from its start.
 */
export function recordScrollDelta(
  view: { top: number; height: number },
  record: { top: number; height: number },
  margin = 96,
): number {
  const gap = record.height <= view.height - 2 * margin ? (view.height - record.height) / 2 : margin;
  return record.top - view.top - gap;
}
