/**
 * Direct chunk transfer (docs/drive-direct-s3-transfer-design.md §3.1, §3.2, §4.1; drive/drive-direct.service.ts,
 * drive/runner-drive.controller.ts, files/s3-file-store.ts), through the production apiserver (`node build/main.js`, every
 * guard and pipe) over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, and a real S3-compatible
 * server, VersityGW (test-support/s3-test-server.ts):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-direct.pg.spec.ts
 *
 * VersityGW 1.10.0 treats the presigned PUT as Ceph RGW 20.2.5 did in the step-2 spike: with `x-amz-checksum-sha256` and
 * `x-amz-sdk-checksum-algorithm` signed, a changed body answers 400 BadDigest and stores nothing, and HEAD with
 * `x-amz-checksum-mode: ENABLED` returns the checksum it computed; an object PUT without them has none. It has one
 * account, so the signing user of design §4.2 is the store's own key pair here.
 *
 * Three apiservers on the one database and bucket, with one JWT secret so a grant of one is a grant of all:
 *   direct  ORBIT_DRIVE_S3_DIRECT_ENDPOINT is the bucket's endpoint;
 *   unset   no direct endpoint: what every deployment is before it sets one;
 *   broken  the direct endpoint is a server that answers 200 to anything, a store that checks no body.
 *
 *   (1) the probe passes on `direct`, says so in the log and in /metrics, and leaves nothing under incoming/;
 *   (2) every commit — a new file, an overwrite making a version, an append, a retried commit, a batch — lands and reads
 *       back byte for byte with its chunks sent through the door (on `unset`) and sent direct (on `direct`);
 *   (3) a grant answers HELD for content the account holds and writes the staging row, DOOR under 1 MiB, DIRECT
 *       otherwise, with a URL at the direct endpoint for incoming/<grantId>; it stamps nothing on file_blob, and says
 *       nothing of what another account holds;
 *   (4) the §3.1 attack: account B takes a grant for a sha256 of A's, sends nothing and confirms: RESEND, no staging row,
 *       and B reads the chunk by no route; a grant forged, or moved to another chunk, staging or account, is refused;
 *   (5) a body with one byte changed is refused by the bucket, 400 BadDigest, and its confirm answers RESEND; so is a
 *       body of another length;
 *   (6) an object at the grant's key for which the bucket returns no checksum is not kept: RESEND, and it is removed;
 *   (7) quota: a grant whose batch would not fit is refused 507 though each chunk alone fits; a confirm is refused 507
 *       when the room went between grant and confirm;
 *   (8) a confirm repeated answers KEPT again, with one blob, one row and the incoming object gone; the same content
 *       confirmed by a second account is not copied over the object already kept;
 *   (9) a read with `X-Orbit-Direct: 1` answers 307, `Cache-Control: no-store`, to a presigned GET that serves the bytes
 *       and a Range of them; without the header, for bytes deleted, and for another account it answers as before;
 *  (10) `unset`: every grant of new content is DOOR, a read with the header streams, and no probe runs;
 *  (11) `broken`: the probe fails, says so in the log and in /metrics, every grant is DOOR, reads stream, and a confirm
 *       of a grant `direct` gave answers RESEND;
 *  (12) a probe that passed and then fails turns direct off in the same process.
 *
 * Not destructive: every row belongs to accounts this run creates, in a bucket of its own.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';

import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { FilesService } from '../files/files.service';
import { S3FileStore } from '../files/s3-file-store';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { startS3 } from '../test-support/s3-test-server';
import { DRIVE_CHUNK_GRANT_INVALID, DRIVE_DIRECT_MIN_BYTES, DriveDirectService } from './drive-direct.service';
import { renderDriveDirectMetrics, resetDriveDirectMetrics } from './drive-direct-metrics';
import { DRIVE_STORAGE_FULL } from './drive-quota.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** A chunk large enough to go direct, of content no other chunk of this run has. */
const big = (extra = 0) => randomBytes(DRIVE_DIRECT_MIN_BYTES + 17 + extra);

interface Answer {
  status: number;
  body: Buffer;
  headers: http.IncomingHttpHeaders;
}

/** One request to any URL with a raw body or none, answered with its raw bytes; redirects are not followed. */
function request(method: string, url: string, headers: Record<string, string> = {}, body?: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, agent: false, headers: { ...headers, ...(body ? { 'content-length': String(body.length) } : {}) } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (part: Buffer) => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts), headers: res.headers }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const ok = (reply: Reply, what: string): Reply => {
  assert.ok(reply.status >= 200 && reply.status < 300, `${what} answered ${reply.status}: ${reply.text}`);
  return reply;
};
const refused = (reply: Reply, status: number, code: string, what: string) => {
  assert.equal(reply.status, status, `${what}: ${reply.text}`);
  assert.equal(reply.json?.code, code, `${what}: ${reply.text}`);
};

interface Chunk {
  idx: number;
  sha256: string;
  size: number;
}
interface Grant {
  idx: number;
  status: 'HELD' | 'DOOR' | 'DIRECT';
  grantId?: string;
  url?: string;
  headers?: Record<string, string>;
  expiresAt?: string;
}

test('Drive: direct chunk transfer — grants, confirms, the read redirect and the integrity probe', {
  skip: !URL_, concurrency: 1, timeout: 900_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  try {
    await verifyCoordinatorPgIdentity(sql);
  } finally {
    await sql.end();
  }
  const db: PrismaClient = prismaClientFor(url);
  t.after(() => db.$disconnect().catch(() => undefined));
  const filesDir = mkdtempSync(path.join(tmpdir(), 'drive-direct-files-'));
  t.after(() => rmSync(filesDir, { recursive: true, force: true }));

  const s3 = await startS3((fn) => t.after(fn));
  const bucket = new S3FileStore(s3);
  /** What the bucket holds under incoming/, by the store's own listing request. */
  const incomingKeys = async (): Promise<string[]> => {
    const response = await (bucket as unknown as {
      send(method: string, key: string, upload: undefined, headers: Record<string, string>, query: Record<string, string>): Promise<http.IncomingMessage>;
    }).send('GET', '', undefined, {}, { 'list-type': '2', prefix: 'incoming/' });
    let body = '';
    for await (const part of response) body += String(part);
    return [...body.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1]!);
  };

  // A store that checks no body: 200 to anything.
  const acceptsAnything = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => res.writeHead(200).end());
  });
  await new Promise<void>((resolve) => acceptsAnything.listen(0, '127.0.0.1', resolve));
  t.after(() => acceptsAnything.close());
  const brokenEndpoint = `http://127.0.0.1:${(acceptsAnything.address() as net.AddressInfo).port}`;

  const jwtSecret = `drive-direct-${RUN}`;
  const storeEnv = {
    ORBIT_DRIVE_BACKEND: 's3',
    ORBIT_DRIVE_DIR: filesDir,
    ORBIT_DRIVE_S3_ENDPOINT: s3.endpoint,
    ORBIT_DRIVE_S3_BUCKET: s3.bucket,
    ORBIT_DRIVE_S3_ACCESS_KEY_ID: s3.accessKeyId,
    ORBIT_DRIVE_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
    ORBIT_DRIVE_S3_REGION: s3.region,
    ORBIT_DRIVE_S3_DIRECT_ENDPOINT: '',
  };
  const [direct, unset, broken] = await Promise.all([
    startApiserver(url, jwtSecret, { ...storeEnv, ORBIT_DRIVE_S3_DIRECT_ENDPOINT: s3.endpoint }),
    startApiserver(url, jwtSecret, storeEnv),
    startApiserver(url, jwtSecret, { ...storeEnv, ORBIT_DRIVE_S3_DIRECT_ENDPOINT: brokenEndpoint }),
  ]);
  for (const server of [direct, unset, broken]) t.after(() => server.stop());

  const account = async (name: string) => {
    const id = randomUUID();
    const email = `${name}-${RUN}@drive-direct.invalid`;
    await db.user.create({ data: { id, email, name, passwordHash: 'x' } });
    const token = `drive-direct-${randomUUID()}`;
    const runnerId = randomUUID();
    await db.runner.create({ data: { id: runnerId, ownerId: id, name: `${name}-${RUN}`, tokenHash: sha256(Buffer.from(token)) } });
    return { id, email, token };
  };
  const alice = await account('direct-alice');
  const bob = await account('direct-bob');
  const metricsOf = async (server: Apiserver) => {
    const bearer = await new JwtService({ secret: jwtSecret }).signAsync({ sub: alice.id, email: alice.email });
    return ok(await call(server, 'GET', '/api/metrics', bearer), 'metrics').text;
  };

  const q = encodeURIComponent;
  const door = (server: Apiserver) => (token: string, method: string, route: string, body?: unknown, headers: Record<string, string> = {}) =>
    call(server, method, `/api/runner/drive${route}`, token, body, headers);
  const refs = (chunks: Buffer[], firstIdx = 0): Chunk[] => chunks.map((c, i) => ({ idx: firstIdx + i, sha256: sha256(c), size: c.length }));
  const openStaging = async (server: Apiserver, token: string, entryId?: string): Promise<string> =>
    ok(await door(server)(token, 'POST', '/stagings', entryId ? { entryId } : {}), 'open a staging').json.id;
  const grantsOf = async (server: Apiserver, token: string, stagingId: string, chunks: Chunk[]): Promise<Grant[]> =>
    ok(await door(server)(token, 'POST', `/stagings/${stagingId}/chunk-grants`, { chunks }), 'chunk-grants').json.chunks;
  const confirm = (server: Apiserver, token: string, stagingId: string, chunks: Array<Chunk & { grantId: string }>) =>
    door(server)(token, 'POST', `/stagings/${stagingId}/chunk-confirms`, { chunks });
  const putDoor = async (server: Apiserver, token: string, stagingId: string, idx: number, bytes: Buffer) => {
    const answer = await request('PUT', `http://127.0.0.1:${server.port}/api/runner/drive/stagings/${stagingId}/chunks/${idx}`, {
      authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-orbit-chunk-sha256': sha256(bytes),
    }, bytes);
    return { status: answer.status, json: JSON.parse(answer.body.toString('utf8')) };
  };
  /** The staging's chunk row; the door names a staging by its public id. */
  const stagingRow = (stagingId: string, idx: number) =>
    db.driveStagingChunk.findUnique({ where: { stagingId_idx: { stagingId: toUuid(stagingId), idx } } });

  /** A writer's chunks into a staging: through the chunk door, or as step 4's writers will, grant → PUT → confirm. */
  const send = async (server: Apiserver, via: 'door' | 'direct', token: string, stagingId: string, chunks: Buffer[], firstIdx = 0) => {
    if (via === 'door') {
      for (const [i, bytes] of chunks.entries()) assert.equal((await putDoor(server, token, stagingId, firstIdx + i, bytes)).status, 200);
      return;
    }
    const wanted = refs(chunks, firstIdx);
    const grants = await grantsOf(server, token, stagingId, wanted);
    const confirms: Array<Chunk & { grantId: string }> = [];
    for (const [i, grant] of grants.entries()) {
      assert.equal(grant.status, 'DIRECT', `chunk ${grant.idx} of new content, 1 MiB or more, goes direct`);
      const put = await request('PUT', grant.url!, grant.headers!, chunks[i]);
      assert.equal(put.status, 200, put.body.toString('utf8'));
      confirms.push({ ...wanted[i]!, grantId: grant.grantId! });
    }
    const answer = ok(await confirm(server, token, stagingId, confirms), 'chunk-confirms').json.chunks;
    assert.deepEqual(answer, wanted.map((c) => ({ idx: c.idx, status: 'KEPT' })));
  };

  /** A file's bytes as a reader gets them: the manifest, then each chunk from the door. */
  const read = async (server: Apiserver, token: string, drivePath: string): Promise<Buffer> => {
    const manifest = ok(await door(server)(token, 'GET', `/manifest?path=${q(drivePath)}`), 'manifest').json;
    const parts: Buffer[] = [];
    for (const chunk of manifest.chunks) {
      const got = await request('GET', `http://127.0.0.1:${server.port}/api/runner/drive/chunks/${chunk.sha256}`, { authorization: `Bearer ${token}` });
      assert.equal(got.status, 200);
      parts.push(got.body);
    }
    return Buffer.concat(parts);
  };

  /** Until the server's start probe has run: `passed` is what it must have found. */
  const probed = async (server: Apiserver, passed: boolean) => {
    const line = passed ? 'direct chunk transfer is on' : 'direct chunk transfer is off';
    for (let i = 0; i < 240 && !server.output().includes(line); i += 1) await sleep(250);
    assert.ok(server.output().includes(line), `the start probe says "${line}":\n${server.output().slice(-2_000)}`);
  };

  await t.test('(1) the probe passes on a store that checks the body, and says so', async () => {
    await probed(direct, true);
    assert.match(direct.output(), /direct chunk transfer is on: the integrity probe of the direct S3 endpoint passed/);
    const metrics = await metricsOf(direct);
    assert.match(metrics, /^orbit_drive_direct_probe_passed 1$/m);
    assert.match(metrics, /^orbit_drive_direct_probe_failures_total 0$/m);
    assert.match(metrics, /^orbit_drive_direct_probe_timestamp_seconds \d+$/m);
    assert.deepEqual(await incomingKeys(), [], 'the probe removes its object');
    assert.doesNotMatch(direct.output(), /X-Amz-Signature/, 'no signed URL in the log');
  });

  // ── (2) every commit, with its chunks through the door and direct ───────────────────────────────────────────────
  for (const [via, server] of [['door', unset], ['direct', direct]] as const) {
    await t.test(`(2) every commit lands with its chunks sent ${via === 'door' ? 'through the door' : 'direct'}`, async () => {
      const as = door(server);
      const drivePath = `/${via}-${RUN}/big.bin`;
      ok(await as(alice.token, 'POST', '/mkdir', { path: `/${via}-${RUN}`, parents: true }), 'mkdir');

      // A new file of two chunks: CONTINUE fills the empty first version.
      const handleId = randomUUID();
      const entry = ok(await as(alice.token, 'POST', '/create', { path: drivePath, handleId }), 'create').json;
      const first = [big(), big(1)];
      let staging = await openStaging(server, alice.token, entry.id);
      await send(server, via, alice.token, staging, first);
      const created = ok(await as(alice.token, 'POST', '/commit', {
        commitId: randomUUID(), entryId: entry.id, handleId, mode: 'CONTINUE', baseVersionId: entry.currentVersionId, stagingId: staging, chunks: refs(first),
      }), 'the first commit').json;
      assert.equal(created.newVersion, false);
      assert.equal(created.sizeBytes, first[0]!.length + first[1]!.length);
      assert.ok((await read(server, alice.token, drivePath)).equals(Buffer.concat(first)), 'the new file reads back');

      // An append: one more chunk onto the version just written, no new version.
      const tail = [big(2)];
      staging = await openStaging(server, alice.token, entry.id);
      await send(server, via, alice.token, staging, tail, 2);
      const appended = ok(await as(alice.token, 'POST', '/commit', {
        commitId: randomUUID(), entryId: entry.id, mode: 'APPEND', baseVersionId: created.versionId, baseSize: created.sizeBytes, stagingId: staging,
        chunks: refs(tail, 2),
      }), 'the append').json;
      assert.equal(appended.sizeBytes, created.sizeBytes + tail[0]!.length);
      assert.ok((await read(server, alice.token, drivePath)).equals(Buffer.concat([...first, ...tail])), 'the appended file reads back');

      // An overwrite makes a version; the same commit sent again is answered as the first and applied once.
      const second = [big(3)];
      staging = await openStaging(server, alice.token, entry.id);
      await send(server, via, alice.token, staging, second);
      const overwrite = { commitId: randomUUID(), entryId: entry.id, mode: 'OVERWRITE', stagingId: staging, chunks: refs(second) };
      const overwritten = ok(await as(alice.token, 'POST', '/commit', overwrite), 'the overwrite').json;
      assert.equal(overwritten.newVersion, true);
      const again = ok(await as(alice.token, 'POST', '/commit', overwrite), 'the overwrite, retried').json;
      assert.equal(again.versionId, overwritten.versionId);
      assert.ok((await read(server, alice.token, drivePath)).equals(second[0]!), 'the overwritten file reads back');

      // A batch: chunks sent to a staging bound to no entry, then two files made from them in one request.
      const one = big(4);
      const two = big(5);
      staging = await openStaging(server, alice.token);
      await send(server, via, alice.token, staging, [one, two]);
      const batch = ok(await as(alice.token, 'POST', '/batch', {
        stagingId: staging,
        items: [
          { path: `/${via}-${RUN}/batch/one.bin`, commitId: randomUUID(), chunks: refs([one]) },
          { path: `/${via}-${RUN}/batch/two.bin`, commitId: randomUUID(), chunks: refs([two]) },
        ],
      }), 'the batch').json;
      assert.deepEqual(batch.results.map((r: { ok: boolean }) => r.ok), [true, true], JSON.stringify(batch.results));
      assert.ok((await read(server, alice.token, `/${via}-${RUN}/batch/one.bin`)).equals(one));
      assert.ok((await read(server, alice.token, `/${via}-${RUN}/batch/two.bin`)).equals(two));

      // Either way the bytes are in the bucket under their names, each with one file_blob row saying so.
      for (const bytes of [...first, ...tail, ...second, one, two]) {
        assert.equal(await bucket.has(sha256(bytes)), true);
        const blob = await db.fileBlob.findUnique({ where: { sha256: sha256(bytes) } });
        assert.equal(blob?.storage, 's3');
        assert.equal(Number(blob?.sizeBytes), bytes.length);
      }
      assert.deepEqual(await incomingKeys(), [], 'nothing is left under incoming/');
    });
  }

  // A chunk of Alice's, committed: what the rest reads, redirects to and tries to claim.
  const aliceChunk = big(6);
  const alicePath = `/held-${RUN}/a.bin`;
  ok(await door(direct)(alice.token, 'POST', '/mkdir', { path: `/held-${RUN}`, parents: true }), 'mkdir');
  const aliceEntry = ok(await door(direct)(alice.token, 'POST', '/create', { path: alicePath, handleId: randomUUID() }), 'create').json;
  {
    const staging = await openStaging(direct, alice.token, aliceEntry.id);
    await send(direct, 'direct', alice.token, staging, [aliceChunk]);
    ok(await door(direct)(alice.token, 'POST', '/commit', {
      commitId: randomUUID(), entryId: aliceEntry.id, mode: 'OVERWRITE', stagingId: staging, chunks: refs([aliceChunk]),
    }), 'commit');
  }
  const aliceSha = sha256(aliceChunk);

  await t.test('(3) a grant answers HELD, DOOR or DIRECT, stamps nothing, and says nothing of another account', async () => {
    const staging = await openStaging(direct, alice.token, aliceEntry.id);
    const small = randomBytes(DRIVE_DIRECT_MIN_BYTES - 1);
    const fresh = big(7);
    const before = Date.now();
    const grants = await grantsOf(direct, alice.token, staging, [
      { idx: 0, sha256: aliceSha, size: aliceChunk.length },
      { idx: 1, sha256: sha256(small), size: small.length },
      { idx: 2, sha256: sha256(fresh), size: fresh.length },
    ]);
    assert.deepEqual(grants.map((g) => g.status), ['HELD', 'DOOR', 'DIRECT']);
    assert.deepEqual(Object.keys(grants[0]!).sort(), ['idx', 'status'], 'HELD carries nothing else');
    // HELD wrote the staging row at once: a commit may name the chunk with nothing sent.
    const held = await stagingRow(staging, 0);
    assert.equal(held?.sha256, aliceSha);
    assert.equal(await stagingRow(staging, 1), null, 'DOOR writes nothing');
    assert.equal(await stagingRow(staging, 2), null, 'DIRECT writes nothing until a confirm');
    // DIRECT: a key of the grant's own at the direct endpoint, for five minutes, with the two headers to send.
    const directGrant = grants[2]!;
    const granted = new URL(directGrant.url!);
    assert.equal(granted.origin, s3.endpoint);
    assert.equal(granted.pathname, `/${s3.bucket}/incoming/${directGrant.grantId}`);
    assert.match(directGrant.grantId!, /^[0-9a-f]{96}$/);
    assert.equal(granted.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(granted.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host;x-amz-checksum-sha256;x-amz-sdk-checksum-algorithm');
    assert.deepEqual(directGrant.headers, { 'x-amz-checksum-sha256': createHash('sha256').update(fresh).digest('base64'), 'x-amz-sdk-checksum-algorithm': 'SHA256' });
    const expires = Date.parse(directGrant.expiresAt!);
    assert.ok(expires >= before + 299_000 && expires <= Date.now() + 301_000, 'expiresAt is five minutes on');
    // The door still takes the chunk a grant called DOOR.
    assert.equal((await putDoor(direct, alice.token, staging, 1, small)).status, 200);

    // Bob names Alice's content: not HELD (her holding it is not his), and her blob is not stamped by his asking.
    const stampBefore = (await db.fileBlob.findUniqueOrThrow({ where: { sha256: aliceSha } })).lastReferencedAt;
    const bobStaging = await openStaging(direct, bob.token);
    const bobGrants = await grantsOf(direct, bob.token, bobStaging, [{ idx: 0, sha256: aliceSha, size: aliceChunk.length }]);
    assert.equal(bobGrants[0]!.status, 'DIRECT', 'the answer does not tell Bob that the deployment holds this content');
    assert.deepEqual((await db.fileBlob.findUniqueOrThrow({ where: { sha256: aliceSha } })).lastReferencedAt, stampBefore, 'a grant stamps nothing');
    assert.equal(await db.fileBlob.findUnique({ where: { sha256: sha256(fresh) } }), null, 'a grant makes no file_blob row');

    // A request is at most 64 chunks, each from 1 byte to 8 MiB, of a staging of this runner's.
    const many = Array.from({ length: 65 }, (_, idx) => ({ idx, sha256: sha256(Buffer.from(`${RUN}:${idx}`)), size: 10 }));
    assert.equal((await door(direct)(alice.token, 'POST', `/stagings/${staging}/chunk-grants`, { chunks: many })).status, 400);
    assert.equal((await door(direct)(alice.token, 'POST', `/stagings/${staging}/chunk-grants`, { chunks: [{ idx: 0, sha256: aliceSha, size: 8 * 1024 * 1024 + 1 }] })).status, 400);
    assert.equal((await door(direct)(alice.token, 'POST', `/stagings/${staging}/chunk-grants`, { chunks: [{ idx: 0, sha256: aliceSha, size: 0 }] })).status, 400);
    refused(
      await door(direct)(bob.token, 'POST', `/stagings/${staging}/chunk-grants`, { chunks: [{ idx: 0, sha256: aliceSha, size: aliceChunk.length }] }),
      404, 'DRIVE_STAGING_NOT_FOUND', "another account's staging",
    );
  });

  await t.test('(4) the §3.1 attack: a grant for another account\'s sha256, confirmed without sending bytes, gives nothing', async () => {
    const staging = await openStaging(direct, bob.token);
    const claimed = { idx: 0, sha256: aliceSha, size: aliceChunk.length };
    const [grant] = await grantsOf(direct, bob.token, staging, [claimed]);
    assert.equal(grant!.status, 'DIRECT');
    // Nothing is sent. The object under files/ exists, and it is not what the confirm looks at.
    assert.equal(await bucket.has(aliceSha), true);
    const answer = ok(await confirm(direct, bob.token, staging, [{ ...claimed, grantId: grant!.grantId! }]), 'confirm').json;
    assert.deepEqual(answer.chunks, [{ idx: 0, status: 'RESEND' }]);
    assert.equal(await stagingRow(staging, 0), null, 'no staging row names the chunk for Bob');
    assert.equal(await db.driveStagingChunk.count({ where: { ownerId: bob.id, sha256: aliceSha } }), 0);
    // So Bob reads it by no route, with or without the direct header, and no commit of his names it.
    for (const headers of [{}, { 'x-orbit-direct': '1' }] as Array<Record<string, string>>) {
      refused(await door(direct)(bob.token, 'GET', `/chunks/${aliceSha}`, undefined, headers), 404, 'DRIVE_CHUNK_NOT_FOUND', "Bob reads Alice's chunk");
      refused(await door(direct)(bob.token, 'GET', `/stagings/${staging}/chunks/0`, undefined, headers), 404, 'DRIVE_CHUNK_NOT_FOUND', 'Bob reads his staging');
    }
    ok(await door(direct)(bob.token, 'POST', '/mkdir', { path: `/bob-${RUN}`, parents: true }), 'mkdir');
    const stolen = ok(await door(direct)(bob.token, 'POST', '/batch', {
      stagingId: staging, items: [{ path: `/bob-${RUN}/stolen.bin`, commitId: randomUUID(), chunks: [claimed] }],
    }), 'batch').json.results[0];
    assert.equal(stolen.ok, false);
    assert.equal(stolen.code, 'DRIVE_CHUNK_NOT_HELD');

    // A grant is this chunk's of this staging of this account, and nothing else's.
    const aliceStaging = await openStaging(direct, alice.token);
    const fresh = big(8);
    const mine = { idx: 0, sha256: sha256(fresh), size: fresh.length };
    const [aliceGrant] = await grantsOf(direct, alice.token, aliceStaging, [mine]);
    assert.equal((await request('PUT', aliceGrant!.url!, aliceGrant!.headers!, fresh)).status, 200);
    const invalid = async (who: { token: string }, stagingId: string, chunk: Chunk & { grantId: string }, what: string) =>
      refused(await confirm(direct, who.token, stagingId, [chunk]), 400, DRIVE_CHUNK_GRANT_INVALID, what);
    await invalid(bob, staging, { ...mine, grantId: aliceGrant!.grantId! }, "Alice's grant, confirmed by Bob into his staging");
    await invalid(alice, aliceStaging, { ...mine, idx: 1, grantId: aliceGrant!.grantId! }, 'the grant moved to another index');
    await invalid(alice, aliceStaging, { ...mine, sha256: aliceSha, grantId: aliceGrant!.grantId! }, 'the grant moved to another content');
    await invalid(alice, aliceStaging, { ...mine, size: mine.size - 1, grantId: aliceGrant!.grantId! }, 'the grant moved to another length');
    await invalid(alice, aliceStaging, { ...mine, grantId: randomBytes(48).toString('hex') }, 'a forged grant');
    const otherStaging = await openStaging(direct, alice.token);
    await invalid(alice, otherStaging, { ...mine, grantId: aliceGrant!.grantId! }, 'the grant moved to another staging');
    refused(await confirm(direct, bob.token, aliceStaging, [{ ...mine, grantId: aliceGrant!.grantId! }]), 404, 'DRIVE_STAGING_NOT_FOUND', "Alice's staging, confirmed by Bob");
    assert.equal(await stagingRow(aliceStaging, 0), null, 'none of the refused confirms kept anything');
    // The grant itself still stands.
    assert.deepEqual(ok(await confirm(direct, alice.token, aliceStaging, [{ ...mine, grantId: aliceGrant!.grantId! }]), 'confirm').json.chunks, [{ idx: 0, status: 'KEPT' }]);
  });

  await t.test('(5) a body with one byte changed, or of another length, is refused by the bucket and never kept', async () => {
    const staging = await openStaging(direct, alice.token);
    const bytes = big(9);
    const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    const changed = Buffer.from(bytes);
    changed[bytes.length >> 1] ^= 1;
    const put = await request('PUT', grant!.url!, grant!.headers!, changed);
    assert.equal(put.status, 400, put.body.toString('utf8'));
    assert.match(put.body.toString('utf8'), /<Code>BadDigest<\/Code>/);
    // The changed body under its own checksum, without the checksum headers, and one byte short: the signature covers each.
    const own = { ...grant!.headers!, 'x-amz-checksum-sha256': createHash('sha256').update(changed).digest('base64') };
    assert.equal((await request('PUT', grant!.url!, own, changed)).status, 403);
    assert.equal((await request('PUT', grant!.url!, {}, changed)).status, 403);
    assert.equal((await request('PUT', grant!.url!, { 'x-amz-checksum-sha256': grant!.headers!['x-amz-checksum-sha256']! }, bytes)).status, 403, 'the algorithm header left out');
    assert.equal((await request('PUT', grant!.url!, grant!.headers!, bytes.subarray(1))).status, 403);
    assert.equal(await bucket.headIncoming(`incoming/${grant!.grantId}`), null, 'a refused PUT stores nothing');
    assert.deepEqual(ok(await confirm(direct, alice.token, staging, [{ ...chunk, grantId: grant!.grantId! }]), 'confirm').json.chunks, [{ idx: 0, status: 'RESEND' }]);
    assert.equal(await stagingRow(staging, 0), null);
    assert.equal(await db.fileBlob.findUnique({ where: { sha256: chunk.sha256 } }), null);
    assert.equal(await bucket.has(chunk.sha256), false);
    // The URL is the grant's key and method only.
    assert.equal((await request('GET', grant!.url!)).status, 403);
  });

  await t.test('(6) an object the bucket returns no checksum for is not kept: RESEND, never "the store returns none"', async () => {
    const staging = await openStaging(direct, alice.token);
    // The body differs from what was granted by one byte and has the granted length: what a store that ignores the
    // checksum would hold. It is put at the grant's key with the store's own credentials, header-signed, so the bucket
    // keeps no checksum for it.
    const bytes = big(10);
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    const key = `incoming/${grant!.grantId}`;
    const putAt = async (body: Buffer) => {
      const temp = path.join(filesDir, `plant-${randomUUID()}`);
      writeFileSync(temp, body);
      const response = await (bucket as unknown as {
        send(method: string, key: string, upload: { body: NodeJS.ReadableStream; sizeBytes: number; sha256: string }): Promise<http.IncomingMessage>;
      }).send('PUT', key, { body: createReadStream(temp), sizeBytes: body.length, sha256: sha256(body) });
      response.resume();
      assert.equal(response.statusCode, 200);
      rmSync(temp);
    };
    for (const planted of [changed, bytes]) {
      await putAt(planted);
      const head = await bucket.headIncoming(key);
      assert.equal(head?.sizeBytes, bytes.length);
      assert.equal(head?.checksumSha256, undefined, 'the bucket kept no checksum for a PUT that named none');
      assert.deepEqual(ok(await confirm(direct, alice.token, staging, [{ ...chunk, grantId: grant!.grantId! }]), 'confirm').json.chunks, [{ idx: 0, status: 'RESEND' }]);
      assert.equal(await stagingRow(staging, 0), null);
      assert.equal(await bucket.has(chunk.sha256), false, 'nothing was copied under the name');
      assert.equal(await bucket.headIncoming(key), null, 'the object nobody vouches for is removed');
    }
  });

  await t.test('(7) quota is checked at the grant, for the batch\'s sum, and again at the confirm', async () => {
    const carol = await account('direct-carol');
    const one = big(11);
    const two = big(12);
    // Room for one chunk and a half: each chunk alone fits, the two together do not.
    await db.user.update({ where: { id: carol.id }, data: { driveQuotaBytes: BigInt(one.length + (one.length >> 1)) } });
    const staging = await openStaging(direct, carol.token);
    const [a, b] = refs([one, two]);
    const both = await door(direct)(carol.token, 'POST', `/stagings/${staging}/chunk-grants`, { chunks: [a, b] });
    refused(both, 507, DRIVE_STORAGE_FULL, 'a grant for more than fits');
    // Each alone is granted.
    const [grantA] = await grantsOf(direct, carol.token, staging, [a!]);
    const [grantB] = await grantsOf(direct, carol.token, staging, [b!]);
    assert.deepEqual([grantA!.status, grantB!.status], ['DIRECT', 'DIRECT']);
    // Both are sent; the first confirm takes the room, the second is refused, and its bytes are not kept.
    assert.equal((await request('PUT', grantA!.url!, grantA!.headers!, one)).status, 200);
    assert.equal((await request('PUT', grantB!.url!, grantB!.headers!, two)).status, 200);
    assert.deepEqual(ok(await confirm(direct, carol.token, staging, [{ ...a!, grantId: grantA!.grantId! }]), 'the first confirm').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    refused(await confirm(direct, carol.token, staging, [{ ...b!, grantId: grantB!.grantId! }]), 507, DRIVE_STORAGE_FULL, 'a confirm past the quota');
    assert.equal(await stagingRow(staging, 1), null);
    assert.equal(await bucket.has(b!.sha256), false);
    assert.equal(await db.fileBlob.findUnique({ where: { sha256: b!.sha256 } }), null);
    // With room again, the same grant's confirm keeps it: the bytes were waiting under incoming/.
    await db.user.update({ where: { id: carol.id }, data: { driveQuotaBytes: BigInt(10 * one.length) } });
    assert.deepEqual(ok(await confirm(direct, carol.token, staging, [{ ...b!, grantId: grantB!.grantId! }]), 'the confirm, with room').json.chunks, [{ idx: 1, status: 'KEPT' }]);
    // Content the account holds is HELD past a full quota: it adds nothing.
    await db.user.update({ where: { id: carol.id }, data: { driveQuotaBytes: 1n } });
    const more = await openStaging(direct, carol.token);
    assert.deepEqual((await grantsOf(direct, carol.token, more, [{ ...a!, idx: 5 }])).map((g) => g.status), ['HELD']);
  });

  await t.test('(8) a confirm repeated answers KEPT again; content already kept is not copied over', async () => {
    const staging = await openStaging(direct, alice.token);
    const bytes = big(13);
    const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    assert.equal((await request('PUT', grant!.url!, grant!.headers!, bytes)).status, 200);
    const key = `incoming/${grant!.grantId}`;
    assert.equal((await bucket.headIncoming(key))?.checksumSha256, chunk.sha256, 'the bucket vouches for what it received');
    const body = [{ ...chunk, grantId: grant!.grantId! }];
    const [first, racing] = await Promise.all([confirm(direct, alice.token, staging, body), confirm(direct, alice.token, staging, body)]);
    assert.deepEqual(ok(first, 'confirm').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    assert.deepEqual(ok(racing, 'the same confirm at once').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    assert.equal(await bucket.headIncoming(key), null, 'the incoming object is deleted');
    assert.deepEqual(ok(await confirm(direct, alice.token, staging, body), 'the confirm again').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    // A handover to an apiserver whose direct transfer is off answers the repeat the same way.
    assert.deepEqual(ok(await confirm(unset, alice.token, staging, body), 'the confirm on another apiserver').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    assert.equal(await db.driveStagingChunk.count({ where: { stagingId: toUuid(staging) } }), 1);
    const blob = await db.fileBlob.findUniqueOrThrow({ where: { sha256: chunk.sha256 } });
    assert.equal(blob.storage, 's3');
    assert.equal(blob.releasedAt, null);
    const kept = await request('GET', `http://127.0.0.1:${direct.port}/api/runner/drive/stagings/${staging}/chunks/0`, { authorization: `Bearer ${alice.token}` });
    assert.ok(kept.body.equals(bytes), 'the copy under the name is the bytes sent');

    // Bob sends the same bytes himself: kept for him too, and the object under the name is the one already there.
    const modifiedOf = async () => {
      for await (const object of bucket.list()) if (object.sha256 === chunk.sha256) return object.modifiedAt.getTime();
      return assert.fail('the object is listed');
    };
    const before = await modifiedOf();
    await sleep(1_100);
    const bobStaging = await openStaging(direct, bob.token);
    await send(direct, 'direct', bob.token, bobStaging, [bytes]);
    assert.equal(await modifiedOf(), before, 'CopyObject only when the name is absent');
    assert.equal((await door(direct)(bob.token, 'GET', `/chunks/${chunk.sha256}`)).status, 200, 'Bob, who sent the bytes, reads them');
    assert.deepEqual(await incomingKeys(), []);
  });

  await t.test('(9) a read that asks for it is redirected to a presigned GET; every other read answers as before', async () => {
    const chunkRoute = `http://127.0.0.1:${direct.port}/api/runner/drive/chunks/${aliceSha}`;
    const auth = { authorization: `Bearer ${alice.token}` };
    const redirected = await request('GET', chunkRoute, { ...auth, 'x-orbit-direct': '1' });
    assert.equal(redirected.status, 307);
    assert.equal(redirected.headers['cache-control'], 'no-store');
    assert.equal(redirected.body.length, 0);
    const location = new URL(String(redirected.headers.location));
    assert.equal(location.origin, s3.endpoint);
    assert.equal(location.pathname, `/${s3.bucket}/files/${aliceSha.slice(0, 2)}/${aliceSha}`);
    assert.equal(location.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(location.searchParams.get('X-Amz-SignedHeaders'), 'host');
    // Fetched as a caller does: a clean request, Range only.
    const whole = await request('GET', location.href);
    assert.equal(whole.status, 200);
    assert.ok(whole.body.equals(aliceChunk));
    const ranged = await request('GET', location.href, { range: 'bytes=1000-1999' });
    assert.equal(ranged.status, 206);
    assert.ok(ranged.body.equals(aliceChunk.subarray(1000, 2000)));
    assert.equal((await request('PUT', location.href, {}, Buffer.from('x'))).status, 403, 'a GET URL writes nothing');
    const otherKey = `${aliceSha.slice(0, -1)}${aliceSha.endsWith('0') ? '1' : '0'}`;
    assert.equal((await request('GET', location.href.replace(aliceSha, otherKey))).status, 403, 'nor reads another key');

    // A staging's chunk redirects the same way.
    const staging = await openStaging(direct, alice.token, aliceEntry.id);
    assert.equal((await grantsOf(direct, alice.token, staging, [{ idx: 0, sha256: aliceSha, size: aliceChunk.length }]))[0]!.status, 'HELD');
    const stagingRoute = `http://127.0.0.1:${direct.port}/api/runner/drive/stagings/${staging}/chunks/0`;
    const stagingRedirect = await request('GET', stagingRoute, { ...auth, 'x-orbit-direct': '1' });
    assert.equal(stagingRedirect.status, 307);
    assert.equal(stagingRedirect.headers['cache-control'], 'no-store');
    assert.ok((await request('GET', String(stagingRedirect.headers.location))).body.equals(aliceChunk));

    // Without the header, or with another value: the bytes, streamed, whole and by Range.
    for (const headers of [auth, { ...auth, 'x-orbit-direct': '0' }, { ...auth, 'x-orbit-direct': 'true' }]) {
      const streamed = await request('GET', chunkRoute, headers);
      assert.equal(streamed.status, 200);
      assert.ok(streamed.body.equals(aliceChunk));
    }
    const part = await request('GET', chunkRoute, { ...auth, range: 'bytes=0-9' });
    assert.equal(part.status, 206);
    assert.ok(part.body.equals(aliceChunk.subarray(0, 10)));
    // A range the chunk does not have is the door's 416 either way, not a redirect.
    assert.equal((await request('GET', chunkRoute, { ...auth, 'x-orbit-direct': '1', range: `bytes=${aliceChunk.length}-` })).status, 416);

    // Bytes the store has let go: the door's own 410, never a redirect to an object that is not there.
    const gone = big(14);
    const goneStaging = await openStaging(direct, alice.token);
    await send(direct, 'direct', alice.token, goneStaging, [gone]);
    await db.fileBlob.update({ where: { sha256: sha256(gone) }, data: { bytesDeletedAt: new Date() } });
    refused(await door(direct)(alice.token, 'GET', `/stagings/${goneStaging}/chunks/0`, undefined, { 'x-orbit-direct': '1' }), 410, 'DRIVE_CHUNK_GONE', 'bytes deleted');
    await db.fileBlob.update({ where: { sha256: sha256(gone) }, data: { bytesDeletedAt: null } });
  });

  await t.test('(10) with no direct endpoint set nothing changes: every chunk through the door, every read streamed', async () => {
    assert.doesNotMatch(unset.output(), /direct chunk transfer|integrity probe/, 'no probe runs');
    assert.doesNotMatch(await metricsOf(unset), /orbit_drive_direct_/);
    const staging = await openStaging(unset, alice.token);
    const fresh = big(15);
    const grants = await grantsOf(unset, alice.token, staging, [
      { idx: 0, sha256: sha256(fresh), size: fresh.length },
      { idx: 1, sha256: aliceSha, size: aliceChunk.length },
    ]);
    assert.deepEqual(grants, [{ idx: 0, status: 'DOOR' }, { idx: 1, status: 'HELD' }]);
    assert.equal((await putDoor(unset, alice.token, staging, 0, fresh)).status, 200);
    const read = await request('GET', `http://127.0.0.1:${unset.port}/api/runner/drive/chunks/${aliceSha}`, {
      authorization: `Bearer ${alice.token}`, 'x-orbit-direct': '1',
    });
    assert.equal(read.status, 200);
    assert.equal(read.headers.location, undefined);
    assert.ok(read.body.equals(aliceChunk));
    // A grant another apiserver gave is not kept here: the writer sends the chunk again.
    const other = big(16);
    const chunk = { idx: 2, sha256: sha256(other), size: other.length };
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    assert.equal((await request('PUT', grant!.url!, grant!.headers!, other)).status, 200);
    assert.deepEqual(ok(await confirm(unset, alice.token, staging, [{ ...chunk, grantId: grant!.grantId! }]), 'confirm').json.chunks, [{ idx: 2, status: 'RESEND' }]);
    assert.deepEqual(ok(await confirm(direct, alice.token, staging, [{ ...chunk, grantId: grant!.grantId! }]), 'confirm').json.chunks, [{ idx: 2, status: 'KEPT' }]);
  });

  await t.test('(11) a store that accepts a changed body fails the probe, and direct transfer stays off', async () => {
    await probed(broken, false);
    assert.match(broken.output(), /direct chunk transfer is off, chunks go through the apiserver: the integrity probe failed: the bucket accepted a body with one byte changed/);
    assert.doesNotMatch(broken.output(), /X-Amz-Signature/);
    const metrics = await metricsOf(broken);
    assert.match(metrics, /^orbit_drive_direct_probe_passed 0$/m);
    assert.match(metrics, /^orbit_drive_direct_probe_failures_total 1$/m);
    const staging = await openStaging(broken, alice.token);
    const fresh = big(17);
    const chunk = { idx: 0, sha256: sha256(fresh), size: fresh.length };
    assert.deepEqual(await grantsOf(broken, alice.token, staging, [chunk]), [{ idx: 0, status: 'DOOR' }]);
    const read = await request('GET', `http://127.0.0.1:${broken.port}/api/runner/drive/chunks/${aliceSha}`, {
      authorization: `Bearer ${alice.token}`, 'x-orbit-direct': '1',
    });
    assert.equal(read.status, 200);
    assert.ok(read.body.equals(aliceChunk));
    // A grant given while the probe passed elsewhere, its bytes really in the bucket: not kept by an apiserver whose
    // probe says the store is not to be believed.
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    assert.equal((await request('PUT', grant!.url!, grant!.headers!, fresh)).status, 200);
    assert.deepEqual(ok(await confirm(broken, alice.token, staging, [{ ...chunk, grantId: grant!.grantId! }]), 'confirm').json.chunks, [{ idx: 0, status: 'RESEND' }]);
    assert.equal(await stagingRow(staging, 0), null);
    // The door still works there.
    assert.equal((await putDoor(broken, alice.token, staging, 0, fresh)).status, 200);
  });

  await t.test('(12) a probe that passed and then fails turns direct transfer off in the same process', async () => {
    // The direct endpoint is a proxy in front of the bucket, forwarding each request as it came (the signature covers the
    // proxy's own host, which the bucket reads from the Host header), until it is told to accept everything instead.
    let checks = true;
    const target = new URL(s3.endpoint);
    const proxy = http.createServer((req, res) => {
      if (!checks) {
        req.resume();
        req.on('end', () => res.writeHead(200).end());
        return;
      }
      const onward = http.request({ hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      onward.on('error', () => res.writeHead(502).end());
      req.pipe(onward);
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    t.after(() => proxy.close());
    const endpoint = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
    const files = new FilesService(db as never, {
      dir: filesDir, storage: 's3', s3, s3Direct: { endpoint, accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
    });
    const config = { get: () => jwtSecret } as unknown as ConfigService;
    const heldNothing = { heldChunks: async () => [] };
    const service = new DriveDirectService(config, db as never, files, heldNothing as never, {} as never);
    resetDriveDirectMetrics();
    assert.equal(service.on, false, 'off until a probe has passed');
    assert.equal(service.readUrl(aliceSha), null);
    const staging = toUuid(await openStaging(direct, alice.token));
    const fresh = big(18);
    const chunk = { idx: 0, sha256: sha256(fresh), size: fresh.length };
    assert.deepEqual((await service.grant(alice.id, staging, [chunk])).chunks, [{ idx: 0, status: 'DOOR' }]);

    assert.equal(await service.probe(), true);
    assert.equal(service.on, true);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_passed 1$/m);
    assert.equal((await service.grant(alice.id, staging, [chunk])).chunks[0]!.status, 'DIRECT');
    assert.equal(new URL(service.readUrl(aliceSha)!).origin, endpoint, 'the signed host is the direct endpoint\'s');

    checks = false;
    assert.equal(await service.probe(), false);
    assert.equal(service.on, false);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_passed 0$/m);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_failures_total 1$/m);
    assert.deepEqual((await service.grant(alice.id, staging, [chunk])).chunks, [{ idx: 0, status: 'DOOR' }]);
    assert.equal(service.readUrl(aliceSha), null);

    // An endpoint nothing answers at fails it too, and the store that checks again turns it back on.
    proxy.close();
    proxy.closeAllConnections();
    assert.equal(await service.probe(), false);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_failures_total 2$/m);
    assert.deepEqual((await incomingKeys()).filter((key) => key.includes('probe-')), [], 'no probe leaves its object behind');
  });
});
