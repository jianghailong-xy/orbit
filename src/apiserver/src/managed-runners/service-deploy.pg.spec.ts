/**
 * A deploy never loses the folders an App keeps, and a failed one returns the previous release and its data together
 * (docs/cloud-services-design.md §9.7), over a real PostgreSQL migrated from empty and a fake services namespace whose
 * API server sends every Pod and exec through the real admission:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-deploy.pg.spec.ts
 *
 * test-support/service-world.ts is that namespace.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Prisma } from '@prisma/client';

import type { PersistentVolumeClaim, Pod } from './kube-client';
import { serviceRunPodName, servicePvcName } from './managed-service-pods';
import type { ServiceFolder } from './service-folders';
import { serviceWorld } from '../test-support/service-world';

const URL = process.env.COORDINATOR_PG_URL;
const SECOND = 1_000;
const UPLOADS: ServiceFolder = { name: 'uploads', path: '/app/uploads', component: 'web' };

test('a deploy keeps the listed folders, and a failed one returns the previous release and its data', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await serviceWorld(t);
  const { images, read, deployed, deploy, settled, appFiles, write, view, cluster, told } = w;
  images['app:1'] = { files: { '/app/main': 'one', '/app/uploads/seed': 'seed 1', '/app/cache/x': 'image 1' } };
  images['app:2'] = { files: { '/app/main': 'two', '/app/uploads/seed': 'seed 2', '/app/cache/x': 'image 2' } };
  // It migrates the data the way the release before it cannot read, and never becomes healthy.
  images['app:bad'] = {
    healthy: false, files: { '/app/main': 'bad' },
    run: (put) => { put('/app/uploads/photo', 'CHANGED'); put('/app/uploads/new', 'left by the failed release'); },
  };

  await t.test('files in a listed folder survive a deploy, everything else is replaced, and the clone is deleted', async () => {
    const app = await deployed('Kept', 'app:1', [UPLOADS]);
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'one', '/app/cache/x': 'image 1', '/app/uploads/seed': 'seed 1' });
    await write(app.id, '/app/uploads/photo', 'a photo');
    await write(app.id, '/app/cache/x', 'not in a listed folder');
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.deepEqual(await appFiles(app.id), {
      '/app/main': 'two', '/app/cache/x': 'image 2', '/app/uploads/seed': 'seed 1', '/app/uploads/photo': 'a photo',
    });
    assert.equal((await read(app.id)).pvcName, app.pvcName, 'a deploy that works stays on its volume');
    const { currentRelease, nextRelease, previousRelease } = await view(app.id);
    assert.deepEqual([currentRelease?.sequence, currentRelease?.changed, nextRelease], [2, ['web'], null]);
    assert.ok(currentRelease?.liveAt);
    assert.deepEqual([previousRelease?.sequence, previousRelease?.changed], [1, ['web']]);
    assert.deepEqual(told(app.id), []);
    await w.drop(app.id);
  });

  await t.test('a failed deploy brings back the previous release with the data from before it, once told', async () => {
    const app = await deployed('Returned', 'app:1', [UPLOADS]);
    await write(app.id, '/app/uploads/photo', 'a photo');
    const before = await appFiles(app.id);
    await deploy(app.id, 'app:bad', [UPLOADS, { name: 'more', path: '/app/more', component: 'web' }]);
    const during = await view(app.id);
    assert.deepEqual([during.currentRelease?.sequence, during.nextRelease?.sequence], [1, 2]);
    const back = await settled(app.id);
    assert.deepEqual(await appFiles(app.id), before);
    assert.equal(back.currentReleaseId, app.currentReleaseId);
    assert.equal(back.pvcName, `${app.pvcName}-r2`, 'the clone is the volume now');
    assert.equal(back.command, 'app:1');
    const seenView = await view(app.id);
    assert.deepEqual(seenView.folders, [{ ...UPLOADS, mounted: true, fromImage: false, usedBytes: null }], 'the folder of the failed release is not kept');
    assert.deepEqual([seenView.currentRelease?.sequence, seenView.nextRelease], [1, null]);
    assert.deepEqual([seenView.lastDeployFailure?.sequence, seenView.lastDeployFailure?.changed], [2, ['web']]);
    assert.match(seenView.lastDeployFailure?.failure ?? '', /did not become healthy in time/);
    assert.deepEqual(told(app.id), ['RETURNED']);

    // From the clone the same works again, both ways, and there is still one volume.
    await deploy(app.id, 'app:bad');
    assert.equal((await settled(app.id)).pvcName, `${app.pvcName}-r3`);
    assert.deepEqual(await appFiles(app.id), before);
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], 'a photo');
    assert.equal((await view(app.id)).lastDeployFailure, null);
    assert.deepEqual(told(app.id), ['RETURNED', 'RETURNED']);
    await w.drop(app.id);
  });

  await t.test('a folder listed for the first time takes the running release’s files once, and one left out keeps its data', async () => {
    const app = await deployed('Folders', 'app:1');
    await write(app.id, '/app/uploads/photo', 'before any folder was listed');
    await deploy(app.id, 'app:2', [UPLOADS]);
    await settled(app.id);
    const filled = { '/app/uploads/seed': 'seed 1', '/app/uploads/photo': 'before any folder was listed' };
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'two', '/app/cache/x': 'image 2', ...filled });

    await deploy(app.id, 'app:1', []);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], undefined);
    assert.deepEqual((await view(app.id)).folders, [{ ...UPLOADS, mounted: false, fromImage: false, usedBytes: null }]);

    await deploy(app.id, 'app:2', [{ name: 'uploads', path: '/srv/uploads', component: 'web' }]);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/srv/uploads/photo'], 'before any folder was listed', 'the same data, at another path');
    assert.equal((await appFiles(app.id))['/app/uploads/seed'], 'seed 2');
    await assert.rejects(deploy(app.id, 'app:1', [{ name: 'files', path: '/srv/uploads', component: 'web' }]), /Use the name uploads/);
    assert.equal((await read(app.id)).state, 'RUNNING');
    await w.drop(app.id);
  });

  await t.test('a service from before this layout still deploys and returns, with nothing moved', async () => {
    const app = await deployed('Legacy', 'app:1');
    // As migration 2452 leaves it: one release, at rootfs/.
    const volume = w.volumeOf(app.pvcName);
    volume.roots = { rootfs: Object.values(volume.roots)[0] };
    await w.db.managedServiceRelease.updateMany({ where: { serviceId: app.id }, data: { rootDir: 'rootfs', components: Prisma.DbNull } });
    await w.lifecycle().restart(w.caller, app.id);
    await settled(app.id);
    await write(app.id, '/app/main', 'changed in place');
    await deploy(app.id, 'app:bad');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'changed in place');
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'two');
    const { pvcName } = await read(app.id);
    assert.equal(w.volumeOf(pvcName).roots.rootfs['/app/main'], 'changed in place', 'it is still where it was');
    assert.deepEqual(Object.keys(w.volumeOf(pvcName).data), []);
    await w.drop(app.id);
  });

  await t.test('a return to the previous version changes the code only, and can itself fail', async () => {
    const app = await deployed('Manual', 'app:1', [UPLOADS]);
    await assert.rejects(w.lifecycle().rollback(w.caller, app.id), /no previous version/);
    await deploy(app.id, 'app:2');
    await settled(app.id);
    await write(app.id, '/app/uploads/photo', 'written on version 2');
    await w.lifecycle().rollback(w.caller, app.id);
    const back = await settled(app.id);
    const files = await appFiles(app.id);
    assert.equal(files['/app/main'], 'one');
    assert.equal(files['/app/uploads/photo'], 'written on version 2');
    assert.equal(back.pvcName, app.pvcName);
    const seenView = await view(app.id);
    assert.equal(seenView.previousRelease?.sequence, 2);
    assert.equal(seenView.lastDeployFailure, null);

    images['app:2'].healthy = false;
    await w.lifecycle().rollback(w.caller, app.id);
    await settled(app.id);
    images['app:2'].healthy = true;
    assert.deepEqual(await appFiles(app.id), files);
    assert.equal((await view(app.id)).previousRelease?.sequence, 2, 'the clone has the previous release too');
    await w.lifecycle().rollback(w.caller, app.id);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'two');
    await w.drop(app.id);
  });

  await t.test('with no room for the clone nothing is changed, and one that is not made in time stops the deploy', async () => {
    const app = await deployed('Room', 'app:1', [UPLOADS]);
    const uid = (await read(app.id)).podUid;
    cluster.resourceQuota = { name: 'service-budget', hard: { persistentvolumeclaims: 1 } };
    await assert.rejects(deploy(app.id, 'app:2'), (error: { response?: { code?: string } }) => error.response?.code === 'SERVICE_NO_ROOM');
    const same = await read(app.id);
    assert.deepEqual([same.state, same.podUid, same.targetReleaseId], ['RUNNING', uid, app.targetReleaseId]);

    // The room goes between the check and the clone.
    cluster.resourceQuota = undefined;
    await deploy(app.id, 'app:2');
    cluster.resourceQuota = { name: 'service-budget', hard: { persistentvolumeclaims: 1 } };
    await settled(app.id);
    cluster.resourceQuota = undefined;
    assert.equal((await appFiles(app.id))['/app/main'], 'one');
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /no room to copy/);

    // The clone is never provisioned: it is deleted, and the app is back on its own volume.
    cluster.autoBind = false;
    await deploy(app.id, 'app:2');
    await settled(app.id);
    cluster.autoBind = true;
    assert.equal((await read(app.id)).pvcName, app.pvcName);
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /could not be copied in time/);
    await w.drop(app.id);
  });

  await t.test('a refused folder, a release that does not fit and a crashing one each return, with the reason', async () => {
    const app = await deployed('Reasons', 'app:1', [UPLOADS]);
    const reasons: [string, () => void, RegExp][] = [
      ['link', () => w.unpack({ exitCode: 4, message: 'FOLDER_REFUSED: uploads (/app/uploads): /app is a symbolic link. List the folder it leads to\n' }),
        /^A folder cannot be kept: uploads \(\/app\/uploads\): \/app is a symbolic link\. List the folder it leads to\.$/],
      ['size', () => w.unpack({ exitCode: 3, message: 'IMAGE_TOO_LARGE: 9 GiB\n' }), /does not fit on the app’s disk/],
      ['other', () => w.unpack({ exitCode: 1, message: 'UNPACK_FAILED: secret detail\n' }), /could not be prepared\.$/],
    ];
    for (const [name, arrange, why] of reasons) {
      arrange();
      await deploy(app.id, 'app:2');
      await w.until(app.id, (row) => row.returnedFromReleaseId !== null);
      w.unpack(null);
      await settled(app.id);
      assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', why, name);
      assert.equal((await appFiles(app.id))['/app/main'], 'one', name);
    }
    await deploy(app.id, 'app:bad');
    for (let lost = 0; lost < 5;) {
      await w.pass(app.id);
      if ((await read(app.id)).podUid) { cluster.remove('pods', serviceRunPodName(app.id)); lost++; await w.pass(app.id); }
    }
    await settled(app.id);
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /failed five times/);
    assert.equal((await appFiles(app.id))['/app/uploads/new'], undefined);
    await w.drop(app.id);
  });

  await t.test('stopped or deleted in the middle of a deploy', async () => {
    const app = await deployed('Stopped', 'app:1', [UPLOADS]);
    await write(app.id, '/app/uploads/photo', 'a photo');
    const before = await appFiles(app.id);
    for (const passes of [0, 1, 2, 4, 8]) {
      await deploy(app.id, 'app:bad');
      for (let i = 0; i < passes; i++) await w.pass(app.id);
      await w.lifecycle().stop(w.caller, app.id);
      const stopped = await settled(app.id, 'STOPPED');
      assert.equal(stopped.targetReleaseId, app.currentReleaseId, `after ${passes} passes`);
      await w.lifecycle().startService(w.caller, app.id);
      await settled(app.id);
      assert.deepEqual(await appFiles(app.id), before, `after ${passes} passes`);
    }
    await deploy(app.id, 'app:bad');
    for (let i = 0; i < 5; i++) await w.pass(app.id);
    assert.ok((await read(app.id)).snapshotPvcName);
    await w.drop(app.id);
  });

  await t.test('a volume no longer used is deleted once it is free, however often that fails, and for a stopped app too', async () => {
    const app = await deployed('Cleanup', 'app:1', [UPLOADS]);
    cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 500, times: 3 });
    await deploy(app.id, 'app:2');
    await w.until(app.id, (row) => row.state === 'RUNNING');
    await w.pass(app.id);
    assert.deepEqual((await read(app.id)).retiredPvcNames, [`${app.pvcName}-r2`]);
    await settled(app.id);
    await appFiles(app.id);

    // After a return the old volume is still attached to a node: it is left until it is free.
    await deploy(app.id, 'app:bad');
    const old = cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', app.pvcName)!.spec.volumeName!;
    await w.until(app.id, (row) => row.returnedFromReleaseId !== null);
    cluster.autoDetach = false;
    await w.until(app.id, (row) => row.state === 'RUNNING');
    for (let i = 0; i < 3; i++) await w.pass(app.id);
    const attached = [...cluster.volumeAttachments.values()].some((a) => a.spec.source.persistentVolumeName === old);
    assert.equal((await read(app.id)).retiredPvcNames.includes(app.pvcName), attached);
    cluster.autoDetach = true;
    cluster.detach(old);
    await settled(app.id);

    cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 500, times: 1 });
    await deploy(app.id, 'app:1');
    await w.until(app.id, (row) => row.state === 'RUNNING');
    await w.lifecycle().stop(w.caller, app.id);
    await settled(app.id, 'STOPPED');
    await w.drop(app.id);
  });

  await t.test('a promoted sandbox: the previous release gives way when both do not fit, and a refused folder is told', async () => {
    await w.world.sweepNow();
    const source = await w.world.running(w.owner.id, null);
    w.world.cluster.mutate<Pod>('pods', source.podName!, (pod) => {
      pod.status = { ...pod.status, phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] };
    });
    w.world.cluster.onExec = (exec) => {
      exec.stdout(JSON.stringify({ '/app/main': 'promoted', '/app/uploads/seed': 'from the sandbox' }));
      exec.exit(0);
    };
    images.serve = { files: {} };
    const app = await deployed('Promoted', 'app:1', [UPLOADS]);
    w.imports.push({ exitCode: 3, stderr: 'IMAGE_TOO_LARGE' });
    await w.lifecycle().deploy(w.caller, app.id, { from: { sandboxId: source.id }, command: 'serve' });
    await settled(app.id);
    assert.deepEqual(w.importCommands.map((command) => command.includes('--drop-previous')), [false, true]);
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'promoted', '/app/uploads/seed': 'seed 1' });
    assert.equal((await view(app.id)).previousRelease, null, 'its files are gone, so nothing offers it');
    await assert.rejects(w.lifecycle().rollback(w.caller, app.id), /no previous version/);

    w.imports.push({ exitCode: 4, stderr: 'orbit-sandbox-init: FOLDER_REFUSED: uploads (/app/uploads): /app/uploads is not a folder\n' });
    await w.lifecycle().deploy(w.caller, app.id, { from: { sandboxId: source.id }, command: 'serve' });
    await settled(app.id);
    assert.match((await view(app.id)).lastDeployFailure?.failure ?? '', /^A folder cannot be kept: uploads .* is not a folder\.$/);
    await w.drop(app.id);
  });

  await t.test('an apiserver that dies at any point of a deploy leaves nothing the next one cannot finish', async (t2) => {
    let points = 0;
    w.passEvery(20 * SECOND);
    for (const [image, outcome] of [['app:2', 'two'], ['app:bad', 'one']] as const) {
      const app = await deployed(`Crash ${image}`, 'app:1', [UPLOADS]);
      await write(app.id, '/app/uploads/photo', 'a photo');
      for (const when of ['before', 'after'] as const) {
        for (let change = 1; ; change++) {
          assert.ok(change < 80, 'a deploy ends');
          await deploy(app.id, image);
          const life = w.restart({ change, when });
          for (let i = 0; i < 110 && !life.dead; i++) {
            await w.pass(app.id);
            const row = await read(app.id);
            if (row.state === 'RUNNING' && !row.retiredPvcNames.length) break;
          }
          const died = life.dead;
          w.restart();
          await settled(app.id);
          const files = await appFiles(app.id);
          assert.equal(files['/app/main'], outcome, `${image}: died ${when} change ${change}`);
          assert.equal(files['/app/uploads/photo'], 'a photo', `${image}: died ${when} change ${change}`);
          assert.equal(files['/app/uploads/new'], undefined);
          if (!died) break;
          points++;
        }
      }
      await w.drop(app.id);
    }
    t2.diagnostic(`${points} points at which an apiserver died`);
    assert.ok(points >= 40, `${points} points`);
  });

  await t.test('a cluster that fails at each change of a deploy, once made and once not, ends the same', async () => {
    w.passEvery(20 * SECOND);
    for (const [image, outcome] of [['app:2', 'two'], ['app:bad', 'one']] as const) {
      const app = await deployed(`Fault ${image}`, 'app:1', [UPLOADS]);
      await write(app.id, '/app/uploads/photo', 'a photo');
      for (const op of ['create', 'delete', 'get', 'exec', 'listVolumeAttachments'] as const) {
        for (const mode of op === 'create' || op === 'delete' ? ['commit-then-timeout', 'status', 'unreachable'] as const : ['status', 'unreachable'] as const) {
          for (const skip of [0, 1, 2, 5, 9]) {
            await deploy(app.id, image);
            for (let i = 0; i < skip; i++) await w.pass(app.id);
            cluster.inject({ op, mode, ...(mode === 'status' ? { status: 500 } : {}), times: 2 });
            await settled(app.id);
            cluster.clearFaults();
            const files = await appFiles(app.id);
            assert.deepEqual([files['/app/main'], files['/app/uploads/photo']], [outcome, 'a photo'], `${image}: ${op} ${mode} after ${skip} passes`);
          }
        }
      }
      await w.drop(app.id);
    }
  });

});
