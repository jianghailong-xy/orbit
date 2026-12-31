/**
 * The owner channel is closed to personal access tokens (docs/personal-access-token-design.md §4,
 * §5), held against the production apiserver — `build/main.js`, the whole AppModule — over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty. What it is held to:
 *
 *   (1) every door in OWNER_INTERACTIVE_ROUTES, a case each: a token holding every scope is
 *       answered 403 OWNER_INTERACTIVE_CREDENTIAL_REQUIRED with requiredAction OPEN_ORBIT, and the
 *       same request with a login is answered by the door itself, as it always was — and where the
 *       door can be stood up for real here, it does its work for the login and nothing for the token;
 *   (2) auth/*, admin/*, admitting a runner and rotating its token, and share links: a token is
 *       answered 403 PAT_FORBIDDEN with the family's reason, and a login reaches the same door;
 *   (3) on routes a token reaches with its scope, the fields that are the account owner's own
 *       decision — PATCH /projects/:id `status` (DONE, CANCELLED and OPEN), `integration` and
 *       `acceptanceCriteriaItems`; POST /projects `integration`; on both of those, the project's
 *       authorization set and coordinator (`automatic`, `coordinatorEnabled`, `maxConcurrentTasks`,
 *       `sessionBudgetPerDay`, `coordinatorAgentId`); POST /wiki/spaces `maintenance`;
 *       PATCH /wiki/spaces/:id `reviewMode` and `maintenance`;
 *       PATCH /sessions/:id/config, POST /sessions/:id/resume and POST /sessions `permissionMode`, to
 *       any value — refuse a token the whole request, 403 OWNER_INTERACTIVE_CREDENTIAL_REQUIRED naming
 *       them, and write nothing it carried; every other field is written for the token, and a session
 *       it opens without a mode opens in the account's default one; and a login writes the owner's
 *       fields as before.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/pat-owner-channel.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { MAIN_CHECKOUT_GIT_CAPABILITY, toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { hashChatTicket } from '../feishu/feishu-chat-route.service';
import { wikiCreateTitle } from '../owner-requests/owner-request';
import { normalizeRepoUrl } from '../wiki/wiki.service';
import { OWNER_INTERACTIVE_ROUTES } from './pat-owner-channel-routes';
import { PAT_FORBIDDEN_REASONS, type PatForbiddenReason } from './pat-scope.decorator';
import { PAT_SCOPES, PatService } from './pat.service';
import { call, startApiserver, type Apiserver, type Reply } from './pat-test-apiserver';
import { WORD_SELECT, wordOf } from '../test-support/session-word';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

/** What a door closed to every token answers one with. */
const REFUSED = (reason: PatForbiddenReason) => ({
  code: reason === 'OWNER_INTERACTIVE' ? 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED' : 'PAT_FORBIDDEN',
  reason,
  requiredAction: 'OPEN_ORBIT',
  message: PAT_FORBIDDEN_REASONS[reason],
});

/** A door, as this spec knocks on it with a token and then with a login. */
interface Door {
  /** `POST /projects/:id/pause`: the route as the census names it. */
  route: string;
  /** The request's path under /api, its parameters filled in. */
  path: string;
  body?: unknown;
  /** The status the door answers a login with. */
  login: number;
  /**
   * The door's work, where it can be stood up for real here: read before the token knocks, after it
   * (unchanged — the token wrote nothing), and after the login (changed — the door did its work).
   */
  observe?: () => Promise<unknown>;
}

/** The deployment the hosted service fixture belongs to: the one SERVICES_ON's lifecycle answers for. */
const SERVICE_DEPLOYMENT = 'owner-channel';

/**
 * Hosted services switched on in the server under test, without a cluster: off, every /services door answers 404
 * before it reads the credential, so a token's refusal could not be seen. The lifecycle is the real one; its
 * Kubernetes clients throw, since no door knocked on here reaches one.
 */
const SERVICES_ON = String.raw`'use strict';
const Module = require('module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (/(^|[\\/])service-sweep(\.js)?$/.test(request) && exported && !exported.__specPatched) {
    exported.__specPatched = true;
    exported.createServiceLifecycle = (prisma) => {
      const { ServiceLifecycle } = require(process.env.SPEC_BUILD_DIR + '/managed-runners/service-lifecycle.js');
      const none = new Proxy({}, { get: (_t, key) => { throw new Error('no cluster in this spec: ' + String(key)); } });
      return new ServiceLifecycle(prisma, none, none, {}, process.env.SPEC_SERVICE_DEPLOYMENT, none, { enabled: true });
    };
  }
  return exported;
};
`;

const methodOf = (route: string) => route.slice(0, route.indexOf(' '));

/** Whether `path` is a path `route` answers: each `:param` one segment, everything else as written. */
function answers(route: string, path: string): boolean {
  const template = route.slice(route.indexOf(' ') + 1);
  const pattern = template.split('/').map((part) => (part.startsWith(':') ? '[^/?]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return new RegExp(`^${pattern.join('/')}(\\?.*)?$`).test(path);
}

test('the owner channel refuses a personal access token door by door and field by field, and answers a login as before', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  const scratch = mkdtempSync(path.join(tmpdir(), 'owner-channel-'));
  const servicesOn = path.join(scratch, 'services-on.cjs');
  writeFileSync(servicesOn, SERVICES_ON);
  t.after(async () => {
    await server?.stop();
    rmSync(scratch, { recursive: true, force: true });
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  // One account — an administrator, so admin/* has a login it answers — with a runner and a workspace.
  const userId = randomUUID();
  const email = `owner-channel-${RUN}-${userId}@personal-access-token.invalid`;
  await db.user.create({ data: { id: userId, email, name: 'Owner', passwordHash: hashPassword('the-first-password'), role: 'ADMIN' } });
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.runner.create({ data: { id: runnerId, ownerId: userId, name: 'a runner', tokenHash: `owner-channel-${runnerId}` } });
  await db.workspace.create({ data: { id: workspaceId, ownerId: userId, runnerId, name: `orbit ${RUN}`, enabled: true } });

  const pats = new PatService(db as unknown as PrismaService);
  const token = (await pats.issue(userId, { name: 'every scope', scopes: [...PAT_SCOPES], expiresInDays: 90, createdVia: 'WEB' })).token;
  const jwtSecret = `owner-channel-${randomUUID()}`;
  const login = await new JwtService({ secret: jwtSecret }).signAsync({ sub: userId, email });
  server = await startApiserver(url, jwtSecret, {
    ORBIT_WIKI: 'on', PROVIDER_SECRET_KEY: `owner-channel-secrets-${RUN}`,
    NODE_OPTIONS: `--require ${servicesOn}`, SPEC_BUILD_DIR: path.resolve(__dirname, '..'), SPEC_SERVICE_DEPLOYMENT: SERVICE_DEPLOYMENT,
    // It would end the holds the doors below are knocked on with: no landing stands behind them.
    ORBIT_DISABLE_LANDING_REAPER: '1',
  });
  const api = (method: string, path: string, bearer: string, body?: unknown): Promise<Reply> =>
    call(server!, method, `/api${path}`, bearer, body);
  const ok = (reply: Reply, what: string) => {
    assert.ok(reply.status >= 200 && reply.status < 300, `${what} answered ${reply.status}: ${reply.text}`);
    return reply;
  };
  /** An id that names no row. */
  const nobody = () => randomUUID();

  // ── What the doors are knocked on: rows made through the owner's own doors, with a login ──────

  const criterion = { text: 'every owner door refuses a token', verificationMethod: 'a spec per door' };
  const project = async (title: string): Promise<string> =>
    toUuid(ok(await api('POST', '/projects', login, { title, acceptanceCriteriaItems: [criterion] }), `creating ${title}`).json.id);
  const digestOf = async (projectId: string): Promise<string> =>
    ok(await api('GET', `/projects/${projectId}/acceptance/confirmation`, login), 'reading the standard set').json.currentVersion.digest;
  const projectRow = (projectId: string) => db.project.findUniqueOrThrow({ where: { id: projectId } });

  const anyProject = await project('knocked on');
  const toConfirm = await project('to confirm');
  const toStart = await project('to start');
  const toPause = await project('to pause and resume');
  const toFinish = await project('to record done');
  const startBody = async (projectId: string) => ({
    criteriaDigest: await digestOf(projectId),
    line: 'MAIN',
    maxConcurrentTasks: 2,
    mergeCheckCommand: null,
  });
  // Every project is Automatic, and a start opens its coordinator: these have somewhere to open one.
  await db.project.updateMany({
    where: { id: { in: [toStart, toPause, toFinish] } }, data: { coordinatorWorkspaceId: workspaceId },
  });
  for (const started of [toPause, toFinish]) {
    ok(await api('POST', `/projects/${started}/start`, login, await startBody(started)), 'starting a project');
  }
  const spaceId = toUuid(ok(await api('POST', '/wiki/spaces', login, { title: `space ${RUN}` }), 'creating a wiki space').json.id);
  const sessionId = toUuid(
    ok(await api('POST', '/sessions', login, { prompt: 'knocked on', workspaceId }), 'creating a session').json.id,
  );

  // Real SECRET cards on this runner: submit, cancel an undelivered grant, and revoke a delivered one.
  await db.session.update({ where: { id: sessionId }, data: { assignedRunnerId: runnerId } });
  const secretRequest = async () => (await db.ownerRequest.create({
    data: {
      ownerId: userId, askedBySessionId: sessionId, kind: 'SECRET', title: 'API key', why: 'the session needs a key',
      secretSpec: { name: 'API key', runnerId, envVar: 'OWNER_CHANNEL_KEY' },
    },
  })).id;
  const secretToSubmit = await secretRequest();
  const secretToCancel = await secretRequest();
  const secretToRevoke = await secretRequest();
  const secretToRevokeByGrant = await secretRequest();
  for (const requestId of [secretToCancel, secretToRevoke, secretToRevokeByGrant]) {
    ok(await api('POST', `/owner-requests/${requestId}/secret`, login, { value: 'fixture-key' }), 'preparing a secret grant');
  }
  await db.ownerRequestSecret.updateMany({ where: { requestId: secretToRevoke }, data: { state: 'ACTIVE', deliveredAt: new Date() } });
  await db.ownerRequestSecret.updateMany({ where: { requestId: secretToRevokeByGrant }, data: { state: 'ACTIVE', deliveredAt: new Date() } });
  const grantToRevoke = (await db.ownerRequestSecret.findFirstOrThrow({ where: { requestId: secretToRevokeByGrant } })).id;
  const grantRow = (requestId: string) => db.ownerRequestSecret.findFirst({ where: { requestId } });
  const savedSecret = await db.accountSecret.create({ data: { ownerId: userId, label: 'door fixture', valueEnc: 'to be replaced' } });
  const savedRow = () => db.accountSecret.findUnique({ where: { id: savedSecret.id } });

  // A real WIKI_CREATE card (docs/wiki-explicit-creation-design.md §3.6): filed from a session in a workspace on a
  // repository with no wiki, so the Create wiki door makes that wiki and settles the card.
  const wikiRepoUrl = `https://github.com/owner-channel/wiki-${RUN}`;
  const wikiRepoUrlNorm = normalizeRepoUrl(wikiRepoUrl)!;
  const wikiWorkspaceId = randomUUID();
  await db.workspace.create({ data: { id: wikiWorkspaceId, ownerId: userId, runnerId, name: `wiki ${RUN}`, enabled: true, repoUrl: wikiRepoUrl } });
  const wikiSessionId = toUuid(
    ok(await api('POST', '/sessions', login, { prompt: 'asks for a wiki', workspaceId: wikiWorkspaceId }), 'creating a session on the repository').json.id,
  );
  const wikiToCreate = (await db.ownerRequest.create({
    data: {
      ownerId: userId, askedBySessionId: wikiSessionId, kind: 'WIKI_CREATE', title: wikiCreateTitle(wikiRepoUrlNorm),
      why: 'the session needs a wiki', repoUrlNorm: wikiRepoUrlNorm, workspaceId: wikiWorkspaceId,
    },
  })).id;
  const wikiCreated = async () => ({
    state: (await db.ownerRequest.findUniqueOrThrow({ where: { id: wikiToCreate } })).state,
    spaces: await db.wikiSpace.count({ where: { ownerId: userId, repoUrlNorm: wikiRepoUrlNorm, deletedAt: null } }),
  });

  // A real SETTINGS_CHANGE card (docs/settings-from-conversation-design.md §5.2): Save changes writes the account's theme
  // and settles the card.
  const settingsToApply = (await db.ownerRequest.create({
    data: {
      ownerId: userId, askedBySessionId: sessionId, kind: 'SETTINGS_CHANGE', title: 'Change 1 setting?',
      why: 'the person asked for a dark theme', payload: { changes: [{ key: 'theme', from: 'system', to: 'dark', tier: 1 }] },
    },
  })).id;
  const settingsApplied = async () => ({
    state: (await db.ownerRequest.findUniqueOrThrow({ where: { id: settingsToApply } })).state,
    preferences: (await db.user.findUniqueOrThrow({ where: { id: userId } })).preferences,
  });

  // A Feishu app of the account's (switched off, so nothing connects it) with a group waiting on a live ticket, and two
  // groups connected: the three group doors (docs/feishu-bot-design.md §8.1) stood up for real.
  const feishuAppId = `cli_owner_channel_${RUN}`;
  await db.feishuApp.create({
    data: { ownerId: userId, platform: 'FEISHU', appId: feishuAppId, appSecretEnc: 'owner:channel:not-a-secret', enabled: false, ownerOpenId: 'ou_owner' },
  });
  const chatTicket = `owner-channel-ticket-${RUN}`;
  const pendingChat = await db.feishuChatRoute.create({
    data: {
      ownerId: userId, appId: feishuAppId, chatId: `oc_pending_${RUN}`,
      ticketHash: hashChatTicket(chatTicket), ticketOpenId: 'ou_owner', ticketEventId: `ev-${RUN}`, ticketExpiresAt: new Date(Date.now() + 30 * 60_000),
    },
  });
  const connectedChat = async (chat: string) => (await db.feishuChatRoute.create({
    data: { ownerId: userId, appId: feishuAppId, chatId: `oc_${chat}_${RUN}`, workspaceId, permissionMode: 'default', enabled: true, confirmedAt: new Date() },
  })).id;
  const chatToChange = await connectedChat('to-change');
  const chatToRemove = await connectedChat('to-remove');
  const chatRow = (id: string) => db.feishuChatRoute.findUnique({ where: { id } });
  // The same of a DingTalk app (docs/design/dingtalk-bot.md §5).
  // On, so that its setup door answers what it says of the runner rather than of the switch.
  await db.dingTalkDeploymentSetting.create({ data: { id: 1, allowed: true } });
  const dingtalkApp = await db.dingTalkApp.create({
    data: { ownerId: userId, clientId: `ding-owner-channel-${RUN}`, clientSecretEnc: 'owner:channel:not-a-secret', enabled: false, ownerStaffId: 'staff-owner', ownerCorpId: 'corp-1' },
  });
  const dingtalkChat = async (chat: string, data: Record<string, unknown> = { workspaceId, permissionMode: 'default', enabled: true, confirmedAt: new Date() }) =>
    (await db.dingTalkChatRoute.create({ data: { appId: dingtalkApp.id, conversationId: `cid-${chat}-${RUN}`, ...data } })).id;
  const pendingDingtalk = await dingtalkChat('pending', {
    ticketHash: hashChatTicket(chatTicket), ticketStaffId: 'staff-owner', ticketExpiresAt: new Date(Date.now() + 30 * 60_000),
  });
  const dingtalkToChange = await dingtalkChat('to-change');
  const dingtalkToRemove = await dingtalkChat('to-remove');
  const dingtalkRow = (id: string) => db.dingTalkChatRoute.findUnique({ where: { id } });

  // A hosted service of the account's (docs/cloud-services-design.md §5.2, §6), stopped so that no sweep acts on it: public
  // now, with one secret to delete.
  const service = await db.managedService.create({
    data: {
      accountId: userId, deploymentId: SERVICE_DEPLOYMENT, name: `service ${RUN}`, pvcName: `svc-${randomUUID()}`, state: 'STOPPED',
      sourceKind: 'IMAGE', imageRef: 'registry.invalid/web:latest', command: 'node server.js', port: 8080, cpu: 250, memoryMiB: 1024, diskGiB: 4,
      routes: { create: { port: 8080, host: `svc-${RUN}.preview.invalid`, visibility: 'PUBLIC', publicUntil: new Date(Date.now() + 60 * 60_000) } },
      releases: { create: { sequence: 1, sourceKind: 'IMAGE', command: 'node server.js', port: 8080 } },
      secrets: { create: { ownerId: userId, name: 'TO_DELETE', valueEnc: 'not:a:secret' } },
    },
  });
  const serviceSecret = (name: string) => db.managedServiceSecret.findUnique({ where: { serviceId_component_name: { serviceId: service.id, component: 'web', name } } });

  // Two other accounts: one to invite through the guest door, one already invited for the remove door to take out.
  const guestEmail = `owner-channel-guest-${RUN}@personal-access-token.invalid`;
  await db.user.create({ data: { email: guestEmail, name: 'Invited' } });
  const guestToRemove = (await db.user.create({
    data: { email: `owner-channel-removed-${RUN}@personal-access-token.invalid`, name: 'Removed' },
  })).id;
  await db.sessionGuest.create({ data: { sessionId, ownerId: userId, userId: guestToRemove } });

  // ── (1) the owner channel, door by door ────────────────────────────────────────────────────

  // Scheduled tasks' create cards (docs/scheduled-tasks-design.md §4, §8.1), as a session's schedule_create leaves them.
  const scheduleCard = async () => (await db.scheduleChangeRequest.create({
    data: {
      ownerId: userId, kind: 'CREATE', askedBy: 'SESSION', askedBySessionId: sessionId,
      proposed: {
        workspaceId, intent: 'check it daily', title: 'Owner channel check', prompt: 'check it', readBack: null,
        rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: 'CHECK_ONLY',
        startAt: null, endAt: null, baseline: null,
      },
      envelopeAsked: { workspaceId, accessLevel: 'CHECK_ONLY', runsPerWeek: 7 },
    },
  })).id;
  const cardToAllow = await scheduleCard();
  const cardToDecline = await scheduleCard();
  const cardForASession = await scheduleCard();
  const cardState = async (id: string) => (await db.scheduleChangeRequest.findUniqueOrThrow({ where: { id } })).state;

  /** A hold of a landing nothing runs for, on a branch of its own. */
  const hold = async (state: 'REQUESTED' | 'HELD') => {
    const [candidateId, now] = [nobody(), new Date()];
    return (await db.landingHold.create({ data: {
      ownerId: userId, repoKey: `https://git.invalid/${candidateId}`, branchRef: 'refs/heads/main', projectId: anyProject,
      rootCandidateId: candidateId, candidateId, state, requestedAt: now,
      requestFacts: { checkMinutes: 60, movesDuringChecks: 2, movesLast24Hours: 5, defaultLimitMinutes: 90, maxLimitMinutes: 180 },
      ...(state === 'HELD' ? { approvedAt: now, approvedById: userId, limitMinutes: 90, takingAt: now, heldAt: now, expiresAt: new Date(now.getTime() + 90 * 60_000) } : {}),
    } })).id;
  };

  const doors: Door[] = [
    {
      route: 'POST /owner-requests/:id/secret', path: `/owner-requests/${secretToSubmit}/secret`,
      body: { value: 'submitted-key', saveAs: 'submitted key' }, login: 200,
      observe: async () => ({ grant: await grantRow(secretToSubmit), saved: await db.accountSecret.findUnique({ where: { ownerId_label: { ownerId: userId, label: 'submitted key' } } }) }),
    },
    {
      route: 'POST /owner-requests/:id/secret/cancel', path: `/owner-requests/${secretToCancel}/secret/cancel`,
      login: 200, observe: () => grantRow(secretToCancel),
    },
    {
      route: 'POST /owner-requests/:id/secret/revoke', path: `/owner-requests/${secretToRevoke}/secret/revoke`,
      login: 200, observe: () => grantRow(secretToRevoke),
    },
    {
      route: 'POST /owner-requests/:id/create-wiki', path: `/owner-requests/${wikiToCreate}/create-wiki`,
      login: 200, observe: wikiCreated,
    },
    {
      route: 'POST /owner-requests/:id/apply-settings', path: `/owner-requests/${settingsToApply}/apply-settings`,
      login: 200, observe: settingsApplied,
    },
    // The owner's Reopen on a PROJECT_REOPEN card; project-reopen-request.pg.spec.ts (5) presses it for real.
    { route: 'POST /owner-requests/:id/reopen-project', path: `/owner-requests/${nobody()}/reopen-project`, login: 404 },
    { route: 'POST /owner-requests/:id/confirm-public-preview', path: `/owner-requests/${nobody()}/confirm-public-preview`, login: 404 },
    // The owner's Confirm on a LANDING_POLICY_CHANGE card; project-landing-policy.pg.spec.ts presses it for real.
    { route: 'POST /owner-requests/:id/apply-landing-policy', path: `/owner-requests/${nobody()}/apply-landing-policy`, login: 404 },
    // The guide's machine checks; help-ask-probes.pg.spec.ts presses each for real, with a token and for a session.
    {
      route: 'POST /help/ask/:id/checks', path: `/help/ask/${nobody()}/checks`,
      body: { machineId: nobody(), probes: [{ name: 'runner-log' }] }, login: 404,
    },
    { route: 'POST /help/ask/:id/checks/:checkId/send', path: `/help/ask/${nobody()}/checks/${nobody()}/send`, login: 404 },
    { route: 'POST /help/ask/:id/checks/:checkId/discard', path: `/help/ask/${nobody()}/checks/${nobody()}/discard`, login: 404 },
    { route: 'POST /help/ask/:id/actions/:actionId/approve', path: `/help/ask/${nobody()}/actions/${nobody()}/approve`, login: 404 },
    { route: 'POST /help/ask/:id/actions/:actionId/dismiss', path: `/help/ask/${nobody()}/actions/${nobody()}/dismiss`, login: 404 },
    // Send feedback; help-ask-feedback.pg.spec.ts presses it for real, with a token and for a session.
    {
      route: 'POST /help/ask/:id/feedback/:feedbackId', path: `/help/ask/${nobody()}/feedback/${nobody()}`,
      body: { feedback: 'bug', title: 'x', report: 'x', includePage: false }, login: 404,
    },
    // The sender's own unread mark; help-ask-feedback.pg.spec.ts reads updates for real.
    { route: 'POST /help/ask/:id/feedback/:feedbackId/updates/:updateId/read', path: `/help/ask/${nobody()}/feedback/${nobody()}/updates/${nobody()}/read`, login: 404 },
    // Orbit models are off here, so the door itself answers a login 404; orbit-models-credit.pg.spec.ts accepts it for real.
    { route: 'POST /orbit-models/credit', path: '/orbit-models/credit', login: 404 },
    { route: 'POST /help/ask/:id/feedback/:feedbackId/replies', path: `/help/ask/${nobody()}/feedback/${nobody()}/replies`, body: { note: 'x' }, login: 404 },
    { route: 'POST /help/ask/:id/replies/:replyId', path: `/help/ask/${nobody()}/replies/${nobody()}`, body: { note: 'x', feedbackId: nobody() }, login: 404 },
    { route: 'GET /account-secrets', path: '/account-secrets', login: 200 },
    { route: 'GET /account-secrets/grants', path: '/account-secrets/grants?removed=30d', login: 200 },
    {
      route: 'POST /account-secrets/grants/:id/revoke', path: `/account-secrets/grants/${grantToRevoke}/revoke`,
      login: 204, observe: () => grantRow(secretToRevokeByGrant),
    },
    {
      route: 'POST /account-secrets', path: '/account-secrets',
      body: { label: 'added key', value: 'added-key-value' }, login: 201,
      observe: () => db.accountSecret.findUnique({ where: { ownerId_label: { ownerId: userId, label: 'added key' } } }),
    },
    {
      route: 'PUT /account-secrets/:id', path: `/account-secrets/${savedSecret.id}`,
      body: { value: 'replacement-key' }, login: 204, observe: savedRow,
    },
    {
      route: 'DELETE /account-secrets/:id', path: `/account-secrets/${savedSecret.id}`,
      login: 204, observe: savedRow,
    },
    { route: 'POST /tasks/:taskId/owner-confirmation', path: `/tasks/${nobody()}/owner-confirmation`, body: { decision: 'CONFIRM' }, login: 404 },
    {
      route: 'POST /tasks/:taskId/evidence/decision',
      path: `/tasks/${nobody()}/evidence/decision`,
      body: { decision: 'CONFIRM', evidenceRevision: '1', decidingSessionId: nobody() },
      login: 404,
    },
    { route: 'POST /tasks/:taskId/evidence/:revision/restart', path: `/tasks/${nobody()}/evidence/1/restart`, body: {}, login: 404 },
    // A missing route is the same 404 to a login as a foreign one; preview-auth.pg.spec.ts redeems a real grant.
    { route: 'POST /previews/grant', path: '/previews/grant', body: { host: 'missing.preview.invalid' }, login: 404 },
    {
      route: 'POST /sessions/:id/approvals/:approvalId/decision',
      path: `/sessions/${sessionId}/approvals/${nobody()}/decision`,
      body: { behavior: 'allow' },
      login: 404,
    },
    { route: 'GET /account/approvals', path: '/account/approvals', login: 200 },
    { route: 'POST /account/approvals/:approvalId/decision', path: `/account/approvals/${nobody()}/decision`, body: { behavior: 'allow' }, login: 404 },
    // Session guests (docs/session-guests-design.md §3): the People list, inviting by email, removing.
    // Run now: this session's runner never beat, so the door itself refuses the login, 409 RUN_NOW_REFUSED (a free slot
    // would not start it); queued-run-now.pg.spec.ts presses it for real.
    { route: 'POST /sessions/:id/run-now', path: `/sessions/${sessionId}/run-now`, login: 409 },
    // Start anyway: no runner is below its Keep Free floor here, so the door itself refuses the login, 409 START_ANYWAY_REFUSED.
    { route: 'POST /sessions/:id/start-anyway', path: `/sessions/${sessionId}/start-anyway`, login: 409 },
    { route: 'GET /sessions/:id/guests', path: `/sessions/${sessionId}/guests`, login: 200 },
    { route: 'GET /sessions/:id/guests/suggestions', path: `/sessions/${sessionId}/guests/suggestions`, login: 200 },
    {
      route: 'POST /sessions/:id/guests', path: `/sessions/${sessionId}/guests`,
      body: { email: guestEmail }, login: 201,
      observe: () => db.sessionGuest.count({ where: { sessionId, removedAt: null } }),
    },
    {
      route: 'DELETE /sessions/:id/guests/:userId', path: `/sessions/${sessionId}/guests/${guestToRemove}`,
      login: 200,
      observe: () => db.sessionGuest.count({ where: { sessionId, userId: guestToRemove, removedAt: null } }),
    },
    {
      route: 'POST /projects/:id/acceptance/confirmation',
      path: `/projects/${toConfirm}/acceptance/confirmation`,
      body: { criteriaDigest: await digestOf(toConfirm) },
      login: 201,
      observe: () => db.projectStandardSetConfirmation.count({ where: { projectId: toConfirm } }),
    },
    {
      route: 'POST /projects/:id/acceptance/criteria-decisions/:intentId',
      path: `/projects/${anyProject}/acceptance/criteria-decisions/${nobody()}`,
      body: { commitToken: randomUUID(), decision: 'APPROVE', baseSeal: '0'.repeat(64) },
      login: 404,
    },
    ...(['confirm', 'decline', 'cancel'] as const).map((press) => ({
      route: `POST /projects/:projectId/promotions/:promotionId/${press}`,
      path: `/projects/${anyProject}/promotions/${nobody()}/${press}`,
      body: {},
      login: 404,
    })),
    {
      route: 'POST /projects/:id/handoffs/:handoffId/decision',
      path: `/projects/${anyProject}/handoffs/${nobody()}/decision`,
      body: { decision: 'APPROVE' },
      login: 404,
    },
    {
      route: 'POST /sessions/:id/task-moves/decision',
      path: `/sessions/${nobody()}/task-moves/decision`,
      body: { decision: 'APPROVE', moves: [{ handoffId: nobody(), crossingKey: 'a'.repeat(64) }] },
      login: 404,
    },
    {
      route: 'POST /projects/:id/start',
      path: `/projects/${toStart}/start`,
      body: await startBody(toStart),
      login: 201,
      observe: async () => (await projectRow(toStart)).startedAt,
    },
    {
      route: 'POST /projects/:id/done',
      path: `/projects/${toFinish}/done`,
      body: { criteriaDigest: await digestOf(toFinish), acceptedGaps: [] },
      login: 201,
      observe: async () => (await projectRow(toFinish)).status,
    },
    {
      route: 'POST /projects/:id/pause',
      path: `/projects/${toPause}/pause`,
      login: 201,
      observe: async () => (await projectRow(toPause)).pausedAt,
    },
    {
      route: 'POST /projects/:id/resume',
      path: `/projects/${toPause}/resume`,
      login: 201,
      observe: async () => (await projectRow(toPause)).pausedAt,
    },
    // A criterion the project does not state: a login is answered 404, and nothing moves.
    {
      route: 'POST /projects/:id/criteria/:criterionKey/move',
      path: `/projects/${anyProject}/criteria/${nobody()}/move`,
      body: { newProject: { title: 'a follow-up' } },
      login: 404,
    },
    // The project is OPEN, so a login is answered by the door's own refusal: PROJECT_STILL_OPEN.
    {
      route: 'POST /projects/:id/sessions/complete',
      path: `/projects/${anyProject}/sessions/complete`,
      login: 409,
    },
    {
      route: 'POST /projects/:id/done-requests/:itemId/decline',
      path: `/projects/${anyProject}/done-requests/${nobody()}/decline`,
      body: { note: 'not yet' },
      login: 409,
    },
    {
      route: 'POST /projects/:id/done/decline',
      path: `/projects/${anyProject}/done/decline`,
      body: { requestId: nobody(), note: 'not yet' },
      login: 409,
    },
    // The owner's DONE readiness read (a324f2397): what Record as done would be weighed against.
    { route: 'GET /projects/:id/done-check', path: `/projects/${anyProject}/done-check`, login: 200 },
    {
      route: 'GET /projects/:id/acceptance/criteria-decisions/pending',
      path: `/projects/${anyProject}/acceptance/criteria-decisions/pending`,
      login: 200,
    },
    { route: 'POST /projects/:id/fuse/:episodeId/resume', path: `/projects/${anyProject}/fuse/${nobody()}/resume`, body: {}, login: 404 },
    {
      route: 'POST /projects/:id/open-items/:itemId/answer',
      path: `/projects/${anyProject}/open-items/${nobody()}/answer`,
      body: { text: 'yes' },
      login: 404,
    },
    {
      route: 'POST /projects/:id/open-items/:itemId/resolve',
      path: `/projects/${anyProject}/open-items/${nobody()}/resolve`,
      body: { note: 'handled' },
      login: 404,
    },
    {
      route: 'POST /projects/:id/open-items/:itemId/accept',
      path: `/projects/${anyProject}/open-items/${nobody()}/accept`,
      login: 404,
    },
    {
      route: 'PATCH /projects/:id/integration',
      path: `/projects/${anyProject}/integration`,
      body: { exceptionEscalationSeconds: 900 },
      login: 200,
      observe: async () => (await projectRow(anyProject)).exceptionEscalationSeconds,
    },
    {
      route: 'PATCH /projects/:id/landing-policy',
      path: `/projects/${anyProject}/landing-policy`,
      body: { authority: 'ASK_OWNER', policyText: 'Run targeted unit tests before landing.' },
      login: 200,
      observe: async () => db.projectLandingPolicy.findUnique({ where: { projectId: anyProject } }),
    },
    // Agent-First Landing §7.1, §9.3: owner-interactive landing candidate approve/decline/clear-injection/cancel doors.
    {
      route: 'POST /projects/:id/landings/:candidateId/approve',
      path: `/projects/${anyProject}/landings/${nobody()}/approve`,
      body: { candidateTreeSha: 'a'.repeat(40), policyRevision: 1 },
      login: 404,
    },
    {
      route: 'POST /projects/:id/landings/:candidateId/decline',
      path: `/projects/${anyProject}/landings/${nobody()}/decline`,
      login: 404,
    },
    {
      route: 'POST /projects/:id/landings/:candidateId/clear-injection',
      path: `/projects/${anyProject}/landings/${nobody()}/clear-injection`,
      login: 404,
    },
    {
      route: 'POST /projects/:id/landings/:candidateId/cancel',
      path: `/projects/${anyProject}/landings/${nobody()}/cancel`,
      login: 404,
    },
    // Hold main (docs/landing-hold-design.md §5). Holds are switched off in this server, so nothing starts; what a login's
    // start and approval write is landing-hold-access.pg.spec.ts's.
    {
      route: 'POST /projects/:id/landings/:candidateId/hold',
      path: `/projects/${anyProject}/landings/${nobody()}/hold`,
      body: { limitMinutes: 60 },
      login: 404,
    },
    {
      route: 'POST /landing-holds/:id/approve',
      path: `/landing-holds/${await hold('REQUESTED')}/approve`,
      body: { limitMinutes: 60 },
      login: 409,
    },
    {
      // Its repository is not switched on, which a login is told once it is let through.
      route: 'POST /landing-holds/:id/merge-first',
      path: `/landing-holds/${await hold('HELD')}/merge-first`,
      body: { kind: 'SESSION_MERGE', id: sessionId },
      login: 409,
    },
    ...(await Promise.all((['decline', 'extend', 'release'] as const).map(async (verb): Promise<Door> => {
      const id = await hold(verb === 'decline' ? 'REQUESTED' : 'HELD');
      return {
        route: `POST /landing-holds/:id/${verb}`,
        path: `/landing-holds/${id}/${verb}`,
        login: 200,
        observe: () => db.landingHold.findUniqueOrThrow({ where: { id } }),
      };
    }))),
    // The two doors that take work off the line without retrying it (§2.2 J-T8, J-T10). The ids
    // name nothing, so a login is answered not-found — the point held here is that the token is
    // refused before either door is reached.
    {
      route: 'POST /projects/:id/integration/jobs/:jobId/abandon',
      path: `/projects/${anyProject}/integration/jobs/${nobody()}/abandon`,
      login: 404,
    },
    {
      route: 'POST /projects/:id/tasks/:taskId/integration/stop',
      path: `/projects/${anyProject}/tasks/${nobody()}/integration/stop`,
      login: 404,
    },
    // §10.8's "look again": the project has no repository bound, so a login is answered that there is
    // no line to look at — the door itself, reached.
    {
      route: 'POST /projects/:id/integration/observe',
      path: `/projects/${anyProject}/integration/observe`,
      body: { reason: 'the census' },
      login: 409,
    },
    { route: 'POST /wiki/entries/:id/reject', path: `/wiki/entries/${nobody()}/reject`, body: { reason: 'not_true' }, login: 404 },
    { route: 'POST /wiki/entries/:id/confirm', path: `/wiki/entries/${nobody()}/confirm`, login: 404 },
    {
      route: 'POST /wiki/changesets/:id/decide',
      path: `/wiki/changesets/${nobody()}/decide`,
      body: { decisions: [{ opId: nobody(), action: 'accept' }] },
      login: 404,
    },
    { route: 'POST /wiki/changesets/:id/revert', path: `/wiki/changesets/${nobody()}/revert`, login: 404 },
    { route: 'POST /wiki/spaces/:id/verifications/reopen', path: `/wiki/spaces/${spaceId}/verifications/reopen`, login: 200 },
    {
      route: 'POST /wiki/spaces/:id/workspaces',
      path: `/wiki/spaces/${spaceId}/workspaces`,
      body: { workspaceId },
      login: 200,
      observe: () => db.wikiSpaceWorkspace.count({ where: { workspaceId, spaceId, leftOutAt: null } }),
    },
    {
      route: 'DELETE /wiki/spaces/:id/workspaces/:workspaceId',
      path: `/wiki/spaces/${spaceId}/workspaces/${workspaceId}`,
      login: 200,
      observe: () => db.wikiSpaceWorkspace.count({ where: { workspaceId, spaceId, leftOutAt: null } }),
    },
    // The maintenance settings' probe and run now of a space nobody has: the plain 404, nothing asked, nothing made.
    { route: 'POST /wiki/spaces/:id/maintenance/probe', path: `/wiki/spaces/${nobody()}/maintenance/probe`, body: { workspaceId }, login: 404 },
    { route: 'POST /wiki/spaces/:id/maintenance/run', path: `/wiki/spaces/${nobody()}/maintenance/run`, body: {}, login: 404 },
    // A space nobody has: a login that got past the door would move the wiki the cases around it read to Trash.
    { route: 'DELETE /wiki/spaces/:id', path: `/wiki/spaces/${nobody()}`, login: 404 },
    // The Trash (contract `space.trash`): a restore of the wiki in use answers it as it is; a permanent delete of a wiki
    // nobody has is the 404; the Trash's list is the owner's too.
    { route: 'POST /wiki/spaces/:id/restore', path: `/wiki/spaces/${spaceId}/restore`, login: 200 },
    { route: 'DELETE /wiki/spaces/:id/purge', path: `/wiki/spaces/${nobody()}/purge`, login: 404 },
    { route: 'GET /wiki/trash', path: '/wiki/trash', login: 200 },
    { route: 'GET /wiki/changesets/:id', path: `/wiki/changesets/${nobody()}`, login: 404 },
    { route: 'GET /wiki/spaces/:id/plan', path: `/wiki/spaces/${spaceId}/plan`, login: 200 },
    { route: 'GET /wiki/spaces/:id/plan/versions', path: `/wiki/spaces/${spaceId}/plan/versions`, login: 200 },
    { route: 'GET /wiki/spaces/:id/plan/versions/:version', path: `/wiki/spaces/${spaceId}/plan/versions/1`, login: 404 },
    { route: 'POST /wiki/spaces/:id/plan/edits', path: `/wiki/spaces/${spaceId}/plan/edits`, body: {}, login: 422 },
    { route: 'POST /wiki/spaces/:id/plan/versions/:version/confirm', path: `/wiki/spaces/${spaceId}/plan/versions/1/confirm`, body: {}, login: 404 },
    { route: 'POST /wiki/spaces/:id/plan/redraft', path: `/wiki/spaces/${spaceId}/plan/redraft`, body: {}, login: 200 },
    // The space has no version 1 (its read above is a 404): the door answers a login 404, no such version of the plan.
    { route: 'POST /wiki/spaces/:id/plan/versions/:version/build', path: `/wiki/spaces/${spaceId}/plan/versions/1/build`, body: {}, login: 404 },
    { route: 'POST /wiki/plan-proposals/:id/decide', path: `/wiki/plan-proposals/${nobody()}/decide`, body: { action: 'reject' }, login: 404 },
    // A version that names nothing: the login is answered the door's 404 for another owner's version, or none.
    { route: 'POST /wiki/doc-versions/:id/restore', path: `/wiki/doc-versions/${nobody()}/restore`, login: 404 },
    // A chat that says nothing is not made: the door answers a login 400, content is the owner's first message.
    { route: 'POST /wiki/spaces/:id/chats', path: `/wiki/spaces/${spaceId}/chats`, body: {}, login: 400 },
    // A Drive chat that says nothing is not made: the door answers a login 400, text is the owner's first message.
    { route: 'POST /drive/chats', path: '/drive/chats', body: {}, login: 400 },
    { route: 'POST /documents/chats', path: '/documents/chats', body: {}, login: 400 },
    // A sync that names nothing: the login is answered the door's 404.
    { route: 'POST /drive/syncs/:id/fix', path: `/drive/syncs/${nobody()}/fix`, body: {}, login: 404 },
    { route: 'POST /documents/syncs/:id/fix', path: `/documents/syncs/${nobody()}/fix`, body: {}, login: 404 },
    // A Drive chat's presses on a chat that is none: the login is answered the door's 404.
    ...['drive', 'documents'].flatMap((prefix) => [
      { route: `POST /${prefix}/chats/:sessionId/groups/:groupId/undo`, path: `/${prefix}/chats/${nobody()}/groups/${nobody()}/undo`, login: 404 },
      { route: `POST /${prefix}/chats/:sessionId/groups/:groupId/apply`, path: `/${prefix}/chats/${nobody()}/groups/${nobody()}/apply`, login: 404 },
      {
        route: `POST /${prefix}/chats/:sessionId/questions/:questionId`, path: `/${prefix}/chats/${nobody()}/questions/${nobody()}`,
        body: { choice: 'KEEP_BOTH' }, login: 404,
      },
    ]),
    // A card that names nothing: the login is answered the door's 404 for another owner's card, or none — an Edit with no
    // ops is refused for its shape first, before any card is read.
    { route: 'POST /wiki/chat-drafts/:id/apply', path: `/wiki/chat-drafts/${nobody()}/apply`, login: 404 },
    { route: 'POST /wiki/chat-drafts/:id/check', path: `/wiki/chat-drafts/${nobody()}/check`, body: { dropped: [] }, login: 404 },
    { route: 'POST /wiki/chat-drafts/:id/edit', path: `/wiki/chat-drafts/${nobody()}/edit`, body: {}, login: 400 },
    { route: 'POST /wiki/chat-drafts/:id/discard', path: `/wiki/chat-drafts/${nobody()}/discard`, login: 404 },
    { route: 'POST /wiki/chat-drafts/:id/undo', path: `/wiki/chat-drafts/${nobody()}/undo`, login: 404 },
    { route: 'POST /wiki/chat-drafts/:id/retry', path: `/wiki/chat-drafts/${nobody()}/retry`, login: 404 },
    { route: 'POST /wiki/chat-drafts/:id/seen', path: `/wiki/chat-drafts/${nobody()}/seen`, login: 404 },
    // Connecting a Feishu group with a live ticket, changing a connected one, removing one.
    {
      route: 'POST /integrations/feishu/chats/confirm',
      path: '/integrations/feishu/chats/confirm',
      body: { ticket: chatTicket, workspaceId, permissionMode: 'acceptEdits', allowedOpenIds: ['ou_member'], maxConcurrentSessions: 3, sessionsPerDay: 7 },
      login: 201,
      observe: async () => (await chatRow(pendingChat.id))?.confirmedAt ?? null,
    },
    {
      route: 'PATCH /integrations/feishu/chats/:id',
      path: `/integrations/feishu/chats/${chatToChange}`,
      body: { maxConcurrentSessions: 5 },
      login: 200,
      observe: async () => (await chatRow(chatToChange))?.maxConcurrentSessions,
    },
    {
      route: 'DELETE /integrations/feishu/chats/:id',
      path: `/integrations/feishu/chats/${chatToRemove}`,
      login: 200,
      observe: async () => (await chatRow(chatToRemove)) !== null,
    },
    // And a DingTalk group.
    {
      route: 'POST /integrations/dingtalk/chats/confirm',
      path: '/integrations/dingtalk/chats/confirm',
      body: { ticket: chatTicket, workspaceId, permissionMode: 'acceptEdits', allowedStaffIds: ['staff-member'], maxConcurrentSessions: 3, sessionsPerDay: 7 },
      login: 201,
      observe: async () => (await dingtalkRow(pendingDingtalk))?.confirmedAt ?? null,
    },
    {
      route: 'PATCH /integrations/dingtalk/chats/:id',
      path: `/integrations/dingtalk/chats/${dingtalkToChange}`,
      body: { maxConcurrentSessions: 5 },
      login: 200,
      observe: async () => (await dingtalkRow(dingtalkToChange))?.maxConcurrentSessions,
    },
    {
      route: 'DELETE /integrations/dingtalk/chats/:id',
      path: `/integrations/dingtalk/chats/${dingtalkToRemove}`,
      login: 200,
      // Removing a group keeps its row, no longer confirmed, so that the next mention does not open it again.
      observe: async () => (await dingtalkRow(dingtalkToRemove))?.confirmedAt ?? null,
    },
    // Opening the Feishu bot to everyone the app is available to (§14.1): the token writes no column of the app.
    {
      route: 'PUT /integrations/feishu/access',
      path: '/integrations/feishu/access',
      body: { mode: 'AVAILABILITY_SCOPE', workspaceId, permissionMode: 'acceptEdits', maxRunningPerPerson: 2, sessionsPerDayTotal: 40 },
      login: 200,
      observe: async () => {
        const app = await db.feishuApp.findUniqueOrThrow({ where: { appId: feishuAppId } });
        return [app.accessMode, app.openWorkspaceId, app.openPermissionMode, app.openMaxRunningPerPerson, app.openSessionsPerDayPerPerson,
          app.openMaxRunningTotal, app.openSessionsPerDayTotal, app.updatedAt.toISOString()];
      },
    },
    // Agent-First Feishu setup handoff & one-click Orbit agent setup (docs/design/feishu-agent-setup.md §4.1).
    { route: 'POST /integrations/feishu/agent-setup', path: '/integrations/feishu/agent-setup', login: 409 },
    { route: 'GET /integrations/feishu/setup-sessions/:userCode', path: '/integrations/feishu/setup-sessions/ZZZZ2-ZZZZ3', login: 404 },
    {
      route: 'POST /integrations/feishu/setup-sessions/:userCode/approve',
      path: '/integrations/feishu/setup-sessions/ZZZZ2-ZZZZ3/approve',
      body: { appSecret: 'not-used' },
      login: 404,
    },
    { route: 'POST /integrations/feishu/setup-sessions/:userCode/deny', path: '/integrations/feishu/setup-sessions/ZZZZ2-ZZZZ3/deny', login: 404 },
    // And the DingTalk ones (docs/design/dingtalk-bot.md §10).
    { route: 'POST /integrations/dingtalk/agent-setup', path: '/integrations/dingtalk/agent-setup', login: 409 },
    { route: 'GET /integrations/dingtalk/setup-sessions/:userCode', path: '/integrations/dingtalk/setup-sessions/ZZZZ2-ZZZZ3', login: 404 },
    {
      route: 'POST /integrations/dingtalk/setup-sessions/:userCode/approve',
      path: '/integrations/dingtalk/setup-sessions/ZZZZ2-ZZZZ3/approve',
      body: { clientSecret: 'not-used' },
      login: 404,
    },
    { route: 'POST /integrations/dingtalk/setup-sessions/:userCode/deny', path: '/integrations/dingtalk/setup-sessions/ZZZZ2-ZZZZ3/deny', login: 404 },
    // A scheduled task's create cards, pressed for real: the token writes nothing, the login's press decides the card.
    {
      route: 'POST /schedule-requests/:id/allow', path: `/schedule-requests/${cardToAllow}/allow`, body: {},
      login: 200, observe: () => cardState(cardToAllow),
    },
    {
      route: 'POST /schedule-requests/:id/decline', path: `/schedule-requests/${cardToDecline}/decline`,
      login: 200, observe: () => cardState(cardToDecline),
    },
    // Who may open a hosted service, and its write-only secrets.
    {
      route: 'POST /services/:id/visibility', path: `/services/${service.id}/visibility`, body: { visibility: 'owner' },
      login: 200, observe: async () => (await db.managedSandboxRoute.findUniqueOrThrow({ where: { serviceId: service.id } })).visibility,
    },
    {
      route: 'PUT /services/:id/secrets/:name', path: `/services/${service.id}/secrets/TO_STORE`, body: { value: 'fixture-value' },
      login: 200, observe: () => serviceSecret('TO_STORE'),
    },
    {
      route: 'DELETE /services/:id/secrets/:name', path: `/services/${service.id}/secrets/TO_DELETE`,
      login: 200, observe: () => serviceSecret('TO_DELETE'),
    },
  ];

  await t.test('every door in OWNER_INTERACTIVE_ROUTES has a case below, on a path that door answers, and nothing else has one', () => {
    assert.deepEqual(doors.map((door) => door.route).sort(), [...OWNER_INTERACTIVE_ROUTES].sort());
    assert.deepEqual(doors.filter((door) => !answers(door.route, door.path)).map((door) => `${door.route}: ${door.path}`), []);
  });

  for (const door of doors) {
    await t.test(`${door.route}: a token is refused OWNER_INTERACTIVE_CREDENTIAL_REQUIRED, a login is answered by the door`, async () => {
      const method = methodOf(door.route);
      const before = await door.observe?.();
      const byToken = await api(method, door.path, token, door.body);
      assert.equal(byToken.status, 403, `a token answered ${byToken.status}: ${byToken.text}`);
      assert.deepEqual(byToken.json, REFUSED('OWNER_INTERACTIVE'));
      if (door.observe) assert.deepEqual(await door.observe(), before, 'the token wrote nothing');

      const byLogin = await api(method, door.path, login, door.body);
      assert.equal(byLogin.status, door.login, `a login answered ${byLogin.status}: ${byLogin.text}`);
      assert.notEqual(byLogin.json?.code, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED');
      if (door.observe) assert.notDeepEqual(await door.observe(), before, "the login did the door's work");
    });
  }

  await t.test('POST /schedule-requests/:id/{allow,decline}: a login carrying an acting session is refused, over HTTP', async () => {
    for (const verb of ['allow', 'decline']) {
      const reply = await call(server!, 'POST', `/api/schedule-requests/${cardForASession}/${verb}`, login, {}, {
        'x-orbit-session-id': sessionId,
      });
      assert.equal(reply.status, 403, `${verb} with a session answered ${reply.status}: ${reply.text}`);
      assert.equal(reply.json?.code, 'SCHEDULE_DECISION_OWNER_CHANNEL_ONLY');
    }
    assert.equal(await cardState(cardForASession), 'PENDING', 'a session pressed nothing');
    assert.equal(await db.schedule.count({ where: { ownerId: userId } }), 1, 'only the login\'s Create wrote a schedule');
  });

  // ── (2) auth/*, admin/*, runner credentials, share links ────────────────────────────────────

  const runnerRow = () => db.runner.findUniqueOrThrow({ where: { id: runnerId }, select: { tokenHash: true } });
  const families: Array<Door & { reason: PatForbiddenReason }> = [
    {
      reason: 'AUTH',
      route: 'POST /auth/change-password',
      path: '/auth/change-password',
      body: { currentPassword: 'the-first-password', newPassword: 'the-second-password' },
      login: 201,
      observe: async () => (await db.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash,
    },
    { reason: 'ADMIN', route: 'GET /admin/users', path: '/admin/users', login: 200 },
    { reason: 'ADMIN', route: 'GET /admin/providers', path: '/admin/providers', login: 200 },
    {
      reason: 'RUNNER_CREDENTIALS',
      route: 'POST /runners/:id/rotate-token',
      path: `/runners/${runnerId}/rotate-token`,
      login: 201,
      observe: async () => (await runnerRow()).tokenHash,
    },
    { reason: 'RUNNER_CREDENTIALS', route: 'POST /runners/device/:userCode/approve', path: '/runners/device/ABCD-EFGH/approve', login: 404 },
    { reason: 'RUNNER_CREDENTIALS', route: 'POST /runners/device/:userCode/deny', path: '/runners/device/ABCD-EFGH/deny', login: 404 },
    {
      reason: 'RUNNER_CREDENTIALS',
      route: 'POST /runners/enrollment-tokens',
      path: '/runners/enrollment-tokens',
      body: {},
      login: 201,
      observe: () => db.enrollmentToken.count({ where: { ownerId: userId } }),
    },
    { reason: 'RUNNER_CREDENTIALS', route: 'GET /runners/enrollment-tokens', path: '/runners/enrollment-tokens', login: 200 },
    {
      reason: 'SHARE_LINK',
      route: 'PUT /projects/:id/share',
      path: `/projects/${anyProject}/share`,
      body: {},
      login: 200,
      observe: () => db.shareLink.count({ where: { projectId: anyProject } }),
    },
    { reason: 'SHARE_LINK', route: 'GET /share-links', path: '/share-links', login: 200 },
  ];
  for (const door of families) {
    await t.test(`${door.route}: a token is refused PAT_FORBIDDEN ${door.reason}, a login reaches the door`, async () => {
      assert.ok(answers(door.route, door.path), door.path);
      const method = methodOf(door.route);
      const before = await door.observe?.();
      const byToken = await api(method, door.path, token, door.body);
      assert.equal(byToken.status, 403, `a token answered ${byToken.status}: ${byToken.text}`);
      assert.deepEqual(byToken.json, REFUSED(door.reason));
      if (door.observe) assert.deepEqual(await door.observe(), before, 'the token wrote nothing');

      const byLogin = await api(method, door.path, login, door.body);
      assert.equal(byLogin.status, door.login, `a login answered ${byLogin.status}: ${byLogin.text}`);
      assert.notEqual(byLogin.json?.code, 'PAT_FORBIDDEN');
      if (door.observe) assert.notDeepEqual(await door.observe(), before, "the login did the door's work");
    });
  }

  // ── (3) field by field, on routes a token reaches with its scope ────────────────────────────

  /** The 403 a token meets for sending `fields`, and nothing it carried written. */
  const refusedFields = (reply: Reply, fields: string[]) => {
    assert.equal(reply.status, 403, reply.text);
    const { message, ...rest } = reply.json;
    assert.deepEqual(rest, {
      code: 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED',
      reason: 'OWNER_INTERACTIVE',
      requiredAction: 'OPEN_ORBIT',
      fields,
    });
    for (const field of fields) assert.ok(message.includes(field), message);
  };

  await t.test("PATCH /projects/:id: a token's status (DONE, CANCELLED, OPEN), integration and acceptance criteria are refused whole; its other fields are written; a login writes all three", async () => {
    const id = await project('fields');
    const read = async () => {
      const row = await projectRow(id);
      const criteria = await db.projectAcceptanceCriterionDefinition.count({ where: { projectId: id } });
      return {
        title: row.title,
        goal: row.goal,
        status: row.status,
        exceptionEscalationSeconds: row.exceptionEscalationSeconds,
        criteria,
      };
    };
    const original = await read();
    const items = (await api('GET', `/projects/${id}`, login)).json.acceptanceCriteriaItems
      .map((item: { id: string; text: string; verificationMethod: string }) => ({ id: item.id, text: item.text, verificationMethod: item.verificationMethod }));
    const tightened = [...items, { text: 'a second criterion', verificationMethod: 'a spec' }];
    const owners: Array<[Record<string, unknown>, string[]]> = [
      [{ status: 'DONE' }, ['status']],
      [{ status: 'CANCELLED' }, ['status']],
      [{ status: 'OPEN' }, ['status']],
      [{ integration: { exceptionEscalationSeconds: 1200 } }, ['integration']],
      [{ acceptanceCriteriaItems: tightened }, ['acceptanceCriteriaItems']],
      [
        { status: 'CANCELLED', integration: { exceptionEscalationSeconds: 1200 }, acceptanceCriteriaItems: tightened },
        ['status', 'integration', 'acceptanceCriteriaItems'],
      ],
    ];
    for (const [fields, named] of owners) {
      refusedFields(await api('PATCH', `/projects/${id}`, token, { title: 'renamed by a token', goal: 'a goal', ...fields }), named);
      assert.deepEqual(await read(), original, `${named.join(', ')}: nothing the request carried was written`);
    }

    ok(await api('PATCH', `/projects/${id}`, token, { title: 'renamed by a token', goal: 'a goal', instructions: 'by the book' }), 'the ordinary fields');
    const written = await projectRow(id);
    assert.deepEqual([written.title, written.goal, written.instructions], ['renamed by a token', 'a goal', 'by the book']);

    ok(await api('PATCH', `/projects/${id}`, login, { status: 'CANCELLED' }), 'a login writing status');
    assert.equal((await projectRow(id)).status, 'CANCELLED');
    ok(await api('PATCH', `/projects/${id}`, login, { status: 'OPEN' }), 'a login writing status back');
    assert.equal((await projectRow(id)).status, 'OPEN');
    ok(await api('PATCH', `/projects/${id}`, login, { integration: { exceptionEscalationSeconds: 1200 } }), 'a login writing integration');
    assert.equal((await projectRow(id)).exceptionEscalationSeconds, 1200);
    ok(await api('PATCH', `/projects/${id}`, login, { acceptanceCriteriaItems: tightened }), 'a login adding a criterion');
    assert.equal((await read()).criteria, original.criteria + 1);
  });

  await t.test("POST /projects: a token's integration choice is refused whole and makes no project; without it the token creates one; a login chooses one", async () => {
    const titled = (title: string) => db.project.count({ where: { ownerId: userId, title } });
    refusedFields(
      await api('POST', '/projects', token, { title: `integration by a token ${RUN}`, integration: { exceptionEscalationSeconds: 1200 } }),
      ['integration'],
    );
    assert.equal(await titled(`integration by a token ${RUN}`), 0);
    refusedFields(
      await api('POST', '/projects', token, { title: `integration by a token ${RUN}`, workspaceId, integration: { exceptionEscalationSeconds: 1200 } }),
      ['integration'],
    );
    assert.equal(await titled(`integration by a token ${RUN}`), 0);

    ok(await api('POST', '/projects', token, { title: `made by a token ${RUN}` }), 'a token creating a project');
    assert.equal(await titled(`made by a token ${RUN}`), 1);
    const chosen = ok(
      await api('POST', '/projects', login, { title: `integration by a login ${RUN}`, integration: { exceptionEscalationSeconds: 1200 } }),
      'a login choosing the integration',
    );
    assert.equal((await projectRow(toUuid(chosen.json.id))).exceptionEscalationSeconds, 1200);
  });

  /** How far a project's coordinator may act, and who it is: what a token is refused on both project doors. */
  const authorizationOf = async (projectId: string) => {
    const row = await projectRow(projectId);
    const coordinators = await db.projectMember.findMany({ where: { projectId, role: 'COORDINATOR' }, select: { agentId: true } });
    return {
      maxConcurrentTasks: row.maxConcurrentTasks,
      sessionBudgetPerDay: row.sessionBudgetPerDay,
      configRevision: row.configRevision,
      coordinators: coordinators.map((member) => member.agentId),
    };
  };

  await t.test("PATCH /projects/:id: a token's authorization set and coordinator are refused whole, to any value; its other fields are written; a login writes them", async () => {
    const id = await project('authorization');
    const read = async () => {
      const { title, goal } = await projectRow(id);
      return { title, goal, ...(await authorizationOf(id)) };
    };
    const original = await read();
    const owners: Array<[Record<string, unknown>, string[]]> = [
      [{ automatic: true }, ['automatic']],
      [{ automatic: false }, ['automatic']],
      [{ coordinatorEnabled: true }, ['coordinatorEnabled']],
      [{ coordinatorEnabled: false }, ['coordinatorEnabled']],
      [{ maxConcurrentTasks: 7 }, ['maxConcurrentTasks']],
      [{ sessionBudgetPerDay: 5 }, ['sessionBudgetPerDay']],
      [{ sessionBudgetPerDay: null }, ['sessionBudgetPerDay']],
      [{ coordinatorAgentId: workspaceId }, ['coordinatorAgentId']],
      [{ coordinatorAgentId: null }, ['coordinatorAgentId']],
      [
        { automatic: true, maxConcurrentTasks: 7, sessionBudgetPerDay: 5, coordinatorAgentId: workspaceId },
        ['automatic', 'maxConcurrentTasks', 'sessionBudgetPerDay', 'coordinatorAgentId'],
      ],
      [{ status: 'CANCELLED', coordinatorEnabled: true }, ['status', 'coordinatorEnabled']],
    ];
    for (const [fields, named] of owners) {
      refusedFields(await api('PATCH', `/projects/${id}`, token, { title: 'renamed by a token', goal: 'a goal', ...fields }), named);
      assert.deepEqual(await read(), original, `${JSON.stringify(fields)}: nothing the request carried was written`);
    }

    ok(await api('PATCH', `/projects/${id}`, token, { title: 'renamed by a token', goal: 'a goal' }), 'the ordinary fields');
    assert.deepEqual(await read(), { ...original, title: 'renamed by a token', goal: 'a goal' });

    ok(
      await api('PATCH', `/projects/${id}`, login, { automatic: true, maxConcurrentTasks: 7, sessionBudgetPerDay: 5, coordinatorAgentId: workspaceId }),
      'a login writing the authorization set and the coordinator',
    );
    // The retired Automatic switch is not one of them any more: a login's on is accepted and writes
    // nothing, so the one bump is the limits'.
    const written = {
      maxConcurrentTasks: 7,
      sessionBudgetPerDay: 5,
      configRevision: original.configRevision + 1n,
      coordinators: [workspaceId],
    };
    assert.deepEqual(await authorizationOf(id), written);
    // And a login's off is refused whole: every project is Automatic.
    for (const off of [{ coordinatorEnabled: false }, { automatic: false }]) {
      const refused = await api('PATCH', `/projects/${id}`, login, { ...off, sessionBudgetPerDay: null });
      assert.equal(refused.status, 409, refused.text);
      assert.equal(refused.json.code, 'PROJECT_ALWAYS_AUTOMATIC');
      assert.deepEqual(await authorizationOf(id), written, `${JSON.stringify(off)}: nothing the request carried was written`);
    }
    ok(await api('PATCH', `/projects/${id}`, login, { sessionBudgetPerDay: null }), 'a login clearing the budget');
    assert.equal((await authorizationOf(id)).sessionBudgetPerDay, null);
  });

  await t.test("POST /projects: a token's authorization set and coordinator are refused whole and make no project; without them its project takes the defaults; a login sets them", async () => {
    const titled = (title: string) => db.project.count({ where: { ownerId: userId, title } });
    const owners: Array<[Record<string, unknown>, string[]]> = [
      [{ coordinatorEnabled: true }, ['coordinatorEnabled']],
      [{ automatic: true }, ['automatic']],
      [{ automatic: false }, ['automatic']],
      [{ maxConcurrentTasks: 7 }, ['maxConcurrentTasks']],
      [{ sessionBudgetPerDay: 5 }, ['sessionBudgetPerDay']],
      [{ coordinatorAgentId: workspaceId }, ['coordinatorAgentId']],
      [{ workspaceId, coordinatorEnabled: false, maxConcurrentTasks: 7 }, ['coordinatorEnabled', 'maxConcurrentTasks']],
      [{ integration: { exceptionEscalationSeconds: 1200 }, sessionBudgetPerDay: 5 }, ['integration', 'sessionBudgetPerDay']],
    ];
    for (const [fields, named] of owners) {
      const title = `${named.join(' and ')} by a token ${RUN}`;
      refusedFields(await api('POST', '/projects', token, { title, ...fields }), named);
      assert.equal(await titled(title), 0, `${JSON.stringify(fields)}: no project was made`);
    }

    const byLogin = ok(await api('POST', '/projects', login, { title: `defaults by a login ${RUN}` }), 'a login creating a project without them');
    const byToken = ok(await api('POST', '/projects', token, { title: `defaults by a token ${RUN}` }), 'a token creating a project without them');
    assert.deepEqual(await authorizationOf(toUuid(byToken.json.id)), await authorizationOf(toUuid(byLogin.json.id)));
    const governed = ok(
      await api('POST', '/projects', login, { title: `governed by a login ${RUN}`, coordinatorEnabled: true, maxConcurrentTasks: 7, sessionBudgetPerDay: 5 }),
      'a login setting them',
    );
    // The limits are written; the retired Automatic switch's on is accepted and writes nothing.
    const set = await authorizationOf(toUuid(governed.json.id));
    assert.deepEqual([set.maxConcurrentTasks, set.sessionBudgetPerDay], [7, 5]);
    assert.equal(governed.json.coordinatorEnabled, true, 'and the project reads Automatic');
    for (const off of [{ coordinatorEnabled: false }, { automatic: false }]) {
      const title = `off by a login ${Object.keys(off)[0]} ${RUN}`;
      const refused = await api('POST', '/projects', login, { title, ...off });
      assert.equal(refused.status, 409, refused.text);
      assert.equal(refused.json.code, 'PROJECT_ALWAYS_AUTOMATIC');
      assert.equal(await titled(title), 0, `${JSON.stringify(off)}: no project was made`);
    }
  });

  await t.test("POST /workspaces/:id/main-checkout/actions: a token's overrideHold is refused whole and queues nothing, and so is a request that acts for a session; without it the token pushes; a login's is taken", async () => {
    const root = '/srv/owner-channel';
    const checkout = {
      root, state: 'dirty', branch: 'main', paths: [], agentIds: [workspaceId], head: 'a'.repeat(40), upstream: 'origin/main',
      ahead: 1, behind: 0, fileCount: 0, truncated: false, fingerprint: `mc1:${'a'.repeat(40)}:${'b'.repeat(64)}`,
    };
    await db.runner.update({ where: { id: runnerId }, data: {
      status: 'ONLINE', lastHeartbeatAt: new Date(), capabilities: [MAIN_CHECKOUT_GIT_CAPABILITY], capabilitiesReportedAt: new Date(),
      repoHealth: [checkout],
    } });
    await db.workspace.update({ where: { id: workspaceId }, data: { workDir: root } });
    await reconcileMachineFromWorkspace(db, workspaceId);
    const at = `/workspaces/${workspaceId}/main-checkout/actions`;
    const push = () => ({ kind: 'push', root, fingerprint: checkout.fingerprint, requestId: randomUUID() });
    const queued = () => db.mainCheckoutRequest.count({ where: { ownerId: userId } });

    for (const overrideHold of [true, false]) refusedFields(await api('POST', at, token, { ...push(), overrideHold }), ['overrideHold']);
    const acting = await call(server!, 'POST', `/api${at}`, login, { ...push(), overrideHold: true }, { 'x-orbit-session-id': sessionId });
    assert.deepEqual([acting.status, acting.json.code], [403, 'LANDING_HOLD_OWNER_CHANNEL_ONLY'], acting.text);
    assert.equal(await queued(), 0);

    assert.equal(ok(await api('POST', at, token, push()), "a token's push").json.status, 'pending');
    await db.mainCheckoutRequest.updateMany({ where: { ownerId: userId }, data: { state: 'finished', finishedAt: new Date(), result: {} } });
    assert.equal(ok(await api('POST', at, login, { ...push(), overrideHold: true }), "a login's push").json.status, 'pending');
  });

  /** A space's settings, as the owner reads them. */
  const settingsOf = async (id: string) => ok(await api('GET', `/wiki/spaces/${id}`, login), 'reading a space').json;

  await t.test("POST /wiki/spaces: a token's maintenance is refused whole and makes no space; without it the token creates one; a login sets it", async () => {
    const titled = (title: string) => db.wikiSpace.count({ where: { ownerId: userId, title } });
    refusedFields(await api('POST', '/wiki/spaces', token, { title: `maintained by a token ${RUN}`, maintenance: { dailyRunLimit: 2 } }), ['maintenance']);
    assert.equal(await titled(`maintained by a token ${RUN}`), 0);
    ok(await api('POST', '/wiki/spaces', token, { title: `made by a token ${RUN}` }), 'a token creating a space');
    assert.equal(await titled(`made by a token ${RUN}`), 1);
    const set = ok(await api('POST', '/wiki/spaces', login, { title: `maintained by a login ${RUN}`, maintenance: { dailyRunLimit: 2 } }), 'a login setting maintenance');
    assert.equal((await settingsOf(set.json.id)).settings.maintenance?.dailyRunLimit, 2, JSON.stringify(set.json));
  });

  await t.test("PATCH /wiki/spaces/:id: a token's review mode and maintenance are refused whole; its other settings are written; a login writes both", async () => {
    const id = toUuid(ok(await api('POST', '/wiki/spaces', login, { title: `settings ${RUN}` }), 'creating a space').json.id);
    const original = await settingsOf(id);
    const mode = original.settings.reviewMode === 'automatic' ? 'manual' : 'automatic';
    const owners: Array<[Record<string, unknown>, string[]]> = [
      [{ reviewMode: mode }, ['reviewMode']],
      [{ maintenance: { dailyRunLimit: 2 } }, ['maintenance']],
      [{ reviewMode: mode, maintenance: { dailyRunLimit: 2 } }, ['reviewMode', 'maintenance']],
    ];
    for (const [fields, named] of owners) {
      refusedFields(await api('PATCH', `/wiki/spaces/${id}`, token, { title: 'renamed by a token', push: !original.settings.push, ...fields }), named);
      assert.deepEqual(await settingsOf(id), original, `${named.join(', ')}: nothing the request carried was written`);
    }

    const ordinary = { title: 'renamed by a token', push: !original.settings.push, autoAcceptReinforce: !original.settings.autoAcceptReinforce };
    ok(await api('PATCH', `/wiki/spaces/${id}`, token, ordinary), 'the ordinary settings');
    const written = await settingsOf(id);
    assert.deepEqual([written.title, written.settings.push, written.settings.autoAcceptReinforce], [ordinary.title, ordinary.push, ordinary.autoAcceptReinforce]);

    ok(await api('PATCH', `/wiki/spaces/${id}`, login, { reviewMode: mode, maintenance: { dailyRunLimit: 2 } }), 'a login writing both');
    const byLogin = (await settingsOf(id)).settings;
    assert.deepEqual(
      [byLogin.reviewMode, byLogin.maintenance?.dailyRunLimit],
      [mode, 2],
    );
  });

  const sessionRow = () => db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { permissionMode: true, effort: true, ...WORD_SELECT } });

  await t.test("PATCH /sessions/:id/config: a token's permission mode is refused whole, to any value; its other settings are written; a login changes the mode", async () => {
    const original = await sessionRow();
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']) {
      refusedFields(await api('PATCH', `/sessions/${sessionId}/config`, token, { effort: 'high', permissionMode: mode }), ['permissionMode']);
      assert.deepEqual(await sessionRow(), original, `${mode}: nothing the request carried was written`);
    }
    ok(await api('PATCH', `/sessions/${sessionId}/config`, token, { effort: 'high' }), 'a token setting the effort');
    assert.equal((await sessionRow()).effort, 'high');
    ok(await api('PATCH', `/sessions/${sessionId}/config`, login, { permissionMode: 'plan' }), 'a login changing the mode');
    assert.equal((await sessionRow()).permissionMode, 'plan');
  });

  await t.test("POST /sessions/:id/resume: a token's permission mode is refused whole and no turn is written; without it the token's message is taken; a login revives with a new mode", async () => {
    const turns = (clientTurnId: string) => db.conversationTurn.count({ where: { sessionId, clientTurnId } });
    // A session that has run and waits for its next message, as a runner leaves one.
    await sql.query(`UPDATE "session" SET "turn_state" = NULL WHERE "id" = $1`, [sessionId]);
    const before = await sessionRow();
    const refusedTurn = randomUUID();
    refusedFields(
      await api('POST', `/sessions/${sessionId}/resume`, token, { clientTurnId: refusedTurn, content: 'from a token', permissionMode: 'bypassPermissions' }),
      ['permissionMode'],
    );
    assert.equal(await turns(refusedTurn), 0);
    assert.deepEqual(await sessionRow(), before);

    const takenTurn = randomUUID();
    ok(await api('POST', `/sessions/${sessionId}/resume`, token, { clientTurnId: takenTurn, content: 'from a token' }), 'a token sending a message');
    assert.equal(await turns(takenTurn), 1);

    // Ended after having run, so a resume revives it — the door where a mode is re-applied.
    await sql.query(
      `UPDATE "session" SET "turn_state" = NULL, "finished_at" = COALESCE("finished_at", now()), "started_at" = now(), "runtime_session_id" = $2 WHERE "id" = $1`,
      [sessionId, `runtime-${RUN}`],
    );
    await db.runner.update({ where: { id: runnerId }, data: { status: 'ONLINE', lastHeartbeatAt: new Date() } });
    // The word of a released run with no end asked (CANCELLED, plan §3.1 P5): what a refused resume leaves.
    const ended = wordOf(await sessionRow());
    assert.equal(ended, 'CANCELLED');
    refusedFields(
      await api('POST', `/sessions/${sessionId}/resume`, token, { clientTurnId: randomUUID(), content: 'from a token', permissionMode: 'bypassPermissions' }),
      ['permissionMode'],
    );
    assert.deepEqual(wordOf((await sessionRow())), ended, 'the token revived nothing');
    ok(await api('POST', `/sessions/${sessionId}/resume`, login, { clientTurnId: randomUUID(), content: 'from a login', permissionMode: 'acceptEdits' }), 'a login reviving it');
    assert.equal((await sessionRow()).permissionMode, 'acceptEdits');
  });

  await t.test("POST /sessions: a token's permission mode is refused whole, to any value, and opens no session; without it the token's session opens in the account's default mode; a login opens one in the mode it names", async () => {
    const titled = (title: string) => db.session.count({ where: { ownerId: userId, title } });
    const modeOf = async (reply: Reply) =>
      (await db.session.findUniqueOrThrow({ where: { id: toUuid(reply.json.id) }, select: { permissionMode: true } })).permissionMode;
    // The default is the owner's, set signed in; a token cannot move it (users/* is closed to tokens).
    ok(await api('PATCH', '/users/me/preferences', login, { defaultPermissionMode: 'plan' }), 'the owner choosing a default mode');
    const moved = await api('PATCH', '/users/me/preferences', token, { defaultPermissionMode: 'bypassPermissions' });
    assert.equal(moved.status, 403, moved.text);
    assert.deepEqual(moved.json, REFUSED('ACCOUNT'));

    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']) {
      const title = `${mode} by a token ${RUN}`;
      refusedFields(await api('POST', '/sessions', token, { title, prompt: 'from a token', workspaceId, permissionMode: mode }), ['permissionMode']);
      assert.equal(await titled(title), 0, `${mode}: no session was opened`);
    }

    const byToken = ok(
      await api('POST', '/sessions', token, { title: `default mode by a token ${RUN}`, prompt: 'from a token', workspaceId }),
      'a token opening a session without a mode',
    );
    assert.equal(await modeOf(byToken), 'plan');
    const byLogin = ok(
      await api('POST', '/sessions', login, { title: `chosen mode by a login ${RUN}`, prompt: 'from a login', workspaceId, permissionMode: 'bypassPermissions' }),
      'a login choosing the mode',
    );
    assert.equal(await modeOf(byLogin), 'bypassPermissions');
  });
});
