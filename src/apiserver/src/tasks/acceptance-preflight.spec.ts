import assert from 'node:assert/strict';
import test from 'node:test';

import {
  acceptancePreflightClaimFields,
  acceptancePreflightComment,
  missingNamesOf,
} from './acceptance-preflight';

test('the claim carries the acceptance command only when it starts a task run\'s first turn', () => {
  const task = { acceptanceCommand: 'cd x && env A=1 pnpm test', acceptanceExpectedExitCode: 0 };
  assert.deepEqual(acceptancePreflightClaimFields(task, false), { acceptanceCommand: 'cd x && env A=1 pnpm test' });
  assert.deepEqual(acceptancePreflightClaimFields(task, true), {});
  assert.deepEqual(acceptancePreflightClaimFields({ acceptanceCommand: 'go test', acceptanceExpectedExitCode: null }, false), {});
  assert.deepEqual(acceptancePreflightClaimFields({ acceptanceCommand: '  ', acceptanceExpectedExitCode: 0 }, false), {});
  assert.deepEqual(acceptancePreflightClaimFields(null, false), {});
});

test('the names a comment lists read back as written', () => {
  const body = acceptancePreflightComment('s1', ['pnpm', 'go'], 'pnpm test && `echo` go', 'runner-a');
  assert.deepEqual(missingNamesOf(body), ['pnpm', 'go']);
  assert.deepEqual(missingNamesOf('unrelated'), []);
});
