/**
 * What a Codex pool of ChatGPT accounts offers, and how a plan refusal is worded (codex-pool-models.ts;
 * incident 2026-12-13: a pool whose only account had fallen to the free plan was offered gpt-6.3-astra,
 * and the backend's raw refusal was all the person saw).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  accountModels,
  offeredModelsField,
  parseCodexModels,
  planModelRefusal,
  planModelRefusalMessage,
  poolOfferedModels,
  unwrapPoolPlanRefusalError,
} from './codex-pool-models';

const FREE = ['gpt-5.6-sol', 'gpt-5.6-mini'];
const PRO = ['gpt-6.3-astra', 'gpt-5.6-sol', 'gpt-5.6-mini'];
const free = { state: 'ACTIVE', plan: 'free', models: FREE, modelsPlan: 'free' };
const pro = { state: 'ACTIVE', plan: 'pro', models: PRO, modelsPlan: 'pro' };
const unread = { state: 'ACTIVE', plan: 'pro', models: null, modelsPlan: null };

test("a /codex/models answer's slugs, and none for an answer that lists nothing", () => {
  assert.deepEqual(
    parseCodexModels({ models: [{ slug: 'gpt-6.3-astra', visibility: 'list' }, { slug: 'gpt-5.6-sol' }, { slug: 'gpt-5.6-sol' }, { display_name: 'x' }] }),
    ['gpt-6.3-astra', 'gpt-5.6-sol'],
  );
  assert.equal(parseCodexModels({ models: [] }), null);
  assert.equal(parseCodexModels({ detail: 'Not Found' }), null);
  assert.equal(parseCodexModels(undefined), null);
});

test("an account's list counts only under the plan it was read under", () => {
  assert.deepEqual(accountModels(free), FREE);
  // A refresh rewrote the plan (pro → free): the list read under pro is unread for free.
  assert.equal(accountModels({ ...pro, plan: 'free' }), null);
  assert.equal(accountModels(unread), null);
});

test('a pool whose only account is on free does not offer gpt-6.3-astra; with a paid account it does again', () => {
  const onlyFree = poolOfferedModels([free], false);
  assert.deepEqual(onlyFree, FREE);
  assert.ok(!onlyFree!.includes('gpt-6.3-astra'));
  const withPro = poolOfferedModels([free, pro], false);
  assert.ok(withPro!.includes('gpt-6.3-astra'));
  assert.deepEqual(new Set(withPro), new Set([...FREE, ...PRO]));
  // A signed-out paid account runs nothing.
  assert.deepEqual(poolOfferedModels([free, { ...pro, state: 'SIGNED_OUT' }], false), FREE);
});

test('a pool whose lists were never read, or that has a key that can run, offers the runner catalogue (null)', () => {
  assert.equal(poolOfferedModels([unread], false), null);
  assert.equal(poolOfferedModels([], false), null);
  // One account read, another not: what the unread one runs is not known, so nothing is withheld.
  assert.equal(poolOfferedModels([free, unread], false), null);
  assert.equal(poolOfferedModels([free], true), null);
  assert.deepEqual(offeredModelsField(null), {});
  assert.deepEqual(offeredModelsField(FREE), { offeredModels: FREE });
});

test("the backend's plan refusal is told apart from every other 4xx", () => {
  const said = "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.";
  assert.deepEqual(planModelRefusal(400, { detail: said }), { model: 'gpt-6.3-astra' });
  assert.deepEqual(planModelRefusal(400, { error: { message: said, type: 'invalid_request_error' } }), { model: 'gpt-6.3-astra' });
  assert.deepEqual(planModelRefusal(400, { error: { message: 'no', code: 'model_not_supported' } }), { model: null });
  assert.equal(planModelRefusal(400, { error: { message: 'Invalid input', code: 'invalid_value' } }), null);
  assert.equal(planModelRefusal(429, { detail: said }), null);
  assert.equal(planModelRefusal(500, undefined), null);
});

test('the refusal says, in English, the account, its plan, the model, what the pool runs and what to do', () => {
  const message = planModelRefusalMessage(
    { email: 'me@example.invalid', accountId: 'd0db60ef-0000-4bcd' },
    'codex-pool',
    'free',
    'gpt-6.3-astra',
    FREE,
  );
  assert.equal(
    message,
    'The ChatGPT account me@example.invalid on "codex-pool" is on the free plan, which does not include gpt-6.3-astra.' +
      ' Models "codex-pool" can run: gpt-5.6-sol, gpt-5.6-mini.' +
      " Upgrade that account's plan, or sign in a paid ChatGPT account on the pool's page.",
  );
  // No email: the masked id, as every pool line names an account; an unknown list is left out.
  const masked = planModelRefusalMessage({ email: null, accountId: 'd0db60ef-0000-4bcd' }, 'P', null, 'm', null);
  assert.equal(masked, 'The ChatGPT account …4bcd on "P" is on a plan, which does not include m.' +
    " Upgrade that account's plan, or sign in a paid ChatGPT account on the pool's page.");
  assert.doesNotMatch(message + masked, /[㐀-鿿]/);
});

test('unwrapPoolPlanRefusalError extracts Orbit gateway plan-refusal text and ignores everything else', () => {
  const plain = 'The ChatGPT account badcompany29@gmx.com on "Codex Pool" is on the free plan, which does not include gpt-6.3-astra.';
  const raw = JSON.stringify({ error: { message: plain, type: 'orbit_gateway', param: null, code: 'orbit_pool_model_not_in_plan' } });
  assert.equal(unwrapPoolPlanRefusalError(raw), plain);
  assert.equal(
    unwrapPoolPlanRefusalError(JSON.stringify({ error: { message: 'signed out', type: 'orbit_gateway', code: 'orbit_pool_login_signed_out' } })),
    null,
  );
  assert.equal(unwrapPoolPlanRefusalError('not json'), null);
  assert.equal(unwrapPoolPlanRefusalError(null), null);
});
