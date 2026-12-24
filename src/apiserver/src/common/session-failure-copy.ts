import {
  ENGINE_CLI_NAMES,
  failureLimitName,
  failureProviderName,
  isEngine,
  sessionFailureReason,
  type SessionFailureCopyInput,
} from '@orbit/shared';
import type { Prisma } from '@prisma/client';

/** The columns a failed session's words are made from: what its class is derived from, and whom they name. */
export const SESSION_FAILURE_COPY_SELECT = {
  error: true,
  failureCode: true,
  failureKind: true,
  failureSaid: true,
  sourceRefusalCode: true,
  sourceRef: true,
  provider: true,
  engine: true,
  assignedRunner: { select: { name: true, displayName: true } },
} satisfies Prisma.SessionSelect;

export type SessionFailureCopyRow = {
  error?: string | null;
  failureCode?: string | null;
  failureKind?: string | null;
  failureSaid?: string | null;
  sourceRefusalCode?: string | null;
  sourceRef?: string | null;
  provider?: string | null;
  engine?: string | null;
  assignedRunner?: { name: string; displayName: string | null } | null;
};

/**
 * What @orbit/shared's sessionFailureCopy needs to say why a session that just failed did: the words of the card, for
 * the surfaces the server writes itself (the phone alert, the task's comment). The caller knows the session failed, so
 * the outcome is stated rather than read.
 */
export async function sessionFailureCopyInput(
  db: Pick<Prisma.TransactionClient, 'modelProvider'>,
  row: SessionFailureCopyRow,
): Promise<SessionFailureCopyInput> {
  const apiKey = !!row.provider && !isEngine(row.provider);
  const label = apiKey
    ? (await db.modelProvider.findUnique({ where: { slug: row.provider! }, select: { label: true } }))?.label
    : null;
  return {
    reason: sessionFailureReason({ ...row, lastTurnOutcome: 'FAILED' }),
    error: row.error,
    provider: failureProviderName(row.provider, label),
    engine: isEngine(row.engine) ? ENGINE_CLI_NAMES[row.engine] : null,
    machine: row.assignedRunner?.displayName || row.assignedRunner?.name,
    apiKey,
    limit: failureLimitName(row.error),
    branch: row.sourceRef,
  };
}
