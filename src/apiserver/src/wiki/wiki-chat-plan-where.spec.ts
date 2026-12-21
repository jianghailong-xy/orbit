import assert from 'node:assert/strict';
import { test } from 'node:test';

import { planCardSectionViews } from './wiki-chat-cards';
import type { PlanRow } from './wiki-docs';
import { wikiPlanCardChangeOf, type WikiPlanCardChange } from './wiki-plan';

/**
 * `planCardSectionViews` (wiki-chat-cards.ts; contract `chat.drafts.kinds.plan`): a plan card's Rewrites name each section
 * where the change puts it until a later version is confirmed. Two sections come in ahead of §1, so Transport, §3 of the
 * version the card was drafted on, is §5 of the change: the row read "§3" for it, its old place, before.
 */

type Base = Parameters<typeof wikiPlanCardChangeOf>[0];

const row = (key: string, title: string, covers = title) => ({ key, title, kind: 'concept', covers, length: 1000, sources: {}, extra: {} });
const input = (key: string, title: string, covers = title) => ({ key, title, kind: 'concept' as const, covers, length: 1000, sources: {} });
const doc = (sections: unknown[]) => ({
  category: 'c', slug: 'run', title: 'Run', question: 'q?', audience: ['Server'], scopeIn: [], scopeOut: [],
  lengthMin: 1000, lengthMax: 5000, protected: false, extra: {}, sections,
});
const categories = [{ key: 'c', title: 'C', question: 'q', forAgents: false, extra: {} }];

const base = { categories, docs: [doc([row('s1', 'Overview'), row('s2', 'States'), row('s3', 'Transport')])] } as unknown as Base;

const change: WikiPlanCardChange = {
  baseVersion: 4,
  version: null,
  categories: [],
  docs: [{
    category: 'c', slug: 'run', title: 'Run', question: 'q?', audience: ['Server'], scopeIn: [], scopeOut: [],
    length: { min: 1000, max: 5000 }, protected: false,
    sections: [input('s4', 'Phases'), input('s5', 'Turns'), input('s1', 'Overview'), input('s2', 'States'), input('s3', 'Transport', 'Transport, new model')],
  }] as unknown as WikiPlanCardChange['docs'],
};

const plan = (version: number, keys: string[]) =>
  ({ version, categories, docs: [{ ...doc(keys.map((key) => ({ key, title: `title ${key}` }))) }] }) as unknown as PlanRow;

const sections = [{ doc: 'run', key: 's4' }, { doc: 'run', key: 's3' }];

test('before the press, a section the change moves down is named by its new place', () => {
  const view = wikiPlanCardChangeOf(base, change);
  const where = planCardSectionViews(plan(4, ['s1', 's2', 's3']), view, sections);
  assert.deepEqual(where.map((one) => [one.where, one.title]), [['1.1 §1', 'Phases'], ['1.1 §5', 'Transport']]);
});

test('once a later version is confirmed, each section is named as that version numbers it', () => {
  const view = wikiPlanCardChangeOf(base, change);
  const where = planCardSectionViews(plan(5, ['s4', 's1', 's3']), view, sections);
  assert.deepEqual(where.map((one) => [one.where, one.title]), [['1.1 §1', 'title s4'], ['1.1 §3', 'title s3']]);
});
