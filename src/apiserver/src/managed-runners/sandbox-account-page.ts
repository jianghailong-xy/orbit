import { BadRequestException } from '@nestjs/common';
import { ManagedSandboxKind, type ManagedSandboxState } from '@prisma/client';

/**
 * Cursor-based pagination helpers for `GET /sandboxes/account/page` (docs/sandbox-design.md §9).
 *
 * Rows under Settings → Sandboxes → History → All sandboxes are ordered in two groups — active/queued first, then every
 * ended one, however it ended — newest first (`createdAt DESC, id DESC`) within each group. Keyset paging walks those
 * two buckets in order so the cursor stays exact without scanning prior pages.
 */

export const DEFAULT_ACCOUNT_PAGE_LIMIT = 50;
export const MAX_ACCOUNT_PAGE_LIMIT = 100;

export const SANDBOX_HISTORY_GROUPS: ReadonlyArray<readonly ManagedSandboxState[]> = [
  ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'STOPPING', 'WAKING', 'QUEUED'],
  ['STOPPED', 'CANCELLED', 'FAILED', 'PURGED'],
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface AccountSandboxCursor {
  group: number;
  createdAt: Date;
  id: string;
}

export type AccountSandboxPageScope = 'all' | 'active';

export interface ParsedAccountSandboxPageQuery {
  cursor: AccountSandboxCursor | null;
  limit: number;
  scope: AccountSandboxPageScope;
  month: { start: Date; end: Date } | null;
  /** Only sandboxes of this type, in the rows and in the total; null for every type. */
  kind: ManagedSandboxKind | null;
}

export function sandboxHistoryGroup(state: ManagedSandboxState): number {
  return SANDBOX_HISTORY_GROUPS[1].includes(state) ? 1 : 0;
}

export function encodeAccountSandboxCursor(cursor: AccountSandboxCursor): string {
  return Buffer.from(JSON.stringify({ g: cursor.group, t: cursor.createdAt.toISOString(), id: cursor.id }), 'utf8').toString('base64url');
}

export function decodeAccountSandboxCursor(raw: string): AccountSandboxCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new BadRequestException('invalid cursor');
  }
  if (!parsed || typeof parsed !== 'object') throw new BadRequestException('invalid cursor');
  const { g, t, id } = parsed as Record<string, unknown>;
  if (typeof g !== 'number' || !Number.isInteger(g) || g < 0 || g >= SANDBOX_HISTORY_GROUPS.length) {
    throw new BadRequestException('invalid cursor');
  }
  if (typeof t !== 'string' || Number.isNaN(Date.parse(t))) {
    throw new BadRequestException('invalid cursor');
  }
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new BadRequestException('invalid cursor');
  }
  return { group: g, createdAt: new Date(t), id };
}

export function parseAccountSandboxPageQuery(raw: {
  cursor?: string;
  limit?: string;
  scope?: string;
  month?: string;
  kind?: string;
}): ParsedAccountSandboxPageQuery {
  let limit = DEFAULT_ACCOUNT_PAGE_LIMIT;
  if (raw.limit !== undefined && raw.limit !== '') {
    if (!/^\d+$/.test(raw.limit)) throw new BadRequestException('invalid limit');
    const n = Number(raw.limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new BadRequestException('invalid limit');
    limit = Math.min(n, MAX_ACCOUNT_PAGE_LIMIT);
  }

  let scope: AccountSandboxPageScope = 'all';
  if (raw.scope !== undefined && raw.scope !== '') {
    if (raw.scope !== 'all' && raw.scope !== 'active') throw new BadRequestException('invalid scope');
    scope = raw.scope;
  }

  let month: { start: Date; end: Date } | null = null;
  if (raw.month !== undefined && raw.month !== '') {
    const match = MONTH_RE.exec(raw.month);
    if (!match) throw new BadRequestException('invalid month');
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    month = {
      start: new Date(Date.UTC(year, monthIndex, 1)),
      end: new Date(Date.UTC(year, monthIndex + 1, 1)),
    };
  }

  let kind: ManagedSandboxKind | null = null;
  if (raw.kind !== undefined && raw.kind !== '') {
    kind = Object.values(ManagedSandboxKind).find((known) => known === raw.kind) ?? null;
    if (!kind) throw new BadRequestException('invalid kind');
  }

  const cursor = raw.cursor !== undefined && raw.cursor !== '' ? decodeAccountSandboxCursor(raw.cursor) : null;
  return { cursor, limit, scope, month, kind };
}

export interface KeysetPageResult<T extends { id: string; state: ManagedSandboxState; createdAt: Date }> {
  rows: T[];
  nextCursor: string | null;
}

/**
 * Fetches one page of rows ordered by `(sandboxHistoryGroup(state) ASC, createdAt DESC, id DESC)` using keyset
 * queries across the two state buckets.
 */
export async function fetchGroupedSandboxPage<T extends { id: string; state: ManagedSandboxState; createdAt: Date }>(
  fetchGroup: (args: {
    states: readonly ManagedSandboxState[];
    after: { createdAt: Date; id: string } | null;
    take: number;
  }) => Promise<T[]>,
  cursor: AccountSandboxCursor | null,
  limit: number,
): Promise<KeysetPageResult<T>> {
  const startGroup = cursor ? cursor.group : 0;
  const collected: T[] = [];
  for (let g = startGroup; g < SANDBOX_HISTORY_GROUPS.length && collected.length < limit + 1; g += 1) {
    const need = limit + 1 - collected.length;
    const batch = await fetchGroup({
      states: SANDBOX_HISTORY_GROUPS[g],
      after: cursor && g === cursor.group ? { createdAt: cursor.createdAt, id: cursor.id } : null,
      take: need,
    });
    collected.push(...batch);
  }
  const hasMore = collected.length > limit;
  const rows = hasMore ? collected.slice(0, limit) : collected;
  const last = rows[rows.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeAccountSandboxCursor({ group: sandboxHistoryGroup(last.state), createdAt: last.createdAt, id: last.id })
      : null;
  return { rows, nextCursor };
}
