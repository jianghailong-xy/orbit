/**
 * Tier 2 (Server) Option B2 ("pointer-from-page, state-from-door"): server-projected timeline
 * markers and `?around=<isoTimestamp|markerId>` on `GET /sessions/:id/events/page`, exercised over
 * real HTTP against a real PostgreSQL instance.
 *
 * Covers:
 *   1. Projection of session and project timeline markers across all supported sources
 *      (criteria_decision_receipt, evidence_decision_receipt, acceptance_confirmation_receipt,
 *      owner_decision_receipt, reviewer_return, promotion_receipt, promotion_blocked,
 *      closed_question, project_done_receipt, permission_mode_change, permission_mode_refusal,
 *      open_item open + settled, owner_request, crossing_batch, schedule_card, schedule_record,
 *      schedule_run_report).
 *   2. Page boundary invariants: `'head'` emitted ONLY when `before === null` (page 1);
 *      contiguous pages partition `[windowStartTs, nextEventTs)` with zero gaps and zero
 *      duplicates; live tail markers (`after === null`) vs. bounded detached slices (`after !== null`).
 *   3. Coordinator handoff clean-start boundary (`session.createdAt`): historical/terminal project
 *      records stamped before a successor coordinator's `createdAt` are excluded, while live open
 *      standing items (open exceptions and pending crossing batches) remain reachable.
 *   4. `?around=<isoTimestamp|markerId>`: centers detached pages on markers and timestamps,
 *      handles pre-first-event (`'head'`) markers and empty sessions, enforces 404 on unknown /
 *      cross-tenant / pre-handoff historical markers, and preserves 400 on malformed input.
 *   5. Security & isolation: never leaks `commitToken`, `crossingKey`, secret ciphertexts, or
 *      owner-only action credentials anywhere in marker payloads.
 *   6. Runner-owned `run_event` immutability: zero rows inserted into or altered in `run_event`
 *      across all page reads.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-timeline-markers.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { PrismaClient } from '@prisma/client';
import {
  PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE,
  type TimelineMarker,
  uuidToBase62,
} from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionTagsService } from '../session-tags/session-tags.service';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

interface Harness {
  base: string;
  sql: Client;
  prisma: PrismaClient;
  app: INestApplication;
  bearers: Map<string, string>;
}

let harness: Promise<Harness> | undefined;

const LIFECYCLE = new Set([
  'then',
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
]);

const unreachable = (name: string): unknown =>
  new Proxy({}, {
    get: (_target, key) => {
      if (typeof key === 'symbol' || LIFECYCLE.has(key)) return undefined;
      return () => {
        throw new Error(`${name}.${key} is not part of a transcript page read`);
      };
    },
  });

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const prisma = prismaClientFor(URL!);
    const bearers = new Map<string, string>();
    const sessions = new SessionsService(
      prisma as unknown as PrismaService,
      unreachable('queue') as never,
      unreachable('realtime') as never,
    );

    @Module({
      controllers: [SessionsController],
      providers: [
        { provide: SessionsService, useValue: sessions },
        { provide: PrismaService, useValue: prisma },
        { provide: RealtimeService, useValue: unreachable('realtime') },
        { provide: SessionTagsService, useValue: unreachable('tags') },
        { provide: MergeReceiptService, useValue: unreachable('mergeReceipts') },
        { provide: AutoRetryService, useValue: unreachable('autoRetry') },
        JwtAuthGuard,
        Reflector,
        {
          provide: JwtService,
          useValue: {
            verifyAsync: async (token: string) => {
              const sub = bearers.get(token);
              if (!sub) throw new Error('not a bearer this run issued');
              return { sub, email: `${sub}@markers.invalid` };
            },
          },
        },
      ],
    })
    class TimelineMarkersModule {}

    const app = await NestFactory.create(TimelineMarkersModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
    app.useGlobalInterceptors(new PublicIdInterceptor());
    await app.listen(0, '127.0.0.1');
    return { base: await app.getUrl(), sql, prisma, app, bearers };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const { app, prisma, sql } = await harness;
  await app.close().catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
  await sql.end().catch(() => undefined);
});

interface Answer {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function page(h: Harness, bearer: string, sessionId: string, query: string): Promise<Answer> {
  const response = await fetch(
    `${h.base}/api/sessions/${uuidToBase62(sessionId)}/events/page?${query}`,
    { headers: { authorization: `Bearer ${bearer}` } },
  );
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

function expectStatus(answer: Answer, status: number, why: string): void {
  assert.equal(answer.status, status, `${why}: answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 500)}`);
}

// ── fixture helpers ──────────────────────────────────────────────────────────────────────────────

const T0 = Date.parse('2026-12-20T12:00:00.000Z');
const atMin = (minutes: number): Date => new Date(T0 + minutes * 60_000);
/** Format UTC ISO string so node-pg writes identical UTC instants into both TIMESTAMP(3) and TIMESTAMPTZ(3). */
const iso = (d: Date | null | undefined): string | null => d?.toISOString() ?? null;
const hash64 = (ch: string): string => ch.repeat(64);
const sha40 = (ch: string): string => ch.repeat(40);

async function createAccount(h: Harness, name: string): Promise<{ id: string; bearer: string }> {
  const id = randomUUID();
  await h.sql.query(`INSERT INTO "user"("id","email","name","password_hash") VALUES ($1,$2,$3,'x')`, [
    id,
    `timeline-markers-${id}@markers.invalid`,
    name,
  ]);
  h.bearers.set(`bearer-${id}`, id);
  return { id, bearer: `bearer-${id}` };
}

async function createSession(
  h: Harness,
  ownerId: string,
  opts: { createdAt: Date; taskId?: string | null; runSource?: string | null; scheduleRunId?: string | null },
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "session"("id","title","prompt","owner_id","creator_id","task_id","run_source","schedule_run_id","turn_state","dispatch_origin","created_at","updated_at")
     VALUES ($1,'markers','p',$2,$2,$3,$4,$5,NULL,'USER',$6,$6)`,
    [id, ownerId, opts.taskId ?? null, opts.runSource ?? 'MANUAL', opts.scheduleRunId ?? null, iso(opts.createdAt)],
  );
  return id;
}

async function insertEvent(
  h: Harness,
  sessionId: string,
  seq: number,
  type: string,
  payload: unknown,
  createdAt: Date,
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "run_event"("id","session_id","seq","type","payload","created_at")
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, sessionId, seq, type, JSON.stringify(payload), iso(createdAt)],
  );
  return id;
}

async function createProject(
  h: Harness,
  ownerId: string,
  opts: {
    title: string;
    coordinatorSessionId?: string | null;
    status?: 'OPEN' | 'DONE';
    doneBy?: string | null;
    doneAt?: Date | null;
  },
): Promise<{ id: string; codebaseId: string }> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "project"("id","title","goal","owner_id","status","done_by","done_at","done_criteria_digest","coordinator_session_id","created_at","updated_at")
     VALUES ($1,$2,'goal',$3,$4,$5,$6,$7,$8,$9,$9)`,
    [
      id,
      opts.title,
      ownerId,
      opts.status ?? 'OPEN',
      opts.doneBy ?? null,
      iso(opts.doneAt),
      opts.doneBy ? hash64('d') : null,
      opts.coordinatorSessionId ?? null,
      iso(atMin(-100)),
    ],
  );
  const codebaseId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_codebase"("id","project_id","owner_id","slot","canonical_repo_url","upstream_ref","integration_ref","ref_authority","created_at","updated_at")
     VALUES ($1,$2,$3,'primary','https://example.invalid/repo','refs/heads/main','refs/heads/project/test','REMOTE',$4,$4)`,
    [codebaseId, id, ownerId, iso(atMin(-100))],
  );
  return { id, codebaseId };
}

async function createTask(
  h: Harness,
  ownerId: string,
  opts: { title: string; projectId?: string | null; completionCriterion: string },
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "task"("id","title","description","owner_id","creator_type","creator_id","project_id","status","completion_criterion","created_at","updated_at")
     VALUES ($1,$2,'desc',$3,'USER',$3,$4,'OPEN',$5,$6,$6)`,
    [id, opts.title, ownerId, opts.projectId ?? null, opts.completionCriterion, iso(atMin(-90))],
  );
  return id;
}

async function insertCriteriaDecision(
  h: Harness,
  ownerId: string,
  projectId: string,
  decidedAt: Date,
  decision: 'APPROVE' | 'REJECT',
  commitTokenSecret: string,
  note: string,
): Promise<string> {
  const intentId = randomUUID();
  const contractRes = await h.sql.query<{
    contract_digest: string;
    contract_revision: string;
    evaluation_plan_digest: string;
    risk_policy_digest: string;
    permission_digest: string;
    budget_digest: string;
    recipient_digest: string;
  }>(
    `SELECT "contract_digest","contract_revision","evaluation_plan_digest","risk_policy_digest",
            "permission_digest","budget_digest","recipient_digest"
       FROM "project_completion_contract"
      WHERE "project_id" = $1`,
    [projectId],
  );
  const c = contractRes.rows[0]!;
  await h.sql.query(
    `INSERT INTO "project_ratified_action_intent"(
       "id","project_id","owner_id","principal_type","principal_id","trigger_kind","effect_class",
       "contract_digest","contract_revision","evaluation_plan_digest","risk_policy_digest",
       "permission_digest","budget_digest","recipient_digest","budget_charge","action","action_digest",
       "idempotency_key","commit_token","created_at"
     ) VALUES ($1,$2,$3::uuid,'OWNER',$3::text,'MANUAL','CRITERIA_WEAKENING',$4,$5,$6,$7,$8,$9,$10,1,$11,$12,$13,$14,$15)`,
    [
      intentId,
      projectId,
      ownerId,
      c.contract_digest,
      c.contract_revision,
      c.evaluation_plan_digest,
      c.risk_policy_digest,
      c.permission_digest,
      c.budget_digest,
      c.recipient_digest,
      JSON.stringify({ request: { proposed: [] }, baseline: { seal: hash64('a') } }),
      hash64('a'),
      `idem-${intentId}`,
      commitTokenSecret,
      iso(new Date(decidedAt.getTime() - 1000)),
    ],
  );
  await h.sql.query(
    `INSERT INTO "project_criteria_decision"(
       "intent_id","project_id","owner_id","decision","decided_by_id","base_seal","resulting_seal","note","decided_at"
     ) VALUES ($1,$2,$3,$4,$3,$5,$6,$7,$8)`,
    [
      intentId,
      projectId,
      ownerId,
      decision,
      hash64('a'),
      decision === 'APPROVE' ? hash64('b') : hash64('a'),
      note,
      iso(decidedAt),
    ],
  );
  return intentId;
}

async function insertAcceptanceConfirmation(
  h: Harness,
  ownerId: string,
  projectId: string,
  confirmedAt: Date,
  startedWith: unknown = null,
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_standard_set_confirmation"(
       "id","project_id","owner_id","criteria_digest","criteria_material","confirmed_at","confirmed_by_id","started_with"
     ) VALUES ($1,$2,$3,$4,'[]'::jsonb,$5,$3,$6)`,
    [id, projectId, ownerId, hash64('c'), iso(confirmedAt), startedWith ? JSON.stringify(startedWith) : null],
  );
  return id;
}

async function insertEvidenceDecision(
  h: Harness,
  ownerId: string,
  taskId: string,
  decidingSessionId: string,
  revision: number,
  decidedAt: Date,
  decision: 'CONFIRM' | 'SEND_BACK',
  note: string,
): Promise<{ evidenceId: string; decisionId: string }> {
  const evidenceId = randomUUID();
  const decisionId = randomUUID();
  const digest = hash64('e');
  const critRev = hash64('f');
  await h.sql.query(
    `INSERT INTO "task_completion_evidence"(
       "id","task_id","owner_id","revision","criterion_revision","criterion","evidence_digest","evidence",
       "actor_type","actor_id","source_session_id","submitted_at"
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'AGENT',$3,$9,$10)`,
    [
      evidenceId,
      taskId,
      ownerId,
      revision,
      critRev,
      JSON.stringify({ kind: 'EVIDENCE_JUDGMENT', text: 'Verify' }),
      digest,
      JSON.stringify({ claim: 'done', checks: [], gaps: [] }),
      randomUUID(),
      iso(new Date(decidedAt.getTime() - 1000)),
    ],
  );
  await h.sql.query(
    `INSERT INTO "task_evidence_decision"(
       "id","task_id","owner_id","evidence_id","criterion_revision","evidence_digest","decision","note",
       "decided_at","decided_by_type","decided_by_id","deciding_session_id"
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'USER',$3,$10)`,
    [decisionId, taskId, ownerId, evidenceId, critRev, digest, decision, note, iso(decidedAt), decidingSessionId],
  );
  return { evidenceId, decisionId };
}

async function insertPromotion(
  h: Harness,
  ownerId: string,
  projectId: string,
  codebaseId: string,
  opts: {
    state: 'MERGED' | 'BLOCKED';
    sourceRef: string;
    at: Date;
    blockedReason?: string;
    createdAt?: Date;
  },
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_promotion"(
       "id","project_id","owner_id","codebase_id","source_kind","source_ref","source_sha","upstream_ref",
       "state","confirmed_by_user_id","confirmed_at","decided_at","merged_sha","merged_at","blocked_reason","created_at","updated_at"
     ) VALUES ($1,$2,$3,$4,'PROJECT_BRANCH',$5,$6,'refs/heads/main',$7,$8,$9,$10,$11,$12,$13,$14,$14)`,
    [
      id,
      projectId,
      ownerId,
      codebaseId,
      opts.sourceRef,
      sha40('1'),
      opts.state,
      opts.state === 'MERGED' ? ownerId : null,
      opts.state === 'MERGED' ? iso(opts.at) : null,
      opts.state === 'BLOCKED' ? iso(opts.at) : null,
      opts.state === 'MERGED' ? sha40('2') : null,
      opts.state === 'MERGED' ? iso(opts.at) : null,
      opts.blockedReason ?? null,
      iso(opts.createdAt ?? opts.at),
    ],
  );
  return id;
}

async function insertOpenItem(
  h: Harness,
  ownerId: string,
  projectId: string,
  opts: {
    kind: string;
    title: string;
    state: 'OPEN' | 'RESOLVED';
    resolution?: string | null;
    waitingSince: Date;
    escalatedAt?: Date | null;
    resolvedAt?: Date | null;
    payload?: unknown;
    answer?: unknown;
  },
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_open_item"(
       "id","project_id","owner_id","kind","state","assignee","assignee_reason","dedupe_key","title","payload",
       "waiting_since","assigned_at","escalated_at","resolution","resolved_at","resolved_by","answer","created_at","updated_at"
     ) VALUES ($1,$2,$3,$4,$5,'OWNER','ESCALATED',$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$9,$9)`,
    [
      id,
      projectId,
      ownerId,
      opts.kind,
      opts.state,
      `key-${id}`,
      opts.title,
      JSON.stringify(opts.payload ?? {}),
      iso(opts.waitingSince),
      iso(opts.escalatedAt),
      opts.resolution ?? null,
      iso(opts.resolvedAt),
      opts.state === 'RESOLVED' ? 'USER' : null,
      opts.answer ? JSON.stringify(opts.answer) : null,
    ],
  );
  return id;
}

async function insertCrossing(
  h: Harness,
  ownerId: string,
  opts: {
    fromProjectId: string;
    toProjectId: string | null;
    kind: 'FILE_TASK' | 'MOVE_TASK' | 'DEPEND_ON_TASK';
    state: 'PENDING' | 'APPROVED' | 'DENIED';
    requestedBySessionId: string;
    requestedAt: Date;
    decidedAt?: Date | null;
    crossingKey: string;
    title: string;
    subjectTaskId?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  const subjectTaskId = opts.kind === 'FILE_TASK' ? null : (opts.subjectTaskId ?? randomUUID());
  const expiresAt = opts.state === 'APPROVED' && opts.decidedAt
    ? new Date(opts.decidedAt.getTime() + 3600_000)
    : null;
  await h.sql.query(
    `INSERT INTO "project_handoff_approval"(
       "id","owner_id","from_project_id","to_project_id","kind","subject_task_id","payload_digest","crossing_key",
       "state","title","requested_by_session_id","requested_at","decided_by","decided_by_user_id","decided_at","expires_at"
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      id,
      ownerId,
      opts.fromProjectId,
      opts.toProjectId,
      opts.kind,
      subjectTaskId,
      hash64('p'),
      opts.crossingKey,
      opts.state,
      opts.title,
      opts.requestedBySessionId,
      iso(opts.requestedAt),
      opts.state === 'PENDING' ? null : 'USER',
      opts.state === 'PENDING' ? null : ownerId,
      iso(opts.decidedAt),
      iso(expiresAt),
    ],
  );
  return id;
}

async function insertPermissionModeChange(
  h: Harness,
  sessionId: string,
  opts: { fromMode: string | null; toMode: string; cause: string; createdAt: Date },
): Promise<string> {
  const id = randomUUID();
  const res = await h.sql.query<{ seq: string }>(
    `INSERT INTO "session_permission_mode_change"("id","session_id","from_mode","to_mode","cause","created_at")
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING "seq"`,
    [id, sessionId, opts.fromMode, opts.toMode, opts.cause, iso(opts.createdAt)],
  );
  return res.rows[0]!.seq;
}

async function insertOwnerRequest(
  h: Harness,
  ownerId: string,
  sessionId: string,
  opts: { kind: string; state: string; title: string; createdAt: Date; withSecret?: string },
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "owner_request"("id","owner_id","asked_by_session_id","kind","state","title","why","created_at","updated_at")
     VALUES ($1,$2,$3,$4,$5,$6,'needed',$7,$7)`,
    [id, ownerId, sessionId, opts.kind, opts.state, opts.title, iso(opts.createdAt)],
  );
  if (opts.withSecret) {
    await h.sql.query(
      `INSERT INTO "owner_request_secret"("id","request_id","owner_id","session_id","name","exposure","state","value_enc","expires_at","created_at","updated_at")
       VALUES ($1,$2,$3,$4,'API_TOKEN','ENV','PENDING_DELIVERY',$5,$6,$7,$7)`,
      [randomUUID(), id, ownerId, sessionId, opts.withSecret, iso(new Date(opts.createdAt.getTime() + 3600_000)), iso(opts.createdAt)],
    );
  }
  return id;
}

function assertNoCredentialLeak(payload: unknown, secretLiterals: readonly string[], label: string): void {
  const forbiddenKeys = new Set([
    'commitToken',
    'commit_token',
    'crossingKey',
    'crossing_key',
    'valueEnc',
    'value_enc',
    'secretGrants',
    'secretSpec',
  ]);
  const walk = (node: unknown, path: string): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      for (const secret of secretLiterals) {
        assert.ok(!node.includes(secret), `${label}: leaked secret literal at ${path}`);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${path}[${index}]`));
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        assert.ok(!forbiddenKeys.has(k), `${label}: forbidden key ${k} present at ${path}`);
        walk(v, `${path}.${k}`);
      }
    }
  };
  walk(payload, '$');
}

async function snapshotRunEvents(h: Harness): Promise<Array<{ session_id: string; seq: number; id: string; type: string }>> {
  const res = await h.sql.query<{ session_id: string; seq: number; id: string; type: string }>(
    `SELECT session_id, seq, id, type FROM "run_event" ORDER BY session_id, seq`,
  );
  return res.rows;
}

// ── 1. Multi-page boundaries, 'head' only on page 1, live tail vs detached, all sources, security ──

test('projects markers across pages without gaps or duplicates, emits head only on page 1, leaks no tokens, and never mutates run_event', { skip }, async () => {
  const h = await boot();
  const owner = await createAccount(h, 'owner');
  const other = await createAccount(h, 'other');

  // Coordinator session created at T+0, with 6 events at T+10, T+20, T+30, T+40, T+50, T+60.
  const sessionId = await createSession(h, owner.id, { createdAt: atMin(0) });
  const project = await createProject(h, owner.id, {
    title: 'Main Project',
    coordinatorSessionId: sessionId,
    status: 'DONE',
    doneBy: 'OWNER',
    doneAt: atMin(55),
  });
  const sourceProject = await createProject(h, owner.id, { title: 'Source Project' });
  const taskId = await createTask(h, owner.id, { title: 'Verify projection', projectId: project.id, completionCriterion: 'EVIDENCE_JUDGMENT' });

  await insertEvent(h, sessionId, 1, 'user', { text: 'msg 1' }, atMin(10));
  await insertEvent(h, sessionId, 2, 'assistant', { text: 'msg 2' }, atMin(20));
  await insertEvent(h, sessionId, 3, 'user', { text: 'msg 3' }, atMin(30));
  await insertEvent(h, sessionId, 4, 'assistant', { text: 'msg 4' }, atMin(40));
  await insertEvent(h, sessionId, 5, 'system', {
    subtype: PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE,
    mode: 'default',
    requested: 'auto',
    reason: 'CLI rejected auto mode',
  }, atMin(50));
  await insertEvent(h, sessionId, 6, 'assistant', { text: 'msg 6' }, atMin(60));

  const commitTokenSecret = randomUUID();
  const crossingKeySecret = hash64('9');
  const secretEncLiteral = 'encrypted-top-secret-blob-xyz';

  // Head marker (between session.createdAt=0 and event 1=10 -> must appear as 'head' ONLY on page 1!).
  const acceptanceId = await insertAcceptanceConfirmation(h, owner.id, project.id, atMin(5), { mode: 'AUTO' });

  // Inside Page 1 (events 1..3, T+10..T+30, nextEventTs = T+40):
  const criteriaIntentId = await insertCriteriaDecision(h, owner.id, project.id, atMin(15), 'APPROVE', commitTokenSecret, 'Approved criterion update');
  await insertEvidenceDecision(h, owner.id, taskId, sessionId, 2, atMin(25), 'CONFIRM', 'Verified checks');
  // Strictly BETWEEN page 1's last event (seq 3 at T+30) and page 2's first event (seq 4 at T+40)!
  // Must appear on page 1 (afterSeq: 3) and NEVER on page 2!
  const betweenQuestionId = await insertOpenItem(h, owner.id, project.id, {
    kind: 'COORDINATOR_QUESTION',
    title: 'Which branch?',
    state: 'RESOLVED',
    resolution: 'ANSWERED',
    waitingSince: atMin(28),
    resolvedAt: atMin(35),
    payload: { summary: 'Which target branch should we use?' },
    answer: { option: 'main' },
  });

  // At EXACT boundary timestamp of seq 4 (T+40) -> belongs to Page 2 (afterSeq: 4), NOT Page 1!
  const mergedPromoId = await insertPromotion(h, owner.id, project.id, project.codebaseId, {
    state: 'MERGED',
    sourceRef: 'refs/heads/project/merged-1',
    at: atMin(40),
  });
  const modeChangeSeq = await insertPermissionModeChange(h, sessionId, {
    fromMode: 'default',
    toMode: 'auto',
    cause: 'OWNER_PICK',
    createdAt: atMin(45),
  });
  // Exact seq 5 has `permission_mode_refusal` (T+50).
  // `project_done_receipt` is at T+55 (afterSeq: 5).
  const blockedPromoId = await insertPromotion(h, owner.id, project.id, project.codebaseId, {
    state: 'BLOCKED',
    sourceRef: 'refs/heads/project/blocked-1',
    at: atMin(58),
    blockedReason: 'CHECK_FAILED',
    createdAt: atMin(57),
  });
  const openExceptionId = await insertOpenItem(h, owner.id, project.id, {
    kind: 'TASK_FAILED',
    title: 'CI failure needs attention',
    state: 'OPEN',
    waitingSince: atMin(48),
    escalatedAt: atMin(59),
  });
  const ownerReqId = await insertOwnerRequest(h, owner.id, sessionId, {
    kind: 'SECRET',
    state: 'PENDING',
    title: 'Provide deploy key',
    createdAt: atMin(62),
    withSecret: secretEncLiteral,
  });
  // Live tail marker stamped AFTER the newest event (T+65 > T+60):
  const crossingFirstId = await insertCrossing(h, owner.id, {
    fromProjectId: sourceProject.id,
    toProjectId: project.id,
    kind: 'FILE_TASK',
    state: 'PENDING',
    requestedBySessionId: sessionId,
    requestedAt: atMin(65),
    crossingKey: crossingKeySecret,
    title: 'File follow-up task',
  });

  const beforeRunEvents = await snapshotRunEvents(h);

  // Page 2 (tail=3): events [4, 5, 6], before=4, after=null.
  const tailPage = await page(h, owner.bearer, sessionId, 'tail=3');
  expectStatus(tailPage, 200, 'tail page');
  assert.deepEqual(tailPage.body.events.map((e: { seq: number }) => e.seq), [4, 5, 6]);
  assert.equal(tailPage.body.hasMore, true);
  assert.equal(tailPage.body.before, 4);
  assert.equal(tailPage.body.after, null);

  const tailMarkers: TimelineMarker[] = tailPage.body.markers;
  assert.ok(tailMarkers.every((m) => m.afterSeq !== 'head'), 'tail page with before !== null must NEVER emit head');

  const tailMap = new Map(tailMarkers.map((m) => [m.id, m.afterSeq]));
  assert.equal(tailMap.get(`promotion_receipt:${uuidToBase62(mergedPromoId)}`), 4);
  assert.equal(tailMap.get(`permission_mode_change:${modeChangeSeq}`), 4);
  assert.equal(tailMap.get('permission_mode_refusal:5'), 5);
  assert.equal(tailMap.get(`project_done_receipt:${uuidToBase62(project.id)}`), 5);
  assert.equal(tailMap.get(`promotion_blocked:${uuidToBase62(blockedPromoId)}`), 5);
  assert.equal(tailMap.get(`open_item:${uuidToBase62(openExceptionId)}`), 5);
  assert.equal(tailMap.get(`owner_request:${uuidToBase62(ownerReqId)}`), 6);
  assert.equal(tailMap.get(`crossing_batch:crossing-batch-${uuidToBase62(crossingFirstId)}`), 6);
  assert.equal(tailMap.has(`acceptance_confirmation_receipt:${uuidToBase62(acceptanceId)}`), false, 'head marker withheld on page 2');
  assert.equal(tailMap.has(`closed_question:${uuidToBase62(betweenQuestionId)}`), false, 'inter-page marker belongs to page 1');

  // Page 1 (before=4&limit=3): events [1, 2, 3], before=null, after=3.
  const olderPage = await page(h, owner.bearer, sessionId, 'before=4&limit=3');
  expectStatus(olderPage, 200, 'older page (page 1)');
  assert.deepEqual(olderPage.body.events.map((e: { seq: number }) => e.seq), [1, 2, 3]);
  assert.equal(olderPage.body.hasMore, false);
  assert.equal(olderPage.body.before, null);
  assert.equal(olderPage.body.after, 3);

  const page1Markers: TimelineMarker[] = olderPage.body.markers;
  const page1Map = new Map(page1Markers.map((m) => [m.id, m.afterSeq]));
  assert.equal(page1Map.get(`acceptance_confirmation_receipt:${uuidToBase62(acceptanceId)}`), 'head');
  assert.equal(page1Map.get(`criteria_decision_receipt:${uuidToBase62(criteriaIntentId)}`), 1);
  assert.equal(page1Map.get(`evidence_decision_receipt:${uuidToBase62(taskId)}@2`), 2);
  assert.equal(page1Map.get(`closed_question:${uuidToBase62(betweenQuestionId)}`), 3);
  // Bounded page (after !== null) MUST suppress future markers at/after T+40!
  assert.equal(page1Map.has(`promotion_receipt:${uuidToBase62(mergedPromoId)}`), false);
  assert.equal(page1Map.has(`crossing_batch:crossing-batch-${uuidToBase62(crossingFirstId)}`), false);

  // Contiguous partition invariant: page 1 + page 2 markers have ZERO overlap and cover every marker!
  const overlap = page1Markers.filter((m) => tailMap.has(m.id));
  assert.deepEqual(overlap, [], 'contiguous pages must never duplicate markers');
  assert.equal(page1Markers.length + tailMarkers.length, 12);

  // Paging forward with `?after=3&limit=3` yields the exact same Page 2 marker set!
  const afterPage = await page(h, owner.bearer, sessionId, 'after=3&limit=3');
  expectStatus(afterPage, 200, 'after page');
  assert.deepEqual(afterPage.body.markers, tailMarkers, 'after= page matches tail page markers identically');

  // Detached middle page (`?around=<markerId>&limit=2`) centered on the criteria decision (T+15, seq 1 -> events [1, 2]):
  const criteriaMarkerId = `criteria_decision_receipt:${uuidToBase62(criteriaIntentId)}`;
  const aroundCriteria = await page(h, owner.bearer, sessionId, `around=${encodeURIComponent(criteriaMarkerId)}&limit=2`);
  expectStatus(aroundCriteria, 200, 'around criteria marker');
  assert.equal(aroundCriteria.body.anchor.kind, 'marker');
  assert.equal(aroundCriteria.body.anchor.id, criteriaMarkerId);
  assert.equal(aroundCriteria.body.anchor.afterSeq, 1);
  assert.equal(aroundCriteria.body.anchor.seq, 1);
  assert.equal(aroundCriteria.body.after, 2);
  assert.ok(aroundCriteria.body.markers.some((m: TimelineMarker) => m.id === criteriaMarkerId && m.afterSeq === 1));
  // Detached middle page suppresses future live tail markers!
  assert.ok(!aroundCriteria.body.markers.some((m: TimelineMarker) => m.id === `crossing_batch:crossing-batch-${uuidToBase62(crossingFirstId)}`));

  // `?around=` a pre-first-event ('head') marker opens page 1 with `before: null` and `afterSeq: 'head'`:
  const acceptanceMarkerId = `acceptance_confirmation_receipt:${uuidToBase62(acceptanceId)}`;
  const aroundHead = await page(h, owner.bearer, sessionId, `around=${encodeURIComponent(acceptanceMarkerId)}&limit=2`);
  expectStatus(aroundHead, 200, 'around head marker');
  assert.equal(aroundHead.body.before, null);
  assert.equal(aroundHead.body.hasMore, false);
  assert.equal(aroundHead.body.anchor.kind, 'marker');
  assert.equal(aroundHead.body.anchor.afterSeq, 'head');
  assert.equal(aroundHead.body.anchor.seq, null);
  assert.ok(aroundHead.body.markers.some((m: TimelineMarker) => m.id === acceptanceMarkerId && m.afterSeq === 'head'));

  // `?around=` a permission_mode_refusal lands on its exact seq:
  const aroundRefusal = await page(h, owner.bearer, sessionId, 'around=permission_mode_refusal:5&limit=2');
  expectStatus(aroundRefusal, 200, 'around permission mode refusal');
  assert.equal(aroundRefusal.body.anchor.kind, 'marker');
  assert.equal(aroundRefusal.body.anchor.seq, 5);
  assert.equal(aroundRefusal.body.anchor.afterSeq, 5);

  // `?around=<isoTimestamp>` (both Z and +08:00 timezone offset):
  const aroundIsoZ = await page(h, owner.bearer, sessionId, `around=${encodeURIComponent(atMin(25).toISOString())}&limit=2`);
  expectStatus(aroundIsoZ, 200, 'around ISO Z timestamp');
  assert.equal(aroundIsoZ.body.anchor.kind, 'timestamp');
  assert.equal(aroundIsoZ.body.anchor.seq, 2);
  assert.equal(aroundIsoZ.body.anchor.afterSeq, 2);

  const offsetIso = '2026-12-20T20:25:00+08:00'; // equals 2026-12-20T12:25:00.000Z = atMin(25)
  const aroundIsoOffset = await page(h, owner.bearer, sessionId, `around=${encodeURIComponent(offsetIso)}&limit=2`);
  expectStatus(aroundIsoOffset, 200, 'around ISO +08:00 timestamp');
  assert.equal(aroundIsoOffset.body.anchor.kind, 'timestamp');
  assert.equal(aroundIsoOffset.body.anchor.seq, 2);
  assert.equal(aroundIsoOffset.body.anchor.at, atMin(25).toISOString());

  // Cross-tenant and unknown markers return 404; malformed still returns 400:
  expectStatus(await page(h, other.bearer, sessionId, `around=${encodeURIComponent(criteriaMarkerId)}`), 404, 'other owner reading marker');
  expectStatus(await page(h, owner.bearer, sessionId, `around=criteria_decision_receipt:${uuidToBase62(randomUUID())}`), 404, 'nonexistent marker');
  expectStatus(await page(h, owner.bearer, sessionId, 'around=not-an-id!'), 400, 'malformed around');

  // Security: NO commitToken, crossingKey, secret ciphertext, or credential literals anywhere!
  const secrets = [commitTokenSecret, crossingKeySecret, secretEncLiteral];
  assertNoCredentialLeak(tailPage.body, secrets, 'tailPage');
  assertNoCredentialLeak(olderPage.body, secrets, 'olderPage');
  assertNoCredentialLeak(aroundCriteria.body, secrets, 'aroundCriteria');
  assertNoCredentialLeak(aroundHead.body, secrets, 'aroundHead');

  // Runner-owned `run_event` immutability: ZERO rows added or mutated!
  const afterRunEvents = await snapshotRunEvents(h);
  assert.deepEqual(afterRunEvents, beforeRunEvents, 'page reads must NEVER mutate run_event or touch run_event.seq');
});

// ── 2. Coordinator handoff clean-start boundary (session.createdAt) ──────────────────────────────

test('enforces session.createdAt clean-start on historical records while keeping live open items reachable after handoff', { skip }, async () => {
  const h = await boot();
  const owner = await createAccount(h, 'handoff-owner');

  // Outgoing coordinator at T+0, successor coordinator at T+100.
  const outgoingSessionId = await createSession(h, owner.id, { createdAt: atMin(0) });
  const successorSessionId = await createSession(h, owner.id, { createdAt: atMin(100) });
  const project = await createProject(h, owner.id, {
    title: 'Handoff Project',
    coordinatorSessionId: successorSessionId,
  });
  const sourceProject = await createProject(h, owner.id, { title: 'Other Project' });

  // Events on successor session at T+110, T+120, T+130, T+140.
  await insertEvent(h, successorSessionId, 1, 'user', { text: 's1' }, atMin(110));
  await insertEvent(h, successorSessionId, 2, 'assistant', { text: 's2' }, atMin(120));
  await insertEvent(h, successorSessionId, 3, 'user', { text: 's3' }, atMin(130));
  await insertEvent(h, successorSessionId, 4, 'assistant', { text: 's4' }, atMin(140));

  // Pre-handoff HISTORICAL records (< T+100): must be EXCLUDED on successor!
  const preCriteriaId = await insertCriteriaDecision(h, owner.id, project.id, atMin(20), 'REJECT', randomUUID(), 'Old rejected');
  const preMergedId = await insertPromotion(h, owner.id, project.id, project.codebaseId, {
    state: 'MERGED',
    sourceRef: 'refs/heads/project/old-merge',
    at: atMin(30),
  });
  const preClosedQuestionId = await insertOpenItem(h, owner.id, project.id, {
    kind: 'COORDINATOR_QUESTION',
    title: 'Old question',
    state: 'RESOLVED',
    resolution: 'ANSWERED',
    waitingSince: atMin(35),
    resolvedAt: atMin(40),
  });
  const preSettledExceptionId = await insertOpenItem(h, owner.id, project.id, {
    kind: 'TASK_FAILED',
    title: 'Old settled failure',
    state: 'RESOLVED',
    resolution: 'HANDLED',
    waitingSince: atMin(42),
    escalatedAt: atMin(45),
    resolvedAt: atMin(46),
  });
  const preAnsweredCrossingId = await insertCrossing(h, owner.id, {
    fromProjectId: sourceProject.id,
    toProjectId: project.id,
    kind: 'FILE_TASK',
    state: 'APPROVED',
    requestedBySessionId: outgoingSessionId,
    requestedAt: atMin(50),
    decidedAt: atMin(55),
    crossingKey: hash64('7'),
    title: 'Old answered crossing',
  });

  // Pre-handoff LIVE open items (< T+100): must REMAIN VISIBLE on successor's page 1 (afterSeq: 'head')!
  const preLiveExceptionId = await insertOpenItem(h, owner.id, project.id, {
    kind: 'FUSE_PAUSED',
    title: 'Project paused before handoff',
    state: 'OPEN',
    waitingSince: atMin(60),
    escalatedAt: atMin(65),
  });
  const preLiveCrossingId = await insertCrossing(h, owner.id, {
    fromProjectId: sourceProject.id,
    toProjectId: project.id,
    kind: 'DEPEND_ON_TASK',
    state: 'PENDING',
    requestedBySessionId: outgoingSessionId,
    requestedAt: atMin(70),
    crossingKey: hash64('8'),
    title: 'Still pending crossing from before handoff',
  });

  // Post-handoff record (>= T+100): must be INCLUDED on successor!
  const postCriteriaId = await insertCriteriaDecision(h, owner.id, project.id, atMin(125), 'APPROVE', randomUUID(), 'New decision');

  // Tail page (limit 2 -> events [3, 4], before=3): must NOT emit head markers (even live ones)!
  const tail = await page(h, owner.bearer, successorSessionId, 'tail=2');
  expectStatus(tail, 200, 'successor tail page');
  assert.equal(tail.body.before, 3);
  assert.deepEqual(tail.body.markers, [], 'page 2 must not emit head markers');

  // Page 1 (before=3&limit=2 -> events [1, 2], before=null):
  const page1 = await page(h, owner.bearer, successorSessionId, 'before=3&limit=2');
  expectStatus(page1, 200, 'successor page 1');
  assert.equal(page1.body.before, null);
  const p1Map = new Map((page1.body.markers as TimelineMarker[]).map((m) => [m.id, m.afterSeq]));

  // All pre-handoff historical records are excluded:
  for (const hiddenId of [
    `criteria_decision_receipt:${uuidToBase62(preCriteriaId)}`,
    `promotion_receipt:${uuidToBase62(preMergedId)}`,
    `closed_question:${uuidToBase62(preClosedQuestionId)}`,
    `open_item:${uuidToBase62(preSettledExceptionId)}`,
    `crossing_batch:crossing-batch-${uuidToBase62(preAnsweredCrossingId)}`,
  ]) {
    assert.equal(p1Map.has(hiddenId), false, `pre-handoff historical marker ${hiddenId} must be hidden`);
    // `?around=` also enforces the clean-start boundary and returns 404:
    expectStatus(
      await page(h, owner.bearer, successorSessionId, `around=${encodeURIComponent(hiddenId)}`),
      404,
      `around pre-handoff historical marker ${hiddenId}`,
    );
  }

  // Pre-handoff LIVE open items appear at 'head' on page 1 AND are jumpable via `?around=`:
  const liveExceptionMarkerId = `open_item:${uuidToBase62(preLiveExceptionId)}`;
  const liveCrossingMarkerId = `crossing_batch:crossing-batch-${uuidToBase62(preLiveCrossingId)}`;
  assert.equal(p1Map.get(liveExceptionMarkerId), 'head');
  assert.equal(p1Map.get(liveCrossingMarkerId), 'head');
  assert.equal(p1Map.get(`criteria_decision_receipt:${uuidToBase62(postCriteriaId)}`), 2);

  const aroundLive = await page(h, owner.bearer, successorSessionId, `around=${encodeURIComponent(liveExceptionMarkerId)}&limit=2`);
  expectStatus(aroundLive, 200, 'around pre-handoff live open exception');
  assert.equal(aroundLive.body.before, null);
  assert.equal(aroundLive.body.anchor.afterSeq, 'head');
  assert.ok(aroundLive.body.markers.some((m: TimelineMarker) => m.id === liveExceptionMarkerId && m.afterSeq === 'head'));
});

// ── 3. Task session (owner decision receipts + reviewer returns) & schedule session + empty session ──

test('projects task owner confirmations, reviewer returns, schedule cards/records/run report, and empty-session head markers', { skip }, async () => {
  const h = await boot();
  const owner = await createAccount(h, 'task-sched-owner');

  // 3a. Task session with owner_decision_receipt and reviewer_return:
  const taskId = await createTask(h, owner.id, { title: 'Release task', completionCriterion: 'OWNER_CONFIRMED' });
  const taskSessionId = await createSession(h, owner.id, { createdAt: atMin(0), taskId });
  await insertEvent(h, taskSessionId, 1, 'user', { text: 'ship it' }, atMin(10));
  await insertEvent(h, taskSessionId, 2, 'assistant', { text: 'ready for review' }, atMin(20));
  await insertEvent(h, taskSessionId, 3, 'assistant', { text: 'fixed and ready' }, atMin(40));

  const turn1Id = randomUUID();
  const turn2Id = randomUUID();
  const reqReturnedId = randomUUID();
  const reqConfirmedId = randomUUID();
  const reviewId = randomUUID();
  const returnRecordId = randomUUID();
  const ownerDecisionId = randomUUID();

  await h.sql.query(
    `INSERT INTO "task_owner_confirmation_request"("id","task_id","owner_id","session_id","turn_id","requested_at")
     VALUES ($1,$2,$3,$4,$5,$6), ($7,$2,$3,$4,$8,$9)`,
    [reqReturnedId, taskId, owner.id, taskSessionId, turn1Id, iso(atMin(22)), reqConfirmedId, turn2Id, iso(atMin(42))],
  );
  await h.sql.query(
    `INSERT INTO "task_owner_confirmation_review"("id","request_id","task_id","owner_id","reviewer_kind","window_seconds","due_at","created_at")
     VALUES ($1,$2,$3,$4,'PROJECT_COORDINATOR',300,$5,$6)`,
    [reviewId, reqReturnedId, taskId, owner.id, iso(atMin(30)), iso(atMin(22))],
  );
  await h.sql.query(
    `INSERT INTO "task_owner_confirmation_review_record"("id","review_id","request_id","task_id","owner_id","kind","reason","body","session_id","turn_id","return_client_turn_id","recorded_at")
     VALUES ($1,$2,$3,$4,$5,'RETURN','Missing migration','{}'::jsonb,$6,$7,$8,$9)`,
    [returnRecordId, reviewId, reqReturnedId, taskId, owner.id, taskSessionId, turn1Id, `return-${returnRecordId}`, iso(atMin(28))],
  );
  await h.sql.query(
    `INSERT INTO "task_owner_decision"("id","task_id","owner_id","request_id","decision","note","decided_at","decided_by_type","decided_by_id")
     VALUES ($1,$2,$3,$4,'CONFIRM','Looks great',$5,'USER',$3)`,
    [ownerDecisionId, taskId, owner.id, reqConfirmedId, iso(atMin(45))],
  );

  const taskPage = await page(h, owner.bearer, taskSessionId, 'tail=10');
  expectStatus(taskPage, 200, 'task session page');
  const taskMarkerMap = new Map((taskPage.body.markers as TimelineMarker[]).map((m) => [m.id, m.afterSeq]));
  assert.equal(taskMarkerMap.get(`reviewer_return:${uuidToBase62(reqReturnedId)}`), 2);
  assert.equal(taskMarkerMap.get(`owner_decision_receipt:${uuidToBase62(ownerDecisionId)}`), 3);

  // 3b. Schedule run session with schedule_card, schedule_record, and schedule_run_report:
  const scheduleId = randomUUID();
  const runId = randomUUID();
  const fakeWorkspaceId = randomUUID();
  await h.sql.query(
    `INSERT INTO "schedule"(
       "id","owner_id","workspace_id","intent","title","prompt","rule","timezone","start_at",
       "access_level","envelope_workspace_id","envelope_access_level","envelope_runs_per_week","created_at","updated_at"
     ) VALUES ($1,$2,$3,'run nightly audit','Nightly audit','check health',$4,'UTC',$5,'CHECK_ONLY',$3,'CHECK_ONLY',7,$5,$5)`,
    [scheduleId, owner.id, fakeWorkspaceId, JSON.stringify({ kind: 'DAILY', time: '03:00' }), iso(atMin(-10))],
  );
  await h.sql.query(
    `INSERT INTO "schedule_run"("id","schedule_id","schedule_revision","planned_at","trigger","state","started_at","ended_at","summary","created_at")
     VALUES ($1,$2,1,$3,'SCHEDULED','NO_CHANGE',$4,$5,'All checks clean',$3)`,
    [runId, scheduleId, iso(atMin(0)), iso(atMin(5)), iso(atMin(35))],
  );
  const schedSessionId = await createSession(h, owner.id, {
    createdAt: atMin(5),
    runSource: 'SCHEDULE',
    scheduleRunId: runId,
  });
  await insertEvent(h, schedSessionId, 1, 'user', { text: 'audit start' }, atMin(10));
  await insertEvent(h, schedSessionId, 2, 'assistant', { text: 'audit done' }, atMin(30));

  const schedCardId = randomUUID();
  await h.sql.query(
    `INSERT INTO "schedule_change_request"("id","owner_id","schedule_id","kind","state","asked_by","asked_by_session_id","proposed","envelope_asked","created_at")
     VALUES ($1,$2,$3,'UPDATE','PENDING','SESSION',$4,'{}'::jsonb,'{}'::jsonb,$5)`,
    [schedCardId, owner.id, scheduleId, schedSessionId, iso(atMin(15))],
  );
  await h.sql.query(
    `INSERT INTO "schedule_revision"("id","schedule_id","revision","changed_by","session_id","fields","created_at")
     VALUES ($1,$2,2,'USER',$3,'{}'::jsonb,$4)`,
    [randomUUID(), scheduleId, schedSessionId, iso(atMin(25))],
  );

  const schedPage = await page(h, owner.bearer, schedSessionId, 'tail=10');
  expectStatus(schedPage, 200, 'schedule session page');
  const schedMarkerMap = new Map((schedPage.body.markers as TimelineMarker[]).map((m) => [m.id, m.afterSeq]));
  assert.equal(schedMarkerMap.get(`schedule_card:${uuidToBase62(schedCardId)}`), 1);
  assert.equal(schedMarkerMap.get(`schedule_record:${uuidToBase62(scheduleId)}:2`), 1);
  assert.equal(schedMarkerMap.get(`schedule_run_report:${uuidToBase62(runId)}`), 2);

  // `?around=` a schedule_record marker:
  const schedRecMarkerId = `schedule_record:${uuidToBase62(scheduleId)}:2`;
  const aroundSchedRec = await page(h, owner.bearer, schedSessionId, `around=${encodeURIComponent(schedRecMarkerId)}&limit=10`);
  expectStatus(aroundSchedRec, 200, 'around schedule_record');
  assert.equal(aroundSchedRec.body.anchor.kind, 'marker');
  assert.equal(aroundSchedRec.body.anchor.afterSeq, 1);

  // 3c. Empty session (0 run_events) still projects head markers and supports `?around=`:
  const emptySessionId = await createSession(h, owner.id, { createdAt: atMin(0) });
  const emptyReqId = await insertOwnerRequest(h, owner.id, emptySessionId, {
    kind: 'DECISION',
    state: 'PENDING',
    title: 'Confirm before starting',
    createdAt: atMin(2),
  });
  const emptyPage = await page(h, owner.bearer, emptySessionId, 'tail=10');
  expectStatus(emptyPage, 200, 'empty session tail page');
  assert.deepEqual(emptyPage.body.events, []);
  assert.equal(emptyPage.body.before, null);
  assert.equal(emptyPage.body.after, null);
  const emptyMarkerId = `owner_request:${uuidToBase62(emptyReqId)}`;
  assert.equal(emptyPage.body.markers.length, 1);
  assert.equal(emptyPage.body.markers[0].id, emptyMarkerId);
  assert.equal(emptyPage.body.markers[0].afterSeq, 'head');

  const aroundEmpty = await page(h, owner.bearer, emptySessionId, `around=${encodeURIComponent(emptyMarkerId)}`);
  expectStatus(aroundEmpty, 200, 'around marker on empty session');
  assert.deepEqual(aroundEmpty.body.events, []);
  assert.equal(aroundEmpty.body.anchor.kind, 'marker');
  assert.equal(aroundEmpty.body.anchor.seq, null);
  assert.equal(aroundEmpty.body.anchor.afterSeq, 'head');
  assert.equal(aroundEmpty.body.markers[0].id, emptyMarkerId);
});
