import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunFailureKind, SESSION_FAILURE_CODE_CLASSES, SOURCE_REFUSAL_CLASSES } from '@orbit/shared';
import { sessionFailureCopyInput, type SessionFailureCopyRow } from '../common/session-failure-copy';
import { releaseFinishedTheWork, releaseWasFailure } from '../common/session-release';
import { RELEASE_SHAPES, releaseFactsOf, releaseFactsOfShape } from '../common/session-release-shapes.fixture';
import { settleAlert, SettleInput } from './settle-alert';

const AT = new Date('2026-11-21T00:00:00.000Z');

// The release facts as the writers store them (common/session-release.ts): a release that finished the work, one by
// a failure, one somebody asked for (a person ended the session), and a session still held.
const finishedWork = releaseFactsOf('finished work', AT);
const failedRelease = releaseFactsOf('failed', AT);
const endedByUser = releaseFactsOf('ended', AT);
const held = releaseFactsOf(null);

const base: SettleInput = {
  ...failedRelease,
  retryAt: null,
  completedAt: null,
  deletedAt: null,
  recapText: null,
};

/** A configured provider's label, as the only lookup the copy makes. */
const db = { modelProvider: { findUnique: async () => ({ label: 'Youdao' }) } } as never;
const alertOf = async (row: SessionFailureCopyRow, over: Partial<SettleInput> = {}) =>
  settleAlert({
    ...base,
    failure: await sessionFailureCopyInput(db, {
      provider: 'claude', engine: 'claude', assignedRunner: { name: 'mac', displayName: 'studio-mac' }, ...row,
    }),
    ...over,
  });

test('a run that succeeded on its own is announced', () => {
  assert.deepEqual(settleAlert({ ...base, ...finishedWork }), {
    kind: 'finished',
    body: 'Finished',
  });
});

test('a task_done session is announced even though the server filed it in Completed', () => {
  // endParked() sets completedAt as part of ending the session, so the most important
  // notification of all arrives on an already-filed row.
  const alert = settleAlert({
    ...base,
    ...finishedWork,
    completedAt: new Date(),
  });
  assert.equal(alert?.kind, 'finished');
});

// Per failure class, the failure card's title (docs/mocks/session-failure-cards), never the raw error.
const PER_CLASS: [string, SessionFailureCopyRow, string][] = [
  ['HARNESS', { failureCode: 'ENGINE_START_TIMEOUT' }, 'Failed · Orbit hit a problem'],
  ['PROVIDER_LIMIT', { failureKind: RunFailureKind.USAGE_LIMIT, error: "You've hit your session limit · resets 6:20pm" }, 'Failed · 5-hour limit reached'],
  ['PROVIDER_UNAVAILABLE', { failureKind: RunFailureKind.CAPACITY }, 'Failed · Provider unavailable'],
  ['AUTH, a sign-in', { failureKind: RunFailureKind.CREDENTIAL_REFUSED }, 'Failed · Sign in to Claude Code'],
  ['AUTH, an account', { failureKind: RunFailureKind.ACCOUNT_ACTION_REQUIRED }, 'Failed · Claude account needs attention'],
  ['SETUP', { failureCode: 'ENGINE_NOT_INSTALLED' }, "Failed · studio-mac isn't ready for this run"],
  ['REQUEST', { failureKind: RunFailureKind.REQUEST_REFUSED }, 'Failed · Claude refused this message'],
  ['TASK_CHECK', { failureCode: 'CHECK_MISMATCH' }, "Failed · The task's check failed"],
  ['no class', { failureCode: 'UNCLASSIFIED' }, 'This run failed'],
  ['a code this server does not know', { failureCode: 'SOMETHING_NEWER' }, 'This run failed'],
  ['an old row with no code', { error: 'something broke' }, 'This run failed'],
];
for (const [name, row, body] of PER_CLASS) {
  test(`a failure says its class: ${name}`, async () => {
    const alert = await alertOf({ error: 'the engine’s own words', ...row });
    assert.deepEqual(alert, { kind: 'failed', body });
    assert.ok(!alert!.body.includes('own words'));
  });
}

test('a project rule that stopped the run sends no Failed alert, with or without a recap', async () => {
  const gates = Object.entries({ ...SESSION_FAILURE_CODE_CLASSES, ...SOURCE_REFUSAL_CLASSES }).filter(([, cls]) => cls === 'POLICY_GATE');
  assert.ok(gates.length > 0);
  for (const [code] of gates) {
    assert.equal(await alertOf({ sourceRefusalCode: code, error: `${code}: the line lacks it` }), null, code);
    assert.equal(await alertOf({ failureCode: code }, { recapText: 'Waiting on the other task.' }), null, code);
  }
});

test('a replay of session 5NT9: the alert never quotes the agent, however the failure was recorded', async () => {
  // OpenCode reported the provider's 401 as a finished turn, and the runner stored the reply's last sentence as the error.
  const said = 'Shell escaping is painful through SSH, so I will write the script to a file first.';
  for (const [row, body] of [
    [{ failureCode: 'REASON_MISSING' }, 'Failed · Orbit hit a problem'],
    [{ failureCode: 'UNCLASSIFIED' }, 'This run failed'],
    [{}, 'This run failed'],
    [{ failureCode: 'UNCLASSIFIED', failureKind: RunFailureKind.CREDENTIAL_REFUSED, failureSaid: 'Unauthorized' }, 'Failed · Youdao account needs attention'],
  ] as [SessionFailureCopyRow, string][]) {
    const alert = await alertOf({ error: said, provider: 'youdao', engine: 'opencode', ...row });
    assert.equal(alert?.body, body);
    assert.ok(!alert!.body.includes('Shell escaping'));
  }
});

test('an armed retry is not an outcome', () => {
  assert.equal(settleAlert({ ...base, retryAt: new Date() }), null);
  assert.equal(settleAlert({ ...base, ...finishedWork, retryAt: new Date() }), null);
});

test('a trashed session is never announced', () => {
  assert.equal(settleAlert({ ...base, deletedAt: new Date() }), null);
  assert.equal(settleAlert({ ...base, ...finishedWork, deletedAt: new Date() }), null);
});

test('a failure its owner already filed is one they have seen', () => {
  assert.equal(settleAlert({ ...base, completedAt: new Date() }), null);
});

test("the user's own deliberate ends are not reported back to them", () => {
  // CANCELLED is the single terminal status every deliberate end settles to.
  assert.equal(settleAlert({ ...base, ...endedByUser }), null);
});

test('non-terminal statuses are not settlements', () => {
  // PENDING, RUNNING, AWAITING_INPUT and INTERRUPTED are all held.
  assert.equal(settleAlert({ ...base, ...held }), null);
});

// ── the body: recap first, the rules line when there is none ────────────────

test('a recap is what the alert says when there is one', () => {
  assert.deepEqual(
    settleAlert({
      ...base,
      ...finishedWork,
      recapText: 'Fixed the redirect; tests pass. Next: ship it.',
    }),
    { kind: 'finished', body: 'Fixed the redirect; tests pass. Next: ship it.' },
  );
});

test('without a recap the rules line is unchanged', () => {
  assert.deepEqual(settleAlert({ ...base, ...finishedWork }), {
    kind: 'finished',
    body: 'Finished',
  });
});

test('a recap longer than a notification carries is cut, not refused', () => {
  const long = 'x'.repeat(400);
  assert.deepEqual(settleAlert({ ...base, ...finishedWork, recapText: long }), {
    kind: 'finished',
    body: `${'x'.repeat(199)}…`,
  });
});

test('a failure with a recap still says what happened through the recap', async () => {
  // The recap knows the ending it was written for; the error line is what "Finished" cannot say
  // when a run dies, so the recap takes that slot too.
  const alert = await alertOf(
    { error: 'API Error: 529 overloaded_error' },
    { recapText: 'Ran out of provider capacity mid-migration; nothing was written.' },
  );
  assert.equal(alert?.kind, 'failed');
  assert.equal(alert?.body, 'Ran out of provider capacity mid-migration; nothing was written.');
});

test('an empty recap is not a recap, so the rules line still speaks', () => {
  assert.deepEqual(settleAlert({ ...base, ...finishedWork, recapText: '  \n ' }), {
    kind: 'finished',
    body: 'Finished',
  });
});

test('a recap never announces a settlement that is not worth one', () => {
  // Whether to interrupt is the rules' decision alone: a recap only changes what an alert that
  // was already going to be sent says.
  assert.equal(settleAlert({ ...base, ...endedByUser, recapText: 'Did things.' }), null);
  assert.equal(
    settleAlert({ ...base, retryAt: new Date(), recapText: 'Did things.' }),
    null,
  );
  assert.equal(
    settleAlert({ ...base, completedAt: new Date(), recapText: 'Did things.' }),
    null,
  );
});

// ── plan step 4.8 (decision D2): the alert reads the release, never the terminal status ──────────

test('every release shape: the alert reads the release the writers store, never the terminal status', () => {
  for (const filed of [false, true]) {
    for (const shape of RELEASE_SHAPES) {
      const facts = releaseFactsOfShape(shape, AT);
      const after = settleAlert({ ...base, ...facts, completedAt: filed ? AT : null })?.kind ?? null;
      const expected = !shape.released ? null
        : releaseFinishedTheWork(facts) ? 'finished'
        : releaseWasFailure(facts) && !filed ? 'failed'
        : null;
      assert.equal(after, expected, `${shape.name}${filed ? ' filed' : ''}`);
    }
  }
});
