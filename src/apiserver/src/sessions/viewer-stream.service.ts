import { Injectable, Logger, MessageEvent } from '@nestjs/common';
import { repliesForReader } from './reply-translation';
import { Prisma } from '@prisma/client';
import { GUEST_TURNS_CHANGED_FRAME, RunEventType } from '@orbit/shared';
import {
  auditTime,
  catchError,
  concat,
  concatMap,
  defer,
  distinctUntilChanged,
  EMPTY,
  filter,
  from,
  map,
  merge,
  mergeMap,
  Observable,
  of,
  share,
  skip,
  startWith,
  Subject,
  takeUntil,
  tap,
} from 'rxjs';
import { replayableEventSql } from '../common/system-noise';
import { untilStopping } from '../common/graceful-stop';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService, type ViewerRevocation } from '../realtime/realtime.service';
import { coalesceDeltas, isStreamingDelta } from './coalesce-deltas';
import {
  KEEPALIVE_MS,
  replayThenLive,
  resyncEvent,
  SSE_GAP_CAP,
  SSE_REPLAY_CAP,
  type StreamedEvent,
} from './session-stream';
import { SessionsService } from './sessions.service';
import { truncatePayload } from './truncate-payload';
import { HEAD_FRAME, HEAD_TRIGGERS, type ViewerAudience, viewerFrame } from './viewer-stream';

/** How long a session's head triggers are gathered before its head is read again (§4: one read per 250 ms). */
export const HEAD_COALESCE_MS = 250;

type Head = Record<string, unknown>;

/** The live events after which a guest's own messages are read again (ownTurnChanges): the queue changed, or a queued
 *  message was taken (its `user` echo). Noticed on the raw feed; the projection shows neither as a queue change. */
const OWN_TURN_TRIGGERS: ReadonlySet<string> = new Set<string>([RunEventType.QUEUED_TURNS_CHANGED, RunEventType.USER]);

/**
 * Whether the viewer may still watch, as the stream rechecks it (docs/session-viewer-stream-design.md §5): `named` says
 * whether a revocation signal is about this stream, and `check` reads the access once more — null when it is gone,
 * otherwise when it lapses on its own (a link's expiry), if ever, and `narrowed` when the viewer may still watch but
 * no longer see everything this stream's projection sends (a link's Tool output turned off). `check` throws only for
 * a failed read, never for a refusal.
 */
export interface ViewerAccess {
  named: (revocation: ViewerRevocation) => boolean;
  check: () => Promise<{ until: Date | null; narrowed?: boolean } | null>;
}

/** The frame a stream ends with when the viewer's access has ended; clients show their not-shared / link-gone state. */
export const GONE_FRAME = 'gone';

/**
 * The two viewer streams' body (docs/session-viewer-stream-design.md §3–§4): the owner's stream's shape —
 * sinceSeq replay, SSE_GAP_CAP resync, SSE_REPLAY_CAP tail, replayThenLive over RealtimeService.streamForRun, a
 * ping every ~20 s, an end as the apiserver stops — with every frame through the viewer projection
 * (viewer-stream.ts) and `status` replaced by `head` frames.
 *
 * Access is the route's to check BEFORE this is called (a guard: a stream's 200 is on the wire before anything
 * here runs); after that this rechecks it (§5) — once as the stream opens, on every revocation signal that names the
 * stream, at every ping, and when a link's expiry comes due — and when it is gone sends `{type:'gone'}` and ends.
 * When the access narrows instead, the stream ends with no gone frame: the client reconnects from its sinceSeq and
 * gets the narrower projection.
 */
@Injectable()
export class ViewerStreamService {
  private readonly log = new Logger(ViewerStreamService.name);
  /** `<kind>:<sessionId>` → the head triggers gathered for every stream of that session and audience kind. */
  private readonly heads = new Map<string, { ticks: Subject<Head>; streams: number; timer: NodeJS.Timeout | null; read: () => Promise<Head> }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly sessions: SessionsService,
  ) {}

  stream(
    sessionId: string,
    audience: ViewerAudience,
    access: ViewerAccess,
    opts: { guestId?: string; sinceSeq?: string; maxPayload?: number; ownTurns?: () => Promise<unknown>; head?: () => Promise<Head> },
  ): Observable<MessageEvent> {
    const key = `${audience.kind}:${sessionId}`;
    // The door's own `events?after=` header when it says more than the shared one (the guest's permission mode).
    const readHead = opts.head ?? ((): Promise<Head> => this.sessions.sharedHead(sessionId));
    const poke = () => this.poke(key);

    const since = Number(opts.sinceSeq);
    const cursor = Number.isFinite(since) && since > 0 ? Math.trunc(since) : undefined;
    // As the owner's stream replays: the gap after the cursor (asc, one row past SSE_GAP_CAP), or the newest
    // SSE_REPLAY_CAP (desc, reversed below), filtered by the predicate the paged reads use.
    const history$ = defer(() =>
      this.prisma.$queryRaw<{ seq: number; type: string; payload: unknown; turnId: string | null; createdAt: Date }[]>`
        SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
        FROM run_event
        WHERE session_id = ${sessionId}::uuid
          ${cursor !== undefined ? Prisma.sql`AND seq > ${cursor}` : Prisma.empty}
          AND ${replayableEventSql}
        ORDER BY seq ${cursor !== undefined ? Prisma.sql`ASC` : Prisma.sql`DESC`}
        ${cursor !== undefined ? Prisma.sql`LIMIT ${SSE_GAP_CAP + 1}` : Prisma.sql`LIMIT ${SSE_REPLAY_CAP}`}
      `,
    ).pipe(
      concatMap((rows): Observable<StreamedEvent> => {
        if (cursor === undefined) rows.reverse();
        else if (rows.length > SSE_GAP_CAP) return of(resyncEvent());
        return from(repliesForReader(this.prisma, sessionId, opts.guestId, undefined, { events: rows })).pipe(
          concatMap((page) => page.events),
        );
      }),
    );
    // A head trigger is noticed on the raw live feed, before the projection drops it; so is a queue change.
    const queueChanges = new Subject<void>();
    const live$ = this.realtime.streamForRun(sessionId).pipe(
      tap((e) => {
        if (HEAD_TRIGGERS.has(e.type)) poke();
        // A message queued or withdrawn changes a guest's head too (its `queued`, SessionsService.guestHead).
        if (audience.kind === 'GUEST' && e.type === RunEventType.QUEUED_TURNS_CHANGED) poke();
        if (OWN_TURN_TRIGGERS.has(e.type)) queueChanges.next();
      }),
      coalesceDeltas(),
    );
    const events$ = replayThenLive(history$, live$, () => this.realtime.turnPrefix(sessionId)).pipe(
      mergeMap((e) => {
        const frame = viewerFrame(audience, cut(e, opts.maxPayload));
        return frame ? of(toMessage(frame)) : EMPTY;
      }),
    );
    const renamed$ = this.realtime.sessionUpdatesForRun(sessionId).pipe(
      tap(poke),
      mergeMap(() => EMPTY),
    );
    // One head when the stream opens, then one per gathered trigger — sent only when it differs from the last.
    const heads$ = defer(() => merge(from(readHead()), this.headTicks(key, readHead))).pipe(
      map((head) => ({ json: JSON.stringify(head), head })),
      distinctUntilChanged((a, b) => a.json === b.json),
      map(({ head }) => ({ data: { seq: 0, type: HEAD_FRAME, payload: head } }) as MessageEvent),
    );
    const ownTurns$ = opts.ownTurns ? this.ownTurnChanges(sessionId, opts.ownTurns, queueChanges) : EMPTY;
    const access$ = this.accessChecks(sessionId, access).pipe(share());
    const pings$ = access$.pipe(
      filter((said) => said === 'ping'),
      map(() => ({ data: { type: 'ping' } }) as MessageEvent),
    );
    let ending: 'gone' | 'narrowed' | undefined;
    const end$ = access$.pipe(
      filter((said) => said !== 'ping'),
      tap((said) => (ending = said)),
    );
    return merge(heads$, events$, renamed$, ownTurns$, pings$).pipe(
      takeUntil(end$),
      (body$) => concat(body$, defer(() => (ending === 'narrowed' ? EMPTY : of({ data: { type: GONE_FRAME } } as MessageEvent)))),
      untilStopping(),
    );
  }

  /**
   * The guest's own messages (@orbit/shared GUEST_TURNS_CHANGED_FRAME): read as the stream opens, then again after
   * each queue change gathered over HEAD_COALESCE_MS (OWN_TURN_TRIGGERS), and a content-free frame each time the answer
   * differs from the one before. The queue changes are the session's, anyone's; the comparison is this viewer's own
   * read, so a stream whose own messages did not change is told nothing. A read that fails says nothing; the next
   * change reads again.
   */
  private ownTurnChanges(sessionId: string, read: () => Promise<unknown>, changes: Observable<void>): Observable<MessageEvent> {
    return changes.pipe(
      auditTime(HEAD_COALESCE_MS),
      startWith(undefined),
      concatMap(() => defer(read).pipe(
        map((turns) => JSON.stringify(turns)),
        catchError((err: unknown) => {
          this.log.debug(`viewer own turns ${sessionId}: ${(err as Error).message}`);
          return EMPTY;
        }),
      )),
      distinctUntilChanged(),
      skip(1),
      map(() => ({ data: { seq: 0, type: GUEST_TURNS_CHANGED_FRAME, payload: {} } }) as MessageEvent),
    );
  }

  /**
   * The keepalive and the access recheck (§5), one read at a time: as the stream opens (what was revoked between the
   * route's guard and here), on each revocation signal naming the stream, at every ping (a signal that was lost), and
   * when the access lapses on its own within the next ping's time (a link's expiry). Says `ping` at each keepalive the
   * access still holds at, and once, `gone` when it no longer does or `narrowed` when it holds for less than this
   * stream sends. A read that fails keeps the stream: the next check reads again.
   */
  private accessChecks(sessionId: string, access: ViewerAccess): Observable<'ping' | 'gone' | 'narrowed'> {
    return new Observable<'ping' | 'gone' | 'narrowed'>((subscriber) => {
      let ended = false;
      let lapse: NodeJS.Timeout | undefined;
      let checks = Promise.resolve();
      const recheck = (why: 'open' | 'signal' | 'ping' | 'lapse') => {
        checks = checks.then(async () => {
          if (ended) return;
          let verdict: { until: Date | null; narrowed?: boolean } | null;
          try {
            verdict = await access.check();
          } catch (err) {
            this.log.warn(`viewer access ${sessionId} (${why}): ${(err as Error).message}`);
            if (why === 'ping' && !ended) subscriber.next('ping');
            return;
          }
          if (ended) return;
          if (!verdict || verdict.narrowed) {
            ended = true;
            subscriber.next(verdict ? 'narrowed' : 'gone');
            subscriber.complete();
            return;
          }
          clearTimeout(lapse);
          lapse = undefined;
          // Armed only when it comes due before the next ping, whose own check re-arms it: no timer outlives that.
          const left = verdict.until ? verdict.until.getTime() - Date.now() : Infinity;
          if (left <= KEEPALIVE_MS) lapse = setTimeout(() => recheck('lapse'), Math.max(0, left));
          if (why === 'ping') subscriber.next('ping');
        });
      };
      const signals = this.realtime.viewerRevocations().pipe(filter(access.named)).subscribe(() => recheck('signal'));
      const pings = setInterval(() => recheck('ping'), KEEPALIVE_MS);
      recheck('open');
      return () => {
        ended = true;
        signals.unsubscribe();
        clearInterval(pings);
        clearTimeout(lapse);
      };
    });
  }

  /** The heads read for `key`'s gathered triggers, while this stream is open: one read per session and audience
   *  kind, however many of its streams saw the trigger, shared by all of them. */
  private headTicks(key: string, read: () => Promise<Head>): Observable<Head> {
    return new Observable<Head>((subscriber) => {
      let entry = this.heads.get(key);
      if (!entry) {
        entry = { ticks: new Subject<Head>(), streams: 0, timer: null, read };
        this.heads.set(key, entry);
      }
      entry.streams += 1;
      const sub = entry.ticks.subscribe(subscriber);
      const held = entry;
      return () => {
        sub.unsubscribe();
        held.streams -= 1;
        if (held.streams === 0) {
          if (held.timer) clearTimeout(held.timer);
          if (this.heads.get(key) === held) this.heads.delete(key);
        }
      };
    });
  }

  /** A head trigger for `key`: the first one starts a HEAD_COALESCE_MS window, the ones inside it ride along. */
  private poke(key: string): void {
    const entry = this.heads.get(key);
    if (!entry || entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      // A head that cannot be read (the session went to the Trash) sends nothing; the access recheck ends the stream.
      entry.read().then(
        (head) => entry.ticks.next(head),
        (err) => this.log.debug(`viewer head ${key}: ${(err as Error).message}`),
      );
    }, HEAD_COALESCE_MS);
  }
}

/** `maxPayload` trims bulky tool bodies on both halves alike, as on the owner's stream and the paged reads. */
function cut(e: StreamedEvent, cap: number | undefined): StreamedEvent & { truncated?: true } {
  if (!cap) return e;
  const trimmed = truncatePayload(e.type, e.payload, cap);
  return trimmed.truncated ? { ...e, payload: trimmed.payload, truncated: true } : { ...e, payload: trimmed.payload };
}

/** The wire envelope: a delta's reduced one (seq/type/payload, as on the owner's stream); every other frame the
 *  fields a paged read's event has — seq, type, payload, turnId, ts and `truncated` when trimmed — and no other. */
function toMessage(e: StreamedEvent & { truncated?: true }): MessageEvent {
  if (isStreamingDelta(e.type)) return { data: { seq: e.seq, type: e.type, payload: e.payload } } as MessageEvent;
  return {
    data: {
      seq: e.seq,
      type: e.type,
      payload: e.payload,
      turnId: e.turnId ?? null,
      ts: e.ts ?? e.createdAt,
      ...(e.truncated ? { truncated: true } : {}),
    },
  } as MessageEvent;
}
