/**
 * What a transcript's link to a file reads to tell a folder from a file: `GET /attachments/:id/folder`, held against the
 * production apiserver over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/attachments/attachment-folder.pg.spec.ts
 *
 *   (1) a folder bundle's manifest answers the folder: its name without `.json`, its label, every file by path, ids public;
 *   (2) a file, a file in a folder included, answers `{ folder: null }`;
 *   (3) an expired file is still listed, with its date, since nothing here reads the file store;
 *   (4) another account, and an id that names nothing, get the same 404.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `attachment-folder-${RUN}`;

const b62 = (id: string) => uuidToBase62(id);

test('a link to a folder bundle', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = PROVIDER_SECRET_KEY;
  const dir = mkdtempSync(path.join(tmpdir(), 'orbit-attachment-folder-'));
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  const jwtSecret = `attachment-folder-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, {
    PROVIDER_SECRET_KEY,
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    ORBIT_DRIVE_BACKEND: 'local',
    ORBIT_DRIVE_DIR: dir,
  });
  const api = server;

  const accountOf = async (name: string) => {
    const ownerId = randomUUID();
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    const token = `${runnerId}-${RUN}`;
    const email = `${name}-${RUN}@attachment-folder.invalid`;
    await db.user.create({ data: { id: ownerId, email, name, passwordHash: 'x' } });
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() + 3_600_000),
        tokenHash: createHash('sha256').update(token).digest('hex'),
      },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name, enabled: true } });
    return { ownerId, runnerId, workspaceId, token, bearer: await new JwtService({ secret: jwtSecret }).signAsync({ sub: ownerId, email }) };
  };
  const owner = await accountOf('owner');
  const stranger = await accountOf('stranger');

  const sessionId = randomUUID();
  await db.session.create({
    data: {
      id: sessionId, title: 'shots', prompt: 'shots', ownerId: owner.ownerId, creatorId: owner.ownerId, workspaceId: owner.workspaceId,
      assignedRunnerId: owner.runnerId, turnState: null, startedAt: new Date(), runtimeSessionId: `runtime-${sessionId}`, provider: 'claude',
    },
  });

  const uploaded = async (name: string, type: string, bytes: Buffer): Promise<string> => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type }), name);
    const response = await fetch(`http://127.0.0.1:${api.port}/api/runner/sessions/${b62(sessionId)}/files`, {
      method: 'POST', headers: { authorization: `Bearer ${owner.token}` }, body: form,
    });
    const text = await response.text();
    assert.equal(response.status, 201, `${name} answered ${response.status}: ${text.slice(0, 400)}`);
    return b62(toUuid(JSON.parse(text).id));
  };
  const after = await uploaded('after.png', 'image/png', Buffer.from('after'));
  const before = await uploaded('before.png', 'image/png', Buffer.from('before'));
  const log = await uploaded('console.json', 'application/json', Buffer.from('{}'));
  const alone = await uploaded('alone.png', 'image/png', Buffer.from('alone'));
  const made = await call(api, 'POST', `/api/runner/sessions/${b62(sessionId)}/file-bundles`, owner.token, {
    name: 'sbs-live',
    label: 'before vs after',
    files: [
      { path: 'pages/02-after.png', id: after },
      { path: 'pages/01-before.png', id: before },
      { path: 'console.json', id: log },
    ],
  });
  assert.equal(made.status, 201, made.text.slice(0, 400));
  const folderId = b62(toUuid(made.json.id));
  const folderOf = (id: string, bearer = owner.bearer) => call(api, 'GET', `/api/attachments/${id}/folder`, bearer);

  await t.test('(1) a folder answers its files by path', async () => {
    const reply = await folderOf(folderId);
    assert.equal(reply.status, 200, reply.text.slice(0, 400));
    assert.deepEqual(reply.json, {
      folder: {
        id: folderId,
        name: 'sbs-live',
        label: 'before vs after',
        files: [
          { id: log, path: 'console.json', mimeType: 'application/json', sizeBytes: 2, expiredAt: null },
          { id: before, path: 'pages/01-before.png', mimeType: 'image/png', sizeBytes: 6, expiredAt: null },
          { id: after, path: 'pages/02-after.png', mimeType: 'image/png', sizeBytes: 5, expiredAt: null },
        ],
      },
    });
  });

  await t.test('(2) a file, in a folder or not, answers no folder', async () => {
    for (const id of [alone, before]) {
      const reply = await folderOf(id);
      assert.equal(reply.status, 200, reply.text.slice(0, 400));
      assert.deepEqual(reply.json, { folder: null });
    }
  });

  await t.test('(3) an expired file is still listed, with its date', async () => {
    const at = new Date('2026-11-01T00:00:00.000Z');
    await db.attachment.update({ where: { id: toUuid(before) }, data: { expiredAt: at } });
    const reply = await folderOf(folderId);
    assert.equal(reply.status, 200, reply.text.slice(0, 400));
    assert.equal(reply.json.folder.files[1].expiredAt, at.toISOString());
  });

  await t.test('(4) another account, and an id that names nothing, get the same 404', async () => {
    const theirs = await folderOf(folderId, stranger.bearer);
    const none = await folderOf(b62(randomUUID()));
    assert.equal(theirs.status, 404);
    assert.equal(none.status, 404);
    assert.equal(theirs.text, none.text);
  });
});
