import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WikiChangeset } from '@orbit/shared';
import { fetchWikiReview } from './queries';

const h = vi.hoisted(() => ({
  handler: (_path: string): WikiChangeset[] => [],
  seen: [] as string[],
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  api: vi.fn(async (path: string) => {
    h.seen.push(path);
    return h.handler(path);
  }),
}));

const changeset = (id: string): WikiChangeset =>
  ({
    id,
    spaceId: 'S1',
    origin: 'maintenance',
    sessionId: null,
    rationale: `changeset ${id}`,
    status: 'pending',
    createdAt: '2026-12-10T00:00:00.000Z',
    decidedAt: null,
    expiresAt: '2026-12-24T00:00:00.000Z',
    ops: [],
  }) as unknown as WikiChangeset;

describe('fetchWikiReview pagination', () => {
  afterEach(() => {
    h.seen = [];
    h.handler = () => [];
  });

  it('requests /wiki/review cleanly on a single page without extra query params', async () => {
    h.handler = () => [changeset('C1'), changeset('C2')];

    const rows = await fetchWikiReview();
    expect(rows.map((r) => r.id)).toEqual(['C1', 'C2']);
    expect(h.seen).toEqual(['/wiki/review']);
  });

  it('walks cursor pages until the final short page and deduplicates overlapping ids', async () => {
    h.handler = (path) => {
      const parsed = new URL(path, 'http://localhost');
      const cursor = parsed.searchParams.get('cursor');
      if (!cursor) return [changeset('C1'), changeset('C2')];
      if (cursor === 'C2') return [changeset('C2'), changeset('C3')];
      return [changeset('C4')];
    };

    const rows = await fetchWikiReview('S1', 2);
    expect(rows.map((r) => r.id)).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(h.seen).toEqual([
      '/wiki/review?space=S1&limit=2',
      '/wiki/review?space=S1&limit=2&cursor=C2',
      '/wiki/review?space=S1&limit=2&cursor=C3',
    ]);
  });

  it('terminates safely if a server repeats the same page without advancing', async () => {
    h.handler = () => [changeset('C1'), changeset('C2')];

    const rows = await fetchWikiReview(null, 2);
    expect(rows.map((r) => r.id)).toEqual(['C1', 'C2']);
    expect(h.seen).toEqual([
      '/wiki/review?limit=2',
      '/wiki/review?limit=2&cursor=C2',
    ]);
  });
});
