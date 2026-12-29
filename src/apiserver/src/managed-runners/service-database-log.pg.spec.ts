/**
 * The log of an App's database outside the cluster, and a restore to a chosen minute (docs/cloud-services-design.md §9.10):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-database-log.pg.spec.ts
 *
 * The database is a stand-in that finishes a segment a minute after its first change. The real one is in
 * src/sandbox-init/service_wal_test.go and the lab drill.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backupWorld, DATABASE, DAY, HOUR, MINUTE, UPLOADS, URL } from '../test-support/service-backup-world';

test('a database comes back to any minute, from a copy and the log after it', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await backupWorld(t, 'owner-4@example.invalid');
  const { read, pass, until, calm, app, data, copies, view, told, live, storage, objects, write } = w;
  const now = () => w.world.clock.now;
  const rows = async (id: string) => Object.fromEntries(Object.entries((await data(id))[DATABASE]).filter(([name]) => name !== '/.next'));
  const restore = (id: string, at: Date, withoutUndo?: boolean) => w.server().control.restore(w.caller, id, { at: at.toISOString(), withoutUndo });
  const { id } = await app('Shop', [UPLOADS], 'app:1', true);

  await t.test('its log is outside the cluster at most 5 minutes after a change, and is locked with the copies', async () => {
    for (let i = 0; i < 40; i++) {
      await write(id, '/orders', String(i));
      await live(MINUTE, 30_000);
      const { database } = (await view(id)).backup;
      assert.ok(database!.state === 'OK' && database!.behindSeconds! <= 300, JSON.stringify(database));
    }
    const sent = [...objects.keys()].filter((key) => key.includes('/wal/'));
    assert.ok(sent.length >= 15, String(sent.length));
    assert.deepEqual([...new Set(sent.map((key) => key.split('/')[1]))], [(await copies(id))[0].setId]);
    assert.ok(sent.every((key) => !key.includes(id)));
    assert.ok((await copies(id)).every(({ databaseLogId, dataUntil }) => databaseLogId && dataUntil));
  });

  let moment: Date;
  await t.test('a restore to a chosen minute brings a deleted row back, with the files of the copy before it', async () => {
    (await data(id)).uploads['/photo'] = 'old';
    await write(id, '/row', 'kept');
    await live(HOUR);
    await write(id, '/other', 'just before');
    await pass(MINUTE);
    moment = now();
    await pass(MINUTE);
    await write(id, '/row', null);
    (await data(id)).uploads['/photo'] = 'new';
    await live(10 * MINUTE, MINUTE);
    const from = w.notices.length;
    const base = (await copies(id)).filter(({ dataUntil }) => dataUntil! <= moment).at(-1)!;
    const asked = await restore(id, moment);
    assert.equal(asked.backup.restore!.targetAt, moment.toISOString());
    assert.equal(asked.backup.restore!.backupId, base.id, 'the nearest copy from before');
    await calm(id);
    assert.deepEqual(await rows(id), { '/orders': '39', '/row': 'kept', '/other': 'just before' });
    assert.equal((await data(id)).uploads['/photo'], 'old');
    const { restore: done } = (await view(id)).backup;
    assert.ok(done!.database!.recoveredTo! <= moment.toISOString() && done!.undoBackupId);
    assert.match(w.notices.slice(from).find(({ kind }) => kind === 'RESTORED')!.message, /^Its database is as it was at .* UTC, and its last change is from [0-9:]{8}\. Its other files are from .* UTC\.$/);
    // What was there before the restore is a copy, and can come back.
    await w.server().control.restore(w.caller, id, { backupId: done!.undoBackupId! });
    await calm(id);
    assert.deepEqual(await rows(id), { '/orders': '39', '/other': 'just before' });
    assert.equal((await data(id)).uploads['/photo'], 'new');
  });

  await t.test('the restored volume has a log of its own, and the time between two volumes is refused in words', async () => {
    await write(id, '/after', 'the restore');
    await live(20 * MINUTE, MINUTE);
    const logs = await w.db.managedServiceDatabaseLog.findMany({ where: { serviceId: id }, orderBy: { createdAt: 'asc' } });
    assert.equal(logs.length, 3);
    assert.ok(logs.every(({ failure }) => failure === null), 'no segment met one of the same name');
    const { moments } = await w.server().control.listBackups(w.caller, id);
    // The volume between the two restores was there for seconds.
    assert.equal(moments.length, 2);
    assert.ok(moment >= new Date(moments[1].from) && moment <= new Date(moments[1].to));
    const between = new Date((Date.parse(moments[1].to) + Date.parse(moments[0].from)) / 2);
    await assert.rejects(restore(id, between), (error: { message: string }) => error.message.startsWith('The app’s disk was replaced at that time.')
      && error.message.includes(`up to ${moments[1].to}, or from `));
    for (const [at, message] of [[new Date(now().getTime() + HOUR), /not come yet/], [new Date(now().getTime() - 8 * DAY), /more than 7 days/]] as const) {
      await assert.rejects(restore(id, at), message);
    }
    assert.equal((await read(id)).state, 'RUNNING', 'a refusal changes nothing');
    await assert.rejects(w.server().control.restore(w.caller, id, {}), /either backupId or at/);
    await assert.rejects(w.server().control.restore(w.caller, id, { at: '2026-01-31T09:30:00' }), /time zone/);
    // The volume from before the restores is gone. A moment of it is not.
    await restore(id, moment);
    await calm(id);
    assert.deepEqual(await rows(id), { '/orders': '39', '/row': 'kept', '/other': 'just before' });
  });

  await t.test('a version that failed leaves the database on the volume from before it, with a log of its own', async () => {
    await write(id, '/before', 'the deploy');
    await live(5 * MINUTE, MINUTE);
    const { pvcName } = await read(id);
    storage.starts = false;
    await w.server().lifecycle.deploy(w.caller, id, { components: [{ name: 'web', from: { image: 'app:2' }, command: 'app:2' }] });
    for (let i = 0; i < 30 && (await read(id)).pvcName === pvcName; i++) {
      await pass(MINUTE);
      const row = await read(id);
      if (row.podName && w.cluster.object('pods', row.podName)) await write(id, '/before', 'written by the version that failed');
    }
    storage.starts = true;
    await calm(id);
    assert.notEqual((await read(id)).pvcName, pvcName);
    assert.equal((await rows(id))['/before'], 'the deploy');
    await write(id, '/before', 'and after it');
    await live(5 * MINUTE, MINUTE);
    const { completeUntil, state, lastFailure } = (await view(id)).backup.database!;
    assert.deepEqual({ state, lastFailure }, { state: 'OK', lastFailure: null });
    await restore(id, new Date(completeUntil!));
    await calm(id);
    assert.equal((await rows(id))['/before'], 'and after it');
  });

  await t.test('a storage that refuses is told of before the disk is full: at once when little is free, and else after 5 minutes', async () => {
    await live(5 * MINUTE, MINUTE);
    let from = w.notices.length;
    storage.refuses = '403 AccessDenied';
    await write(id, '/n', '1');
    await live(3 * MINUTE, 30_000);
    assert.deepEqual(told(id, from), []);
    await live(5 * MINUTE, 30_000);
    assert.deepEqual(told(id, from), ['DATABASE_LOG_STOPPED']);
    const { title, message } = w.notices.at(-1)!;
    assert.equal(title, 'The database of Shop is not being backed up');
    assert.match(message, /^The changes since .* UTC are only on the app’s own disk\. They could not be copied: PUT wal answered 403 AccessDenied\. That disk is 10% full, and the changes take more of it until they can be copied\. Orbit keeps trying\.$/);
    assert.equal((await view(id)).backup.database!.state, 'LATE');
    assert.equal((await read(id)).state, 'RUNNING');
    storage.refuses = null;
    await live(3 * MINUTE, 30_000);
    assert.deepEqual(told(id, from), ['DATABASE_LOG_STOPPED', 'DATABASE_LOG_BACK']);

    from = w.notices.length;
    storage.free = 0.2;
    await live(2 * MINUTE, 30_000);
    assert.deepEqual(told(id, from), [], 'a disk that is nearly full with a log that leaves is not this alert');
    storage.refuses = '503';
    await write(id, '/n', '2');
    await live(90_000, 30_000);
    assert.deepEqual(told(id, from), ['DATABASE_LOG_STOPPED']);
    assert.match(w.notices.at(-1)!.message, /That disk is 80% full/);
    storage.refuses = null;
    storage.free = 0.9;
    await live(3 * MINUTE, 30_000);
    assert.equal((await view(id)).backup.database!.lastFailure, null);
  });

  await t.test('after the loss of the volume, at most 5 minutes of changes are lost', async () => {
    await live(HOUR);
    let acknowledged = 0;
    for (let i = 0; i < 20; i++) { await write(id, '/last', String(now().getTime())); acknowledged = now().getTime(); await pass(30_000); }
    await w.destroy(id);
    await until(id, (row) => row.healthDetail === 'The hosted service volume is missing.');
    await restore(id, now());
    await calm(id);
    const lost = acknowledged - Number((await rows(id))['/last']);
    assert.ok(lost >= 0 && lost <= 5 * MINUTE, `${lost / 1000} s`);
    const { restore: done } = (await view(id)).backup;
    assert.equal(done!.undoBackupId, null);
  });

  await t.test('almost 7 days later any minute can still be chosen, also when its copy is in one set and its log in the next', async () => {
    await live(16 * DAY, HOUR);
    const sets = () => w.db.managedServiceBackupSet.findMany({ where: { serviceId: id }, orderBy: { createdAt: 'desc' } });
    const [{ id: before, createdAt }] = await sets();
    await live(createdAt.getTime() + 7 * DAY - 10 * MINUTE - now().getTime(), HOUR);
    await calm(id);
    // No copy for an hour, so the log begins the next set by itself.
    await w.db.managedService.update({ where: { id }, data: { backupDueAt: new Date(now().getTime() + HOUR) } });
    for (let i = 0; i < 20 && (await sets())[0].id === before; i++) await pass(MINUTE);
    await write(id, '/week', 'kept');
    await pass(MINUTE);
    const chosen = now();
    await pass(MINUTE);
    await write(id, '/week', null);
    const [next] = await sets();
    await live(7 * DAY - 10 * MINUTE, HOUR);
    assert.ok(now().getTime() - chosen.getTime() > 7 * DAY - 10 * MINUTE);
    const gone = (await w.db.managedServiceBackup.findMany({ where: { serviceId: id }, orderBy: { dataAt: 'asc' } }))[0];
    assert.ok(now().getTime() - gone.dataAt.getTime() > 7 * DAY);

    const { backup } = await restore(id, chosen);
    const base = await w.db.managedServiceBackup.findUniqueOrThrow({ where: { id: backup.restore!.backupId } });
    assert.equal(base.setId, before);
    assert.notEqual(next.id, before);
    await calm(id);
    assert.equal((await rows(id))['/week'], 'kept');
    const { restore: done } = (await view(id)).backup;
    assert.deepEqual([done!.state, done!.targetAt], ['DONE', chosen.toISOString()]);
  });

  await t.test('the weekly test brings the database forward too, and says when a part of its log is missing', async () => {
    await live(2 * HOUR);
    const tests = () => w.db.managedServiceRestore.findMany({ where: { serviceId: id, kind: 'TEST' }, orderBy: { startedAt: 'desc' } });
    const due = async () => { await w.db.managedService.update({ where: { id }, data: { restoreTestDueAt: now(), backupDueAt: now() } }); };
    const before = (await tests()).length;
    await due();
    await pass();
    await write(id, '/tested', 'yes');
    await until(id, async () => (await tests()).length > before && (await tests())[0].state !== 'RUNNING', 150);
    const [passed] = await tests();
    assert.equal(passed.state, 'DONE', passed.failure ?? '');
    assert.equal((passed.database as { segments: number }).segments, 1, 'the change after the copy came from the log');

    // A segment that is gone from the storage, between the copy that is tested and the end of the log.
    await calm(id);
    const { id: logId } = await w.db.managedServiceDatabaseLog.findFirstOrThrow({ where: { serviceId: id, pvcName: (await read(id)).pvcName } });
    const from = w.notices.length;
    await due();
    await pass();
    for (let i = 0; i < 4; i++) { await write(id, '/hole', String(i)); await pass(MINUTE); await pass(MINUTE); }
    objects.delete([...objects.keys()].filter((key) => key.includes(`/wal/${logId}/`)).sort().at(-2)!);
    await until(id, async () => (await tests()).length > before + 1 && (await tests())[0].state !== 'RUNNING', 150);
    assert.match((await tests())[0].failure!, /The database could not be brought back: a part of the database's log is missing/);
    assert.ok(told(id, from).includes('RESTORE_TEST_FAILED'));
  });
});
