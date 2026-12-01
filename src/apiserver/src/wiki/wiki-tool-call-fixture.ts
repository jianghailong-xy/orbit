/**
 * A tool call as the runner's ingest records it, for the wiki's pg specs (project 356v5h8LCV5f0GRibgpOd, "Remove the
 * tool_call table"): its `tool_use` event, its `tool_result` event, and — while the table exists — the `tool_call` row
 * ingest copies from them (runner-api.controller.ts `writeToolCalls`). The wiki reads calls from the events
 * (common/run-event-tool-calls.ts); the row is what a `tool_call` source recorded before the move names by its id.
 *
 * Payloads are the shapes ingest stores: a tool_use `{ id, name, input }`, a tool_result `{ toolUseId, content, isError }`.
 */
import { randomBytes, randomUUID } from 'node:crypto';

/** Anything that runs a parameterized statement: a pg Client or Pool. */
export interface SqlRunner {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

export interface RecordedToolCall {
  /** The tool_call row's id; null when none was written (`row: false`). */
  id: string | null;
  toolUseId: string | null;
  useEventId: string;
  resultEventId: string | null;
}

/**
 * A uuid(7) of this moment, as Prisma mints the ids of run_event and tool_call rows at ingest: their order is the order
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
    /** false: no tool_call row, as after ingest stops writing one. */
    row?: boolean;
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
  let id: string | null = null;
  if (call.row !== false) {
    id = uuidV7Now();
    await sql.query(
      `INSERT INTO "tool_call"("id","session_id","name","tool_use_id","input","output","is_error","started_at","finished_at")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        id, call.sessionId, call.name, toolUseId, JSON.stringify(input),
        returned ? JSON.stringify(call.output ?? null) : null, returned && call.isError === true, at, returned ? at : null,
      ],
    );
  }
  return { id, toolUseId, useEventId, resultEventId };
}

/** A tool_result of a call delivered in a later batch than its tool_use, filling its tool_call row as ingest does. */
export async function recordToolResult(
  sql: SqlRunner,
  call: { sessionId: string; toolUseId: string; output: unknown; isError?: boolean; row?: boolean; at?: Date },
): Promise<string> {
  const id = uuidV7Now();
  const at = call.at ?? new Date();
  await sql.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","created_at") VALUES ($1,$2,${NEXT_SEQ},'tool_result',$3,$4)`,
    [id, call.sessionId, JSON.stringify({ toolUseId: call.toolUseId, content: call.output ?? null, isError: call.isError === true }), at],
  );
  if (call.row !== false) {
    await sql.query(
      `UPDATE "tool_call" SET "output" = $3, "is_error" = $4, "finished_at" = $5 WHERE "session_id" = $1 AND "tool_use_id" = $2`,
      [call.sessionId, call.toolUseId, JSON.stringify(call.output ?? null), call.isError === true, at],
    );
  }
  return id;
}
