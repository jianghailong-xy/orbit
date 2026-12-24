/**
 * Tier 2 (Server & Web) Postgres integration spec for sanitized timeline markers across:
 *   1. `GET /sessions/:id/events/search` — matches sanitized timeline marker summaries
 *      (questions, rulings, mode changes, decision/merge receipts), returns `?around=` jump
 *      targets that resolve via `GET /sessions/:id/events/page?around=<around>`, enforces
 *      clean-start and tenant isolation, and never leaks `commitToken`, `crossingKey`, or
 *      owner-only secrets.
 *   2. Public share links (`GET /shared/:token`, `/shared/:token/events`, and project link
 *      `/shared/:token/sessions/:sessionId`) and guest sessions (`GET /guest-sessions/:id`,
 *      `/guest-sessions/:id/events`) — project sanitized read-only timeline markers across
 *      pages while strictly omitting owner-only cards (`owner_request`, `open_item`,
 *      `crossing_batch`, `schedule_card`), `commitToken`, `crossingKey`, secrets, and all
 *      red-line fields (`test-support/share-red-line.ts`).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-timeline-markers-tier2.pg.spec.ts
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
  type EventSearchResponse,
  type TimelineMarker,
  uuidToBase62,
} from '@orbit/shared';
import { Client } from 'pg';

import { AttachmentsService } from '../attachments/attachments.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { DriveContentService } from '../drive/drive-content.service';
import { DriveService } from '../drive/drive.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { GuestInvitationGuard } from '../session-guests/guest-invitation.guard';
import { SessionGuestsController, GuestSessionsController } from '../session-guests/session-guests.controller';
import { SessionGuestsService } from '../session-guests/session-guests.service';
import { SessionTagsService } from '../session-tags/session-tags.service';
import { ShareLinksController } from '../share-links/share-links.controller';
import { ShareLinksService } from '../share-links/share-links.service';
import { PublicSurfaceGuard, SharedRateLimiter } from '../shared/public-surface.guard';
import { SharedController } from '../shared/shared.controller';
import { SharedStreamGuard } from '../shared/shared-stream.guard';
import { RED_LINE_FIELDS, redLineCrossings } from '../test-support/share-red-line';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { ViewerStreamCaps } from './viewer-stream-caps';
import { ViewerStreamService } from './viewer-stream.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function toJSON(this: bigint) {
  return this.toString();
};

const EXTRA_FORBIDDEN_FIELDS = [
  ...RED_LINE_FIELDS,
  'commitToken',
  'crossingKey',
  'secretSpec',
  'secretGrants',
  'payloadDigest',
  'upstreamRef',
  'live',
  'actions',
  'actionToken',
];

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
        throw new Error(`${name}.${key} is not expected in this spec`);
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
    const prismaService = prisma as unknown as PrismaService;
    const sessions = new SessionsService(
      prismaService,
      unreachable('queue') as never,
      unreachable('realtime') as never,
    );
    const shareLinks = new ShareLinksService(prismaService);
    const guests = new SessionGuestsService(
      prismaService,
      sessions,
      unreachable('attachments') as never,
    );

    @Module({
      controllers: [
        SessionsController,
        ShareLinksController,
        SharedController,
        SessionGuestsController,
        GuestSessionsController,
      ],
      providers: [
        { provide: SessionsService, useValue: sessions },
        { provide: ShareLinksService, useValue: shareLinks },
        { provide: SessionGuestsService, useValue: guests },
        { provide: PrismaService, useValue: prismaService },
        { provide: AttachmentsService, useValue: unreachable('attachments') },
        { provide: DriveContentService, useValue: unreachable('drive') },
        { provide: DriveService, useValue: unreachable('driveService') },
        { provide: RealtimeService, useValue: unreachable('realtime') },
        { provide: SessionTagsService, useValue: unreachable('tags') },
        { provide: MergeReceiptService, useValue: unreachable('mergeReceipts') },
        { provide: AutoRetryService, useValue: unreachable('autoRetry') },
        { provide: ViewerStreamService, useValue: unreachable('viewerStreams') },
        { provide: ViewerStreamCaps, useValue: new ViewerStreamCaps() },
        SharedRateLimiter,
        PublicSurfaceGuard,
        SharedStreamGuard,
        GuestInvitationGuard,
        JwtAuthGuard,
        Reflector,
        {
          provide: JwtService,
          useValue: {
            verifyAsync: async (token: string) => {
              const sub = bearers.get(token);
              if (!sub) throw new Error('unknown bearer');
              return { sub, email: `${sub}@tier2-markers.invalid` };
            },
          },
        },
      ],
    })
    class TestModule {}

    const app = await NestFactory.create(TestModule, { logger: ['error'] });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.useGlobalInterceptors(new PublicIdInterceptor());
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return { base: `http://127.0.0.1:${port}/api`, sql, prisma, app, bearers };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const h = await harness;
  await h.app.close();
  await h.prisma.$disconnect();
  await h.sql.end();
});

type Answer = { status: number; text: string; json: Record<string, any> };

async function req(
  h: Harness,
  method: string,
  path: string,
  bearer?: string,
  body?: unknown,
): Promise<Answer> {
  const res = await fetch(`${h.base}${path}`, {
    method,
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, any>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, text, json };
}

const T0 = Date.parse('2026-12-21T10:00:00.000Z');
const atMin = (m: number): Date => new Date(T0 + m * 60_000);
const iso = (d: Date | null | undefined): string | null => d?.toISOString() ?? null;
const hash64 = (ch: string): string => ch.repeat(64);
const sha40 = (ch: string): string => ch.repeat(40);

async function createAccount(h: Harness, name: string): Promise<{ id: string; email: string; bearer: string }> {
  const id = randomUUID();
  const email = `tier2-${id}@markers.invalid`;
  await h.sql.query(
    `INSERT INTO "user"("id","email","name","password_hash") VALUES ($1,$2,$3,'x')`,
    [id, email, name],
  );
  const bearer = `bearer-${id}`;
  h.bearers.set(bearer, id);
  return { id, email, bearer };
}

async function createSession(
  h: Harness,
  ownerId: string,
  opts: { createdAt: Date; taskId?: string | null; title?: string },
): Promise<string> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "session"("id","title","prompt","owner_id","creator_id","task_id","run_source","turn_state","dispatch_origin","created_at","updated_at")
     VALUES ($1,$2,'prompt',$3,$3,$4,'MANUAL',NULL,'USER',$5,$5)`,
    [id, opts.title ?? 'Tier 2 Markers Session', ownerId, opts.taskId ?? null, iso(opts.createdAt)],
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
  opts: { title: string; coordinatorSessionId?: string | null },
): Promise<{ id: string; codebaseId: string }> {
  const id = randomUUID();
  await h.sql.query(
    `INSERT INTO "project"("id","title","goal","owner_id","status","coordinator_session_id","created_at","updated_at")
     VALUES ($1,$2,'goal',$3,'OPEN',$4,$5,$5)`,
    [id, opts.title, ownerId, opts.coordinatorSessionId ?? null, iso(atMin(-100))],
  );
  const codebaseId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_codebase"("id","project_id","owner_id","slot","canonical_repo_url","upstream_ref","integration_ref","ref_authority","created_at","updated_at")
     VALUES ($1,$2,$3,'primary','https://example.invalid/repo','refs/heads/main','refs/heads/project/tier2','REMOTE',$4,$4)`,
    [codebaseId, id, ownerId, iso(atMin(-100))],
  );
  return { id, codebaseId };
}

test('Tier 2: /events/search, public share pages, and guest views project sanitized timeline markers without leaking commitTokens or owner credentials', { skip }, async () => {
  const h = await boot();
  const owner = await createAccount(h, 'Tier2 Owner');
  const guest = await createAccount(h, 'Tier2 Guest');
  const other = await createAccount(h, 'Other Tenant');

  const SECRETS = {
    commitToken: randomUUID(),
    crossingKey: `crossing_key_secret_${randomUUID()}`,
    ownerSecretVal: `owner_secret_ciphertext_${randomUUID()}`,
    ownerReqTitle: `Rotate production signing key ${randomUUID().slice(0, 6)}`,
    openExceptionTitle: `Internal owner blocker ${randomUUID().slice(0, 6)}`,
  };
  const commitTokenBase62 = uuidToBase62(SECRETS.commitToken);

  // Create coordinator session at T0 + 10 min (so pre-handoff items at T0 + 2 min are excluded by clean-start).
  const sessionId = await createSession(h, owner.id, { createdAt: atMin(10), title: 'Coordinator Tier 2' });
  const project = await createProject(h, owner.id, { title: 'Tier 2 Project', coordinatorSessionId: sessionId });
  const otherProject = await createProject(h, owner.id, { title: 'Unshared External Project' });

  // Events spanning two pages: page 1 (seq 1, 2) and tail page (seq 3, 4).
  await insertEvent(h, sessionId, 1, 'user', { text: 'Kick off the release checklist.' }, atMin(11));
  await insertEvent(h, sessionId, 2, 'assistant', { text: 'Checking criteria and questions.' }, atMin(15));
  await insertEvent(h, sessionId, 3, 'user', { text: 'Proceed with merge verification.' }, atMin(25));
  await insertEvent(h, sessionId, 4, 'system', {
    subtype: PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE,
    mode: 'default',
    requested: 'auto',
    reason: 'sandbox_policy_refusal_token',
  }, atMin(28));
  await insertEvent(h, sessionId, 5, 'assistant', { text: 'All checks green.' }, atMin(35));

  // Pre-handoff historical question & ruling (atMin(2) < session.createdAt atMin(10)) — MUST NOT appear!
  const preQuestionId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_open_item"(
       "id","project_id","owner_id","kind","state","assignee","assignee_reason","dedupe_key","title","payload",
       "waiting_since","assigned_at","resolution","resolved_at","resolved_by","answer","created_at","updated_at"
     ) VALUES ($1,$2,$3,'COORDINATOR_QUESTION','RESOLVED','OWNER','ESCALATED',$4,'Pre-handoff question',$5,$6,$6,'ANSWERED',$6,'USER',$7,$6,$6)`,
    [
      preQuestionId,
      project.id,
      owner.id,
      `pre-q-${preQuestionId}`,
      JSON.stringify({ summary: 'Pre-handoff question zebra_pre_999' }),
      iso(atMin(2)),
      JSON.stringify({ text: 'Legacy answer zebra_pre_999' }),
    ],
  );
  const preRulingId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_ruling"("id","project_id","owner_id","ruling","quote","source_kind","source_id","created_at")
     VALUES ($1,$2,$3,'Pre-handoff ruling zebra_pre_ruling','Old quote','TURN',$4,$5)`,
    [preRulingId, project.id, owner.id, randomUUID(), iso(atMin(3))],
  );

  // 1. Answered coordinator question (between seq 1 and seq 2 => afterSeq 1 on page 1).
  const questionId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_open_item"(
       "id","project_id","owner_id","kind","state","assignee","assignee_reason","dedupe_key","title","payload",
       "waiting_since","assigned_at","resolution","resolved_at","resolved_by","answer","created_at","updated_at"
     ) VALUES ($1,$2,$3,'COORDINATOR_QUESTION','RESOLVED','OWNER','ESCALATED',$4,'Release cadence question',$5,$6,$6,'ANSWERED',$6,'USER',$7,$6,$6)`,
    [
      questionId,
      project.id,
      owner.id,
      `q-${questionId}`,
      JSON.stringify({ summary: 'Ship telemetry sanitizer before Friday?' }),
      iso(atMin(12)),
      JSON.stringify({ text: 'Yes, prioritize telemetry sanitizer first.' }),
    ],
  );

  // 2. Recorded project ruling (between seq 2 and seq 3 => afterSeq 2 on page 1).
  const rulingId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_ruling"("id","project_id","owner_id","ruling","quote","source_kind","source_id","recorded_by_session_id","created_at")
     VALUES ($1,$2,$3,'Never expose live capability tokens in public shares','no capability tokens in shares','TURN',$4,$5,$6)`,
    [rulingId, project.id, owner.id, randomUUID(), sessionId, iso(atMin(18))],
  );

  // 3. Permission mode change (after seq 3 => afterSeq 3 on tail page).
  const modeChangeSeq = (
    await h.sql.query<{ seq: string }>(
      `INSERT INTO "session_permission_mode_change"("id","session_id","from_mode","to_mode","cause","client","created_at")
       VALUES ($1,$2,'default','acceptEdits','OWNER_PICK','web',$3) RETURNING "seq"`,
      [randomUUID(), sessionId, iso(atMin(26))],
    )
  ).rows[0]!.seq;

  // 4. Criteria decision receipt WITH a planted secret commitToken on project_ratified_action_intent (after seq 3).
  const intentId = randomUUID();
  const contract = (await h.sql.query(
    `SELECT "contract_digest","contract_revision","evaluation_plan_digest","risk_policy_digest",
            "permission_digest","budget_digest","recipient_digest"
       FROM "project_completion_contract" WHERE "project_id" = $1`,
    [project.id],
  )).rows[0]!;
  await h.sql.query(
    `INSERT INTO "project_ratified_action_intent"(
       "id","project_id","owner_id","principal_type","principal_id","trigger_kind","effect_class",
       "contract_digest","contract_revision","evaluation_plan_digest","risk_policy_digest",
       "permission_digest","budget_digest","recipient_digest","budget_charge","action","action_digest",
       "idempotency_key","commit_token","created_at"
     ) VALUES ($1,$2,$3::uuid,'OWNER',$3::text,'MANUAL','CRITERIA_WEAKENING',$4,$5,$6,$7,$8,$9,$10,1,$11,$12,$13,$14,$15)`,
    [
      intentId, project.id, owner.id,
      contract.contract_digest, contract.contract_revision, contract.evaluation_plan_digest,
      contract.risk_policy_digest, contract.permission_digest, contract.budget_digest, contract.recipient_digest,
      JSON.stringify({ request: { proposed: [] }, baseline: { seal: hash64('a') } }),
      hash64('a'), `idem-${intentId}`, SECRETS.commitToken, iso(atMin(29)),
    ],
  );
  await h.sql.query(
    `INSERT INTO "project_criteria_decision"(
       "intent_id","project_id","owner_id","decision","decided_by_id","base_seal","resulting_seal","note","decided_at"
     ) VALUES ($1,$2,$3,'APPROVE',$3,$4,$5,'Approved milestone_alpha_criteria',$6)`,
    [intentId, project.id, owner.id, hash64('a'), hash64('b'), iso(atMin(30))],
  );

  // 5. Merged promotion receipt (after seq 5 => live tail).
  const promotionId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_promotion"(
       "id","project_id","owner_id","codebase_id","source_kind","source_ref","source_sha","upstream_ref",
       "state","confirmed_by_user_id","confirmed_at","merged_sha","merged_at","commits_ahead","files_changed","created_at","updated_at"
     ) VALUES ($1,$2,$3,$4,'PROJECT_BRANCH','refs/heads/project/tier2',$5,'refs/heads/main','MERGED',$3,$6,$7,$6,4,9,$6,$6)`,
    [promotionId, project.id, owner.id, project.codebaseId, sha40('1'), iso(atMin(36)), sha40('7')],
  );

  // 6. Owner-only records (MUST be absent from public share & guest views; secrets MUST be absent everywhere!).
  const ownerRequestId = randomUUID();
  await h.sql.query(
    `INSERT INTO "owner_request"(
       "id","owner_id","asked_by_session_id","kind","state","title","why","created_at","updated_at"
     ) VALUES ($1,$2,$3,'SECRET','PENDING',$4,'needed',$5,$5)`,
    [ownerRequestId, owner.id, sessionId, SECRETS.ownerReqTitle, iso(atMin(31))],
  );
  await h.sql.query(
    `INSERT INTO "owner_request_secret"(
       "id","request_id","owner_id","session_id","name","exposure","state","value_enc","expires_at","created_at","updated_at"
     ) VALUES ($1,$2,$3,$4,'PROD_KEY','ENV','PENDING_DELIVERY',$5,$6,$7,$7)`,
    [randomUUID(), ownerRequestId, owner.id, sessionId, SECRETS.ownerSecretVal, iso(atMin(90)), iso(atMin(31))],
  );
  const openExceptionId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_open_item"(
       "id","project_id","owner_id","kind","state","assignee","assignee_reason","dedupe_key","title","payload",
       "waiting_since","assigned_at","escalated_at","created_at","updated_at"
     ) VALUES ($1,$2,$3,'INTEGRATION_CONFLICT','OPEN','OWNER','ESCALATED',$4,$5,'{}'::jsonb,$6,$6,$6,$6,$6)`,
    [openExceptionId, project.id, owner.id, `exc-${openExceptionId}`, SECRETS.openExceptionTitle, iso(atMin(32))],
  );
  const crossingId = randomUUID();
  await h.sql.query(
    `INSERT INTO "project_handoff_approval"(
       "id","owner_id","from_project_id","to_project_id","kind","payload_digest","crossing_key",
       "state","title","requested_by_session_id","requested_at"
     ) VALUES ($1,$2,$3,$4,'FILE_TASK',$5,$6,'PENDING','Cross-project move',$7,$8)`,
    [crossingId, owner.id, otherProject.id, project.id, hash64('p'), SECRETS.crossingKey, sessionId, iso(atMin(33))],
  );

  // Other tenant's session & ruling — must never leak to owner.
  const otherSessionId = await createSession(h, other.id, { createdAt: atMin(10), title: 'Other Tenant Session' });
  const otherProjectRow = await createProject(h, other.id, { title: 'Other Tenant Project', coordinatorSessionId: otherSessionId });
  await h.sql.query(
    `INSERT INTO "project_ruling"("id","project_id","owner_id","ruling","quote","source_kind","source_id","created_at")
     VALUES ($1,$2,$3,'Tenant_isolation_marker_xyz','Quote','TURN',$4,$5)`,
    [randomUUID(), otherProjectRow.id, other.id, randomUUID(), iso(atMin(20))],
  );

  const sessionPub = uuidToBase62(sessionId);

  // ── 1. Verify GET /sessions/:id/events/search matches every marker family and jumps via ?around= ──
  const searchExpectations: Array<{ q: string; expectedId: string; expectedKind: string }> = [
    { q: 'telemetry sanitizer', expectedId: `closed_question:${uuidToBase62(questionId)}`, expectedKind: 'closed_question' },
    { q: 'capability tokens', expectedId: `project_ruling:${uuidToBase62(rulingId)}`, expectedKind: 'project_ruling' },
    { q: 'acceptEdits', expectedId: `permission_mode_change:${modeChangeSeq}`, expectedKind: 'permission_mode_change' },
    { q: 'sandbox_policy_refusal_token', expectedId: 'permission_mode_refusal:4', expectedKind: 'permission_mode_refusal' },
    { q: 'milestone_alpha_criteria', expectedId: `criteria_decision_receipt:${uuidToBase62(intentId)}`, expectedKind: 'criteria_decision_receipt' },
    { q: 'Merged into main', expectedId: `promotion_receipt:${uuidToBase62(promotionId)}`, expectedKind: 'promotion_receipt' },
    // Word-broadened match (non-adjacent words in ruling title + quote):
    { q: 'expose shares', expectedId: `project_ruling:${uuidToBase62(rulingId)}`, expectedKind: 'project_ruling' },
  ];

  for (const { q, expectedId, expectedKind } of searchExpectations) {
    const res = await req(h, 'GET', `/sessions/${sessionPub}/events/search?q=${encodeURIComponent(q)}`, owner.bearer);
    assert.equal(res.status, 200, `search "${q}" failed: ${res.text}`);
    const body = res.json as EventSearchResponse;
    const hit = body.hits.find((item) => item.markerId === expectedId);
    assert.ok(hit, `expected marker hit ${expectedId} for query "${q}", got ${JSON.stringify(body.hits)}`);
    assert.equal(hit.type, 'marker');
    assert.equal(hit.markerKind, expectedKind);
    assert.equal(hit.around, expectedId);
    assert.equal(typeof hit.seq, 'number');
    assert.ok(Number.isInteger(hit.seq) && hit.seq >= 0);
    assert.equal(res.text.includes(SECRETS.commitToken), false, `search "${q}" leaked commitToken`);
    assert.equal(res.text.includes(commitTokenBase62), false, `search "${q}" leaked base62 commitToken`);
    assert.equal(res.text.includes(SECRETS.crossingKey), false, `search "${q}" leaked crossingKey`);
    assert.equal(res.text.includes(SECRETS.ownerSecretVal), false, `search "${q}" leaked owner secret`);

    // Jump target must resolve directly on GET /sessions/:id/events/page?around=<hit.around>.
    const aroundRes = await req(
      h,
      'GET',
      `/sessions/${sessionPub}/events/page?around=${encodeURIComponent(hit.around!)}&limit=2`,
      owner.bearer,
    );
    assert.equal(aroundRes.status, 200, `?around=${hit.around} failed: ${aroundRes.text}`);
    assert.equal(aroundRes.json.anchor.kind, 'marker');
    assert.equal(aroundRes.json.anchor.id, expectedId);
    const pageMarkers = aroundRes.json.markers as TimelineMarker[];
    assert.ok(pageMarkers.some((m) => m.id === expectedId), `?around=${hit.around} did not project ${expectedId}`);
    assert.equal(aroundRes.text.includes(SECRETS.commitToken), false);
    assert.equal(aroundRes.text.includes(commitTokenBase62), false);
    assert.equal(aroundRes.text.includes(SECRETS.crossingKey), false);
  }

  // Searching for secrets, pre-handoff historical markers, or another tenant's markers returns 0 hits.
  for (const forbiddenQuery of [
    SECRETS.commitToken,
    commitTokenBase62,
    SECRETS.crossingKey,
    SECRETS.ownerSecretVal,
    'zebra_pre_999',
    'zebra_pre_ruling',
    'Tenant_isolation_marker_xyz',
  ]) {
    const res = await req(h, 'GET', `/sessions/${sessionPub}/events/search?q=${encodeURIComponent(forbiddenQuery)}`, owner.bearer);
    assert.equal(res.status, 200);
    assert.equal(res.json.total, 0, `forbidden query "${forbiddenQuery}" returned hits: ${res.text}`);
    assert.deepEqual(res.json.hits, []);
  }

  // ── 2. Public share link + Project share link + Guest session sanitized markers & red-line checks ──
  const sessionLinkRes = await req(h, 'PUT', `/sessions/${sessionPub}/share`, owner.bearer, {});
  assert.equal(sessionLinkRes.status, 200, `create session share link failed: ${sessionLinkRes.text}`);
  const sessionToken = sessionLinkRes.json.token as string;

  const projectLinkRes = await req(h, 'PUT', `/projects/${uuidToBase62(project.id)}/share`, owner.bearer, {
    include: { conversations: true, taskPages: true, commentsAndFiles: false, toolOutput: false },
  });
  assert.equal(projectLinkRes.status, 200, `create project share link failed: ${projectLinkRes.text}`);
  const projectToken = projectLinkRes.json.token as string;

  const inviteRes = await req(h, 'POST', `/sessions/${sessionPub}/guests`, owner.bearer, { email: guest.email });
  assert.equal(inviteRes.status, 201, `invite guest failed: ${inviteRes.text}`);

  const expectedViewerMarkerIds = [
    `closed_question:${uuidToBase62(questionId)}`,
    `project_ruling:${uuidToBase62(rulingId)}`,
    `permission_mode_change:${modeChangeSeq}`,
    'permission_mode_refusal:4',
    `criteria_decision_receipt:${uuidToBase62(intentId)}`,
    `promotion_receipt:${uuidToBase62(promotionId)}`,
  ];
  const forbiddenValues = [
    SECRETS.commitToken,
    commitTokenBase62,
    SECRETS.crossingKey,
    SECRETS.ownerSecretVal,
    SECRETS.ownerReqTitle,
    SECRETS.openExceptionTitle,
    'Unshared External Project',
    'zebra_pre_999',
    'zebra_pre_ruling',
  ];

  async function assertNonOwnerSurface(label: string, tailAns: Answer, olderAns: Answer, afterAns: Answer) {
    for (const [part, ans] of [['tail', tailAns], ['older', olderAns], ['after', afterAns]] as const) {
      assert.equal(ans.status, 200, `${label} ${part} failed: ${ans.text}`);
      assert.ok(Array.isArray(ans.json.markers), `${label} ${part} missing markers[]`);
      const crossed = redLineCrossings(ans, forbiddenValues, EXTRA_FORBIDDEN_FIELDS);
      assert.deepEqual(crossed.values, [], `${label} ${part} leaked forbidden value`);
      assert.deepEqual(crossed.fields, [], `${label} ${part} leaked forbidden field`);
      for (const m of ans.json.markers as TimelineMarker[]) {
        assert.equal(
          ['owner_request', 'open_item', 'crossing_batch', 'schedule_card'].includes(m.kind),
          false,
          `${label} ${part} emitted owner-only marker kind ${m.kind}`,
        );
      }
    }
    const tailMarkers = tailAns.json.markers as TimelineMarker[];
    const olderMarkers = olderAns.json.markers as TimelineMarker[];
    // Page 2 (tail with hasMore=true) MUST NOT emit 'head'; contiguous pages have zero duplicate ids.
    assert.equal(tailMarkers.some((m) => m.afterSeq === 'head'), false, `${label} tail emitted head`);
    const olderIds = new Set(olderMarkers.map((m) => m.id));
    for (const m of tailMarkers) {
      assert.equal(olderIds.has(m.id), false, `${label} duplicated marker ${m.id} across pages`);
    }
    const combinedIds = new Set([...olderMarkers, ...tailMarkers].map((m) => m.id));
    for (const id of expectedViewerMarkerIds) {
      assert.ok(combinedIds.has(id), `${label} missing expected sanitized marker ${id}; got ${[...combinedIds]}`);
    }
    // `events?after=2` returns markers in the newer slice (seq 3..5 + live tail).
    const afterIds = new Set((afterAns.json.markers as TimelineMarker[]).map((m) => m.id));
    assert.ok(afterIds.has(`permission_mode_change:${modeChangeSeq}`), `${label} after=2 missing mode change`);
    assert.ok(afterIds.has(`promotion_receipt:${uuidToBase62(promotionId)}`), `${label} after=2 missing merge receipt`);
  }

  // (a) Public session share link (limit=3 => tail has seq 3,4,5; older before=3 has seq 1,2)
  const shareTail = await req(h, 'GET', `/shared/${sessionToken}?limit=3`);
  const shareOlder = await req(h, 'GET', `/shared/${sessionToken}/events?before=3&limit=10`);
  const shareAfter = await req(h, 'GET', `/shared/${sessionToken}/events?after=2&limit=10`);
  await assertNonOwnerSurface('public session share', shareTail, shareOlder, shareAfter);

  // (b) Public project share link -> coordinator conversation
  const projTail = await req(h, 'GET', `/shared/${projectToken}/sessions/${sessionPub}?limit=3`);
  const projOlder = await req(h, 'GET', `/shared/${projectToken}/sessions/${sessionPub}/events?before=3&limit=10`);
  const projAfter = await req(h, 'GET', `/shared/${projectToken}/sessions/${sessionPub}/events?after=2&limit=10`);
  await assertNonOwnerSurface('public project coordinator share', projTail, projOlder, projAfter);

  // (c) Guest session door
  const guestTail = await req(h, 'GET', `/guest-sessions/${sessionPub}?limit=3`, guest.bearer);
  const guestOlder = await req(h, 'GET', `/guest-sessions/${sessionPub}/events?before=3&limit=10`, guest.bearer);
  const guestAfter = await req(h, 'GET', `/guest-sessions/${sessionPub}/events?after=2&limit=10`, guest.bearer);
  await assertNonOwnerSurface('guest session', guestTail, guestOlder, guestAfter);
});
