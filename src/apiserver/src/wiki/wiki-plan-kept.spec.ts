import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wikiPlanChangeIds } from '@orbit/shared';

import { wikiPlanCardChangeKept, wikiPlanCardChangeOf, type WikiPlanCardChange } from './wiki-plan';
import { WikiRefusalError } from './wiki.service';

/**
 * `wikiPlanCardChangeKept` (wiki-plan.ts; contract `chat.presses.apply`, dropped): a plan card's change with the changes
 * the owner dropped taken back to the version it was drafted on. The 3.1 shape of board wiki-plan-change-diff: §1's
 * covers change, §2 goes, two sections come in its place, §3 stays.
 */

type Base = Parameters<typeof wikiPlanCardChangeOf>[0];

const row = (key: string, title: string, covers = title) => ({ key, title, kind: 'concept', covers, length: 1000, sources: {}, extra: {} });
const input = (key: string, title: string, covers = title) => ({ key, title, kind: 'concept' as const, covers, length: 1000, sources: {} });

const base = {
  categories: [{ key: 'c', title: 'C', question: 'q', forAgents: false, extra: {} }],
  docs: [{
    category: 'c', slug: 'run', title: 'Run', question: 'Old question?', audience: ['Server'], scopeIn: [], scopeOut: [],
    lengthMin: 1000, lengthMax: 5000, protected: false, extra: {},
    sections: [row('s1', 'Overview'), row('s2', 'Old states'), row('s3', 'Transport')],
  }],
} as unknown as Base;

const change: WikiPlanCardChange = {
  baseVersion: 4,
  version: null,
  categories: [],
  docs: [{
    category: 'c', slug: 'run', title: 'Run', question: 'New question?', audience: ['Server'], scopeIn: [], scopeOut: [],
    length: { min: 1000, max: 5000 }, protected: false,
    sections: [input('s1', 'Overview', 'Overview, new model'), input('s4', 'State model'), input('s5', 'Three phases'), input('s3', 'Transport')],
  }] as unknown as WikiPlanCardChange['docs'],
};

const titles = (kept: WikiPlanCardChange) => kept.docs[0].sections.map((one) => one.title);

test('the card names its changes: the fields, §1 changed, §4 and §5 added, §2 removed', () => {
  assert.deepEqual(wikiPlanChangeIds(wikiPlanCardChangeOf(base, change)), ['doc:run', 'sec:run:s1', 'sec:run:s4', 'sec:run:s5', 'sec:run:s2']);
});

test('nothing dropped is the change itself', () => {
  assert.equal(wikiPlanCardChangeKept(base, change, []), change);
});

test('a dropped removal puts the section back where it stood', () => {
  const kept = wikiPlanCardChangeKept(base, change, ['sec:run:s2']);
  assert.deepEqual(titles(kept), ['Overview', 'Old states', 'State model', 'Three phases', 'Transport']);
  assert.deepEqual(kept.dropped, ['sec:run:s2']);
});

test('a dropped addition goes, a dropped change reads as it was, dropped fields read as they were', () => {
  const kept = wikiPlanCardChangeKept(base, change, ['sec:run:s5', 'sec:run:s1', 'doc:run']);
  assert.deepEqual(titles(kept), ['Overview', 'State model', 'Transport']);
  assert.equal(kept.docs[0].sections[0].covers, 'Overview');
  assert.equal(kept.docs[0].question, 'Old question?');
});

test('dropping every change leaves nothing to apply, and an unknown id is refused', () => {
  assert.throws(() => wikiPlanCardChangeKept(base, change, ['doc:run', 'sec:run:s1', 'sec:run:s4', 'sec:run:s5', 'sec:run:s2']), WikiRefusalError);
  assert.throws(() => wikiPlanCardChangeKept(base, change, ['sec:run:s9']), WikiRefusalError);
});
