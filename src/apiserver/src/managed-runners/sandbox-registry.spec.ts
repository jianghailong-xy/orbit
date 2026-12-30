/**
 * The sandbox image resolver (sandbox-registry.ts; docs/sandbox-design.md §4.5), against a registry played in
 * memory behind its transport: references as `docker pull` reads them, the anonymous token, an index down to its
 * linux/amd64 manifest, the configuration's Env and WorkingDir, the 4 GiB ceiling, every document checked against its
 * digest, a redirect never carrying the token, and the definite refusals apart from the transient answers. The
 * public-address guard is checked without a network: the classifier, the lookup's filter, and the transport refusing
 * before it connects.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import { test } from 'node:test';

import {
  parseImageReference,
  publicHttpsTransport,
  publicIpv4,
  publicLookup,
  RegistryImageResolver,
  RegistryUnavailable,
  SANDBOX_IMAGE_MAX_COMPRESSED_BYTES,
  SandboxImageRefused,
  type RegistryResponse,
  type RegistryTransport,
} from './sandbox-registry';

const digestOf = (body: Buffer | string) => `sha256:${createHash('sha256').update(body).digest('hex')}`;

test('references are read as docker pull reads them', () => {
  const cases: Array<[string, string, string, string]> = [
    ['postgres:17', 'registry-1.docker.io', 'library/postgres', '17'],
    ['ubuntu', 'registry-1.docker.io', 'library/ubuntu', 'latest'],
    ['docker.io/library/alpine:3', 'registry-1.docker.io', 'library/alpine', '3'],
    ['bitnami/redis:7.4', 'registry-1.docker.io', 'bitnami/redis', '7.4'],
    ['ghcr.io/org/img:v1.2', 'ghcr.io', 'org/img', 'v1.2'],
    ['registry.example.com:5000/team/app', 'registry.example.com:5000', 'team/app', 'latest'],
    ['localhost/app:dev', 'localhost', 'app', 'dev'],
    [`postgres:17@sha256:${'a'.repeat(64)}`, 'registry-1.docker.io', 'library/postgres', `sha256:${'a'.repeat(64)}`],
  ];
  for (const [input, registry, repository, reference] of cases) {
    assert.deepEqual(parseImageReference(input), { registry, repository, reference }, input);
  }
  for (const bad of ['', ' postgres', 'Postgres:17', 'a b', 'img@sha256:zz', 'img@md5:00', 'img:bad tag', 'reg.example.com/', 'x//y', `img:${'t'.repeat(129)}`]) {
    assert.throws(() => parseImageReference(bad), (e: unknown) => e instanceof SandboxImageRefused && e.code === 'IMAGE_REFERENCE_INVALID', bad);
  }
});

/** A registry in memory: Docker Hub's shapes, a token service, and a CDN its blobs redirect to. */
function fakeRegistry(over: {
  layers?: number[];
  platforms?: Array<{ os: string; architecture: string }>;
  config?: unknown;
  manifestStatus?: number;
  tokenStatus?: number;
  tamper?: 'manifest' | 'config';
} = {}) {
  const config = Buffer.from(JSON.stringify(over.config ?? { architecture: 'amd64', os: 'linux', config: { Env: ['PATH=/usr/lib/postgresql/17/bin:/usr/bin', 'PGDATA=/var/lib/postgresql/data'], WorkingDir: '/srv' } }));
  const configDigest = digestOf(config);
  const platformManifest = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: configDigest, size: config.length },
    layers: (over.layers ?? [30_000_000, 120_000_000]).map((size, i) => ({ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', digest: `sha256:${String(i).repeat(64)}`, size })),
  }));
  const platformDigest = digestOf(platformManifest);
  const platforms = over.platforms ?? [{ os: 'linux', architecture: 'arm64' }, { os: 'linux', architecture: 'amd64' }];
  const index = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: platforms.map((p) => ({
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: p.architecture === 'amd64' ? platformDigest : `sha256:${'f'.repeat(64)}`,
      size: 1,
      platform: p,
    })),
  }));
  const seen: Array<{ url: string; authorization?: string }> = [];
  const transport: RegistryTransport = async (url, headers) => {
    seen.push({ url: url.toString(), authorization: headers.authorization });
    const answer = (status: number, body: Buffer | string = '', extra: Record<string, string> = {}): RegistryResponse => ({ status, headers: extra, body: Buffer.from(body) });
    if (url.host === 'auth.docker.io') {
      assert.equal(url.searchParams.get('scope'), 'repository:library/postgres:pull');
      return (over.tokenStatus ?? 200) === 200 ? answer(200, JSON.stringify({ token: 'anonymous-token' })) : answer(over.tokenStatus!);
    }
    if (url.host === 'cdn.example.net') return answer(200, over.tamper === 'config' ? Buffer.from('{}') : config);
    assert.equal(url.host, 'registry-1.docker.io');
    if (headers.authorization !== 'Bearer anonymous-token') {
      return answer(401, '', { 'www-authenticate': 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/postgres:pull"' });
    }
    if (url.pathname === '/v2/library/postgres/manifests/17') return over.manifestStatus ? answer(over.manifestStatus) : answer(200, index);
    if (url.pathname === `/v2/library/postgres/manifests/${platformDigest}`) return answer(200, over.tamper === 'manifest' ? Buffer.from('{}') : platformManifest);
    if (url.pathname === `/v2/library/postgres/blobs/${configDigest}`) return answer(307, '', { location: `https://cdn.example.net/blobs/${configDigest}?sig=1` });
    return answer(404);
  };
  return { transport, seen, platformDigest };
}

test('an image is resolved to its linux/amd64 manifest, with its Env, WorkingDir and compressed size', async () => {
  const registry = fakeRegistry();
  const resolved = await new RegistryImageResolver(registry.transport).resolve('postgres:17');
  assert.deepEqual(resolved, {
    digest: registry.platformDigest,
    env: ['PATH=/usr/lib/postgresql/17/bin:/usr/bin', 'PGDATA=/var/lib/postgresql/data'],
    workingDir: '/srv',
    user: null,
    volumes: [],
    sizeBytes: 150_000_000,
  });
  // One token, fetched when the registry asked; never sent to the host a blob is redirected to.
  assert.equal(registry.seen.filter((s) => s.url.startsWith('https://auth.docker.io/')).length, 1);
  const cdn = registry.seen.filter((s) => s.url.startsWith('https://cdn.example.net/'));
  assert.equal(cdn.length, 1);
  assert.equal(cdn[0].authorization, undefined);
});

test('an image with a User reads as it', async () => {
  const registry = fakeRegistry({ config: { architecture: 'amd64', os: 'linux', config: { User: 'node:node' } } });
  assert.equal((await new RegistryImageResolver(registry.transport).resolve('postgres:17')).user, 'node:node');
});

test('the folders an image declares are read with it', async () => {
  const volumes = async (Volumes: unknown) =>
    (await new RegistryImageResolver(fakeRegistry({ config: { architecture: 'amd64', os: 'linux', config: { Volumes } } }).transport).resolve('postgres:17')).volumes;
  assert.deepEqual(await volumes({ '/var/lib/postgresql/data': {}, '/backup': {} }), ['/var/lib/postgresql/data', '/backup']);
  for (const none of [undefined, null, {}, ['/a'], '/a']) assert.deepEqual(await volumes(none), []);
});

test('an image with no WorkingDir and no Env reads as none', async () => {
  const registry = fakeRegistry({ config: { architecture: 'amd64', os: 'linux', config: {} } });
  const resolved = await new RegistryImageResolver(registry.transport).resolve('postgres:17');
  assert.deepEqual([resolved.env, resolved.workingDir], [[], null]);
});

test('the 4 GiB ceiling of compressed layers is read from the manifest, before any pull', async () => {
  const at = fakeRegistry({ layers: [SANDBOX_IMAGE_MAX_COMPRESSED_BYTES - 10, 10] });
  assert.equal((await new RegistryImageResolver(at.transport).resolve('postgres:17')).sizeBytes, SANDBOX_IMAGE_MAX_COMPRESSED_BYTES);
  const over = fakeRegistry({ layers: [SANDBOX_IMAGE_MAX_COMPRESSED_BYTES, 1] });
  await assert.rejects(new RegistryImageResolver(over.transport).resolve('postgres:17'), (e: unknown) => {
    assert.ok(e instanceof SandboxImageRefused && e.code === 'IMAGE_TOO_LARGE', String(e));
    assert.match(e.message, /4\.00 GiB of compressed layers, over the sandbox ceiling of 4 GiB/);
    return true;
  });
  assert.equal(over.seen.some((s) => s.url.includes('/blobs/')), false, 'no configuration was fetched for an image refused by its manifest');
});

test('definite refusals fail the create at once; a busy or broken registry is worth another try', async () => {
  const refusal = async (registry: ReturnType<typeof fakeRegistry>, code: string) =>
    assert.rejects(new RegistryImageResolver(registry.transport).resolve('postgres:17'), (e: unknown) => e instanceof SandboxImageRefused && e.code === code, code);
  await refusal(fakeRegistry({ manifestStatus: 404 }), 'IMAGE_NOT_FOUND');
  await refusal(fakeRegistry({ manifestStatus: 401 }), 'IMAGE_NOT_PUBLIC');
  await refusal(fakeRegistry({ tokenStatus: 403 }), 'IMAGE_NOT_PUBLIC');
  await refusal(fakeRegistry({ platforms: [{ os: 'linux', architecture: 'arm64' }] }), 'IMAGE_PLATFORM_MISSING');
  for (const status of [429, 500, 503]) {
    await assert.rejects(new RegistryImageResolver(fakeRegistry({ manifestStatus: status }).transport).resolve('postgres:17'), RegistryUnavailable, String(status));
  }
  // A document that is not what its digest says is never used.
  await assert.rejects(new RegistryImageResolver(fakeRegistry({ tamper: 'manifest' }).transport).resolve('postgres:17'), /digest is/);
  await assert.rejects(new RegistryImageResolver(fakeRegistry({ tamper: 'config' }).transport).resolve('postgres:17'), /other bytes/);
});

test('only public IPv4 addresses are reachable', async () => {
  for (const address of ['1.1.1.1', '8.8.8.8', '104.16.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1']) assert.equal(publicIpv4(address), true, address);
  for (const address of [
    '10.66.0.2', '10.66.0.1', '192.168.1.12', '172.16.0.1', '172.31.255.255', '127.0.0.1', '0.0.0.0', '169.254.169.254', '100.64.0.1',
    '100.127.0.1', '192.0.2.1', '198.51.100.7', '203.0.113.9', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::1', '2606:4700::1', 'example.com',
  ]) {
    assert.equal(publicIpv4(address), false, address);
  }

  const dns = (answer: string[]) => ((_host: string, _o: unknown, cb: (e: null, a: LookupAddress[]) => void) =>
    cb(null, answer.map((address) => ({ address, family: 4 })))) as unknown as typeof import('node:dns').lookup;
  const ask = (answer: string[], all: boolean) =>
    new Promise<{ error: NodeJS.ErrnoException | null; address: unknown }>((resolve) =>
      publicLookup(dns(answer))('registry.example.com', { all }, ((error: NodeJS.ErrnoException | null, address: unknown) => resolve({ error, address })) as never));
  assert.deepEqual(await ask(['10.0.0.5', '93.184.216.34'], false), { error: null, address: '93.184.216.34' });
  assert.deepEqual(await ask(['10.0.0.5', '93.184.216.34', '93.184.216.35'], true), {
    error: null,
    address: [{ address: '93.184.216.34', family: 4 }, { address: '93.184.216.35', family: 4 }],
  });
  const privateOnly = await ask(['10.66.0.2', '127.0.0.1'], false);
  assert.equal(privateOnly.error?.code, 'ENOTPUBLIC');

  // Refused before any connection: plain HTTP, and an address literal that is not public.
  for (const url of ['http://registry.example.com/v2/', 'https://10.66.0.1:5000/v2/', 'https://127.0.0.1/v2/', 'https://169.254.169.254/v2/']) {
    await assert.rejects(publicHttpsTransport(new URL(url), {}, 1024), (e: unknown) => e instanceof SandboxImageRefused && e.code === 'REGISTRY_NOT_PUBLIC', url);
  }
});
