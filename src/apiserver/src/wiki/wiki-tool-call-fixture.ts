/**
 * A tool call as the runner's ingest records it, for the wiki's pg specs: its `tool_use` event and its `tool_result`
 * event. The wiki reads calls from the events (common/run-event-tool-calls.ts).
 *
 * Payloads are the shapes ingest stores: a tool_use `{ id, name, input }`, a tool_result `{ toolUseId, content, isError }`.
 */
import { randomBytes, randomUUID } from 'node:crypto';

/** Anything that runs a parameterized statement: a pg Client or Pool. */
export interface SqlRunner {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

export interface RecordedToolCall {
  toolUseId: string | null;
  useEventId: string;
  resultEventId: string | null;
}

/**
 * A uuid(7) of this moment, as Prisma mints the ids of run_event rows at ingest: their order is the order
 * they were written in, which a settle's `storedBefore` reads.
 */
export function uuidV7Now(): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The next seq of a session's events, read in the statement that inserts one. */
const NEXT_SEQ = `(SELECT COALESCE(MAX("seq"), 0) + 1 FROM "run_event" WHERE "session_id" = $2)`;

export async function recordToolCall(
  sql: SqlRunner,
  call: {
    sessionId: string;
    name: string;
    input?: unknown;
    /** The result's content; leave `result` false for a call that has not returned. */
    output?: unknown;
    isError?: boolean;
    /** The tool_use id; null for an old runtime's call, which has none. A fresh `toolu_…` by default. */
    toolUseId?: string | null;
    /** false: the call has not returned, no tool_result. */
    result?: boolean;
    at?: Date;
  },
): Promise<RecordedToolCall> {
  const toolUseId = call.toolUseId === undefined ? `toolu_${randomUUID().replace(/-/gu, '')}` : call.toolUseId;
  const at = call.at ?? new Date();
  const input = call.input ?? {};
  const useEventId = uuidV7Now();
  await sql.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","created_at") VALUES ($1,$2,${NEXT_SEQ},'tool_use',$3,$4)`,
    [useEventId, call.sessionId, JSON.stringify({ ...(toolUseId === null ? {} : { id: toolUseId }), name: call.name, input }), at],
  );
  const returned = call.result !== false && toolUseId !== null;
  let resultEventId: string | null = null;
  if (returned) {
    resultEventId = uuidV7Now();
    await sql.query(
      `INSERT INTO "run_event"("id","session_id","seq","type","payload","created_at") VALUES ($1,$2,${NEXT_SEQ},'tool_result',$3,$4)`,
      [resultEventId, call.sessionId, JSON.stringify({ toolUseId, content: call.output ?? null, isError: call.isError === true }), at],
    );
  }
  return { toolUseId, useEventId, resultEventId };
}

/** A tool_result of a call delivered in a later batch than its tool_use, . */
export async function recordToolResult(
  sql: SqlRunner,
  call: { sessionId: string; toolUseId: string; output: unknown; isError?: boolean; at?: Date },
): Promise<string> {
  const id = uuidV7Now();
  const at = call.at ?? new Date();
  await sql.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","created_at") VALUES ($1,$2,${NEXT_SEQ},'tool_result',$3,$4)`,
    [id, call.sessionId, JSON.stringify({ toolUseId: call.toolUseId, content: call.output ?? null, isError: call.isError === true }), at],
  );
  return id;
}
