/**
 * The tenant isolation census's accounts and their objects (docs/google-sign-in-design.md §11 T1, T2),
 * stood up the same way for both of its pg specs — `tenant-isolation.pg.spec.ts`, the doors a person's
 * sign-in opens, and `tenant-isolation-runner.pg.spec.ts`, the doors a runner credential or a share
 * link opens — against the production apiserver and the database it runs on. Every row belongs to a
 * user the run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import type { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { AccountRole, PrismaClient } from '@prisma/client';
import type { Client } from 'pg';

import { hashPassword } from '../common/crypto.util';
import { TASK_LISTS_REMOVED } from '../common/task-lists-removed';
import { grantAad, sealOwnerSecret } from '../owner-requests/owner-secret-crypto';
import type { PrismaService } from '../prisma/prisma.service';
import { EMPTY_PROGRESS_VECTOR, scopeHash } from '../projects/convergence-progress';
import { ConvergenceLedgerService } from '../projects/convergence-ledger.service';
import { CRITERIA_WEAKENING_EFFECT_CLASS } from '../projects/criteria-weakening-intent';
import { DONE_REQUEST_DEDUPE_KEY, DONE_REQUEST_KIND, DONE_REQUEST_TITLE } from '../projects/project-done-request';
import { handoffCrossingKey } from '../projects/project-handoff';
import { SessionAttemptService } from '../projects/session-attempt.service';
import { SINGLETON_SWEEPS_LOCK } from '../realtime/control-plane-leader';
import { SchedulesService } from '../schedules/schedules.service';
import { DriveChunksService } from '../drive/drive-chunks.service';
import { DriveService, OWNER_WRITER } from '../drive/drive.service';
import { encryptSecret } from '../providers/provider-crypto';
import { PatService } from './pat.service';
import { call, type Apiserver, type Reply } from './pat-test-apiserver';
import { PRIVATE_WORD, type PrivateSet } from './private-work-cases';
import { evidence, paramsOf, TENANT_ISOLATION_BG_JOB_ID, type Tenant, type TenantRequest } from './tenant-isolation-cases';

/**
 * What every table notes while the census runs: one row per row written, by whom it does not say. Every table but the
 * trap's own, the migration ledger, `apiserver_process` (migration 0449): there each apiserver process rewrites its
 * own row every ten seconds whatever it is asked (runners/runner-presence.ts), a row that names no account, so it is no
 * write of any request's; `runner_mass_disconnect` (migration 0450), which the reaper writes on its own timer when
 * a fifth of the runners it hears lose contact at once, also naming no account; and `drive_usage` (migration 2110),
 * which DriveUsageWorker settles on its own 15 s timer whatever is being asked, which a request flags only after it
 * wrote a Drive row or an attachment row of the same account (or deleted a session, turn or task its attachments go
 * with), a write the trap notes on that table, and where a read of an account's usage
 * stores the figure it had to compute, in the row its key names (DriveUsageStore): a count of that account's own rows;
 * `run_event_ping_sweep` (migration 2475), the server's one row saying how far the sweep of stored progress pings has got,
 * which that sweep writes on its own timer, a minute after the apiserver started (realtime/run-event-ping-sweep.ts);
 * and the three tables of the adaptive tiers, `model_tier`, `model_tier_event` and `model_tier_adaptive_state`
 * (migrations 2143, 2198), which the daily job writes on its own timer, a minute after the apiserver started and
 * whatever is being asked (providers/model-tier-job.ts): every cell's standing, the history entry of each decision and
 * of a cell shown worse, the tiers and the episode of a row it changes, and the date of the evaluation. They are the server's one table of models and name no account: the job reads counts
 * across every owner and writes none of their rows, and no id of anybody's object reaches these tables through a route
 * (tenant-isolation-runner-cases.ts, `model_tier_add`).
 */
export const WRITE_TRAP = `
  CREATE TABLE "tenant_census_write" (
    "seq" bigserial PRIMARY KEY,
    "tbl" text NOT NULL,
    "op" text NOT NULL,
    "row" jsonb
  );
  CREATE FUNCTION "tenant_census_note_write"() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    INSERT INTO "tenant_census_write" ("tbl", "op", "row")
    VALUES (TG_TABLE_NAME, TG_OP, CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END);
    RETURN NULL;
  END $$;
  DO $$
  DECLARE t record;
  BEGIN
    FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND NOT c.relispartition
               AND c.relname NOT IN ('tenant_census_write', '_prisma_migrations', 'apiserver_process', 'runner_mass_disconnect', 'drive_usage',
                                     'model_tier', 'model_tier_event', 'model_tier_adaptive_state', 'run_event_ping_sweep')
    LOOP
      EXECUTE format(
        'CREATE TRIGGER "tenant_census_write" AFTER INSERT OR UPDATE OR DELETE ON %I '
        'FOR EACH ROW EXECUTE FUNCTION "tenant_census_note_write"()', t.relname);
      EXECUTE format(
        'CREATE TRIGGER "tenant_census_truncate" AFTER TRUNCATE ON %I '
        'FOR EACH STATEMENT EXECUTE FUNCTION "tenant_census_note_write"()', t.relname);
    END LOOP;
  END $$;
`;

/**
 * Stops the census server's singleton sweeps (realtime/control-plane-leader.ts) for as long as the census's own connection
 * is open: it asks for their lock, and ends the connection the server holds it on. A sweep writes on a timer, for what
 * earlier requests left waiting: a card not yet pushed (`owner_card_push`), a mention not yet delivered. Each would be read
 * as a write of whichever request it fell beside. What a request writes itself is noted as before.
 */
export async function takeSingletonSweeps(sql: Client, db: PrismaClient): Promise<void> {
  const { rows: [{ pid }] } = await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS "pid"');
  const taken = sql.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [SINGLETON_SWEEPS_LOCK]);
  await db.$queryRaw`
    SELECT pg_terminate_backend("pid") FROM "pg_locks"
     WHERE "locktype" = 'advisory' AND "granted" AND "objsubid" = 1 AND "pid" <> ${pid}::int
       AND "database" = (SELECT "oid" FROM "pg_database" WHERE "datname" = current_database())
       AND ("classid"::bigint << 32) | "objid"::bigint = hashtextextended(${SINGLETON_SWEEPS_LOCK}, 0)`;
  await taken;
}

/**
 * A census server's environment with Orbit Cloud's sandboxes, services and browsers on, which there is no cluster for: the guards
 * that answer 404 while a switch is off let every request through, and what would change a sandbox or service is refused 409.
 * The guard of an account's plan lets its requests through too; nothing else reads billing as on.
 */
export function switchedOn(dir: string): { NODE_OPTIONS: string } {
  const preload = path.join(dir, 'switches-on.cjs');
  writeFileSync(preload, `require(${JSON.stringify(require.resolve('reflect-metadata'))});
const built = ${JSON.stringify(path.resolve(__dirname, '..', 'managed-runners'))};
const { ConflictException } = require(${JSON.stringify(require.resolve('@nestjs/common'))});
require(built + '/browser-state.js').ManagedRunnerBrowserEnabledGuard.prototype.canActivate = () => true;
require(${JSON.stringify(path.resolve(__dirname, '..', 'accounts', 'billing-switch.js'))}).BillingEnabledGuard.prototype.canActivate = () => true;
const { SandboxControl } = require(built + '/sandbox-control.js');
const { ServiceControl } = require(built + '/service-control.js');
const refuse = async () => { throw new ConflictException('the census runs no sandbox'); };
const sub = new Proxy({}, { get: () => refuse });
const previews = new Proxy({ on: false }, { get: (own, name) => own[name] ?? refuse });
const cluster = new Proxy({ deploymentId: 'census', enabled: true, previews, secrets: sub }, { get: (own, name) => own[name] ?? refuse });
Object.defineProperty(SandboxControl.prototype, 'available', { get: () => true });
SandboxControl.prototype.lifecycle = () => cluster;
Object.defineProperty(ServiceControl.prototype, 'available', { get: () => true });
ServiceControl.prototype.requireLifecycle = () => cluster;
`);
  return { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${preload}`.trim() };
}

/** The route's path with its parameters filled in, under /api, and its query. */
export function pathOf(route: string, request: TenantRequest): string {
  let path = route.slice(route.indexOf(' ') + 1);
  for (const param of paramsOf(route)) path = path.replace(`:${param}`, encodeURIComponent(String(request.params[param])));
  const query = request.query ? `?${new URLSearchParams(request.query)}` : '';
  return `/api${path}${query}`;
}

export const methodOf = (route: string) => route.slice(0, route.indexOf(' '));

/** A request with a file, as multipart/form-data with the one `file` field the upload route reads. */
export function upload(
  server: Apiserver,
  method: string,
  path: string,
  headers: Record<string, string>,
  file: NonNullable<TenantRequest['file']>,
  fields: Record<string, string> = {},
): Promise<Reply> {
  const boundary = `census-${randomUUID()}`;
  const textParts = Object.entries(fields).map(
    ([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
  const payload = Buffer.from(
    `${textParts.join('')}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n`
      + `Content-Type: ${file.type}\r\n\r\n${file.content}\r\n--${boundary}--\r\n`,
  );
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1', port: server.port, path, method, agent: false,
        headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': payload.length },
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on('data', (chunk: Buffer) => parts.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8');
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json, text, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/**
 * The answer to whatever names a task list (common/task-lists-removed.ts). It is given before the routes, alike to
 * everybody and for every id, so it refuses a stranger and says nothing of whose the list was.
 */
export const listsRemoved = (reply: Reply) => reply.status === 410 && reply.json?.code === TASK_LISTS_REMOVED;

/**
 * An answer as text with what differs between any two answers spelled one way — every id, in either
 * spelling, every instant, digest and cursor, the seq a session gives each new turn, a live
 * duration measured from an instant (B's objects are older than B2's by however long the fixtures
 * took), and B2's names for its objects, which are B's with a 2 — so that the answer to an id of A's
 * and the answer to an id that names nothing compare on everything else: the status, the words,
 * which fields are there and what the rest of them hold.
 */
export const answerOf = (reply: Reply) =>
  `${reply.status} ${reply.text}`
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\b[0-9a-f]{64}\b/g, '<digest>')
    .replace(/\beyJ[0-9A-Za-z_-]+/g, '<cursor>')
    .replace(/\b[0-9A-Za-z]{20,22}\b/g, '<id>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<instant>')
    .replace(/"seq":\d+/g, '"seq":<n>')
    .replace(/"waitMs":\d+/g, '"waitMs":<ms>')
    .replace(/\bb2(?=[ -])/g, 'b');

/** An account of the run's: a user, and a JWT of theirs. */
export interface CensusAccount {
  userId: string;
  email: string;
  bearer: string;
  /** The team account its requests name in X-Orbit-Account; its own when absent. */
  accountId?: string;
}

/** What `who`'s requests carry: their token, and the account they act in when it is not their own. */
export const headersOf = (who: CensusAccount): Record<string, string> => ({
  authorization: `Bearer ${who.bearer}`,
  ...(who.accountId && { 'x-orbit-account': who.accountId }),
});

/** What the census stands its accounts up in: the run's tag, the database both ways, the server. */
export interface CensusWorld {
  run: string;
  db: PrismaClient;
  sql: Client;
  server: Apiserver;
  jwt: JwtService;
}

/** The token of a runner `runner()` made: its row stores this one's hash. */
export const runnerTokenOf = (runnerId: string, run: string) => `${runnerId}-${run}`;

/**
 * The shared work names the private work every way one piece of work names another, and the private work the shared; and
 * a private task failed. By itself, because integration-enqueue-done-sites.spec.ts and project-status-write-sites.spec.ts
 * read a top-level function whole: the one below writes DONE of other rows, and would count as a door that completes these.
 */
async function nameEachOther({ db, sql }: Pick<CensusWorld, 'db' | 'sql'>, work: string, shared: Tenant, made: Tenant): Promise<void> {
  const [ownerId, now] = [made.userId, new Date()];
  // Past the triggers that keep a task's state and where it came from as they were written.
  await sql.query('SET session_replication_role = replica');
  for (const [from, to] of [[shared, made], [made, shared]]) {
    await sql.query(`UPDATE "task" SET source_task_id = $2, source_session_id = $3, discovered_from_project_id = $4 WHERE id = $1`,
      [from.taskId, to.taskId, to.sessionId, to.projectId]);
  }
  await sql.query(`UPDATE "task" SET status = 'FAILED', labels = $2 WHERE id = $1`, [made.spare.taskId, [`${work} label`]]);
  await sql.query('RESET session_replication_role');
  for (const [from, to] of [[shared, made], [made, shared]]) {
    await db.taskDependency.create({ data: { taskId: from.spare.taskId, dependsOnTaskId: to.dependencyTaskId } });
    await db.task.update({ where: { id: from.taskId }, data: { creatorSessionId: to.sessionId } });
    await db.task.update({ where: { id: from.dependencyTaskId }, data: { listId: shared.listId } });
    await db.project.update({ where: { id: from.projectId }, data: { originSessionId: to.sessionId } });
    await db.session.update({ where: { id: from.spare.sessionId }, data: { parentSessionId: to.sessionId, lastUserFromSessionId: to.sessionId } });
    await db.taskComment.update({ where: { id: from.commentId }, data: { sessionId: to.sessionId } });
    const [askingId, payloadDigest] = [randomUUID(), createHash('sha256').update(from.projectId).digest('hex')];
    await db.projectHandoffApproval.create({ data: {
      id: randomUUID(), ownerId, fromProjectId: from.projectId, toProjectId: to.projectId, kind: 'FILE_TASK', payloadDigest,
      crossingKey: handoffCrossingKey({ ownerId, fromProjectId: from.projectId, toProjectId: to.projectId, kind: 'FILE_TASK', subjectTaskId: null, payloadDigest }),
      state: 'PENDING', title: `${work} crossing`, requestedBySessionId: from.sessionId, requestedAt: now,
    } });
    await db.sessionRequest.create({ data: {
      id: askingId, ownerId, fromSessionId: from.sessionId, toSessionId: to.sessionId, turnId: randomUUID(), clientTurnId: `census-request-${askingId}`,
      requestPreview: `${work} request`, replyBy: new Date(now.getTime() + 3_600_000),
    } });
  }
}

export function censusFixtures({ run: RUN, db: plain, sql, server, jwt }: CensusWorld) {
  type Account = CensusAccount;
  /** The person making each team's objects, whose the work among them is (docs/team-design.md §5): a row written here says so, as the server's own writes do. */
  const making = new Map<string, string>();
  const named = <A extends { data: object }, R>({ args, query }: { args: A; query: (args: A) => R }): R => {
    const person = making.get((args.data as { ownerId?: string }).ownerId ?? '');
    return query({ ...args, data: { ...(person && { requestedById: person }), ...args.data } });
  };
  const db = plain.$extends({ query: {
    session: { create: named }, task: { create: named }, project: { create: named }, schedule: { create: named },
  } }) as unknown as PrismaClient;
  const pats = new PatService(db as unknown as PrismaService);
  const attempts = new SessionAttemptService(db as unknown as PrismaService, new ConvergenceLedgerService(db as unknown as PrismaService));

  const api = (who: Account, method: string, path: string, body?: unknown): Promise<Reply> =>
    call(server, method, path, undefined, body, headersOf(who));
  const ok = (reply: Reply, what: string): Reply => {
    assert.ok(reply.status >= 200 && reply.status < 300, `${what} answered ${reply.status}: ${reply.text}`);
    return reply;
  };
  const idOf = (reply: Reply, what: string): string => toUuid(ok(reply, what).json.id);

  async function account(name: string, role: 'ADMIN' | 'MEMBER'): Promise<Account> {
    const userId = randomUUID();
    const email = `tenant-${name}-${RUN}@tenant-isolation.invalid`;
    await db.user.create({ data: { id: userId, email, name: `Tenant ${name}`, passwordHash: hashPassword(`password-${RUN}`), role } });
    return { userId, email, bearer: await jwt.signAsync({ sub: userId, email }) };
  }

  /** A TEAM account and its members, straight into the tables, with any role: accounts/team-accounts.pg.spec.ts makes one as a person does. No user row has its id. */
  async function team(name: string, members: ReadonlyArray<readonly [Account, AccountRole]>): Promise<string> {
    const { id } = await db.account.create({
      data: {
        id: randomUUID(), kind: 'TEAM', name: `Team ${name}`, slug: `${name}-${RUN}`, plan: 'TEAM', seats: 5,
        members: { create: members.map(([who, role]) => ({ userId: who.userId, role })) },
      },
    });
    return id;
  }

  /** A runner row, as an approved machine leaves one; offline, so nothing is dispatched to it. */
  async function runner(ownerId: string, name: string): Promise<string> {
    const id = randomUUID();
    await db.runner.create({
      data: {
        id,
        ownerId,
        name,
        tokenHash: createHash('sha256').update(runnerTokenOf(id, RUN)).digest('hex'),
        engines: [{
          engine: 'codex',
          installed: true,
          auth: 'yes',
          accounts: [{ id: 'c0ffee01', name: 'Census', auth: 'yes', home: `/census/.codex-accounts/c0ffee01` }],
        }],
      },
    });
    return id;
  }

  async function workspace(ownerId: string, runnerId: string, name: string): Promise<string> {
    const id = randomUUID();
    await db.workspace.create({ data: { id, ownerId, runnerId, name, enabled: true } });
    await db.workspaceMachine.create({
      data: { workspaceId: id, runnerId, ownerId, position: 0, workDir: '' },
    });
    return id;
  }

  /** A session that has run and waits for its next message, as a runner leaves one. In a team, name the person who made it. */
  async function session(ownerId: string, workspaceId: string, runnerId: string, title: string, creatorId = ownerId): Promise<string> {
    const id = randomUUID();
    const machine = await db.workspaceMachine.findFirst({
      where: { workspaceId, runnerId, deletedAt: null },
      select: { id: true },
    });
    await db.session.create({
      data: {
        id,
        title,
        prompt: title,
        ownerId,
        creatorId,
        requestedById: creatorId,
        workspaceId,
        assignedRunnerId: runnerId,
        workspaceMachineId: machine?.id ?? null,
        startedAt: new Date(),
        runtimeSessionId: `runtime-${id}`,
      },
    });
    return id;
  }

  /** A set of objects. In a team its work is shared with every member, unless it is `private` to the one who makes it. */
  async function tenant(who: Account, name: string, scope: 'shared' | 'private' = 'shared'): Promise<Tenant> {
    // What the set's work is called, and what is said in it.
    const work = scope === 'private' ? `${PRIVATE_WORD} ${name}` : name;
    // What the account owns, and what is the person's whichever account they act in.
    const ownerId = who.accountId ?? who.userId;
    const personId = who.userId;
    if (who.accountId) making.set(ownerId, personId);
    const as = (method: string, path: string, body?: unknown) => api(who, method, `/api${path}`, body);

    const runnerId = await runner(ownerId, `${name}-runner`);
    const workspaceId = await workspace(ownerId, runnerId, `${name}-workspace`);
    const machine = await db.workspaceMachine.findFirstOrThrow({ where: { workspaceId, deletedAt: null } });
    const [agentRuleId, workspaceRuleId] = [randomUUID(), randomUUID()];
    for (const id of [agentRuleId, workspaceRuleId]) {
      await db.workspacePermissionRule.create({ data: { id, workspaceId, toolName: 'Bash', ruleContent: `census ${id}` } });
    }

    // Whom the member routes name: somebody else in a team; in a person's own account, which holds nobody else, the person.
    const teamMemberId = who.accountId ? (await account(`${name}-member`, 'MEMBER')).userId : personId;
    if (who.accountId) await db.accountMember.create({ data: { accountId: ownerId, userId: teamMemberId, role: 'MEMBER' } });
    const { id: teamInviteId } = await db.accountInvite.create({ data: {
      accountId: ownerId, email: `${name}-${RUN}-invited@tenant-isolation.invalid`, role: 'MEMBER', invitedById: personId,
      tokenHash: createHash('sha256').update(`${name}-${RUN}`).digest('hex'), tokenEnc: encryptSecret(`${name}-${RUN}`),
      expiresAt: new Date(Date.now() + 86_400_000),
    } });

    const asker = await account(`${name}-asker`, 'MEMBER');
    // An account has one link at a time, and a second set of its own (privateSet) is asked for by the same one.
    const { id: joinLinkId } = await db.accountJoinLink.findFirst({ where: { accountId: ownerId, revokedAt: null } }) ?? await db.accountJoinLink.create({ data: {
      accountId: ownerId, createdById: personId, tokenHash: createHash('sha256').update(`${name}-${RUN}-link`).digest('hex'), tokenEnc: encryptSecret(`${name}-${RUN}-link`),
    } });
    const { id: joinRequestId } = await db.accountJoinRequest.create({ data: { accountId: ownerId, linkId: joinLinkId, userId: asker.userId } });

    const sessionId = await session(ownerId, workspaceId, runnerId, `${work} session`, personId);
    const approvalId = randomUUID();
    await db.approval.create({ data: { id: approvalId, sessionId, toolName: 'Bash', input: { command: 'true' } } });
    const turnId = randomUUID();
    await db.conversationTurn.create({ data: { id: turnId, sessionId, seq: 2, clientTurnId: `census-queued-${turnId}`, content: `${work} queued` } });
    // A SubAgent run of the session that has ended: what POST /sessions/:id/subagents/:runId/stop names. Ended, so the
    // owner's own stop is answered past the lookup (applied: false) and writes nothing.
    const { id: subagentRunId } = await db.subagentRun.create({ data: {
      ownerId, sessionId, toolUseId: 'toolu_census_subagent', type: 'general', definitionSource: 'builtin', decision: {}, status: 'DONE',
    }, select: { id: true } });
    // A file the run changed, and one it wrote under its uploads and mentioned, as a runner leaves them.
    const artifactPath = `/census/.orbit/uploads/${sessionId}/census.txt`;
    await db.session.update({ where: { id: sessionId }, data: { changedFiles: [{ path: 'census.txt', status: 'M' }] } });
    const eventId = randomUUID();
    await db.runEvent.create({ data: { id: eventId, sessionId, seq: 1, type: 'assistant_text', payload: { text: `wrote ${artifactPath}` } } });
    // A reply of the agent's, which Settings › Translation can translate again (reply-translation.ts).
    await db.runEvent.create({ data: { sessionId, seq: 2, type: 'assistant', payload: { text: `the census replied to ${work}` } } });
    // A bg_run job still running, as runner-go background_job.go reports one: the launch pair and its `running` record,
    // so POST /background/jobs/:jobId/stop and GET .../tail name a job the session ran (TENANT_ISOLATION_BG_JOB_ID).
    const bgJob = TENANT_ISOLATION_BG_JOB_ID;
    await db.runEvent.create({ data: { sessionId, seq: 3, type: 'tool_use', payload: {
      id: bgJob, name: 'Bash', input: { command: 'sleep 600', run_in_background: true },
    } } });
    await db.runEvent.create({ data: { sessionId, seq: 4, type: 'tool_result', payload: {
      toolUseId: bgJob, content: `Command running in background with ID: ${bgJob}. Output is being written to: /census/${bgJob}.output. `,
    } } });
    await db.runEvent.create({ data: { sessionId, seq: 5, type: 'background_task', payload: {
      shellId: bgJob, toolUseId: bgJob, status: 'running', kind: 'job', command: 'sleep 600', outputPath: `/census/${bgJob}.output`,
    } } });
    await db.attachment.create({
      data: { ownerId, sessionId, mimeType: 'text/plain', sizeBytes: 6, fileName: 'census.txt', data: Buffer.from('census') },
    });

    const folderId = idOf(await as('POST', '/session-folders', { workspaceId, name: `${name} folder` }), 'a folder');
    const tagId = idOf(await as('POST', '/session-tags', { name: `${name} tag`, color: '#336699' }), 'a tag');

    const task = async (title: string, extra: Record<string, unknown> = {}) =>
      idOf(
        await as('POST', '/tasks', {
          title,
          completionCriterion: 'EXECUTABLE',
          acceptanceCommand: 'true',
          acceptanceExpectedExitCode: 0,
          autoRunWhenReady: false,
          ...extra,
        }),
        `task ${title}`,
      );
    const taskId = await task(`${work} task`);
    const dependencyTaskId = await task(`${work} prerequisite`);
    ok(await as('POST', `/tasks/${taskId}/dependencies`, { dependsOnTaskId: dependencyTaskId }), 'a dependency');
    const commentId = idOf(await as('POST', `/tasks/${taskId}/comments`, { body: `${work} comment` }), 'a comment');
    const attachment = async () => {
      const id = randomUUID();
      await db.attachment.create({ data: { id, ownerId, taskId, mimeType: 'text/plain', sizeBytes: 6, fileName: `${work} census.txt`, data: Buffer.from('census') } });
      return id;
    };

    // No route makes a list any more (common/task-lists-removed.ts), but the rows of those there were are still kept.
    const list = async (title: string, ...versions: number[]) =>
      (await db.taskList.create({
        data: { ownerId, title, revisions: { create: versions.map((version) => ({ version, paused: false, authorType: 'USER' as const, authorId: who.userId })) } },
      })).id;
    const listRevision = 1;
    const listId = await list(`${name} list`, listRevision);

    const criterion = { text: 'the census holds', verificationMethod: 'the census' };
    const project = async (title: string) => idOf(await as('POST', '/projects', { title, acceptanceCriteriaItems: [criterion] }), `project ${title}`);
    const projectId = await project(`${work} project`);
    const projectTaskId = await task(`${work} project task`, { projectId });
    const projectRead = ok(await as('GET', `/projects/${projectId}`), 'the project').json;
    const projectCriterion = { key: projectRead.acceptanceCriteriaItems[0].key, text: projectRead.acceptanceCriteriaItems[0].text };
    // An attempt at the project's task, opened for a session working on it, as dispatch opens one.
    const attemptSessionId = await session(ownerId, workspaceId, runnerId, `${work} attempt session`, personId);
    await db.session.update({ where: { id: attemptSessionId }, data: { taskId: projectTaskId } });
    const attemptOf = await db.task.findUniqueOrThrow({ where: { id: projectTaskId }, select: { title: true, description: true, acceptanceCriteria: true } });
    const attemptId = (await attempts.open(ownerId, projectTaskId, {
      attemptKey: `dispatch:${attemptSessionId}`,
      sessionId: attemptSessionId,
      hypothesis: 'the census',
      progressVector: { ...EMPTY_PROGRESS_VECTOR, scopeHash: scopeHash(attemptOf) },
      observedAt: new Date(),
    })).attempt.id;

    // Evidence on a task judged by it, submitted from the session that did the work.
    const evidenceTaskId = await task(`${work} evidence task`, {
      projectId,
      completionCriterion: 'EVIDENCE_JUDGMENT',
      criterionKey: projectCriterion.key,
      acceptanceCommand: undefined,
      acceptanceExpectedExitCode: undefined,
    });
    const evidenceSessionId = await session(ownerId, workspaceId, runnerId, `${work} evidence session`, personId);
    await db.session.update({ where: { id: evidenceSessionId }, data: { taskId: evidenceTaskId } });
    const toolUseId = `toolu_census_${name}_${RUN}`;
    await db.runEvent.createMany({
      data: [
        { sessionId: evidenceSessionId, seq: 1, type: 'tool_use', payload: { id: toolUseId, name: 'Bash', input: { command: 'true' } } },
        { sessionId: evidenceSessionId, seq: 2, type: 'tool_result', payload: { toolUseId, content: 'ok', isError: false } },
      ],
    });
    ok(
      await as('POST', `/tasks/${evidenceTaskId}/evidence`, {
        sourceSessionId: evidenceSessionId,
        evidence: { ...evidence(`the ${work} fixture`), criterion: projectCriterion, checks: [{ kind: 'TOOL_CALL', ref: toolUseId }] },
      }),
      'evidence',
    );
    const evidenceCommentId = idOf(await as('POST', `/tasks/${evidenceTaskId}/comments`, { body: 'evidence, the old way' }), 'a comment');

    // What a project's coordinator and its machinery leave for the owner: a question, a request to
    // call it done, a blocker, a paused coordinator, a crossing to another project, a merge on offer
    // and a weakening of its criteria — each straight into its table, the way each spec of its own does.
    const later = new Date(Date.now() + 86_400_000);
    const openItem = (kind: string, dedupeKey: string, title: string, payload: object) =>
      db.projectOpenItem.create({
        data: {
          projectId, ownerId, kind, state: 'OPEN', assignee: 'OWNER', assigneeReason: 'DEFAULT', dedupeKey, title,
          payload, waitingSince: new Date(), assignedAt: new Date(), askedBySessionId: sessionId,
        } as never,
      });
    const openItemId = (await openItem('COORDINATOR_QUESTION', `CQ:${randomUUID()}`, `Coordinator asks: ship ${work}?`, {
      question: `ship ${work}?`, options: [], blocksTaskIds: [], ifUnanswered: null,
    })).id;
    const doneRequestItemId = (await openItem(DONE_REQUEST_KIND, DONE_REQUEST_DEDUPE_KEY, DONE_REQUEST_TITLE, {
      criteriaDigest: '0'.repeat(64), stateDigest: '1'.repeat(64), judgment: 'done', gaps: [], warnings: [],
    })).id;
    const blockerId = (await db.projectBlocker.create({
      data: {
        projectId, kind: 'AWAITING_USER_APPROVAL', owner: 'USER', recovery: 'HUMAN', severity: 'CRITICAL',
        requiredAction: 'decide', nextCheckAt: later, subjectType: 'TASK', subjectId: projectTaskId,
        detail: { reason: 'CENSUS' }, dedupeKey: `CENSUS:${projectTaskId}`, lifecycleGeneration: 1n,
        conditionVersion: 'c'.repeat(64), firstSeenAt: new Date(), lastSeenAt: new Date(),
      },
    })).id;
    const fuseEpisodeId = (await db.projectFuseEpisode.create({
      data: {
        projectId, ownerId, generation: 1, dimension: 'SELF_STARTED_TURNS', observed: 31, limitValue: 30,
        windowStart: new Date(Date.now() - 3_600_000), spend: { selfStartedTurns: 31, sessionsOpened: 0, successorRetries: 0 },
        crossingFact: { kind: 'SELF_STARTED_TURN' },
      },
    })).id;
    const handoffTargetId = await project(`${work} handoff target`);
    const handoffId = randomUUID();
    const payloadDigest = 'a'.repeat(64);
    await db.projectHandoffApproval.create({
      data: {
        id: handoffId, ownerId, fromProjectId: projectId, toProjectId: handoffTargetId, kind: 'FILE_TASK', payloadDigest,
        crossingKey: handoffCrossingKey({ ownerId, fromProjectId: projectId, toProjectId: handoffTargetId, kind: 'FILE_TASK', subjectTaskId: null, payloadDigest }),
        state: 'PENDING', title: `${work} crossing`, requestedBySessionId: sessionId, requestedAt: new Date(),
      },
    });
    const codebase = await db.projectCodebase.create({
      data: {
        ownerId, projectId, canonicalRepoUrl: `https://census.invalid/${name}`, upstreamRef: 'refs/heads/main',
        integrationRef: `refs/heads/project/${projectId}`, refAuthority: 'REMOTE', remoteName: 'origin',
        integrationRefSource: 'DEFAULT_RULE', integrationStartedAt: new Date(),
      },
    });
    // A LANDING session and its landing subject (§2.9 LS1): the address the landing page and its
    // check log are read through. It is the shape `ensureLandingSession` writes — no engine, no
    // runner, the platform's reserved provider, and the subject pointing back at this session.
    const landingSessionId = randomUUID();
    await db.session.create({
      data: {
        id: landingSessionId, title: `${work} landing`, ownerId, creatorId: personId, workspaceId,
        prompt: 'Orbit runs this landing. This conversation is a record, not an engine.',
        sessionKind: 'LANDING', startsTaskWork: false,
        provider: 'orbit', providerBuiltin: true, titleManagedByProject: true,
        dispatchOrigin: 'USER', runSource: 'MANUAL',
      },
    });
    const landingId = randomUUID();
    await db.projectLanding.create({
      data: {
        id: landingId, projectId, ownerId, codebaseId: codebase.id, subject: 'TASK',
        taskId: projectTaskId, episode: 1, sessionId: landingSessionId,
      },
    });
    // A CHANGE a session of the account's asked for on its runner, still waiting for the owner's Apply. A session of
    // its own: the Apply case delivers the answer to the asking session, which seeds that session's opening turn and
    // so would move the census session's turnless artifact onto it before GET /sessions/:id/artifacts reads it.
    const { maxConcurrent: runnerMax } = await db.runner.findUniqueOrThrow({ where: { id: runnerId }, select: { maxConcurrent: true } });
    const changeSessionId = await session(ownerId, workspaceId, runnerId, `${work} change session`, personId);
    const changeRequestId = (await db.ownerRequest.create({
      data: {
        ownerId, askedBySessionId: changeSessionId, kind: 'CHANGE', state: 'PENDING', title: `${name} change`, why: 'census',
        changeSpec: { runnerId, field: 'maxConcurrent', requested: runnerMax + 1, before: runnerMax },
      },
      select: { id: true },
    })).id;
    const promotionId = (await db.projectPromotion.create({
      data: {
        projectId, ownerId, codebaseId: codebase.id, sourceKind: 'PROJECT_BRANCH', sourceRef: `refs/heads/project/${projectId}`,
        sourceSha: 'a'.repeat(40), upstreamRef: 'refs/heads/main', state: 'READY', includedTaskIds: [],
      },
    })).id;
    // A landing of the project's task, still queued: what the job list's Retry names (§2.2 J-T9). It
    // names no session, so no runner of the census is ever handed it. It is also that task's one
    // in-flight landing (`project_integration_job_task_inflight_key`): the landing the runner census's
    // machine holds is of a task of its own (tenant-isolation-runner.pg.spec.ts).
    const integrationJobId = (await db.projectIntegrationJob.create({
      data: {
        projectId, ownerId, codebaseId: codebase.id, kind: 'LAND_TASK', taskId: projectTaskId,
        serialKey: `https://census.invalid/${name}#refs/heads/project/${projectId}`,
        targetRef: `refs/heads/project/${projectId}`, upstreamRef: 'refs/heads/main',
        sourceRef: 'refs/heads/orbit/census', idempotencyKey: `ij:v1:census:${projectId}`,
        // The attempt belongs to the landing subject above, so the landing's log read can name it.
        landingId,
      },
    })).id;
    const contract = await db.projectCompletionContract.findUniqueOrThrow({ where: { projectId } });
    const criteriaIntentId = randomUUID();
    const criteriaCommitToken = randomUUID();
    await db.projectRatifiedActionIntent.create({
      data: {
        id: criteriaIntentId, projectId, ownerId, principalType: 'OWNER', principalId: ownerId, triggerKind: 'MANUAL',
        effectClass: CRITERIA_WEAKENING_EFFECT_CLASS, contractDigest: contract.contractDigest,
        contractRevision: contract.contractRevision, evaluationPlanDigest: contract.evaluationPlanDigest,
        riskPolicyDigest: contract.riskPolicyDigest, permissionDigest: contract.permissionDigest,
        budgetDigest: contract.budgetDigest, recipientDigest: contract.recipientDigest, budgetCharge: 0,
        action: {}, actionDigest: 'f'.repeat(64), idempotencyKey: `census-${criteriaIntentId}`, commitToken: criteriaCommitToken,
      },
    });

    const provider = async (label: string) =>
      idOf(await as('POST', '/providers/mine', { label, baseUrl: 'https://census.invalid/v1', apiKey: `sk-${label}-0123456789`, models: [{ value: 'census-model', label: 'Census model' }] }), `provider ${label}`);
    const providerId = await provider(`${name}-provider`);
    const poolMemberId = await provider(`${name}-pool-member`);
    const poolId = idOf(await as('POST', '/providers/pools', { label: `${name} pool` }), 'a pool');
    // Straight into the table: the route admits only a subscription token on Anthropic's endpoint,
    // whose quota the server would then go and read over the network.
    await db.providerPoolMember.create({ data: { poolId, providerId: poolMemberId, ownerId } });

    const sharedPoolId = idOf(await as('POST', '/providers/shared-pools', { label: `${name} shared pool` }), 'a shared pool');
    ok(await as('POST', `/providers/shared-pools/${sharedPoolId}/keys`, { label: `${name} key`, apiKey: `sk-proj-${name}-shared-${RUN}-0123456789` }), 'a shared key');
    const sharedPoolKeyId = (await db.poolApiKey.findFirstOrThrow({ where: { poolId: sharedPoolId } })).id;
    // A team's pool has the team's members in it already, and nobody is added to it or leaves it by itself.
    let sharedPoolPersonId = teamMemberId;
    if (!who.accountId) {
      const person = await account(`${name}-person`, 'MEMBER');
      ok(await as('POST', `/providers/shared-pools/${sharedPoolId}/people`, { email: person.email }), 'a person');
      sharedPoolPersonId = person.userId;
    }
    const invitee = await account(`${name}-invitee`, 'MEMBER');
    // Somebody else's pool this account was added to.
    const host = await account(`${name}-host`, 'MEMBER');
    const joinedSharedPoolId = who.accountId
      ? sharedPoolId
      : idOf(await api(host, 'POST', '/api/providers/shared-pools', { label: `${name} joined pool` }), 'a joined pool');
    if (!who.accountId) ok(await api(host, 'POST', `/api/providers/shared-pools/${joinedSharedPoolId}/people`, { email: who.email }), 'joining a pool');
    const joinedTeamId = await team(`${name}-joined`, [[host, 'OWNER'], [who, 'MEMBER']]);
    const codexPoolId = idOf(await as('POST', '/providers/pools', { label: `${name} codex pool`, engine: 'codex' }), 'a codex pool');

    const watchId = idOf(
      await as('POST', '/watches', {
        predicateVersion: 1,
        predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'TASK_TERMINAL' },
        targets: [{ kind: 'TASK', id: taskId }],
        action: 'NOTIFY_USER',
      }),
      'a watch',
    );
    // Not due again until it expires: the evaluator's own clock writes nothing while the census runs.
    await sql.query(`UPDATE "watch" SET "next_evaluate_at" = "expires_at" WHERE "id" = $1`, [watchId]);
    const schedules = new SchedulesService(db as unknown as PrismaService);
    const owner = { kind: 'OWNER', ownerId, actorId: personId } as const;
    const scheduled = await schedules.create(owner, {
      workspaceId,
      intent: 'run the census every day',
      title: `${work} schedule`,
      prompt: `Run the ${work} census.`,
      rule: { kind: 'DAILY', time: '10:00' },
      timezone: 'UTC',
      accessLevel: 'CHECK_ONLY',
    });
    assert.ok(scheduled.outcome === 'CREATED', 'a schedule');
    const scheduleId = scheduled.schedule.id;
    // Paused, so that it never comes due: the schedule runner writes nothing while the census runs.
    await schedules.pause(owner, scheduleId);
    const watchDeliveryId = randomUUID();
    await sql.query(
      `INSERT INTO "watch_delivery"("id","kind","watch_id","action","expiry_snapshot","state","attempts","last_error","dead_lettered_at")
       VALUES ($1, 'EXPIRY', $2, 'RESUME_SESSION', '{"evaluatedAt":"2026-01-01T00:00:00.000Z","targets":[]}'::jsonb, 'DEAD_LETTER', 1, 'census', now())`,
      [watchDeliveryId, watchId],
    );

    const wikiSpaceId = idOf(await as('POST', '/wiki/spaces', { title: `${name} wiki` }), 'a wiki space');
    // The wiki as its maintenance runs leave it: a topic with an article of two parts, an entry
    // waiting on its owner, a changeset waiting on its owner, a plan confirmed at version 1 with one
    // document of one section, that document written and its section written again once — the version
    // the rewrite kept — a draft of version 2, and a proposal to change it.
    const wikiTopicId = randomUUID();
    const wikiLeadId = randomUUID();
    const wikiEntryId = randomUUID();
    const wikiChangesetId = randomUUID();
    const wikiChangesetOpId = randomUUID();
    const wikiConfirmedPlanId = randomUUID();
    const wikiPlanProposalId = randomUUID();
    const wikiPlanDocId = randomUUID();
    const wikiPlanSectionId = randomUUID();
    const wikiDocId = randomUUID();
    const wikiDocSectionId = randomUUID();
    const wikiDocVersionId = randomUUID();
    const wiki = (text: string, values: unknown[]) => sql.query(text, values);
    await wiki(`INSERT INTO "wiki_topic"("id","space_id","owner_id","slug","title") VALUES ($1,$2,$3,'census','Census')`, [wikiTopicId, wikiSpaceId, ownerId]);
    await wiki(
      `INSERT INTO "wiki_topic_summary"("id","topic_id","owner_id","part","kind","parent_id","title","body","citations","entry_set_sha256")
       VALUES ($1,$2,$3,0,'article',NULL,'Census','[]','[]',repeat('e',64)),
              (gen_random_uuid(),$2,$3,1,'subtopic',$1,'Census, part one','[]','[]',repeat('e',64))`,
      [wikiLeadId, wikiTopicId, ownerId],
    );
    await wiki(
      `INSERT INTO "wiki_entry"("id","owner_id","space_id","kind","status","trust","current_revision","title","summary","fields","topics")
       VALUES ($1,$2,$3,'concept','proposed','proposed',1,'A census entry','From the census.','{"definition":"x","boundaries":"y"}','{census}')`,
      [wikiEntryId, ownerId, wikiSpaceId],
    );
    await wiki(
      `INSERT INTO "wiki_changeset"("id","owner_id","space_id","origin","status","expires_at") VALUES ($1,$2,$3,'agent','pending',now() + interval '7 days')`,
      [wikiChangesetId, ownerId, wikiSpaceId],
    );
    await wiki(
      `INSERT INTO "wiki_changeset_op"("id","changeset_id","owner_id","seq","op","payload")
       VALUES ($3,$1,$2,0,'add','{"kind":"concept","title":"x","summary":"y","fields":{}}')`,
      [wikiChangesetId, ownerId, wikiChangesetOpId],
    );
    await wiki(
      `INSERT INTO "wiki_plan"("id","space_id","owner_id","version","status","origin","categories","docs_min","docs_max","gate","author_user_id","confirmed_by_user_id","confirmed_at")
       VALUES ($1,$2,$3,1,'confirmed','owner','[]',1,5,'{}',$3,$3,now())`,
      [wikiConfirmedPlanId, wikiSpaceId, ownerId],
    );
    await wiki(
      `INSERT INTO "wiki_plan_doc"("id","plan_id","owner_id","position","category","slug","title","question","length_min","length_max")
       VALUES ($3,$1,$2,0,'census','census','Census','What does the census hold?',100,1000)`,
      [wikiConfirmedPlanId, ownerId, wikiPlanDocId],
    );
    await wiki(
      `INSERT INTO "wiki_plan_section"("id","doc_id","owner_id","position","key","title","kind","covers","length","sources")
       VALUES ($1,$2,$3,0,'census','Census','overview','What the census holds.',100,'{"docs":[],"code":[],"contracts":[],"sessions":null}')`,
      [wikiPlanSectionId, wikiPlanDocId, ownerId],
    );
    await wiki(
      `INSERT INTO "wiki_doc"("id","space_id","owner_id","slug","plan_id","plan_version","plan_doc_id","repo_sha")
       VALUES ($1,$2,$3,'census',$4,1,$5,repeat('c',40))`,
      [wikiDocId, wikiSpaceId, ownerId, wikiConfirmedPlanId, wikiPlanDocId],
    );
    await wiki(
      `INSERT INTO "wiki_doc_section"("id","doc_id","owner_id","key","plan_section_id","material_sha256","blocks","repo_sha")
       VALUES ($1,$2,$3,'census',$4,repeat('d',64),'[{"kind":"paragraph"}]',repeat('c',40))`,
      [wikiDocSectionId, wikiDocId, ownerId, wikiPlanSectionId],
    );
    await wiki(
      `INSERT INTO "wiki_doc_sentence"("id","section_id","owner_id","position","block","text","status")
       VALUES (gen_random_uuid(),$1,$2,0,0,'The census holds one sentence now.','transition')`,
      [wikiDocSectionId, ownerId],
    );
    await wiki(
      `INSERT INTO "wiki_doc_section_version"("id","space_id","owner_id","doc_slug","section_key","blocks","sentences","footnotes",
                                              "repo_sha","material_sha256","generated_at","reason","job_id")
       VALUES ($1,$2,$3,'census','census','[{"kind":"paragraph"}]',
               '[{"block":0,"text":"The census held another sentence.","status":"transition","notes":[],"newTokens":[],"withdrawn":null}]','[]',
               repeat('b',40),repeat('e',64),now(),'maintenance',gen_random_uuid())`,
      [wikiDocVersionId, wikiSpaceId, ownerId],
    );
    await wiki(
      `INSERT INTO "wiki_plan"("id","space_id","owner_id","version","status","origin","base_version","categories","docs_min","docs_max","gate","author_user_id")
       VALUES (gen_random_uuid(),$1,$2,2,'draft','owner',1,'[]',1,5,'{}',$2)`,
      [wikiSpaceId, ownerId],
    );
    await wiki(
      `INSERT INTO "wiki_plan_proposal"("id","space_id","owner_id","base_version","reason","change","facts","gate","author_session_id")
       VALUES ($1,$2,$3,1,'the census','{}','[]','{}',$4)`,
      [wikiPlanProposalId, wikiSpaceId, ownerId, sessionId],
    );
    // A wiki chat of the space (`session.wiki_chat_space_id`, written with the row) and one card its agent drafted: a
    // rewrite of the written census section, which the owner's presses below can apply, undo and leave seen.
    const wikiChatId = randomUUID();
    await db.session.create({
      data: {
        id: wikiChatId,
        title: `${work} wiki chat`,
        prompt: `${work} wiki chat`,
        ownerId,
        creatorId: personId,
        workspaceId,
        assignedRunnerId: runnerId,
        startedAt: new Date(),
        runtimeSessionId: `runtime-${wikiChatId}`,
        wikiChatSpaceId: wikiSpaceId,
      },
    });
    const wikiChatDraftId = randomUUID();
    await wiki(
      `INSERT INTO "wiki_chat_draft"("id","owner_id","space_id","session_id","kind","rationale","sections","rewrites")
       VALUES ($1,$2,$3,$4,'rewrite','The census section lags behind main.','[{"doc":"census","key":"census"}]','[{"doc":"census","key":"census"}]')`,
      [wikiChatDraftId, ownerId, wikiSpaceId, wikiChatId],
    );
    // And an applied plan card of the chat (C17): its press changed the census section's covers and made version 99, which
    // the plan never reached, so the plan has moved past it — its Undo is refused, and its Try again asks for no build.
    const wikiPlanCardId = randomUUID();
    await wiki(
      `INSERT INTO "wiki_chat_draft"("id","owner_id","space_id","session_id","kind","rationale","change","sections","decision","decided_at")
       VALUES ($1,$2,$3,$4,'plan','The census section should say who it is for.',$5::jsonb,'[{"doc":"census","key":"census"}]','applied',now())`,
      [wikiPlanCardId, ownerId, wikiSpaceId, wikiChatId, JSON.stringify({
        baseVersion: 1,
        version: 99,
        docs: [{
          category: 'census', slug: 'census', title: 'Census', question: 'What does the census hold?', audience: [], scopeIn: [], scopeOut: [],
          length: { min: 100, max: 1000 }, protected: false,
          sections: [{ key: 'census', title: 'Census', kind: 'overview', covers: 'What the census holds, for a first-time reader.', length: 100, sources: {} }],
        }],
        categories: [],
      })],
    );

    const deviceUserCode = `${name.toUpperCase()}${RUN.slice(0, 4)}-CNSS`.slice(0, 9);
    await db.deviceEnrollment.create({
      data: {
        deviceCodeHash: createHash('sha256').update(`${deviceUserCode}-${RUN}`).digest('hex'),
        userCode: deviceUserCode,
        name: `${name}-runner`,
        hostname: `${name}.census.invalid`,
        status: 'APPROVED',
        runnerId,
        approvedById: personId,
        accountId: ownerId,
        approvedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    // One session asking another of the same account a question (sessions/session-request.ts).
    const cliLoginUserCode = `cli-${name}-${RUN}`;
    await db.patDeviceLogin.create({
      data: {
        deviceCodeHash: createHash('sha256').update(`${cliLoginUserCode}-device`).digest('hex'),
        userCode: cliLoginUserCode,
        name: `${name} cli`,
        scopes: ['tasks:read'],
        hostname: `${name}.census.invalid`,
        status: 'APPROVED',
        decidedById: personId,
        decidedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    const setupCode = createHash('sha256').update(`${name}-${RUN}`).digest('hex').toUpperCase().replace(/0/g, '2').replace(/1/g, '3');
    const feishuSetupUserCode = `FS${setupCode.slice(0, 3)}-${setupCode.slice(3, 8)}`;
    await db.feishuSetupSession.create({
      data: {
        userCode: feishuSetupUserCode,
        pollTokenHash: createHash('sha256').update(`${feishuSetupUserCode}-poll-${name}`).digest('hex'),
        platform: 'FEISHU',
        appId: `cli_${createHash('sha256').update(`feishu-setup-${name}-${RUN}`).digest('hex').slice(0, 16)}`,
        requesterIp: '127.0.0.1',
        status: 'APPROVED',
        decidedById: personId,
        accountId: ownerId,
        decidedAt: new Date(),
        approvalExpiresAt: new Date(Date.now() + 600_000),
        pollExpiresAt: new Date(Date.now() + 1_800_000),
      },
    });
    // The same code on both platforms' tables: each has its own.
    const dingtalkSetupUserCode = feishuSetupUserCode;
    await db.dingTalkSetupSession.create({
      data: {
        userCode: dingtalkSetupUserCode,
        pollTokenHash: createHash('sha256').update(`${dingtalkSetupUserCode}-dingtalk-poll-${name}`).digest('hex'),
        clientId: `ding${createHash('sha256').update(`dingtalk-setup-${name}-${RUN}`).digest('hex').slice(0, 16)}`,
        requesterIp: '127.0.0.1',
        status: 'APPROVED',
        decidedById: personId,
        accountId: ownerId,
        decidedAt: new Date(),
        approvalExpiresAt: new Date(Date.now() + 600_000),
        pollExpiresAt: new Date(Date.now() + 1_800_000),
      },
    });
    const device = await db.deviceToken.create({
      data: {
        userId: personId, token: `census-${name}-${RUN}`, platform: 'android', environment: 'production',
        bundleId: 'io.orbitd.android', installationId: randomUUID(),
      },
    });
    const sessionRequestId = randomUUID();
    await db.sessionRequest.create({
      data: {
        id: sessionRequestId,
        ownerId,
        fromSessionId: await session(ownerId, workspaceId, runnerId, `${work} asking session`, personId),
        toSessionId: sessionId,
        turnId: randomUUID(),
        clientTurnId: `census-request-${sessionRequestId}`,
        requestPreview: `${work} request`,
        replyBy: new Date(Date.now() + 3_600_000),
      },
    });

    const adminSubject = await account(`${name}-subject`, 'MEMBER');
    const adminSubjectTokenId = (await pats.issue(adminSubject.userId, { name: 'subject token', scopes: ['tasks:read'], expiresInDays: 30, createdVia: 'WEB' })).id;
    await db.userAvatar.create({
      data: { userId: adminSubject.userId, mimeType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
    });
    // A report the subject sent from the assistant, with one screenshot (Admin → User feedback).
    const userFeedbackId = randomUUID();
    const userFeedbackImageId = randomUUID();
    const userFeedbackUpdateId = randomUUID();
    const userFeedbackReplyId = randomUUID();
    await db.attachment.create({ data: { id: userFeedbackImageId, ownerId: adminSubject.userId, mimeType: 'image/png', sizeBytes: 6, data: Buffer.from('census') } });
    await db.helpAskConversation.create({
      data: {
        ownerId: adminSubject.userId, title: 'census', status: 'answered',
        feedback: {
          create: {
            id: userFeedbackId, ownerId: adminSubject.userId, kind: 'bug', title: 'census', report: 'census', description: 'census',
            attachmentIds: [userFeedbackImageId], sentAt: new Date(), updates: { create: [{ id: userFeedbackUpdateId, note: 'census' }, { id: userFeedbackReplyId, note: 'census', fromSender: true }] },
          },
        },
      },
    });
    const adminProvider = async (label: string) => {
      const id = randomUUID();
      await db.modelProvider.create({
        data: { id, slug: `${label}-${RUN}`, label, baseUrl: 'https://census.invalid/v1', apiKeyEnc: encryptSecret(`sk-${label}`),
          models: [{ value: 'census-model', label: 'Census model' }] },
      });
      return id;
    };

    // The drive: a folder, a file in it with two replaced versions (an empty overwrite each), and files deleted to Trash.
    const drive = new DriveService(db as never);
    const driveFolder = await drive.createFolder(ownerId, { name: `${name} census folder` });
    const driveFile = await drive.createFile(ownerId, { parentId: driveFolder.id, name: 'census.txt' });
    const driveOverwrite = async () => (await drive.commit(ownerId, {
      commitId: randomUUID(), entryId: driveFile.id, mode: 'OVERWRITE', chunks: [], writer: OWNER_WRITER,
    })).replacedVersionId!;
    const driveVersionId = await driveOverwrite();
    const spareDriveVersionId = await driveOverwrite();
    const driveTrashed = async (label: string) =>
      (await drive.moveToTrash(ownerId, (await drive.createFile(ownerId, { parentId: driveFolder.id, name: `${label}.txt` })).id)).trashGroupId;
    const driveTrashGroupId = await driveTrashed('in-trash');
    const spareDriveTrashGroupId = await driveTrashed('deleted-for-good');
    const spareDriveRestoreGroupId = await driveTrashed('restored');
    const spareDriveRestoreItemEntryId = (await drive.createFile(ownerId, { parentId: driveFolder.id, name: 'restored-alone.txt' })).id;
    const spareDriveRestoreItemGroupId = (await drive.moveToTrash(ownerId, spareDriveRestoreItemEntryId)).trashGroupId;
    const driveUpload = async (declaredSize: number) =>
      (await new DriveChunksService(db as never, undefined as never).openStaging(ownerId, {
        source: 'OWNER_UPLOAD', parentId: driveFolder.id, name: 'upload.bin', declaredSize,
      })).id;
    const driveUploadId = await driveUpload(10);
    // An agent's directory sync of this account's runner (docs/drive-directory-sync-design.md S4).
    const driveSyncId = (await db.driveSync.create({ data: { ownerId, runnerId, sourceName: 'census', destPath: '/census' } })).id;
    // A Drive chat (drive/drive-chat-changes.ts): a group made and a group held, both empty, and an overwrite question.
    const driveChatId = randomUUID();
    await db.session.create({
      data: {
        id: driveChatId, title: `${work} drive chat`, prompt: 'sort my files', ownerId, creatorId: personId, workspaceId,
        assignedRunnerId: runnerId, openedBy: 'DRIVE_CHAT',
      },
    });
    const driveChatTurnId = randomUUID();
    const driveChatGroupId = (await db.driveChatChangeGroup.create({
      data: { ownerId, sessionId: driveChatId, turnId: driveChatTurnId, status: 'DONE' },
    })).id;
    const driveChatHeldGroupId = (await db.driveChatChangeGroup.create({
      data: { ownerId, sessionId: driveChatId, turnId: driveChatTurnId, status: 'PENDING', held: true },
    })).id;
    const questionSource = await drive.createFile(ownerId, { parentId: driveFolder.id, name: 'question-source.txt' });
    const questionTarget = await drive.createFile(ownerId, { parentId: driveFolder.id, name: 'question-target.txt' });
    const questionFile = (entryId: string, path: string) => ({
      entryId, path, sizeBytes: 0, modifiedAt: new Date().toISOString(), lastWriter: { kind: 'OWNER', sessionId: null, sessionTitle: null },
    });
    const driveChatQuestionId = (await db.driveChatQuestion.create({
      data: {
        ownerId, sessionId: driveChatId, turnId: driveChatTurnId, sourceEntryId: questionSource.id, targetEntryId: questionTarget.id,
        destParentId: driveFolder.id, destName: 'question-target.txt',
        moving: questionFile(questionSource.id, '/question-source.txt'), existing: questionFile(questionTarget.id, '/question-target.txt'),
      },
    })).id;
    const spareDriveCompleteUploadId = await driveUpload(0);
    const spareDriveAbandonUploadId = await driveUpload(10);
    const spareDriveEntryId = (await drive.createFile(ownerId, { parentId: driveFolder.id, name: 'spare.txt' })).id;

    const shareTaskId = await task(`${work} shared task`);
    ok(await as('PUT', `/tasks/${shareTaskId}/share`, {}), 'a share link');
    const shareLinkId = (await db.shareLink.findFirstOrThrow({ where: { ownerId, taskId: shareTaskId } })).id;

    // A Feishu app of the account's, switched off so no replica connects it, and two groups connected to it (§8.1).
    const { appId: feishuAppId } = await db.feishuApp.upsert({
      where: { ownerId }, update: {},
      create: { ownerId, platform: 'FEISHU', appId: `cli_census_${randomUUID().replace(/-/g, '').slice(0, 16)}`, appSecretEnc: 'census:not:a-secret', enabled: false },
    });
    const feishuChatRoute = async (chat: string) => (await db.feishuChatRoute.create({
      data: {
        ownerId, appId: feishuAppId, chatId: `oc_${chat}_${randomUUID().slice(0, 8)}`, chatName: `${name} ${chat}`,
        workspaceId, permissionMode: 'default', enabled: true, confirmedAt: new Date(),
      },
    })).id;
    const feishuChatRouteId = await feishuChatRoute('group');
    const spareFeishuChatRouteId = await feishuChatRoute('spare-group');
    // A DingTalk app of the account's, switched off for the same reason (docs/design/dingtalk-bot.md §3).
    const dingtalkApp = await db.dingTalkApp.upsert({
      where: { ownerId }, update: {},
      create: { ownerId, clientId: `ding${randomUUID().replace(/-/g, '').slice(0, 16)}`, clientSecretEnc: 'census:not:a-secret', enabled: false },
    });
    // And two groups connected to it (§5).
    const dingtalkChatRoute = async (chat: string) => (await db.dingTalkChatRoute.create({
      data: { appId: dingtalkApp.id, conversationId: `cid-${chat}-${randomUUID().slice(0, 8)}`, workspaceId, permissionMode: 'default', enabled: true, confirmedAt: new Date() },
    })).id;
    const dingtalkChatRouteId = await dingtalkChatRoute('group');
    const spareDingtalkChatRouteId = await dingtalkChatRoute('spare-group');
    // Two other accounts invited to reply in the session (docs/session-guests-design.md): one the owner invites again, one
    // the owner's remove takes out.
    const guest = async (label: string) => {
      const invited = await account(`${name}-${label}`, 'MEMBER');
      await db.sessionGuest.create({ data: { sessionId, ownerId, userId: invited.userId } });
      return invited;
    };
    const guestEmail = (await guest('guest')).email;
    const spareGuestUserId = (await guest('guest-spare')).userId;

    const purgedSessionId = await session(ownerId, workspaceId, runnerId, `${work} trashed session`, personId);
    await db.session.update({ where: { id: purgedSessionId }, data: { deletedAt: new Date() } });

    // On a team's runner the login is its member's, and so are the resets of it (docs/team-design.md §6.2).
    if (who.accountId) await db.runnerLogin.create({ data: { runnerId, accountId: ownerId, engine: 'codex', slot: 'c0ffee01', userId: personId } });
    const codexResetOperationId = randomUUID();
    await sql.query(
      `INSERT INTO "codex_rate_limit_reset_operation"
         ("id","owner_id","runner_id","account_fingerprint","account_slot","client_request_id","provider_idempotency_key","consume_state",
          "consume_outcome","refresh_state","created_at","updated_at","consume_confirmed_at","completed_at")
       VALUES ($1,$2,$3,$4,'c0ffee01',gen_random_uuid(),gen_random_uuid(),'CONFIRMED','nothingToReset','NOT_REQUIRED',now(),now(),now(),now())`,
      [codexResetOperationId, ownerId, runnerId, `cxa1_${'1'.repeat(32)}`],
    );

    const made: Tenant = {
      userId: ownerId,
      personId,
      runnerId,
      runnerAccount: { engine: 'codex', account: 'c0ffee01' },
      codexAccount: 'c0ffee01',
      codexResetOperationId,
      deviceUserCode,
      cliLoginUserCode,
      feishuSetupUserCode,
      dingtalkSetupUserCode,
      deviceToken: device.token,
      deviceRegistrationId: device.id,
      workspaceId,
      agentRuleId,
      machineId: machine.id,
      workspaceRuleId,
      sessionId,
      evidenceSessionId,
      approvalId,
      turnId,
      subagentRunId,
      eventId,
      eventSeq: 1,
      replyEventSeq: 2,
      sessionRequestId,
      folderId,
      tagId,
      attachmentId: await attachment(),
      taskId,
      commentId,
      evidenceTaskId,
      evidenceCommentId,
      dependencyTaskId,
      listId,
      listRevision,
      projectId,
      projectTaskId,
      landingSessionId,
      attemptId,
      projectCriterionId: toUuid(projectRead.acceptanceCriteriaItems[0].id),
      openItemId,
      doneRequestItemId,
      blockerId,
      fuseEpisodeId,
      handoffId,
      promotionId,
      changeRequestId,
      integrationJobId,
      criteriaIntentId,
      criteriaCommitToken,
      providerId,
      poolId,
      poolMemberId,
      codexPoolId,
      sharedPoolId,
      joinedSharedPoolId,
      inviteeEmail: invitee.email,
      teamMemberId,
      teamInviteId,
      joinRequestId,
      joinedTeamId,
      sharedPoolKeyId,
      sharedPoolPersonId,
      watchId,
      watchDeliveryId,
      scheduleId,
      wikiSpaceId,
      wikiEntryId,
      wikiChangesetId,
      wikiChangesetOpId,
      wikiPlanProposalId,
      wikiPlanVersion: 2,
      wikiArticleSlug: 'census',
      wikiArticlePart: 1,
      wikiDocSlug: 'census',
      wikiDocSectionKey: 'census',
      wikiDocVersionId,
      wikiChatId,
      wikiChatDraftId,
      wikiPlanCardId,
      wikiTopicSlug: 'census',
      feishuChatRouteId,
      dingtalkChatRouteId,
      guestEmail,
      adminSubjectId: adminSubject.userId,
      adminSubjectTokenId,
      userFeedbackId,
      userFeedbackUpdateId,
      userFeedbackReplyId,
      userFeedbackImageId,
      adminProviderId: await adminProvider(`${name}-admin-provider`),
      driveFolderId: driveFolder.id,
      driveFileId: driveFile.id,
      driveVersionId,
      driveTrashGroupId,
      driveUploadId,
      driveSyncId,
      driveChatId,
      driveChatGroupId,
      driveChatHeldGroupId,
      driveChatQuestionId,
      spare: {
        accessTokenId: idOf(await as('POST', '/access-tokens', { name: `${name} spare`, scopes: ['tasks:read'] }), 'a token'),
        adminProviderId: await adminProvider(`${name}-admin-provider-spare`),
        adminSubjectId: (await account(`${name}-subject-spare`, 'MEMBER')).userId,
        agentId: await workspace(ownerId, runnerId, `${name}-spare-agent`),
        workspaceId: await workspace(ownerId, runnerId, `${name}-spare-workspace`),
        attachmentId: await attachment(),
        // Its own, because the owner's delete from Settings → Storage really removes it.
        storedFileId: await attachment(),
        projectId: await project(`${work} spare project`),
        providerId: await provider(`${name}-spare-provider`),
        poolId: idOf(await as('POST', '/providers/pools', { label: `${name} spare pool` }), 'a spare pool'),
        sharedPoolId: idOf(await as('POST', '/providers/shared-pools', { label: `${name} spare shared pool` }), 'a spare shared pool'),
        runnerId: await runner(ownerId, `${name}-spare-runner`),
        folderId: idOf(await as('POST', '/session-folders', { workspaceId, name: `${name} spare folder` }), 'a spare folder'),
        sessionId: await session(ownerId, workspaceId, runnerId, `${work} spare session`, personId),
        purgedSessionId,
        trashedWikiSpaceId: await (async () => {
          const id = idOf(await as('POST', '/wiki/spaces', { title: `${name} spare wiki` }), 'a spare wiki');
          ok(await as('DELETE', `/wiki/spaces/${id}`), 'moving the spare wiki to Trash');
          return id;
        })(),
        tagId: idOf(await as('POST', '/session-tags', { name: `${name} spare tag`, color: '#663399' }), 'a spare tag'),
        shareLinkId,
        feishuChatRouteId: spareFeishuChatRouteId,
        dingtalkChatRouteId: spareDingtalkChatRouteId,
        guestUserId: spareGuestUserId,
        listId: await list(`${name} spare list`),
        taskId: await task(`${work} spare task`),
        driveEntryId: spareDriveEntryId,
        driveCompleteUploadId: spareDriveCompleteUploadId,
        driveAbandonUploadId: spareDriveAbandonUploadId,
        driveVersionId: spareDriveVersionId,
        driveTrashGroupId: spareDriveTrashGroupId,
        driveRestoreGroupId: spareDriveRestoreGroupId,
        driveRestoreItemGroupId: spareDriveRestoreItemGroupId,
        driveRestoreItemEntryId: spareDriveRestoreItemEntryId,
      },
    };
    if (who.accountId && scope === 'shared') {
      for (const table of ['session', 'task', 'project', 'schedule']) await sql.query(`UPDATE "${table}" SET visibility = 'TEAM' WHERE owner_id = $1`, [ownerId]);
    }
    return made;
  }

  /**
   * A member's private set, and what beside a `Tenant`'s objects the private-row census asks about: rows only the routes
   * read by hand name (`PrivateRows`), and links between its work and `shared`'s, each way, for an answer about the one
   * to say something of the other by.
   */
  async function privateSet(who: Account, name: string, shared: Tenant): Promise<PrivateSet> {
    const made = await tenant(who, name, 'private');
    const ownerId = made.userId;
    const [work, now] = [`${PRIVATE_WORD} ${name}`, new Date()];
    const id = async (row: Promise<{ id: string }>) => (await row).id;

    const conditionId = await id(db.condition.create({ data: {
      ownerId, workspaceId: made.workspaceId, taskId: made.dependencyTaskId, probeCommand: 'true', compareOp: 'EXIT_ZERO',
      text: `${work} condition`, approvedCommandHash: 'census', approvedAt: now, state: 'ENDED', endedAt: now,
    } }));
    const scheduleRunId = await id(db.scheduleRun.create({ data: {
      scheduleId: made.scheduleId, scheduleRevision: 1, plannedAt: now, trigger: 'MANUAL', state: 'NO_CHANGE', startedAt: now, endedAt: now,
      summary: `${work} run`,
    } }));
    // Its session asks to change the schedule, and for another.
    const schedules = new SchedulesService(db as unknown as PrismaService);
    const asking = { kind: 'SESSION', ownerId, sessionId: made.sessionId } as const;
    const changed = await schedules.update(asking, made.scheduleId, { title: `${work} schedule, changed`, rule: { kind: 'EVERY', minutes: 60, time: '00:00', weekdays: ['MON', 'TUE', 'WED'] } });
    const drafted = await schedules.create(asking, {
      intent: `${work} draft`, title: `${work} schedule, new`, prompt: work, rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel: 'CHECK_ONLY',
    });
    assert.ok(changed.outcome === 'PENDING' && drafted.outcome === 'PENDING', 'two cards');
    const [scheduleRequestId, scheduleDraftId] = [changed.request.id, drafted.request.id];
    const { codebaseId, id: landingId } = await db.projectLanding.findFirstOrThrow({ where: { projectId: made.projectId } });
    const candidateId = await id(db.projectLandingCandidate.create({ data: {
      projectId: made.projectId, ownerId, codebaseId, landingId, serialKey: `census:${made.projectId}`, policyRevision: 1,
      upstreamRef: 'refs/heads/main', state: 'AWAITING_OWNER', ownerBrief: `${work} candidate`,
    } }));
    const planId = await id(db.projectLandingPlan.create({ data: {
      candidateId, ownerId, candidateCommitSha: 'a'.repeat(40), candidateTreeSha: 'b'.repeat(40), riskLevel: 'LOW', rationale: `${work} plan`,
    } }));
    const planStepId = await id(db.projectLandingPlanStep.create({ data: { planId, candidateId, ownerId, kind: 'AGENT_CHECK', name: work, why: 'census', spec: {} } }));
    const holdId = await id(db.landingHold.create({ data: {
      ownerId, repoKey: 'https://git.invalid/census', branchRef: 'refs/heads/main', projectId: made.projectId, rootCandidateId: candidateId, candidateId,
      state: 'REQUESTED', requestedAt: now,
      requestFacts: { checkMinutes: null, movesDuringChecks: 0, movesLast24Hours: 0, defaultLimitMinutes: 180, maxLimitMinutes: 180 },
    } }));
    // Asked in a session of its own, as the CHANGE above is, and for its reason.
    const askingId = await session(ownerId, made.workspaceId, made.runnerId, `${work} asking session`, who.userId);
    const askRequestId = await id(db.ownerRequest.create({ data: {
      ownerId, askedBySessionId: askingId, kind: 'MANUAL_STEP', state: 'PENDING', title: `${work} request`, why: 'census',
    } }));
    const secretRequestId = await id(db.ownerRequest.create({ data: {
      ownerId, askedBySessionId: made.sessionId, kind: 'SECRET', state: 'DONE', resolvedAt: now, title: `${name} key`, why: 'census',
      secretSpec: { name: `${name} key`, runnerId: made.runnerId, envVar: 'CENSUS_KEY' },
    } }));
    const secretGrantId = randomUUID();
    await db.ownerRequestSecret.create({ data: {
      id: secretGrantId, ownerId, requestId: secretRequestId, runnerId: made.runnerId, sessionId: made.sessionId, name: 'CENSUS_KEY', exposure: 'ENV',
      state: 'ACTIVE', valueEnc: sealOwnerSecret(randomUUID(), grantAad(secretGrantId, ownerId, made.runnerId)), deliveredAt: now, expiresAt: new Date(now.getTime() + 86_400_000),
    } });
    const matchId = await id(db.watchMatch.create({ data: { watchId: made.watchId, generation: 1, reason: 'census', predicateVersion: 1, perTargetSnapshot: {} } }));
    const matchDeliveryId = await id(db.watchDelivery.create({ data: { kind: 'MATCH', matchId, action: 'RESUME_SESSION', state: 'DEAD_LETTER', deadLetteredAt: now } }));
    // The entry waiting on the owner in the set's wiki is what its session proposes there: nobody has accepted it yet.
    await sql.query(`UPDATE "wiki_changeset" SET session_id = $2 WHERE id = $1`, [made.wikiChangesetId, made.sessionId]);
    await sql.query(`UPDATE "wiki_changeset_op" SET result_entry_id = $2, result_revision = 1, payload = payload || $3 WHERE id = $1`,
      [made.wikiChangesetOpId, made.wikiEntryId, { title: `${work} entry`, summary: `${work} entry` }]);
    await sql.query(`UPDATE "wiki_entry" SET title = $2, summary = $2 WHERE id = $1`, [made.wikiEntryId, `${work} entry`]);
    // The model its task was given, for the report on that.
    await db.taskRouteDecision.create({ data: {
      ownerId, taskId: made.evidenceTaskId, sessionId: made.evidenceSessionId, requestToken: 'census', applied: true, policyVersion: 1, level: 'M',
      provider: 'census', model: 'census-model', baseline: {}, features: {}, reasons: [],
    } });
    // And the model a SubAgent of its session ran on, for what the Providers page says of that one.
    await db.subagentRun.update({ where: { id: made.subagentRunId }, data: { attempts: [{ engine: 'claude', provider: 'census', model: 'census-model' }] } });
    const sandboxId = randomUUID();
    await sql.query(
      `INSERT INTO "managed_sandbox"("id","account_id","runs_for_session_id","deployment_id","purpose","image_ref","pvc_name","cpu","memory_mib","disk_gib","state","stopped_at")
       VALUES ($1::uuid,$2,$3,'census',$4,'census',$1::text,1000,1024,10,'STOPPED',now())`,
      [sandboxId, ownerId, made.sessionId, `${work} sandbox`],
    );
    await nameEachOther({ db, sql }, work, shared, made);

    // The private work in the team's shared places: its workspace and runner, a folder and a tag, a file and its sync, its wiki.
    const elsewhereId = await session(ownerId, shared.workspaceId, shared.runnerId, `${work} session elsewhere`, who.userId);
    await db.session.update({ where: { id: elsewhereId }, data: { folderId: shared.folderId, importedAt: now } });
    await db.sessionTagLink.create({ data: { sessionId: elsewhereId, tagId: shared.tagId } });
    await db.driveEntry.update({ where: { id: shared.driveFileId }, data: { lastWriterKind: 'AGENT', lastWriterSessionId: made.sessionId } });
    await db.driveSync.update({ where: { id: shared.driveSyncId }, data: { sessionId: made.sessionId, destEntryId: shared.driveFolderId, filesDone: 1 } });
    // Its session read back what it proposed, and doubts an entry the team has accepted. Nobody has answered the doubt.
    await db.wikiExposure.create({ data: { ownerId, entryId: made.wikiEntryId, revision: 1, sessionId: made.sessionId, channel: 'get' } });
    const { id: doubtedEntryId } = await db.wikiEntry.create({ data: {
      ownerId, spaceId: shared.wikiSpaceId, kind: 'concept', status: 'active', trust: 'confirmed', currentRevision: 1, challenged: true, title: 'A doubted census entry',
      summary: 'From the census.', fields: { definition: 'x', boundaries: 'y' }, topics: [shared.wikiTopicSlug],
    } });
    await db.wikiChangeset.create({ data: {
      ownerId, spaceId: shared.wikiSpaceId, sessionId: made.sessionId, origin: 'agent', status: 'pending', expiresAt: new Date(now.getTime() + 7 * 86_400_000),
      ops: { create: { seq: 0, op: 'challenge', entryId: doubtedEntryId, payload: { reason: `${work} doubt` } } },
    } });
    // What Claude Code kept of it on the shared runner's disk, as the runner last answered for that directory.
    await db.runner.update({ where: { id: shared.runnerId }, data: {
      claudeHistoryPath: '/census', claudeHistoryStatus: 'done', claudeHistoryAt: now,
      claudeHistoryResult: {
        workDir: '/census', windowDays: 30, conversations: 1, bytes: 1, events: 2,
        transcripts: [{ claudeSessionId: `runtime-${elsewhereId}`, title: `${work} transcript`, lastActiveAt: now.toISOString(), messages: 2 }],
      },
    } });
    // A runner of the team's that is stopping while it holds the private work. Its last beat is a day ahead, so that it
    // stays online: nothing marks it lost while the census runs.
    const stoppingId = await runner(ownerId, `${name}-stopping-runner`);
    await db.runner.update({ where: { id: stoppingId }, data: { status: 'ONLINE', heartbeatDraining: true, lastHeartbeatAt: new Date(now.getTime() + 86_400_000) } });
    const waitingId = await session(ownerId, await workspace(ownerId, stoppingId, `${name}-stopping-workspace`), stoppingId, `${work} waiting session`, who.userId);
    await db.conversationTurn.create({ data: { sessionId: waitingId, seq: 1, clientTurnId: `census-waiting-${waitingId}`, content: `${work} waiting` } });
    return {
      ...made,
      stoppingRunnerId: stoppingId,
      doubtedEntryId,
      rows: {
        conditionId, scheduleRunId, scheduleRequestId, scheduleDraftId, candidateId, planStepId, holdId, askRequestId, secretGrantId, secretRequestId,
        matchDeliveryId, sandboxId,
      },
    };
  }

  return { api, ok, idOf, account, team, runner, workspace, session, tenant, privateSet };
}
