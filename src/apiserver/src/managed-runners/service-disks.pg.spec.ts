/**
 * The folders an image declares, the size of an App's disk, its growth and its free space (docs/cloud-services-design.md
 * §9.10), over a real PostgreSQL migrated from empty and the services namespace of test-support/service-world.ts, whose
 * API server enforces a quota and sends every Pod and exec through the admission:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-disks.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PersistentVolumeClaim, Pod } from './kube-client';
import { serviceRunPodName } from './managed-service-pods';
import {
  SERVICE_CREATE_APPROVAL_TOOL_NAME, SERVICE_DEPLOY_APPROVAL_TOOL_NAME, SERVICE_GROW_DISK_APPROVAL_TOOL_NAME, serviceCardInput,
} from './service-approval';
import { componentsJson, componentsOf } from './service-components';
import { ServiceControl } from './service-control';
import type { ServiceFolder } from './service-folders';
import { serviceWorld } from '../test-support/service-world';

const URL = process.env.COORDINATOR_PG_URL;
const GIB = 2 ** 30;
const UPLOADS: ServiceFolder = { name: 'uploads', path: '/app/uploads', component: 'web' };
const code = (expected: string) => (error: { response?: { code?: string } }) => error.response?.code === expected;

test('an image’s own folders, and a disk that grows and is watched', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await serviceWorld(t);
  const { images, read, deployed, deploy, settled, appFiles, write, view, cluster, told, said, caller } = w;
  images['app:1'] = { files: { '/app/main': 'one', '/var/lib/app/seed': 'seed 1' }, volumes: ['/var/lib/app'] };
  images['app:2'] = { files: { '/app/main': 'two', '/var/lib/app/seed': 'seed 2' }, volumes: ['/var/lib/app'] };
  images['app:bad'] = { healthy: false, files: { '/app/main': 'bad' }, volumes: ['/var/lib/app'], run: (put) => put('/var/lib/app/rows', 'CHANGED') };
  images['app:bare'] = { files: { '/app/main': 'bare', '/var/lib/app/seed': 'seed 3' } };
  const claimed = async (id: string) => cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', (await read(id)).pvcName)!.spec.resources!.requests!.storage;
  const names = async (id: string) => (await view(id)).folders.map(({ name, mounted, fromImage }) => `${mounted ? '' : '-'}${fromImage ? '*' : ''}${name}`).sort();

  await t.test('files in a folder nobody listed survive a deploy and a failed deploy', async () => {
    const app = await deployed('Declared', 'app:1');
    assert.deepEqual((await view(app.id)).folders, [
      { name: 'var-lib-app', path: '/var/lib/app', component: 'web', mounted: true, fromImage: true, usedBytes: null },
    ]);
    assert.equal((await appFiles(app.id))['/var/lib/app/seed'], 'seed 1', 'it starts with the image’s files');
    await write(app.id, '/var/lib/app/rows', 'rows');
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'two', '/var/lib/app/seed': 'seed 1', '/var/lib/app/rows': 'rows' });
    await deploy(app.id, 'app:bad');
    await settled(app.id);
    assert.deepEqual(told(app.id), ['RETURNED']);
    assert.deepEqual(await appFiles(app.id), { '/app/main': 'two', '/var/lib/app/seed': 'seed 1', '/var/lib/app/rows': 'rows' });

    // A version that declares it no more still finds it, until a deploy says which folders the app has.
    await deploy(app.id, 'app:bare');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows');
    await w.lifecycle().rollback(caller, app.id);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows');
    await deploy(app.id, 'app:bare', []);
    await settled(app.id);
    assert.deepEqual(await names(app.id), ['-*var-lib-app']);
    assert.equal((await appFiles(app.id))['/var/lib/app/seed'], 'seed 3');
    await deploy(app.id, 'app:1', []);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows', 'declared again: the same data');
    await w.drop(app.id);
  });

  await t.test('a listed path wins over the image’s, and keeps its data when it is listed no more', async () => {
    const app = await deployed('Listed', 'app:1', [{ name: 'mine', path: '/var/lib/app', component: 'web' }]);
    assert.deepEqual(await names(app.id), ['mine']);
    await write(app.id, '/var/lib/app/rows', 'rows');
    await deploy(app.id, 'app:2', []);
    await settled(app.id);
    assert.deepEqual(await names(app.id), ['*mine'], 'the image declares it still');
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows');
    await assert.rejects(deploy(app.id, 'app:1', [{ name: 'other', path: '/var/lib/app', component: 'web' }]), /Use the name mine/);
    await deploy(app.id, 'app:1', [UPLOADS]);
    await settled(app.id);
    assert.deepEqual(await names(app.id), ['*mine', 'uploads']);
    await w.drop(app.id);
  });

  await t.test('a path that cannot be kept is not mounted, is reported, and does not stop the app', async () => {
    images['app:odd'] = { files: { '/app/main': 'odd', '/srv/link/x': 'x' }, volumes: ['/run/app', '/etc', '/srv/link', '/var/lib/app/'], links: ['/srv/link'] };
    const app = await deployed('Odd', 'app:odd');
    assert.deepEqual(await names(app.id), ['*var-lib-app']);
    const pod = JSON.stringify(cluster.object<Pod>('pods', serviceRunPodName(app.id)));
    for (const path of ['=/run/app', '=/etc', '=/srv/link']) assert.equal(pod.includes(path), false, path);
    assert.deepEqual((await view(app.id)).components[0].notKept, [
      { path: '/etc', reason: 'it belongs to the system the app runs on.' },
      { path: '/run/app', reason: 'Orbit provides that folder itself.' },
      { path: '/srv/link', reason: '/srv/link is a symbolic link. List the folder it leads to.' },
    ]);
    // Neither a restart nor a deploy without a new source looks for them again.
    await w.lifecycle().deploy(caller, app.id, { environment: { A: '1' } } as never);
    await settled(app.id);
    assert.equal((await view(app.id)).components[0].notKept.length, 3);
    await deploy(app.id, 'app:1');
    await settled(app.id);
    assert.deepEqual((await view(app.id)).components[0].notKept, []);
    await w.drop(app.id);
  });

  await t.test('an app from before this keeps the folder from its next version on, with what was written there', async () => {
    const app = await deployed('Before', 'app:bare');
    const release = await w.db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: app.id } });
    const [{ image, ...component }] = componentsOf(release, app);
    await w.db.managedServiceRelease.update({ where: { id: release.id }, data: {
      components: componentsJson([{ ...component, image: { env: image!.env, user: null, workingDir: null } }]),
    } });
    await write(app.id, '/var/lib/app/rows', 'written before');
    await deploy(app.id, 'app:1');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'written before');
    await deploy(app.id, 'app:2');
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'written before');
    await w.drop(app.id);
  });

  await t.test('a promoted sandbox brings the folders of the image it was made from', async () => {
    await w.world.sweepNow();
    const source = await w.world.running(w.owner.id, null);
    await w.db.managedSandbox.update({ where: { id: source.id }, data: { imageVolumes: ['/var/lib/app'] } });
    w.world.cluster.mutate<Pod>('pods', source.podName!, (pod) => {
      pod.status = { ...pod.status, phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] };
    });
    w.world.cluster.onExec = (exec) => {
      exec.stdout(JSON.stringify({ '/app/main': 'promoted', '/var/lib/app/rows': 'from the sandbox' }));
      exec.exit(0);
    };
    images.serve = { files: {} };
    const made = await w.lifecycle().create(caller, { from: { sandboxId: source.id }, command: 'serve', port: 8080, name: 'Promoted' });
    await settled(made.id);
    assert.deepEqual(await names(made.id), ['*var-lib-app']);
    assert.equal((await appFiles(made.id))['/var/lib/app/rows'], 'from the sandbox');
    await w.drop(made.id);
  });

  const runner = await w.db.runner.create({ data: { ownerId: w.owner.id, name: 'disks', tokenHash: `disks-${w.owner.id}`, status: 'ONLINE' } });
  const workspace = await w.db.workspace.create({ data: { ownerId: w.owner.id, runnerId: runner.id, name: 'disks', workDir: '/tmp/disks' } });
  const session = await w.db.session.create({ data: {
    ownerId: w.owner.id, creatorId: w.owner.id, workspaceId: workspace.id, assignedRunnerId: runner.id, title: 'disks', prompt: 'x',
    permissionMode: 'bypassPermissions', actualPermissionMode: 'bypassPermissions',
  } });
  const agent = { accountId: w.owner.id, runnerId: runner.id, sessionHeader: session.id };
  const control = () => new ServiceControl(w.prisma, w.lifecycle());
  const card = (tool: string, input: Record<string, unknown>) =>
    serviceCardInput(w.prisma, w.lifecycle(), { ownerId: w.owner.id, runnerId: runner.id, sessionId: session.id }, tool, input) as Promise<Record<string, any>>;
  const approved = async (tool: string, input: Record<string, unknown>) => (await w.db.approval.create({ data: {
    sessionId: session.id, toolName: tool, input: await card(tool, input), status: 'ALLOWED', decidedById: w.owner.id, decidedAt: new Date(),
  } })).id;

  await t.test('the card of a new app shows the folders the image declares and the size of the disk', async () => {
    const input = { name: 'Card', from: { image: 'app:odd' }, command: 'app:1', port: 8080, folders: [{ name: 'uploads', path: '/app/uploads' }], diskGiB: 12 };
    const shown = await card(SERVICE_CREATE_APPROVAL_TOOL_NAME, input);
    assert.equal(shown.diskGiB, 12);
    assert.deepEqual(shown.components[0].keptFolders, ['srv-link (/srv/link, declared by the image)', 'uploads (/app/uploads)', 'var-lib-app (/var/lib/app, declared by the image)']);
    assert.deepEqual(shown.components[0].notKept, [
      '/etc is declared by the image and not kept: it belongs to the system the app runs on.',
      '/run/app is declared by the image and not kept: Orbit provides that folder itself.',
    ]);
    assert.match(shown.afterDeploy, /var-lib-app \(\/var\/lib\/app, declared by the image\)/);
    // The card covers the size: another one is another request.
    const approvalId = await approved(SERVICE_CREATE_APPROVAL_TOOL_NAME, input);
    await assert.rejects(control().create(agent, { ...input, diskGiB: 16, approvalId }), code('SERVICE_APPROVAL_REQUIRED'));
    const made = await control().create(agent, { ...input, approvalId });
    await settled(made.id);
    assert.equal(made.diskGiB, 12);
    assert.equal(await claimed(made.id), '12Gi');
    const deployCard = await card(SERVICE_DEPLOY_APPROVAL_TOOL_NAME, { serviceId: made.id, from: { image: 'app:2' } });
    assert.deepEqual(deployCard.components[0].keptFolders, ['uploads (/app/uploads)', 'var-lib-app (/var/lib/app, declared by the image)']);
    await w.drop(made.id);
  });

  await t.test('the size follows the CPU when nobody chooses, has a limit, and needs room for a copy too', async () => {
    const make = (name: string, more: Record<string, unknown>) =>
      w.lifecycle().create(caller, { from: { image: 'app:1' }, command: 'app:1', port: 8080, name, ...more });
    const plain = await make('Default', { cpuMillis: 500 });
    assert.equal(plain.diskGiB, 8);
    for (const diskGiB of [3, 4.5, 33]) await assert.rejects(make('Refused', { diskGiB }), /whole number of GiB, from 4 to 32/);
    await w.db.serviceDeploymentSetting.upsert({ where: { id: 1 }, create: { id: 1, largestCpuMillis: 2000, maxServicesPerAccount: 9, largestDiskGiB: 6 }, update: { largestDiskGiB: 6 } });
    await assert.rejects(make('Refused', { diskGiB: 7 }), /from 4 to 6\. An administrator sets the largest/);
    const capped = await make('Capped', { cpuMillis: 500 });
    assert.equal(capped.diskGiB, 6);
    await w.db.serviceDeploymentSetting.update({ where: { id: 1 }, data: { largestDiskGiB: null } });
    cluster.resourceQuota = { name: 'service-budget', hard: { 'requests.storage': '100Gi' } };
    const refusal = (error: { response?: { code?: string; message?: string } }) => {
      assert.equal(error.response?.code, 'SERVICE_NO_ROOM');
      assert.match(error.response?.message ?? '', /no room on the cluster for an app with a 64 GiB disk\. It needs 128 GiB: .*Nothing was created/);
      return true;
    };
    await assert.rejects(make('Too large', { diskGiB: 64 }), refusal);
    await assert.rejects(card(SERVICE_CREATE_APPROVAL_TOOL_NAME, { name: 'Too large', from: { image: 'app:1' }, command: 'x', port: 8080, diskGiB: 64 }), refusal);
    cluster.resourceQuota = undefined;
    await w.db.serviceDeploymentSetting.deleteMany();
    await w.drop(plain.id);
    await w.drop(capped.id);
  });

  await t.test('growing asks the owner once in every mode, keeps the data, and is refused before the card when it cannot be done', async () => {
    const app = await deployed('Growing', 'app:1');
    await write(app.id, '/var/lib/app/rows', 'rows');
    const grow = (diskGiB: number, approvalId?: string) => control().growDisk(agent, app.id, { diskGiB, approvalId });
    const ask = (diskGiB: number) => card(SERVICE_GROW_DISK_APPROVAL_TOOL_NAME, { serviceId: app.id, diskGiB });
    const uid = (await read(app.id)).podUid;
    for (const attempt of [grow, ask]) {
      await assert.rejects(attempt(2), code('SERVICE_DISK_SHRINK'));
      await assert.rejects(attempt(4), /has a disk of 4 GiB already/);
      await assert.rejects(attempt(40), /from 4 to 32/);
      cluster.resourceQuota = { name: 'service-budget', hard: { 'requests.storage': '19Gi' } };
      await assert.rejects(attempt(10), (error: { response?: { code?: string; message?: string } }) => {
        assert.equal(error.response?.code, 'SERVICE_NO_ROOM');
        assert.match(error.response?.message ?? '', /from 4 to 10 GiB\. It needs 16 GiB: 6 GiB for the disk, and 10 GiB for the copy.*Nothing was changed/);
        return true;
      });
      cluster.resourceQuota = undefined;
    }
    await assert.rejects(grow(10), code('SERVICE_APPROVAL_REQUIRED'), 'in Bypass too');
    assert.deepEqual([await claimed(app.id), (await read(app.id)).podUid, (await read(app.id)).diskGiB], ['4Gi', uid, 4], 'nothing was changed');

    // Exactly the room it says it needs.
    cluster.resourceQuota = { name: 'service-budget', hard: { 'requests.storage': '20Gi' } };
    const shown = await ask(10);
    assert.deepEqual([shown.action, shown.diskGiBNow, shown.diskGiB], ['grow disk', 4, 10]);
    assert.match(shown.notice, /restarts .* never shrink again/);
    const approvalId = await approved(SERVICE_GROW_DISK_APPROVAL_TOOL_NAME, { serviceId: app.id, diskGiB: 10 });
    await assert.rejects(grow(12, approvalId), code('SERVICE_NO_ROOM'));
    await assert.rejects(grow(9, approvalId), code('SERVICE_APPROVAL_REQUIRED'));
    assert.equal((await grow(10, approvalId)).state, 'DEPLOYING');
    const grown = await settled(app.id);
    assert.notEqual(grown.podUid, uid, 'it was restarted');
    assert.deepEqual([await claimed(app.id), grown.diskGiB, grown.reservedDiskGiB], ['10Gi', 10, 10]);
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows');
    await assert.rejects(control().growDisk(agent, app.id, { diskGiB: 11, approvalId }), /SERVICE_NO_ROOM|room|confirmation/, 'one card, once');

    // The clone of a deploy is as large, and a return runs on it.
    await deploy(app.id, 'app:bad');
    await settled(app.id);
    assert.equal(await claimed(app.id), '10Gi');
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows');
    cluster.resourceQuota = undefined;

    await w.lifecycle().stop(caller, app.id);
    await settled(app.id, 'STOPPED');
    await w.lifecycle().growDisk(caller, app.id, 12);
    await w.pass(app.id);
    assert.deepEqual([await claimed(app.id), (await read(app.id)).state], ['12Gi', 'STOPPED'], 'a stopped app stays stopped');
    await w.lifecycle().startService(caller, app.id);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows');
    await deploy(app.id, 'app:2');
    await assert.rejects(w.lifecycle().growDisk(caller, app.id, 14), /already changing state/);
    await settled(app.id);
    await w.drop(app.id);
  });

  await t.test('a growth the cluster refuses, or that is interrupted anywhere, leaves an app that runs with its data', async () => {
    const app = await deployed('Interrupted', 'app:1');
    await write(app.id, '/var/lib/app/rows', 'rows');
    const uid = (await read(app.id)).podUid;
    cluster.inject({ op: 'patch', kind: 'persistentvolumeclaims', mode: 'status', status: 422 });
    await assert.rejects(w.lifecycle().growDisk(caller, app.id, 6), /cluster refused to grow/);
    assert.deepEqual([(await read(app.id)).diskGiB, (await read(app.id)).podUid], [4, uid]);

    // The room goes between the record and the next start: the app is up on the disk it has.
    cluster.inject({ op: 'patch', kind: 'persistentvolumeclaims', mode: 'unreachable' });
    await w.lifecycle().growDisk(caller, app.id, 6);
    cluster.resourceQuota = { name: 'service-budget', hard: { 'requests.storage': '5Gi' } };
    await settled(app.id);
    cluster.resourceQuota = undefined;
    assert.deepEqual([(await read(app.id)).diskGiB, await claimed(app.id)], [4, '4Gi']);

    let size = 4;
    for (const when of ['before', 'after'] as const) {
      for (let change = 1; ; change++) {
        size++;
        const life = w.restart({ change, when });
        await w.lifecycle().growDisk(caller, app.id, size).catch(() => undefined);
        for (let i = 0; i < 40 && !life.dead && (await read(app.id)).state !== 'RUNNING'; i++) await w.pass(app.id);
        const died = life.dead;
        w.restart();
        // It may have died with the Pod gone and the row still RUNNING: the first pass sees that.
        await w.pass(app.id);
        await settled(app.id);
        const { diskGiB } = await read(app.id);
        if (diskGiB < size) await w.lifecycle().growDisk(caller, app.id, size);
        else if (await claimed(app.id) !== `${size}Gi`) await w.lifecycle().restart(caller, app.id);
        await settled(app.id);
        assert.equal(await claimed(app.id), `${size}Gi`, `died ${when} change ${change}`);
        assert.equal((await appFiles(app.id))['/var/lib/app/rows'], 'rows');
        if (!died) break;
        assert.ok(change < 25, 'a growth ends');
      }
    }
    await w.drop(app.id);
  });

  await t.test('the owner is told once before the disk is full, and which folder uses the most', async () => {
    const app = await deployed('Filling', 'app:1', [UPLOADS]);
    assert.equal((await view(app.id)).disk, null);
    const minute = 60_000;
    const passes = async (used: number, folders?: Record<string, number>, count = 3) => {
      Object.assign(w.disk, { used, folders });
      for (let i = 0; i < count; i++) await w.pass(app.id, 20_000);
    };
    await passes(0.5, { uploads: 1.5 * GIB, 'var-lib-app': 0.25 * GIB });
    const half = await view(app.id);
    assert.deepEqual({ ...half.disk, measuredAt: null }, { totalBytes: 4 * GIB, usedBytes: 2 * GIB, freeBytes: 2 * GIB, low: false, largestFolder: 'uploads', measuredAt: null });
    assert.deepEqual(half.folders.map(({ name, usedBytes }) => [name, usedBytes]), [['uploads', 1.5 * GIB], ['var-lib-app', 0.25 * GIB]]);
    assert.deepEqual(told(app.id), []);

    // It fills quickly: what the folders hold now is not known yet, and an old answer would name the wrong one.
    await passes(0.9, undefined);
    assert.deepEqual(told(app.id), []);
    assert.equal((await view(app.id)).disk?.low, true);
    await passes(0.9, { uploads: 1.5 * GIB, 'var-lib-app': 1.75 * GIB });
    assert.deepEqual(told(app.id), ['DISK_LOW']);
    assert.equal(said(app.id)[0], 'Its disk is 90% full: 0.4 GiB of 4.0 GiB is free. The folder var-lib-app uses the most, 1.8 GiB. Free some space, or ask an agent to grow the disk.');
    // Neither time, a new apiserver, a restart nor a little less brings another.
    w.restart();
    await passes(0.83, { uploads: 1, 'var-lib-app': 2 }, 10);
    await w.lifecycle().restart(caller, app.id);
    await settled(app.id);
    await passes(0.95, { uploads: 1, 'var-lib-app': 2 }, 10);
    assert.deepEqual(told(app.id), ['DISK_LOW']);

    await passes(0.4, { uploads: 1, 'var-lib-app': 2 });
    assert.equal((await view(app.id)).disk?.low, false);
    // Without an answer for the folders, the owner is still told in time.
    await passes(0.86, undefined, 2 + 2 * minute / 20_000);
    assert.deepEqual(told(app.id), ['DISK_LOW', 'DISK_LOW']);
    w.disk.used = null;
    await w.drop(app.id);
  });
});
