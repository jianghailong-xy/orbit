import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readDispatchRefusal } from './task-dispatch-refusal';

/**
 * The classification half of the dispatch-refusal record, without a database: which error lines
 * count as a SOURCE refusal.
 *
 * G6/G7's split (project-source-contract §10.1): WORKTREE_REQUIRED is the isolation
 * CONFIGURATION being wrong, CHECKOUT_FAILED is the machine failing to stand the checkout
 * (ENOSPC, a stale path, `git worktree add`). The second must never read as the first in the
 * task's record.
 */

test('a checkout failure on a resolved SOURCE is read as CHECKOUT_FAILED', () => {
  const read = readDispatchRefusal(
    'CHECKOUT_FAILED: `git worktree add` failed: fatal: could not create directory: No space left on device',
    { sourceState: 'PINNED' },
  );
  assert.deepEqual(read, {
    code: 'CHECKOUT_FAILED',
    reason: '`git worktree add` failed: fatal: could not create directory: No space left on device',
  });
});

test('a Legacy (UNBOUND) session’s checkout refusal is read — resolution codes are not', () => {
  // The Legacy path never reaches resolution, so an error that merely looks like a resolution
  // code is an engine's words and stays unread.
  assert.equal(
    readDispatchRefusal('BASE_REF_NOT_FOUND: some engine error that begins with a code', { sourceState: 'UNBOUND' }),
    null,
  );
  const env = readDispatchRefusal(
    'CHECKOUT_FAILED: the session’s checkout could not be restored from orbit/s-1: ENOSPC',
    { sourceState: 'UNBOUND' },
  );
  assert.equal(env?.code, 'CHECKOUT_FAILED');
});

test('an old runner’s WORKTREE_REQUIRED on a Legacy session classifies as CHECKOUT_FAILED', () => {
  // An UNBOUND session has no isolation gate to trip — a configuration that cannot isolate
  // degrades to shared instead of refusing — so WORKTREE_REQUIRED there is only ever an older
  // runner spelling the environmental failure.
  const read = readDispatchRefusal(
    'WORKTREE_REQUIRED: `git worktree add` failed: fatal: already exists',
    { sourceState: 'UNBOUND' },
  );
  assert.equal(read?.code, 'CHECKOUT_FAILED');
  // On a resolved SOURCE the same line keeps the runner's code: there it can be either cause,
  // and the pin's pairing (ENABLE_ISOLATION) is the honest one to keep.
  const pinned = readDispatchRefusal(
    'WORKTREE_REQUIRED: the workspace cannot take an isolated worktree on this base',
    { sourceState: 'PINNED' },
  );
  assert.equal(pinned?.code, 'WORKTREE_REQUIRED');
});

test('a line with no resolved SOURCE and no code shape is not a refusal', () => {
  assert.equal(readDispatchRefusal('claude exited with status 1', { sourceState: 'UNBOUND' }), null);
  assert.equal(readDispatchRefusal(null, { sourceState: 'PINNED' }), null);
});
