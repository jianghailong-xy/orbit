import { BadRequestException } from '@nestjs/common';
import type { ManagedSandboxState, Prisma } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import { UNREQUESTED_STOPS } from './sandbox-lifecycle';

/**
 * Keyset pagination and filtering helpers for `GET /runner/sandboxes/page` (agent `sandbox_list` and
 * `orbit sandbox list`).
 *
 * Rows are ordered into four disjoint buckets — this session's sandboxes first, then other active/queued
 * sandboxes, then other stopped (wakeable) sandboxes, and finally other failed or cancelled sandboxes — newest first
 * (`createdAt DESC, id DESC`) within each bucket. Walking buckets with a keyset cursor keeps pages bounded
 * even when an account holds the full 1,000-sandbox kept cap, without ever loading all rows into memory.
 */

export const DEFAULT_RUNNER_SANDBOX_PAGE_LIMIT = 20;
export const MAX_RUNNER_SANDBOX_PAGE_LIMIT = 100;
export const MAX_RUNNER_SANDBOX_QUERY_LENGTH = 200;

export const RUNNER_ACTIVE_STATES: readonly ManagedSandboxState[] = [
  'RESOLVING',
  'PROVISIONING',
  'UNPACKING',
  'STARTING',
  'SEEDING',
  'RUNNING',
  'STOPPING',
  'WAKING',
  'QUEUED',
];

const NON_PURGED_STATES: ReadonlySet<string> = new Set<ManagedSandboxState>([
  ...RUNNER_ACTIVE_STATES,
  'STOPPED',
  'CANCELLED',
  'FAILED',
]);

/** How long an Android or Windows sandbox that stopped unasked stays listed, PURGED, with its reason and failure. */
export const RECENTLY_ENDED_LISTED_MS = 24 * 60 * 60_000;

/**
 * An Android or Windows sandbox is PURGED as soon as it stops; one that stopped for a reason no one asked for (LOST,
 * NETWORK_UNCONFINED, SWITCHED_OFF, OUT_OF_MEMORY) is still listed for a day after its stop, so the agent can read
 * why. A delete records a purge reason, and is never listed.
 */
export function recentlyEndedWhere(now: Date): Prisma.ManagedSandboxWhereInput {
  return {
    state: 'PURGED',
    purgeReason: null,
    stopReason: { in: [...UNREQUESTED_STOPS, 'OUT_OF_MEMORY'] },
    stoppedAt: { gte: new Date(now.getTime() - RECENTLY_ENDED_LISTED_MS) },
  };
}

const ACTIVE_STATE_SET: ReadonlySet<string> = new Set<ManagedSandboxState>(RUNNER_ACTIVE_STATES);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RunnerSandboxStateFilter =
  | { kind: 'all' }
  | { kind: 'active' }
  | { kind: 'wakeable' }
  | { kind: 'state'; state: ManagedSandboxState };

export interface RunnerSandboxCursor {
  bucket: number;
  createdAt: Date;
  id: string;
}

export interface ParsedRunnerSandboxPageQuery {
  cursor: RunnerSandboxCursor | null;
  limit: number;
  query: string | null;
  queryIdMatch: string | null;
  state: RunnerSandboxStateFilter;
  mine: boolean;
}

const BUCKET_COUNT = 4;

export function encodeRunnerSandboxCursor(cursor: RunnerSandboxCursor): string {
  return Buffer.from(
    JSON.stringify({ b: cursor.bucket, t: cursor.createdAt.toISOString(), id: cursor.id }),
    'utf8',
  ).toString('base64url');
}

export function decodeRunnerSandboxCursor(raw: string): RunnerSandboxCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new BadRequestException('invalid cursor');
  }
  if (!parsed || typeof parsed !== 'object') throw new BadRequestException('invalid cursor');
  const { b, t, id } = parsed as Record<string, unknown>;
  if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b >= BUCKET_COUNT) {
    throw new BadRequestException('invalid cursor');
  }
  if (typeof t !== 'string' || Number.isNaN(Date.parse(t))) {
    throw new BadRequestException('invalid cursor');
  }
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new BadRequestException('invalid cursor');
  }
  return { bucket: b, createdAt: new Date(t), id };
}

function tryDecodeQueryId(trimmed: string): string | null {
  try {
    return toUuid(trimmed);
  } catch {
    return null;
  }
}

export function parseRunnerSandboxPageQuery(raw: {
  cursor?: string;
  limit?: string;
  query?: string;
  state?: string;
  mine?: string;
}): ParsedRunnerSandboxPageQuery {
  let limit = DEFAULT_RUNNER_SANDBOX_PAGE_LIMIT;
  if (raw.limit !== undefined && raw.limit !== '') {
    if (!/^\d+$/.test(raw.limit)) throw new BadRequestException('invalid limit');
    const n = Number(raw.limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new BadRequestException('invalid limit');
    limit = Math.min(n, MAX_RUNNER_SANDBOX_PAGE_LIMIT);
  }

  let query: string | null = null;
  let queryIdMatch: string | null = null;
  if (raw.query !== undefined) {
    const trimmed = raw.query.trim();
    if (trimmed.length > MAX_RUNNER_SANDBOX_QUERY_LENGTH) {
      throw new BadRequestException(`query must be at most ${MAX_RUNNER_SANDBOX_QUERY_LENGTH} characters`);
    }
    if (trimmed !== '') {
      query = trimmed;
      queryIdMatch = tryDecodeQueryId(trimmed);
    }
  }

  let state: RunnerSandboxStateFilter = { kind: 'all' };
  if (raw.state !== undefined && raw.state.trim() !== '') {
    const normalized = raw.state.trim();
    const lower = normalized.toLowerCase();
    const upper = normalized.toUpperCase();
    if (lower === 'active') {
      state = { kind: 'active' };
    } else if (lower === 'wakeable') {
      state = { kind: 'wakeable' };
    } else if (NON_PURGED_STATES.has(upper)) {
      state = { kind: 'state', state: upper as ManagedSandboxState };
    } else {
      throw new BadRequestException('invalid state');
    }
  }

  let mine = false;
  if (raw.mine !== undefined && raw.mine.trim() !== '') {
    const lower = raw.mine.trim().toLowerCase();
    if (lower === 'true' || lower === '1') {
      mine = true;
    } else if (lower === 'false' || lower === '0') {
      mine = false;
    } else {
      throw new BadRequestException('invalid mine');
    }
  }

  const cursor = raw.cursor !== undefined && raw.cursor !== '' ? decodeRunnerSandboxCursor(raw.cursor) : null;
  return { cursor, limit, query, queryIdMatch, state, mine };
}

/** Prisma condition matching `state` filter (excluding PURGED, but for `all` a recently ended one: recentlyEndedWhere). */
export function runnerSandboxStateWhere(filter: RunnerSandboxStateFilter, now = new Date()): Prisma.ManagedSandboxWhereInput {
  switch (filter.kind) {
    case 'all':
      return { OR: [{ state: { not: 'PURGED' } }, recentlyEndedWhere(now)] };
    case 'active':
      return { state: { in: [...RUNNER_ACTIVE_STATES] } };
    case 'wakeable':
      return {
        OR: [
          { state: 'STOPPED' },
          { state: 'FAILED', hasRun: true, reservedDiskGiB: { gt: 0 } },
        ],
      };
    case 'state':
      return { state: filter.state };
  }
}

/** Prisma condition matching `query` (purpose, imageRef, or exact sandbox id). */
export function runnerSandboxQueryWhere(query: string | null, queryIdMatch: string | null): Prisma.ManagedSandboxWhereInput | null {
  if (!query) return null;
  const or: Prisma.ManagedSandboxWhereInput[] = [
    { purpose: { contains: query, mode: 'insensitive' } },
    { imageRef: { contains: query, mode: 'insensitive' } },
  ];
  if (queryIdMatch) or.push({ id: queryIdMatch });
  return { OR: or };
}

/**
 * Bucket-specific Prisma condition intersected with the state filter, or `null` when this bucket cannot match
 * any row (so the caller skips querying it).
 */
export function runnerSandboxBucketWhere(
  bucket: number,
  sessionId: string | null,
  mine: boolean,
  stateFilter: RunnerSandboxStateFilter,
): Prisma.ManagedSandboxWhereInput | null {
  if (mine) {
    if (bucket !== 0) return null;
    return { AND: [{ runsForSessionId: sessionId }, runnerSandboxStateWhere(stateFilter)] };
  }

  if (bucket === 0) {
    if (sessionId === null) return null;
    return { AND: [{ runsForSessionId: sessionId }, runnerSandboxStateWhere(stateFilter)] };
  }

  // Buckets 1..3 cover sandboxes not running for the calling session (including owner-terminal rows with NULL).
  const notMine: Prisma.ManagedSandboxWhereInput =
    sessionId === null
      ? {}
      : { OR: [{ runsForSessionId: null }, { runsForSessionId: { not: sessionId } }] };

  if (bucket === 1) {
    // Active / pending / queued states.
    if (stateFilter.kind === 'wakeable') return null;
    if (stateFilter.kind === 'state') {
      if (!ACTIVE_STATE_SET.has(stateFilter.state)) return null;
      return { AND: [notMine, { state: stateFilter.state }] };
    }
    return { AND: [notMine, { state: { in: [...RUNNER_ACTIVE_STATES] } }] };
  }

  if (bucket === 2) {
    // Stopped (wakeable) sandboxes.
    if (stateFilter.kind === 'active') return null;
    if (stateFilter.kind === 'state' && stateFilter.state !== 'STOPPED') return null;
    return { AND: [notMine, { state: 'STOPPED' }] };
  }

  if (bucket === 3) {
    // Failed or cancelled sandboxes (lowest priority).
    if (stateFilter.kind === 'active') return null;
    if (stateFilter.kind === 'wakeable') {
      return { AND: [notMine, { state: 'FAILED', hasRun: true, reservedDiskGiB: { gt: 0 } }] };
    }
    if (stateFilter.kind === 'state') {
      if (stateFilter.state !== 'FAILED' && stateFilter.state !== 'CANCELLED') return null;
      return { AND: [notMine, { state: stateFilter.state }] };
    }
    return { AND: [notMine, { OR: [{ state: { in: ['FAILED', 'CANCELLED'] } }, recentlyEndedWhere(new Date())] }] };
  }

  return null;
}

export function runnerSandboxRowBucket(
  row: { state: ManagedSandboxState; runsForSessionId: string | null },
  sessionId: string | null,
  mine: boolean,
): number {
  if (mine) return 0;
  if (sessionId !== null && row.runsForSessionId === sessionId) return 0;
  if (row.state === 'STOPPED') return 2;
  if (row.state === 'FAILED' || row.state === 'CANCELLED' || row.state === 'PURGED') return 3;
  return 1;
}

export interface RunnerSandboxKeysetResult<T extends { id: string; state: ManagedSandboxState; createdAt: Date; runsForSessionId: string | null }> {
  rows: T[];
  nextCursor: string | null;
}

/**
 * Fetches one page across buckets 0..3 using keyset pagination (`createdAt DESC, id DESC`).
 */
export async function fetchRunnerSandboxPage<
  T extends { id: string; state: ManagedSandboxState; createdAt: Date; runsForSessionId: string | null },
>(
  fetchBucket: (args: {
    bucket: number;
    after: { createdAt: Date; id: string } | null;
    take: number;
  }) => Promise<T[]>,
  options: {
    cursor: RunnerSandboxCursor | null;
    limit: number;
    sessionId: string | null;
    mine: boolean;
  },
): Promise<RunnerSandboxKeysetResult<T>> {
  const { cursor, limit, sessionId, mine } = options;
  const startBucket = cursor ? cursor.bucket : 0;
  const collected: T[] = [];
  for (let b = startBucket; b < BUCKET_COUNT && collected.length < limit + 1; b += 1) {
    const need = limit + 1 - collected.length;
    const batch = await fetchBucket({
      bucket: b,
      after: cursor && b === cursor.bucket ? { createdAt: cursor.createdAt, id: cursor.id } : null,
      take: need,
    });
    collected.push(...batch);
  }
  const hasMore = collected.length > limit;
  const rows = hasMore ? collected.slice(0, limit) : collected;
  const last = rows[rows.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeRunnerSandboxCursor({
          bucket: runnerSandboxRowBucket(last, sessionId, mine),
          createdAt: last.createdAt,
          id: last.id,
        })
      : null;
  return { rows, nextCursor };
}
