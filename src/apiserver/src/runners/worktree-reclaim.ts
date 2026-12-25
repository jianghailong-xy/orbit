import type { WorktreeReclaimAnswer, WorktreeReclaimResult, WorktreeReclaimSkip } from '@orbit/shared';

export const WORKTREE_RECLAIM_TIMEOUT_MS = 30 * 60_000;
const MAX_CHECKOUTS = 10_000;
const MAX_TEXT = 2_000;

export interface WorktreeReclaimRow {
  worktreeReclaimId: string | null;
  worktreeReclaimStatus: string | null;
  worktreeReclaimIncludeIdle: boolean | null;
  worktreeReclaimAt: Date | null;
  worktreeReclaimResult: unknown;
}

export function worktreeReclaimAnswerOf(row: WorktreeReclaimRow): WorktreeReclaimAnswer | null {
  if (!row.worktreeReclaimId || !row.worktreeReclaimAt) return null;
  const status = row.worktreeReclaimStatus;
  if (status !== 'pending' && status !== 'done' && status !== 'failed') return null;
  return {
    operationId: row.worktreeReclaimId,
    status,
    includeIdle: row.worktreeReclaimIncludeIdle === true,
    requestedAt: row.worktreeReclaimAt.toISOString(),
    ...(status !== 'pending' && row.worktreeReclaimResult
      ? { result: row.worktreeReclaimResult as WorktreeReclaimResult }
      : {}),
  };
}

export function readWorktreeReclaimResult(body: unknown): WorktreeReclaimResult | null {
  if (!body || typeof body !== 'object') return null;
  const value = body as Record<string, unknown>;
  if (!text(value.operationId, 200) || (value.status !== 'done' && value.status !== 'failed')) return null;
  if (!stringList(value.reclaimed) || !skips(value.skipped)) return null;
  if (value.reclaimedCount !== value.reclaimed.length || value.skippedCount !== value.skipped.length) return null;
  if (!byteCount(value.freeBytesBefore) || !byteCount(value.freeBytesAfter) || !nonnegativeInteger(value.queuedBytes)) return null;
  if (value.error !== undefined && !text(value.error, MAX_TEXT)) return null;
  return {
    operationId: value.operationId,
    status: value.status,
    reclaimed: value.reclaimed,
    reclaimedCount: value.reclaimed.length,
    skipped: value.skipped,
    skippedCount: value.skipped.length,
    freeBytesBefore: value.freeBytesBefore as number | null,
    freeBytesAfter: value.freeBytesAfter as number | null,
    queuedBytes: value.queuedBytes,
    ...(typeof value.error === 'string' ? { error: value.error } : {}),
  };
}

export function worktreeReclaimTimeoutResult(operationId: string): WorktreeReclaimResult {
  return {
    operationId,
    status: 'failed',
    reclaimed: [],
    reclaimedCount: 0,
    skipped: [],
    skippedCount: 0,
    freeBytesBefore: null,
    freeBytesAfter: null,
    queuedBytes: 0,
    error: 'The runner did not answer this reclaim in time. Read the operation again, or ask for a new one.',
  };
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_CHECKOUTS && value.every((entry) => text(entry, 512));
}

function skips(value: unknown): value is WorktreeReclaimSkip[] {
  return Array.isArray(value) && value.length <= MAX_CHECKOUTS && value.every((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const skip = entry as Record<string, unknown>;
    return text(skip.id, 512) && text(skip.reason, 128)
      && (skip.detail === undefined || text(skip.detail, MAX_TEXT));
  });
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function byteCount(value: unknown): boolean {
  return value === null || nonnegativeInteger(value);
}
