// `npm ci` removes the generated Prisma client with the rest of node_modules, so src/apiserver's postinstall
// generates it again: a landing step that runs `npm ci && npm run build` compiles against this tree's client.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const manifest = new URL('../src/apiserver/package.json', import.meta.url);
const { postinstall } = JSON.parse(readFileSync(manifest, 'utf8')).scripts;

function runPostinstall(t, { schema, exit = 0 }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'apiserver-postinstall-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, 'prisma'));
  if (schema) writeFileSync(path.join(dir, 'prisma/schema.prisma'), '');
  const prisma = path.join(dir, 'bin/prisma');
  writeFileSync(prisma, `#!/bin/sh\necho "$@" > called\nexit ${exit}\n`);
  chmodSync(prisma, 0o755);
  const { status } = spawnSync('sh', ['-c', postinstall], {
    cwd: dir,
    env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` },
  });
  const called = path.join(dir, 'called');
  return { status, called: existsSync(called) ? readFileSync(called, 'utf8').trim() : null };
}

test('an install generates the Prisma client', (t) => {
  assert.deepEqual(runPostinstall(t, { schema: true }), { status: 0, called: 'generate' });
});

test('a client that cannot be generated fails the install', (t) => {
  assert.notEqual(runPostinstall(t, { schema: true, exit: 1 }).status, 0);
});

test('an install before the schema is there, as in the Dockerfile, generates nothing', (t) => {
  assert.deepEqual(runPostinstall(t, { schema: false }), { status: 0, called: null });
});
