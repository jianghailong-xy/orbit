import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assignKeys } from './wiki-plan';

/**
 * `assignKeys` (wiki-plan.ts): the keys a gated plan gives its sections that have none. A key the document's earlier
 * version used for a section the change removes is never handed to a new section, or the plan card reads the removal
 * as that section changed and the new section takes over its versions.
 */

type Plan = Parameters<typeof assignKeys>[0];

const section = (key: string | null, title: string) => ({ key, title, kind: 'concept', covers: title, length: 1000, sources: {}, extra: {} });
const plan = (sections: ReturnType<typeof section>[]): Plan =>
  ({
    categories: [],
    newFields: [],
    docs: [{ category: 'c', slug: 'd', title: 'D', question: '', audience: [], scopeIn: [], scopeOut: [], length: { min: 0, max: 0 }, protected: false, extra: {}, sections }],
  }) as unknown as Plan;

test('a section the change removes keeps its key out of the new ones', () => {
  const base = plan([section('s1', 'Overview'), section('s2', 'Old state machine'), section('s3', 'Transport')]);
  const next = plan([section('s1', 'Overview'), section(null, 'State model'), section(null, 'Three phases'), section('s3', 'Transport')]);
  assignKeys(next, base);
  assert.deepEqual(next.docs[0].sections.map((one) => one.key), ['s1', 's4', 's5', 's3']);
});

test('a keyless section with an earlier title still takes that title’s key', () => {
  const base = plan([section('s1', 'Overview'), section('s2', 'Transport')]);
  const next = plan([section(null, 'Overview'), section(null, 'New one'), section(null, 'Transport')]);
  assignKeys(next, base);
  assert.deepEqual(next.docs[0].sections.map((one) => one.key), ['s1', 's3', 's2']);
});

test('a new document numbers its sections from s1', () => {
  const next = plan([section(null, 'A'), section(null, 'B')]);
  assignKeys(next, null);
  assert.deepEqual(next.docs[0].sections.map((one) => one.key), ['s1', 's2']);
});
