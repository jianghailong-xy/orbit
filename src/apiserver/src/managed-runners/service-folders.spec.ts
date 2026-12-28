/** The folders an App keeps (docs/cloud-services-design.md §9.7): what may be listed, and what the owner is told. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalServiceCreateTarget, canonicalServiceDeployTarget } from './service-approval';
import { addImageFolders, declaredPaths, keptSentence, parseServiceFolders, refuseRenamedFolder, type ServiceFolder } from './service-folders';

const at = (path: unknown, name: unknown = 'data') => [{ name, path }];

test('a list of folders is kept as given, in order of name', () => {
  assert.deepEqual(parseServiceFolders(undefined), []);
  assert.deepEqual(parseServiceFolders([]), []);
  assert.deepEqual(parseServiceFolders([
    { name: 'uploads', path: '/app/uploads', extra: 1 }, { name: 'data', path: '/data' }, { name: 'pg', path: '/var/lib/postgresql/data' },
    { name: 'certs', path: '/etc/app/certs' }, { name: 'runner', path: '/runner' }, { name: 'dotted', path: '/app/..cache' },
  ]).map(({ name, path }) => `${name}=${path}`), [
    'certs=/etc/app/certs', 'data=/data', 'dotted=/app/..cache', 'pg=/var/lib/postgresql/data', 'runner=/runner', 'uploads=/app/uploads',
  ]);
});

test('each path that would break the app or leave it is refused', () => {
  const refused: [string, unknown, RegExp][] = [
    ['the root', at('/'), /whole app/],
    ...['/proc', '/proc/1', '/sys', '/sys/fs', '/dev', '/dev/shm', '/run', '/run/app', '/.orbit', '/.orbit/vol'].map(
      (path): [string, unknown, RegExp] => [path, at(path), /Orbit provides/]),
    ...['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/hosts', '/etc/resolv.conf', '/etc/hostname'].map(
      (path): [string, unknown, RegExp] => [path, at(path), /belongs to the system/]),
    ...['/app/..', '/../etc', '/app/../../x', '/app/./x', '/app//x', '//proc', '/app/', '/..'].map(
      (path): [string, unknown, RegExp] => [path, at(path), /without "\.\."/]),
    ...['app', '', './app', undefined, 7].map((path): [string, unknown, RegExp] => [String(path), at(path), /absolute path/]),
    ['a control character', at('/app/a\nb'), /control characters/],
    ['a long path', at(`/${'a'.repeat(256)}`), /too long/],
    ...['', 'Data', '../x', '1st', 'a b', 'a=b', 'a'.repeat(32), undefined].map(
      (name): [string, unknown, RegExp] => [`name ${name}`, [{ name, path: '/data' }], /folder name is/]),
    ['one path twice', [{ name: 'a', path: '/data' }, { name: 'b', path: '/data' }], /same path/],
    ['one name twice', [{ name: 'a', path: '/data' }, { name: 'a', path: '/other' }], /used twice/],
    ['one inside another', [{ name: 'a', path: '/app/data/files' }, { name: 'b', path: '/app/data' }], /inside one another/],
    ['too many', Array.from({ length: 17 }, (_, i) => ({ name: `f${i}`, path: `/f${i}` })), /at most 16/],
    ['not a list', { name: 'a', path: '/data' }, /must be a list/],
    ['not a folder', ['/data'], /folder name is/],
  ];
  for (const [label, list, why] of refused) assert.throws(() => parseServiceFolders(list), why, label);
  assert.doesNotThrow(() => parseServiceFolders([{ name: 'a', path: '/app/data' }, { name: 'b', path: '/app/data2' }]));
});

test('a new name over a mounted folder is refused, and a folder may move', () => {
  const mounted = [{ name: 'uploads', path: '/app/uploads', component: 'web' }];
  assert.throws(() => refuseRenamedFolder(mounted, [{ name: 'files', path: '/app/uploads', component: 'web' }]), /Use the name uploads/);
  assert.throws(() => refuseRenamedFolder(mounted, [{ name: 'app', path: '/app', component: 'web' }]), /Use the name uploads/);
  refuseRenamedFolder(mounted, [{ name: 'uploads', path: '/srv/uploads', component: 'web' }, { name: 'app', path: '/data', component: 'web' }]);
  refuseRenamedFolder(mounted, []);
});

test('the owner reads what is kept, and an approval covers the exact list', () => {
  assert.equal(keptSentence([]), 'Nothing is kept after a deploy.');
  assert.equal(keptSentence([{ name: 'uploads', path: '/app/uploads' }]),
    'Kept after a deploy: uploads (/app/uploads). Everything else is replaced.');
  const create = { name: 'App', from: { image: 'x' }, command: 'serve', port: 8080 };
  assert.equal(canonicalServiceCreateTarget(create).components[0].folders, undefined);
  assert.deepEqual(canonicalServiceCreateTarget({ ...create, folders: at('/data') }).components[0].folders, at('/data'));
  assert.throws(() => canonicalServiceCreateTarget({ ...create, folders: at('/proc') }), /Orbit provides/);
  assert.equal(canonicalServiceDeployTarget('id', { from: { image: 'x' } }, [{ name: 'web' }]).components[0].folders, undefined, 'left as it is');
  assert.deepEqual(canonicalServiceDeployTarget('id', { from: { image: 'x' }, folders: [] }, [{ name: 'web' }]).components[0].folders, [], 'none from now on');
});

const web = (name: string, path: string, more: Partial<ServiceFolder> = {}): ServiceFolder => ({ name, path, component: 'web', ...more });
const image = (volumes: string[], listed: ServiceFolder[] = [], mounted: ServiceFolder[] = [], known = mounted) => {
  const { folders, notKept } = addImageFolders('web', declaredPaths(volumes), listed, mounted, known);
  return [folders.map(({ name, path, fromImage }) => `${fromImage ? '*' : ''}${name}=${path}`), notKept.map(({ path, reason }) => `${path}: ${reason}`)];
};

test('what an image declares is kept under a name made from its path', () => {
  assert.deepEqual(image(['/var/lib/mysql/', '/data', '/data', '/Data/X_y']), [['*data=/data', '*data-x-y=/Data/X_y', '*var-lib-mysql=/var/lib/mysql'], []]);
  assert.deepEqual(image(['/data', '/data/inner']), [['*data=/data'], []], 'one folder holds both');
  const [[a, b]] = image(['/srv/one-very-long-path/that-goes-on/a', '/srv/one-very-long-path/that-goes-on/b']) as [string[], string[]];
  for (const made of [a, b]) assert.match(made, /^\*[a-z][a-z0-9-]{0,30}=/);
  assert.notEqual(a.split('=')[0], b.split('=')[0]);
  assert.match((image(['/1'])[0] as string[])[0], /^\*folder-[0-9a-f]{8}=\/1$/);
});

test('a listed folder wins where the two meet, and what cannot be kept is reported', () => {
  assert.deepEqual(image(['/data'], [web('mine', '/data')]), [['mine=/data'], []]);
  assert.deepEqual(image(['/var/lib/app/db'], [web('mine', '/var/lib/app')]), [['mine=/var/lib/app'], []]);
  assert.deepEqual(image(['/var/lib/app'], [web('mine', '/var/lib/app/db')]),
    [['mine=/var/lib/app/db'], ['/var/lib/app: it has the folder mine (/var/lib/app/db) inside it.']]);
  const [kept, why] = image(['/', '/run/app', '/proc', '/etc', '/a/../b', 'relative', '/ok']);
  assert.deepEqual(kept, ['*ok=/ok']);
  assert.deepEqual((why as string[]).map((line) => line.split(':')[0]), ['/', '/a/../b', '/etc', '/proc', '/run/app', 'relative']);
  const many = Array.from({ length: 16 }, (_, i) => web(`f${i}`, `/f${i}`));
  assert.deepEqual(image(['/more'], many)[1], ['/more: an app keeps at most 16 folders.']);
  assert.throws(() => image(['/more'], many, [web('more', '/more')]), /more \(\/more\) has data/);
  // The name another component's folder has is not taken from it.
  assert.match((addImageFolders('web', ['/data'], [{ name: 'data', path: '/data', component: 'db' }], [], []).folders.find(({ fromImage }) => fromImage))!.name, /^data-[0-9a-f]{8}$/);
});

test('a path goes on with the data it had, and data is never hidden by a folder over it', () => {
  assert.deepEqual(image(['/data'], [], [web('uploads', '/data')]), [['*uploads=/data'], []], 'listed until now');
  assert.deepEqual(image(['/data'], [], [], [web('old', '/data'), web('older', '/data')]), [['*old=/data'], []], 'left out of a release since');
  assert.match((image(['/data'], [], [], [web('data', '/elsewhere')])[0] as string[])[0], /^\*data-[0-9a-f]{8}=/, 'another folder’s data stays its own');
  // As postgres:18 moved its VOLUME from /var/lib/postgresql/data to /var/lib/postgresql.
  const before = web('pg', '/var/lib/postgresql/data', { fromImage: true });
  assert.throws(() => image(['/var/lib/postgresql'], [before], [before]), /has data in \/var\/lib\/postgresql\/data, as pg/);
  assert.throws(() => image(['/var/lib/postgresql'], [], [before]), /List the folder pg/);
  assert.deepEqual(image(['/var/lib/postgresql'], [web('pg', '/var/lib/postgresql')], [before]), [['pg=/var/lib/postgresql'], []]);
  assert.throws(() => refuseRenamedFolder([before], [web('mine', '/var/lib/postgresql/data')]), /Use the name pg to go on with its data\.$/);
  assert.equal(keptSentence([before]), 'Kept after a deploy: pg (/var/lib/postgresql/data, declared by the image). Everything else is replaced.');
});
