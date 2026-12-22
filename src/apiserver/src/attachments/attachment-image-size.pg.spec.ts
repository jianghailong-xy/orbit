/**
 * An image's size in pixels, kept at upload (migration 2335) and written into the transcript events that show it, held
 * against the production apiserver over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/attachments/attachment-image-size.pg.spec.ts
 *
 *   (1) a PNG uploaded by the owner (POST /attachments) and a JPEG uploaded by the runner (POST /runner/sessions/:id/files)
 *       keep their pixel sizes, read from their headers; the file the runner's upload answers carries them;
 *   (2) a file that is no image, and an image whose header states nothing, keep none;
 *   (3) a user event's `attachments[]` items, and a reply's `orbit-attachment:` links (`imageSizes`), carry the sizes
 *       the rows know, in the events a client reads back, whatever the id's spelling; another account's image adds nothing;
 *   (4) an event naming no image with a size is stored as it was sent.
 *
 * The runner's batch is handed to RunnerApiController.events in this process: over HTTPS the daemon's events route
 * answers only the link gateway's internal listener, which forwards to this same handler (runner-link-required.ts), and
 * both reach the one ingest (ingestSteps) that adds the sizes. The uploads and the read back go over HTTP.
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';

import { JwtService } from '@nestjs/jwt';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { ProviderPlanUsageService } from '../providers/plan-usage.service';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `attachment-image-size-${RUN}`;

const MIGRATION = readFileSync(path.resolve(__dirname, '../../prisma/migrations/2335_attachment_image_size/migration.sql'), 'utf8');

/** A real PNG, `width` × `height`, every pixel grey: signature, IHDR, IDAT and IEND, each with its CRC. */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // greyscale
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A real 40 × 24 JPEG (Pillow, quality 10). */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI////////////////////////////////////////////////////'
  + '2wBDAVVaWnhpeOuCguv/////////////////////////////////////////////////////////////////////////wAARCAAYACgDASIAAhEBAxEB/8QA'
  + 'HwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2Jyggk'
  + 'KFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8'
  + 'jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEE'
  + 'BSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiI'
  + 'mKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwBlFFFSbhRRRQAUUUUAF'
  + 'FFFABRRRQAUUUUAf//Z',
  'base64',
);

const b62 = (id: string) => uuidToBase62(id);

test('2335 adds width and height to attachment, nullable, with nothing to backfill', () => {
  assert.match(MIGRATION, /ALTER TABLE "attachment" ADD COLUMN "width" INTEGER;/);
  assert.match(MIGRATION, /ALTER TABLE "attachment" ADD COLUMN "height" INTEGER;/);
  assert.doesNotMatch(MIGRATION, /NOT NULL|DEFAULT|UPDATE/);
});

test('an image keeps its size at upload, and the transcript events showing it carry it', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = PROVIDER_SECRET_KEY;
  const dir = mkdtempSync(path.join(tmpdir(), 'orbit-attachment-image-size-'));
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  });
  const jwtSecret = `attachment-image-size-${randomUUID()}`;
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
    const email = `${name}-${RUN}@attachment-image-size.invalid`;
    await db.user.create({ data: { id: ownerId, email, name, passwordHash: 'x' } });
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() + 3_600_000),
        tokenHash: createHash('sha256').update(token).digest('hex'),
      },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name, enabled: true } });
    const sessionId = randomUUID();
    await db.session.create({
      data: {
        id: sessionId, title: 'pictures', prompt: 'pictures', ownerId, creatorId: ownerId, workspaceId,
        assignedRunnerId: runnerId, turnState: null, startedAt: new Date(), runtimeSessionId: `runtime-${sessionId}`, provider: 'claude',
      },
    });
    return {
      ownerId, runnerId, sessionId, token,
      bearer: await new JwtService({ secret: jwtSecret }).signAsync({ sub: ownerId, email }),
    };
  };
  const owner = await accountOf('owner');
  const stranger = await accountOf('stranger');

  const post = async (route: string, bearer: string, name: string, type: string, bytes: Buffer) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type }), name);
    const response = await fetch(`http://127.0.0.1:${api.port}/api${route}`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: form,
    });
    const text = await response.text();
    assert.equal(response.status, 201, `${name} answered ${response.status}: ${text.slice(0, 400)}`);
    return JSON.parse(text) as Record<string, unknown>;
  };
  /** The owner's composer upload: POST /attachments?sessionId=…, answering `{ id }`. */
  const ownerUpload = async (who: typeof owner, name: string, type: string, bytes: Buffer) =>
    toUuid(String((await post(`/attachments?sessionId=${b62(who.sessionId)}`, who.bearer, name, type, bytes)).id));
  const sizeOf = (id: string) => db.attachment.findUniqueOrThrow({ where: { id }, select: { width: true, height: true } });

  const shot = await ownerUpload(owner, 'shot.png', 'image/png', png(1280, 800));
  const theirs = await ownerUpload(stranger, 'theirs.png', 'image/png', png(300, 300));
  const notes = await ownerUpload(owner, 'notes.txt', 'text/plain', Buffer.from('not a picture'));
  const broken = await ownerUpload(owner, 'broken.png', 'image/png', Buffer.from('no header here'));
  // The runner's upload of a reply's picture (codex_artifacts.go, file_tools.go): the file it answers is FileView.
  const ranFile = await post(`/runner/sessions/${b62(owner.sessionId)}/files`, owner.token, 'chart.jpg', 'image/jpeg', JPEG);
  const chart = toUuid(String(ranFile.id));

  await t.test('(1) a PNG and a JPEG keep their pixel sizes, and the runner upload answers them', async () => {
    assert.deepEqual(await sizeOf(shot), { width: 1280, height: 800 });
    assert.deepEqual(await sizeOf(chart), { width: 40, height: 24 });
    assert.equal(ranFile.width, 40);
    assert.equal(ranFile.height, 24);
  });

  await t.test('(2) a file that is no image, and an image whose header states nothing, keep none', async () => {
    assert.deepEqual(await sizeOf(notes), { width: null, height: null });
    assert.deepEqual(await sizeOf(broken), { width: null, height: null });
  });

  // The runner's echo of a user turn (any engine: `userEvent["attachments"] = refs`) and its reply. The ids come as the
  // runner has them, uuids, and in a link as an agent may write one, base62.
  // What the live broadcast hands every open client: the same events, as they were stored.
  const published: Array<{ seq: number; payload: Record<string, any> }> = [];
  const realtime = new Proxy({}, {
    get: (_target, key) => {
      if (key === 'then') return undefined;
      if (key === 'publishBatch') {
        return async (_session: string, events: Array<{ seq: number; payload: Record<string, any> }>) => {
          published.push(...events);
        };
      }
      return () => undefined;
    },
  }) as RealtimeService;
  const prisma = db as unknown as PrismaService;
  const queue = new QueueService(prisma, realtime, new ProviderPlanUsageService(realtime));
  const runnerApi = new RunnerApiController(
    prisma, queue, realtime,
    { notifyApprovalRequest: async () => undefined } as never,
    {} as never,
    { expand: async (_owner: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _id: string, content?: string) => content } as never,
    undefined, undefined, undefined, undefined,
    new SessionsService(prisma, queue, realtime),
  );
  await runnerApi.events({ id: owner.runnerId, ownerId: owner.ownerId } as never, owner.sessionId, {
    events: [
      {
        seq: 1, type: 'user', ts: new Date().toISOString(),
        payload: {
          text: 'see these',
          attachments: [
            { id: shot, mime: 'image/png', name: 'shot.png' },
            { id: notes, mime: 'text/plain', name: 'notes.txt' },
            { id: theirs, mime: 'image/png' },
          ],
        },
      },
      {
        seq: 2, type: 'assistant', ts: new Date().toISOString(),
        payload: {
          text: `The chart:\n\n![chart](orbit-attachment:${b62(chart)})\n\nand the shot ![shot](orbit-attachment:${shot}), `
            + `not ![theirs](orbit-attachment:${theirs}) nor [notes](orbit-attachment:${notes} "notes.txt").`,
        },
      },
      { seq: 3, type: 'assistant', ts: new Date().toISOString(), payload: { text: `Only ![that](orbit-attachment:${b62(broken)}).` } },
    ],
  } as never);

  const page = async (query: string) => {
    const reply = await call(api, 'GET', `/api/sessions/${b62(owner.sessionId)}/events/page?${query}`, owner.bearer);
    assert.equal(reply.status, 200, reply.text.slice(0, 400));
    return new Map((reply.json.events as Array<{ seq: number; payload: Record<string, any> }>).map((e) => [e.seq, e.payload]));
  };

  await t.test('(3) a message\'s attachments and a reply\'s links carry the sizes the owner\'s rows know', async () => {
    const live = new Map(published.map((event) => [event.seq, event.payload]));
    for (const [query, events] of [
      ['tail=50', await page('tail=50')],
      ['tail=50&maxPayload=2000', await page('tail=50&maxPayload=2000')],
      ['the live broadcast', live],
    ] as const) {
      const refs = events.get(1)!.attachments as Array<Record<string, unknown>>;
      assert.equal(refs.length, 3);
      assert.deepEqual([refs[0].width, refs[0].height], [1280, 800], query);
      assert.equal(refs[0].mime, 'image/png', 'the ref keeps what the runner wrote');
      assert.equal('width' in refs[1], false, 'a text file has no size');
      assert.equal('width' in refs[2], false, "another account's image adds nothing");
      assert.deepEqual(events.get(2)!.imageSizes, {
        [b62(chart)]: { width: 40, height: 24 },
        [shot]: { width: 1280, height: 800 },
      }, query);
    }
  });

  await t.test('(4) an event naming no image with a size is stored as sent', async () => {
    const events = await page('tail=50');
    assert.deepEqual(events.get(3), { text: `Only ![that](orbit-attachment:${b62(broken)}).` });
  });
});
