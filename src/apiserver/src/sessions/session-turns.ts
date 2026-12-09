import { NotFoundException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { pageAround } from './transcript-around';

/**
 * `session_turns`: a bounded slice of another session's conversation, for an agent looking into it
 * ("why did this fail at 09:02"). `session_get` answers where a session stands now; this answers what
 * was said in it, turn by turn — who sent each turn, what it said, the reply it got, how it ended.
 *
 * Both bounds are the server's: however many turns a caller asks for, at most SESSION_TURNS_MAX_LIMIT
 * come back, and every text is cut at SESSION_TURN_TEXT_MAX characters in the query itself, so a turn
 * that carried a pasted log costs the reader no more than any other.
 *
 * Only turns of work are read (SESSION_TURN_KINDS): a config change, a reload or a withdrawal is the
 * session's plumbing, not its conversation.
 */

/** How many turns a read answers when the caller names no number. */
export const SESSION_TURNS_DEFAULT_LIMIT = 10;
/** The most turns one read answers, whatever the caller asked for. */
export const SESSION_TURNS_MAX_LIMIT = 30;
/** Each text — the turn's own, its reply, its error — is cut at this many characters. */
export const SESSION_TURN_TEXT_MAX = 2000;

/** The turns a person or an agent would call the conversation. */
export const SESSION_TURN_KINDS = ['message', 'steer', 'shell', 'interrupt'] as const;

/** Who sent a turn: a person, another session, someone outside Orbit (a Feishu group), or Orbit itself. */
export type SessionTurnSender =
  | { kind: 'PERSON'; client: string | null }
  | { kind: 'SESSION'; sessionId: string }
  | { kind: 'EXTERNAL'; source: string; name: string | null }
  | { kind: 'ORBIT' };

export interface SessionTurnView {
  id: string;
  seq: number;
  kind: string;
  sender: SessionTurnSender;
  text: string;
  /** Set when `text` was cut; the length is the whole text's, in characters. */
  textTruncated?: { length: number };
  /** The last thing the agent said in this turn; null when it said nothing (yet). */
  reply: string | null;
  replyTruncated?: { length: number };
  status: string;
  outcome: string | null;
  error: string | null;
  errorTruncated?: { length: number };
  createdAt: Date;
  deliveredAt: Date | null;
  answeredAt: Date | null;
}

export interface SessionTurnsPage {
  sessionId: string;
  title: string;
  /** The turn the page is centred on, when `around` named one. */
  anchorTurnId: string | null;
  /** Always newest first. */
  turns: SessionTurnView[];
  /** Older turns remain: pass the last turn's id as `around` to read back from there. */
  olderRemain: boolean;
  /** Newer turns remain (a read around a turn only): pass the first turn's id as `around`. */
  newerRemain: boolean;
  /** The bounds this read was held to. */
  limits: { turns: number; textChars: number };
}

interface TurnRow {
  id: string;
  seq: number;
  kind: string;
  status: string;
  outcome: string | null;
  text: string | null;
  textLength: number | null;
  reply: string | null;
  replyLength: number | null;
  error: string | null;
  errorLength: number | null;
  senderSessionId: string | null;
  byPerson: boolean;
  senderClient: string | null;
  externalSenderSource: string | null;
  externalSenderName: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
  answeredAt: Date | null;
}

/** The limit a read is held to: the caller's, inside [1, SESSION_TURNS_MAX_LIMIT]; the default when it named none. */
export function boundSessionTurnsLimit(limit: number | undefined): number {
  const n = Math.trunc(Number(limit));
  if (!Number.isFinite(n) || n < 1) return SESSION_TURNS_DEFAULT_LIMIT;
  return Math.min(n, SESSION_TURNS_MAX_LIMIT);
}

function senderOf(row: TurnRow): SessionTurnSender {
  if (row.senderSessionId) return { kind: 'SESSION', sessionId: row.senderSessionId };
  if (row.externalSenderSource) return { kind: 'EXTERNAL', source: row.externalSenderSource, name: row.externalSenderName };
  if (row.byPerson || row.senderClient) return { kind: 'PERSON', client: row.senderClient };
  return { kind: 'ORBIT' };
}

/** A text as the page carries it: cut at SESSION_TURN_TEXT_MAX characters (code points, as SQL's left() counts). */
function cut(text: string | null, length: number | null): { text: string | null; truncated?: { length: number } } {
  if (text == null) return { text: null };
  const chars = [...text];
  if (chars.length <= SESSION_TURN_TEXT_MAX) return { text };
  return { text: chars.slice(0, SESSION_TURN_TEXT_MAX).join(''), truncated: { length: length ?? chars.length } };
}

function toView(row: TurnRow): SessionTurnView {
  const text = cut(row.text ?? '', row.textLength);
  const reply = cut(row.reply, row.replyLength);
  const error = cut(row.error, row.errorLength);
  return {
    id: row.id,
    seq: row.seq,
    kind: row.kind,
    sender: senderOf(row),
    text: text.text ?? '',
    ...(text.truncated ? { textTruncated: text.truncated } : {}),
    reply: reply.text,
    ...(reply.truncated ? { replyTruncated: reply.truncated } : {}),
    status: row.status,
    outcome: row.outcome,
    error: error.text,
    ...(error.truncated ? { errorTruncated: error.truncated } : {}),
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
    answeredAt: row.answeredAt,
  };
}

/**
 * One side of the page: the turns of work at or after `from` (oldest first), before it (newest first), or
 * the newest ones. Every text is cut in SQL one character past the bound, so `cut` can tell a text that
 * fits from one that does not without the whole of it ever leaving the database. The reply is the turn's
 * last non-empty `assistant` text, read through run_event's turn_id index.
 */
function readTurns(
  prisma: PrismaClient,
  sessionId: string,
  side: { newest: true } | { before: number } | { from: number },
  take: number,
): Promise<TurnRow[]> {
  const keep = SESSION_TURN_TEXT_MAX + 1;
  const where =
    'before' in side ? Prisma.sql`AND t.seq < ${side.before}` : 'from' in side ? Prisma.sql`AND t.seq >= ${side.from}` : Prisma.empty;
  const order = 'from' in side ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  return prisma.$queryRaw<TurnRow[]>`
    SELECT t.id, t.seq, t.kind, t.status, t.outcome,
           left(COALESCE(t.display_prompt, t.content), ${keep}::int) AS text,
           char_length(COALESCE(t.display_prompt, t.content))::int AS "textLength",
           r.text AS reply, r.length AS "replyLength",
           left(t.error, ${keep}::int) AS error,
           char_length(t.error)::int AS "errorLength",
           t.sender_session_id AS "senderSessionId", t.by_person AS "byPerson", t.sender_client AS "senderClient",
           t.external_sender_source AS "externalSenderSource", t.external_sender_name AS "externalSenderName",
           t.created_at AS "createdAt", t.delivered_at AS "deliveredAt", t.answered_at AS "answeredAt"
      FROM conversation_turn t
      LEFT JOIN LATERAL (
        SELECT left(e.payload->>'text', ${keep}::int) AS text, char_length(e.payload->>'text')::int AS length
          FROM run_event e
         WHERE e.turn_id = t.id AND e.session_id = t.session_id
           AND e.type = 'assistant' AND COALESCE(e.payload->>'text', '') <> ''
         ORDER BY e.seq DESC
         LIMIT 1
      ) r ON true
     WHERE t.session_id = ${sessionId}::uuid
       AND t.kind IN (${Prisma.join([...SESSION_TURN_KINDS])})
       ${where}
     ORDER BY t.seq ${order}
     LIMIT ${take}`;
}

/**
 * The seq of the turn `recordId` names in this session: a turn's own id, or a transcript event's (the turn
 * that produced it). Keyed by the session as well as the id, so a record of another session — and so of
 * another owner — names nothing.
 */
async function anchorSeq(prisma: PrismaClient, sessionId: string, recordId: string): Promise<{ id: string; seq: number } | null> {
  const turn = await prisma.conversationTurn.findFirst({ where: { id: recordId, sessionId }, select: { id: true, seq: true } });
  if (turn) return turn;
  const event = await prisma.runEvent.findFirst({ where: { id: recordId, sessionId }, select: { turnId: true } });
  if (!event?.turnId) return null;
  return prisma.conversationTurn.findFirst({ where: { id: event.turnId, sessionId }, select: { id: true, seq: true } });
}

/**
 * A page of `sessionId`'s turns, newest first: the newest `limit`, or the `limit` around the turn `around`
 * names (half older, half from it on; a side that runs out hands its room to the other). A session that is
 * not `ownerId`'s is answered exactly as one that does not exist.
 */
export async function readSessionTurns(
  prisma: PrismaClient,
  ownerId: string,
  sessionId: string,
  opts: { around?: string; limit?: number },
): Promise<SessionTurnsPage> {
  const session = await prisma.session.findFirst({ where: { id: sessionId, ownerId }, select: { id: true, title: true } });
  if (!session) throw new NotFoundException('session not found');
  const take = boundSessionTurnsLimit(opts.limit);
  const limits = { turns: take, textChars: SESSION_TURN_TEXT_MAX };

  if (!opts.around) {
    const rows = await readTurns(prisma, sessionId, { newest: true }, take + 1);
    return {
      sessionId,
      title: session.title,
      anchorTurnId: null,
      turns: rows.slice(0, take).map(toView),
      olderRemain: rows.length > take,
      newerRemain: false,
      limits,
    };
  }

  const anchor = await anchorSeq(prisma, sessionId, opts.around);
  if (!anchor) {
    throw new NotFoundException({
      code: 'SESSION_TURN_NOT_FOUND',
      message: 'around names no turn of this session: pass a turn id, or the id of a transcript event a turn produced',
    });
  }
  const [older, newer] = await Promise.all([
    readTurns(prisma, sessionId, { before: anchor.seq }, take + 1),
    readTurns(prisma, sessionId, { from: anchor.seq }, take + 1),
  ]);
  const page = pageAround(older, newer, take);
  return {
    sessionId,
    title: session.title,
    anchorTurnId: anchor.id,
    turns: page.events.reverse().map(toView),
    olderRemain: page.before !== null,
    newerRemain: page.after !== null,
    limits,
  };
}
