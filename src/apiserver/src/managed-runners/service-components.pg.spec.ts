/**
 * Several components in one App (docs/cloud-services-design.md §9.9), over a real PostgreSQL migrated from empty and the
 * services namespace of test-support/service-world.ts, whose API server sends every Pod and exec through the admission:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-components.pg.spec.ts
 *
 * What the supervisor does with what it is sent is in src/sandbox-init/service_component_test.go.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Pod } from './kube-client';
import { serviceCopyPodName, serviceRunPodName } from './managed-service-pods';
import { type ComponentInput, componentsOf } from './service-components';
import { ServiceControl } from './service-control';
import { POSTGRES_COMMAND, POSTGRES_IMAGE } from './service-postgres';
import { serviceWorld } from '../test-support/service-world';

const URL = process.env.COORDINATOR_PG_URL;
const WEB: ComponentInput = {
  name: 'web', from: { image: 'app:1' }, command: 'app:1', port: 8080, environment: { LOG_LEVEL: 'info' }, folders: [{ name: 'uploads', path: '/app/uploads' }],
};
const DB: ComponentInput = { name: 'db', preset: 'postgres' };
const WORKER: ComponentInput = { name: 'worker', from: { image: 'worker:1' }, command: 'worker:1', port: 9000, environment: { QUEUE: 'mail' }, url: false };
const SECRET = 'a-secret-only-the-owner-knows';

process.env.PROVIDER_SECRET_KEY ??= 'service-components-spec-key';

test('an App runs several components, each with what is its own', { skip: !URL, timeout: 600_000 }, async (t) => {
  const w = await serviceWorld(t);
  const { images, read, settled, appFiles, write, view, deployedApp, configured, caller } = w;
  const control = () => new ServiceControl(w.prisma, w.lifecycle());
  const owner = { accountId: w.owner.id, runnerId: null };
  images['app:1'] = { files: { '/app/main': 'one', '/app/uploads/seed': 'seed' }, env: ['PATH=/image/bin', 'LOG_LEVEL=image', 'FROM_IMAGE=1'], user: 'node', workingDir: '/app' };
  images['app:2'] = { ...images['app:1'], files: { '/app/main': 'two' } };
  images['app:bad'] = { files: { '/app/main': 'bad' }, healthy: false, run: (put) => put('/app/uploads/photo', 'CHANGED') };
  images['worker:1'] = { files: { '/w/main': 'worker' } };
  images['worker:2'] = { files: { '/w/main': 'worker two' } };
  images[POSTGRES_IMAGE] = { files: { '/usr/lib/postgresql/17/bin/postgres': '' }, env: ['PGDATA=/var/lib/postgresql/data'] };
  // What the preset's program does to its folder, once.
  images.db = { files: {}, run: (put) => put('/var/lib/postgresql/data/pgdata/PG_VERSION', '17') };
  images[POSTGRES_COMMAND] = images.db;

  const sent = (id: string) => {
    const uid = w.cluster.object<Pod>('pods', serviceRunPodName(id))!.metadata.uid;
    const configuration = configured.find(({ podUid }) => podUid === uid)!;
    return { ...configuration, of: (name: string) => configuration.components.find((component) => component.name === name)! };
  };
  const webSecret = (id: string, name = 'API_KEY', value = SECRET, component?: string) => control().putSecret(owner, id, component, name, value);

  await t.test('web and Postgres: separate users, files, folders, variables and secrets, in the order they depend on each other', async () => {
    const app = await deployedApp('Shop', [{ ...WEB, requiredSecrets: ['API_KEY'] }, DB], true);
    assert.equal(app.state, 'AWAITING_SECRETS');
    await webSecret(app.id);
    await settled(app.id);
    const configuration = sent(app.id);
    assert.equal(configuration.public, 'web');
    const web = configuration.of('web');
    const db = configuration.of('db');
    const password = db.secrets.POSTGRES_PASSWORD;
    assert.match(password, /^[A-Za-z0-9_-]{32}$/);
    assert.deepEqual(web, {
      name: 'web', user: 'node', command: ['/bin/sh', '-c', 'app:1'], cwd: '/app', port: 8080, dependsOn: ['db'],
      env: images['app:1'].env, environment: { LOG_LEVEL: 'info' },
      secrets: { API_KEY: SECRET, DATABASE_URL: `postgresql://app:${password}@db:5432/app` },
    });
    assert.deepEqual({ ...db, command: null, cwd: undefined }, {
      name: 'db', user: 'postgres', command: null, cwd: undefined, port: 5432, health: 'postgres', stopSignal: 'SIGINT', dependsOn: [],
      env: ['PGDATA=/var/lib/postgresql/data'], environment: {}, secrets: { POSTGRES_PASSWORD: password },
    }, 'the database gets no variable and no secret of web');

    assert.deepEqual(Object.keys(await appFiles(app.id, 'web')).sort(), ['/app/main', '/app/uploads/seed']);
    assert.deepEqual(Object.keys(await appFiles(app.id, 'db')).sort(), ['/usr/lib/postgresql/17/bin/postgres', '/var/lib/postgresql/data/pgdata/PG_VERSION']);
    const pod = w.cluster.object<Pod>('pods', serviceRunPodName(app.id))!;
    for (const secret of [SECRET, password]) assert.equal(JSON.stringify(pod).includes(secret), false, 'no secret is in the Pod');

    // One route, to web. No name leads to the database.
    const routes = await w.db.managedSandboxRoute.findMany({ where: { serviceId: app.id } });
    assert.deepEqual(routes.map(({ port }) => port), [8080]);
    const seen = await view(app.id);
    assert.equal(seen.url, `https://${routes[0].host}`);
    assert.deepEqual(seen.components.map(({ name, hasUrl, user, port, folders, setByOrbit, secrets }) => ({ name, hasUrl, user, port, folders, setByOrbit, secrets })), [
      { name: 'web', hasUrl: true, user: 'node', port: 8080, folders: ['uploads'], setByOrbit: ['DATABASE_URL'], secrets: [{ name: 'API_KEY', required: true, set: true }] },
      { name: 'db', hasUrl: false, user: 'postgres', port: 5432, folders: ['db-data'], setByOrbit: [], secrets: [] },
    ]);
    assert.deepEqual(seen.pendingChanges, []);

    // What the app itself writes comes back without any of them, whoever wrote it.
    const logs = await control().logs(owner, app.id, { component: 'db' });
    assert.ok(logs.data.includes('[redacted]') && logs.data.includes('PGDATA'));
    assert.deepEqual(w.logCommands.at(-1)!.slice(3, 5), ['--component', 'db']);
    await assert.rejects(control().logs(owner, app.id, { component: 'cache' }), /no component cache. It has web, db/);
    const release = await w.db.managedServiceRelease.findFirstOrThrow({ where: { serviceId: app.id } });
    const everything = JSON.stringify([seen, logs, release, await read(app.id), await control().listSecrets(owner, app.id), w.notices]);
    for (const secret of [SECRET, password]) assert.equal(everything.includes(secret), false, 'no answer, log, notice or stored release has a secret');

    // A Pod that is lost: the next one gets the same secrets again.
    w.cluster.remove('pods', serviceRunPodName(app.id));
    await w.pass(app.id);
    await settled(app.id);
    assert.deepEqual(sent(app.id).components, configuration.components);
    await w.drop(app.id);
    assert.equal(await w.db.managedServiceSecret.count({ where: { serviceId: app.id } }), 0);
  });

  await t.test('one unhealthy component is named, and the others are not blamed', async () => {
    const app = await deployedApp('Named', [WEB, DB]);
    w.unwell.set('db', 'it does not accept connections');
    await w.pass(app.id, 20_000);
    const seen = await view(app.id);
    assert.deepEqual([seen.health, seen.healthDetail], ['UNHEALTHY', 'db: it does not accept connections']);
    assert.deepEqual(seen.components.map(({ name, health, healthDetail }) => [name, health, healthDetail]),
      [['web', 'HEALTHY', null], ['db', 'UNHEALTHY', 'it does not accept connections']]);
    w.unwell.clear();
    await w.drop(app.id);
  });

  await t.test('a deploy of web replaces its files alone, and a failed one returns the data of both', async () => {
    const app = await deployedApp('Deployed', [WEB, DB]);
    await write(app.id, '/app/uploads/photo', 'a photo');
    await write(app.id, '/var/lib/postgresql/data/pgdata/rows', 'rows', 'db');
    const { release: first, components: before } = await w.lifecycle().app(await read(app.id));
    const password = sent(app.id).of('db').secrets.POSTGRES_PASSWORD;
    await w.lifecycle().deploy(caller, app.id, { components: [{ name: 'web', from: { image: 'app:2' } }] });
    await settled(app.id);
    const { components } = await w.lifecycle().app(await read(app.id));
    assert.deepEqual(components[1], before[1], 'the database keeps its files, and is not unpacked again');
    assert.notEqual(components[0].rootDir, before[0].rootDir);
    assert.equal((await appFiles(app.id))['/app/main'], 'two');
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], 'a photo');
    assert.equal((await appFiles(app.id, 'db'))['/var/lib/postgresql/data/pgdata/rows'], 'rows');
    assert.equal(sent(app.id).of('db').secrets.POSTGRES_PASSWORD, password);
    assert.equal(sent(app.id).of('web').command[2], 'app:1', 'what is not named stays');

    await w.lifecycle().deploy(caller, app.id, { components: [{ name: 'web', from: { image: 'app:bad' }, command: 'app:bad' }] });
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], 'a photo');
    assert.equal((await appFiles(app.id, 'db'))['/var/lib/postgresql/data/pgdata/rows'], 'rows');
    assert.equal((await view(app.id)).lastDeployFailure?.sequence, 3);

    await w.lifecycle().rollback(caller, app.id);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'one');
    assert.equal((await appFiles(app.id, 'db'))['/var/lib/postgresql/data/pgdata/rows'], 'rows');
    assert.equal((await w.lifecycle().app(await read(app.id))).components[0].rootDir, componentsOf(first, app)[0].rootDir);
    await w.drop(app.id);
  });

  await t.test('components join, change and leave, and none ever sees the folder of another', async () => {
    const app = await deployedApp('Grown', [WEB]);
    assert.equal(sent(app.id).of('web').user, 'node');
    await write(app.id, '/app/uploads/photo', 'a photo');
    const deploy = async (components: ComponentInput[]) => {
      await w.lifecycle().deploy(caller, app.id, { components });
      await settled(app.id);
    };
    await deploy([DB, WORKER]);
    const grown = sent(app.id);
    assert.deepEqual(grown.components.map(({ name, user, dependsOn }) => [name, user, dependsOn]),
      [['web', 'node', ['db']], ['db', 'postgres', []], ['worker', '20001:20001', ['db']]], 'one whose image says root gets a user of its own');
    assert.deepEqual(grown.of('worker').environment, { QUEUE: 'mail' });
    assert.ok(grown.of('worker').secrets.DATABASE_URL && grown.of('web').secrets.DATABASE_URL);
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], 'a photo');
    assert.equal((await appFiles(app.id, 'worker'))['/app/uploads/photo'], undefined);

    const refused = (components: ComponentInput[], why: RegExp) => assert.rejects(w.lifecycle().deploy(caller, app.id, { components }), why);
    await refused([{ name: 'worker', from: { image: 'worker:2' }, folders: [{ name: 'uploads', path: '/data' }] }], /uploads belongs to web/);
    await refused([{ name: 'worker', from: { image: 'worker:2' }, folders: [{ name: 'db-data', path: '/data' }] }], /db-data belongs to db/);
    await refused([{ name: 'worker', folders: [{ name: 'spool', path: '/w/spool' }] }], /Give from as well/);
    await refused([{ name: 'web', port: 8081 }], /its port stays 8080/);
    await refused([{ name: 'worker', url: true }], /The URL stays/);
    await refused([{ name: 'worker', port: 8080 }], /both use port 8080/);
    await refused([{ name: 'web', remove: true }], /cannot be removed/);
    await refused([{ name: 'worker', user: 'root' }], /cannot run as root/);
    await refused([{ name: 'db', command: 'sh' }], /Orbit sets up db/);
    await refused([{ name: 'worker', dependsOn: ['web'] }, { name: 'web', dependsOn: ['worker'] }], /wait for one another/);
    await assert.rejects(w.lifecycle().deploy(caller, app.id, { from: { image: 'app:2' } }), /several components \(web, db, worker\)/);
    assert.equal((await read(app.id)).state, 'RUNNING');

    await deploy([{ name: 'worker', remove: true }]);
    assert.deepEqual(sent(app.id).components.map(({ name }) => name), ['web', 'db']);
    await w.lifecycle().rollback(caller, app.id);
    await settled(app.id);
    assert.deepEqual(sent(app.id).components.map(({ name }) => name), ['web', 'db', 'worker'], 'and comes back with the version that had it');
    await deploy([{ name: 'db', remove: true }]);
    assert.equal(sent(app.id).of('web').secrets.DATABASE_URL, undefined);
    assert.deepEqual((await view(app.id)).folders.map(({ name, mounted }) => [name, mounted]), [['uploads', true], ['db-data', false]]);
    await refused([{ name: 'web', from: { image: 'app:2' }, folders: [{ name: 'uploads', path: '/app/uploads' }, { name: 'db-data', path: '/loot' }] }], /db-data belongs to db/);
    await deploy([DB]);
    assert.equal(sent(app.id).of('db').secrets.POSTGRES_PASSWORD, grown.of('db').secrets.POSTGRES_PASSWORD, 'the data that stayed still opens');
    await w.drop(app.id);
  });

  await t.test('variables change at the next start, return with their version, and never share a name with a secret', async () => {
    const app = await deployedApp('Variables', [WEB, DB]);
    const first = (await read(app.id)).podUid;
    const setWeb = (environment: Record<string, string>) => control().setEnvironment(owner, app.id, 'web', { environment });
    let seen = await setWeb({ LOG_LEVEL: 'debug', NEW: '1' });
    assert.deepEqual(seen.components[0].environment, { LOG_LEVEL: 'debug', NEW: '1' });
    assert.deepEqual(seen.pendingChanges, [{ component: 'web', kind: 'environment', name: 'LOG_LEVEL' }, { component: 'web', kind: 'environment', name: 'NEW' }]);
    await webSecret(app.id);
    await w.pass(app.id);
    seen = await view(app.id);
    assert.deepEqual(seen.pendingChanges.at(-1), { component: 'web', kind: 'secret', name: 'API_KEY' });
    assert.equal((await read(app.id)).podUid, first, 'nothing is restarted by a change');
    assert.deepEqual((await setWeb({ LOG_LEVEL: 'info' })).pendingChanges, [{ component: 'web', kind: 'secret', name: 'API_KEY' }], 'one put back is no change');
    await setWeb({ LOG_LEVEL: 'debug' });
    await w.lifecycle().restart(caller, app.id);
    await settled(app.id);
    assert.deepEqual((await view(app.id)).pendingChanges, []);
    assert.deepEqual([sent(app.id).of('web').environment, sent(app.id).of('web').secrets.API_KEY], [{ LOG_LEVEL: 'debug' }, SECRET]);
    await control().deleteSecret(owner, app.id, 'web', 'API_KEY');
    assert.deepEqual((await view(app.id)).pendingChanges, [{ component: 'web', kind: 'secret', name: 'API_KEY' }]);

    await assert.rejects(setWeb({ DATABASE_URL: 'mine' }), /Orbit sets DATABASE_URL for web/);
    await assert.rejects(webSecret(app.id, 'DATABASE_URL'), /Orbit sets DATABASE_URL for web/);
    await assert.rejects(setWeb({ ORBIT_TOKEN: 'x' }), /keeps for itself/);
    await assert.rejects(webSecret(app.id, 'LOG_LEVEL'), /both an environment variable and a secret of web/);
    await webSecret(app.id);
    await assert.rejects(setWeb({ API_KEY: 'x' }), /both an environment variable and a secret of web/);
    await assert.rejects(w.lifecycle().deploy(caller, app.id, { components: [{ name: 'web', environment: { API_KEY: 'x' } }] }), /both an environment variable/);
    await assert.rejects(webSecret(app.id, 'X', SECRET, 'db'), /Orbit sets the variables and secrets of db itself/);
    await assert.rejects(control().setEnvironment(owner, app.id, 'db', { environment: {} }), /Orbit sets the variables and secrets of db itself/);
    await assert.rejects(w.lifecycle().deploy(caller, app.id, { components: [{ name: 'web', requiredSecrets: ['OTHER_KEY'] }] }), /OTHER_KEY, which is not set/);

    // The version that is left keeps its variables, and a return brings them back. The secret has no versions.
    await w.lifecycle().deploy(caller, app.id, { components: [{ name: 'web', from: { image: 'app:2' }, environment: { LOG_LEVEL: 'warn', ONLY_IN_TWO: '1' } }] });
    await settled(app.id);
    await webSecret(app.id, 'API_KEY', 'a newer value than the version');
    await w.lifecycle().rollback(caller, app.id);
    await settled(app.id);
    assert.deepEqual(sent(app.id).of('web').environment, { LOG_LEVEL: 'debug' });
    assert.equal(sent(app.id).of('web').secrets.API_KEY, 'a newer value than the version');
    // A name that has become a secret since cannot come back as a variable.
    await webSecret(app.id, 'ONLY_IN_TWO');
    await assert.rejects(w.lifecycle().rollback(caller, app.id), /ONLY_IN_TWO as an environment variable of web, and it is a secret now/);
    await w.drop(app.id);
  });

  await t.test('a service from before components keeps its secrets and folders as the one component web', async () => {
    const app = await deployedApp('Carried', [{ ...WEB, environment: undefined, requiredSecrets: ['API_KEY'] }], true);
    await webSecret(app.id);
    await settled(app.id);
    await write(app.id, '/app/uploads/photo', 'a photo');
    // As the server before migration 2457 left it: no list of components, a folder of nobody in particular.
    await w.db.$executeRaw`UPDATE managed_service_release SET components = NULL, folders = '[{"name":"uploads","path":"/app/uploads"}]' WHERE service_id = ${app.id}::uuid`;
    await w.db.$executeRaw`UPDATE managed_service SET applied_config = NULL, component_health = NULL, folders = '[{"name":"uploads","path":"/app/uploads"}]' WHERE id = ${app.id}::uuid`;
    await w.db.$executeRaw`UPDATE managed_service_secret SET updated_at = (SELECT run_started_at FROM managed_service WHERE id = ${app.id}::uuid) WHERE service_id = ${app.id}::uuid`;
    const volume = JSON.stringify(w.volumeOf(app.pvcName));
    const running = (await read(app.id)).podUid;
    await w.pass(app.id);
    const seen = await view(app.id);
    assert.equal((await read(app.id)).podUid, running, 'it goes on running');
    assert.deepEqual(seen.components.map(({ name, hasUrl, user, folders, secrets, environment }) => ({ name, hasUrl, user, folders, secrets, environment })), [
      { name: 'web', hasUrl: true, user: 'root', folders: ['uploads'], secrets: [{ name: 'API_KEY', required: true, set: true }], environment: {} },
    ]);
    assert.deepEqual(seen.pendingChanges, []);
    await control().logs(owner, app.id, {});
    assert.equal(w.logCommands.at(-1)!.includes('--component'), false, 'its supervisor may be from before components');

    await w.lifecycle().restart(caller, app.id);
    await settled(app.id);
    assert.equal(JSON.stringify(w.volumeOf(app.pvcName)), volume, 'no data is moved');
    assert.deepEqual(sent(app.id).of('web').secrets, { API_KEY: SECRET });
    assert.deepEqual([sent(app.id).of('web').user, sent(app.id).of('web').env], [undefined, []], 'and runs as it did until it is deployed');
    await w.lifecycle().deploy(caller, app.id, { from: { image: 'app:2' } });
    await settled(app.id);
    assert.equal(sent(app.id).of('web').user, 'node');
    assert.equal((await appFiles(app.id))['/app/uploads/photo'], 'a photo');
    await w.lifecycle().rollback(caller, app.id);
    await settled(app.id);
    assert.equal((await appFiles(app.id))['/app/main'], 'one');
    await w.drop(app.id);
  });

  await t.test('an App without a URL has no route and no way in', async () => {
    const app = await deployedApp('Inside', [{ ...WORKER, url: false }]);
    assert.equal(await w.db.managedSandboxRoute.count({ where: { serviceId: app.id } }), 0);
    assert.equal(await w.cluster.object('networkpolicies', `expose-${app.id}`), undefined);
    assert.equal(sent(app.id).public, '');
    assert.equal((await view(app.id)).url, null);
    await assert.rejects(w.lifecycle().create(caller, { name: 'Public', visibility: 'PUBLIC', components: [{ ...WORKER, url: false }] }), /without a URL cannot be public|Public previews and services are off/);
    await w.drop(app.id);
  });

  await t.test('the files of a sandbox and of an image, one after the other', async () => {
    await w.world.sweepNow();
    const source = await w.world.running(w.owner.id, null);
    w.world.cluster.mutate<Pod>('pods', source.podName!, (pod) => { pod.status = { ...pod.status, phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }; });
    w.world.cluster.onExec = (exec) => { exec.stdout(JSON.stringify({ '/work/main': 'promoted' })); exec.exit(0); };
    images.serve = { files: {} };
    const app = await deployedApp('Mixed', [{ ...WORKER, name: 'web', url: true, port: 8080, from: { sandboxId: source.id }, command: 'serve' }, DB, { ...WORKER, dependsOn: [] }]);
    assert.deepEqual([(await appFiles(app.id))['/work/main'], (await appFiles(app.id, 'worker'))['/w/main']], ['promoted', 'worker']);
    assert.equal(w.cluster.object('pods', serviceCopyPodName(app.id)), undefined);
    assert.equal(sent(app.id).of('worker').secrets.DATABASE_URL, undefined, 'one that does not start after the database does not get its address');
    await w.drop(app.id);
  });

  await t.test('three Apps, however many components each has', async () => {
    for (const name of ['One', 'Two', 'Three']) await w.lifecycle().create(caller, { name, components: [WEB, DB, WORKER], cpuMillis: 500 });
    await assert.rejects(w.lifecycle().create(caller, { name: 'Four', components: [WEB] }), /three hosted services/);
    const rows = await w.db.managedService.findMany({ where: { deletedAt: null } });
    assert.deepEqual(rows.map(({ cpu, memoryMiB, diskGiB }) => [cpu, memoryMiB, diskGiB]), Array(3).fill([500, 2048, 8]), 'the total is the App’s');
  });
});
