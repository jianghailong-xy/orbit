import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Logger } from '@nestjs/common';
import type { AuthUser } from '../common/current-user.decorator';
import { filesConfigFrom } from '../files/file-store';
import { FilesService } from '../files/files.service';
import type { PrismaService } from '../prisma/prisma.service';
import { DriveUsageStore } from './drive-usage.service';
import { DriveController } from './drive.controller';

const s3Env = {
  ORBIT_DRIVE_BACKEND: 's3',
  ORBIT_DRIVE_S3_ENDPOINT: 'http://minio:9000',
  ORBIT_DRIVE_S3_BUCKET: 'orbit',
  ORBIT_DRIVE_S3_ACCESS_KEY_ID: 'key',
  ORBIT_DRIVE_S3_SECRET_ACCESS_KEY: 'secret',
};
const user = { userId: '954995fd-cffe-475e-83f3-a41624f6e623', ownerId: '954995fd-cffe-475e-83f3-a41624f6e623', actorId: '954995fd-cffe-475e-83f3-a41624f6e623' } as AuthUser;
const computedAt = new Date('2026-12-01T14:02:00.000Z');
const accountUsage = { totalBytes: 30, driveBytes: 20, trashBytes: 2, otherBytes: 10, asOf: computedAt.toISOString(), stale: false };

function usageRoute(quota?: string, storeBytes: number | null = null) {
  const aggregate = test.mock.fn(async (_args: unknown) => ({ _sum: { sizeBytes: storeBytes } }));
  // The route's one read of the account: its stored row.
  const prisma = {
    $queryRaw: async () => [{ drive_bytes: 20n, trash_bytes: 2n, other_bytes: 10n, computed_at: computedAt, stale: false }],
    fileBlob: { aggregate },
  } as unknown as PrismaService;
  const files = new FilesService(prisma, filesConfigFrom({ ...s3Env, ORBIT_DRIVE_STORE_QUOTA_BYTES: quota }));
  const controller = new DriveController(null!, null!, null!, null!, null!, files, null!, null!, new DriveUsageStore(prisma));
  return { usage: () => controller.usage(user), aggregate };
}

test('drive usage omits store fields and skips the store query when quota is unset', async () => {
  const { usage, aggregate } = usageRoute();
  assert.deepEqual(await usage(), accountUsage);
  assert.equal(aggregate.mock.callCount(), 0);
});

test('drive usage reports S3 store bytes and warns starting at 80%', async () => {
  for (const [bytes, nearQuota] of [[null, false], [799, false], [800, true], [830, true], [1000, true]] as const) {
    const { usage, aggregate } = usageRoute('1000', bytes);
    assert.deepEqual(await usage(), { ...accountUsage, storeUsedBytes: bytes ?? 0, storeQuotaBytes: 1000, nearQuota });
    assert.deepEqual(aggregate.mock.calls[0]?.arguments, [{
      where: { storage: 's3', bytesDeletedAt: null },
      _sum: { sizeBytes: true },
    }]);
  }
});

test('drive usage shares a store read and refreshes only on a request after cache expiry', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const { usage, aggregate } = usageRoute('1000', 800);
  await Promise.all([usage(), usage()]);
  now += 179_999;
  await usage();
  assert.equal(aggregate.mock.callCount(), 1);
  now += 1;
  assert.equal(aggregate.mock.callCount(), 1);
  await usage();
  assert.equal(aggregate.mock.callCount(), 2);
});

/** A FilesService with a store quota, whose reads of the S3 store's bytes the test settles by hand. */
function heldStoreReads(t: TestContext) {
  const clock = { now: 0 };
  t.mock.method(Date, 'now', () => clock.now);
  const warnings: string[] = [];
  t.mock.method(Logger.prototype, 'warn', (line: string) => {
    warnings.push(line);
  });
  const reads: { answer: (bytes: number) => void; fail: (error: Error) => void }[] = [];
  const aggregate = () => new Promise((resolve, reject) => {
    reads.push({ answer: (bytes) => resolve({ _sum: { sizeBytes: bytes } }), fail: reject });
  });
  const files = new FilesService({ fileBlob: { aggregate } } as unknown as PrismaService, filesConfigFrom({ ...s3Env, ORBIT_DRIVE_STORE_QUOTA_BYTES: '1000' }));
  const { totalBytes: _, ...stored } = accountUsage;
  /** What a call has answered so far: `undefined` while it still waits. */
  const call = () => {
    const seen: { bytes?: number; error?: unknown } = {};
    void files.driveUsage(stored).then(
      ({ storeUsedBytes }) => { seen.bytes = storeUsedBytes; },
      (error: unknown) => { seen.error = error; },
    );
    return seen;
  };
  return { files, clock, reads, warnings, call };
}

/** Lets every promise that can settle do so. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('with no store figure yet, callers wait for one shared read; a fresh figure is answered with no read', async (t) => {
  const { clock, reads, call } = heldStoreReads(t);
  const first = call();
  const second = call();
  await settle();
  assert.deepEqual([first, second, reads.length], [{}, {}, 1]);
  reads[0]!.answer(100);
  await settle();
  assert.deepEqual([first, second], [{ bytes: 100 }, { bytes: 100 }]);

  clock.now += 179_999;
  const fresh = call();
  await settle();
  assert.deepEqual([fresh, reads.length], [{ bytes: 100 }, 1]);
});

test('an expired store figure is answered without waiting, while one refresh that all callers share runs', async (t) => {
  const { clock, reads, call } = heldStoreReads(t);
  call();
  reads[0]!.answer(100);
  await settle();

  clock.now += 180_000;
  const expired = [call(), call()];
  await settle();
  // The refresh is still unanswered here, and so is the one a later caller finds running.
  const later = call();
  await settle();
  assert.deepEqual([...expired, later, reads.length], [{ bytes: 100 }, { bytes: 100 }, { bytes: 100 }, 2]);

  reads[1]!.answer(200);
  await settle();
  const refreshed = call();
  await settle();
  assert.deepEqual([refreshed, reads.length], [{ bytes: 200 }, 2]);
});

test('a failed refresh keeps the old store figure, logs, and a later call reads again', async (t) => {
  const { clock, reads, warnings, call } = heldStoreReads(t);
  call();
  reads[0]!.answer(100);
  await settle();

  clock.now += 180_000;
  call();
  reads[1]!.fail(new Error('connection lost'));
  await settle();
  assert.deepEqual(warnings, ['could not read how many bytes the S3 store keeps: connection lost']);

  const after = call();
  await settle();
  assert.deepEqual([after, reads.length], [{ bytes: 100 }, 3]);
});

test('with no store figure yet, a failed read fails the request and the next one reads again', async (t) => {
  const { reads, call } = heldStoreReads(t);
  const failed = call();
  const error = new Error('connection lost');
  reads[0]!.fail(error);
  await settle();
  assert.deepEqual(failed, { error });

  const next = call();
  reads[1]!.answer(100);
  await settle();
  assert.deepEqual(next, { bytes: 100 });
});

test('a start reads the store figure without waiting for it, so the first request finds it', async (t) => {
  const { files, reads, call } = heldStoreReads(t);
  assert.equal(files.onApplicationBootstrap(), undefined);
  assert.equal(reads.length, 1);
  reads[0]!.answer(100);
  await settle();
  const first = call();
  await settle();
  assert.deepEqual([first, reads.length], [{ bytes: 100 }, 1]);
});
