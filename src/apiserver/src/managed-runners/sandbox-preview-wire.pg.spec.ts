/**
 * Preview routes' wire answers as the web owner and admin surfaces read them (docs/cloud-services-design.md §6):
 *   - `GET /users/me` (`previewsAvailable: true`, `preferences.previewsEnabled`)
 *   - `PATCH /users/me/preferences` (`{ previewsEnabled: false }` and `{ previewsEnabled: true }`)
 *   - `POST /sandboxes/:id/expose` (owner-only and owner-direct public) and `POST /sandboxes/:id/unexpose`
 *   - `GET /sandboxes?runsForSessionId=...` and `GET /sandboxes/account/page?scope=active` (with `previews[]`)
 *   - `POST /previews/grant` (`{ authorizationUrl }`)
 *   - `GET /share-links` (default without `kind`, and `?kind=SESSION,TASK,PROJECT,WIKI,PREVIEW`) + `POST /share-links/turn-off`
 *   - `GET /admin/sandboxes`, `PUT /admin/sandboxes` (`publicPreviews: true`), `GET /admin/sandboxes/previews`, `POST /admin/sandboxes/previews/:id/revoke`
 *
 * `src/web/src/test/sandboxPreviewPayloads.json` holds these answers. With SANDBOX_PREVIEW_WIRE_OUT set to a file,
 * this spec writes what the server answered there; without it, it holds the committed file to the server.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { toUuid, uuidToBase62 } from '@orbit/shared';
import { RunnerStatus, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const BUILD = path.resolve(__dirname, '..');
const FIXTURE = path.resolve(BUILD, '../../web/src/test/sandboxPreviewPayloads.json');

const PRELOAD = String.raw`'use strict';
const Module = require('module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (/(^|[\\/])managed-runner-preview-gate(\.js)?$/.test(request) && exported && !exported.__specPatched) {
    exported.__specPatched = true;
    const providers = Reflect.getMetadata('providers', exported.ManagedRunnerPreviewGateModule);
    if (Array.isArray(providers) && providers[0]) providers[0].useFactory = () => ({ enabled: true, problem: null });
  }
  if (/(^|[\\/])sandbox-worker(\.js)?$/.test(request) && exported && !exported.__specPatched) {
    exported.__specPatched = true;
    exported.createSandboxRuntime = (deps) => {
      const build = process.env.SPEC_BUILD_DIR;
      const { SandboxLifecycle } = require(build + '/managed-runners/sandbox-lifecycle.js');
      const { testManagedRunnerProfile } = require(build + '/test-support/managed-runner-profile.fixture.js');
      const nothing = () => new Proxy(function () {}, {
        get: (_t, key) => (key === 'then' ? undefined : nothing()),
        apply: async () => undefined,
      });
      const kube = new Proxy(nothing(), {
        get: (target, key) => {
          if (key === 'namespace') return 'orbit-cloud-test';
          if (key === 'pods') return new Proxy(nothing(), {
            get: (t, k) => k === 'get' ? async () => ({ metadata: { uid: 'pod-uid-1' } }) : t[k],
          });
          if (key === 'exec') {
            return async (_pod, opts) => {
              if (opts && opts.onStdout) opts.onStdout(Buffer.from(JSON.stringify({ pubKey: 'a'.repeat(64) })));
              return { done: Promise.resolve({ exitCode: 0 }), close() {} };
            };
          }
          return target[key];
        },
      });
      const images = { resolve: async () => { throw new Error('no registry in this spec'); } };
      const quiet = { log() {}, warn() {}, error() {} };
      const profile = testManagedRunnerProfile({ sandbox: true });
      const lifecycle = new SandboxLifecycle(deps.prisma, kube, profile, images, { log: quiet, previewsEnabled: true });
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`;

const kinds = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(kinds)
    : value === null ? 'null'
      : typeof value === 'object' ? Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, kinds(v)]))
        : typeof value;

test('sandbox preview wire: owner and admin preview surfaces against a real apiserver', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const servers: Apiserver[] = [];
  t.after(async () => {
    for (const server of servers) await server.stop();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const scratch = path.join(tmpdir(), `sandbox-preview-wire-${RUN}`);
  mkdirSync(scratch, { recursive: true });
  const preload = path.join(scratch, 'preload.cjs');
  writeFileSync(preload, PRELOAD);

  const admin = { id: randomUUID(), email: `admin-${RUN}@preview-wire.invalid`, password: `pw-admin-${RUN}` };
  const owner = { id: randomUUID(), email: `owner-${RUN}@preview-wire.invalid`, password: `pw-owner-${RUN}` };
  await sql.query(
    `INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, 'Admin', $3, 'ADMIN'), ($4, $5, 'Owner', $6, 'MEMBER')`,
    [admin.id, admin.email, hashPassword(admin.password), owner.id, owner.email, hashPassword(owner.password)],
  );

  const runnerToken = generateToken(32);
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: { id: runnerId, ownerId: owner.id, name: `machine-${RUN}`, tokenHash: sha256(runnerToken), status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date() },
  });

  const session = await prisma.session.create({
    data: {
      ownerId: owner.id,
      creatorId: owner.id,
      assignedRunnerId: runnerId,
      provider: 'claude',
      engine: 'claude',
      model: 'claude-opus-5-5',
      title: 'Run the preview app',
      prompt: 'p',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      permissionMode: 'auto',
      actualPermissionMode: 'auto',
    },
  });

  const server = await startApiserver(url, `sandbox-preview-wire-${RUN}`, {
    NODE_OPTIONS: `--require ${preload}`,
    SPEC_BUILD_DIR: BUILD,
    ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED: 'true',
    ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED: 'true',
  });
  servers.push(server);

  const login = async (account: { email: string; password: string }) => {
    const res = await call(server, 'POST', '/api/auth/login', undefined, account);
    assert.equal(res.status, 201, res.text);
    return res.json.accessToken as string;
  };
  const adminToken = await login(admin);
  const ownerToken = await login(owner);

  // Create a sandbox via the real endpoint and transition it to RUNNING.
  const created = await call(
    server,
    'POST',
    '/api/runner/sandboxes',
    runnerToken,
    { purpose: 'Preview web app', ttlMinutes: 60 },
    { 'x-orbit-session-id': uuidToBase62(session.id) },
  );
  assert.equal(created.status, 202, created.text);
  const sandboxPublicId = created.json.id as string;
  const sandboxId = toUuid(sandboxPublicId);
  await sql.query(
    `UPDATE managed_sandbox SET reserved_pods = 0, reserved_disk_gib = 0, state = 'RUNNING', has_run = true, run_started_at = now(), stops_at = now() + interval '60 minutes', image_digest = $2 WHERE id = $1`,
    [sandboxId, `sha256:${'b'.repeat(64)}`],
  );

  // 1. Admin enables public previews
  const adminSettingsBefore = await call(server, 'GET', '/api/admin/sandboxes', adminToken);
  assert.equal(adminSettingsBefore.status, 200, adminSettingsBefore.text);
  const adminSettingsAfter = await call(server, 'PUT', '/api/admin/sandboxes', adminToken, { publicPreviews: true });
  assert.equal(adminSettingsAfter.status, 200, adminSettingsAfter.text);
  assert.equal(adminSettingsAfter.json.publicPreviews, true);

  // 2. Owner exposes port 3000 (owner-only) and port 8080 (public)
  const exposeOwner = await call(server, 'POST', `/api/sandboxes/${sandboxPublicId}/expose`, ownerToken, { port: 3000 });
  assert.equal(exposeOwner.status, 200, exposeOwner.text);
  assert.equal(exposeOwner.json.preview.visibility, 'owner');
  assert.equal(exposeOwner.json.preview.state, 'LIVE');

  const exposePublic = await call(server, 'POST', `/api/sandboxes/${sandboxPublicId}/expose`, ownerToken, { port: 8080, visibility: 'public' });
  assert.equal(exposePublic.status, 200, exposePublic.text);
  assert.equal(exposePublic.json.preview.visibility, 'public');
  assert.equal(exposePublic.json.preview.state, 'LIVE');
  assert.ok(exposePublic.json.preview.publicUntil);

  // 3. Session panel list and Settings -> Sandboxes active page
  const sessionList = await call(server, 'GET', `/api/sandboxes?runsForSessionId=${uuidToBase62(session.id)}`, ownerToken);
  assert.equal(sessionList.status, 200, sessionList.text);
  assert.equal(sessionList.json[0].previews.length, 2);

  const accountPage = await call(server, 'GET', '/api/sandboxes/account/page?scope=active', ownerToken);
  assert.equal(accountPage.status, 200, accountPage.text);
  assert.equal(accountPage.json.items[0].previews.length, 2);

  // 4. Owner /users/me + previewsEnabled toggle
  const me = await call(server, 'GET', '/api/users/me', ownerToken);
  assert.equal(me.status, 200, me.text);
  assert.equal(me.json.previewsAvailable, true);
  const meOff = await call(server, 'PATCH', '/api/users/me/preferences', ownerToken, { previewsEnabled: false });
  assert.equal(meOff.status, 200, meOff.text);
  assert.equal(meOff.json.preferences.previewsEnabled, false);
  const meOn = await call(server, 'PATCH', '/api/users/me/preferences', ownerToken, { previewsEnabled: true });
  assert.equal(meOn.status, 200, meOn.text);
  assert.equal(meOn.json.preferences.previewsEnabled, true);

  // 5. Grant preview open URL
  const grantHost = new URL(exposeOwner.json.preview.url).host;
  const grant = await call(server, 'POST', '/api/previews/grant', ownerToken, { host: grantHost, rt: '/' });
  assert.equal(grant.status, 200, grant.text);
  assert.ok(grant.json.authorizationUrl.includes('/.orbit/auth?code='));

  // 6. Settings -> Shared links: default query omits PREVIEW; ?kind=...,PREVIEW includes it
  const shareLinksDefault = await call(server, 'GET', '/api/share-links', ownerToken);
  assert.equal(shareLinksDefault.status, 200, shareLinksDefault.text);
  assert.equal(shareLinksDefault.json.links.length, 0);

  const shareLinksWithPreview = await call(server, 'GET', '/api/share-links?kind=SESSION,TASK,PROJECT,WIKI,PREVIEW', ownerToken);
  assert.equal(shareLinksWithPreview.status, 200, shareLinksWithPreview.text);
  assert.equal(shareLinksWithPreview.json.links.length, 1);
  assert.equal(shareLinksWithPreview.json.links[0].kind, 'PREVIEW');

  // 7. Admin -> Sandboxes active public routes + revoke
  const adminPreviews = await call(server, 'GET', '/api/admin/sandboxes/previews', adminToken);
  assert.equal(adminPreviews.status, 200, adminPreviews.text);
  assert.equal(adminPreviews.json.previews.length, 1);

  const revokeReply = await call(server, 'POST', `/api/admin/sandboxes/previews/${adminPreviews.json.previews[0].id}/revoke`, adminToken, {});
  assert.equal(revokeReply.status, 200, revokeReply.text);
  assert.equal(revokeReply.json.id, adminPreviews.json.previews[0].id);
  assert.equal(revokeReply.json.revoked, true);

  // 8. Owner unexposes port 3000
  const unexposeReply = await call(server, 'POST', `/api/sandboxes/${sandboxPublicId}/unexpose`, ownerToken, { port: 3000 });
  assert.equal(unexposeReply.status, 200, unexposeReply.text);
  assert.equal(unexposeReply.json.unexposed, true);

  const captured = {
    sessionId: uuidToBase62(session.id),
    me: me.json,
    meOff: meOff.json,
    meOn: meOn.json,
    adminSettings: adminSettingsAfter.json,
    exposeOwner: exposeOwner.json,
    exposePublic: exposePublic.json,
    sessionList: sessionList.json,
    accountPage: accountPage.json,
    grant: grant.json,
    shareLinksDefault: shareLinksDefault.json,
    shareLinksWithPreview: shareLinksWithPreview.json,
    adminPreviews: adminPreviews.json,
    revokeReply: revokeReply.json,
    unexposeReply: unexposeReply.json,
  };

  if (process.env.SANDBOX_PREVIEW_WIRE_OUT) {
    writeFileSync(process.env.SANDBOX_PREVIEW_WIRE_OUT, JSON.stringify(captured, null, 2) + '\n');
    return;
  }

  const committed = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(kinds(captured), kinds(committed));
});
