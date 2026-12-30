/**
 * Direct chunk transfer (docs/drive-direct-s3-transfer-design.md §3.1, §3.2, §4.1, §4.3; drive/drive-direct.service.ts,
 * drive/runner-drive.controller.ts, files/s3-file-store.ts, files/file-retention-sweep.ts), through the production
 * apiserver (`node build/main.js`, every guard and pipe) over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates
 * from empty, and a real S3-compatible server, VersityGW (test-support/s3-test-server.ts):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-direct.pg.spec.ts
 *
 * VersityGW 1.10.0 treats the presigned PUT as Ceph RGW 20.2.5 did in the spikes of steps 2 and 4b in all but one thing.
 * With `x-amz-checksum-sha256` and `x-amz-sdk-checksum-algorithm` signed, a changed body answers 400 BadDigest and
 * stores nothing, and HEAD with `x-amz-checksum-mode: ENABLED` returns the checksum it computed; a signed
 * `x-amz-meta-orbit-grant` comes back on HEAD; a signed `If-None-Match: *` refuses a key that exists; an `x-amz-*`
 * header outside the signature is refused. The one thing: RGW hashes the body before it looks at the condition, so
 * bytes that do not match answer 400 whether or not the key exists, and VersityGW answers 412 first, without reading
 * the body, which would tell a writer who has no bytes that the deployment keeps a content. The probe refuses a store
 * that does that (15). So the direct endpoint of this spec is a front before VersityGW that answers a conditional PUT
 * to a key that exists in RGW's order, and passes every other request on as it came. VersityGW has one account, so the
 * signing user of design §4.2 is the store's own key pair here.
 *
 * What this cannot show, and the RGW spike and walk of step 4b do: the bucket's own order of checksum and condition,
 * and what it answers two PUTs to one key at once (exactly one 200). Here the order is the front's.
 *
 * Three apiservers on the one database and bucket, with one JWT secret so a grant of one is a grant of all:
 *   direct  ORBIT_DRIVE_S3_DIRECT_ENDPOINT is the front before the bucket;
 *   unset   no direct endpoint: what every deployment is before it sets one;
 *   broken  the direct endpoint is a server that answers 200 to anything, a store that checks no body.
 *
 *   (1) the probe passes on `direct`, says so in the log and in /metrics, and leaves nothing under incoming/;
 *   (2) every commit — a new file, an overwrite making a version, an append, a retried commit, a batch — lands and reads
 *       back byte for byte with its chunks sent through the door (on `unset`) and sent direct (on `direct`), where each
 *       new chunk is written once, at its own name, and nothing is copied;
 *   (3) a grant answers HELD for content the account holds and writes the staging row, DOOR under 1 MiB, DIRECT
 *       otherwise, with a URL at the direct endpoint for the chunk's own name that signs `If-None-Match: *` and the
 *       grant as metadata, and a drive_direct_grant row; it stamps nothing on file_blob, and answers content another
 *       account keeps exactly as it answers content nobody keeps;
 *   (4) the §3.1 attack: account B takes a grant for a sha256 of A's, sends nothing and confirms: RESEND, no staging row,
 *       B reads the chunk by no route, and A's object is as it was; the same after B is given a key of its own; a grant
 *       forged, or moved to another chunk, staging or account, is refused, as a confirm and as `refused`;
 *   (5) the race: B's grant is taken before A writes the bytes, and B confirms after A's PUT, before A's confirm and
 *       after it: RESEND, and B's commit and reads are refused; a second grant of A's own is not the one that wrote
 *       them either;
 *   (6) a body with one byte changed is refused by the bucket, 400 BadDigest, and its confirm answers RESEND; so is a
 *       body of another length;
 *   (7) an object the bucket returns no checksum or no grant for is not kept: at a chunk's name RESEND and nothing is
 *       deleted, under incoming/ RESEND and it is removed;
 *   (8) quota: a grant whose batch would not fit is refused 507 though each chunk alone fits; what the account's open
 *       grants may still write counts until each is confirmed or its URL closes; a confirm is refused 507 when the room
 *       went between grant and confirm;
 *   (9) a confirm repeated answers KEPT again, with one blob, one row and the grant's row gone; a PUT to a name the
 *       bucket holds answers 412, and asked again the chunk is HELD when the account holds the bytes by then, or gets
 *       a key of its own under incoming/, whose confirm copies nothing over the object already kept;
 *  (10) what a writer without the bytes is answered — by a grant, by the bucket, by a confirm, by a second grant, and
 *       by the room its quota then has — is the same for content the deployment keeps and for content it does not;
 *  (11) a read with `X-Orbit-Direct: 1` answers 307, `Cache-Control: no-store`, to a presigned GET that serves the bytes
 *       and a Range of them; without the header, for bytes deleted, and for another account it answers as before;
 *  (12) `unset`: every grant of new content is DOOR, a read with the header streams, and no probe runs;
 *  (13) `broken`: the probe fails, says so in the log and in /metrics, every grant is DOOR, reads stream, and a confirm
 *       of a grant `direct` gave answers RESEND;
 *  (14) a probe that passed and then fails turns direct off in the same process;
 *  (15) VersityGW itself fails the probe, for answering a body that does not match differently once the key exists;
 *  (16) the retention sweep settles a grant nobody confirmed an hour after its URL closed: bytes its PUT left at the
 *       name get a file_blob row that nothing holds and go after the grace period, under that row; bytes a row names
 *       are never touched; a confirm that comes after the settling still keeps its chunk, and after the bytes went the
 *       name is written again.
 *
 * Not destructive: every row belongs to accounts this run creates, in a bucket and a database of its own. (16) runs the
 * sweep at times ahead of the clock, so it is the last.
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
import { fileGraceMs } from '../files/file-retention';
import { DRIVE_DIRECT_GRANT_SETTLE_MS, FileRetentionSweep } from '../files/file-retention-sweep';
import { FilesService } from '../files/files.service';
import { S3FileStore } from '../files/s3-file-store';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { startS3 } from '../test-support/s3-test-server';
import { DRIVE_CHUNK_GRANT_INVALID, DRIVE_DIRECT_MIN_BYTES, DRIVE_DIRECT_URL_TTL_SECONDS, DriveDirectService } from './drive-direct.service';
import { renderDriveDirectMetrics, resetDriveDirectMetrics } from './drive-direct-metrics';
import { DRIVE_STORAGE_FULL } from './drive-quota.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** A chunk large enough to go direct, of content no other chunk of this run has. */
const big = (extra = 0) => randomBytes(DRIVE_DIRECT_MIN_BYTES + 17 + extra);
/** What a PUT to a chunk's own name signs, and what one to a key under incoming/ signs. */
const SIGNED_AT_NAME = 'content-length;host;if-none-match;x-amz-acl;x-amz-checksum-sha256;x-amz-meta-orbit-grant;x-amz-sdk-checksum-algorithm';
const SIGNED_INCOMING = 'content-length;host;x-amz-acl;x-amz-checksum-sha256;x-amz-sdk-checksum-algorithm';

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

/** The `<Code>` of an S3 error body. */
const codeOf = (answer: Answer): string => /<Code>([^<]*)<\/Code>/.exec(answer.body.toString('utf8'))?.[1] ?? '';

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
  grant?: string;
  url?: string;
  headers?: Record<string, string>;
  expiresAt?: string;
}

test('Drive: direct chunk transfer — grants, confirms, the read redirect, the integrity probe and the sweep', {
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
  /** The store's own request, signed in its headers with its key pair. */
  const asStore = bucket as unknown as {
    send(
      method: string,
      key: string,
      upload?: { body: NodeJS.ReadableStream; sizeBytes: number; sha256: string },
      headers?: Record<string, string>,
      query?: Record<string, string>,
    ): Promise<http.IncomingMessage>;
  };
  /** What the bucket holds under incoming/, by the store's own listing request. */
  const incomingKeys = async (): Promise<string[]> => {
    const response = await asStore.send('GET', '', undefined, {}, { 'list-type': '2', prefix: 'incoming/' });
    let body = '';
    for await (const part of response) body += String(part);
    return [...body.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1]!);
  };
  const holds = async (key: string): Promise<boolean> => {
    const response = await asStore.send('HEAD', key);
    response.resume();
    return response.statusCode === 200;
  };
  /** `body` at `key`, put with the store's own credentials and no checksum header: the bucket keeps no checksum for it. */
  const putAt = async (key: string, body: Buffer) => {
    const temp = path.join(filesDir, `plant-${randomUUID()}`);
    writeFileSync(temp, body);
    const response = await asStore.send('PUT', key, { body: createReadStream(temp), sizeBytes: body.length, sha256: sha256(body) });
    response.resume();
    assert.equal(response.statusCode, 200);
    rmSync(temp);
  };

  /**
   * The bucket as RGW answers a PUT that may only create its key (see the top of this file): a front before VersityGW.
   * A PUT signed `If-None-Match: *` to a key that exists is answered here, 400 BadDigest when its body does not match
   * the checksum it carries and 412 only when it does. Every other request goes on to the bucket as it came, and its
   * signature with it: that covers the front's own host, which the bucket reads from the Host header. A request goes on
   * only once its whole body is here: the bucket refuses some before it has read theirs, and the answer to a body still
   * being written is lost (EPIPE). `acceptAnything` turns the front into a store that checks nothing.
   */
  const startFront = async () => {
    const target = new URL(s3.endpoint);
    let anything = false;
    const server = http.createServer((req, res) => {
      const failed = () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      };
      const passOn = (body: Buffer) => {
        const onward = http.request({ hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        });
        onward.on('error', failed);
        onward.end(body);
      };
      void (async () => {
        const parts: Buffer[] = [];
        for await (const part of req) parts.push(part as Buffer);
        const body = Buffer.concat(parts);
        if (anything) {
          res.writeHead(200).end();
          return;
        }
        if (req.method !== 'PUT' || req.headers['if-none-match'] !== '*') return passOn(body);
        const key = decodeURIComponent(new URL(req.url ?? '/', 'http://front').pathname).slice(s3.bucket.length + 2);
        if (!(await holds(key))) return passOn(body);
        const matches = createHash('sha256').update(body).digest('base64') === req.headers['x-amz-checksum-sha256'];
        res.writeHead(matches ? 412 : 400, { 'content-type': 'application/xml' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${matches ? 'PreconditionFailed' : 'BadDigest'}</Code></Error>`);
      })().catch(failed);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    return {
      endpoint: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
      acceptAnything: () => {
        anything = true;
      },
      close: () => {
        server.close();
        server.closeAllConnections();
      },
    };
  };
  const front = await startFront();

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
    startApiserver(url, jwtSecret, { ...storeEnv, ORBIT_DRIVE_S3_DIRECT_ENDPOINT: front.endpoint }),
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
  const askGrants = (server: Apiserver, token: string, stagingId: string, chunks: Array<Chunk & { refused?: string }>) =>
    door(server)(token, 'POST', `/stagings/${stagingId}/chunk-grants`, { chunks });
  const grantsOf = async (server: Apiserver, token: string, stagingId: string, chunks: Array<Chunk & { refused?: string }>): Promise<Grant[]> =>
    ok(await askGrants(server, token, stagingId, chunks), 'chunk-grants').json.chunks;
  const confirm = (server: Apiserver, token: string, stagingId: string, chunks: Array<Chunk & { grant: string }>) =>
    door(server)(token, 'POST', `/stagings/${stagingId}/chunk-confirms`, { chunks });
  /** What a confirm of one chunk answered for it. */
  const confirmed = async (server: Apiserver, token: string, stagingId: string, chunk: Chunk, grant: Grant, what = 'chunk-confirms') =>
    ok(await confirm(server, token, stagingId, [{ ...chunk, grant: grant.grant! }]), what).json.chunks[0].status as 'KEPT' | 'RESEND';
  const putDoor = async (server: Apiserver, token: string, stagingId: string, idx: number, bytes: Buffer) => {
    const answer = await request('PUT', `http://127.0.0.1:${server.port}/api/runner/drive/stagings/${stagingId}/chunks/${idx}`, {
      authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-orbit-chunk-sha256': sha256(bytes),
    }, bytes);
    return { status: answer.status, json: JSON.parse(answer.body.toString('utf8')) };
  };
  /** The staging's chunk row; the door names a staging by its public id. */
  const stagingRow = (stagingId: string, idx: number) =>
    db.driveStagingChunk.findUnique({ where: { stagingId_idx: { stagingId: toUuid(stagingId), idx } } });
  /** The drive_direct_grant row of a grant to a chunk's name: its key is the grant's first 32 characters. */
  const grantRow = (grant: Grant) => db.driveDirectGrant.findUnique({ where: { grant: grant.grant!.slice(0, 32) } });
  /** Where a grant's PUT goes, in the bucket. */
  const keyOf = (grant: Grant) => new URL(grant.url!).pathname.slice(s3.bucket.length + 2);
  /** The grant's PUT with `bytes`, as a writer sends it. */
  const putGrant = (grant: Grant, bytes: Buffer) => request('PUT', grant.url!, grant.headers!, bytes);

  /**
   * A writer's chunks into a staging: through the chunk door, or as the runner and the mount daemon send them, grant →
   * PUT → confirm, asking again when the bucket holds the name. Answers which way each chunk went.
   */
  const send = async (server: Apiserver, via: 'door' | 'direct', token: string, stagingId: string, chunks: Buffer[], firstIdx = 0) => {
    if (via === 'door') {
      for (const [i, bytes] of chunks.entries()) assert.equal((await putDoor(server, token, stagingId, firstIdx + i, bytes)).status, 200);
      return chunks.map(() => 'door' as const);
    }
    const wanted = refs(chunks, firstIdx);
    const grants = await grantsOf(server, token, stagingId, wanted);
    const went: Array<'name' | 'incoming' | 'held'> = [];
    for (const [i, first] of grants.entries()) {
      let grant = first;
      assert.equal(grant.status, 'DIRECT', `chunk ${grant.idx} of content the account does not hold, 1 MiB or more, goes direct`);
      let put = await putGrant(grant, chunks[i]!);
      if (put.status === 412) {
        [grant] = await grantsOf(server, token, stagingId, [{ ...wanted[i]!, refused: grant.grant }]) as [Grant];
        if (grant.status === 'HELD') {
          went.push('held');
          continue;
        }
        put = await putGrant(grant, chunks[i]!);
      }
      assert.equal(put.status, 200, put.body.toString('utf8'));
      assert.equal(await confirmed(server, token, stagingId, wanted[i]!, grant), 'KEPT');
      went.push(keyOf(grant).startsWith('incoming/') ? 'incoming' : 'name');
    }
    return went;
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

  /** Nothing of `chunk` is `who`'s: no staging row, no read by any route, and no commit that names it. */
  const nothingFor = async (who: { id: string; token: string }, stagingId: string, chunk: Chunk, what: string) => {
    assert.equal(await stagingRow(stagingId, chunk.idx), null, `${what}: no staging row names the chunk`);
    assert.equal(await db.driveStagingChunk.count({ where: { ownerId: who.id, sha256: chunk.sha256 } }), 0, what);
    for (const headers of [{}, { 'x-orbit-direct': '1' }] as Array<Record<string, string>>) {
      refused(await door(direct)(who.token, 'GET', `/chunks/${chunk.sha256}`, undefined, headers), 404, 'DRIVE_CHUNK_NOT_FOUND', `${what}: a read of the chunk`);
      refused(await door(direct)(who.token, 'GET', `/stagings/${stagingId}/chunks/${chunk.idx}`, undefined, headers), 404, 'DRIVE_CHUNK_NOT_FOUND', `${what}: a read of the staging`);
    }
    const stolen = ok(await door(direct)(who.token, 'POST', '/batch', {
      stagingId, items: [{ path: `/taken-${RUN}-${randomUUID()}.bin`, commitId: randomUUID(), chunks: [{ ...chunk, idx: 0 }] }],
    }), 'batch').json.results[0];
    assert.equal(stolen.ok, false, `${what}: a commit naming the chunk`);
    assert.equal(stolen.code, 'DRIVE_CHUNK_NOT_HELD', what);
  };

  await t.test('(1) the probe passes on a store that checks the body and keeps what is at a name, and says so', async () => {
    await probed(direct, true);
    assert.match(direct.output(), /direct chunk transfer is on: the integrity probe of the direct S3 endpoint passed/);
    const metrics = await metricsOf(direct);
    assert.match(metrics, /^orbit_drive_direct_probe_passed 1$/m);
    assert.match(metrics, /^orbit_drive_direct_probe_failures_total 0$/m);
    assert.match(metrics, /^orbit_drive_direct_probe_timestamp_seconds \d+$/m);
    assert.deepEqual(await incomingKeys(), [], 'the probe removes its objects');
    assert.doesNotMatch(direct.output(), /X-Amz-Signature/, 'no signed URL in the log');
  });

  // ── (2) every commit, with its chunks through the door and direct ───────────────────────────────────────────────
  for (const [via, server] of [['door', unset], ['direct', direct]] as const) {
    await t.test(`(2) every commit lands with its chunks sent ${via === 'door' ? 'through the door' : 'direct'}`, async () => {
      const as = door(server);
      const drivePath = `/${via}-${RUN}/big.bin`;
      ok(await as(alice.token, 'POST', '/mkdir', { path: `/${via}-${RUN}`, parents: true }), 'mkdir');
      const went: string[] = [];

      // A new file of two chunks: CONTINUE fills the empty first version.
      const handleId = randomUUID();
      const entry = ok(await as(alice.token, 'POST', '/create', { path: drivePath, handleId }), 'create').json;
      const first = [big(), big(1)];
      let staging = await openStaging(server, alice.token, entry.id);
      went.push(...await send(server, via, alice.token, staging, first));
      const created = ok(await as(alice.token, 'POST', '/commit', {
        commitId: randomUUID(), entryId: entry.id, handleId, mode: 'CONTINUE', baseVersionId: entry.currentVersionId, stagingId: staging, chunks: refs(first),
      }), 'the first commit').json;
      assert.equal(created.newVersion, false);
      assert.equal(created.sizeBytes, first[0]!.length + first[1]!.length);
      assert.ok((await read(server, alice.token, drivePath)).equals(Buffer.concat(first)), 'the new file reads back');

      // An append: one more chunk onto the version just written, no new version.
      const tail = [big(2)];
      staging = await openStaging(server, alice.token, entry.id);
      went.push(...await send(server, via, alice.token, staging, tail, 2));
      const appended = ok(await as(alice.token, 'POST', '/commit', {
        commitId: randomUUID(), entryId: entry.id, mode: 'APPEND', baseVersionId: created.versionId, baseSize: created.sizeBytes, stagingId: staging,
        chunks: refs(tail, 2),
      }), 'the append').json;
      assert.equal(appended.sizeBytes, created.sizeBytes + tail[0]!.length);
      assert.ok((await read(server, alice.token, drivePath)).equals(Buffer.concat([...first, ...tail])), 'the appended file reads back');

      // An overwrite makes a version; the same commit sent again is answered as the first and applied once.
      const second = [big(3)];
      staging = await openStaging(server, alice.token, entry.id);
      went.push(...await send(server, via, alice.token, staging, second));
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
      went.push(...await send(server, via, alice.token, staging, [one, two]));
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
      const all = [...first, ...tail, ...second, one, two];
      for (const bytes of all) {
        assert.equal(await bucket.has(sha256(bytes)), true);
        const blob = await db.fileBlob.findUnique({ where: { sha256: sha256(bytes) } });
        assert.equal(blob?.storage, 's3');
        assert.equal(Number(blob?.sizeBytes), bytes.length);
        // Sent direct, the object at the name is the one the writer's PUT created: it carries a grant, which neither a
        // copy from incoming/ nor the door's own PUT leaves there.
        assert.equal((await bucket.headFile(sha256(bytes)))?.grant !== undefined, via === 'direct');
      }
      assert.deepEqual(went, all.map(() => (via === 'door' ? 'door' : 'name')), 'each new chunk is written once, at its own name');
      assert.deepEqual(await incomingKeys(), [], 'nothing is left under incoming/');
      assert.equal(await db.driveDirectGrant.count({ where: { sha256: { in: all.map(sha256) } } }), 0, 'a confirm lets its grant go');
    });
  }

  // A chunk of Alice's, committed: what the rest reads, redirects to and tries to claim.
  const aliceChunk = big(6);
  const alicePath = `/held-${RUN}/a.bin`;
  ok(await door(direct)(alice.token, 'POST', '/mkdir', { path: `/held-${RUN}`, parents: true }), 'mkdir');
  const aliceEntry = ok(await door(direct)(alice.token, 'POST', '/create', { path: alicePath, handleId: randomUUID() }), 'create').json;
  {
    const staging = await openStaging(direct, alice.token, aliceEntry.id);
    assert.deepEqual(await send(direct, 'direct', alice.token, staging, [aliceChunk]), ['name']);
    ok(await door(direct)(alice.token, 'POST', '/commit', {
      commitId: randomUUID(), entryId: aliceEntry.id, mode: 'OVERWRITE', stagingId: staging, chunks: refs([aliceChunk]),
    }), 'commit');
  }
  const aliceSha = sha256(aliceChunk);
  const aliceRef = { idx: 0, sha256: aliceSha, size: aliceChunk.length };

  await t.test('(3) a grant answers HELD, DOOR or DIRECT to the chunk\'s own name, stamps nothing, and says nothing of another account', async () => {
    const staging = await openStaging(direct, alice.token, aliceEntry.id);
    const small = randomBytes(DRIVE_DIRECT_MIN_BYTES - 1);
    const fresh = big(7);
    const before = Date.now();
    const grants = await grantsOf(direct, alice.token, staging, [
      aliceRef,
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
    // DIRECT: the chunk's own name at the direct endpoint, for five minutes, with the five headers to send. The URL can
    // only create the object, and the object it creates carries the grant.
    const directGrant = grants[2]!;
    const granted = new URL(directGrant.url!);
    assert.equal(granted.origin, front.endpoint);
    assert.equal(granted.pathname, `/${s3.bucket}/files/${sha256(fresh).slice(0, 2)}/${sha256(fresh)}`);
    assert.match(directGrant.grant!, /^[0-9a-f]{96}$/);
    assert.equal(granted.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(granted.searchParams.get('X-Amz-SignedHeaders'), SIGNED_AT_NAME);
    assert.deepEqual(directGrant.headers, {
      'x-amz-checksum-sha256': createHash('sha256').update(fresh).digest('base64'),
      'x-amz-sdk-checksum-algorithm': 'SHA256',
      'x-amz-acl': 'bucket-owner-full-control',
      'if-none-match': '*',
      'x-amz-meta-orbit-grant': directGrant.grant,
    });
    const expires = Date.parse(directGrant.expiresAt!);
    assert.ok(expires >= before + 299_000 && expires <= Date.now() + 301_000, 'expiresAt is five minutes on');
    // The grant's row: what finds an object its PUT leaves unconfirmed, and what counts in the quota check meanwhile.
    const row = await grantRow(directGrant);
    assert.deepEqual(
      { ownerId: row?.ownerId, sha256: row?.sha256, sizeBytes: row?.sizeBytes, expiresAt: row?.expiresAt.toISOString() },
      { ownerId: alice.id, sha256: sha256(fresh), sizeBytes: fresh.length, expiresAt: directGrant.expiresAt },
    );
    assert.equal(await db.driveDirectGrant.count({ where: { ownerId: alice.id, sha256: { in: [aliceSha, sha256(small)] } } }), 0, 'HELD and DOOR write no row');
    // The door still takes the chunk a grant called DOOR.
    assert.equal((await putDoor(direct, alice.token, staging, 1, small)).status, 200);

    // Bob names Alice's content: not HELD (her holding it is not his), and answered as content nobody keeps is, with
    // the same kind of URL. Her blob is not stamped by his asking.
    const stampBefore = (await db.fileBlob.findUniqueOrThrow({ where: { sha256: aliceSha } })).lastReferencedAt;
    const bobStaging = await openStaging(direct, bob.token);
    const nobodys = randomBytes(aliceChunk.length);
    const [forKept, forNobodys] = await grantsOf(direct, bob.token, bobStaging, [aliceRef, { idx: 1, sha256: sha256(nobodys), size: nobodys.length }]);
    for (const [grant, sum] of [[forKept!, aliceSha], [forNobodys!, sha256(nobodys)]] as const) {
      assert.equal(grant.status, 'DIRECT');
      assert.equal(new URL(grant.url!).pathname, `/${s3.bucket}/files/${sum.slice(0, 2)}/${sum}`);
      assert.equal(new URL(grant.url!).searchParams.get('X-Amz-SignedHeaders'), SIGNED_AT_NAME);
      assert.deepEqual(Object.keys(grant).sort(), ['expiresAt', 'grant', 'headers', 'idx', 'status', 'url']);
    }
    assert.deepEqual((await db.fileBlob.findUniqueOrThrow({ where: { sha256: aliceSha } })).lastReferencedAt, stampBefore, 'a grant stamps nothing');
    assert.equal(await db.fileBlob.findUnique({ where: { sha256: sha256(fresh) } }), null, 'a grant makes no file_blob row');

    // A request is at most 64 chunks, each from 1 byte to 8 MiB, of a staging of this runner's.
    const many = Array.from({ length: 65 }, (_, idx) => ({ idx, sha256: sha256(Buffer.from(`${RUN}:${idx}`)), size: 10 }));
    assert.equal((await askGrants(direct, alice.token, staging, many)).status, 400);
    assert.equal((await askGrants(direct, alice.token, staging, [{ idx: 0, sha256: aliceSha, size: 8 * 1024 * 1024 + 1 }])).status, 400);
    assert.equal((await askGrants(direct, alice.token, staging, [{ idx: 0, sha256: aliceSha, size: 0 }])).status, 400);
    refused(await askGrants(direct, bob.token, staging, [aliceRef]), 404, 'DRIVE_STAGING_NOT_FOUND', "another account's staging");
  });

  await t.test('(4) the §3.1 attack: a grant for another account\'s sha256, confirmed without sending bytes, gives nothing', async () => {
    const staging = await openStaging(direct, bob.token);
    const [grant] = await grantsOf(direct, bob.token, staging, [aliceRef]);
    assert.equal(grant!.status, 'DIRECT');
    // Nothing is sent. The object at the name is Alice's, of the length and sha256 Bob named: it carries her grant.
    const hers = await bucket.headFile(aliceSha);
    assert.equal(hers?.sizeBytes, aliceChunk.length);
    assert.equal(hers?.checksumSha256, aliceSha);
    assert.match(hers?.grant ?? '', /^[0-9a-f]{96}$/);
    assert.notEqual(hers?.grant, grant!.grant);
    assert.equal(await confirmed(direct, bob.token, staging, aliceRef, grant!), 'RESEND');
    await nothingFor(bob, staging, aliceRef, 'a grant to the name, nothing sent');

    // He says the bucket refused his PUT and is given a key of his own. With nothing sent there either, nothing again.
    const [own] = await grantsOf(direct, bob.token, staging, [{ ...aliceRef, refused: grant!.grant }]);
    assert.equal(own!.status, 'DIRECT');
    assert.equal(keyOf(own!), `incoming/${own!.grant}`);
    assert.equal(new URL(own!.url!).searchParams.get('X-Amz-SignedHeaders'), SIGNED_INCOMING);
    assert.equal(await confirmed(direct, bob.token, staging, aliceRef, own!), 'RESEND');
    await nothingFor(bob, staging, aliceRef, 'a key of his own, nothing sent');
    // Neither URL makes a copy of her object for him: a copy source outside the signature is refused.
    for (const url of [grant!, own!]) {
      const copy = await request('PUT', url.url!, { ...url.headers!, 'x-amz-copy-source': `/${s3.bucket}/${bucket.keyOf(aliceSha)}` }, randomBytes(aliceChunk.length));
      assert.ok(copy.status >= 400, `a PUT with a copy source it did not sign answered ${copy.status}`);
    }
    assert.equal(await bucket.headIncoming(keyOf(own!)), null);
    assert.equal(await confirmed(direct, bob.token, staging, aliceRef, own!), 'RESEND');
    // Her object is as it was: no confirm deletes what is at a content's name.
    assert.deepEqual(await bucket.headFile(aliceSha), hers);

    // A grant is this chunk's of this staging of this account, and nothing else's.
    const aliceStaging = await openStaging(direct, alice.token);
    const fresh = big(8);
    const mine = { idx: 0, sha256: sha256(fresh), size: fresh.length };
    const [aliceGrant] = await grantsOf(direct, alice.token, aliceStaging, [mine]);
    assert.equal((await putGrant(aliceGrant!, fresh)).status, 200);
    const invalid = async (who: { token: string }, stagingId: string, chunk: Chunk & { grant: string }, what: string) => {
      refused(await confirm(direct, who.token, stagingId, [chunk]), 400, DRIVE_CHUNK_GRANT_INVALID, `${what}, confirmed`);
      const { grant: moved, ...asked } = chunk;
      refused(await askGrants(direct, who.token, stagingId, [{ ...asked, refused: moved }]), 400, DRIVE_CHUNK_GRANT_INVALID, `${what}, named as refused`);
    };
    await invalid(bob, staging, { ...mine, grant: aliceGrant!.grant! }, "Alice's grant, used by Bob in his staging");
    await invalid(alice, aliceStaging, { ...mine, idx: 1, grant: aliceGrant!.grant! }, 'the grant moved to another index');
    await invalid(alice, aliceStaging, { ...mine, sha256: aliceSha, grant: aliceGrant!.grant! }, 'the grant moved to another content');
    await invalid(alice, aliceStaging, { ...mine, size: mine.size - 1, grant: aliceGrant!.grant! }, 'the grant moved to another length');
    await invalid(alice, aliceStaging, { ...mine, grant: randomBytes(48).toString('hex') }, 'a forged grant');
    const otherStaging = await openStaging(direct, alice.token);
    await invalid(alice, otherStaging, { ...mine, grant: aliceGrant!.grant! }, 'the grant moved to another staging');
    refused(await confirm(direct, bob.token, aliceStaging, [{ ...mine, grant: aliceGrant!.grant! }]), 404, 'DRIVE_STAGING_NOT_FOUND', "Alice's staging, confirmed by Bob");
    // Only a grant to a chunk's name can be named as refused: one to a key of its own cannot.
    refused(await askGrants(direct, bob.token, staging, [{ ...aliceRef, refused: own!.grant }]), 400, DRIVE_CHUNK_GRANT_INVALID, 'a grant to an incoming key, named as refused');
    assert.equal((await askGrants(direct, bob.token, staging, [{ ...aliceRef, refused: 'not-a-grant' }])).status, 400);
    assert.equal(await stagingRow(aliceStaging, 0), null, 'none of the refused requests kept anything');
    // The grant itself still stands.
    assert.equal(await confirmed(direct, alice.token, aliceStaging, mine, aliceGrant!), 'KEPT');
  });

  await t.test('(5) the race: a grant taken before another account writes the bytes, confirmed after, gives nothing', async () => {
    for (const bobConfirms of ['before her confirm', 'after her confirm'] as const) {
      const bytes = big(20);
      const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };
      // Bob first, while nothing is at the name; then Alice, who has the bytes. Both grants are to the one name.
      const bobStaging = await openStaging(direct, bob.token);
      const [bobGrant] = await grantsOf(direct, bob.token, bobStaging, [chunk]);
      assert.equal(await bucket.headFile(chunk.sha256), null);
      const aliceStaging = await openStaging(direct, alice.token);
      const [aliceGrant] = await grantsOf(direct, alice.token, aliceStaging, [chunk]);
      assert.equal(keyOf(bobGrant!), keyOf(aliceGrant!));
      assert.equal(keyOf(bobGrant!), bucket.keyOf(chunk.sha256));
      assert.equal((await putGrant(aliceGrant!, bytes)).status, 200);
      if (bobConfirms === 'after her confirm') assert.equal(await confirmed(direct, alice.token, aliceStaging, chunk, aliceGrant!), 'KEPT');

      // What Bob's confirm finds at the name is of the length and sha256 of his grant, and the bucket vouches for it.
      // It was written by her PUT, and says so.
      const there = await bucket.headFile(chunk.sha256);
      assert.equal(there?.sizeBytes, chunk.size);
      assert.equal(there?.checksumSha256, chunk.sha256);
      assert.equal(there?.grant, aliceGrant!.grant);
      assert.equal(await confirmed(direct, bob.token, bobStaging, chunk, bobGrant!, `Bob's confirm ${bobConfirms}`), 'RESEND');
      await nothingFor(bob, bobStaging, chunk, `Bob's confirm ${bobConfirms}`);
      // Nor does it disturb hers: the object is as it was, and her confirm keeps it.
      assert.deepEqual(await bucket.headFile(chunk.sha256), there);
      assert.equal(await confirmed(direct, alice.token, aliceStaging, chunk, aliceGrant!), 'KEPT');
      const kept = await request('GET', `http://127.0.0.1:${direct.port}/api/runner/drive/stagings/${aliceStaging}/chunks/0`, { authorization: `Bearer ${alice.token}` });
      assert.ok(kept.body.equals(bytes));
      // A second confirm of Bob's, now that a row names the bytes: still nothing.
      assert.equal(await confirmed(direct, bob.token, bobStaging, chunk, bobGrant!), 'RESEND');
      await nothingFor(bob, bobStaging, chunk, `Bob's second confirm ${bobConfirms}`);
    }

    // The grant on the object is the one whose PUT wrote it, also between two grants of one account for one chunk.
    const bytes = big(21);
    const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };
    const staging = await openStaging(direct, alice.token);
    const [unused] = await grantsOf(direct, alice.token, staging, [chunk]);
    const [used] = await grantsOf(direct, alice.token, staging, [chunk]);
    assert.equal((await putGrant(used!, bytes)).status, 200);
    assert.equal(await confirmed(direct, alice.token, staging, chunk, unused!), 'RESEND');
    assert.equal(await stagingRow(staging, 0), null);
    assert.equal(await confirmed(direct, alice.token, staging, chunk, used!), 'KEPT');
  });

  await t.test('(6) a body with one byte changed, or of another length, is refused by the bucket and never kept', async () => {
    const staging = await openStaging(direct, alice.token);
    const bytes = big(9);
    const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    const changed = Buffer.from(bytes);
    changed[bytes.length >> 1] ^= 1;
    const put = await putGrant(grant!, changed);
    assert.equal(put.status, 400, put.body.toString('utf8'));
    assert.equal(codeOf(put), 'BadDigest');
    // The changed body under its own checksum, without the signed headers, without one of them, and one byte short: the
    // signature covers each.
    const own = { ...grant!.headers!, 'x-amz-checksum-sha256': createHash('sha256').update(changed).digest('base64') };
    assert.equal((await request('PUT', grant!.url!, own, changed)).status, 403);
    assert.equal((await request('PUT', grant!.url!, {}, changed)).status, 403);
    for (const left of Object.keys(grant!.headers!)) {
      const rest = Object.fromEntries(Object.entries(grant!.headers!).filter(([name]) => name !== left));
      assert.equal((await request('PUT', grant!.url!, rest, bytes)).status, 403, `${left} left out`);
    }
    assert.equal((await request('PUT', grant!.url!, { ...grant!.headers!, 'x-amz-meta-orbit-grant': randomBytes(48).toString('hex') }, bytes)).status, 403, 'another grant as the metadata');
    assert.equal((await putGrant(grant!, bytes.subarray(1))).status, 403);
    assert.equal(await bucket.headFile(chunk.sha256), null, 'a refused PUT stores nothing');
    assert.equal(await confirmed(direct, alice.token, staging, chunk, grant!), 'RESEND');
    assert.equal(await stagingRow(staging, 0), null);
    assert.equal(await db.fileBlob.findUnique({ where: { sha256: chunk.sha256 } }), null);
    assert.equal(await bucket.has(chunk.sha256), false);
    assert.notEqual(await grantRow(grant!), null, 'a grant whose confirm kept nothing stays: its URL may still write');
    // The URL is the grant's key and method only.
    assert.equal((await request('GET', grant!.url!)).status, 403);
  });

  await t.test('(7) an object the bucket returns no checksum or no grant for is not kept: RESEND, never "the store returns none"', async () => {
    const staging = await openStaging(direct, alice.token);
    // The body differs from what was granted by one byte and has the granted length: what a store that ignores the
    // checksum would hold. It is put with the store's own credentials, header-signed, so the bucket keeps no checksum
    // for it; the right bytes put the same way are what the chunk door's own PUT leaves at a name.
    const bytes = big(10);
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };

    // Under incoming/, at the key of a grant of its own: not kept, and removed.
    const [first] = await grantsOf(direct, alice.token, staging, [chunk]);
    const [own] = await grantsOf(direct, alice.token, staging, [{ ...chunk, refused: first!.grant }]);
    for (const planted of [changed, bytes]) {
      await putAt(keyOf(own!), planted);
      const head = await bucket.headIncoming(keyOf(own!));
      assert.equal(head?.sizeBytes, bytes.length);
      assert.equal(head?.checksumSha256, undefined, 'the bucket kept no checksum for a PUT that named none');
      assert.equal(await confirmed(direct, alice.token, staging, chunk, own!), 'RESEND');
      assert.equal(await stagingRow(staging, 0), null);
      assert.equal(await bucket.has(chunk.sha256), false, 'nothing was copied under the name');
      assert.equal(await bucket.headIncoming(keyOf(own!)), null, 'the object nobody vouches for is removed');
    }

    // At the chunk's own name: not kept either, and left where it is. What is at a content's name may be what a row
    // names, so a confirm deletes nothing there.
    for (const planted of [changed, bytes]) {
      await putAt(bucket.keyOf(chunk.sha256), planted);
      const head = await bucket.headFile(chunk.sha256);
      assert.equal(head?.sizeBytes, bytes.length);
      assert.equal(head?.checksumSha256, undefined);
      assert.equal(head?.grant, undefined);
      assert.equal(await confirmed(direct, alice.token, staging, chunk, first!), 'RESEND');
      assert.equal(await stagingRow(staging, 0), null);
      assert.equal(await db.fileBlob.findUnique({ where: { sha256: chunk.sha256 } }), null);
      assert.equal(await bucket.has(chunk.sha256), true, 'a confirm deletes nothing at a content\'s name');
    }
    // The grant's own PUT is refused now, the name being taken, and the object stays as the store's PUT left it.
    assert.equal((await putGrant(first!, bytes)).status, 412);
    assert.equal((await bucket.headFile(chunk.sha256))?.grant, undefined);
    await bucket.remove(chunk.sha256);
  });

  await t.test('(8) quota is checked at the grant, for the batch\'s sum and what open grants may still write, and again at the confirm', async () => {
    const carol = await account('direct-carol');
    const [one, two, three, four] = [big(11), big(12), big(13), big(14)];
    const [a, b, c, d] = refs([one, two, three, four]) as [Chunk, Chunk, Chunk, Chunk];
    const room = (chunks: number) => db.account.update({ where: { id: carol.id }, data: { driveQuotaBytes: BigInt(Math.floor(chunks * one.length)) } });
    // Room for one chunk and a half: each chunk alone fits, the two together do not.
    await room(1.5);
    const staging = await openStaging(direct, carol.token);
    refused(await askGrants(direct, carol.token, staging, [a, b]), 507, DRIVE_STORAGE_FULL, 'a grant for more than fits');
    const [grantA] = await grantsOf(direct, carol.token, staging, [a]);
    assert.equal(grantA!.status, 'DIRECT');
    // The first grant is open: what its URL may still write takes room, though nothing was sent and nothing is kept.
    const full = await askGrants(direct, carol.token, staging, [b]);
    refused(full, 507, DRIVE_STORAGE_FULL, 'a second grant while the first is open');
    assert.match(full.json.message, /0 B of .* is in use, and .* more is being written/);
    assert.equal(full.json.usedBytes, 0);
    // Until its URL closes: a grant past its five minutes counts no longer.
    await db.driveDirectGrant.update({ where: { grant: grantA!.grant!.slice(0, 32) }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    const [grantB] = await grantsOf(direct, carol.token, staging, [b]);
    assert.equal(grantB!.status, 'DIRECT');
    // Or until it is confirmed: from then on the chunk counts as what the Drive keeps, once.
    assert.equal((await putGrant(grantB!, two)).status, 200);
    assert.equal(await confirmed(direct, carol.token, staging, b, grantB!), 'KEPT');
    assert.equal(await grantRow(grantB!), null);
    const kept = await askGrants(direct, carol.token, staging, [c]);
    refused(kept, 507, DRIVE_STORAGE_FULL, 'a grant past what is kept');
    assert.doesNotMatch(kept.json.message, /being written/);
    assert.equal(kept.json.usedBytes, two.length);
    // Room for two chunks and a fifth: one kept, one open, and a third is refused.
    await room(2.2);
    const [grantC] = await grantsOf(direct, carol.token, staging, [c]);
    assert.equal(grantC!.status, 'DIRECT');
    refused(await askGrants(direct, carol.token, staging, [d]), 507, DRIVE_STORAGE_FULL, 'kept, open and asked together are more than fits');
    // A chunk asked about again after a 412 is counted beside its first grant, which is open still: no room for both.
    refused(await askGrants(direct, carol.token, staging, [{ ...c, refused: grantC!.grant }]), 507, DRIVE_STORAGE_FULL, 'asked again without room for twice');

    // The room goes between grant and confirm: the confirm is refused, and its bytes are not kept.
    assert.equal((await putGrant(grantC!, three)).status, 200);
    await room(1.5);
    refused(await confirm(direct, carol.token, staging, [{ ...c, grant: grantC!.grant! }]), 507, DRIVE_STORAGE_FULL, 'a confirm past the quota');
    assert.equal(await stagingRow(staging, 2), null);
    assert.equal(await db.fileBlob.findUnique({ where: { sha256: c.sha256 } }), null);
    // With room again, the same grant's confirm keeps it: the bytes were waiting at their name.
    await room(10);
    assert.equal(await confirmed(direct, carol.token, staging, c, grantC!, 'the confirm, with room'), 'KEPT');
    // Content the account holds is HELD past a full quota: it adds nothing.
    await db.account.update({ where: { id: carol.id }, data: { driveQuotaBytes: 1n } });
    const more = await openStaging(direct, carol.token);
    assert.deepEqual((await grantsOf(direct, carol.token, more, [{ ...b, idx: 5 }])).map((g) => g.status), ['HELD']);
  });

  await t.test('(9) a confirm repeated answers KEPT again; a chunk whose name the bucket holds is asked about again, and nothing is copied over it', async () => {
    const staging = await openStaging(direct, alice.token);
    const bytes = big(15);
    const chunk = { idx: 0, sha256: sha256(bytes), size: bytes.length };
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    assert.equal((await putGrant(grant!, bytes)).status, 200);
    const written = await bucket.headFile(chunk.sha256);
    assert.equal(written?.checksumSha256, chunk.sha256, 'the bucket vouches for what it received');
    assert.equal(written?.grant, grant!.grant, 'and says whose PUT it was');
    const body = [{ ...chunk, grant: grant!.grant! }];
    const [first, racing] = await Promise.all([confirm(direct, alice.token, staging, body), confirm(direct, alice.token, staging, body)]);
    assert.deepEqual(ok(first, 'confirm').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    assert.deepEqual(ok(racing, 'the same confirm at once').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    assert.equal(await grantRow(grant!), null, 'the grant is let go');
    assert.deepEqual(ok(await confirm(direct, alice.token, staging, body), 'the confirm again').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    // A handover to an apiserver whose direct transfer is off answers the repeat the same way.
    assert.deepEqual(ok(await confirm(unset, alice.token, staging, body), 'the confirm on another apiserver').json.chunks, [{ idx: 0, status: 'KEPT' }]);
    assert.equal(await db.driveStagingChunk.count({ where: { stagingId: toUuid(staging) } }), 1);
    const blob = await db.fileBlob.findUniqueOrThrow({ where: { sha256: chunk.sha256 } });
    assert.equal(blob.storage, 's3');
    assert.equal(blob.releasedAt, null);
    const kept = await request('GET', `http://127.0.0.1:${direct.port}/api/runner/drive/stagings/${staging}/chunks/0`, { authorization: `Bearer ${alice.token}` });
    assert.ok(kept.body.equals(bytes), 'the object under the name is the bytes sent');
    assert.deepEqual(await bucket.headFile(chunk.sha256), written, 'no confirm wrote the object again');

    // Bob sends the same bytes himself. The name is taken: his PUT is refused once the bucket has his whole body, and a
    // confirm of that grant keeps nothing for him.
    const modifiedOf = async () => {
      for await (const object of bucket.list()) if (object.sha256 === chunk.sha256) return object.modifiedAt.getTime();
      return assert.fail('the object is listed');
    };
    const before = await modifiedOf();
    await sleep(1_100);
    const bobStaging = await openStaging(direct, bob.token);
    const [atName] = await grantsOf(direct, bob.token, bobStaging, [chunk]);
    const taken = await putGrant(atName!, bytes);
    assert.equal(taken.status, 412, taken.body.toString('utf8'));
    assert.equal(await confirmed(direct, bob.token, bobStaging, chunk, atName!), 'RESEND');
    // Asked again, naming the refused grant: a key of his own, which writes no row, and whose confirm keeps the chunk
    // for him without copying over the object already kept.
    const [own] = await grantsOf(direct, bob.token, bobStaging, [{ ...chunk, refused: atName!.grant }]);
    assert.equal(own!.status, 'DIRECT');
    assert.equal(keyOf(own!), `incoming/${own!.grant}`);
    assert.deepEqual(Object.keys(own!.headers!).sort(), ['x-amz-acl', 'x-amz-checksum-sha256', 'x-amz-sdk-checksum-algorithm']);
    assert.equal(await db.driveDirectGrant.count({ where: { ownerId: bob.id, sha256: chunk.sha256 } }), 1, 'only the grant to the name has a row');
    assert.equal((await putGrant(own!, bytes)).status, 200);
    assert.equal(await confirmed(direct, bob.token, bobStaging, chunk, own!), 'KEPT');
    assert.equal(await modifiedOf(), before, 'CopyObject only when the name is absent');
    assert.deepEqual(await bucket.headFile(chunk.sha256), written);
    assert.equal((await door(direct)(bob.token, 'GET', `/chunks/${chunk.sha256}`)).status, 200, 'Bob, who sent the bytes, reads them');
    assert.deepEqual(await incomingKeys(), []);
    // The writers do those steps themselves.
    const carried = big(16);
    const aliceMore = await openStaging(direct, alice.token);
    assert.deepEqual(await send(direct, 'direct', alice.token, aliceMore, [carried]), ['name']);
    const bobMore = await openStaging(direct, bob.token);
    assert.deepEqual(await send(direct, 'direct', bob.token, bobMore, [carried]), ['incoming']);

    // Asked again once the account holds the bytes — they arrived through the door meanwhile — the chunk is HELD.
    const late = big(17);
    const lateChunk = { idx: 0, sha256: sha256(late), size: late.length };
    const direct1 = await openStaging(direct, alice.token);
    const [early] = await grantsOf(direct, alice.token, direct1, [lateChunk]);
    const viaDoor = await openStaging(direct, alice.token);
    assert.equal((await putDoor(direct, alice.token, viaDoor, 0, late)).status, 200);
    assert.equal((await putGrant(early!, late)).status, 412, 'the door\'s object is at the name');
    assert.deepEqual(await grantsOf(direct, alice.token, direct1, [{ ...lateChunk, refused: early!.grant }]), [{ idx: 0, status: 'HELD' }]);
    assert.equal((await stagingRow(direct1, 0))?.sha256, lateChunk.sha256);
    // The door's own PUT is not conditional: over a chunk a direct PUT wrote and nobody confirmed yet, it leaves the
    // same bytes without the grant, and that grant's confirm answers RESEND.
    const both = big(18);
    const bothChunk = { idx: 1, sha256: sha256(both), size: both.length };
    const [mine] = await grantsOf(direct, alice.token, direct1, [bothChunk]);
    assert.equal((await putGrant(mine!, both)).status, 200);
    assert.equal((await putDoor(direct, bob.token, bobMore, 1, both)).status, 200);
    assert.equal((await bucket.headFile(bothChunk.sha256))?.grant, undefined);
    assert.equal(await confirmed(direct, alice.token, direct1, bothChunk, mine!), 'RESEND');
    assert.equal((await putDoor(direct, alice.token, direct1, 1, both)).status, 200, 'and the writer sends it through the door');
  });

  await t.test('(10) what a writer without the bytes is answered is the same for content the deployment keeps and content it does not', async () => {
    const dave = await account('direct-dave');
    const size = aliceChunk.length;
    await db.account.update({ where: { id: dave.id }, data: { driveQuotaBytes: BigInt(Math.floor(3.5 * size)) } });
    const shape = (grant: Grant, sum: string) => [
      grant.status,
      new URL(grant.url!).pathname.replace(`${sum.slice(0, 2)}/${sum}`, '<name>').replace(grant.grant!, '<grant>'),
      new URL(grant.url!).searchParams.get('X-Amz-SignedHeaders'),
      Object.keys(grant).sort().join(),
      Object.keys(grant.headers!).sort().join(),
    ].join(' ');
    /** Everything Dave, who knows a sha256 and a length and has no bytes, can ask and be told. */
    const told = async (sum: string): Promise<string[]> => {
      const seen: string[] = [];
      const chunk = { idx: 0, sha256: sum, size };
      const staging = await openStaging(direct, dave.token);
      const [grant] = await grantsOf(direct, dave.token, staging, [chunk]);
      seen.push(`grant: ${shape(grant!, sum)}`);
      const wrong = await putGrant(grant!, randomBytes(size));
      seen.push(`bytes that are not the chunk's, to the name: ${wrong.status} ${codeOf(wrong)}`);
      seen.push(`confirm: ${await confirmed(direct, dave.token, staging, chunk, grant!)}`);
      const [again] = await grantsOf(direct, dave.token, staging, [{ ...chunk, refused: grant!.grant }]);
      seen.push(`asked again: ${shape(again!, sum)}`);
      const wrongAgain = await putGrant(again!, randomBytes(size));
      seen.push(`bytes that are not the chunk's, to the key of his own: ${wrongAgain.status} ${codeOf(wrongAgain)}`);
      seen.push(`confirm: ${await confirmed(direct, dave.token, staging, chunk, again!)}`);
      // The room his quota has left: grants of other content until one is refused.
      let more = 0;
      for (;; more += 1) {
        assert.ok(more < 10);
        const reply = await askGrants(direct, dave.token, staging, [{ idx: 1 + more, sha256: sha256(randomBytes(32)), size }]);
        if (reply.status === 507) break;
        ok(reply, 'a grant of other content');
      }
      seen.push(`then ${more} more grants fit`);
      await nothingFor(dave, staging, chunk, 'a writer without the bytes');
      // The next walk starts where this one did.
      await db.driveDirectGrant.updateMany({ where: { ownerId: dave.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
      return seen;
    };
    const forNobodys = await told(sha256(randomBytes(size)));
    const forKept = await told(aliceSha);
    assert.deepEqual(forKept, forNobodys);
    // And it is what the design says: refused as a bad body both times, and the first grant counted until its URL closes.
    assert.deepEqual(forKept, [
      `grant: DIRECT /${s3.bucket}/files/<name> ${SIGNED_AT_NAME} expiresAt,grant,headers,idx,status,url if-none-match,x-amz-acl,x-amz-checksum-sha256,x-amz-meta-orbit-grant,x-amz-sdk-checksum-algorithm`,
      "bytes that are not the chunk's, to the name: 400 BadDigest",
      'confirm: RESEND',
      `asked again: DIRECT /${s3.bucket}/incoming/<grant> ${SIGNED_INCOMING} expiresAt,grant,headers,idx,status,url x-amz-acl,x-amz-checksum-sha256,x-amz-sdk-checksum-algorithm`,
      "bytes that are not the chunk's, to the key of his own: 400 BadDigest",
      'confirm: RESEND',
      'then 2 more grants fit',
    ]);
  });

  await t.test('(11) a read that asks for it is redirected to a presigned GET; every other read answers as before', async () => {
    const chunkRoute = `http://127.0.0.1:${direct.port}/api/runner/drive/chunks/${aliceSha}`;
    const auth = { authorization: `Bearer ${alice.token}` };
    const redirected = await request('GET', chunkRoute, { ...auth, 'x-orbit-direct': '1' });
    assert.equal(redirected.status, 307);
    assert.equal(redirected.headers['cache-control'], 'no-store');
    assert.equal(redirected.body.length, 0);
    const location = new URL(String(redirected.headers.location));
    assert.equal(location.origin, front.endpoint);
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
    assert.equal((await grantsOf(direct, alice.token, staging, [aliceRef]))[0]!.status, 'HELD');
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
    const gone = big(19);
    const goneStaging = await openStaging(direct, alice.token);
    await send(direct, 'direct', alice.token, goneStaging, [gone]);
    await db.fileBlob.update({ where: { sha256: sha256(gone) }, data: { bytesDeletedAt: new Date() } });
    refused(await door(direct)(alice.token, 'GET', `/stagings/${goneStaging}/chunks/0`, undefined, { 'x-orbit-direct': '1' }), 410, 'DRIVE_CHUNK_GONE', 'bytes deleted');
    await db.fileBlob.update({ where: { sha256: sha256(gone) }, data: { bytesDeletedAt: null } });
  });

  await t.test('(12) with no direct endpoint set nothing changes: every chunk through the door, every read streamed', async () => {
    assert.doesNotMatch(unset.output(), /direct chunk transfer|integrity probe/, 'no probe runs');
    assert.doesNotMatch(await metricsOf(unset), /orbit_drive_direct_/);
    const staging = await openStaging(unset, alice.token);
    const fresh = big(22);
    const grants = await grantsOf(unset, alice.token, staging, [
      { idx: 0, sha256: sha256(fresh), size: fresh.length },
      { idx: 1, sha256: aliceSha, size: aliceChunk.length },
    ]);
    assert.deepEqual(grants, [{ idx: 0, status: 'DOOR' }, { idx: 1, status: 'HELD' }]);
    assert.equal(await db.driveDirectGrant.count({ where: { sha256: sha256(fresh) } }), 0, 'DOOR writes no row');
    assert.equal((await putDoor(unset, alice.token, staging, 0, fresh)).status, 200);
    const read = await request('GET', `http://127.0.0.1:${unset.port}/api/runner/drive/chunks/${aliceSha}`, {
      authorization: `Bearer ${alice.token}`, 'x-orbit-direct': '1',
    });
    assert.equal(read.status, 200);
    assert.equal(read.headers.location, undefined);
    assert.ok(read.body.equals(aliceChunk));
    // A grant another apiserver gave is not kept here: the writer sends the chunk again.
    const other = big(23);
    const chunk = { idx: 2, sha256: sha256(other), size: other.length };
    const [grant] = await grantsOf(direct, alice.token, staging, [chunk]);
    assert.equal((await putGrant(grant!, other)).status, 200);
    assert.equal(await confirmed(unset, alice.token, staging, chunk, grant!), 'RESEND');
    // Asked again there, the chunk is the door's too.
    assert.deepEqual(await grantsOf(unset, alice.token, staging, [{ ...chunk, refused: grant!.grant }]), [{ idx: 2, status: 'DOOR' }]);
    assert.equal(await confirmed(direct, alice.token, staging, chunk, grant!), 'KEPT');
  });

  await t.test('(13) a store that accepts a changed body fails the probe, and direct transfer stays off', async () => {
    await probed(broken, false);
    assert.match(broken.output(), /direct chunk transfer is off, chunks go through the apiserver: the integrity probe failed: the bucket accepted a body with one byte changed/);
    assert.doesNotMatch(broken.output(), /X-Amz-Signature/);
    const metrics = await metricsOf(broken);
    assert.match(metrics, /^orbit_drive_direct_probe_passed 0$/m);
    assert.match(metrics, /^orbit_drive_direct_probe_failures_total 1$/m);
    const staging = await openStaging(broken, alice.token);
    const fresh = big(24);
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
    assert.equal((await putGrant(grant!, fresh)).status, 200);
    assert.equal(await confirmed(broken, alice.token, staging, chunk, grant!), 'RESEND');
    assert.equal(await stagingRow(staging, 0), null);
    // The door still works there.
    assert.equal((await putDoor(broken, alice.token, staging, 0, fresh)).status, 200);
  });

  const config = { get: () => jwtSecret } as unknown as ConfigService;
  const heldNothing = { heldChunks: async () => [] };
  /** A DriveDirectService of this process whose direct endpoint is `endpoint`. */
  const serviceAt = (endpoint: string) => new DriveDirectService(config, db as never, new FilesService(db as never, {
    dir: filesDir, storage: 's3', s3, s3Direct: { endpoint, accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
  }), heldNothing as never, {} as never);

  await t.test('(14) a probe that passed and then fails turns direct transfer off in the same process', async () => {
    // A front of its own, until it is told to accept everything instead.
    const own = await startFront();
    const service = serviceAt(own.endpoint);
    resetDriveDirectMetrics();
    assert.equal(service.on, false, 'off until a probe has passed');
    assert.equal(service.readUrl(aliceSha), null);
    const staging = toUuid(await openStaging(direct, alice.token));
    const fresh = big(25);
    const chunk = { idx: 0, sha256: sha256(fresh), size: fresh.length };
    assert.deepEqual((await service.grant(alice.id, staging, [chunk])).chunks, [{ idx: 0, status: 'DOOR' }]);

    assert.equal(await service.probe(), true);
    assert.equal(service.on, true);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_passed 1$/m);
    assert.equal((await service.grant(alice.id, staging, [chunk])).chunks[0]!.status, 'DIRECT');
    assert.equal(new URL(service.readUrl(aliceSha)!).origin, own.endpoint, 'the signed host is the direct endpoint\'s');

    own.acceptAnything();
    assert.equal(await service.probe(), false);
    assert.equal(service.on, false);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_passed 0$/m);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_failures_total 1$/m);
    assert.deepEqual((await service.grant(alice.id, staging, [chunk])).chunks, [{ idx: 0, status: 'DOOR' }]);
    assert.equal(service.readUrl(aliceSha), null);

    // An endpoint nothing answers at fails it too.
    own.close();
    assert.equal(await service.probe(), false);
    assert.match(renderDriveDirectMetrics(), /^orbit_drive_direct_probe_failures_total 2$/m);
    assert.deepEqual((await incomingKeys()).filter((key) => key.includes('probe-')), [], 'no probe leaves its object behind');
  });

  await t.test('(15) a store that says a name is taken before it has checked the body fails the probe: VersityGW itself', async () => {
    const service = serviceAt(s3.endpoint);
    const runProbe = () => (service as unknown as { runProbe(): Promise<void> }).runProbe();
    await assert.rejects(runProbe, /the bucket answers a body that does not match its checksum differently once the key exists/);
    assert.equal(await service.probe(), false);
    assert.equal(service.on, false);
    const staging = toUuid(await openStaging(direct, alice.token));
    const fresh = big(26);
    assert.deepEqual((await service.grant(alice.id, staging, [{ idx: 0, sha256: sha256(fresh), size: fresh.length }])).chunks, [{ idx: 0, status: 'DOOR' }]);
    assert.deepEqual((await incomingKeys()).filter((key) => key.includes('probe-')), [], 'no probe leaves its object behind');
  });

  await t.test('(16) the sweep settles a grant nobody confirmed: bytes left at a name get a row nothing holds and go after the grace period', async () => {
    const files = new FilesService(db as never, { dir: filesDir, storage: 's3', s3 });
    const sweep = new FileRetentionSweep(db as never, files);
    const grace = fileGraceMs(files.config);
    /** An hour, and a minute, after a URL granted now has closed. */
    const settled = () => new Date(Date.now() + DRIVE_DIRECT_URL_TTL_SECONDS * 1000 + DRIVE_DIRECT_GRANT_SETTLE_MS + 60_000);
    // What the subtests above left unconfirmed is settled first, so the counts below are this one's.
    await sweep.sweep(settled());
    assert.equal(await db.driveDirectGrant.count(), 0);

    // Five grants nobody confirms in time:
    //   orphan  its PUT wrote the chunk;
    //   late    its PUT wrote the chunk, and its confirm comes after the sweep;
    //   unsent  nothing was sent;
    //   plain   an object the bucket has no checksum for is at the name;
    //   Bob's   for the chunk Alice keeps, whose row has the bytes.
    const staging = await openStaging(direct, alice.token);
    const [orphan, late, unsent, plain] = [big(27), big(28), big(29), big(30)];
    const chunks = refs([orphan, late, unsent, plain]) as [Chunk, Chunk, Chunk, Chunk];
    const grants = await grantsOf(direct, alice.token, staging, chunks) as [Grant, Grant, Grant, Grant];
    assert.equal((await putGrant(grants[0], orphan)).status, 200);
    assert.equal((await putGrant(grants[1], late)).status, 200);
    await putAt(bucket.keyOf(chunks[3].sha256), plain);
    const bobStaging = await openStaging(direct, bob.token);
    const [bobGrant] = await grantsOf(direct, bob.token, bobStaging, [aliceRef]);
    assert.equal(await db.driveDirectGrant.count(), 5);
    const blobOf = (bytes: Buffer) => db.fileBlob.findUnique({ where: { sha256: sha256(bytes) } });
    assert.equal(await blobOf(orphan), null, 'bytes at a name that no row names: only the grant\'s row points at them');

    // Too early: the URLs are open, or closed for less than an hour, and a PUT through one may still be on its way.
    for (const early of [new Date(), new Date(Date.now() + DRIVE_DIRECT_URL_TTL_SECONDS * 1000 + DRIVE_DIRECT_GRANT_SETTLE_MS - 60_000)]) {
      assert.equal((await sweep.sweep(early)).adopted, 0);
      assert.equal(await db.driveDirectGrant.count(), 5);
      assert.equal(await blobOf(orphan), null);
    }
    // A bucket that cannot be asked: the grants wait for the next sweep, but for the one whose content a row has.
    const unreachable = new FileRetentionSweep(db as never, new FilesService(db as never, { dir: filesDir, storage: 's3', s3: { ...s3, endpoint: 'http://127.0.0.1:1' } }));
    assert.equal((await unreachable.sweep(settled())).adopted, 0);
    assert.equal(await db.driveDirectGrant.count(), 4);
    assert.equal(await grantRow(bobGrant!), null);
    assert.equal(await blobOf(orphan), null);

    // An hour after the URLs closed.
    const aliceBlob = await db.fileBlob.findUniqueOrThrow({ where: { sha256: aliceSha } });
    const at = settled();
    const done = await sweep.sweep(at);
    assert.equal(done.adopted, 2, 'the two chunks the bucket vouches for');
    assert.equal(done.deleted, 0);
    assert.equal(await db.driveDirectGrant.count(), 0, 'every grant is settled');
    for (const bytes of [orphan, late]) {
      const blob = await blobOf(bytes);
      assert.equal(blob?.storage, 's3');
      assert.equal(Number(blob?.sizeBytes), bytes.length);
      assert.deepEqual(blob?.releasedAt, at, 'nothing holds it: the same sweep marks it released');
      assert.equal(blob?.bytesDeletedAt, null);
      assert.equal(await bucket.has(sha256(bytes)), true, 'settling deletes nothing');
    }
    assert.equal(await blobOf(unsent), null);
    assert.equal(await blobOf(plain), null, 'an object without the bucket\'s checksum is not known to be those bytes');
    assert.equal(await bucket.has(chunks[3].sha256), true);
    // The chunk a row names: nothing was done to it, not a stamp.
    assert.deepEqual(await db.fileBlob.findUniqueOrThrow({ where: { sha256: aliceSha } }), aliceBlob);

    // A confirm that comes now, its grant settled and gone: the bytes are at the name with the grant on them.
    assert.equal(await confirmed(direct, alice.token, staging, chunks[1], grants[1], 'a confirm after the settling'), 'KEPT');
    assert.equal((await blobOf(late))?.releasedAt, null, 'held now');
    // A writer of the orphan's content before its bytes go finds the name taken, and its chunk is kept without a copy.
    const other = await openStaging(direct, bob.token);
    assert.deepEqual(await send(direct, 'direct', bob.token, other, [orphan]), ['incoming']);
    assert.equal((await blobOf(orphan))?.releasedAt, null);
    await db.driveStagingChunk.deleteMany({ where: { stagingId: toUuid(other) } });
    await sweep.sweep(at);
    assert.deepEqual((await blobOf(orphan))?.releasedAt, at, 'released again once Bob\'s write is gone');

    // The grace period later, with Alice's staging still in use: the orphan's bytes go, under its row. What a row
    // names stays.
    const afterGrace = new Date(at.getTime() + grace + 60_000);
    await db.driveStaging.update({ where: { id: toUuid(staging) }, data: { touchedAt: afterGrace } });
    const later = await sweep.sweep(afterGrace);
    assert.ok(later.deleted >= 1);
    assert.equal(later.failed, 0);
    assert.notEqual((await blobOf(orphan))?.bytesDeletedAt, null);
    assert.equal(await bucket.has(chunks[0].sha256), false, 'the unconfirmed bytes are gone');
    for (const kept of [late, aliceChunk]) {
      assert.equal((await blobOf(kept))?.bytesDeletedAt, null);
      assert.equal(await bucket.has(sha256(kept)), true, 'bytes a row names are never deleted');
    }
    assert.ok((await read(direct, alice.token, alicePath)).equals(aliceChunk));

    // The old grant's confirm finds nothing now. The name is free again: a new grant's PUT creates it, and is kept.
    assert.equal(await confirmed(direct, alice.token, staging, chunks[0], grants[0]), 'RESEND');
    assert.equal(await stagingRow(staging, 0), null);
    const [anew] = await grantsOf(direct, alice.token, staging, [chunks[0]]);
    assert.equal((await putGrant(anew!, orphan)).status, 200);
    assert.equal(await confirmed(direct, alice.token, staging, chunks[0], anew!), 'KEPT');
    assert.equal((await blobOf(orphan))?.bytesDeletedAt, null);
    assert.equal((await bucket.headFile(chunks[0].sha256))?.grant, anew!.grant);
  });
});
