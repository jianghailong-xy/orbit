import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import type { ManagedSandboxState } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';

import {
  DEFAULT_RUNNER_SANDBOX_PAGE_LIMIT,
  MAX_RUNNER_SANDBOX_PAGE_LIMIT,
  MAX_RUNNER_SANDBOX_QUERY_LENGTH,
  decodeRunnerSandboxCursor,
  encodeRunnerSandboxCursor,
  fetchRunnerSandboxPage,
  parseRunnerSandboxPageQuery,
  runnerSandboxBucketWhere,
  runnerSandboxQueryWhere,
  runnerSandboxRowBucket,
  runnerSandboxStateWhere,
} from './sandbox-runner-page';

describe('sandbox-runner-page', () => {
  const sess1 = '00000000-0000-7000-8000-0000000000s1'.replace('s1', '01');
  const sess2 = '00000000-0000-7000-8000-000000000002';
  const idA = '00000000-0000-7000-8000-00000000000a';
  const idB = '00000000-0000-7000-8000-00000000000b';
  const idC = '00000000-0000-7000-8000-00000000000c';
  const idD = '00000000-0000-7000-8000-00000000000d';
  const idE = '00000000-0000-7000-8000-00000000000e';
  const idF = '00000000-0000-7000-8000-00000000000f';
  const idG = '00000000-0000-7000-8000-000000000010';

  it('round-trips a valid cursor and rejects malformed cursors', () => {
    const raw = encodeRunnerSandboxCursor({ bucket: 2, createdAt: new Date('2026-12-07T10:00:00.000Z'), id: idA });
    const decoded = decodeRunnerSandboxCursor(raw);
    assert.equal(decoded.bucket, 2);
    assert.equal(decoded.createdAt.toISOString(), '2026-12-07T10:00:00.000Z');
    assert.equal(decoded.id, idA);

    const bads = [
      'not-json',
      Buffer.from(JSON.stringify({ b: 4, t: '2026-12-07T10:00:00.000Z', id: idA })).toString('base64url'),
      Buffer.from(JSON.stringify({ b: -1, t: '2026-12-07T10:00:00.000Z', id: idA })).toString('base64url'),
      Buffer.from(JSON.stringify({ b: 0, t: 'not-a-date', id: idA })).toString('base64url'),
      Buffer.from(JSON.stringify({ b: 0, t: '2026-12-07T10:00:00.000Z', id: 'not-a-uuid' })).toString('base64url'),
    ];
    for (const bad of bads) {
      assert.throws(() => decodeRunnerSandboxCursor(bad), BadRequestException);
    }
  });

  it('parses limit, query, state, mine, and cursor with validation and clamping', () => {
    assert.deepEqual(parseRunnerSandboxPageQuery({}), {
      cursor: null,
      limit: DEFAULT_RUNNER_SANDBOX_PAGE_LIMIT,
      query: null,
      queryIdMatch: null,
      state: { kind: 'all' },
      mine: false,
    });
    assert.equal(parseRunnerSandboxPageQuery({ limit: '500' }).limit, MAX_RUNNER_SANDBOX_PAGE_LIMIT);
    assert.deepEqual(parseRunnerSandboxPageQuery({ state: 'ACTIVE' }).state, { kind: 'active' });
    assert.deepEqual(parseRunnerSandboxPageQuery({ state: 'wakeable' }).state, { kind: 'wakeable' });
    assert.deepEqual(parseRunnerSandboxPageQuery({ state: 'stopped' }).state, { kind: 'state', state: 'STOPPED' });
    assert.deepEqual(parseRunnerSandboxPageQuery({ state: 'cancelled' }).state, { kind: 'state', state: 'CANCELLED' });
    assert.equal(parseRunnerSandboxPageQuery({ mine: 'true' }).mine, true);
    assert.equal(parseRunnerSandboxPageQuery({ mine: 'false' }).mine, false);

    const pub = uuidToBase62(idA);
    const byPub = parseRunnerSandboxPageQuery({ query: `  ${pub}  ` });
    assert.equal(byPub.query, pub);
    assert.equal(byPub.queryIdMatch, idA);

    const byText = parseRunnerSandboxPageQuery({ query: 'postgres integration' });
    assert.equal(byText.query, 'postgres integration');
    assert.equal(byText.queryIdMatch, null);

    assert.throws(() => parseRunnerSandboxPageQuery({ limit: '0' }), BadRequestException);
    assert.throws(() => parseRunnerSandboxPageQuery({ limit: '-1' }), BadRequestException);
    assert.throws(() => parseRunnerSandboxPageQuery({ limit: 'abc' }), BadRequestException);
    assert.throws(() => parseRunnerSandboxPageQuery({ state: 'PURGED' }), BadRequestException);
    assert.throws(() => parseRunnerSandboxPageQuery({ state: 'unknown' }), BadRequestException);
    assert.throws(() => parseRunnerSandboxPageQuery({ mine: 'yes' }), BadRequestException);
    assert.throws(
      () => parseRunnerSandboxPageQuery({ query: 'x'.repeat(MAX_RUNNER_SANDBOX_QUERY_LENGTH + 1) }),
      BadRequestException,
    );
  });

  it('builds bucket predicates that keep NULL runsForSessionId in other buckets and skip empty buckets', () => {
    // When mine=true, only bucket 0 runs.
    assert.ok(runnerSandboxBucketWhere(0, sess1, true, { kind: 'all' }));
    assert.equal(runnerSandboxBucketWhere(1, sess1, true, { kind: 'all' }), null);
    assert.equal(runnerSandboxBucketWhere(2, sess1, true, { kind: 'all' }), null);
    assert.equal(runnerSandboxBucketWhere(3, sess1, true, { kind: 'all' }), null);

    // Owner terminal (sessionId=null, mine=false) skips bucket 0.
    assert.equal(runnerSandboxBucketWhere(0, null, false, { kind: 'all' }), null);
    assert.ok(runnerSandboxBucketWhere(1, null, false, { kind: 'all' }));

    // Active filter skips stopped (2) and failed (3).
    assert.ok(runnerSandboxBucketWhere(1, sess1, false, { kind: 'active' }));
    assert.equal(runnerSandboxBucketWhere(2, sess1, false, { kind: 'active' }), null);
    assert.equal(runnerSandboxBucketWhere(3, sess1, false, { kind: 'active' }), null);

    // Wakeable filter skips active (1) and includes stopped (2) + ran failed (3), never CANCELLED.
    assert.equal(runnerSandboxBucketWhere(1, sess1, false, { kind: 'wakeable' }), null);
    assert.ok(runnerSandboxBucketWhere(2, sess1, false, { kind: 'wakeable' }));
    assert.ok(runnerSandboxBucketWhere(3, sess1, false, { kind: 'wakeable' }));
    assert.equal(runnerSandboxBucketWhere(1, sess1, false, { kind: 'state', state: 'CANCELLED' }), null);
    assert.equal(runnerSandboxBucketWhere(2, sess1, false, { kind: 'state', state: 'CANCELLED' }), null);
    assert.ok(runnerSandboxBucketWhere(3, sess1, false, { kind: 'state', state: 'CANCELLED' }));

    // Query predicate includes exact id when decoded.
    assert.equal(runnerSandboxQueryWhere(null, null), null);
    const qWhere = runnerSandboxQueryWhere(uuidToBase62(idA), idA);
    assert.ok(qWhere && Array.isArray(qWhere.OR) && qWhere.OR.length === 3);

    // State predicate for wakeable covers STOPPED and wakeable FAILED.
    const wakeWhere = runnerSandboxStateWhere({ kind: 'wakeable' });
    assert.ok(Array.isArray(wakeWhere.OR) && wakeWhere.OR.length === 2);
  });

  it('pages across mine -> other active -> other stopped -> other failed without duplicates or gaps', async () => {
    type Row = { id: string; state: ManagedSandboxState; createdAt: Date; runsForSessionId: string | null };
    const t1 = new Date('2026-12-07T10:00:00.000Z');
    const t2 = new Date('2026-12-07T12:00:00.000Z');
    const dataset: Row[] = [
      { id: idA, state: 'FAILED', createdAt: t2, runsForSessionId: sess2 }, // bucket 3 (failed)
      { id: idB, state: 'STOPPED', createdAt: t1, runsForSessionId: sess1 }, // bucket 0 (mine, older)
      { id: idC, state: 'FAILED', createdAt: t2, runsForSessionId: sess1 }, // bucket 0 (mine, newer)
      { id: idD, state: 'RUNNING', createdAt: t1, runsForSessionId: null }, // bucket 1 (other active, null session)
      { id: idE, state: 'QUEUED', createdAt: t1, runsForSessionId: sess2 }, // bucket 1 (other active, same t1, idE > idD)
      { id: idF, state: 'STOPPED', createdAt: t2, runsForSessionId: null }, // bucket 2 (other stopped, newer)
      { id: idG, state: 'STOPPED', createdAt: t1, runsForSessionId: sess2 }, // bucket 2 (other stopped, older)
    ];

    const fetchBucket = async ({
      bucket,
      after,
      take,
    }: {
      bucket: number;
      after: { createdAt: Date; id: string } | null;
      take: number;
    }): Promise<Row[]> =>
      dataset
        .filter((row) => runnerSandboxRowBucket(row, sess1, false) === bucket)
        .filter((row) => {
          if (!after) return true;
          const dt = row.createdAt.getTime() - after.createdAt.getTime();
          return dt < 0 || (dt === 0 && row.id < after.id);
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
        .slice(0, take);

    const visited: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: { rows: Row[]; nextCursor: string | null } = await fetchRunnerSandboxPage(fetchBucket, {
        cursor: cursor ? decodeRunnerSandboxCursor(cursor) : null,
        limit: 2,
        sessionId: sess1,
        mine: false,
      });
      visited.push(...res.rows.map((r) => r.id));
      cursor = res.nextCursor;
      pages += 1;
    } while (cursor !== null);

    assert.equal(pages, 4);
    assert.deepEqual(visited, [idC, idB, idE, idD, idF, idG, idA]);
    assert.equal(runnerSandboxRowBucket({ state: 'CANCELLED', runsForSessionId: sess2 }, sess1, false), 3);
    assert.equal(runnerSandboxRowBucket({ state: 'CANCELLED', runsForSessionId: sess1 }, sess1, false), 0);
  });
});
