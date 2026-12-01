import { randomUUID } from 'node:crypto';

import type { Prisma } from '@prisma/client';

/**
 * A tool call as a spec seeds it: the `run_event` rows a runner's batch leaves, a `tool_use` and, unless the call is
 * still out, its `tool_result` (common/run-event-tool-calls.ts reads them back).
 */
export interface SeededToolCall {
  sessionId: string;
  name: string;
  /** Left out, the call gets one; null for an old runtime's call, which has no id and so no result. */
  toolUseId?: string | null;
  input?: unknown;
  output?: unknown;
  isError?: boolean;
  startedAt?: Date;
  /** null for a call that has not returned. */
  finishedAt?: Date | null;
}

type RunEventWriter = Pick<Prisma.TransactionClient, 'runEvent'>;

/** Append these calls' events to their sessions, each after the last seq its session holds. */
export async function seedToolCalls(db: RunEventWriter, calls: SeededToolCall | readonly SeededToolCall[]): Promise<void> {
  const list = Array.isArray(calls) ? (calls as readonly SeededToolCall[]) : [calls as SeededToolCall];
  const seqs = new Map<string, number>();
  const rows: Prisma.RunEventCreateManyInput[] = [];
  for (const call of list) {
    const { sessionId } = call;
    let seq = seqs.get(sessionId)
      ?? (await db.runEvent.findFirst({ where: { sessionId }, orderBy: { seq: 'desc' }, select: { seq: true } }))?.seq
      ?? 0;
    const id = call.toolUseId === undefined ? `toolu_${randomUUID()}` : call.toolUseId;
    const startedAt = call.startedAt ?? new Date();
    rows.push({
      sessionId,
      seq: ++seq,
      type: 'tool_use',
      payload: { ...(id ? { id } : {}), name: call.name, input: (call.input ?? null) as Prisma.InputJsonValue },
      createdAt: startedAt,
    });
    if (id && call.finishedAt !== null) {
      rows.push({
        sessionId,
        seq: ++seq,
        type: 'tool_result',
        payload: {
          toolUseId: id,
          content: (call.output ?? 'ok') as Prisma.InputJsonValue,
          isError: call.isError ?? false,
        },
        createdAt: call.finishedAt ?? startedAt,
      });
    }
    seqs.set(sessionId, seq);
  }
  await db.runEvent.createMany({ data: rows });
}
