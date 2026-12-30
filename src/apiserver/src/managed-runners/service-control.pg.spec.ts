import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ExecutionContext } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import type { ManagedService, ManagedServiceState, Runner } from '@prisma/client';
import type { Request } from 'express';
import { Client } from 'pg';

import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { OwnerSecretsService } from '../owner-requests/owner-secrets.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { ShareLinksService } from '../share-links/share-links.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { asTheApiServerSendsIt, POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import type { Pod } from './kube-client';
import {
  reviewServiceExecAdmission,
  reviewServiceExposePolicyAdmission,
  reviewServicePodAdmission,
} from './managed-runner-admission.controller';
import {
  SERVICE_CONFIGURE_COMMAND,
  SERVICE_LOGS_COMMAND_PREFIX,
  serviceRunPodName,
  serviceUnpackPodName,
} from './managed-service-pods';
import {
  SERVICE_APPROVAL_REQUIRED,
  SERVICE_CREATE_APPROVAL_TOOL_NAME,
  SERVICE_DELETE_APPROVAL_TOOL_NAME,
  SERVICE_DEPLOY_APPROVAL_TOOL_NAME,
  SERVICE_GROW_DISK_APPROVAL_TOOL_NAME,
  SERVICE_REFUSED_IN_MODE,
  SERVICE_RESTART_APPROVAL_TOOL_NAME,
  SERVICE_ROLLBACK_APPROVAL_TOOL_NAME,
  SERVICE_SESSION_REFUSED,
  SERVICE_START_APPROVAL_TOOL_NAME,
  SERVICE_STOP_APPROVAL_TOOL_NAME,
  serviceCardInput,
} from './service-approval';
import { ServiceControl, ServicesAvailableGuard } from './service-control';
import { OwnerServiceController, RunnerServiceController } from './service.controller';
import { SERVICE_LOGS_MAX_LIMIT, ServiceLifecycle } from './service-lifecycle';
import { POSTGRES_IMAGE } from './service-postgres';

const URL = process.env.COORDINATOR_PG_URL;
const GATE = { enabled: true, problem: null };
const CANARY_SECRET = 'svc_canary_9f8e7d6c5b4a3210_secret';

function errCode(error: unknown): string | undefined {
  const response = (error as { getResponse?: () => unknown })?.getResponse?.();
  if (response && typeof response === 'object' && 'code' in response) {
    return String((response as { code?: unknown }).code);
  }
  return undefined;
}

test('hosted service controllers enforce owner cards, mode gates, write-only secrets, bounded redacted logs, and tenant isolation', { skip: !URL, timeout: 120_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await verifyCoordinatorPgIdentity(sql);

  const prevSecretKey = process.env.PROVIDER_SECRET_KEY;
  process.env.PROVIDER_SECRET_KEY = '22'.repeat(32);
  t.after(() => {
    if (prevSecretKey === undefined) delete process.env.PROVIDER_SECRET_KEY;
    else process.env.PROVIDER_SECRET_KEY = prevSecretKey;
  });

  const world = await sandboxWorld(db, { previews: true });
  const profile = { ...world.profile, services: testManagedRunnerProfile({ sandbox: true, services: true }).services! };
  const cluster = new FakeKubeCluster(profile.services.context.namespace);
  const kube = cluster.sandboxClient({ username: profile.services.context.username });
  cluster.admission = (req) => reviewServicePodAdmission(prisma, profile, GATE, asTheApiServerSendsIt(req));
  cluster.policyAdmission = (req) => reviewServiceExposePolicyAdmission(prisma, profile, GATE, req);

  let fakeLogText = '';
  /** The release roots unpacked so far, as the supervisor lists them. */
  const roots: string[] = [];
  const serviceKube = {
    ...kube,
    exec: async (pod: string, options: Parameters<typeof kube.exec>[1]) => {
      const review = await reviewServiceExecAdmission(prisma, profile, GATE, {
        uid: 'exec', operation: 'CONNECT', subResource: 'exec', namespace: kube.namespace, name: pod,
        userInfo: { username: profile.services.context.username },
        object: { ...options, stdout: true, stderr: true } as unknown as Pod,
      });
      assert.equal(review.allowed, true, JSON.stringify(review));
      return kube.exec(pod, options);
    },
  };
  cluster.onExec = (exec) => {
    if (exec.closed) return;
    if (exec.command[2] === 'status') {
      exec.stdout(JSON.stringify({ service: { health: 'healthy' } }));
      exec.exit(0);
      return;
    }
    if (exec.command[2] === 'service-logs') {
      assert.deepEqual(exec.command.slice(0, 3), SERVICE_LOGS_COMMAND_PREFIX);
      exec.stdout(JSON.stringify({
        startOffset: 0,
        nextOffset: Buffer.byteLength(fakeLogText, 'utf8'),
        oldestOffset: 0,
        endOffset: Buffer.byteLength(fakeLogText, 'utf8'),
        truncated: false,
        hasMore: false,
        data: fakeLogText,
      }));
      exec.exit(0);
      return;
    }
    if (!exec.stdinClosed) {
      setImmediate(() => cluster.onExec!(exec));
      return;
    }
    assert.deepEqual(exec.command, SERVICE_CONFIGURE_COMMAND);
    exec.stdout(JSON.stringify({ state: 'healthy', ingress: { pubKey: 'b'.repeat(64) }, roots }));
    exec.exit(0);
  };

  const lifecycle = new ServiceLifecycle(
    db,
    serviceKube,
    world.lifecycle.kube,
    profile.sandbox!,
    profile.environmentId,
    { resolve: async () => POSTGRES },
    { enabled: true, now: () => world.clock.now },
  );

  await db.sandboxDeploymentSetting.upsert({
    where: { id: 1 },
    create: { id: 1, publicPreviews: true },
    update: { publicPreviews: true },
  });

  const ownerSecrets = new OwnerSecretsService(prisma);
  const ownerRequests = new OwnerRequestsService(prisma, ownerSecrets);
  const control = new ServiceControl(prisma, lifecycle);
  const modules = { get: () => ownerRequests } as unknown as ModuleRef;
  const runnerCtrl = new RunnerServiceController(control, modules);
  const ownerCtrl = new OwnerServiceController(control);

  const owner = await db.user.create({ data: { email: 'owner-s4@example.invalid', name: 'Owner S4' } });
  const other = await db.user.create({ data: { email: 'other-s4@example.invalid', name: 'Other S4' } });
  const runner = await db.runner.create({
    data: { ownerId: owner.id, name: 'ws-s4', tokenHash: 'h-s4-' + owner.id, status: 'ONLINE' },
  });
  const otherRunner = await db.runner.create({
    data: { ownerId: other.id, name: 'ws-other', tokenHash: 'h-other-' + other.id, status: 'ONLINE' },
  });
  const workspace = await db.workspace.create({
    data: { ownerId: owner.id, runnerId: runner.id, name: 'ws-s4-a', workDir: '/tmp/ws-s4' },
  });

  const makeSession = (permissionMode: string, actualPermissionMode: string = permissionMode) =>
    db.session.create({
      data: {
        ownerId: owner.id,
        creatorId: owner.id,
        workspaceId: workspace.id,
        assignedRunnerId: runner.id,
        title: `s-${permissionMode}-${actualPermissionMode}`,
        prompt: 'test',
        permissionMode,
        actualPermissionMode,
      },
    });

  const sDefault = await makeSession('default', 'default');
  const sAccept = await makeSession('acceptEdits', 'acceptEdits');
  const sAuto = await makeSession('auto', 'auto');
  const sBypass = await makeSession('bypassPermissions', 'bypassPermissions');
  const sPlan = await makeSession('plan', 'plan');
  const sDontAsk = await makeSession('dontAsk', 'dontAsk');
  const sActualPlan = await makeSession('auto', 'plan');
  const sActualDefault = await makeSession('auto', 'default');

  const approveCard = async (
    sessionId: string,
    toolName: string,
    rawInput: Record<string, unknown>,
    opts: { decidedById?: string | null; status?: string } = {},
  ) => {
    const input = await serviceCardInput(
      prisma,
      lifecycle,
      { ownerId: owner.id, runnerId: runner.id, sessionId },
      toolName,
      rawInput,
    );
    assert.ok(input, `expected server card input for ${toolName}`);
    return db.approval.create({
      data: {
        sessionId,
        toolName,
        input: input as object,
        status: opts.status ?? 'ALLOWED',
        decidedById: opts.decidedById === undefined ? owner.id : opts.decidedById,
        decidedAt: new Date(),
      },
    });
  };

  const stepTo = async (id: string, target: ManagedServiceState): Promise<ManagedService> => {
    for (let i = 0; i < 8; i++) {
      await lifecycle.advance(id);
      const runPod = await kube.pods.get(serviceRunPodName(id));
      if (runPod) {
        cluster.mutate<Pod>('pods', serviceRunPodName(id), (p) => {
          p.status = { phase: 'Running', podIP: '10.42.0.9', conditions: [{ type: 'Ready', status: 'True' }] };
        });
      }
      if ((await kube.pods.get(serviceUnpackPodName(id)))?.status?.phase === 'Running') {
        const { command } = (cluster.object<Pod>('pods', serviceUnpackPodName(id))!.spec.containers as { command: string[] }[])[0];
        roots.push(command[command.indexOf('--root') + 1]);
        cluster.stopPod(serviceUnpackPodName(id));
      }
      const row = await db.managedService.findUniqueOrThrow({ where: { id } });
      if (row.state === target) return row;
    }
    return db.managedService.findUniqueOrThrow({ where: { id } });
  };

  const createPayload = {
    name: 'api-svc',
    purpose: 'Webhook API',
    from: { image: 'postgres:17' },
    command: 'serve --port 8080',
    port: 8080,
    cpu: 0.25,
    healthPath: '/health',
    visibility: 'public' as const,
    requiredSecrets: ['API_TOKEN'],
  };

  await t.test('switch off answers 404 via ServicesAvailableGuard', async () => {
    const offControl = new ServiceControl(prisma, null);
    const guard = new ServicesAvailableGuard(offControl);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ method: 'GET', url: '/api/runner/services' }) }),
    } as unknown as ExecutionContext;
    assert.throws(() => guard.canActivate(ctx), /Cannot GET \/api\/runner\/services/);
  });

  let serviceId = '';
  let publicRequestId = '';

  await t.test('service_create requires a person-answered owner card in every mode (including Auto and Bypass) and files Phase 1 PUBLIC_PREVIEW card for public visibility', async () => {
    // Missing session refused.
    await assert.rejects(
      runnerCtrl.create(runner as Runner, undefined, { ...createPayload }),
      (err) => errCode(err) === SERVICE_SESSION_REFUSED,
    );

    // Plan and Don't Ask refused both at route and when filing card.
    for (const s of [sPlan, sDontAsk, sActualPlan]) {
      await assert.rejects(
        serviceCardInput(prisma, lifecycle, { ownerId: owner.id, runnerId: runner.id, sessionId: s.id }, SERVICE_CREATE_APPROVAL_TOOL_NAME, createPayload),
        (err) => errCode(err) === SERVICE_REFUSED_IN_MODE,
      );
      await assert.rejects(
        runnerCtrl.create(runner as Runner, s.id, { ...createPayload }),
        (err) => errCode(err) === SERVICE_REFUSED_IN_MODE,
      );
    }

    // Even in Auto and Bypass, create without card is refused.
    for (const s of [sDefault, sAccept, sAuto, sBypass]) {
      await assert.rejects(
        runnerCtrl.create(runner as Runner, s.id, { ...createPayload }),
        (err) => errCode(err) === SERVICE_APPROVAL_REQUIRED,
      );
    }

    // Standing grant (decidedById: null) is refused.
    const autoCard = await approveCard(sBypass.id, SERVICE_CREATE_APPROVAL_TOOL_NAME, createPayload, { decidedById: null });
    await assert.rejects(
      runnerCtrl.create(runner as Runner, sBypass.id, { ...createPayload, approvalId: autoCard.id }),
      (err) => errCode(err) === SERVICE_APPROVAL_REQUIRED,
    );

    // Person-approved card works in Bypass, but tampering with port/command fails digest check.
    const card = await approveCard(sBypass.id, SERVICE_CREATE_APPROVAL_TOOL_NAME, createPayload);
    await assert.rejects(
      runnerCtrl.create(runner as Runner, sBypass.id, { ...createPayload, port: 9090, approvalId: card.id }),
      (err) => errCode(err) === SERVICE_APPROVAL_REQUIRED,
    );

    const created = await runnerCtrl.create(runner as Runner, sBypass.id, { ...createPayload, approvalId: card.id });
    serviceId = created.id;
    assert.equal(created.state, 'AWAITING_SECRETS');
    assert.equal(created.visibility, 'owner', 'runner route must NEVER write PUBLIC directly');
    assert.equal(created.pendingPublicApproval, true);
    assert.ok(created.publicApprovalRequestId, 'public visibility files the Phase 1 PUBLIC_PREVIEW owner card');
    publicRequestId = created.publicApprovalRequestId!;
    assert.deepEqual(created.secrets, [{ component: 'web', name: 'API_TOKEN', set: false }]);

    // Card is spent: replaying the same approvalId is refused.
    await assert.rejects(
      runnerCtrl.create(runner as Runner, sBypass.id, { ...createPayload, name: 'api-svc-2', approvalId: card.id }),
      (err) => errCode(err) === SERVICE_APPROVAL_REQUIRED,
    );

    // Confirming the Phase 1 PUBLIC_PREVIEW card requires owner LOGIN without acting session.
    await assert.rejects(
      ownerRequests.confirmPublicPreview(owner.id, publicRequestId, sBypass.id, { kind: 'LOGIN' } as never),
      /PREVIEW_PUBLIC_OWNER_LOGIN_REQUIRED|Only the account owner/,
    );
    await ownerRequests.confirmPublicPreview(owner.id, publicRequestId, null, { kind: 'LOGIN' } as never);
    const afterPublic = await runnerCtrl.get(runner as Runner, sBypass.id, serviceId);
    assert.equal(afterPublic.visibility, 'public');
    assert.equal(afterPublic.pendingPublicApproval, false);
    assert.ok(afterPublic.publicUntil);

    // A card left over from before an administrator's revoke publishes nothing.
    const route = await db.managedSandboxRoute.findUniqueOrThrow({ where: { serviceId } });
    await db.managedSandboxRoute.update({
      where: { id: route.id }, data: { visibility: 'OWNER', publicUntil: null, publicBlockedAt: new Date(), pendingPublicApproval: true },
    });
    const late = await ownerRequests.requestPublicPreview(owner.id, sBypass.id, route.id);
    await assert.rejects(ownerRequests.confirmPublicPreview(owner.id, late.id, null, { kind: 'LOGIN' } as never), /no longer waiting/);
    assert.equal((await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: route.id } })).visibility, 'OWNER');
    await db.managedSandboxRoute.update({ where: { id: route.id }, data: { publicBlockedAt: null } });
    await ownerRequests.confirmPublicPreview(owner.id, late.id, null, { kind: 'LOGIN' } as never);
  });

  await t.test('service_secret_request files write-only SECRET card storing into ManagedServiceSecret and never exposes values', async () => {
    // Refused in Plan & Don't Ask.
    await assert.rejects(
      runnerCtrl.requestSecrets(runner as Runner, sPlan.id, serviceId, { names: ['API_TOKEN'], why: 'Needed for webhook verification' }),
      (err) => errCode(err) === SERVICE_REFUSED_IN_MODE,
    );
    await assert.rejects(
      runnerCtrl.requestSecrets(runner as Runner, sDontAsk.id, serviceId, { names: ['API_TOKEN'], why: 'Needed for webhook verification' }),
      (err) => errCode(err) === SERVICE_REFUSED_IN_MODE,
    );

    const receipt = await runnerCtrl.requestSecrets(runner as Runner, sAuto.id, serviceId, {
      names: ['API_TOKEN'],
      why: 'Verify incoming webhooks',
    });
    assert.equal(receipt.state, 'PENDING');
    assert.deepEqual(receipt.names, ['API_TOKEN']);
    assert.deepEqual(receipt.secrets, [{ component: 'web', name: 'API_TOKEN', set: false }]);

    // Owner submits secret through OwnerSecretsService (same path as POST /owner-requests/:id/secret).
    await ownerSecrets.submit(owner.id, receipt.requestId, { value: CANARY_SECRET });

    // Request is settled DONE, value is encrypted in ManagedServiceSecret, and NEVER returned by any read route.
    const reqView = await ownerRequests.get(owner.id, receipt.requestId);
    assert.equal(reqView.state, 'DONE');
    assert.equal(reqView.secretScope, 'SERVICE');
    assert.equal(JSON.stringify(reqView).includes(CANARY_SECRET), false);

    const storedRow = await db.managedServiceSecret.findUniqueOrThrow({
      where: { serviceId_component_name: { serviceId, component: 'web', name: 'API_TOKEN' } },
    });
    assert.equal(storedRow.valueEnc.includes(CANARY_SECRET), false);

    // Move service to RUNNING and verify every read route withholds the secret value.
    const running = await stepTo(serviceId, 'RUNNING');
    assert.equal(running.state, 'RUNNING');

    const [gotRunner, listRunner, gotOwner, metaOwner] = await Promise.all([
      runnerCtrl.get(runner as Runner, sPlan.id, serviceId),
      runnerCtrl.list(runner as Runner, sPlan.id),
      ownerCtrl.get({ ownerId: owner.id, actorId: owner.id, email: owner.email } as never, serviceId),
      ownerCtrl.listSecrets({ ownerId: owner.id, actorId: owner.id, email: owner.email } as never, serviceId),
    ]);
    assert.deepEqual(gotRunner.secrets, [{ component: 'web', name: 'API_TOKEN', set: true }]);
    for (const payload of [gotRunner, listRunner, gotOwner, metaOwner]) {
      assert.equal(JSON.stringify(payload).includes(CANARY_SECRET), false);
    }
  });

  await t.test('service_logs is readable in Plan/Don\'t Ask, bounded, and redacts raw/base64/hex/url-encoded secrets', async () => {
    const b64 = Buffer.from(CANARY_SECRET, 'utf8').toString('base64');
    const hex = Buffer.from(CANARY_SECRET, 'utf8').toString('hex');
    const urlEnc = encodeURIComponent(CANARY_SECRET);
    const pad = 'x'.repeat(SERVICE_LOGS_MAX_LIMIT + 1024);
    fakeLogText = `raw=${CANARY_SECRET} b64=${b64} hex=${hex} url=${urlEnc}\n${pad}`;

    // Readable in Plan and Don't Ask.
    const planLogs = await runnerCtrl.logs(runner as Runner, sPlan.id, serviceId, undefined, '10', undefined, '500000');
    const dontAskLogs = await runnerCtrl.logs(runner as Runner, sDontAsk.id, serviceId, undefined, '10', undefined, '4096');
    assert.equal(planLogs.truncated, true, 'oversized log output is bounded to SERVICE_LOGS_MAX_LIMIT');
    assert.ok(Buffer.byteLength(planLogs.data, 'utf8') <= SERVICE_LOGS_MAX_LIMIT);
    assert.equal(dontAskLogs.truncated, true);
    assert.ok(Buffer.byteLength(dontAskLogs.data, 'utf8') <= 4096);
    for (const needle of [CANARY_SECRET, b64, hex, urlEnc]) {
      assert.equal(planLogs.data.includes(needle), false, `secret form leaked in logs: ${needle.slice(0, 8)}`);
    }
    assert.ok(planLogs.data.includes('[redacted]'));
  });

  await t.test('deploy, restart, stop, and start are refused in Plan/Don\'t Ask, require a card in Default/Accept Edits, and run directly in Auto/Bypass', async () => {
    const deployBody = { from: { image: 'postgres:18' }, command: 'serve --v2', healthPath: '/healthz' };

    // Plan and Don't Ask refuse every mutation.
    for (const s of [sPlan, sDontAsk, sActualPlan]) {
      await assert.rejects(runnerCtrl.deploy(runner as Runner, s.id, serviceId, deployBody), (e) => errCode(e) === SERVICE_REFUSED_IN_MODE);
      await assert.rejects(runnerCtrl.restart(runner as Runner, s.id, serviceId, {}), (e) => errCode(e) === SERVICE_REFUSED_IN_MODE);
      await assert.rejects(runnerCtrl.stop(runner as Runner, s.id, serviceId, {}), (e) => errCode(e) === SERVICE_REFUSED_IN_MODE);
      await assert.rejects(runnerCtrl.start(runner as Runner, s.id, serviceId, {}), (e) => errCode(e) === SERVICE_REFUSED_IN_MODE);
    }

    // Default, Accept Edits, and actualPermissionMode=default require a card.
    for (const s of [sDefault, sAccept, sActualDefault]) {
      await assert.rejects(runnerCtrl.deploy(runner as Runner, s.id, serviceId, deployBody), (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
      await assert.rejects(runnerCtrl.restart(runner as Runner, s.id, serviceId, {}), (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
      await assert.rejects(runnerCtrl.stop(runner as Runner, s.id, serviceId, {}), (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
      await assert.rejects(runnerCtrl.start(runner as Runner, s.id, serviceId, {}), (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
    }

    // In Default, providing a person-approved card allows deploy.
    const deployCard = await approveCard(sDefault.id, SERVICE_DEPLOY_APPROVAL_TOOL_NAME, { serviceId, ...deployBody });
    const deployed = await runnerCtrl.deploy(runner as Runner, sDefault.id, serviceId, { ...deployBody, approvalId: deployCard.id });
    assert.equal(deployed.state, 'DEPLOYING');
    await stepTo(serviceId, 'RUNNING');

    // In Auto and Bypass, deploy, restart, stop, and start run directly without a card.
    const restarted = await runnerCtrl.restart(runner as Runner, sAuto.id, serviceId, {});
    assert.equal(restarted.state, 'DEPLOYING');
    await stepTo(serviceId, 'RUNNING');

    const stopped = await runnerCtrl.stop(runner as Runner, sBypass.id, serviceId, {});
    assert.equal(stopped.state, 'STOPPED');

    const started = await runnerCtrl.start(runner as Runner, sAuto.id, serviceId, {});
    assert.equal(started.state, 'DEPLOYING');
    await stepTo(serviceId, 'RUNNING');

    // In Accept Edits, stop & start work once approved by card.
    const stopCard = await approveCard(sAccept.id, SERVICE_STOP_APPROVAL_TOOL_NAME, { serviceId });
    assert.equal((await runnerCtrl.stop(runner as Runner, sAccept.id, serviceId, { approvalId: stopCard.id })).state, 'STOPPED');
    const startCard = await approveCard(sAccept.id, SERVICE_START_APPROVAL_TOOL_NAME, { serviceId });
    assert.equal((await runnerCtrl.start(runner as Runner, sAccept.id, serviceId, { approvalId: startCard.id })).state, 'DEPLOYING');
    await stepTo(serviceId, 'RUNNING');
    const restartCard = await approveCard(sDefault.id, SERVICE_RESTART_APPROVAL_TOOL_NAME, { serviceId });
    assert.equal((await runnerCtrl.restart(runner as Runner, sDefault.id, serviceId, { approvalId: restartCard.id })).state, 'DEPLOYING');
    await stepTo(serviceId, 'RUNNING');
  });

  await t.test('cross-account access answers 404 and owner secret/visibility routes require interactive LOGIN without acting session', async () => {
    const otherUser = { ownerId: other.id, actorId: other.id, email: other.email, credential: { kind: 'LOGIN' } } as never;
    const ownerPat = { ownerId: owner.id, actorId: owner.id, email: owner.email, credential: { kind: 'PAT' } } as never;
    const reqNoSession = { headers: {} } as Request;
    const reqWithSession = { headers: { 'x-orbit-session-id': sAuto.id } } as unknown as Request;

    await assert.rejects(ownerCtrl.get(otherUser, serviceId), /not found/i);
    await assert.rejects(ownerCtrl.logs(otherUser, serviceId), /not found/i);
    await assert.rejects(ownerCtrl.listSecrets(otherUser, serviceId), /not found/i);
    await assert.rejects(ownerCtrl.setEnvironment(otherUser, serviceId, 'web', { environment: { TAKEN: '1' } }), /not found/i);
    await assert.rejects(runnerCtrl.get(otherRunner as Runner, undefined, serviceId), /not found/i);
    await assert.rejects(runnerCtrl.get(otherRunner as Runner, sAuto.id, serviceId), (e) => errCode(e) === SERVICE_SESSION_REFUSED);

    const otherWorkspace = await db.workspace.create({ data: { ownerId: other.id, runnerId: otherRunner.id, name: 'ws-other', workDir: '/tmp/ws-other' } });
    const sOther = await db.session.create({ data: {
      ownerId: other.id, creatorId: other.id, workspaceId: otherWorkspace.id, assignedRunnerId: otherRunner.id,
      title: 's-other', prompt: 'test', permissionMode: 'auto', actualPermissionMode: 'auto',
    } });
    const { diskGiB } = await db.managedService.findUniqueOrThrow({ where: { id: serviceId } });
    await assert.rejects(ownerCtrl.growDisk(otherUser, serviceId, { diskGiB: 12 }), /not found/i);
    await assert.rejects(runnerCtrl.growDisk(otherRunner as Runner, sOther.id, serviceId, { diskGiB: 12 }), /not found/i);
    await assert.rejects(runnerCtrl.growDisk(otherRunner as Runner, sAuto.id, serviceId, { diskGiB: 12 }), (e) => errCode(e) === SERVICE_SESSION_REFUSED);
    await assert.rejects(serviceCardInput(prisma, lifecycle, { ownerId: other.id, runnerId: otherRunner.id, sessionId: sOther.id },
      SERVICE_GROW_DISK_APPROVAL_TOOL_NAME, { serviceId, diskGiB: 12 }), /not found/i);
    assert.equal((await db.managedService.findUniqueOrThrow({ where: { id: serviceId } })).diskGiB, diskGiB);

    await assert.rejects(
      ownerCtrl.putSecret(ownerPat, reqNoSession, serviceId, 'SECOND_KEY', { value: 'another_secret_value' }),
      /SECRET_OWNER_CHANNEL_ONLY|Only the account owner/,
    );
    await assert.rejects(
      ownerCtrl.putSecret({ ownerId: owner.id, actorId: owner.id, email: owner.email, credential: { kind: 'LOGIN' } } as never, reqWithSession, serviceId, 'SECOND_KEY', { value: 'another_secret_value' }),
      /SECRET_OWNER_CHANNEL_ONLY|Only the account owner/,
    );
    await assert.rejects(
      ownerCtrl.setVisibility(ownerPat, reqNoSession, serviceId, { visibility: 'owner' }),
      /PREVIEW_PUBLIC_OWNER_LOGIN_REQUIRED|Only the account owner/,
    );
  });

  await t.test('the cards say what a deploy keeps, the approval covers the folders, and a return says it leaves the data and the secrets', async () => {
    const cardFor = (toolName: string, input: Record<string, unknown>) => serviceCardInput(
      prisma, lifecycle, { ownerId: owner.id, runnerId: runner.id, sessionId: sDefault.id }, toolName, input);
    const uploads = { name: 'uploads', path: '/app/uploads' };
    const from = { image: 'postgres:19' };

    assert.equal((await cardFor(SERVICE_CREATE_APPROVAL_TOOL_NAME, createPayload))?.afterDeploy, 'Nothing is kept after a deploy.');
    const kept = await cardFor(SERVICE_CREATE_APPROVAL_TOOL_NAME, { ...createPayload, folders: [uploads] });
    assert.deepEqual((kept?.components as { keptFolders: string[] }[]).map(({ keptFolders }) => keptFolders), [['uploads (/app/uploads)']]);
    assert.equal(kept?.afterDeploy, 'Kept after a deploy: uploads (/app/uploads). Everything else is replaced.');
    await assert.rejects(cardFor(SERVICE_CREATE_APPROVAL_TOOL_NAME, { ...createPayload, folders: [{ name: 'p', path: '/proc' }] }), /Orbit provides/);

    const none = await cardFor(SERVICE_DEPLOY_APPROVAL_TOOL_NAME, { serviceId, from });
    assert.equal(none?.afterDeploy, 'Nothing is kept after a deploy.');
    assert.match(String(none?.notice), /returns the previous version and the data from before the deploy/);

    // A list that is not the approved one needs a card of its own, and a refused one reaches no card.
    const card = await approveCard(sDefault.id, SERVICE_DEPLOY_APPROVAL_TOOL_NAME, { serviceId, from, folders: [uploads] });
    for (const folders of [undefined, [], [{ name: 'uploads', path: '/data' }]]) {
      await assert.rejects(runnerCtrl.deploy(runner as Runner, sDefault.id, serviceId, { from, folders, approvalId: card.id }),
        (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
    }
    await assert.rejects(runnerCtrl.deploy(runner as Runner, sAuto.id, serviceId, { from, folders: [{ name: 'x', path: '/a/../b' }] }), /without "\.\."/);
    const deployed = await runnerCtrl.deploy(runner as Runner, sDefault.id, serviceId, { from, folders: [uploads], approvalId: card.id });
    assert.deepEqual(deployed.folders, [{ ...uploads, component: 'web', mounted: true, fromImage: false, usedBytes: null }]);
    await stepTo(serviceId, 'RUNNING');

    const left = await cardFor(SERVICE_DEPLOY_APPROVAL_TOOL_NAME, { serviceId, from, folders: [] });
    assert.equal(left?.noLongerMounted, 'The app no longer sees uploads. The data stays on its disk.');
    assert.equal((await cardFor(SERVICE_DEPLOY_APPROVAL_TOOL_NAME, { serviceId, from }))?.afterDeploy, kept?.afterDeploy);

    // The return: refused in Plan, a card in Default, direct in Auto.
    await assert.rejects(runnerCtrl.rollback(runner as Runner, sPlan.id, serviceId, {}), (e) => errCode(e) === SERVICE_REFUSED_IN_MODE);
    await assert.rejects(runnerCtrl.rollback(runner as Runner, sDefault.id, serviceId, {}), (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
    const back = await approveCard(sDefault.id, SERVICE_ROLLBACK_APPROVAL_TOOL_NAME, { serviceId });
    assert.match(String((back.input as { notice?: string }).notice), /^Changes the code and its environment variables: .* on the data the app has now.*their current values stay/);
    assert.equal((await runnerCtrl.rollback(runner as Runner, sDefault.id, serviceId, { approvalId: back.id })).state, 'DEPLOYING');
    await stepTo(serviceId, 'RUNNING');
    const { previousRelease } = await runnerCtrl.get(runner as Runner, sAuto.id, serviceId);
    assert.equal(previousRelease?.imageRef, 'postgres:19');
    assert.equal((await runnerCtrl.rollback(runner as Runner, sAuto.id, serviceId, {})).imageRef, 'postgres:19');
    await stepTo(serviceId, 'RUNNING');
    await assert.rejects(ownerCtrl.rollback({ ownerId: other.id, actorId: other.id, email: other.email, credential: { kind: 'LOGIN' } } as never, serviceId), /not found/i);
    assert.match(String((await cardFor(SERVICE_DELETE_APPROVAL_TOOL_NAME, { serviceId }))?.notice), /Permanently deletes .* with the data in every folder it keeps/);
  });

  await t.test('one card shows a whole app, creates exactly that, and a secret request names the component', async () => {
    const payload = {
      name: 'Shop', cpu: 0.5,
      components: [
        { name: 'db', preset: 'postgres' },
        {
          name: 'web', from: { image: 'postgres:19' }, command: 'node .', port: 3000, environment: { LOG_LEVEL: 'info' }, requiredSecrets: ['API_KEY'],
          folders: [{ name: 'uploads', path: '/app/uploads' }],
        },
      ],
    };
    const card = await approveCard(sAuto.id, SERVICE_CREATE_APPROVAL_TOOL_NAME, payload);
    const shown = card.input as Record<string, unknown>;
    assert.deepEqual(shown.components, [
      {
        name: 'db', source: `Postgres, set up by Orbit (${POSTGRES_IMAGE.split('@')[0]})`, port: 5432, reachableFrom: 'the other components only', environment: {}, secretsItNeeds: [],
        keptFolders: ['db-data (/var/lib/postgresql/data)'],
      },
      {
        name: 'web', source: 'image postgres:19', command: 'node .', port: 3000, reachableFrom: 'the app’s URL, and the other components', startsAfter: ['db'],
        environment: { LOG_LEVEL: 'info' }, setByOrbit: ['DATABASE_URL'], secretsItNeeds: ['API_KEY'], keptFolders: ['uploads (/app/uploads)'],
      },
    ]);
    assert.deepEqual([shown.cpu, shown.memoryMiB, shown.diskGiB, shown.monthlyCoreHours, shown.publicAccess],
      [0.5, 2048, 8, 365, 'None: only you can open the URL.']);

    // Another value of one variable is another app.
    const other = structuredClone(payload);
    other.components[1].environment!.LOG_LEVEL = 'debug';
    await assert.rejects(runnerCtrl.create(runner as Runner, sAuto.id, { ...other, approvalId: card.id } as never), (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
    const made = await runnerCtrl.create(runner as Runner, sAuto.id, { ...payload, approvalId: card.id } as never);
    assert.deepEqual([made.state, made.components.map(({ name }) => name)], ['AWAITING_SECRETS', ['db', 'web']]);

    await assert.rejects(runnerCtrl.requestSecrets(runner as Runner, sAuto.id, made.id, { names: ['POSTGRES_PASSWORD'], component: 'db', why: 'x' }), /Orbit sets the variables and secrets of db itself/);
    await assert.rejects(runnerCtrl.requestSecrets(runner as Runner, sAuto.id, made.id, { names: ['DATABASE_URL'], component: 'web', why: 'x' }), /Orbit sets DATABASE_URL/);
    await assert.rejects(runnerCtrl.requestSecrets(runner as Runner, sAuto.id, made.id, { names: ['LOG_LEVEL'], component: 'web', why: 'x' }), /both an environment variable and a secret/);
    const asked = await runnerCtrl.requestSecrets(runner as Runner, sAuto.id, made.id, { names: ['API_KEY'], component: 'web', why: 'To take payments' });
    assert.equal((await ownerRequests.get(owner.id, asked.requestId)).title, 'Provide API_KEY for web of service Shop');
    await ownerSecrets.submit(owner.id, asked.requestId, { value: CANARY_SECRET });
    const seen = await runnerCtrl.get(runner as Runner, sAuto.id, made.id);
    assert.deepEqual(seen.components.map(({ name, secrets }) => [name, secrets]), [['db', []], ['web', [{ name: 'API_KEY', required: true, set: true }]]]);
    const password = await db.managedServiceSecret.findFirstOrThrow({ where: { serviceId: made.id, managed: true } });
    assert.deepEqual([password.component, password.name], ['db', 'POSTGRES_PASSWORD']);

    const change = { serviceId: made.id, components: [{ name: 'web', environment: { LOG_LEVEL: 'debug', NEW: '1' } }] };
    const deploy = await serviceCardInput(prisma, lifecycle, { ownerId: owner.id, runnerId: runner.id, sessionId: sDefault.id }, SERVICE_DEPLOY_APPROVAL_TOOL_NAME, change);
    assert.deepEqual(deploy?.changes, ['web gets the new variables NEW.', 'web gets other values for LOG_LEVEL.']);
    assert.equal(JSON.stringify([shown, deploy, seen]).includes(CANARY_SECRET), false);
    const remove = await approveCard(sAuto.id, SERVICE_DELETE_APPROVAL_TOOL_NAME, { serviceId: made.id });
    await runnerCtrl.delete(runner as Runner, sAuto.id, undefined, made.id, { approvalId: remove.id });
  });

  await t.test('service_delete requires a person-answered owner card in every mode (including Auto and Bypass) and purges PVC and secrets', async () => {
    for (const s of [sPlan, sDontAsk]) {
      await assert.rejects(runnerCtrl.delete(runner as Runner, s.id, undefined, serviceId, {}), (e) => errCode(e) === SERVICE_REFUSED_IN_MODE);
    }
    for (const s of [sDefault, sAccept, sAuto, sBypass]) {
      await assert.rejects(runnerCtrl.delete(runner as Runner, s.id, undefined, serviceId, {}), (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED);
    }

    const delCard = await approveCard(sBypass.id, SERVICE_DELETE_APPROVAL_TOOL_NAME, { serviceId });
    const deleted = await runnerCtrl.delete(runner as Runner, sBypass.id, undefined, serviceId, { approvalId: delCard.id });
    assert.equal(deleted.state, 'DELETED');
    assert.equal(await db.managedServiceSecret.count({ where: { serviceId } }), 0);
    assert.equal(await kube.persistentVolumeClaims.get(`svc-${serviceId}`), null);
    assert.equal(await kube.pods.get(serviceRunPodName(serviceId)), null);
    assert.deepEqual(await runnerCtrl.list(runner as Runner, sAuto.id), []);
  });

  await t.test('unnamed-mode sessions read defaultPermissionMode from the person in personal and team accounts', async () => {
    const modePayload = {
      name: 'mode-svc',
      purpose: 'Mode test',
      from: { image: 'postgres:17' },
      command: 'serve --port 8080',
      port: 8080,
      cpu: 0.25,
      healthPath: '/health',
    };
    const createCard = await approveCard(sAuto.id, SERVICE_CREATE_APPROVAL_TOOL_NAME, modePayload);
    const modeSvc = await runnerCtrl.create(runner as Runner, sAuto.id, { ...modePayload, approvalId: createCard.id });
    await stepTo(modeSvc.id, 'RUNNING');

    const sUnnamed = await db.session.create({
      data: {
        ownerId: owner.id,
        creatorId: owner.id,
        workspaceId: workspace.id,
        assignedRunnerId: runner.id,
        title: 's-unnamed',
        prompt: 'test',
        permissionMode: null,
        actualPermissionMode: null,
      },
    });

    const teamId = randomUUID();
    await db.account.create({
      data: {
        id: teamId,
        kind: 'TEAM',
        plan: 'TEAM',
        name: 'Service Mode Team',
        slug: `svc-mode-${teamId.slice(0, 8)}`,
        members: { create: [{ userId: owner.id, role: 'OWNER' }, { userId: other.id, role: 'MEMBER' }] },
      },
    });
    const teamRunner = await db.runner.create({
      data: { ownerId: teamId, name: 'ws-s4-team', tokenHash: `h-s4-team-${teamId}`, status: 'ONLINE' },
    });
    const teamWorkspace = await db.workspace.create({
      data: { ownerId: teamId, runnerId: teamRunner.id, name: 'ws-s4-team-a', workDir: '/tmp/ws-s4-team' },
    });
    const sTeam = await db.session.create({
      data: {
        ownerId: teamId,
        creatorId: owner.id,
        requestedById: owner.id,
        responsibleId: owner.id,
        workspaceId: teamWorkspace.id,
        assignedRunnerId: teamRunner.id,
        title: 's-team-unnamed',
        prompt: 'test',
        permissionMode: null,
        actualPermissionMode: null,
      },
    });

    try {
      await db.user.update({ where: { id: owner.id }, data: { preferences: { defaultPermissionMode: 'plan' } } });
      await assert.rejects(
        serviceCardInput(prisma, lifecycle, { ownerId: owner.id, runnerId: runner.id, sessionId: sUnnamed.id }, SERVICE_STOP_APPROVAL_TOOL_NAME, { serviceId: modeSvc.id }),
        (e) => errCode(e) === SERVICE_REFUSED_IN_MODE,
      );
      await assert.rejects(
        runnerCtrl.stop(runner as Runner, sUnnamed.id, modeSvc.id, {}),
        (e) => errCode(e) === SERVICE_REFUSED_IN_MODE,
      );

      await db.user.update({ where: { id: owner.id }, data: { preferences: { defaultPermissionMode: 'default' } } });
      await assert.rejects(
        runnerCtrl.stop(runner as Runner, sUnnamed.id, modeSvc.id, {}),
        (e) => errCode(e) === SERVICE_APPROVAL_REQUIRED,
      );
      const stopCardInput = await serviceCardInput(
        prisma,
        lifecycle,
        { ownerId: owner.id, runnerId: runner.id, sessionId: sUnnamed.id },
        SERVICE_STOP_APPROVAL_TOOL_NAME,
        { serviceId: modeSvc.id },
      );
      assert.ok(stopCardInput, 'default mode allows filing a stop card');

      await db.user.update({ where: { id: owner.id }, data: { preferences: { defaultPermissionMode: 'auto' } } });
      assert.equal((await runnerCtrl.stop(runner as Runner, sUnnamed.id, modeSvc.id, {})).state, 'STOPPED');

      await db.user.update({ where: { id: owner.id }, data: { preferences: { defaultPermissionMode: 'plan' } } });
      await db.user.update({ where: { id: other.id }, data: { preferences: { defaultPermissionMode: 'default' } } });
      await assert.rejects(
        serviceCardInput(prisma, lifecycle, { ownerId: teamId, runnerId: teamRunner.id, sessionId: sTeam.id }, SERVICE_CREATE_APPROVAL_TOOL_NAME, modePayload),
        (e) => errCode(e) === SERVICE_REFUSED_IN_MODE,
      );
      await db.session.update({ where: { id: sTeam.id }, data: { responsibleId: other.id } });
      const teamCardInput = await serviceCardInput(
        prisma,
        lifecycle,
        { ownerId: teamId, runnerId: teamRunner.id, sessionId: sTeam.id },
        SERVICE_CREATE_APPROVAL_TOOL_NAME,
        modePayload,
      );
      assert.equal(teamCardInput?.action, 'create');
    } finally {
      await db.user.update({ where: { id: owner.id }, data: { preferences: {} } });
      await db.user.update({ where: { id: other.id }, data: { preferences: {} } });
    }
  });

  await t.test('preview, service and shared links use the actual person or default to .app for a team', async () => {
    await world.sweepNow();
    world.sandbox.preview!.domain = 'orbitd.app';
    await db.user.update({ where: { id: owner.id }, data: { signupSite: 'orbitd.work' } });
    const teamId = randomUUID();
    await db.account.create({
      data: {
        id: teamId, kind: 'TEAM', plan: 'TEAM', name: 'Link Team', slug: `links-${teamId}`,
        members: { create: [{ userId: owner.id, role: 'OWNER' }, { userId: other.id, role: 'MEMBER' }] },
      },
    });
    assert.equal(await db.user.findUnique({ where: { id: teamId } }), null);
    const shareLinks = new ShareLinksService(prisma);

    for (const accountId of [owner.id, teamId]) {
      const personal = accountId === owner.id;
      const caller = { accountId, runnerId: null };
      const box = await world.running(accountId, null);
      const preview = await world.lifecycle.previews.expose({ accountId, sandboxId: box.id, sessionId: null, port: 3000 });
      const service = await control.create(caller, {
        name: 'domain-test',
        purpose: 'Check link domains',
        from: { image: 'postgres:17' },
        command: 'serve --port 8080',
        port: 8080,
        cpu: 0.25,
      });
      const routes = await db.managedSandboxRoute.findMany({
        where: { OR: [{ sandboxId: box.id }, { serviceId: service.id }] },
      });
      const previewRoute = routes.find(({ sandboxId }) => sandboxId === box.id)!;
      const serviceRoute = routes.find(({ serviceId }) => serviceId === service.id)!;
      assert.match(previewRoute.host, /\.orbitd\.app$/);
      assert.match(serviceRoute.host, /\.orbitd\.app$/);
      const url = (host: string, china: boolean) => `https://${china ? host.replace(/\.app$/, '.cn') : host}`;
      assert.equal(preview.url, url(previewRoute.host, personal));
      assert.equal(service.url, url(serviceRoute.host, personal));

      await db.managedSandboxRoute.updateMany({
        where: { id: { in: routes.map(({ id }) => id) } },
        data: { visibility: 'PUBLIC', publicUntil: new Date(Date.now() + 60 * 60_000) },
      });

      for (const actorId of [undefined, owner.id, other.id]) {
        const china = personal || actorId === owner.id;
        const previewViews = await world.lifecycle.previews.viewsOf([box], actorId);
        assert.equal(previewViews.get(box.id)?.[0].url, url(previewRoute.host, china));
        assert.equal((await control.get({ ...caller, actorId }, service.id)).url, url(serviceRoute.host, china));
        const { links } = await shareLinks.list(accountId, ['PREVIEW', 'SERVICE'], actorId);
        const sharedPreview = links.find(({ id }) => id === previewRoute.id);
        const sharedService = links.find(({ id }) => id === serviceRoute.id);
        assert.ok(sharedPreview?.kind === 'PREVIEW' && 'url' in sharedPreview.root);
        assert.ok(sharedService?.kind === 'SERVICE' && 'url' in sharedService.root);
        assert.equal(sharedPreview.root.url, url(previewRoute.host, china));
        assert.equal(sharedService.root.url, url(serviceRoute.host, china));
      }
    }
  });
});
