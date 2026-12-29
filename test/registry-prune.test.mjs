// What the registry's hourly prune (deploy/registry/prune.yaml, prune.sh) deletes, against a real registry: the image and
// the configuration deploy/registry/registry.yaml runs, with releases pushed by buildx as it pushes them, an index over one
// manifest per platform and one attestation manifest per platform. The script deletes manifests on the path every deploy and
// rollback pulls from, so this runs on every push (.github/workflows/ci.yml) and fails, rather than skips, without Docker.
//
//   npm run test:registry-prune
//
// kubectl reaches the registry's container instead of the cluster, and lists the Pods a test names (PODS). ssh stands in
// for the live profile's pin reader.
//
// A pruned tag goes whole: its index, its platform manifests and its attestation manifests, and after the collection its
// layers. What a kept tag lists stays, whichever tag is pruned over it: a platform manifest two releases share. A tag stays
// whole when production pulled it, or pulled one platform's manifest of it by digest. Every kept tag still resolves down to
// its last layer. A dry run lists the same manifests and deletes none. A Docker manifest list goes whole as well: asked
// without its media type the registry answers for its linux/amd64 manifest, and deleting that one left the tag naming a list
// with a hole in it.
//
// A sweep (SWEEP=1) deletes what no tag ever reaches again: an index pushed over, and the manifests under an index an older
// prune deleted alone. It passes over a manifest younger than an hour, which may be a push in flight, over one production
// pulled by digest in the last 7 days, and does nothing while an upload is in flight. In orbit-apiserver and orbit-web, which
// production names by tag alone, the pull record keeps an index it holds and no manifest left on its own.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(repo, file), 'utf8');

// A `key: |` block of a ConfigMap, as the file it becomes in the Pod.
const block = (file, key) => {
  const lines = read(file).split('\n');
  const start = lines.indexOf(`  ${key}: |`);
  assert.notEqual(start, -1, `${file} has a ${key} block`);
  return `${lines.slice(start + 1, lines.indexOf('---', start)).map((line) => line.slice(4)).join('\n')}\n`;
};

const INDEX = 'application/vnd.oci.image.index.v1+json';
const LIST = 'application/vnd.docker.distribution.manifest.list.v2+json';
const ACCEPT = `${INDEX}, ${LIST}, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json`;

const name = `orbit-registry-prune-test-${process.pid}`;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let root;
let data;
let url;
let host;

before(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'orbit-registry-prune-'));
  data = path.join(root, 'data');
  mkdirSync(data);
  writeFileSync(path.join(root, 'config.yml'), block('deploy/registry/registry.yaml', 'config.yml'));
  writeFileSync(path.join(root, 'prune.sh'), block('deploy/registry/prune.yaml', 'prune.sh'));
  mkdirSync(path.join(root, 'bin'));
  writeFileSync(path.join(root, 'bin/kubectl'), `#!/bin/bash
# kubectl -n orbit-registry <what prune.sh asks of the cluster>, answered by the registry's container; and the cluster's
# Pods, from PODS, which fails empty.
if [ "$*" = "get pods -A -o json" ]; then [ -n "$PODS" ] || exit 1; printf "%s\\n" "$PODS"; exit 0; fi
shift 2
case "$1 $2" in
  "logs deploy/registry") echo "$3" >> "${root}/since"; docker logs ${name} 2>&1; cat "${root}/late" 2>/dev/null || true ;;
  "exec deploy/registry")
    [ -z "$PUSH_DURING_GC" ] || curl -s -o /dev/null -w '%{http_code}' -X POST "$REGISTRY_URL/v2/late/blobs/uploads/" > "${root}/refused"
    [ -z "$SLOW_GC" ] || { touch "${root}/collecting"; sleep "$SLOW_GC"; }
    shift 3; docker exec ${name} "$@" || exit 1; [ -z "$LATE" ] || printf '%s\\n' "$LATE" > "${root}/late" ;;
  "set env")
    was=$(cat "${root}/env" 2>/dev/null)
    case "$4" in
      --list) echo "$was"; exit 0 ;;
      *-) now= ;;
      *) now=$4 ;;
    esac
    [ "$now" != "$was" ] || exit 0
    echo "$now" > "${root}/env"; docker rm -f ${name} >/dev/null; "${root}/bin/run-registry" "$now" >/dev/null ;;
  "rollout status") for _ in $(seq 100); do curl -sf "$REGISTRY_URL/v2/" >/dev/null && exit 0; sleep 0.2; done; exit 1 ;;
  *) echo "kubectl stand-in: unexpected $*" >&2; exit 1 ;;
esac
`);
  chmodSync(path.join(root, 'bin/kubectl'), 0o755);
  writeFileSync(path.join(root, 'bin/ssh'), '#!/bin/bash\n[ -n "${RUNNER_PINS:-}" ] || exit 1\nprintf "%s\\n" "$RUNNER_PINS"\n', { mode: 0o755 });

  // curl, but for the first upload a case leaves unanswered (the file `unreachable`), as just after a restart.
  writeFileSync(path.join(root, 'bin/curl'), `#!/bin/bash
case " $* " in *" -X POST "*) if [ -e "${root}/unreachable" ]; then rm "${root}/unreachable"; printf 000; exit 28; fi ;; esac
exec ${execFileSync('which', ['curl'], { encoding: 'utf8' }).trim()} "$@"
`, { mode: 0o755 });
  const image = read('deploy/registry/registry.yaml').match(/image: (docker\.io\/library\/registry@sha256:[0-9a-f]{64})/)[1];
  const { uid, gid } = userInfo();
  // One port for the registry's whole life: a port Docker picks is picked again at the restart after a collection.
  const port = await new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = server.address();
      server.close(() => resolve(free));
    });
  });
  host = `127.0.0.1:${port}`;
  url = `http://${host}`;
  // The registry's container, with the one environment variable the prune gives it and takes away.
  writeFileSync(path.join(root, 'bin/run-registry'), `#!/bin/bash
docker run -d --name ${name} --user ${uid}:${gid} -p ${host}:5000 -v "${data}:/var/lib/registry" \\
  -v "${path.join(root, 'config.yml')}:/etc/docker/registry/config.yml:ro" \${1:+-e "$1"} ${image}
`, { mode: 0o755 });
  execFileSync(path.join(root, 'bin/run-registry'), { stdio: 'ignore' });
  for (let i = 0; ; i += 1) {
    if (await fetch(`${url}/v2/`).then((res) => res.ok, () => false)) break;
    assert.ok(i < 100, 'the registry answers');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // The default builder cannot push more than one platform; this one reaches the registry on the host's loopback.
  docker('buildx', 'create', '--name', name, '--driver', 'docker-container', '--driver-opt', 'network=host');
});

after(() => {
  spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  spawnSync('docker', ['buildx', 'rm', '-f', name], { stdio: 'ignore' });
  if (root) rmSync(root, { recursive: true, force: true });
});

// A release as buildx pushes one: two platforms, each with its attestation. No RUN, so neither platform needs emulation.
const push = (image, tag, { payload = `${image}:${tag}`, legacy = false } = {}) => {
  const context = mkdtempSync(path.join(root, 'context-'));
  writeFileSync(path.join(context, 'payload'), `${payload}\n`);
  writeFileSync(path.join(context, 'Dockerfile'), 'FROM scratch\nCOPY payload /payload\n');
  docker('buildx', 'build', '--builder', name, '--platform', 'linux/amd64,linux/arm64',
    `--provenance=${legacy ? 'false' : 'mode=min'}`,
    '--output', `type=registry,name=${host}/${image}:${tag},registry.insecure=true,oci-mediatypes=${legacy ? 'false' : 'true'}`,
    context);
};

// A request of the registry. The restart after a collection closes the connections kept open to it, and the first request
// on one of those fails before it is sent.
const ask = (route, options) => fetch(`${url}/v2/${route}`, options).catch(() => fetch(`${url}/v2/${route}`, options));

const manifest = async (image, ref) => {
  const res = await ask(`${image}/manifests/${ref}`, { headers: { Accept: ACCEPT } });
  if (res.status === 404) return null;
  assert.equal(res.status, 200, `${image}@${ref}`);
  return { digest: res.headers.get('docker-content-digest'), type: res.headers.get('content-type'), body: await res.json() };
};

// A tag down to its last blob: the digest of every manifest under it, each one's config and layers answered for.
const resolved = async (image, ref) => {
  const top = await manifest(image, ref);
  assert.ok(top, `${image}:${ref} resolves`);
  const digests = [top.digest];
  for (const child of top.body.manifests ?? []) digests.push(...await resolved(image, child.digest));
  for (const blob of top.body.manifests ? [] : [top.body.config, ...top.body.layers]) {
    const res = await ask(`${image}/blobs/${blob.digest}`, { method: 'HEAD' });
    assert.equal(res.status, 200, `${image}@${top.digest} has its blob ${blob.digest}`);
  }
  return digests;
};

const tagsDir = (image) => path.join(data, 'docker/registry/v2/repositories', image, '_manifests/tags');
const revisionsDir = (image) => path.join(data, 'docker/registry/v2/repositories', image, '_manifests/revisions/sha256');
// The manifests the repository links, which is what garbage collection keeps the layers of.
const revisions = (image) => readdirSync(revisionsDir(image)).filter((hex) => existsSync(path.join(revisionsDir(image), hex, 'link'))).map((hex) => `sha256:${hex}`).sort();
// Push times, oldest first, a minute apart and all of them over an hour ago.
const pushedInOrder = (image, tags) => tags.forEach((tag, i) => {
  const at = Date.now() / 1000 - 7200 - (tags.length - i) * 60;
  utimesSync(path.join(tagsDir(image), tag), at, at);
});
const aged = (image) => readdirSync(revisionsDir(image)).forEach((hex) => {
  const link = path.join(revisionsDir(image), hex, 'link');
  if (existsSync(link)) utimesSync(link, Date.now() / 1000 - 7200, Date.now() / 1000 - 7200);
});

// The cluster's Pods as kubectl lists them, one per image.
const podList = (...images) => JSON.stringify({ items: images.map((image) => ({ spec: { containers: [{ image }] }, status: {} })) });

const pruneEnv = (env = {}) => ({ ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, REGISTRY_URL: url, REGISTRY_DATA: data, PODS: podList('docker.io/library/registry:3'), ...env });
const prune = (env = {}) => {
  const run = spawnSync('bash', [path.join(root, 'prune.sh')], {
    encoding: 'utf8',
    env: pruneEnv(env),
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return run.stdout;
};
// What a run said it deleted, or would: "<repository>@<digest> (<what it was>)".
const named = (log, verb) => [...log.matchAll(new RegExp(`${verb} (\\S+@sha256:[0-9a-f]{64}) \\(([^)]*)\\)`, 'g'))].map((m) => `${m[1]} (${m[2]})`).sort();

test('a pruned release goes whole, and what a kept one or production\'s pulls reference stays', { timeout: 600_000 }, async () => {
  for (const tag of ['r0', 'r1', 'r2', 'r3', 'r4', 'r6']) push('app', tag);
  const under = async (tag) => (await manifest('app', tag)).body.manifests;
  for (const tag of ['r0', 'r1', 'r2', 'r3', 'r4', 'r6']) {
    const children = await under(tag);
    assert.equal(children.length, 4, `${tag}: two platforms, each with its attestation`);
    assert.equal(children.filter((child) => child.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest').length, 2);
  }
  // r5 is another index over r2's linux/amd64 manifest: two releases built from one cache share a platform manifest.
  const [shared] = await under('r2');
  const put = await ask('app/manifests/r5', {
    method: 'PUT',
    headers: { 'Content-Type': INDEX },
    body: JSON.stringify({ schemaVersion: 2, mediaType: INDEX, manifests: [shared] }),
  });
  assert.equal(put.status, 201);
  pushedInOrder('app', ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  // Production pulled r0 by its tag, and r3's linux/arm64 manifest by digest.
  const pulled = (await under('r3'))[1].digest;
  mkdirSync(path.join(data, 'orbit-prune'));
  writeFileSync(path.join(data, 'orbit-prune/prod-pulls'), `${Math.floor(Date.now() / 1000)} app r0\n${Math.floor(Date.now() / 1000)} app ${pulled}\n`);

  // What goes: the two tags neither rule keeps, with everything under them that no kept tag lists. r3 is not among the
  // three newest and production never asked for it by name: the platform manifest it pulled keeps the whole tag.
  const digestOf = async (tag) => (await manifest('app', tag)).digest;
  const expected = [];
  for (const tag of ['r1', 'r2']) {
    expected.push(`app@${await digestOf(tag)} (${tag})`);
    for (const child of await under(tag)) {
      if (child.digest !== shared.digest) expected.push(`app@${child.digest} (under ${tag})`);
    }
  }
  expected.sort();
  assert.equal(expected.length, 5 + 4);
  const kept = [...new Set((await Promise.all(['r0', 'r3', 'r4', 'r5', 'r6'].map((tag) => resolved('app', tag)))).flat())].sort();
  const before = revisions('app');
  assert.equal(before.length, kept.length + expected.length, 'every manifest is either kept or due');
  const goingLayer = (await manifest('app', (await under('r1'))[0].digest)).body.layers[0].digest;

  // A dry run names them and deletes nothing.
  const dry = prune({ DRY_RUN: '1' });
  assert.deepEqual(named(dry, 'DRY: would delete'), expected);
  assert.match(dry, /DRY run done/);
  assert.deepEqual(revisions('app'), before);
  assert.deepEqual(readdirSync(tagsDir('app')).sort(), ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']);

  // The run deletes exactly those, collects and restarts.
  const log = prune();
  assert.deepEqual(named(log, 'deleted'), expected);
  assert.match(log, /GC start \(deleted 9 manifests\), uploads refused/);
  assert.match(log, /GC done, uploads accepted again/);
  assert.deepEqual(revisions('app'), kept, 'the repository links what is kept and nothing else');
  for (const tag of ['r1', 'r2']) assert.equal(await manifest('app', tag), null, `${tag} is gone`);
  // Every kept tag still resolves, each platform's config and layers with it.
  for (const tag of ['r0', 'r3', 'r4', 'r5', 'r6']) await resolved('app', tag);
  // The collection freed a pruned release's layer.
  assert.equal((await ask(`app/blobs/${goingLayer}`, { method: 'HEAD' })).status, 404);

  // The next run finds nothing to do, and neither collects nor restarts.
  const again = prune();
  assert.deepEqual(named(again, 'deleted'), []);
  assert.match(again, /no deletions this round/);
});

// The registry started again, its in-memory cache of what it holds gone with it.
const restarted = async () => {
  docker('restart', name);
  while (!await fetch(`${url}/v2/`).then((res) => res.ok, () => false)) await new Promise((resolve) => setTimeout(resolve, 100));
};

test('a tag whose manifest is gone does not keep its repository from being pruned, and one that cannot be read does', { timeout: 600_000 }, async () => {
  const tags = ['b0', 'b1', 'b2', 'b3', 'b4'];
  for (const tag of tags) push('broken', tag);
  pushedInOrder('broken', tags);
  const old = await manifest('broken', 'b0');
  const expected = [`broken@${old.digest} (b0)`, ...old.body.manifests.map((child) => `broken@${child.digest} (under b0)`)].sort();
  // What a push during a collection leaves: the tag and the revision linked, the manifest's own blob collected.
  const hex = (await manifest('broken', 'b1')).digest.slice('sha256:'.length);
  const blob = path.join(data, 'docker/registry/v2/blobs/sha256', hex.slice(0, 2), hex, 'data');
  // Unreadable is not gone: the registry fails on a link to itself in the blob's place, and the repository is left alone.
  rmSync(blob);
  symlinkSync('data', blob);
  await restarted();
  const unread = prune();
  assert.match(unread, /could not read b1 of broken; skip it/);
  assert.deepEqual(named(unread, 'deleted').filter((line) => line.startsWith('broken@')), []);

  rmSync(path.dirname(blob), { recursive: true });
  await restarted();
  assert.equal(await manifest('broken', 'b1'), null);
  const log = prune();
  assert.match(log, /broken:b1 names a manifest the registry no longer has; passed over/);
  assert.deepEqual(named(log, 'deleted').filter((line) => line.startsWith('broken@')), expected);
  for (const tag of ['b2', 'b3', 'b4']) await resolved('broken', tag);
});

test('the pull record misses neither a pull during a collection nor the hours no run read', { timeout: 600_000 }, async () => {
  const tags = ['l0', 'l1', 'l2', 'l3'];
  for (const tag of tags) push('late', tag);
  pushedInOrder('late', tags);
  // The last run was 5 hours ago: this one reads 6 hours of log.
  const record = path.join(data, 'orbit-prune/prod-pulls');
  mkdirSync(path.dirname(record), { recursive: true });
  writeFileSync(record, '');
  utimesSync(record, Date.now() / 1000 - 5 * 3600, Date.now() / 1000 - 5 * 3600);
  rmSync(path.join(root, 'since'), { force: true });
  // Production pulls l1 while the run that deletes l0 collects.
  const log = prune({ LATE: '10.66.0.4 - - [29/Dec/2026:02:10:41 +0000] "GET /v2/late/manifests/l1 HTTP/1.1" 200 1609 "" "docker"' });
  assert.match(log, /deleted late@\S+ \(l0\)/);
  rmSync(path.join(root, 'late'));
  const [since] = readFileSync(path.join(root, 'since'), 'utf8').match(/\d+/);
  assert.ok(since >= 6 * 3600 && since < 6 * 3600 + 120, `read ${since} s of log`);
  // Pushed out of the three newest, l1 stays by that pull.
  push('late', 'l4');
  push('late', 'l5');
  pushedInOrder('late', ['l1', 'l2', 'l3', 'l4', 'l5']);
  assert.deepEqual(named(prune(), 'deleted').filter((line) => line.startsWith('late@') && !line.includes('(under ')).map((line) => line.split(' ')[1]), ['(l2)']);
  await resolved('late', 'l1');
});

test('the registry refuses uploads while a collection runs, and takes them again after it, or after a killed run', { timeout: 600_000 }, async () => {
  const uploads = async () => (await ask('gc/blobs/uploads/', { method: 'POST' })).status;
  const tags = ['g0', 'g1', 'g2', 'g3', 'g4', 'g5'];
  for (const tag of tags.slice(0, 4)) push('gc', tag);
  pushedInOrder('gc', tags.slice(0, 4));
  writeFileSync(path.join(root, 'unreachable'), '');
  const log = prune({ PUSH_DURING_GC: '1' });
  assert.ok(!existsSync(path.join(root, 'unreachable')), 'the first question got no answer');
  assert.match(log, /GC start \(deleted \d+ manifests\), uploads refused/);
  assert.equal(readFileSync(path.join(root, 'refused'), 'utf8'), '405');
  // The push that was refused goes through now, whole.
  push('gc', 'g4');
  await resolved('gc', 'g4');

  // Stopped at its deadline while it collects, a run puts the registry back on its way out.
  pushedInOrder('gc', tags.slice(1, 5));
  const run = spawn('bash', [path.join(root, 'prune.sh')], { stdio: 'ignore', env: pruneEnv({ SLOW_GC: '20' }) });
  const ended = new Promise((resolve) => run.on('exit', (code) => resolve(code)));
  while (!existsSync(path.join(root, 'collecting'))) await new Promise((resolve) => setTimeout(resolve, 100));
  const stopped = Date.now();
  run.kill('SIGTERM');
  assert.equal(await ended, 1);
  assert.ok(Date.now() - stopped < 15_000, 'without waiting for the collection');
  push('gc', 'g5');

  // Killed outright, it cannot: the next run does. A dry run changes nothing.
  execFileSync(path.join(root, 'bin/kubectl'), ['-n', 'orbit-registry', 'set', 'env', 'deploy/registry', 'REGISTRY_STORAGE_MAINTENANCE_READONLY={"enabled":true}'], { env: pruneEnv() });
  await restarted();
  assert.equal(await uploads(), 405);
  prune({ DRY_RUN: '1' });
  assert.equal(await uploads(), 405);
  assert.match(prune(), /left read-only by an earlier run; accepting uploads again/);
  push('gc', 'g6');
  await resolved('gc', 'g6');
});

test('a pruned Docker manifest list goes whole, and the tag with it', { timeout: 600_000 }, async () => {
  for (const tag of ['l1', 'l2', 'l3', 'l4']) push('legacy', tag, { legacy: true });
  pushedInOrder('legacy', ['l1', 'l2', 'l3', 'l4']);
  const first = await manifest('legacy', 'l1');
  assert.equal(first.type, LIST);
  const expected = [`legacy@${first.digest} (l1)`, ...first.body.manifests.map((child) => `legacy@${child.digest} (under l1)`)].sort();
  const kept = (await Promise.all(['l2', 'l3', 'l4'].map((tag) => resolved('legacy', tag)))).flat().sort();

  const log = prune();
  assert.deepEqual(named(log, 'deleted').filter((line) => line.startsWith('legacy@')), expected);
  assert.deepEqual(readdirSync(tagsDir('legacy')).sort(), ['l2', 'l3', 'l4']);
  assert.deepEqual(revisions('legacy'), kept);
  for (const tag of ['l2', 'l3', 'l4']) await resolved('legacy', tag);
});

test('prune keeps the live runner pins and what a Pod runs outside the newest tags, but deletes an unpinned old release', { timeout: 600_000 }, async () => {
  const image = 'orbit-cloud-runner';
  const pinned = ['current', 'previous', 'stable'];
  const running = ['by-digest', 'by-tag'];
  const newest = ['new1', 'new2', 'new3'];
  const tags = ['old', ...pinned, ...running, ...newest];
  for (const tag of tags) push(image, tag);
  pushedInOrder(image, tags);
  const byDigest = async (tag) => `10.66.0.3:30500/${image}@${(await manifest(image, tag)).digest}`;
  // What deploy/registry/profile-pins prints, for a profile that pins no sandbox image.
  const pinResponse = JSON.stringify({ runner: await Promise.all(pinned.map(byDigest)), sandbox: [null, null] });
  const pods = podList(await byDigest('by-digest'), `10.66.0.3:30500/${image}:by-tag`);
  for (const env of [{}, { RUNNER_PINS: '[]' }]) {
    assert.match(prune({ ...env, PODS: pods, SWEEP: '1' }), /could not read the live profile pins; skipping orbit-cloud-runner orbit-sandbox orbit-sandbox-base/);
    assert.deepEqual(readdirSync(tagsDir(image)).sort(), tags.toSorted());
  }
  // Pods it could not list may run anything: nothing is deleted.
  const unlisted = prune({ RUNNER_PINS: pinResponse, PODS: '', SWEEP: '1' });
  assert.match(unlisted, /could not list the cluster's Pods; skip/);
  assert.deepEqual(named(unlisted, 'deleted'), []);
  assert.deepEqual(readdirSync(tagsDir(image)).sort(), tags.toSorted());

  const going = await resolved(image, 'old');
  const log = prune({ RUNNER_PINS: pinResponse, PODS: pods, SWEEP: '1' });
  assert.deepEqual(named(log, 'deleted'), going.map((digest, i) => `${image}@${digest} (${i ? 'under old' : 'old'})`).sort());
  assert.equal(await manifest(image, 'old'), null);
  for (const tag of [...pinned, ...running, ...newest]) await resolved(image, tag);
});

test('a sweep deletes what no kept manifest reaches, once it is old enough and nothing is being pushed', { timeout: 600_000 }, async () => {
  // An index pushed over, and the manifests under an index that was deleted alone, as the prune once deleted them.
  push('swept', 'a', { payload: 'first' });
  const over = await resolved('swept', 'a');
  push('swept', 'a', { payload: 'second' });
  push('swept', 'b');
  const [alone, ...orphans] = await resolved('swept', 'b');
  assert.equal((await ask(`swept/manifests/${alone}`, { method: 'DELETE' })).status, 202);
  push('swept', 'c');
  pushedInOrder('swept', ['a', 'c']);
  const kept = (await Promise.all(['a', 'c'].map((tag) => resolved('swept', tag)))).flat().sort();
  const expected = [...over, ...orphans].map((digest) => `swept@${digest} (untagged)`).sort();
  assert.equal(expected.length, 5 + 4);
  const everything = revisions('swept');
  assert.equal(everything.length, kept.length + expected.length);

  // The hourly run leaves them: it deletes under the tags it prunes, and none is due here.
  assert.deepEqual(named(prune(), 'deleted'), []);
  assert.deepEqual(revisions('swept'), everything);

  // Minutes old, each of them may be the first half of a push.
  const young = prune({ SWEEP: '1' });
  assert.deepEqual(named(young, 'deleted'), []);
  assert.equal([...young.matchAll(/swept@sha256:[0-9a-f]{64} is under an hour old, it may be a push in flight; left/g)].length, expected.length);
  assert.deepEqual(revisions('swept'), everything);

  aged('swept');
  // Production pulled the index that was pushed over, by digest: it stays, and so does everything under it.
  const record = path.join(data, 'orbit-prune/prod-pulls');
  const recorded = readFileSync(record, 'utf8');
  writeFileSync(record, `${recorded}${Math.floor(Date.now() / 1000)} swept ${over[0]}\n`);
  assert.deepEqual(named(prune({ SWEEP: '1', DRY_RUN: '1' }), 'DRY: would delete'), orphans.map((digest) => `swept@${digest} (untagged)`).sort());
  writeFileSync(record, recorded);
  // With an upload in flight a sweep does nothing at all.
  const upload = path.join(data, 'docker/registry/v2/repositories/swept/_uploads/0b2e3f6e-test');
  mkdirSync(upload, { recursive: true });
  writeFileSync(path.join(upload, 'data'), 'half a layer');
  const busy = prune({ SWEEP: '1' });
  assert.match(busy, /uploads in progress; a sweep needs a window with no push\. Nothing done/);
  assert.deepEqual(revisions('swept'), everything);
  rmSync(upload, { recursive: true });

  // Dry, it names them; for real, it deletes them and what is kept still resolves.
  assert.deepEqual(named(prune({ SWEEP: '1', DRY_RUN: '1' }), 'DRY: would delete'), expected);
  assert.deepEqual(revisions('swept'), everything);
  const log = prune({ SWEEP: '1' });
  assert.deepEqual(named(log, 'deleted'), expected);
  assert.match(log, /GC done, uploads accepted again/);
  assert.deepEqual(revisions('swept'), kept);
  for (const tag of ['a', 'c']) await resolved('swept', tag);
  assert.deepEqual(named(prune({ SWEEP: '1' }), 'deleted'), [], 'a second sweep finds nothing');
});

test('in a repository production names by tag alone, the pull record keeps no manifest left on its own', { timeout: 600_000 }, async () => {
  // The same in both repositories: a release whose index was deleted alone, one of its platform manifests in the pull
  // record; and an index pushed over, in the record too.
  const expected = {};
  const kept = {};
  for (const image of ['orbit-web', 'other']) {
    push(image, 'a');
    const [alone, ...fragments] = await resolved(image, 'a');
    assert.equal((await ask(`${image}/manifests/${alone}`, { method: 'DELETE' })).status, 202);
    push(image, 'b', { payload: `${image} first` });
    const over = await resolved(image, 'b');
    for (const tag of ['b', 'c', 'd']) push(image, tag);
    pushedInOrder(image, ['b', 'c', 'd']);
    aged(image);
    const record = path.join(data, 'orbit-prune/prod-pulls');
    writeFileSync(record, `${readFileSync(record, 'utf8')}${Math.floor(Date.now() / 1000)} ${image} ${fragments[0]}\n${Math.floor(Date.now() / 1000)} ${image} ${over[0]}\n`);
    // The index production pulled stays in both, with what is under it. The manifest on its own stays only where
    // something may name an image by digest.
    const going = image === 'orbit-web' ? fragments : fragments.slice(1);
    expected[image] = going.map((digest) => `${image}@${digest} (untagged)`).sort();
    kept[image] = [...new Set([...(await Promise.all(['b', 'c', 'd'].map((tag) => resolved(image, tag)))).flat(), ...over, ...(image === 'other' ? [fragments[0]] : [])])].sort();
  }
  assert.equal(expected['orbit-web'].length, 4);
  assert.equal(expected.other.length, 3);

  const all = [...expected['orbit-web'], ...expected.other].sort();
  assert.deepEqual(named(prune({ SWEEP: '1', DRY_RUN: '1' }), 'DRY: would delete'), all);
  assert.deepEqual(named(prune({ SWEEP: '1' }), 'deleted'), all);
  for (const image of ['orbit-web', 'other']) {
    assert.deepEqual(revisions(image), kept[image]);
    for (const tag of ['b', 'c', 'd']) await resolved(image, tag);
  }
});
