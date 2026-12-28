import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  APP_SECRETS_MAX_BYTES, type ComponentImage, componentsJson, parseComponentChanges, parseNewComponents, planDeploy, planNewApp, resolveComponents,
  SERVICE_COMPONENTS_MAX,
} from './service-components';

const part = (name: string, more: Record<string, unknown> = {}) => ({ name, from: { image: `${name}:1` }, command: 'serve', port: 8080, ...more });
const app = (...components: Record<string, unknown>[]) => planNewApp(parseNewComponents({ components }));
const refused = (why: RegExp, ...components: Record<string, unknown>[]) => assert.throws(() => app(...components), why);

test('a component is refused for what it alone gets wrong', () => {
  for (const name of ['', 'Web', '-web', '1web', 'we b', 'web.local', 'localhost', 'w'.repeat(32)]) refused(/A component name is/, part(name));
  for (const port of [80, 1023, 65536, 7421, 'x']) refused(/service port/, part('web', { port }));
  for (const user of ['$(id)', 'a b', '-x', 'a:b:c']) refused(/user is a name or a number/, part('web', { user }));
  refused(/stopSignal is one of/, part('web', { stopSignal: 'SIGKILL' }));
  refused(/health path/, part('web', { healthPath: 'health' }));
  refused(/exactly one of/, part('web', { from: {} }));
  refused(/command is required/, part('web', { command: ' ' }));
  for (const name of ['1A', 'A-B', 'A=B', 'É', '']) refused(/is not a variable name/, part('web', { environment: { [name]: '1' } }));
  for (const value of ['a\0b', null, {}, []]) refused(/must be text/, part('web', { environment: { A: value } }));
  for (const name of ['ORBIT_TOKEN', 'orbit_token']) refused(/keeps for itself/, part('web', { environment: { [name]: '1' } }));
  refused(/keeps for itself/, part('web', { requiredSecrets: ['ORBIT_TOKEN'] }));
  refused(/both an environment variable and a secret of web/, part('web', { environment: { KEY: '1' }, requiredSecrets: ['KEY'] }));
  assert.deepEqual(app(part('web', { environment: { B: 2, A: true, EMPTY: '' } })).components[0].environment, { A: 'true', B: '2', EMPTY: '' });
});

test('a preset is a name, and nothing else is anyone’s to choose', () => {
  const db = { name: 'db', preset: 'postgres' };
  for (const [key, value] of Object.entries({
    from: { image: 'postgres:18' }, command: 'sh', user: 'root', port: 5433, healthPath: '/', stopSignal: 'SIGTERM',
    environment: { A: '1' }, requiredSecrets: ['A'], folders: [{ name: 'a', path: '/a' }], dependsOn: ['web'],
  })) refused(new RegExp(`Orbit sets ${key}`), { ...db, [key]: value }, part('web'));
  refused(/cannot have the URL/, { ...db, url: true });
  refused(/only preset/, { name: 'db', preset: 'mysql' });
  refused(/at most one postgres/, db, { ...db, name: 'other' }, part('web'));
  refused(/Orbit sets DATABASE_URL for web/, db, part('web', { environment: { DATABASE_URL: 'x' } }));
  refused(/Orbit sets DATABASE_URL for web/, db, part('web', { requiredSecrets: ['DATABASE_URL'] }));
  app(db, part('web', { environment: { DATABASE_URL: 'its own' }, dependsOn: [] }));
});

test('at most one component has the URL, and it is never a guess', () => {
  const urls = (...components: Record<string, unknown>[]) => app(...components).components.map(({ url }) => url);
  assert.deepEqual(urls(part('web')), [true]);
  assert.deepEqual(urls({ name: 'db', preset: 'postgres' }, part('web')), [false, true]);
  assert.deepEqual(urls(part('web', { url: false })), [false]);
  assert.deepEqual(urls(part('web', { url: true }), part('api', { port: 8081 })), [true, false]);
  refused(/Say which component has the URL/, part('web'), part('api', { port: 8081 }));
  refused(/At most one component can have the URL/, part('web', { url: true }), part('api', { port: 8081, url: true }));
});

test('what components cannot have in common, and in what order they can start', () => {
  const two = (web: Record<string, unknown>, api: Record<string, unknown>) => [part('web', { url: true, ...web }), part('api', { port: 8081, ...api })];
  refused(/used twice/, part('web', { url: true }), part('web', { port: 8081 }));
  refused(/both use port/, ...two({}, { port: 8080 }));
  for (const user of ['root', '0', '0:0', 'root:node', '00']) refused(/cannot run as root/, ...two({ user }, {}));
  refused(/both run as node/, ...two({ user: 'node' }, { user: 'node' }));
  const data = { folders: [{ name: 'data', path: '/data' }] };
  refused(/data belongs to web/, ...two(data, data));
  refused(/wait for one another: web, api/, ...two({ dependsOn: ['api'] }, { dependsOn: ['web'] }));
  refused(/wait for one another: web/, part('web', { dependsOn: ['web'] }));
  refused(/depends on cache, which is not/, part('web', { dependsOn: ['cache'] }));
  assert.throws(() => parseNewComponents({ port: 1, components: [part('web')] }), /Give port in the component/);
});

test('an app has a limit on each thing, and all of them together fit the start configuration', async () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => part(`c${i}`, { port: 8100 + i, url: false }));
  app(...many(SERVICE_COMPONENTS_MAX));
  refused(/at most 8 components/, ...many(SERVICE_COMPONENTS_MAX + 1));
  const variables = (count: number, value = '1') => Object.fromEntries(Array.from({ length: count }, (_, i) => [`V${i}`, value]));
  app(part('web', { environment: variables(100) }));
  refused(/at most 100 environment variables/, part('web', { environment: variables(101) }));
  app(part('web', { environment: { A: 'x'.repeat(16 * 1024) } }));
  refused(/longer than 16 KiB/, part('web', { environment: { A: 'é'.repeat(8 * 1024) + 'x' } }));
  refused(/at most 192 KiB together/, part('web', { environment: variables(12, 'x'.repeat(16 * 1024)) }));

  // The largest of everything, with values that grow most when written as JSON.
  const image: ComponentImage = { env: [`A=${'x'.repeat(24 * 1024 - 20)}`], user: null, workingDir: `/${'w'.repeat(4095)}` };
  const full = app(...many(SERVICE_COMPONENTS_MAX).map((component, i) => ({ ...component, command: '\n'.padEnd(4096, '\n').replace(/^./s, 'x'), environment: i ? {} : variables(5, '\n'.repeat(16 * 1024)) })));
  const components = await resolveComponents(full.components, async () => ({ digest: null, image }));
  // A secret's value is JSON too: six bytes for each of its bytes at the very most, and its limit is on the JSON.
  assert.ok(Buffer.byteLength(JSON.stringify(componentsJson(components))) + APP_SECRETS_MAX_BYTES < 1024 * 1024);
  await assert.rejects(resolveComponents(full.components, async () => ({ digest: null, image: { ...image, env: ['A='.padEnd(25 * 1024, 'x')] } })), /The image of c0 sets more than 24 KiB/);
});

test('beside others no component is root or shares a user, and each keeps the user it was given', async () => {
  const users: Record<string, string | null> = { web: 'node', api: 'node', worker: null, mail: '0:0', own: 'node' };
  const plan = app(...Object.keys(users).map((name, i) => part(name, { port: 8100 + i, url: false, ...(name === 'own' ? { user: 'app' } : {}) })));
  const source = async ({ name }: { name: string }) => ({ digest: null, image: { env: [], user: users[name], workingDir: null } });
  const ran = async (components: typeof plan.components) => (await resolveComponents(components, source)).map(({ name, runUser }) => [name, runUser]);
  const first = await resolveComponents(plan.components, source);
  assert.deepEqual(first.map(({ name, runUser }) => [name, runUser]),
    [['web', '20001:20001'], ['api', '20002:20002'], ['worker', '20003:20003'], ['mail', '20004:20004'], ['own', 'app']]);
  const next = planDeploy({ components: first, folders: [] }, parseComponentChanges({ components: [{ name: 'web', remove: true }, { name: 'worker', from: { image: 'worker:2' } }] }, first), new Map(), true);
  const kept = await ran(next.components);
  assert.deepEqual(kept.filter(([name]) => name !== 'worker'), [['api', kept[0][1]], ['mail', '20004:20004'], ['own', 'app']]);
  assert.equal(new Set(kept.map(([, user]) => user)).size, 4);
  assert.deepEqual((await resolveComponents(app(part('web')).components, async () => ({ digest: null, image: { env: [], user: null, workingDir: null } }))).map(({ runUser }) => runUser), [null], 'one alone runs as its image says');
});
