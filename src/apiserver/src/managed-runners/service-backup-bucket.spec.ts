import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { S3ServiceBackupBucket, serviceBackupConfig } from './service-backup-bucket';

const SHA = 'ab'.repeat(32);
const ENV: Record<string, string> = {
  ORBIT_SERVICE_BACKUP_S3_ENDPOINT: 'https://storage.example.invalid',
  ORBIT_SERVICE_BACKUP_S3_BUCKET: 'copies',
  ORBIT_SERVICE_BACKUP_S3_REGION: 'auto',
  ORBIT_SERVICE_BACKUP_S3_ACCESS_KEY_ID: 'id',
  ORBIT_SERVICE_BACKUP_S3_SECRET_ACCESS_KEY: 'the-secret',
};

const CONFIG = serviceBackupConfig((name) => ENV[name], assert.fail)!;

test('backups are off with no setting, and with some of them, which is said by name and never by value', () => {
  assert.equal(CONFIG.bucket, 'copies');
  assert.equal(serviceBackupConfig(() => undefined, assert.fail), null);
  assert.equal(serviceBackupConfig(() => ' ', assert.fail), null);
  const said: string[] = [];
  const without = (left: string, instead = '') =>
    serviceBackupConfig((name) => (name.endsWith(left) ? instead : ENV[name]), (line) => said.push(line));
  assert.equal(without('_REGION'), null);
  assert.equal(without('_KEY'), null);
  assert.equal(without('_ENDPOINT', 'storage'), null);
  assert.deepEqual(said, [
    'App backups are off: ORBIT_SERVICE_BACKUP_S3_REGION is not set, and the others are.',
    'App backups are off: ORBIT_SERVICE_BACKUP_S3_SECRET_ACCESS_KEY is not set, and the others are.',
    'App backups are off: ORBIT_SERVICE_BACKUP_S3_ENDPOINT is not a URL.',
  ]);
});

test('an upload is signed for its bytes, its length and an empty place, and holds no secret', () => {
  const bucket = new S3ServiceBackupBucket(CONFIG);
  const put = bucket.signPut(`apps/set/data/ab/${SHA}`, 1234, SHA);
  const url = new URL(put.url);
  assert.equal(url.pathname, `/copies/apps/set/data/ab/${SHA}`);
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host;if-none-match;x-amz-checksum-sha256');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
  assert.deepEqual(put.headers, { 'x-amz-checksum-sha256': Buffer.from(SHA, 'hex').toString('base64'), 'if-none-match': '*' });
  assert.ok(!JSON.stringify(put).includes('the-secret'));
  // Another length, or another method, is another signature.
  const signature = (signed: string) => new URL(signed).searchParams.get('X-Amz-Signature');
  assert.notEqual(signature(put.url), signature(bucket.signPut(`apps/set/data/ab/${SHA}`, 1235, SHA).url));
  assert.notEqual(signature(bucket.signGet('GET', 'x').url), signature(bucket.signGet('HEAD', 'x').url));
});

test('a list reads every page, and a delete the lock refuses is no error', async (t) => {
  const seen: string[] = [];
  let status = 204;
  const server = createServer((request: IncomingMessage, response) => {
    const url = new URL(request.url!, 'http://localhost');
    seen.push(`${request.method} ${url.pathname} ${url.searchParams.get('prefix') ?? ''} ${url.searchParams.get('continuation-token') ?? ''}`.trim());
    if (request.method === 'DELETE') return void response.writeHead(status).end();
    const more = !url.searchParams.has('continuation-token');
    response.end(`<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? '<NextContinuationToken>next/=</NextContinuationToken>' : ''}`
      + `<Contents><Key>apps/set/data/${more ? 'a' : 'b'}</Key><Size>${more ? 1 : 2}</Size></Contents></ListBucketResult>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const bucket = new S3ServiceBackupBucket({ ...CONFIG, endpoint });
  assert.deepEqual(await bucket.list('apps/set/'), [{ key: 'apps/set/data/a', size: 1 }, { key: 'apps/set/data/b', size: 2 }]);
  assert.deepEqual(seen, ['GET /copies apps/set/', 'GET /copies apps/set/ next/=']);
  assert.equal(await bucket.remove('apps/set/data/a'), true);
  status = 409;
  assert.equal(await bucket.remove('apps/set/data/a'), false);
  status = 500;
  await assert.rejects(() => bucket.remove('apps/set/data/a'), /answered 500/);
  server.closeAllConnections();
  server.close();
  await assert.rejects(() => bucket.list('apps/'), (error: Error) => /could not be reached/.test(error.message) && !error.message.includes('X-Amz'));
});
