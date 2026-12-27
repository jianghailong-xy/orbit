import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import type { ManagedSandboxState } from '@prisma/client';

import {
  DEFAULT_ACCOUNT_PAGE_LIMIT,
  MAX_ACCOUNT_PAGE_LIMIT,
  decodeAccountSandboxCursor,
  encodeAccountSandboxCursor,
  fetchGroupedSandboxPage,
  parseAccountSandboxPageQuery,
  sandboxHistoryGroup,
} from './sandbox-account-page';

describe('sandbox-account-page', () => {
  const idA = '00000000-0000-7000-8000-00000000000a';
  const idB = '00000000-0000-7000-8000-00000000000b';
  const idC = '00000000-0000-7000-8000-00000000000c';
  const idD = '00000000-0000-7000-8000-00000000000d';
  const idE = '00000000-0000-7000-8000-00000000000e';
  const idF = '00000000-0000-7000-8000-00000000000f';

  it('round-trips a valid cursor and rejects malformed cursors', () => {
    const raw = encodeAccountSandboxCursor({ group: 1, createdAt: new Date('2026-12-05T10:00:00.000Z'), id: idA });
    const decoded = decodeAccountSandboxCursor(raw);
    assert.equal(decoded.group, 1);
    assert.equal(decoded.createdAt.toISOString(), '2026-12-05T10:00:00.000Z');
    assert.equal(decoded.id, idA);

    const bads = [
      'not-json',
      Buffer.from(JSON.stringify({ g: 4, t: '2026-12-05T10:00:00.000Z', id: idA })).toString('base64url'),
      Buffer.from(JSON.stringify({ g: -1, t: '2026-12-05T10:00:00.000Z', id: idA })).toString('base64url'),
      Buffer.from(JSON.stringify({ g: 0, t: 'not-a-date', id: idA })).toString('base64url'),
      Buffer.from(JSON.stringify({ g: 0, t: '2026-12-05T10:00:00.000Z', id: 'not-a-uuid' })).toString('base64url'),
    ];
    for (const bad of bads) {
      assert.throws(() => decodeAccountSandboxCursor(bad), BadRequestException);
    }
  });

  it('parses limit, scope, month, and cursor with validation and clamping', () => {
    assert.deepEqual(parseAccountSandboxPageQuery({}), {
      cursor: null,
      limit: DEFAULT_ACCOUNT_PAGE_LIMIT,
      scope: 'all',
      month: null,
      kind: null,
    });
    assert.equal(parseAccountSandboxPageQuery({ limit: '500' }).limit, MAX_ACCOUNT_PAGE_LIMIT);
    assert.equal(parseAccountSandboxPageQuery({ limit: '20', scope: 'active' }).scope, 'active');

    const dec = parseAccountSandboxPageQuery({ month: '2026-12' }).month!;
    assert.equal(dec.start.toISOString(), '2026-12-01T00:00:00.000Z');
    assert.equal(dec.end.toISOString(), '2027-01-01T00:00:00.000Z');

    assert.equal(parseAccountSandboxPageQuery({ kind: '' }).kind, null, 'an empty one is every type');
    for (const kind of ['LINUX', 'ANDROID', 'WINDOWS', 'MACOS']) assert.equal(parseAccountSandboxPageQuery({ kind }).kind, kind);
    for (const kind of ['macos', 'PLAN9', 'toString']) assert.throws(() => parseAccountSandboxPageQuery({ kind }), BadRequestException, kind);
    assert.throws(() => parseAccountSandboxPageQuery({ kind: ['LINUX', 'MACOS'] as unknown as string }), BadRequestException, 'two of them');

    assert.throws(() => parseAccountSandboxPageQuery({ limit: '0' }), BadRequestException);
    assert.throws(() => parseAccountSandboxPageQuery({ limit: '-5' }), BadRequestException);
    assert.throws(() => parseAccountSandboxPageQuery({ limit: 'abc' }), BadRequestException);
    assert.throws(() => parseAccountSandboxPageQuery({ scope: 'stopped' }), BadRequestException);
    assert.throws(() => parseAccountSandboxPageQuery({ month: '2026-13' }), BadRequestException);
    assert.throws(() => parseAccountSandboxPageQuery({ month: '2026-1' }), BadRequestException);
  });

  it('pages active sandboxes first, then every ended one by date, in exact order with createdAt DESC, id DESC tie-breaking', async () => {
    type Row = { id: string; state: ManagedSandboxState; createdAt: Date };
    const t1 = new Date('2026-12-05T10:00:00.000Z');
    const t2 = new Date('2026-12-05T12:00:00.000Z');
    const dataset: Row[] = [
      { id: idA, state: 'PURGED', createdAt: t2 },
      { id: idB, state: 'RUNNING', createdAt: t1 },
      { id: idC, state: 'QUEUED', createdAt: t1 }, // same timestamp as idB -> idC > idB comes first
      { id: idD, state: 'STOPPED', createdAt: t2 },
      { id: idE, state: 'CANCELLED', createdAt: t1 },
      { id: idF, state: 'FAILED', createdAt: t2 },
    ];

    const fetchGroup = async ({
      states,
      after,
      take,
    }: {
      states: readonly ManagedSandboxState[];
      after: { createdAt: Date; id: string } | null;
      take: number;
    }): Promise<Row[]> => {
      return dataset
        .filter((row) => states.includes(row.state))
        .filter((row) => {
          if (!after) return true;
          const dt = row.createdAt.getTime() - after.createdAt.getTime();
          return dt < 0 || (dt === 0 && row.id < after.id);
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
        .slice(0, take);
    };

    // Walk with page size 2 across all 6 rows (3 exact pages, testing exact group boundary at page 1 -> page 2).
    const visited: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: { rows: Row[]; nextCursor: string | null } = await fetchGroupedSandboxPage(
        fetchGroup,
        cursor ? decodeAccountSandboxCursor(cursor) : null,
        2,
      );
      visited.push(...res.rows.map((r) => r.id));
      cursor = res.nextCursor;
      pages += 1;
    } while (cursor !== null);

    assert.equal(pages, 3);
    assert.deepEqual(visited, [idC, idB, idF, idD, idA, idE]);
    assert.equal(sandboxHistoryGroup('QUEUED'), 0);
    assert.equal(sandboxHistoryGroup('STOPPED'), 1);
    assert.equal(sandboxHistoryGroup('CANCELLED'), 1);
    assert.equal(sandboxHistoryGroup('FAILED'), 1);
    assert.equal(sandboxHistoryGroup('PURGED'), 1);
  });

  it('returns empty page and null cursor when there are no sandboxes', async () => {
    const res = await fetchGroupedSandboxPage(async () => [], null, 50);
    assert.deepEqual(res, { rows: [], nextCursor: null });
  });
});
