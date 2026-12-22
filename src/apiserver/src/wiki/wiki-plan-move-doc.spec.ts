import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyChange, wikiPlanCardChangeOf, type WikiPlanCardChange } from './wiki-plan';

/**
 * Where a document lands when a change files it under another category (`applyChange`, `wikiPlanCardChangeOf`; board
 * wiki-plan-change-diff 04 ⑥): after the last document of the category it joins, as a new document does, so the move
 * renumbers only the documents behind it in the category it leaves. It used to keep its place in the list, which made
 * a document moving to a later category that category's first, and renumbered all of it.
 */

type Content = Parameters<typeof applyChange>[0];
type Doc = Parameters<typeof applyChange>[1];
type Base = Parameters<typeof wikiPlanCardChangeOf>[0];

const doc = (slug: string, category: string) =>
  ({
    category, slug, title: slug, question: 'q?', audience: ['Server'], scopeIn: [], scopeOut: [],
    lengthMin: 1000, lengthMax: 5000, protected: false, extra: {},
    sections: [{ key: 's1', title: 'One', kind: 'concept', covers: 'one', length: 1000, sources: {}, extra: {} }],
  });
const categories = [
  { key: 'a', title: 'A', question: 'q', forAgents: false, extra: {} },
  { key: 'b', title: 'B', question: 'q', forAgents: false, extra: {} },
];
const docs = [doc('a1', 'a'), doc('a2', 'a'), doc('a3', 'a'), doc('b1', 'b'), doc('b2', 'b')];

test('a document moving to a later category lands after its last document', () => {
  const plan = applyChange({ categories, docs, newFields: [] } as unknown as Content, doc('a1', 'b') as unknown as Doc, null);
  assert.deepEqual(plan.docs.map((one) => `${one.category}:${one.slug}`), ['a:a2', 'a:a3', 'b:b1', 'b:b2', 'b:a1']);
});

test('a document that keeps its category keeps its place', () => {
  const plan = applyChange({ categories, docs, newFields: [] } as unknown as Content, { ...doc('a2', 'a'), title: 'renamed' } as unknown as Doc, null);
  assert.deepEqual(plan.docs.map((one) => one.slug), ['a1', 'a2', 'a3', 'b1', 'b2']);
  assert.equal(plan.docs[1]!.title, 'renamed');
});

test('the card numbers its documents as the press will, moved, new and shifted ones alike', () => {
  const input = (slug: string, category: string) => {
    const one = { ...doc(slug, category), length: { min: 1000, max: 5000 } } as Record<string, unknown>;
    delete one.lengthMin;
    delete one.lengthMax;
    delete one.extra;
    return one;
  };
  // b3 goes after b2 and a1 joins b after b3; a2, whose title changes, moves up into the place a1 left.
  const change: WikiPlanCardChange = { baseVersion: 4, version: null, categories: [], docs: [input('b3', 'b'), input('a1', 'b'), { ...input('a2', 'a'), title: 'renamed' }] as unknown as WikiPlanCardChange['docs'] };
  const view = wikiPlanCardChangeOf({ categories, docs } as unknown as Base, change);
  assert.deepEqual(view.docs.map((one) => [one.slug, one.number]), [['a2', '1.1'], ['b3', '2.3'], ['a1', '2.4']]);
  const pressed = change.docs.reduce((plan, next) => applyChange(plan, next as unknown as Doc, null), { categories, docs, newFields: [] } as unknown as Content);
  assert.deepEqual(pressed.docs.map((one) => one.slug), ['a2', 'a3', 'b1', 'b2', 'b3', 'a1']);
});
