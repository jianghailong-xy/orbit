import test from 'node:test';
import assert from 'node:assert/strict';
import { SandboxControl } from './sandbox-control';

const kindsOf = (sandbox: unknown) =>
  new SandboxControl({} as never, { enabled: true, lifecycle: { sandbox } } as never).kinds('owner');

test('the types Settings names are the ones this server has turned on', () => {
  assert.deepEqual(kindsOf({}), ['LINUX'], 'no android or windows section');
  assert.deepEqual(kindsOf({ windows: { enabled: false, error: 'bad image' }, android: { enabled: false } }), ['LINUX']);
  assert.deepEqual(kindsOf({ android: { enabled: true } }), ['LINUX', 'ANDROID']);
  assert.deepEqual(kindsOf({ android: { enabled: true }, windows: { enabled: true } }), ['LINUX', 'WINDOWS', 'ANDROID']);
});

test('macOS is named only to the account that may create one', () => {
  assert.deepEqual(kindsOf({ macos: { enabled: true, ownerAccountId: 'owner' } }), ['LINUX', 'MACOS']);
  assert.deepEqual(kindsOf({ macos: { enabled: true, ownerAccountId: 'another' }, windows: { enabled: true } }), ['LINUX', 'WINDOWS']);
  assert.deepEqual(kindsOf({ macos: { enabled: false, error: 'bad host' } }), ['LINUX']);
});
