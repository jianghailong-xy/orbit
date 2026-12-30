import { CloseOutlined } from '@ant-design/icons';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import type { GuestQueuedMessage, TimelineMarker } from '@orbit/shared';
import {
  ApiError,
  cancelGuestTurn,
  fetchGuestAttachmentObjectUrl,
  getGuestEventFull,
  getGuestEventPage,
  getGuestEventsAfter,
  getGuestSession,
  getGuestTurns,
  guestStreamUrl,
  retryGuestTurnTranslation,
  sendGuestTurn,
  sendGuestTurnAsWritten,
  steerGuestTurn,
  uploadGuestAttachment,
  type GuestSessionNow,
  type SharedEvent,
} from '../api';
import {
  GUEST_TURNS_CHANGED_FRAME,
  type GuestQueuedTurn,
  type SessionTurnIntent,
  type SessionTurnPlacement,
  type TranslationActionResponse,
} from '@orbit/shared';
import { sanitizedTimelineMarkerInserts } from '../components/SanitizedTimelineMarker';
import {
  AttachmentFolderContext,
  AttachmentResolverContext,
  EventFullCtx,
  PublicLinkResolverCtx,
  type PublicLinkResolver,
  QueuedUserTurn,
  type RunEvent,
  StreamingDraftsCtx,
  TaskActivityCtx,
  Transcript,
  TranscriptReplyCtx,
  type TranscriptReplyQuote,
  type TurnImage,
} from '../components/Transcript';
import { type TranslationActions, TranslationCtx } from '../components/TranslationParts';
import {
  optimizedSendOf,
  type OptimizedInsert,
  type PromptOptimizerTarget,
} from '../components/PromptOptimizer';
import { Tooltip } from '../components/ui/Tooltip';
import {
  type ComposerImage,
  QueuedTurnMeta,
  SessionComposer,
  useComposerImages,
} from '../components/WorkspaceView';
import { transcriptTaskActivity } from '../lib/backgroundShells';
import { mergeTimelineMarkers } from '../lib/decisionReceipt';
import { isCurrentWorkUnavailable } from '../lib/composerSendState';
import { memoizeEventFull } from '../lib/eventFull';
import { routeId } from '../lib/idCodec';
import { meQuery } from '../lib/queries';
import { newRunRequestToken } from '../lib/runRequestToken';
import { supersedesLiveDrafts } from '../lib/steerDelivery';
import {
  isSessionLive,
  isSessionQueued,
  isSessionWorking,
  sessionLifecycleStateOf,
  type SessionStateSource,
} from '../lib/sessionState';
import { NEAR_BOTTOM, sampleTail } from '../lib/tailPinning';
import { titleFirstLine } from '../lib/title';
import { followDelay, SharedSessionStatus, WORKING_POLL_MS } from './SharedSessionPage';

const TAIL_PAGE = 200;
const OLDER_PAGE = 200;
const NEWER_PAGE = 200;
const LOAD_OLDER_AT = 400;
/** How soon the page asks again while a message it sent has not come back from the runner yet: the runner writes it
 *  a moment after the send is accepted, and the working clock (4 s) left the sender looking at nothing until then. */
const ECHO_POLL_MS = 500;
/** How long it asks that often. A message behind a running turn is echoed only when its turn starts, which can be
 *  minutes; it stays drawn meanwhile, and the page falls back to the working clock. */
const ECHO_POLL_FOR_MS = 10_000;
/** A dropped stream is opened again from the newest seq on the page after 1 s, then 2, 4… up to 30 s, plus jitter
 *  (docs/session-viewer-stream-design.md §6). */
const STREAM_RETRY_MS = 1000;
const STREAM_RETRY_MAX_MS = 30_000;
/** Reopens in a row that never got an answer before the page goes back to polling: a refusal (429, a 404 from a
 *  server without the route, the invitation gone) looks to EventSource like any failed open. */
const STREAM_REOPEN_TRIES = 4;

/** The half-written reply the stream's deltas draw (StreamingDraftsCtx). */
interface Drafts {
  text: string;
  think: string;
  thinkStartedAt?: number;
}
const NO_DRAFTS: Drafts = { text: '', think: '' };

/** Held for its translation (Settings › Translation, the owner's): still translating, or failed and not sent. */
const isHeld = (turn: GuestQueuedTurn | undefined) =>
  turn?.translation?.state === 'TRANSLATING' || turn?.translation?.state === 'FAILED';
/** What the guest typed: a listed message's `content` is the translation once there is one. */
const typedWords = (turn: GuestQueuedTurn) => turn.translation?.original ?? turn.content;

/** A message this page sent, drawn at once until the runner's own `user` event for its turn arrives. */
interface SentTurn {
  key: string;
  /** Set once the send is accepted: the turn the echo will carry. */
  turnId?: string;
  /** Where the server put it (its receipt, never a guess): behind the running turn, or into it. */
  placement?: SessionTurnPlacement;
  text: string;
  ts: string;
  /** The local previews of the images sent with it, drawn in its bubble at once and kept, under its turn id, for the
   *  echo too: the echo would otherwise fetch them back through the guest door, and the pictures would blink. */
  images: TurnImage[];
}

/** What the guest door answers for every session the caller cannot reply in (§4): removed, left, Trash or deleted. */
export const GUEST_NOT_SHARED = 'This conversation is no longer shared with you.';

/** The guest page's words for each state of the session (docs/session-guests-design.md §4; project 3504qZwKVUy7ccEQYo3HR, D3). */
export const guestCopy = {
  placeholder: (owner: string) => `Message ${owner}’s agent…`,
  waiting: (owner: string) => `Waiting for ${owner} to approve`,
  restarts: (owner: string) => `Send to continue — this restarts the session on ${owner}’s machine.`,
};

const GUEST_MODE_WORDS: Record<string, string> = {
  default: 'Default',
  plan: 'Plan',
  acceptEdits: 'Accept edits',
  auto: 'Auto',
  dontAsk: "Don't ask",
  bypassPermissions: 'Bypass',
};

/** One read-only line about the owner's limits (project 3504qZwKVUy7ccEQYo3HR, D3): whose agent, mode word, who approves. */
export function guestLimitsLine(owner: string, permissionMode?: string | null): string {
  const modeWord = permissionMode ? (GUEST_MODE_WORDS[permissionMode] ?? permissionMode) : null;
  return [
    `${owner}’s agent`,
    ...(modeWord ? [modeWord] : []),
    `${owner} approves risky steps`,
  ].join(' · ');
}

const GUEST_HISTORY_PREFIX = 'orbit.guestComposerHistory:';
const GUEST_HISTORY_MAX = 100;
const guestHistoryKey = (userId: string, sessionId: string) => `${GUEST_HISTORY_PREFIX}${userId}:${sessionId}`;
function loadGuestHistory(userId: string | undefined, sessionId: string): string[] {
  if (!userId) return [];
  try {
    const arr = JSON.parse(localStorage.getItem(guestHistoryKey(userId, sessionId)) ?? '[]');
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function pushGuestHistory(userId: string | undefined, sessionId: string, entry: string): void {
  if (!userId) return;
  const trimmed = entry.trim();
  if (!trimmed) return;
  const list = loadGuestHistory(userId, sessionId);
  if (list[list.length - 1] === trimmed) return;
  list.push(trimmed);
  while (list.length > GUEST_HISTORY_MAX) list.shift();
  try {
    localStorage.setItem(guestHistoryKey(userId, sessionId), JSON.stringify(list));
  } catch {
    // ignore quota/serialization errors — history is best-effort
  }
}

/** Single-line banner text for a quoted transcript message above the composer. */
function replyQuoteBanner(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const preview = compact.length > 100 ? `${compact.slice(0, 99)}…` : compact;
  return `Replying to: "${preview}"`;
}

/** Prepend the quoted message as a Markdown blockquote ahead of the guest's reply. */
function formatQuotedMessage(quote: string, body: string): string {
  const quoted = quote
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return body ? `${quoted}\n\n${body}` : quoted;
}

/** A guest page names nothing outside the conversation: every link it holds is drawn as its words. */
const NOTHING_ELSE_SHARED: PublicLinkResolver = () => null;

const isGone = (e: unknown) => e instanceof ApiError && e.status === 404;

/** The line under a message still waiting to be delivered (the owner's queued tail says the same, QueuedTurnMeta). */
const QUEUED_LINE = (
  <span className="chat-queued-meta">
    <span className="chat-queued-tag">Queued</span>
  </span>
);

/** Someone else's queued message as the event its echo will be (lib/acceptedUserTurn `queuedTurnEvent`), so it reads
 *  the same before and after a runner takes it: headed `From <name>` for another guest, as the owner's for the owner. */
function queuedMessageEvent(q: GuestQueuedMessage): RunEvent {
  return {
    seq: 0,
    type: 'user',
    turnId: q.turnId,
    ts: q.createdAt,
    payload: {
      text: q.content,
      ...(q.attachments.length ? { attachments: q.attachments.map(({ id, mimeType }) => ({ id, mime: mimeType })) } : {}),
      ...(q.translation ? { translation: q.translation } : {}),
      ...(q.externalSender ? { externalSender: q.externalSender } : {}),
    },
  };
}

/**
 * `/g/<sessionId>`, the guest page's first address: a session shared with you now opens at the same `/sessions/<id>`
 * its owner opens (board docs/mocks/share-links/11-guest-one-link, D8), so an old link goes there.
 */
export function GuestLinkRedirect() {
  const { sessionId = '' } = useParams();
  return <Navigate to={`/sessions/${sessionId}`} replace />;
}

/**
 * The guest view (docs/session-guests-design.md §4; boards docs/mocks/share-links/10-session-guests-3 and
 * 11-guest-one-link-2): a session someone invited you to reply in, drawn in your own app where `/sessions/<id>`
 * finds no session of yours (D9). Its head — title, `Shared by <owner>`, the session's status and a Guest badge —
 * over the Transcript the guest door projects, followed as the public page follows it, and a composer that takes
 * words and images — pasted, dropped or picked, PNG, JPEG, WebP or GIF up to 5MB as the owner's composer takes them,
 * uploaded through the guest door and previewed until sent: no mode, model or effort, no `!` shell, no other files.
 * A message is a turn of the owner's session, on the owner's machine; one to an ended session restarts it there.
 */
export function GuestSessionView({ sessionId }: { sessionId: string }) {
  return <GuestConversation key={sessionId} sessionId={sessionId} />;
}

/**
 * The guest door's read of a session, and its newest page: what the guest view opens on, and what `/sessions/<id>`
 * asks once the owner's read has found no session of yours there. One query, so the view opens on the answer the
 * question already fetched.
 */
export const guestSessionQuery = (sessionId: string) =>
  queryOptions({
    queryKey: ['guest-session', sessionId] as const,
    meta: { entities: ['session'] },
    queryFn: () => getGuestSession(sessionId, TAIL_PAGE),
    retry: false,
    staleTime: Infinity,
  });

function GuestConversation({ sessionId }: { sessionId: string }) {
  const { data, isLoading, error } = useQuery(guestSessionQuery(sessionId));
  const me = useQuery(meQuery());
  const fetchFull = useMemo(() => memoizeEventFull((seq: number) => getGuestEventFull(sessionId, seq)), [sessionId]);
  // A turn's images are read through the guest door: the owner's `/attachments/:id` answers a guest 404.
  const resolveAttachment = useMemo(() => (id: string) => fetchGuestAttachmentObjectUrl(sessionId, id), [sessionId]);

  const [older, setOlder] = useState<SharedEvent[]>([]);
  const [olderMarkers, setOlderMarkers] = useState<TimelineMarker[]>([]);
  const [newer, setNewer] = useState<SharedEvent[]>([]);
  const [newerMarkers, setNewerMarkers] = useState<TimelineMarker[]>([]);
  const [now, setNow] = useState<GuestSessionNow | null>(null);
  const [gone, setGone] = useState(false);
  const [draft, setDraft] = useState('');
  const [histIdx, setHistIdx] = useState(-1);
  const [histDraft, setHistDraft] = useState('');
  const [replyQuote, setReplyQuote] = useState<TranscriptReplyQuote | null>(null);
  const [optimizedInsert, setOptimizedInsert] = useState<OptimizedInsert | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [steeringTurns, setSteeringTurns] = useState<ReadonlySet<string>>(() => new Set());
  const [images, setImages] = useState<ComposerImage[]>([]);
  const [dragging, setDragging] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const uploadImage = useCallback((file: File) => uploadGuestAttachment(sessionId, file), [sessionId]);
  // The owner composer's staging, held to its pictures and sent through the guest door.
  const { addImage, removeImage } = useComposerImages(true, sessionId, setImages, { upload: uploadImage, imagesOnly: true });
  const readyImages = images.filter((im) => im.status === 'done' && im.id);
  const readyIds = readyImages.map((im) => im.id as string);
  const uploading = images.some((im) => im.status === 'uploading');
  const addFiles = (files: File[]) => files.forEach((f) => void addImage(f));
  // Bumped by a send, so the follow loop asks at once for the echo and the run it started.
  const [kick, setKick] = useState(0);
  const [sent, setSent] = useState<SentTurn[]>([]);
  // The guest's own messages not delivered yet, as the guest door lists them: what a reload still shows, and how a
  // held one stands.
  const [queued, setQueued] = useState<GuestQueuedTurn[]>([]);
  const queuedRef = useRef(queued);
  // Only the newest read of the list is applied: an older answer arriving late would bring a settled row back.
  const listReadRef = useRef(0);
  // The turns sent whose echo the follow loop has not read yet, each until when it is asked for every ECHO_POLL_MS.
  const awaitingEchoRef = useRef(new Map<string, number>());
  const afterRef = useRef(0);
  const cursorRef = useRef<{ before: number; hasMore: boolean } | null>(null);
  const inFlightRef = useRef(false);
  const scrollRef = useRef<HTMLElement>(null);
  const anchorRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const followRef = useRef(false);
  const landedRef = useRef(false);
  // Followed over the guest stream; polled when there is no EventSource or the stream cannot be opened.
  const [follow, setFollow] = useState<'stream' | 'poll'>(() => (typeof EventSource === 'undefined' ? 'poll' : 'stream'));
  const [drafts, setDrafts] = useState<Drafts>(NO_DRAFTS);
  // The seq the page was at when the drafts began, so a message read meanwhile lands below them (streamingAfterSeq).
  const [draftsAfter, setDraftsAfter] = useState<number | null>(null);

  // The guest's own words read `You`, as the owner's read in their own app; anyone else's keep `From <name>`.
  const myId = me.data?.id;
  const myName = me.data?.name?.trim() || null;
  const events = useMemo(() => {
    const read = [...older, ...(data?.events ?? []), ...newer];
    const all = myName
      ? read.map((e) =>
          e.type === 'user' && e.payload?.externalSender?.source === 'ORBIT_GUEST' && e.payload.externalSender.name?.trim() === myName
            ? { ...e, payload: { ...e.payload, externalSender: undefined, sentByReader: true } }
            : e,
        )
      : read;
    return all;
  }, [older, data, newer, myName]);
  const markerInserts = useMemo(() => {
    const merged = mergeTimelineMarkers(
      mergeTimelineMarkers(olderMarkers, data?.markers),
      newerMarkers,
    );
    return sanitizedTimelineMarkerInserts(merged);
  }, [olderMarkers, data?.markers, newerMarkers]);
  // ↑/↓ recalls only THIS guest's own earlier messages (from the shared transcript plus what they sent here),
  // never the owner's or another guest's messages, and never the owner's localStorage key.
  const recallHistory = useCallback((): readonly string[] => {
    const out: string[] = [];
    const append = (raw: unknown) => {
      if (typeof raw !== 'string') return;
      const trimmed = raw.trim();
      if (!trimmed) return;
      if (out[out.length - 1] !== trimmed) out.push(trimmed);
    };
    for (const ev of events) {
      if (ev.type === 'user' && ev.payload?.sentByReader === true) {
        append(ev.payload.translation?.original ?? ev.payload.text);
      }
    }
    for (const item of loadGuestHistory(myId, sessionId)) {
      append(item);
    }
    return out;
  }, [events, myId, sessionId]);
  const onReplyMessage = useCallback((quote: TranscriptReplyQuote) => {
    setReplyQuote(quote);
    setTimeout(() => taRef.current?.focus(), 0);
  }, []);
  const promptOptimizer = useMemo<PromptOptimizerTarget>(
    () => ({
      guestSessionId: sessionId,
      onInserted: setOptimizedInsert,
      onGone: () => setGone(true),
    }),
    [sessionId],
  );
  // The guest's messages the runner has not echoed yet — what the door lists and what this page just sent — drawn
  // below everything read, headed `You` as the echo will be: a held one with how its translation stands under it, any
  // other with the queue's line (QueuedTurnMeta): a message behind a running turn is echoed only when its own turn
  // starts, which can be minutes, and until then the guest is told it waits and may take it back.
  const waitingTurns = useMemo(() => {
    const echoed = new Set(events.flatMap((e) => (e.type === 'user' && e.turnId ? [e.turnId] : [])));
    const lastSeq = events.reduce((max, e) => Math.max(max, e.seq), 0);
    const listed = new Map(queued.map((row) => [row.turnId, row]));
    const mine = new Set(sent.map((turn) => turn.turnId));
    // A send not answered yet has no turn id, and the list may already carry it: its words are drawn once.
    const onTheWay = new Set(sent.filter((turn) => !turn.turnId).map((turn) => turn.text));
    const waiting = [
      ...queued
        .filter((row) => !mine.has(row.turnId) && !onTheWay.has(typedWords(row)))
        .map((row) => ({ key: row.turnId, turn: undefined as SentTurn | undefined, row: row as GuestQueuedTurn | undefined })),
      ...sent.map((turn) => ({ key: turn.key, turn, row: turn.turnId ? listed.get(turn.turnId) : undefined })),
    ].filter(({ turn, row }) => {
      const turnId = turn?.turnId ?? row?.turnId;
      return !turnId || !echoed.has(turnId);
    });
    return waiting.map(({ key, turn, row }, i) => {
      const held = isHeld(row);
      const text = turn?.text ?? typedWords(row!);
      return {
        key,
        turnId: turn?.turnId ?? row?.turnId,
        text,
        held,
        placement: turn ? turn.placement : row!.kind === 'steer' ? ('steer' as const) : ('queued' as const),
        event: {
          seq: lastSeq + (i + 1) / (waiting.length + 1),
          type: 'user',
          turnId: turn?.turnId ?? row?.turnId ?? key,
          ts: turn?.ts ?? row!.createdAt,
          payload: {
            text,
            sentByReader: true,
            ...(!turn && row!.attachments.length
              ? { attachments: row!.attachments.map(({ id, mimeType }) => ({ id, mime: mimeType })) }
              : {}),
            ...(held ? { translation: row!.translation } : {}),
          },
        } satisfies SharedEvent,
      };
    });
  }, [events, sent, queued]);
  // A sent turn's previews, by the turn id its bubble is drawn under: the key until the send is accepted, then the id.
  const turnImages = useMemo(
    () => Object.fromEntries(sent.flatMap((turn) => (turn.images.length ? [[turn.turnId ?? turn.key, turn.images]] : []))),
    [sent],
  );
  // The previews are this page's object URLs, freed with it.
  const sentRef = useRef(sent);
  sentRef.current = sent;
  useEffect(
    () => () => sentRef.current.forEach((turn) => turn.images.forEach((im) => URL.revokeObjectURL(im.url))),
    [],
  );
  const head = now ?? data;
  // What everyone else still has waiting to be delivered (the head's `queued`), each until the runner's echo of it is on
  // the page. The guest's own are drawn by `waitingTurns`, with their actions. Without it a session whose opening is
  // still queued opens blank.
  const othersQueued = useMemo(() => {
    const listed = head?.queued ?? [];
    if (listed.length === 0) return [];
    const drawn = new Set(events.flatMap((e) => (e.type === 'user' && e.turnId ? [routeId(e.turnId)] : [])));
    for (const turn of sent) if (turn.turnId) drawn.add(routeId(turn.turnId));
    for (const row of queued) drawn.add(routeId(row.turnId));
    const mine = (q: GuestQueuedMessage) =>
      !!myName && q.externalSender?.source === 'ORBIT_GUEST' && q.externalSender.name?.trim() === myName;
    return listed.filter((q) => !mine(q) && !drawn.has(routeId(q.turnId)));
  }, [head, events, sent, queued, myName]);
  // A background Agent's call answers at its launch: whether it still runs is read off the transcript, as the
  // owner's page reads it.
  const sessionLive = !!head && isSessionLive(head);
  const taskActivity = useMemo(() => transcriptTaskActivity(events, sessionLive), [events, sessionLive]);

  const showQueued = useCallback((next: (current: GuestQueuedTurn[]) => GuestQueuedTurn[]) => {
    const el = scrollRef.current;
    followRef.current ||= !el || sampleTail(el).bottomGap <= NEAR_BOTTOM;
    queuedRef.current = next(queuedRef.current);
    setQueued(queuedRef.current);
  }, []);
  // Read the guest's own list again. A read that fails keeps what is drawn; the next change or poll reads again.
  const readQueued = useCallback(() => {
    const read = ++listReadRef.current;
    return getGuestTurns(sessionId)
      .then((rows) => {
        if (read === listReadRef.current) showQueued(() => rows);
      })
      .catch((e) => {
        if (isGone(e)) setGone(true);
      });
  }, [sessionId, showQueued]);

  useEffect(() => {
    if (data) afterRef.current = Math.max(afterRef.current, data.events.at(-1)?.seq ?? 0);
  }, [data]);

  const loadOlder = useCallback(() => {
    const cursor =
      cursorRef.current ?? (data?.events.length ? { before: data.events[0].seq, hasMore: !!data.hasMore } : null);
    if (inFlightRef.current || !cursor?.hasMore) return;
    inFlightRef.current = true;
    getGuestEventPage(sessionId, { before: cursor.before, limit: OLDER_PAGE })
      .then((page) => {
        cursorRef.current = {
          before: page.events.length ? page.events[0].seq : cursor.before,
          hasMore: page.hasMore && page.events.length > 0,
        };
        const el = scrollRef.current;
        if (el) anchorRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
        setOlder((prev) => [...page.events, ...prev]);
        if (page.markers?.length) {
          setOlderMarkers((prev) => mergeTimelineMarkers(prev, page.markers));
        }
      })
      .catch((e) => {
        if (isGone(e)) setGone(true);
      })
      .finally(() => {
        inFlightRef.current = false;
      });
  }, [sessionId, data]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!data || !el || landedRef.current) return;
    landedRef.current = true;
    el.scrollTop = el.scrollHeight;
  }, [data]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const anchor = anchorRef.current;
    if (anchor) {
      anchorRef.current = null;
      el.scrollTop = el.scrollHeight - anchor.prevHeight + anchor.prevTop;
    } else if (followRef.current) {
      followRef.current = false;
      el.scrollTop = el.scrollHeight;
    }
  }, [events, waitingTurns]);

  // Follow the conversation the way the public page does (SharedSessionPage): ask what it has added since the newest
  // event on the page, every few seconds while it works and every half minute while it waits, and stop once it is
  // over. A send asks at once, and keeps asking while the run it started is under way.
  useEffect(() => {
    if (!data || gone || follow !== 'poll') return;
    let state: SessionStateSource = now ?? data;
    let delay = kick > 0 ? 0 : followDelay(state, false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let parked = false;
    // A send that restarts an ended session is not over until the run it started has been seen.
    let expecting = kick > 0;
    const translating = () => queuedRef.current.some((row) => row.translation?.state === 'TRANSLATING');
    const read = () => {
      if (document.hidden) {
        parked = true;
        return;
      }
      getGuestEventsAfter(sessionId, { after: afterRef.current, limit: NEWER_PAGE })
        .then(async (answer) => {
          if (stopped) return;
          await readQueued();
          if (stopped) return;
          const added = answer.events.filter((e) => e.seq > afterRef.current);
          for (const e of added) if (e.type === 'user' && e.turnId) awaitingEchoRef.current.delete(e.turnId);
          if (added.length) {
            afterRef.current = added[added.length - 1].seq;
            const el = scrollRef.current;
            followRef.current = !el || sampleTail(el).bottomGap <= NEAR_BOTTOM;
            setNewer((prev) => [...prev, ...added]);
          }
          if (answer.markers?.length) {
            setNewerMarkers((prev) => mergeTimelineMarkers(prev, answer.markers));
          }
          state = answer;
          setNow(answer);
          if (isSessionLive(answer)) expecting = false;
          delay = answer.after != null ? 0 : (followDelay(state, added.length > 0) ?? (expecting ? WORKING_POLL_MS : null));
          const t = Date.now();
          for (const [turnId, until] of awaitingEchoRef.current) if (until <= t) awaitingEchoRef.current.delete(turnId);
          if (awaitingEchoRef.current.size > 0) delay = Math.min(delay ?? ECHO_POLL_MS, ECHO_POLL_MS);
          if (translating()) delay ??= WORKING_POLL_MS;
        })
        .catch((e) => {
          if (isGone(e)) {
            setGone(true);
            delay = null;
            return;
          }
          delay = Math.max(delay ?? 0, WORKING_POLL_MS);
        })
        .finally(() => {
          if (stopped || delay === null) return;
          if (delay === 0) read();
          else timer = setTimeout(read, delay);
        });
    };
    const onVisibility = () => {
      if (document.hidden || !parked) return;
      parked = false;
      read();
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (delay !== null) timer = setTimeout(read, delay);
    // The list is read as the loop starts; a message still translating keeps a loop that had nothing else to ask.
    void readQueued().then(() => {
      if (!stopped && delay === null && translating()) timer = setTimeout(read, WORKING_POLL_MS);
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // `now` is read once as where the loop starts; following it would restart the loop on every answer.
  }, [sessionId, data, gone, kick, follow, readQueued]);

  // Follow over the guest stream (docs/session-viewer-stream-design.md §3–§4, §7): events after the newest on the
  // page, the reply as it is typed (deltas), and `head` frames for the status and the waiting-on-owner line. A send's
  // echo arrives here too, so nothing is asked after it. A dropped stream is opened again from the newest seq; a
  // hidden tab holds none and opens it again on return; a stream that cannot be opened hands over to polling.
  useEffect(() => {
    if (!data || gone || follow !== 'stream') return;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let everOpened = false;
    let failed = 0;
    // Whether the guest's own list has been read for the connection open now.
    let listed = false;
    const take = (e: SharedEvent) => {
      if (!Number.isSafeInteger(e.seq) || e.seq <= afterRef.current) return;
      afterRef.current = e.seq;
      const el = scrollRef.current;
      followRef.current = !el || sampleTail(el).bottomGap <= NEAR_BOTTOM;
      setNewer((prev) => [...prev, e]);
      if (supersedesLiveDrafts(e)) {
        setDrafts(NO_DRAFTS);
        setDraftsAfter(null);
      } else if (e.type === 'thinking') {
        setDrafts((d) => ({ text: d.text, think: '' }));
      }
    };
    const close = () => {
      es?.close();
      es = null;
      clearTimeout(retry);
    };
    // A gap longer than the server replays: read it page by page, then open the stream from its end.
    const catchUp = async () => {
      try {
        for (;;) {
          const answer = await getGuestEventsAfter(sessionId, { after: afterRef.current, limit: NEWER_PAGE });
          if (stopped) return;
          answer.events.forEach(take);
          if (answer.markers?.length) {
            setNewerMarkers((prev) => mergeTimelineMarkers(prev, answer.markers));
          }
          setNow(answer);
          if (answer.after == null) break;
        }
        connect();
      } catch (e) {
        if (stopped) return;
        if (isGone(e)) setGone(true);
        else setFollow('poll');
      }
    };
    const onFrame = (frame: SharedEvent & { type: string }) => {
      switch (frame.type) {
        case 'ping':
          return;
        case 'gone':
          close();
          setGone(true);
          return;
        case 'resync':
          close();
          void catchUp();
          return;
        case 'head':
          setNow((prev) => ({ ...(prev ?? data), ...frame.payload, events: [], after: null }));
          // A stream says only what changed while it was open: the list is read once it has.
          if (!listed) {
            listed = true;
            void readQueued();
          }
          return;
        case GUEST_TURNS_CHANGED_FRAME:
          void readQueued();
          return;
        case 'text_delta':
        case 'thinking_delta': {
          const chunk = frame.payload?.text;
          if (typeof chunk !== 'string') return;
          setDraftsAfter((at) => at ?? afterRef.current);
          setDrafts((d) =>
            frame.type === 'text_delta'
              ? { ...d, text: d.text + chunk }
              : { ...d, think: d.think + chunk, thinkStartedAt: d.thinkStartedAt ?? Date.now() },
          );
          return;
        }
        default:
          take(frame);
      }
    };
    const connect = () => {
      if (stopped || document.hidden || es) return;
      const source = new EventSource(guestStreamUrl(sessionId, afterRef.current));
      es = source;
      listed = false;
      let opened = false;
      source.onopen = () => {
        opened = true;
        everOpened = true;
        failed = 0;
      };
      source.onmessage = (m) => {
        let frame: SharedEvent;
        try {
          frame = JSON.parse(m.data);
        } catch {
          return;
        }
        onFrame(frame);
      };
      source.onerror = () => {
        source.close();
        if (es !== source) return;
        es = null;
        if (stopped) return;
        // Never answered: the first open, or the last of a few reopens in a row, hands over to polling.
        if (!opened && (!everOpened || failed >= STREAM_REOPEN_TRIES)) {
          setFollow('poll');
          return;
        }
        if (document.hidden) return;
        const wait = Math.min(STREAM_RETRY_MS * 2 ** failed, STREAM_RETRY_MAX_MS);
        failed += 1;
        retry = setTimeout(connect, wait + Math.random() * 250);
      };
    };
    const onVisibility = () => {
      if (document.hidden) close();
      else connect();
    };
    document.addEventListener('visibilitychange', onVisibility);
    connect();
    return () => {
      stopped = true;
      close();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [sessionId, data, gone, follow, readQueued]);

  useEffect(() => {
    if (!head?.title) return;
    const prev = document.title;
    document.title = `${titleFirstLine(head.title)} — Orbit`;
    return () => {
      document.title = prev;
    };
  }, [head?.title]);

  // An upload still in flight doesn't grey Send out: the composer holds the press until it lands.
  const canSend = (!!draft.trim() || images.length > 0) && !sending;
  const send = (intentOverride?: SessionTurnIntent) => {
    const typed = draft.trim();
    if (!canSend || uploading) return;
    const activeQuote = replyQuote;
    const activeOptimized = optimizedInsert;
    const content = activeQuote ? formatQuotedMessage(activeQuote.text, typed) : typed;
    const uneditedOptimized = activeOptimized !== null && typed === activeOptimized.text.trim();
    const optimized = uneditedOptimized
      ? activeQuote && activeOptimized.translation !== undefined
        ? { optimizedTranslation: formatQuotedMessage(activeQuote.text, activeOptimized.translation) }
        : optimizedSendOf(activeOptimized)
      : undefined;
    const sentImages = images;
    setSending(true);
    setSendError(null);
    // Drawn the moment it is sent, not when the runner's echo is next read: the composer empties and the words and
    // pictures sit in the conversation while the send is on its way. The chips leave with them, so removing one cannot
    // free a preview the bubble is drawing.
    const key = newRunRequestToken();
    const previews = sentImages.flatMap((im) => (im.previewUrl ? [{ url: im.previewUrl, mime: im.mime }] : []));
    if (content || previews.length) {
      setSent((prev) => [...prev, { key, text: content, ts: new Date().toISOString(), images: previews }]);
    }
    if (typed) pushGuestHistory(myId, sessionId, typed);
    setHistIdx(-1);
    setHistDraft('');
    setDraft('');
    setReplyQuote(null);
    setOptimizedInsert(null);
    setImages((prev) => prev.filter((im) => !sentImages.includes(im)));
    followRef.current = true;
    sendGuestTurn(sessionId, {
      clientTurnId: key,
      content,
      ...(intentOverride === 'NEXT_TURN' ? { intent: 'NEXT_TURN' as const } : {}),
      ...(readyIds.length ? { attachmentIds: readyIds } : {}),
      ...optimized,
    })
      .then(({ turnId, placement }) => {
        awaitingEchoRef.current.set(turnId, Date.now() + ECHO_POLL_FOR_MS);
        setSent((prev) => prev.map((turn) => (turn.key === key ? { ...turn, turnId, placement } : turn)));
        setKick((k) => k + 1);
      })
      .catch((e) => {
        setSent((prev) => prev.filter((turn) => turn.key !== key));
        // Not sent: the words go back to the composer, unless something new was typed meanwhile.
        setDraft((current) => (current.trim() ? current : typed));
        if (activeQuote) setReplyQuote((current) => current ?? activeQuote);
        if (uneditedOptimized) setOptimizedInsert((current) => current ?? activeOptimized);
        setImages((prev) => [...sentImages, ...prev]);
        if (isGone(e)) setGone(true);
        else setSendError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => setSending(false));
  };
  // Send one of the guest's own queued messages into the turn running now (POST /guest-sessions/:id/turns/:turnId/steer).
  const steerQueued = (turnId: string) => {
    if (steeringTurns.has(turnId)) return Promise.resolve();
    setSendError(null);
    setSteeringTurns((s) => new Set(s).add(turnId));
    return steerGuestTurn(sessionId, turnId)
      .then((res) => {
        setSent((prev) =>
          prev.map((turn) => (turn.turnId === turnId ? { ...turn, placement: res.placement ?? 'steer' } : turn)),
        );
        listReadRef.current += 1;
        showQueued((current) =>
          current.map((row) => (row.turnId === turnId ? { ...row, kind: 'steer' } : row)),
        );
        awaitingEchoRef.current.set(turnId, Date.now() + ECHO_POLL_FOR_MS);
        setKick((k) => k + 1);
      })
      .catch((e) => {
        if (isGone(e)) {
          setGone(true);
        } else if (isCurrentWorkUnavailable(e)) {
          const reason = e instanceof ApiError ? e.body?.reason : undefined;
          setSendError(
            reason === 'STEER_UNSUPPORTED'
              ? "This agent can't take a message mid-turn. It stays queued for the next turn."
              : 'The turn is over or being stopped. It stays queued for the next turn.',
          );
        } else {
          setSendError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        setSteeringTurns((s) => {
          const next = new Set(s);
          next.delete(turnId);
          return next;
        });
      });
  };
  // Take back a message still on the queue: it leaves the conversation and its words go back to the composer, unless
  // something new was typed meanwhile. One the runner took first stays, with the server's word why.
  const cancelQueued = (turnId: string, words: string) => {
    setSendError(null);
    return cancelGuestTurn(sessionId, turnId)
      .then(() => {
        // Its bubble is gone, so the previews it drew are freed with it.
        sentRef.current.find((t) => t.turnId === turnId)?.images.forEach((im) => URL.revokeObjectURL(im.url));
        setSent((prev) => prev.filter((t) => t.turnId !== turnId));
        listReadRef.current += 1;
        showQueued((current) => current.filter((row) => row.turnId !== turnId));
        setDraft((current) => (current.trim() ? current : words));
      })
      .catch((e) => {
        if (isGone(e)) setGone(true);
        else setSendError(e instanceof Error ? e.message : String(e));
      });
  };
  // Retry and Send as written on a held message: the answer is written into its row so it moves at once. A refusal
  // (it was settled elsewhere, or is gone) is said above the composer, and the list is read again either way.
  const settleHeld = (turnId: string, act: Promise<TranslationActionResponse>, failed: string) => {
    setSendError(null);
    return act
      .then(({ translation }) => {
        listReadRef.current += 1;
        showQueued((current) => current.map((row) => (row.turnId === turnId ? { ...row, translation } : row)));
        awaitingEchoRef.current.set(turnId, Date.now() + ECHO_POLL_FOR_MS);
        setKick((k) => k + 1);
      })
      .catch((e) => setSendError(`${failed}: ${e instanceof Error ? e.message : String(e)}`))
      .then(readQueued);
  };
  // What the foot under a held message can do (UserTranslationFoot). A guest's transcript has no reply to retry.
  const heldActions: TranslationActions = {
    on: false,
    retryTurn: (turnId) =>
      settleHeld(turnId, retryGuestTurnTranslation(sessionId, turnId), 'Couldn’t retry the translation'),
    sendAsWritten: (turnId) =>
      settleHeld(turnId, sendGuestTurnAsWritten(sessionId, turnId), 'Couldn’t send the message'),
    cancelTurn: (turnId) => cancelQueued(turnId, waitingTurns.find((t) => t.turnId === turnId)?.text ?? ''),
    canCancelTurn: () => true,
    retryReply: () => Promise.resolve(),
  };

  if (isLoading) {
    return (
      <div className="share-page guest-view">
        <div className="share-state">Loading…</div>
      </div>
    );
  }
  if (gone || error || !head || !data) {
    return (
      <div className="share-page guest-view">
        <div className="share-state">
          <div className="share-state-title">{GUEST_NOT_SHARED}</div>
          <div className="share-state-desc">Ask the person who shared it if you need it again.</div>
        </div>
      </div>
    );
  }

  const owner = data.ownerName;
  const completed = sessionLifecycleStateOf(head) === 'COMPLETED';
  const live = isSessionLive(head) && !completed;
  const running = live && isSessionWorking(head) && !isSessionQueued(head);
  const waiting = live && head.waitingOnOwner === true;
  const limitsLine = guestLimitsLine(owner, head.permissionMode);

  const composer = (
    <div className="guest-dock">
      <div className="guest-dock-inner">
        {waiting && (
          <div className="guest-waiting" role="status">
            <i aria-hidden />
            {guestCopy.waiting(owner)}
          </div>
        )}
        {sendError && (
          <div className="guest-composer-error" role="alert">
            {sendError}
          </div>
        )}
        {replyQuote && (
          <div className="composer-replyto">
            <span className="composer-replyto-icon">↩</span>
            <span className="composer-replyto-text">{replyQuoteBanner(replyQuote.text)}</span>
            <button
              type="button"
              className="composer-replyto-cancel"
              onClick={() => setReplyQuote(null)}
              aria-label="Cancel reply"
            >
              <CloseOutlined />
            </button>
          </div>
        )}
        <div
          className={`guest-composer-wrap${dragging ? ' is-dragging' : ''}`}
          onDragOver={(e) => {
            if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
            // preventDefault marks the composer a drop target; without it the browser opens the file.
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(e) => {
            setDragging(false);
            const files = Array.from(e.dataTransfer?.files ?? []);
            if (!files.length) return;
            e.preventDefault();
            addFiles(files);
          }}
        >
          <SessionComposer
            role="guest"
            text={draft}
            setText={setDraft}
            histIdx={histIdx}
            setHistIdx={setHistIdx}
            histDraft={histDraft}
            setHistDraft={setHistDraft}
            selectedId={sessionId}
            recallHistory={recallHistory}
            images={images}
            readyImages={readyImages}
            addImage={addImage}
            removeImage={removeImage}
            taRef={taRef}
            composerPlaceholder={guestCopy.placeholder(owner)}
            composerDisabled={false}
            replyTo={replyQuote}
            onCancelReply={() => setReplyQuote(null)}
            guestLimitsLine={limitsLine}
            canSend={canSend}
            sending={sending}
            onSend={send}
            queueOffered={running}
            defaultSendIntent={running ? 'CURRENT_WORK' : 'NEXT_TURN'}
            promptOptimizer={promptOptimizer}
          />
        </div>
        {!live && <div className="guest-composer-note">{guestCopy.restarts(owner)}</div>}
      </div>
    </div>
  );

  return (
    <div className="share-page guest-view">
      <header className="share-header">
        <div className="share-crumbs">
          <Tooltip content={titleFirstLine(head.title)} truncatedOnly side="bottom" align="start">
            <span className="share-crumb is-here">
              {titleFirstLine(head.title)}
            </span>
          </Tooltip>
          <span className="share-subtitle">Shared by {owner}</span>
        </div>
        <div className="share-right">
          <SharedSessionStatus head={head} canReply />
          <span className="share-badge">Guest</span>
        </div>
      </header>
      <main
        className="share-scroll"
        ref={scrollRef}
        onScroll={(e) => {
          if (e.currentTarget.scrollTop < LOAD_OLDER_AT) loadOlder();
        }}
      >
        <div className="share-inner">
          <PublicLinkResolverCtx.Provider value={NOTHING_ELSE_SHARED}>
            <AttachmentResolverContext.Provider value={resolveAttachment}>
              <AttachmentFolderContext.Provider value={null}>
                <EventFullCtx.Provider value={fetchFull}>
                  <StreamingDraftsCtx.Provider value={drafts}>
                    <TaskActivityCtx.Provider value={taskActivity}>
                      <TranscriptReplyCtx.Provider value={onReplyMessage}>
                        <Transcript events={events} inserts={markerInserts} turnImages={turnImages} streamingAfterSeq={draftsAfter} />
                      </TranscriptReplyCtx.Provider>
                      {othersQueued.map((q) => (
                        <QueuedUserTurn key={q.turnId} event={queuedMessageEvent(q)} queued={QUEUED_LINE} />
                      ))}
                      <TranslationCtx.Provider value={heldActions}>
                        {waitingTurns.map(({ key, turnId, text, held, placement, event }) => (
                          <QueuedUserTurn
                            key={key}
                            event={event}
                            turnImages={turnImages}
                            // A held message has no queue line: the foot under it says how it stands.
                            queued={
                              !held && turnId && (placement === 'queued' || placement === 'steer') ? (
                                <QueuedTurnMeta
                                  placement={placement}
                                  onSteer={placement === 'queued' && running ? () => void steerQueued(turnId) : undefined}
                                  steering={steeringTurns.has(turnId)}
                                  onCancel={() => void cancelQueued(turnId, text)}
                                />
                              ) : null
                            }
                          />
                        ))}
                      </TranslationCtx.Provider>
                    </TaskActivityCtx.Provider>
                  </StreamingDraftsCtx.Provider>
                </EventFullCtx.Provider>
              </AttachmentFolderContext.Provider>
            </AttachmentResolverContext.Provider>
          </PublicLinkResolverCtx.Provider>
        </div>
      </main>
      {composer}
    </div>
  );
}
