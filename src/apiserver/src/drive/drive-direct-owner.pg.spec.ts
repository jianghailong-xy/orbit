/**
 * Direct PUTs by one user, read by another (docs/drive-direct-s3-transfer-design.md §4.1, §9.5): a real S3 store with two
 * users, the bucket's owner, whose key the store's own requests use (FilesService's S3FileStore: the confirm's HEAD, the
 * door's reads, the sweep and the probe's reads), and a separate signer, whose key signs the direct URLs (S3DirectSigner).
 * The bucket's policy gives the signer what production's gives `orbit-drive-direct`: PutObject and GetObject under
 * `incoming/` and `files/`, nothing else.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-direct-owner.pg.spec.ts      VersityGW, on Docker
 *   ORBIT_DIRECT_OWNER_KEYS=<file> node --test build/drive/drive-direct-owner.pg.spec.js   a store of your own
 *
 * The file (0600, never printed) names a bucket that exists, owned by the first user and holding nothing:
 * ENDPOINT, BUCKET, REGION, OWNER_ACCESS_KEY_ID, OWNER_SECRET_ACCESS_KEY, SIGNER_ACCESS_KEY_ID,
 * SIGNER_SECRET_ACCESS_KEY, SIGNER_PRINCIPAL (the policy's name for the signer: `arn:aws:iam:::user/<uid>` on RGW) and
 * OWNERSHIP=enforced when the store refuses the bucket's owner an object another user wrote without a grant, as Ceph RGW
 * does (it has no S3 Object Ownership). On such a store a signer that signs no `x-amz-acl` must fail the probe.
 *
 * VersityGW 1.10 has users (`--iam-dir`) and bucket policies, so the two users are real there, and it takes the signed
 * ACL. It does not keep an object's owner apart from the bucket's: its owner reads what the signer wrote with or without
 * the grant, even under ObjectWriter ownership. So on VersityGW the case without the ACL shows only that, and the store
 * that refuses is held to it by the walk on RGW and, in this process, by drive-direct-probe.spec.ts. As in
 * drive-direct.pg.spec.ts, VersityGW sits behind a front that answers a conditional PUT to a key that exists in RGW's order.
 *
 *   (1) a signer's PUT with the grant's headers, to a key under incoming/ and to a chunk's own name: the owner's HEAD
 *       in checksum mode returns the checksum and the grant, and the owner's GET the bytes;
 *   (2) a body with one byte changed through the signer's URL: 400 BadDigest, and nothing for the owner to find;
 *   (3) the integrity probe passes, signed by the signer and read by the owner, and leaves nothing;
 *   (4) a signer that signs no ACL: on a store that keeps ownership the owner is refused HEAD and GET (403) and the probe
 *       fails, naming the owner's HEAD; elsewhere the owner reads it and the probe passes.
 *
 *   (6) the owner deletes every key the run wrote, and the bucket is empty again.
 *
 * Not destructive: it writes only keys of its own run, and deletes them, as the bucket's owner, at the end.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';

import type { ConfigService } from '@nestjs/config';

import type { S3FilesConfig } from '../files/file-store';
import type { FilesService } from '../files/files.service';
import { S3DirectSigner, S3FileStore, sigV4Encode, sigV4PresignedQuery, type PresignedPut } from '../files/s3-file-store';
import { DriveDirectService } from './drive-direct.service';

const KEYS = process.env.ORBIT_DIRECT_OWNER_KEYS;
const RUN = randomUUID().slice(0, 8);
const VERSITYGW = 'versity/versitygw:v1.10.0';
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

interface TwoUsers {
  /** The store as FilesService has it: the bucket owner's key. */
  owner: S3FilesConfig;
  signer: { endpoint: string; accessKeyId: string; secretAccessKey: string };
  signerPrincipal: string;
  ownershipEnforced: boolean;
}

function fromKeysFile(file: string): TwoUsers {
  const values = Object.fromEntries(
    readFileSync(file, 'utf8').split('\n').map((line) => /^([A-Z_]+)=(.*)$/.exec(line.trim())).filter((m) => m !== null).map((m) => [m[1]!, m[2]!]),
  );
  const need = (name: string) => values[name] ?? assert.fail(`${file} names no ${name}`);
  const endpoint = need('ENDPOINT');
  return {
    owner: { endpoint, bucket: need('BUCKET'), region: values.REGION ?? 'default', accessKeyId: need('OWNER_ACCESS_KEY_ID'), secretAccessKey: need('OWNER_SECRET_ACCESS_KEY') },
    signer: { endpoint, accessKeyId: need('SIGNER_ACCESS_KEY_ID'), secretAccessKey: need('SIGNER_SECRET_ACCESS_KEY') },
    signerPrincipal: need('SIGNER_PRINCIPAL'),
    ownershipEnforced: values.OWNERSHIP === 'enforced',
  };
}

/** VersityGW on Docker with two users of role `user` and a bucket the first owns; removed when the test ends. */
async function startVersityGw(after: (fn: () => void) => void): Promise<TwoUsers> {
  const name = `orbit-direct-owner-${RUN}`;
  const root = { access: `root${RUN}`, secret: randomBytes(16).toString('hex') };
  const owner = { access: `owner${RUN}`, secret: randomBytes(16).toString('hex') };
  const signer = { access: `signer${RUN}`, secret: randomBytes(16).toString('hex') };
  const bucket = `orbit-direct-owner-${RUN}`;
  execFileSync('docker', [
    'run', '-d', '--rm', '--name', name, '-p', '127.0.0.1::7070', '--tmpfs', '/data', '--tmpfs', '/iam',
    VERSITYGW, '--access', root.access, '--secret', root.secret, '--iam-dir', '/iam', 'posix', '/data',
  ], { stdio: ['ignore', 'ignore', 'inherit'] });
  after(() => {
    try {
      execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    } catch {
      // Already gone.
    }
  });
  const admin = (...args: string[]) =>
    execFileSync('docker', ['exec', name, 'versitygw', 'admin', '-a', root.access, '-s', root.secret, '--er', 'http://127.0.0.1:7070', ...args], { stdio: 'ignore' });
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      admin('create-user', '-a', owner.access, '-s', owner.secret, '-r', 'user');
      break;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(250);
    }
  }
  admin('create-user', '-a', signer.access, '-s', signer.secret, '-r', 'user');
  admin('create-bucket', '--owner', owner.access, '--bucket', bucket);
  const port = execFileSync('docker', ['port', name, '7070/tcp'], { encoding: 'utf8' }).split('\n')[0]!.split(':').pop();
  const endpoint = `http://127.0.0.1:${port}`;
  return {
    owner: { endpoint, bucket, region: 'us-east-1', accessKeyId: owner.access, secretAccessKey: owner.secret },
    signer: { endpoint, accessKeyId: signer.access, secretAccessKey: signer.secret },
    signerPrincipal: signer.access,
    ownershipEnforced: false,
  };
}

/** The store's own signed request, as S3FileStore makes it. */
type Send = (
  method: string,
  key: string,
  upload?: { body: Readable; sizeBytes: number; sha256: string },
  headers?: Record<string, string>,
  query?: Record<string, string>,
) => Promise<http.IncomingMessage>;

/**
 * The bucket as RGW answers a PUT signed `If-None-Match: *` to a key that exists, a front before VersityGW (see
 * drive-direct.pg.spec.ts): 400 BadDigest when the body does not match its checksum, 412 only when it does. Every other
 * request goes on as it came, its signature with it.
 */
async function startFront(after: (fn: () => void) => void, target: URL, bucket: string, holds: (key: string) => Promise<boolean>): Promise<string> {
  const server = http.createServer((req, res) => {
    const failed = () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    };
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(part as Buffer);
      const body = Buffer.concat(parts);
      const key = decodeURIComponent(new URL(req.url ?? '/', 'http://front').pathname).slice(bucket.length + 2);
      if (req.method === 'PUT' && req.headers['if-none-match'] === '*' && (await holds(key))) {
        const matches = createHash('sha256').update(body).digest('base64') === req.headers['x-amz-checksum-sha256'];
        res.writeHead(matches ? 412 : 400, { 'content-type': 'application/xml' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${matches ? 'PreconditionFailed' : 'BadDigest'}</Code></Error>`);
        return;
      }
      const onward = http.request({ hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      onward.on('error', failed);
      onward.end(body);
    })().catch(failed);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  after(() => server.close());
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
}

/** A signer as S3DirectSigner, but whose PUTs sign no `x-amz-acl`: what direct URLs were before the fix. */
function signerWithoutAcl(endpoint: string, bucket: string, region: string, keys: { accessKeyId: string; secretAccessKey: string }) {
  const real = new S3DirectSigner({ endpoint, ...keys }, bucket, region);
  const at = new URL(endpoint);
  return {
    presignPut(key: string, sizeBytes: number, sum: string, expiresSeconds: number, createAs?: string): PresignedPut {
      const { 'x-amz-acl': acl, ...headers } = real.presignPut(key, sizeBytes, sum, expiresSeconds, createAs).headers;
      assert.equal(acl, 'bucket-owner-full-control');
      const requestPath = `/${[bucket, ...key.split('/')].map(sigV4Encode).join('/')}`;
      const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      const query = sigV4PresignedQuery(
        { method: 'PUT', path: requestPath, headers: { host: at.host, ...headers, 'content-length': String(sizeBytes) } },
        { ...keys, region, service: 's3' },
        amzDate,
        expiresSeconds,
      );
      return { url: `${at.protocol}//${at.host}${requestPath}?${query}`, headers };
    },
    presignGet: (key: string, expiresSeconds: number) => real.presignGet(key, expiresSeconds),
  };
}

async function put(target: PresignedPut, body: Buffer): Promise<{ status: number; code: string }> {
  const response = await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(body) });
  const text = await response.text();
  return { status: response.status, code: /<Code>([^<]*)<\/Code>/.exec(text)?.[1] ?? '' };
}

test('Drive: direct PUTs signed by one user are read by the bucket owner, and the probe proves it', {
  skip: !KEYS && !process.env.COORDINATOR_PG_URL ? 'needs Docker (run under scripts/run-pg-spec.sh) or ORBIT_DIRECT_OWNER_KEYS' : false,
  concurrency: 1, timeout: 300_000,
}, async (t) => {
  const users = KEYS ? fromKeysFile(KEYS) : await startVersityGw((fn) => t.after(fn));
  const store = new S3FileStore(users.owner);
  const send = (store as unknown as { send: Send }).send.bind(store);
  t.diagnostic(`store ${KEYS ? 'from ORBIT_DIRECT_OWNER_KEYS' : VERSITYGW}, bucket ${users.owner.bucket}; ownership ${users.ownershipEnforced ? 'enforced' : 'not enforced'}`);
  assert.notEqual(users.signer.accessKeyId, users.owner.accessKeyId, 'two users');

  // Production's policy, set by the owner: the signer may put and get under incoming/ and files/, and nothing else.
  const policy = Buffer.from(JSON.stringify({
    Version: '2012-10-17',
    Statement: [{
      Sid: 'DriveDirectSigner', Effect: 'Allow', Principal: { AWS: [users.signerPrincipal] },
      Action: ['s3:PutObject', 's3:GetObject'],
      Resource: [`arn:aws:s3:::${users.owner.bucket}/incoming/*`, `arn:aws:s3:::${users.owner.bucket}/files/*`],
    }],
  }));
  const setPolicy = await send('PUT', '', { body: Readable.from([policy]), sizeBytes: policy.length, sha256: sha256(policy) }, {}, { policy: '' });
  setPolicy.resume();
  assert.ok(setPolicy.statusCode === 200 || setPolicy.statusCode === 204, `the owner set the bucket policy (${setPolicy.statusCode})`);

  const holds = async (key: string) => {
    const response = await send('HEAD', key);
    response.resume();
    return response.statusCode === 200;
  };
  const directEndpoint = KEYS ? users.signer.endpoint : await startFront((fn) => t.after(fn), new URL(users.owner.endpoint), users.owner.bucket, holds);
  const signer = new S3DirectSigner({ ...users.signer, endpoint: directEndpoint }, users.owner.bucket, users.owner.region);
  const withoutAcl = signerWithoutAcl(directEndpoint, users.owner.bucket, users.owner.region, users.signer);

  const written: string[] = [];
  const removeWritten = async (): Promise<number[]> => {
    const answers: number[] = [];
    for (const key of written.splice(0)) {
      const response = await send('DELETE', key);
      response.resume();
      answers.push(response.statusCode ?? 0);
    }
    return answers;
  };
  // Should a subtest fail before (6); on VersityGW the container may be gone by then.
  t.after(() => removeWritten().catch(() => undefined));
  const probeWith = async (directSigner: unknown) => {
    const files = { bucket: store, directSigner };
    const config = { get: () => `owner-spec-${RUN}` } as unknown as ConfigService;
    const service = new DriveDirectService(config, {} as never, files as unknown as FilesService, {} as never, {} as never);
    const warnings: string[] = [];
    (service as unknown as { logger: object }).logger = { log: () => {}, warn: (line: string) => warnings.push(line) };
    return { passed: await service.probe(), warnings };
  };

  await t.test('(1) the signer writes with the grant\'s headers; the owner HEADs in checksum mode and GETs it: 200', async () => {
    const body = randomBytes(64 * 1024 + 7);
    const sum = sha256(body);
    const incoming = `incoming/owner-spec-${RUN}`;
    written.push(incoming, store.keyOf(sum));
    const grant = randomBytes(48).toString('hex');
    const toIncoming = signer.presignPut(incoming, body.length, sum, 60);
    const toName = signer.presignPut(store.keyOf(sum), body.length, sum, 60, grant);
    assert.equal(toIncoming.headers['x-amz-acl'], 'bucket-owner-full-control');
    assert.equal(toName.headers['x-amz-acl'], 'bucket-owner-full-control');
    assert.deepEqual(await put(toIncoming, body), { status: 200, code: '' }, 'signer PUT to incoming/');
    assert.deepEqual(await put(toName, body), { status: 200, code: '' }, 'signer PUT to the chunk\'s name');

    const head = await store.headIncoming(incoming);
    assert.deepEqual({ size: head?.sizeBytes, checksum: head?.checksumSha256 }, { size: body.length, checksum: sum });
    assert.ok((await store.readIncoming(incoming))?.equals(body), 'the owner\'s GET of incoming/ returns the bytes');
    const atName = await store.headFile(sum);
    assert.deepEqual({ size: atName?.sizeBytes, checksum: atName?.checksumSha256, grant: atName?.grant }, { size: body.length, checksum: sum, grant });
    const read = await store.open(sum);
    const parts: Buffer[] = [];
    for await (const part of read!) parts.push(part as Buffer);
    assert.ok(Buffer.concat(parts).equals(body), 'the owner\'s GET of the name returns the bytes');
    t.diagnostic('signer PUT incoming/ 200, files/ 200; owner HEAD (checksum mode) 200 with the checksum and the grant; owner GET 200 with the bytes, both keys');
  });

  await t.test('(2) a body with one byte changed is refused, 400 BadDigest, and the owner finds nothing', async () => {
    const body = randomBytes(4096);
    const changed = Buffer.from(body);
    changed[2048] ^= 1;
    const key = `incoming/owner-spec-changed-${RUN}`;
    written.push(key);
    assert.deepEqual(await put(signer.presignPut(key, body.length, sha256(body), 60, randomBytes(48).toString('hex')), changed), { status: 400, code: 'BadDigest' });
    assert.equal(await store.headIncoming(key), null);
    t.diagnostic('one byte changed: 400 BadDigest; owner HEAD 404');
  });

  await t.test('(3) the integrity probe passes: the signer writes, the owner reads', async () => {
    const probe = await probeWith(signer);
    assert.equal(probe.passed, true, probe.warnings.join('\n'));
    t.diagnostic('probe with the ACL signed: passed');
  });

  await t.test(`(4) a signer that signs no ACL: ${users.ownershipEnforced ? 'the owner is refused, and the probe fails' : 'this store lets the owner read it anyway'}`, async () => {
    const body = randomBytes(4096);
    const key = `incoming/owner-spec-noacl-${RUN}`;
    written.push(key);
    const target = withoutAcl.presignPut(key, body.length, sha256(body), 60);
    assert.equal(target.headers['x-amz-acl'], undefined);
    assert.equal(new URL(target.url).searchParams.get('X-Amz-SignedHeaders')?.includes('x-amz-acl'), false);
    assert.deepEqual(await put(target, body), { status: 200, code: '' }, 'signer PUT without the ACL');
    const head = await send('HEAD', key, undefined, { 'x-amz-checksum-mode': 'ENABLED' });
    head.resume();
    const get = await send('GET', key);
    get.resume();
    const probe = await probeWith(withoutAcl);
    t.diagnostic(`without the ACL: owner HEAD ${head.statusCode}, owner GET ${get.statusCode}; probe ${probe.passed ? 'passed' : `failed: ${probe.warnings.join(' ')}`}`);
    if (users.ownershipEnforced) {
      assert.deepEqual([head.statusCode, get.statusCode], [403, 403]);
      assert.equal(probe.passed, false);
      assert.match(probe.warnings.join('\n'), /the bucket's owner could not HEAD the object a direct URL wrote: S3 HEAD incoming\/probe-[0-9a-f]+ answered 403/);
    } else {
      assert.deepEqual([head.statusCode, get.statusCode], [200, 200]);
      assert.equal(probe.passed, true, probe.warnings.join('\n'));
    }
  });

  await t.test('(5) the probe left nothing under incoming/', async () => {
    const listing = await send('GET', '', undefined, {}, { 'list-type': '2', prefix: 'incoming/probe-' });
    let text = '';
    for await (const part of listing) text += String(part);
    assert.equal(listing.statusCode, 200);
    assert.deepEqual([...text.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1]), []);
  });

  await t.test('(6) the owner deletes what this run wrote, the object without the ACL among it', async () => {
    const answers = await removeWritten();
    assert.ok(answers.every((status) => status === 204 || status === 200), `DELETE answered ${answers.join(', ')}`);
    const listing = await send('GET', '', undefined, {}, { 'list-type': '2' });
    let text = '';
    for await (const part of listing) text += String(part);
    assert.deepEqual([...text.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1]), [], 'the bucket is empty');
    t.diagnostic(`owner DELETE ${answers.join(', ')}; the bucket is empty`);
  });
});
