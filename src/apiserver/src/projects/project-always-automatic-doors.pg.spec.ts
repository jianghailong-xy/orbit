/**
 * Every project is Automatic: what `PATCH /projects/:id`, `POST /projects` and the runner's
 * `project_create` / `project_update` do with a sender that still has the switch, and what a project
 * read says about it (docs/all-projects-automatic-design.md §3.4).
 *
 * ONE RULE FOR EVERY DOOR
 * -----------------------
 * `true` or absent is accepted and writes nothing; `false` is refused 409 PROJECT_ALWAYS_AUTOMATIC
 * and writes nothing. This file holds the rows of §3.4's table that are not a start:
 *
 *   (1) PATCH with an off, under either name, is 409 and the whole request writes nothing: no
 *       column, no revision, no pause, no message to the coordinator, no publish;
 *   (2) PATCH with an on, under either name, is 200 and is not a write: no revision bump, no pause
 *       lifted, nobody told — and whatever else the request carries is written as it always was;
 *   (3) both names in one request are 400, as before, whatever they say;
 *   (4) POST with an off is 409 and creates no project; with an on the project is created exactly as
 *       one that named neither;
 *   (5) a personal access token is refused either name by name, whatever its value;
 *   (6) the runner door refuses either name 403, whatever its value, in the words it always used;
 *   (7) a project read carries `coordinatorEnabled: true` — from the owner's doors and the runner's —
 *       whatever the column still holds until it is dropped.
 *
 * The start's rows (`POST /projects/:id/start`) are case (12) of `project-start-door.pg.spec.ts`,
 * and `project_request_start`'s are case (3b) of `project-start-request.pg.spec.ts`.
 *
 * The owner's doors are pressed over real HTTP — the real controller, pipe and interceptor — and
 * every "nothing was written" is the whole project row read back with SQL, `updated_at` included.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-always-automatic-doors.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import type { PrismaClient, Runner } from '@prisma/client';
import { PROJECT_ALWAYS_AUTOMATIC, RunEventType, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthCredential } from '../common/current-user.decorator';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import type { RunnerOrchestrationAuthorizer } from '../runner-api/runner-orchestration-authorizer';
import { RunnerProjectsController } from '../runner-api/runner-projects.controller';
import { SessionsService } from '../sessions/sessions.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { PROJECT_ALWAYS_AUTOMATIC_MESSAGE } from './project-always-automatic';
import { ProjectFuseService } from './project-fuse.service';
import { ProjectHandoffService } from './project-handoff.service';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { SessionAttemptService } from './session-attempt.service';
import { TaskCheckpointService } from './task-checkpoint.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

// What main.ts installs before the app serves anything: the project read carries BIGINT columns.
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function toJSON(this: bigint) {
  return this.toString();
};

/** The two names a client could write the switch with. */
const NAMES = ['coordinatorEnabled', 'automatic'] as const;

/** The sentence an owner's client is told, pinned here as the design gives it. */
const SENTENCE =
  'Every project is Automatic now: its coordinator decides when tasks are done, handles failed '
  + 'checks and merges a project branch into main. To stop a project, pause it. Update the app if '
  + 'it still shows an Automatic switch.';

test('the retired Automatic switch at the project doors', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  // The real session service, so a turn told to a coordinator would be a row this file can count;
  // the publish is recorded rather than sent.
  const published: Array<{ type: unknown; id: unknown }> = [];
  const realtime = new Proxy({}, {
    get: (_target, name) => (name === 'publishForUser'
      ? (_ownerId: string, type: unknown, id: unknown) => { published.push({ type, id }); }
      : () => undefined),
  }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma as unknown as PrismaService, queue, realtime);
  const acceptance = new ProjectAcceptanceService(prisma as unknown as PrismaService, sessions);
  const projects = new ProjectsService(prisma as unknown as PrismaService, acceptance, sessions, realtime);

  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `always-automatic-${ownerId}@doors.invalid`, name: 'The account owner', passwordHash: 'x' },
  });
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: 'always-automatic-runner', tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE, capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });
  await prisma.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: 'always-automatic-workspace', enabled: true, workDir: '/srv/doors' },
  });
  const runner = await prisma.runner.findUniqueOrThrow({ where: { id: runnerId } }) as Runner;

  // ── the owner's doors, over real HTTP ──────────────────────────────────────────────────────────
  const refuse = (name: string) => () => {
    throw new Error(`${name} must not be reached by this probe`);
  };
  @Module({
    controllers: [ProjectsController],
    providers: [
      { provide: ProjectsService, useValue: projects },
      { provide: ProjectAcceptanceService, useValue: acceptance },
      { provide: ProjectHandoffService, useValue: { listForProject: refuse('handoffs') } },
      { provide: SessionAttemptService, useValue: { describe: refuse('attempts') } },
      { provide: TaskCheckpointService, useValue: { record: refuse('checkpoints') } },
      { provide: ProjectOpenItemService, useValue: { list: refuse('open items') } },
      { provide: ProjectFuseService, useValue: { resume: refuse('the fuse') } },
      JwtAuthGuard,
      Reflector,
      { provide: JwtService, useValue: { verifyAsync: async () => ({ sub: ownerId }) } },
      { provide: PrismaService, useValue: prisma },
    ],
  })
  class DoorsModule {}

  const app = await NestFactory.create(DoorsModule, { logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new PublicIdInterceptor());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  t.after(() => app.close());

  /** A request as a signed-in client sends it. */
  async function call(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const response = await fetch(`${base}/api/projects${path}`, {
      method,
      headers: { authorization: 'Bearer the-account-owner', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, json: await response.json() as Record<string, unknown> };
  }
  const patch = (projectId: string, body: Record<string, unknown>) =>
    call('PATCH', `/${uuidToBase62(projectId)}`, body);

  /** The door a session's write arrives on: the one MCP and the CLI both use. */
  const runnerDoor = new RunnerProjectsController(
    projects,
    acceptance,
    {} as ProjectHandoffService,
    {} as RunnerOrchestrationAuthorizer,
  );

  // ── fixtures and reads ─────────────────────────────────────────────────────────────────────────

  /**
   * A project coordinated from a parked conversation — one a turn would append to — Automatic by
   * data unless the case says the row still holds off, started or not, paused by its owner or not.
   */
  async function project(label: string, options: {
    columnOff?: boolean;
    started?: boolean;
    ownerPaused?: boolean;
  } = {}) {
    const sessionId = randomUUID();
    const id = randomUUID();
    await prisma.session.create({
      data: {
        id: sessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId,
        title: `Coordinates ${label}`, prompt: `Coordinates ${label}`, provider: 'claude',
        turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, startedAt: new Date(),
        runtimeSessionId: randomUUID(),
      },
    });
    await prisma.conversationTurn.create({
      data: {
        sessionId, seq: 1, clientTurnId: SessionsService.initialTurnClientId(sessionId),
        kind: 'message', content: `Coordinates ${label}`, status: 'ANSWERED',
      },
    });
    const at = new Date(Date.now() - 60_000);
    await prisma.project.create({
      data: {
        id, ownerId, title: `${label} project`, coordinatorWorkspaceId: workspaceId, coordinatorSessionId: sessionId,
        coordinatorEnabled: !options.columnOff,
        ...(options.started || options.ownerPaused ? { startedAt: at } : {}),
        ...(options.ownerPaused ? { pausedAt: at, pausedReason: 'OWNER' } : {}),
      },
    });
    await prisma.projectRuntime.upsert({ where: { projectId: id }, create: { projectId: id }, update: {} });
    return { id, sessionId };
  }

  /** Everything a write through these doors could leave behind, read off the rows. */
  async function everything(f: { id: string; sessionId: string }) {
    const { rows: [row] } = await sql.query<{
      project: Record<string, unknown>; turns: number; members: number; criteria: number;
    }>(
      `SELECT to_jsonb(p) AS "project",
              (SELECT count(*) FROM "conversation_turn" t WHERE t."session_id" = $2::uuid)::int AS "turns",
              (SELECT count(*) FROM "project_member" m WHERE m."project_id" = p."id")::int AS "members",
              (SELECT count(*) FROM "project_acceptance_criterion_definition" d WHERE d."project_id" = p."id")::int
                AS "criteria"
         FROM "project" p WHERE p."id" = $1::uuid`,
      [f.id, f.sessionId],
    );
    return { ...row, published: published.filter((event) => event.id === f.id).length };
  }

  /** The columns the switch used to write, as they stand. */
  async function switchColumns(projectId: string) {
    const { rows: [row] } = await sql.query<{
      coordinator_enabled: boolean; config_revision: string; paused_at: string | null; paused_reason: string | null;
      max_concurrent_tasks: number;
    }>(
      `SELECT "coordinator_enabled", "config_revision"::text AS "config_revision", "paused_at"::text AS "paused_at",
              "paused_reason", "max_concurrent_tasks"
         FROM "project" WHERE "id" = $1::uuid`,
      [projectId],
    );
    return row;
  }

  async function projectCount(): Promise<number> {
    return prisma.project.count({ where: { ownerId } });
  }

  async function refusalOf(action: () => unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    try {
      await action();
    } catch (error) {
      const response = (error as { getResponse?: () => unknown }).getResponse?.();
      return {
        status: (error as { getStatus?: () => number }).getStatus?.() ?? 0,
        body: (typeof response === 'string' ? { message: response } : response ?? {}) as Record<string, unknown>,
      };
    }
    return assert.fail('the call was expected to be refused and was not');
  }

  assert.equal(PROJECT_ALWAYS_AUTOMATIC, 'PROJECT_ALWAYS_AUTOMATIC', 'the code on the wire');
  assert.equal(PROJECT_ALWAYS_AUTOMATIC_MESSAGE, SENTENCE, 'the sentence an owner’s client is told');

  // ═══ (1) PATCH with an off ═════════════════════════════════════════════════════════════════════

  await t.test('(1) PATCH with Automatic off is 409 PROJECT_ALWAYS_AUTOMATIC and writes nothing', async () => {
    for (const name of NAMES) {
      const f = await project(`patch-off-${name}`, { started: true });
      const before = await everything(f);

      const off = await patch(f.id, { [name]: false });
      assert.equal(off.status, 409, `${name}: ${JSON.stringify(off.json)}`);
      assert.equal(off.json.code, 'PROJECT_ALWAYS_AUTOMATIC', name);
      assert.equal(off.json.message, SENTENCE, name);
      assert.deepEqual(await everything(f), before,
        `${name}: a refused off wrote something: a column, a revision, a pause, a message or a publish`);
      assert.equal((await switchColumns(f.id)).paused_at, null, `${name}: nothing is paused`);

      // The whole request is refused, not the one field: what came beside the off is not written.
      const beside = await patch(f.id, { [name]: false, maxConcurrentTasks: 9, title: 'renamed beside an off' });
      assert.equal(beside.status, 409, `${name}: ${JSON.stringify(beside.json)}`);
      assert.equal(beside.json.code, 'PROJECT_ALWAYS_AUTOMATIC', name);
      assert.deepEqual(await everything(f), before, `${name}: a field sent beside a refused off was written`);
    }

    // The service itself refuses, for a caller with no controller in front of it.
    const direct = await project('patch-off-direct', { started: true });
    const before = await everything(direct);
    const refusal = await refusalOf(() => projects.update(ownerId, direct.id, { automatic: false } as never));
    assert.equal(refusal.status, 409);
    assert.equal(refusal.body.code, 'PROJECT_ALWAYS_AUTOMATIC');
    assert.deepEqual(await everything(direct), before);
  });

  // ═══ (2) PATCH with an on ══════════════════════════════════════════════════════════════════════

  await t.test('(2) PATCH with Automatic on is 200 and is not a write: no revision bump, no pause lifted, nobody told', async () => {
    for (const name of NAMES) {
      // Started and paused by its owner: the older switch's on used to lift a pause.
      const f = await project(`patch-on-${name}`, { ownerPaused: true });
      const before = await everything(f);
      const columns = await switchColumns(f.id);

      const on = await patch(f.id, { [name]: true });
      assert.equal(on.status, 200, `${name}: ${JSON.stringify(on.json)}`);
      assert.equal(on.json.coordinatorEnabled, true, `${name}: the answer reads Automatic on`);
      assert.equal(on.json.configRevision, columns.config_revision, `${name}: the answer names the revision that stood`);
      assert.deepEqual(await switchColumns(f.id), columns,
        `${name}: an accepted on wrote the switch, bumped the revision or moved the pause`);
      const after = await everything(f);
      assert.equal(after.turns, before.turns, `${name}: the coordinator was told the project was switched on`);
      assert.equal(after.published, before.published, `${name}: a change was announced`);
      assert.equal(columns.paused_reason, 'OWNER', `${name}: CONTROL: the project was paused going in`);
    }
  });

  await t.test('(2) an on beside another field is ignored, and the other field is written as it always was', async () => {
    for (const name of NAMES) {
      const f = await project(`patch-on-beside-${name}`, { started: true });
      const columns = await switchColumns(f.id);
      const turns = (await everything(f)).turns;

      // Prose beside an on: written, and no revision — Automatic is not in the authorization set.
      const prose = await patch(f.id, { [name]: true, goal: 'A goal sent beside the switch' });
      assert.equal(prose.status, 200, `${name}: ${JSON.stringify(prose.json)}`);
      assert.equal(prose.json.goal, 'A goal sent beside the switch', name);
      assert.deepEqual(await switchColumns(f.id), columns, `${name}: an on beside prose bumped the revision`);

      // An authorization field beside an on: its own one bump, as before.
      const limit = await patch(f.id, { [name]: true, maxConcurrentTasks: 9 });
      assert.equal(limit.status, 200, `${name}: ${JSON.stringify(limit.json)}`);
      assert.deepEqual(await switchColumns(f.id), {
        ...columns, max_concurrent_tasks: 9, config_revision: String(BigInt(columns.config_revision) + 1n),
      }, `${name}: the concurrency limit beside an on is one write of the authorization set`);
      assert.equal((await everything(f)).turns, turns, `${name}: the coordinator was told the project was switched on`);
    }
  });

  await t.test('(2) an on writes nothing to a row an older replica left off, and the read still says on', async () => {
    const f = await project('patch-on-rollout-row', { columnOff: true, started: true });
    const before = await everything(f);
    for (const name of NAMES) {
      const on = await patch(f.id, { [name]: true });
      assert.equal(on.status, 200, `${name}: ${JSON.stringify(on.json)}`);
      assert.equal(on.json.coordinatorEnabled, true, name);
    }
    const after = await everything(f);
    assert.equal(after.turns, before.turns, 'the coordinator was told the project was switched on');
    assert.equal(after.published, before.published);
    assert.deepEqual(
      [(await switchColumns(f.id)).coordinator_enabled, (await switchColumns(f.id)).config_revision],
      [false, '0'],
      'the door wrote the column: it is the migration that turns such a row on, not a client’s switch',
    );
  });

  // ═══ (3) both names at once ════════════════════════════════════════════════════════════════════

  await t.test('(3) both names in one request are 400, whatever they say, and nothing is written', async () => {
    const f = await project('patch-both', { started: true });
    const before = await everything(f);
    for (const [automatic, coordinatorEnabled] of [[true, true], [false, false], [true, false], [false, true]]) {
      const both = await patch(f.id, { automatic, coordinatorEnabled });
      assert.equal(both.status, 400, `${automatic}/${coordinatorEnabled}: ${JSON.stringify(both.json)}`);
      assert.match(String(both.json.message), /one of `automatic` or `coordinatorEnabled`, not both/);
    }
    // And a value that is not a boolean is the pipe's 400, under either name.
    for (const name of NAMES) {
      const malformed = await patch(f.id, { [name]: 'off' });
      assert.equal(malformed.status, 400, `${name}: ${JSON.stringify(malformed.json)}`);
    }
    assert.deepEqual(await everything(f), before);
  });

  // ═══ (4) POST /projects ════════════════════════════════════════════════════════════════════════

  await t.test('(4) POST with Automatic off is 409 and creates no project; with on it creates one as if unnamed', async () => {
    const control = await call('POST', '', { title: 'created naming neither' });
    assert.equal(control.status, 201, JSON.stringify(control.json));
    const controlRow = await prisma.project.findFirstOrThrow({ where: { ownerId, title: 'created naming neither' } });
    assert.equal(control.json.coordinatorEnabled, true, 'a new project reads Automatic');

    for (const name of NAMES) {
      const count = await projectCount();
      const off = await call('POST', '', { title: `created off ${name}`, [name]: false });
      assert.equal(off.status, 409, `${name}: ${JSON.stringify(off.json)}`);
      assert.equal(off.json.code, 'PROJECT_ALWAYS_AUTOMATIC', name);
      assert.equal(off.json.message, SENTENCE, name);
      assert.equal(await projectCount(), count, `${name}: a refused create left a project behind`);
      assert.equal(await prisma.project.count({ where: { ownerId, title: `created off ${name}` } }), 0);

      const on = await call('POST', '', { title: `created on ${name}`, [name]: true });
      assert.equal(on.status, 201, `${name}: ${JSON.stringify(on.json)}`);
      assert.equal(on.json.coordinatorEnabled, true, name);
      const row = await prisma.project.findFirstOrThrow({ where: { ownerId, title: `created on ${name}` } });
      assert.deepEqual(
        [row.coordinatorEnabled, row.configRevision, row.startedAt, row.pausedAt],
        [controlRow.coordinatorEnabled, 0n, null, null],
        `${name}: an on is accepted and ignored — the row is the one a create naming neither writes`,
      );
    }
  });

  // ═══ (5) a personal access token ═══════════════════════════════════════════════════════════════

  await t.test('(5) a personal access token is refused either name by name, whatever its value', async () => {
    const token: AuthCredential = { kind: 'PAT', tokenId: randomUUID(), scopes: ['projects:write'], workspaceIds: [] };
    const f = await project('token', { started: true });
    const before = await everything(f);
    const count = await projectCount();
    for (const name of NAMES) {
      for (const value of [true, false]) {
        const update = await refusalOf(() => projects.update(ownerId, f.id, { [name]: value } as never, undefined, token));
        assert.equal(update.status, 403, `update ${name}=${value}: ${JSON.stringify(update.body)}`);
        assert.deepEqual(update.body.fields, [name], `update ${name}=${value}`);
        const create = await refusalOf(() => projects.create(
          ownerId, { title: `token ${name} ${value}`, [name]: value } as never, undefined, undefined, token,
        ));
        assert.equal(create.status, 403, `create ${name}=${value}: ${JSON.stringify(create.body)}`);
        assert.deepEqual(create.body.fields, [name], `create ${name}=${value}`);
      }
    }
    assert.deepEqual(await everything(f), before, 'a refused token wrote to the project');
    assert.equal(await projectCount(), count, 'a refused token created a project');
  });

  // ═══ (6) the runner door ═══════════════════════════════════════════════════════════════════════

  await t.test('(6) project_create and project_update naming either field are 403, whatever the value', async () => {
    const f = await project('runner-door', { started: true });
    const before = await everything(f);
    const count = await projectCount();
    for (const name of NAMES) {
      for (const value of [true, false]) {
        const sentence = `${name} is the account owner’s to set, not this session’s — change it from the `
          + 'Orbit web app or the user API';
        const update = await refusalOf(() => runnerDoor.updateProject(
          runner, f.id, f.sessionId, { [name]: value } as never,
        ));
        assert.equal(update.status, 403, `project_update ${name}=${value}: ${JSON.stringify(update.body)}`);
        assert.equal(update.body.message, sentence, `project_update ${name}=${value}`);
        const create = await refusalOf(() => runnerDoor.createProject(
          runner, f.sessionId, undefined, { title: `runner ${name} ${value}`, [name]: value } as never,
        ));
        assert.equal(create.status, 403, `project_create ${name}=${value}: ${JSON.stringify(create.body)}`);
        assert.equal(create.body.message, sentence, `project_create ${name}=${value}`);
      }
    }
    // Both names beside a real authorization field: all named, in the order the door always listed them.
    const all = await refusalOf(() => runnerDoor.updateProject(runner, f.id, f.sessionId, {
      coordinatorEnabled: false, automatic: false, maxConcurrentTasks: 2,
    } as never));
    assert.equal(all.status, 403);
    assert.match(String(all.body.message), /^coordinatorEnabled, automatic, maxConcurrentTasks are the account owner’s to set/);
    assert.deepEqual(await everything(f), before, 'a refused agent wrote to the project');
    assert.equal(await projectCount(), count, 'a refused agent created a project');
  });

  // ═══ (7) reads ═════════════════════════════════════════════════════════════════════════════════

  await t.test('(7) every project read carries coordinatorEnabled: true, whatever the column holds', async () => {
    const on = await project('read-on');
    const off = await project('read-rollout-row', { columnOff: true });
    assert.deepEqual(
      [(await switchColumns(on.id)).coordinator_enabled, (await switchColumns(off.id)).coordinator_enabled],
      [true, false],
      'CONTROL: one row holds on and one still holds off',
    );
    for (const f of [on, off]) {
      const one = await call('GET', `/${uuidToBase62(f.id)}`);
      assert.equal(one.status, 200, JSON.stringify(one.json));
      assert.equal(one.json.coordinatorEnabled, true, 'GET /projects/:id');
      const fromRunner = await runnerDoor.getProject(runner, f.id);
      assert.equal(fromRunner.coordinatorEnabled, true, 'the runner’s project_get');
    }
    const listed = await fetch(`${base}/api/projects`, { headers: { authorization: 'Bearer the-account-owner' } });
    assert.equal(listed.status, 200);
    const rows = await listed.json() as Array<{ id: string; coordinatorEnabled?: unknown }>;
    const mine = rows.filter((row) => [uuidToBase62(on.id), uuidToBase62(off.id)].includes(row.id));
    assert.deepEqual(mine.map((row) => row.coordinatorEnabled), [true, true], 'GET /projects');
    assert.ok(rows.every((row) => row.coordinatorEnabled === true), 'a listed project read Automatic off');
    assert.equal(
      published.filter((event) => event.type === RunEventType.PROJECT_CHANGED).length, 0,
      'no case in this file paused or resumed a project through the switch',
    );
  });
});
