/**
 * Copies of the folders an App keeps, outside the cluster, and their restore (docs/cloud-services-design.md §9.8):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-backups.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backupWorld, DAY, HOUR, MINUTE, RECORDS, UPLOADS, URL } from '../test-support/service-backup-world';
import type { PersistentVolumeClaim, Pod } from './kube-client';
import { serviceRunPodName } from './managed-service-pods';
import { deleteAccountServiceRows } from './service-account-deletion';

test('an app’s folders are copied outside the cluster, and come back from there', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await backupWorld(t, 'owner-1@example.invalid');
  const { read, pass, until, calm, app, data, copies, held, view, told, live, storage, objects } = w;
  const restore = (id: string, backupId: string, withoutUndo?: boolean) => w.server().control.restore(w.caller, id, { backupId, withoutUndo });
  const list = (id: string) => w.server().control.listBackups(w.caller, id);

  await t.test('a copy is made at once and then within every hour, of a clone, while the app runs', async () => {
    const { id } = await app('Hourly', [UPLOADS, RECORDS]);
    (await data(id)).uploads['/a'] = 'one';
    const before = w.jobs.length;
    await live(6 * HOUR, 5 * MINUTE);
    const made = await copies(id);
    assert.ok(made.length >= 8 && made.every(({ state, kind }) => state === 'DONE' && kind === 'HOURLY'), JSON.stringify(made.map((m) => m.failure)));
    for (let i = 1; i < made.length; i++) assert.ok(made[i].dataAt.getTime() - made[i - 1].dataAt.getTime() <= HOUR, 'no copy is more than an hour after the last');
    const { pvcName, state } = await read(id);
    assert.equal(state, 'RUNNING');
    assert.ok(w.jobs.slice(before).every(({ claim }) => claim !== pvcName), 'the app’s own volume is never mounted');
    assert.deepEqual(held(id), [pvcName], 'no clone is left');
    const { backup } = await view(id);
    assert.equal(backup.state, 'OK');
    assert.ok(backup.lastGoodAgeSeconds! <= 3600);
    assert.ok([...objects.keys()].every((key) => !key.includes(id)), 'the bucket does not name the app');
    assert.equal(new Set(made.map(({ setId }) => setId)).size, 1);
  });

  await t.test('an app that keeps no folder has nothing to back up, and no one is alerted', async () => {
    const { id } = await app('Stateless', []);
    await live(8 * HOUR, HOUR);
    assert.deepEqual(await copies(id), []);
    const { backup } = await view(id);
    assert.equal(backup.state, 'NOTHING_TO_BACK_UP');
    assert.equal(backup.lastGoodAt, null);
    assert.deepEqual(told(id), []);
  });

  await t.test('a folder a later deploy left out is still copied', async () => {
    const { id } = await app('Dropped', [UPLOADS, RECORDS]);
    (await data(id)).records['/old'] = 'kept';
    await w.server().lifecycle.deploy(w.caller, id, { from: { image: 'app:2' }, command: 'app:2', folders: [UPLOADS] });
    const { currentReleaseId } = await calm(id);
    const newest = (await copies(id)).at(-1)!;
    assert.equal(newest.releaseId, currentReleaseId, 'a new version is copied at once');
    assert.deepEqual((newest.folders as { name: string }[]).map(({ name }) => name), ['records', 'uploads']);
  });

  await t.test('an upload that fails is recorded and tried again, and the owner is told once when copies stop and once when they are back', async () => {
    const { id } = await app('Refused', [UPLOADS]);
    const from = w.notices.length;
    const good = (await copies(id)).length;
    storage.refuses = '403 AccessDenied';
    await live(2 * HOUR);
    assert.deepEqual(told(id, from), [], 'not told of one that fails for a while');
    await live(4 * HOUR);
    assert.deepEqual(told(id, from), ['BACKUPS_STOPPED']);
    const { message } = w.notices.slice(from).find((n) => n.serviceId === id)!;
    assert.match(message, /The last good copy is 3 hours old\. The data could not be copied: .*PUT data answered 403 AccessDenied/);
    const late = await view(id);
    assert.equal(late.backup.state, 'LATE');
    assert.match(late.backup.lastFailure!.reason, /403 AccessDenied/);
    assert.equal((await read(id)).state, 'RUNNING', 'the app is not affected');
    assert.equal((await copies(id)).filter(({ state }) => state === 'DONE').length, good);
    assert.deepEqual(held(id), [(await read(id)).pvcName], 'no failed try leaves a volume');
    storage.refuses = null;
    await live(30 * MINUTE);
    assert.deepEqual(told(id, from), ['BACKUPS_STOPPED', 'BACKUPS_BACK']);
    assert.equal((await view(id)).backup.state, 'OK');
    assert.equal((await view(id)).backup.lastFailure, null);
  });

  await t.test('a copy has the folder an image declares beside the listed one, and a grown disk is copied and restored at its new size', async () => {
    const { id } = await app('Declares', [UPLOADS], 'app:declares');
    const size = async () => {
      const claim = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', (await read(id)).pvcName)!;
      return claim.spec.resources!.requests!.storage;
    };
    Object.assign(await data(id), { uploads: { '/photo': 'v1' }, 'var-lib-app': { '/rows': '1' } });
    await w.server().lifecycle.growDisk(w.caller, id, 10);
    await calm(id);
    await live(HOUR);
    const newest = (await copies(id)).at(-1)!;
    assert.deepEqual([newest.state, (newest.folders as { name: string }[]).map(({ name }) => name)], ['DONE', ['uploads', 'var-lib-app']]);
    Object.assign(await data(id), { uploads: {}, 'var-lib-app': { '/rows': 'spoilt' } });
    const before = (await read(id)).pvcName;
    await restore(id, newest.id);
    await assert.rejects(w.server().lifecycle.growDisk(w.caller, id, 12), /being restored/);
    await calm(id);
    assert.notEqual((await read(id)).pvcName, before);
    assert.deepEqual(await data(id), { uploads: { '/photo': 'v1' }, 'var-lib-app': { '/rows': '1' } });
    assert.equal(await size(), '10Gi');
  });

  await t.test('a restore brings a chosen copy back, and saves the current data so that it can be undone', async () => {
    const { id } = await app('Undo', [UPLOADS, RECORDS]);
    const from = w.notices.length;
    Object.assign(await data(id), { uploads: { '/photo': 'v1' }, records: { '/r': '1' } });
    await live(HOUR);
    const [first] = (await list(id)).backups;
    Object.assign(await data(id), { uploads: { '/photo': 'v2', '/new': 'later' }, records: { '/r': '2' } });
    const { pvcName: before, currentReleaseId } = await read(id);

    const asked = await restore(id, first.id);
    assert.equal(asked.state, 'DEPLOYING');
    assert.equal(asked.backup.restore!.state, 'RUNNING');
    await assert.rejects(() => w.server().lifecycle.restart(w.caller, id), /being restored/);
    await assert.rejects(() => w.server().lifecycle.deploy(w.caller, id, { from: { image: 'app:2' } }), /being restored/);
    await assert.rejects(() => restore(id, first.id), /being restored/);
    const row = await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/photo': 'v1' }, records: { '/r': '1' } });
    assert.notEqual(row.pvcName, before);
    assert.equal(row.currentReleaseId, currentReleaseId, 'the code is as it was');
    assert.deepEqual(held(id), [row.pvcName], 'the volume from before is deleted: its data is in the copies');
    assert.ok(told(id, from).includes('RESTORED'));

    // Six days later it can still be undone.
    await live(6 * DAY, 6 * HOUR);
    const { backup } = await view(id);
    const undo = (await list(id)).backups.find((b) => b.id === backup.restore!.undoBackupId)!;
    assert.equal(undo.kind, 'BEFORE_RESTORE');
    await restore(id, undo.id);
    await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/photo': 'v2', '/new': 'later' }, records: { '/r': '2' } });
  });

  await t.test('another account, and another app’s copy, are not found', async () => {
    const { id } = await w.db.managedService.findFirstOrThrow({ where: { name: 'Undo' } });
    const [copy] = (await list(id)).backups;
    const stranger = { accountId: (await w.db.user.create({ data: { email: 'stranger@example.invalid', name: 'S' } })).id, runnerId: null };
    const control = w.server().control;
    await assert.rejects(() => control.listBackups(stranger, id), { status: 404 });
    await assert.rejects(() => control.restore(stranger, id, { backupId: copy.id }), { status: 404 });
    const other = await w.db.managedServiceBackup.findFirstOrThrow({ where: { serviceId: { not: id }, state: 'DONE' } });
    await assert.rejects(() => restore(id, other.id), { status: 404 });
    await assert.rejects(() => restore(id, 'nonsense'), { status: 404 });
    assert.equal((await read(id)).restoreId, null);
  });

  await t.test('canRestore matches whether restore accepts an ordinary deploy', async () => {
    const { id } = await app('Deploying', [UPLOADS]);
    await live(HOUR);
    await w.server().lifecycle.deploy(w.caller, id, { from: { image: 'app:2' }, command: 'app:2' });
    await until(id, (row) => row.state === 'DEPLOYING' && row.targetReleaseId !== row.currentReleaseId);
    const mid = await view(id);
    assert.equal(mid.recovering, false);
    assert.equal(mid.canRestore, false);
    const [copy] = (await list(id)).backups;
    await assert.rejects(() => restore(id, copy.id), /already changing state/);
  });

  await t.test('an app whose volume is lost comes back from the copies alone, its code included', async () => {
    const { id } = await app('Lost', [UPLOADS, RECORDS]);
    Object.assign(await data(id), { uploads: { '/a': 'A' }, records: { '/b': 'B' } });
    await live(HOUR);
    const { currentReleaseId } = await read(id);
    await w.destroy(id);
    await until(id, (row) => row.healthDetail === 'The hosted service volume is missing.');
    const stuck = await view(id);
    assert.equal(stuck.recovering, true);
    assert.equal(stuck.canRestore, true);
    assert.equal((await list(id)).restoreUndoOffer, 'withholds');
    const [newest] = (await list(id)).backups;
    assert.ok(w.world.clock.now.getTime() - new Date(newest.dataAt).getTime() <= HOUR);
    await restore(id, newest.id);
    const row = await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/a': 'A' }, records: { '/b': 'B' } });
    assert.equal(row.currentReleaseId, currentReleaseId);
    assert.equal((await view(id)).backup.restore!.undoBackupId, null, 'there was nothing to save');
  });

  await t.test('a volume lost before its new version was copied comes back with the version that was', async () => {
    const { id } = await app('Lost early', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'A';
    await live(HOUR);
    storage.refuses = '503';
    await w.server().lifecycle.deploy(w.caller, id, { from: { image: 'app:2' }, command: 'app:2' });
    await until(id, (row) => row.state === 'RUNNING' && row.command === 'app:2');
    await w.destroy(id);
    storage.refuses = null;
    await restore(id, (await list(id)).backups[0].id);
    const row = await calm(id);
    assert.equal(row.command, 'app:1');
    assert.equal(row.currentReleaseId, row.targetReleaseId);
    assert.equal(row.previousReleaseId, null);
    assert.deepEqual((await data(id)).uploads, { '/a': 'A' });
  });

  await t.test('a volume that cannot be read is replaced only when the owner gives up the undo', async () => {
    const { id } = await app('Unreadable', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'good';
    await live(HOUR);
    const [newest] = (await list(id)).backups;
    (await data(id)).uploads['/a'] = 'later';
    storage.refuses = '500 volume unreadable';
    const from = w.notices.length;
    await restore(id, newest.id);
    await until(id, (row) => row.state === 'RUNNING' && !row.restoreId);
    assert.deepEqual((await data(id)).uploads, { '/a': 'later' }, 'the app runs on its own data');
    assert.ok(told(id, from).includes('RESTORE_FAILED'));
    assert.equal((await view(id)).backup.restore!.state, 'FAILED');
    await restore(id, newest.id, true);
    await until(id, (row) => row.state === 'RUNNING' && !row.restoreId);
    assert.deepEqual((await data(id)).uploads, { '/a': 'good' });
    storage.refuses = null;
    await calm(id);
  });

  await t.test('a restore asked for during a copy does not wait for it, and one cut off by an apiserver’s end starts again', async () => {
    const { id } = await app('Cut off', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'v1';
    await live(HOUR);
    const [newest] = (await list(id)).backups;
    (await data(id)).uploads['/a'] = 'v2';
    storage.onUpload = async () => { storage.onUpload = null; await restore(id, newest.id); };
    await live(HOUR);
    await calm(id);
    assert.equal((await data(id)).uploads['/a'], 'v1');
    assert.ok((await copies(id)).some(({ state }) => state === 'FAILED'), 'the copy ended');

    (await data(id)).uploads['/a'] = 'v3';
    await restore(id, newest.id);
    storage.onUpload = async () => { storage.onUpload = null; await w.restart(); };
    await pass();
    const cut = await read(id);
    assert.ok(cut.restoreId && cut.backupLeaseId, 'the restore is where the first apiserver left it');
    await pass(3 * MINUTE);
    await calm(id);
    assert.equal((await data(id)).uploads['/a'], 'v1');
    assert.equal((await view(id)).backup.restore!.state, 'DONE');
  });

  await t.test('stopping the app ends its restore, and its data stays', async () => {
    const { id } = await app('Stopped', [UPLOADS]);
    (await data(id)).uploads['/a'] = 'v1';
    await live(HOUR);
    const [newest] = (await list(id)).backups;
    (await data(id)).uploads['/a'] = 'v2';
    storage.onUpload = async () => { storage.onUpload = null; await w.server().lifecycle.stop(w.caller, id); };
    await restore(id, newest.id);
    await until(id, (row) => row.state === 'STOPPED' && !row.backupClaims.length);
    assert.equal((await view(id)).backup.restore!.state, 'FAILED');
    assert.equal((await data(id)).uploads['/a'], 'v2');
    // Its data no longer changes: it is copied once more, and then once a day.
    await live(3 * HOUR);
    const settled = (await copies(id)).length;
    await live(20 * HOUR, HOUR);
    assert.equal((await copies(id)).length, settled);
    await live(6 * HOUR, HOUR);
    assert.equal((await copies(id)).length, settled + 1);
    assert.equal((await view(id)).backup.state, 'OK');
    const from = w.notices.length;
    await w.server().lifecycle.startService(w.caller, id);
    await calm(id);
    await live(2 * HOUR);
    assert.ok((await view(id)).backup.lastGoodAgeSeconds! <= 3600);
    assert.deepEqual(told(id, from), [], 'a start after a long stop raises no alert');
  });

  await t.test('a weekly test restores the newest copy from the storage alone, and its result is stored', async () => {
    const { id } = await app('Tested', [UPLOADS, RECORDS]);
    // The first copy is tested as soon as it is there.
    await until(id, async () => (await view(id)).backup.restoreTest?.state === 'DONE');
    const passed = (await view(id)).backup.restoreTest!;
    assert.ok((await copies(id))[0].checksums);
    const { folders } = await w.db.managedServiceRestore.findUniqueOrThrow({ where: { id: passed.id } });
    assert.deepEqual((folders as { name: string; sha256: string }[]).map(({ name, sha256: sum }) => [name, sum.length]), [['records', 64], ['uploads', 64]]);
    const tests = () => w.db.managedServiceRestore.count({ where: { serviceId: id, kind: 'TEST' } });
    (await data(id)).uploads['/a'] = 'lower case';
    await live(6 * DAY, 6 * HOUR);
    assert.equal(await tests(), 1);
    const from = w.notices.length;
    storage.corrupt = true;
    await live(2 * DAY, 6 * HOUR);
    storage.corrupt = false;
    assert.ok(await tests() >= 2);
    assert.ok(told(id, from).includes('RESTORE_TEST_FAILED'));
    const failed = await w.db.managedServiceRestore.findFirstOrThrow({ where: { serviceId: id, kind: 'TEST', state: 'FAILED' } });
    assert.match(failed.failure!, /The folder uploads did not come back as it was copied/);
    assert.equal((await read(id)).state, 'RUNNING');
    await live(2 * DAY, 6 * HOUR);
    assert.equal((await view(id)).backup.restoreTest!.state, 'DONE');
    assert.deepEqual(held(id), [(await read(id)).pvcName]);
  });
});

test('copies are kept for 7 days, and for 30 after the app is deleted', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await backupWorld(t, 'owner-2@example.invalid');
  const { read, pass, until, app, copies, view, live, objects } = w;
  const list = async (id: string) => (await w.server().control.listBackups(w.caller, id)).backups;
  const now = () => w.world.clock.now.getTime();
  const setsOf = (id: string) => w.db.managedServiceBackupSet.findMany({ where: { serviceId: id }, orderBy: { createdAt: 'asc' } });

  const { id } = await app('Retained', [UPLOADS]);
  await t.test('every copy of the last 7 days can be restored, and none that is older', async () => {
    await live(24 * DAY, 4 * HOUR);
    const kept = await list(id);
    const ages = kept.map(({ dataAt }) => now() - new Date(dataAt).getTime());
    assert.ok(Math.max(...ages) <= 7 * DAY && Math.max(...ages) > 6.8 * DAY, `${Math.max(...ages) / DAY}`);
    // Each needs only objects the bucket still refuses to delete.
    const rows = await copies(id);
    for (const { id: copyId } of kept) {
      const { set } = rows.find((row) => row.id === copyId)!;
      assert.ok(now() - set.createdAt.getTime() < 15 * DAY, 'its set is not older than the lock');
      assert.ok([...objects.keys()].some((key) => key.startsWith(`apps/${set.id}/`)));
    }
  });

  await t.test('older sets are deleted from the storage once its lock ends', async () => {
    const sets = await setsOf(id);
    assert.equal(sets.length, 3, 'of the four that were begun');
    const stored = new Set([...objects.keys()].map((key) => key.split('/')[1]));
    assert.deepEqual([...stored].sort(), sets.map((set) => set.id).sort(), 'the storage has the sets the table has, and no other');
    assert.ok([...objects.values()].every(({ at }) => now() - at.getTime() <= 24 * DAY));
  });

  await t.test('the newest copy stays while copies fail, whatever its age', async () => {
    w.storage.refuses = '503';
    await live(30 * DAY, 12 * HOUR);
    const kept = await list(id);
    assert.equal(kept.length, 1);
    assert.ok(now() - new Date(kept[0].dataAt).getTime() > 29 * DAY);
    assert.equal((await view(id)).backup.state, 'LATE');
    w.storage.refuses = null;
    await live(2 * HOUR);
    assert.equal((await view(id)).backup.state, 'OK');
  });

  await t.test('a deleted app’s copies are kept for 30 days and then deleted', async () => {
    await w.server().lifecycle.delete(w.caller, id);
    await until(id, (row) => row.deletedAt !== null);
    const ids = (await setsOf(id)).map((set) => set.id);
    const mine = () => [...objects.keys()].filter((key) => ids.includes(key.split('/')[1])).length;
    await live(29 * DAY, DAY);
    assert.ok(mine() > 0);
    await live(3 * DAY, HOUR);
    assert.equal(mine(), 0);
    assert.deepEqual(await setsOf(id), []);
    assert.deepEqual(await copies(id), []);
    assert.equal((await read(id)).state, 'DELETED');
  });

  await t.test('the copies of a deleted account cannot be opened any more, and go when the lock ends', async () => {
    const { id: other } = await app('Account', [UPLOADS]);
    await w.server().lifecycle.deleteAccount(w.owner.id);
    await until(other, (row) => row.deletedAt !== null);
    await w.db.$transaction((tx) => deleteAccountServiceRows(tx, w.owner.id));
    assert.equal(await w.db.managedService.count({ where: { id: other } }), 0);
    const [set] = await setsOf(other);
    assert.equal(set.passwordEnc, null);
    assert.deepEqual(await copies(other), [], 'no folder name is left');
    await pass(DAY);
    assert.equal((await setsOf(other)).length, 1, 'the bucket refuses for 15 days');
    await live(16 * DAY, DAY);
    assert.deepEqual(await setsOf(other), []);
    assert.equal(objects.size, 0);
  });
});

test('a new server with a copy of Orbit’s database restores an app, given the same PROVIDER_SECRET_KEY', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await backupWorld(t, 'owner-3@example.invalid');
  const { read, until, calm, app, data, live, view } = w;
  const { id } = await app('Host lost', [UPLOADS, RECORDS]);
  Object.assign(await data(id), { uploads: { '/a': 'v1' }, records: { '/b': 'v1' } });
  await live(HOUR);
  const { backups: [newest] } = await w.server().control.listBackups(w.caller, id);
  const restore = () => w.server().control.restore(w.caller, id, { backupId: newest.id });

  await w.replaceHost(async () => {
    Object.assign(await data(id), { uploads: { '/a': 'v2' }, records: { '/b': 'v2' } });
    await w.db.managedService.update({ where: { id }, data: { name: 'After the archive' } });
  });
  assert.equal((await read(id)).name, 'Host lost', 'the database is the one from the archive');
  // The key of the lost server was deleted, and a new one made.
  w.storage.key = 'key-2';

  await t.test('with another PROVIDER_SECRET_KEY it says so, and does not touch the app', async () => {
    const right = process.env.PROVIDER_SECRET_KEY;
    process.env.PROVIDER_SECRET_KEY = '44'.repeat(32);
    try {
      const before = await read(id);
      const pod = w.cluster.object<Pod>('pods', serviceRunPodName(id))!.metadata.uid;
      const jobs = w.jobs.length;
      await assert.rejects(restore, {
        status: 409,
        message: 'This server cannot decrypt the copies: its PROVIDER_SECRET_KEY is not the one they were made with. Nothing was changed.',
      });
      assert.deepEqual(await read(id), before);
      assert.equal(w.cluster.object<Pod>('pods', serviceRunPodName(id))!.metadata.uid, pod, 'the app runs on');
      assert.deepEqual(await data(id), { uploads: { '/a': 'v2' }, records: { '/b': 'v2' } });
      // Its hourly copy says the same, where the owner sees it.
      await live(HOUR);
      assert.match((await view(id)).backup.lastFailure!.reason, /PROVIDER_SECRET_KEY is not the one/);
      assert.equal(w.jobs.length, jobs, 'no Pod was given a job');
      assert.equal((await read(id)).state, 'RUNNING');
    } finally {
      process.env.PROVIDER_SECRET_KEY = right;
    }
  });

  await t.test('with the same one it restores the app, whose volume is lost too', async () => {
    await w.destroy(id);
    await until(id, (row) => row.healthDetail === 'The hosted service volume is missing.');
    await restore();
    await calm(id);
    assert.deepEqual(await data(id), { uploads: { '/a': 'v1' }, records: { '/b': 'v1' } });
    assert.equal((await view(id)).backup.restore!.state, 'DONE');
  });
});
