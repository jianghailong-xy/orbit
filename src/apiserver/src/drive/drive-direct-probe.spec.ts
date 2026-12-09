/**
 * The integrity probe's reads as the bucket's owner (docs/drive-direct-s3-transfer-design.md §4.1; drive-direct.service.ts
 * `probe`), against a bucket in this process that answers as Ceph RGW 20.2.5 did on production on 2026-12-05.
 *
 * Production's direct URLs are signed by a user that is not the bucket's owner (design §9.5). RGW, which has no S3 Object
 * Ownership, makes the user whose key wrote an object its owner, and refuses the bucket's owner HEAD and GET on it unless
 * the PUT granted `bucket-owner-full-control`. The bucket here keeps that rule: an object whose PUT did not send
 * `x-amz-acl: bucket-owner-full-control` cannot be read with the store's own key. It also refuses, as a signature would,
 * a PUT whose headers are not exactly the ones its URL signed, and one with an `x-amz-*` header the URL did not sign; it
 * refuses a body that does not hash to the signed checksum, and a PUT signed `If-None-Match: *` to a key it holds.
 *
 * The real store, with two users of its own, is drive-direct-owner.pg.spec.ts.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import { test } from 'node:test';

import type { ConfigService } from '@nestjs/config';

import type { FilesService } from '../files/files.service';
import { S3DirectSigner, type DirectObject, type S3FileStore } from '../files/s3-file-store';
import { DriveDirectService } from './drive-direct.service';

interface Kept {
  body: Buffer;
  checksumSha256: string;
  grant?: string;
  /** Whether the PUT granted the bucket's owner full control: without it the owner reads nothing of it. */
  ownerMayRead: boolean;
}

interface BucketOptions {
  /** The bucket keeps a body that does not hash to the signed checksum. */
  acceptsBadDigest?: boolean;
  /** The owner's GET is refused even of an object it may read. */
  refusesOwnerGet?: boolean;
  /** The owner's GET answers bytes other than the ones kept. */
  ownerGetsOtherBytes?: boolean;
}

async function startBucket(t: { after: (fn: () => void) => void }, options: BucketOptions = {}) {
  const objects = new Map<string, Kept>();
  /** What each URL signed, by its signature: the headers its PUT must send, exactly. */
  const signed = new Map<string, Record<string, string>>();
  const answer = (res: http.ServerResponse, status: number, code?: string) => {
    res.writeHead(status, { 'content-type': 'application/xml' });
    res.end(code ? `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code></Error>` : '');
  };
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const url = new URL(req.url ?? '/', 'http://bucket');
      const key = decodeURIComponent(url.pathname).replace(/^\/bucket\//, '');
      const want = signed.get(url.searchParams.get('X-Amz-Signature') ?? '');
      if (!want) return answer(res, 403, 'AccessDenied');
      if (req.method === 'GET') {
        // A presigned GET, the signer's: it reads what it wrote.
        const kept = objects.get(key);
        if (!kept) return answer(res, 404, 'NoSuchKey');
        res.writeHead(200).end(kept.body);
        return;
      }
      const sent = Object.fromEntries(
        Object.entries(req.headers).filter(([name]) => name.startsWith('x-amz-') || name === 'if-none-match'),
      ) as Record<string, string>;
      if (Object.keys(sent).some((name) => !(name in want))) return answer(res, 403, 'AccessDenied');
      if (Object.entries(want).some(([name, value]) => sent[name] !== value) || Object.keys(sent).length !== Object.keys(want).length) {
        return answer(res, 403, 'SignatureDoesNotMatch');
      }
      const checksum = createHash('sha256').update(body).digest('base64');
      if (checksum !== want['x-amz-checksum-sha256'] && !options.acceptsBadDigest) return answer(res, 400, 'BadDigest');
      if (want['if-none-match'] === '*' && objects.has(key)) return answer(res, 412, 'PreconditionFailed');
      objects.set(key, {
        body,
        checksumSha256: Buffer.from(want['x-amz-checksum-sha256']!, 'base64').toString('hex'),
        ...(want['x-amz-meta-orbit-grant'] ? { grant: want['x-amz-meta-orbit-grant'] } : {}),
        ownerMayRead: want['x-amz-acl'] === 'bucket-owner-full-control',
      });
      answer(res, 200);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;

  /** The store's own requests, made with the bucket owner's key. */
  const owned = (key: string, method: string): Kept | null => {
    const kept = objects.get(key);
    if (!kept) return null;
    if (!kept.ownerMayRead) throw new Error(`S3 ${method} ${key} answered 403`);
    return kept;
  };
  const store = {
    headIncoming: async (key: string): Promise<DirectObject | null> => {
      const kept = owned(key, 'HEAD');
      return kept && { sizeBytes: kept.body.length, etag: '"e"', checksumSha256: kept.checksumSha256, ...(kept.grant ? { grant: kept.grant } : {}) };
    },
    readIncoming: async (key: string): Promise<Buffer | null> => {
      const kept = owned(key, 'GET');
      if (kept && options.refusesOwnerGet) throw new Error(`S3 GET ${key} answered 403 AccessDenied`);
      return kept && (options.ownerGetsOtherBytes ? Buffer.from('other bytes') : kept.body);
    },
    // DELETE is the bucket's own permission: the owner may delete what another user wrote.
    removeIncoming: async (key: string) => {
      objects.delete(key);
    },
    copySourceOf: (key: string) => `/bucket/${key}`,
  };

  /** A signer as production's, another user than the bucket's owner; `signsAcl: false` is one that signs no ACL. */
  const signer = ({ signsAcl }: { signsAcl: boolean }) => {
    const real = new S3DirectSigner({ endpoint, accessKeyId: 'signer', secretAccessKey: 'signer-secret' }, 'bucket', 'us-east-1');
    const note = (url: string, headers: Record<string, string>) => {
      signed.set(new URL(url).searchParams.get('X-Amz-Signature')!, headers);
    };
    return {
      presignPut: (...args: Parameters<S3DirectSigner['presignPut']>) => {
        const put = real.presignPut(...args);
        const headers = { ...put.headers };
        if (!signsAcl) delete headers['x-amz-acl'];
        note(put.url, headers);
        return { url: put.url, headers };
      },
      presignGet: (...args: Parameters<S3DirectSigner['presignGet']>) => {
        const url = real.presignGet(...args);
        note(url, {});
        return url;
      },
    };
  };
  return { objects, store, signer };
}

function probeOf(bucket: Awaited<ReturnType<typeof startBucket>>, signsAcl = true) {
  const files = { bucket: bucket.store as unknown as S3FileStore, directSigner: bucket.signer({ signsAcl }) as unknown as S3DirectSigner };
  const config = { get: () => 'probe-spec-secret' } as unknown as ConfigService;
  const service = new DriveDirectService(config, {} as never, files as unknown as FilesService, {} as never, {} as never);
  const warnings: string[] = [];
  (service as unknown as { logger: object }).logger = { log: () => {}, warn: (line: string) => warnings.push(line) };
  return { run: () => service.probe(), warnings };
}

test('the probe passes when the bucket owner reads, with HEAD in checksum mode and with GET, what the signer wrote', async (t) => {
  const bucket = await startBucket(t);
  const probe = probeOf(bucket);
  assert.equal(await probe.run(), true, probe.warnings.join('\n'));
  assert.deepEqual([...bucket.objects.keys()], [], 'the probe leaves nothing in the bucket');
});

test('the probe fails when the signer\'s PUT does not grant the bucket owner full control, and the owner is refused HEAD', async (t) => {
  const bucket = await startBucket(t);
  const probe = probeOf(bucket, false);
  assert.equal(await probe.run(), false);
  assert.equal(probe.warnings.length, 1);
  assert.match(probe.warnings[0]!, /the integrity probe failed: the bucket's owner could not HEAD the object a direct URL wrote: S3 HEAD incoming\/probe-[0-9a-f]+ answered 403/);
  assert.deepEqual([...bucket.objects.keys()], [], 'the owner deletes what it could not read');
});

test('the probe fails when the bucket owner may HEAD but not GET what the signer wrote', async (t) => {
  const bucket = await startBucket(t, { refusesOwnerGet: true });
  const probe = probeOf(bucket);
  assert.equal(await probe.run(), false);
  assert.match(probe.warnings[0]!, /the bucket's owner could not GET the object a direct URL wrote: S3 GET incoming\/probe-[0-9a-f]+ answered 403 AccessDenied/);
});

test('the probe fails when the bucket owner\'s GET answers other bytes than the signer wrote', async (t) => {
  const bucket = await startBucket(t, { ownerGetsOtherBytes: true });
  const probe = probeOf(bucket);
  assert.equal(await probe.run(), false);
  assert.match(probe.warnings[0]!, /the bucket's owner read other bytes than the ones a direct URL wrote/);
});

test('the probe still fails on a bucket that keeps a body with one byte changed', async (t) => {
  const bucket = await startBucket(t, { acceptsBadDigest: true });
  const probe = probeOf(bucket);
  assert.equal(await probe.run(), false);
  assert.match(probe.warnings[0]!, /the bucket accepted a body with one byte changed/);
});
