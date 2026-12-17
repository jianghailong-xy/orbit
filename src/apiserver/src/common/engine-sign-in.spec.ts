/**
 * engineSignIn: whether an engine is signed in on its runner at all, over every account it reports. What runner_list,
 * a machine reference in a prompt and the sign-out push say of an engine; the top-level `auth` of the heartbeat and
 * the web API stays Default's own answer.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerEngineHealth } from '@orbit/shared';
import { engineSignIn } from './runner-engines';

type Auth = RunnerEngineHealth['auth'];
const AUTHS: Auth[] = ['yes', 'no', 'unknown'];

const entry = (own: Auth, others: Auth[]): Pick<RunnerEngineHealth, 'auth' | 'accounts'> => ({
  auth: own,
  accounts: [
    { id: 'default', home: '/Users/d/.claude', auth: own },
    ...others.map((auth, i) => ({ id: `aaaaaaa${i}`, home: `/Users/d/.orbit/claude/aaaaaaa${i}`, auth })),
  ],
});

test('any account signed in → yes; else any that may be → unknown; else no', () => {
  for (const own of AUTHS) {
    for (const other of AUTHS) {
      const answers = [own, other];
      const expected: Auth = answers.includes('yes') ? 'yes' : answers.includes('unknown') ? 'unknown' : 'no';
      assert.equal(engineSignIn(entry(own, [other])), expected, `Default ${own}, Account 4 ${other}`);
    }
  }
  // Three accounts: one signed in is enough, whatever the rest say.
  assert.equal(engineSignIn(entry('no', ['no', 'yes'])), 'yes');
  assert.equal(engineSignIn(entry('no', ['no', 'unknown'])), 'unknown');
  assert.equal(engineSignIn(entry('no', ['no', 'no'])), 'no');
});

test('an engine that reports no accounts is its own auth, as before accounts', () => {
  for (const auth of AUTHS) {
    assert.equal(engineSignIn({ auth }), auth);
    assert.equal(engineSignIn({ auth, accounts: [] }), auth);
  }
});
