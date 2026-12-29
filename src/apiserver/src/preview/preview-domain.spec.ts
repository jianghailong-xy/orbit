import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountPreviewHost, storedPreviewHost } from './preview-domain';

test('work accounts get single-label Orbit aliases by default', () => {
  const app = 'p-3000-abc.orbitd.app';
  const cn = 'p-3000-abc.orbitd.cn';
  assert.equal(accountPreviewHost(app, 'orbitd.work'), cn);
  assert.equal(storedPreviewHost(cn), app);
  for (const site of [null, 'orbitd.io', 'other']) assert.equal(accountPreviewHost(app, site), app);
  for (const host of ['a.b.orbitd.app', 'preview.invalid', 'orbitd.app', 'a.orbitd.app.evil']) {
    assert.equal(accountPreviewHost(host, 'orbitd.work'), host);
    const alias = host.replace('.app', '.cn');
    assert.equal(storedPreviewHost(alias), alias);
  }
});
