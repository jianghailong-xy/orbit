import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerModelCatalog } from '@orbit/shared';
import { failureScopeModel, healthView, stepOnFailure, USAGE_LIMIT_COOLDOWN_MS, type AccountHealthFailure } from './account-health';
import { failureScopeOf } from './account-health.service';
import { routeSubagent, type RoutingHealthEntry, type SubagentProvider, type SubagentRoutingInput } from '../tasks/model-routing';
import { startingTiersAndEverySize } from '../test-support/starting-model-tiers';

/**
 * Claude Code's reply when one model's own allowance is spent (recorded 2026-12-04): a USAGE_LIMIT with scope `model`,
 * so it cools claude-fable-* on that account and leaves Opus and Sonnet routing. A plain USAGE_LIMIT is the whole
 * account's (account-health.ts failureScopeModel).
 */
const FABLE_LIMIT =
  "You've hit your Fable limit · resets Dec 9, 6am (Asia/Shanghai). Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.";
const SESSION_LIMIT = "You've hit your session limit · resets 6:20pm (Europe/Berlin)";
const FABLE = 'claude-fable-5-2';
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const NOW = new Date('2026-12-04T10:00:00.000Z');
const SUBJECT = 'runner:r1:claude:default';

const failure = (over: Partial<AccountHealthFailure>): AccountHealthFailure => ({
  sessionId: '00000000-0000-4000-8000-000000000001', kind: 'USAGE_LIMIT', admission: true, runnerOnline: true,
  model: FABLE, said: FABLE_LIMIT, ...over,
});

/** The live row a failure writes, as routing reads it. */
function routingEntryOf(f: AccountHealthFailure): RoutingHealthEntry | null {
  const scope = failureScopeModel(f);
  if (scope === null) return null;
  const row = stepOnFailure(null, f, NOW).next!;
  assert.equal(healthView(row, NOW), 'cooldown');
  return {
    state: 'cooldown', model: scope === '' ? null : scope, kind: row.kind, said: row.said ?? undefined,
    since: row.firstAt.getTime(), last: row.lastAt.getTime(), until: row.blockedUntil!.getTime(), trips: row.trips, subject: SUBJECT,
  };
}

const CATALOG: RunnerModelCatalog = {
  claude: [
    { value: FABLE, label: 'Fable 5.2', priority: 0 },
    { value: OPUS, label: 'Opus 5.5', priority: 1 },
    { value: SONNET, label: 'Sonnet 5.5', priority: 2 },
  ],
};

function route(health: RoutingHealthEntry[], over: Partial<SubagentRoutingInput> = {}) {
  const claude: SubagentProvider = {
    slug: 'claude', billing: 'subscription', inScope: true, credential: { kind: 'login', engine: 'claude' }, engines: [{ engine: 'claude' }],
    account: { quota: { utilization: 10, window: 'weekly' }, health },
  };
  const input: SubagentRoutingInput = {
    type: 'general', definitionName: 'general', caller: { size: 'L' }, definition: {}, optimizeFor: 'cost',
    parent: { engine: 'claude', provider: 'claude', model: OPUS, effort: 'high' },
    providers: [claude], blockedProviders: [], engines: { claude: { installed: true } },
    modelCatalog: CATALOG, runtimeDefaultModels: {}, modelTiers: startingTiersAndEverySize(OPUS), now: NOW.getTime(), ...over,
  };
  const d = routeSubagent(input);
  return { d, models: [d.model, ...d.fallbacks.map((f) => f.model)] };
}

test('a Fable limit is scoped to its model; a session limit stays the whole account\'s', () => {
  assert.equal(failureScopeModel(failure({ scope: 'model' })), FABLE);
  assert.equal(failureScopeModel(failure({ said: SESSION_LIMIT })), '');
  // No model named: nothing to cool rather than the whole account.
  assert.equal(failureScopeModel(failure({ scope: 'model', model: null })), null);
});

test('an older runner that sent no scope still scopes the Fable reply to the model, and only it', () => {
  assert.equal(failureScopeOf('USAGE_LIMIT', null, FABLE_LIMIT), 'model');
  assert.equal(failureScopeOf('USAGE_LIMIT', null, SESSION_LIMIT), null);
  assert.equal(failureScopeOf('USAGE_LIMIT', 'model', SESSION_LIMIT), 'model', 'the runner\'s scope wins');
  assert.equal(failureScopeOf('CAPACITY', null, FABLE_LIMIT), null);
});

test('a Fable limit blocks claude-fable-* on the account while Opus and Sonnet on it still route', () => {
  const entry = routingEntryOf(failure({ scope: failureScopeOf('USAGE_LIMIT', undefined, FABLE_LIMIT) }))!;
  assert.equal(entry.model, FABLE);
  assert.equal(entry.until - entry.last, USAGE_LIMIT_COOLDOWN_MS, 'the runner names no reset, so the blind back-off applies');
  const { d, models } = route([entry], { caller: { size: 'XL' } });
  assert.ok(!models.includes(FABLE), `Fable is out: ${JSON.stringify(models)}`);
  assert.ok(models.includes(OPUS) || models.includes(SONNET), `the account still routes: ${JSON.stringify(models)}`);
  assert.equal(d.provider, 'claude');
  assert.ok(d.candidates.find((c) => c.model === FABLE)?.reason?.includes(`${FABLE} is not available on this account`));
});

test('a session limit, unscoped, takes the whole account out', () => {
  const entry = routingEntryOf(failure({ said: SESSION_LIMIT, model: OPUS }))!;
  assert.equal(entry.model, null);
  const { models } = route([entry]);
  assert.ok(!models.includes(OPUS) && !models.includes(SONNET) && !models.includes(FABLE), JSON.stringify(models));
});
