import assert from 'node:assert/strict';
import test from 'node:test';

import { runningImage } from './sandbox-sweep';

const digest = 'sha256:68ecb629791cf3df178edeb8b9dd4b5254b988b6aacaaeb24f615e850eec8577';

test('a running notice names a digest-pinned image once', () => {
  assert.equal(runningImage(`10.66.0.3:30500/orbit-sandbox@${digest}`, digest), `10.66.0.3:30500/orbit-sandbox@${digest}`);
});

test('a running notice names a tagged image with the digest it resolved to', () => {
  assert.equal(runningImage('postgres:17', digest), `postgres:17 (${digest})`);
});

test('a running notice names an image with no digest by its reference alone', () => {
  assert.equal(runningImage('postgres:17', null), 'postgres:17');
});

test('a reference pinned to another digest still names the one that ran', () => {
  const other = 'sha256:' + '0'.repeat(64);
  assert.equal(runningImage(`orbit-sandbox@${other}`, digest), `orbit-sandbox@${other} (${digest})`);
});
