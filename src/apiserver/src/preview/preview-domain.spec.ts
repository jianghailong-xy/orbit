import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountPreviewHost, storedPreviewHost } from './preview-domain';

test('only enabled single-label Orbit routes get an alias for work accounts', (t) => {
  const app = 'p-3000-abc.orbitd.app';
  const cn = 'p-3000-abc.orbitd.cn';
  const previous = process.env.ORBIT_CN_PREVIEW_ENABLED;
  t.after(() => {
    if (previous === undefined) delete process.env.ORBIT_CN_PREVIEW_ENABLED;
    else process.env.ORBIT_CN_PREVIEW_ENABLED = previous;
  });
  process.env.ORBIT_CN_PREVIEW_ENABLED = 'false';
  assert.equal(accountPreviewHost(app, 'orbitd.work'), app);
  assert.equal(storedPreviewHost(cn), cn);
  process.env.ORBIT_CN_PREVIEW_ENABLED = 'true';
  assert.equal(accountPreviewHost(app, 'orbitd.work'), cn);
  assert.equal(storedPreviewHost(cn), app);
  for (const site of [null, 'orbitd.io', 'other']) assert.equal(accountPreviewHost(app, site), app);
  for (const host of ['a.b.orbitd.app', 'preview.invalid', 'orbitd.app', 'a.orbitd.app.evil']) {
    assert.equal(accountPreviewHost(host, 'orbitd.work'), host);
    const alias = host.replace('.app', '.cn');
    assert.equal(storedPreviewHost(alias), alias);
  }
});
